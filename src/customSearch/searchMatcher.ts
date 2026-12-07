import { EventEmitter } from 'node:events';
import type { GeminiClient } from '../ai/geminiClient.js';
import type {
  CustomSearchRecord,
  CustomSearchRepository,
  RecentPoolOfferRecord,
} from '../db/customSearchRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import { MlSessionExpiredError } from '../ml/linkGenerator.js';
import {
  downloadImageFromUrl,
  enrichGenericProductPage,
} from '../ml/pageEnricher.js';
import { renderOfferTemplate } from '../parser/templateRenderer.js';
import type { DispatchQueue } from '../queue/dispatchQueue.js';
import { isShopeeUrl } from '../shopee/urlUtils.js';
import { logger } from '../utils/logger.js';
import { phonesMatch, type BaileysClient } from '../whatsapp/baileysClient.js';

export interface CandidateOfferInput {
  dedupKey: string;
  sourceGroupJid: string;
  sourceGroupName?: string | null;
  isMl: boolean;
  storeHost: string;
  originalUrl: string;
  canonicalUrl?: string | null;
  affiliateUrl?: string | null;
  title: string | null;
  originalPrice: number | null;
  price: number | null;
  installments: string | null;
  coupon: string | null;
  notes: string | null;
  isCouponPost?: boolean;
  imageUrl?: string | null;
  imageBuffer?: Buffer | null;
  rawMessage: string;
}

export interface PreparedMlDelivery {
  canonicalUrl: string;
  affiliateUrl: string;
  title: string | null;
  price: number | null;
  imageBuffer: Buffer | null;
  imageUrl?: string | null;
}

export interface SearchMatcherDeps {
  settingsRepo: SettingsRepository;
  customSearchRepo: CustomSearchRepository;
  gemini: Pick<
    GeminiClient,
    'matchOfferAgainstSearches' | 'matchSearchAgainstRecentOffers'
  >;
  whatsapp: Pick<BaileysClient, 'isGroupMember' | 'sendOffer' | 'sendText'>;
  queue: DispatchQueue;
  prepareMlOffer?: (
    rawUrl: string,
    rawText: string,
    fallbackTitle: string | null,
    fallbackPrice: number | null,
  ) => Promise<PreparedMlDelivery | null>;
  prepareShopeeOffer?: (
    rawUrl: string,
    rawText: string,
    fallbackTitle: string | null,
    fallbackPrice: number | null,
  ) => Promise<PreparedMlDelivery | null>;
}

const MATCH_BATCH_SIZE = 25;
const MAX_IMMEDIATE_LOOKBACK_MATCHES = 3;

export class SearchMatcher extends EventEmitter {
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private activeConcurrency = 0;
  private readonly maxConcurrency = 2;
  private readonly pendingTasks: Array<() => void> = [];

  constructor(private readonly deps: SearchMatcherDeps) {
    super();
  }

  private async runWithConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeConcurrency >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.pendingTasks.push(resolve);
      });
    }
    this.activeConcurrency += 1;
    try {
      return await fn();
    } finally {
      this.activeConcurrency -= 1;
      const next = this.pendingTasks.shift();
      if (next) next();
    }
  }

  /**
   * Registra uma oferta no pool recente (30 min) e, se houver buscas ativas,
   * avalia compatibilidade em lote usando o Gemini e enfileira alertas individuais.
   */
  async evaluateCandidateOffer(input: CandidateOfferInput): Promise<void> {
    const settings = this.deps.settingsRepo.getAll();
    const lookback = Math.max(30, settings.recentLookbackMinutes || 30);

    const { record, isNewOrPriceDrop } = this.deps.customSearchRepo.recordRecentPoolOffer(
      {
        dedupKey: input.dedupKey,
        sourceGroupJid: input.sourceGroupJid,
        sourceGroupName: input.sourceGroupName ?? null,
        isMl: input.isMl,
        storeHost: input.storeHost,
        originalUrl: input.originalUrl,
        canonicalUrl: input.canonicalUrl ?? null,
        affiliateUrl: input.affiliateUrl ?? null,
        title: input.title,
        originalPrice: input.originalPrice,
        price: input.price,
        installments: input.installments,
        coupon: input.coupon,
        notes: input.notes,
        isCouponPost: Boolean(input.isCouponPost),
        imageUrl: input.imageUrl ?? null,
        rawMessage: input.rawMessage,
      },
      lookback,
    );

    if (!isNewOrPriceDrop) {
      return;
    }

    if (!settings.customSearchEnabled || settings.isPaused || !settings.geminiApiKey) {
      return;
    }

    const activeSearches = this.deps.customSearchRepo.listAllActive();
    if (activeSearches.length === 0) {
      return;
    }

    await this.runWithConcurrencyLimit(async () => {
      const matchedPairs: Array<{ search: CustomSearchRecord; reason: string }> = [];

      for (let i = 0; i < activeSearches.length; i += MATCH_BATCH_SIZE) {
        const batch = activeSearches.slice(i, i + MATCH_BATCH_SIZE);
        try {
          const decisions = await this.deps.gemini.matchOfferAgainstSearches({
            apiKey: settings.geminiApiKey,
            model: settings.geminiModel,
            offer: {
              title: input.title,
              price: input.price,
              originalPrice: input.originalPrice,
              coupon: input.coupon,
              notes: input.notes,
              storeHost: input.storeHost,
              isCouponPost: Boolean(input.isCouponPost),
              rawMessage: input.rawMessage,
            },
            searches: batch,
          });

          const byId = new Map(batch.map((s) => [s.id, s]));
          for (const d of decisions) {
            if (d.confidence !== 'high') continue;
            const search = byId.get(d.searchId);
            if (search) {
              matchedPairs.push({ search, reason: d.reason });
            }
          }
        } catch (err) {
          logger.error('customSearch', 'Erro ao avaliar oferta contra lote de buscas no Gemini', {
            dedupKey: input.dedupKey,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (matchedPairs.length === 0) return;

      logger.info('customSearch', 'Oferta compatível com buscas customizadas', {
        title: input.title || input.originalUrl,
        matches: matchedPairs.length,
      });

      const prepared = await this.prepareOfferPayload(record, input.imageBuffer ?? null);
      if (!prepared) return;

      for (const { search, reason } of matchedPairs) {
        await this.enqueueDeliveryForSearch(search, record, prepared, reason);
      }
    });
  }

  /**
   * Chamado logo após o usuário ativar uma nova busca: varre ofertas recentes
   * (padrão: últimos 30 minutos) em uma única chamada Gemini e envia até 3 melhores.
   */
  async matchRecentPoolForNewSearch(search: CustomSearchRecord): Promise<number> {
    const settings = this.deps.settingsRepo.getAll();
    if (
      !settings.customSearchEnabled ||
      settings.isPaused ||
      !settings.geminiApiKey ||
      settings.recentLookbackMinutes <= 0
    ) {
      return 0;
    }

    const recentOffers = this.deps.customSearchRepo.listRecentPoolOffers(
      settings.recentLookbackMinutes,
      25,
    );
    if (recentOffers.length === 0) return 0;

    return this.runWithConcurrencyLimit(async () => {
      try {
        const decisions = await this.deps.gemini.matchSearchAgainstRecentOffers({
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          search,
          offers: recentOffers.map((o) => ({
            id: o.id,
            title: o.title,
            price: o.price,
            originalPrice: o.original_price,
            coupon: o.coupon,
            notes: o.notes,
            storeHost: o.store_host,
            isCouponPost: o.is_coupon_post === 1,
            rawMessage: o.raw_message,
          })),
        });

        const byId = new Map(recentOffers.map((o) => [o.id, o]));
        let queuedCount = 0;

        for (const d of decisions) {
          if (d.confidence !== 'high') continue;
          if (queuedCount >= MAX_IMMEDIATE_LOOKBACK_MATCHES) break;

          const poolOffer = byId.get(d.offerId);
          if (!poolOffer) continue;

          const prepared = await this.prepareOfferPayload(poolOffer, null);
          if (!prepared) continue;

          const queued = await this.enqueueDeliveryForSearch(
            search,
            poolOffer,
            prepared,
            `Histórico recente (${settings.recentLookbackMinutes}min): ${d.reason}`,
          );
          if (queued) queuedCount += 1;
        }

        if (queuedCount > 0) {
          logger.info('customSearch', 'Ofertas recentes dos últimos minutos enviadas para nova busca', {
            searchId: search.id,
            queryLabel: search.query_label,
            queuedCount,
          });
        }
        return queuedCount;
      } catch (err) {
        logger.error('customSearch', 'Erro ao consultar ofertas recentes para nova busca', {
          searchId: search.id,
          error: err instanceof Error ? err.message : String(err),
        });
        return 0;
      }
    });
  }

  private async prepareOfferPayload(
    poolOffer: RecentPoolOfferRecord,
    existingImageBuffer: Buffer | null,
  ): Promise<{
    title: string | null;
    price: number | null;
    finalUrl: string;
    imageBuffer: Buffer | null;
  } | null> {
    let title = poolOffer.title;
    let price = poolOffer.price;
    let finalUrl = poolOffer.affiliate_url || poolOffer.original_url;
    let imageBuffer = existingImageBuffer;
    let imageUrl = poolOffer.image_url;

    // Conversão sob demanda para ofertas ML vindas de grupos extras (sem link afiliado ainda)
    if (poolOffer.is_ml === 1 && !poolOffer.affiliate_url && this.deps.prepareMlOffer) {
      try {
        const preparedMl = await this.deps.prepareMlOffer(
          poolOffer.original_url,
          poolOffer.raw_message,
          title,
          price,
        );
        if (!preparedMl) {
          return null;
        }
        finalUrl = preparedMl.affiliateUrl;
        title = preparedMl.title || title;
        price = preparedMl.price ?? price;
        imageBuffer = preparedMl.imageBuffer ?? imageBuffer;
        imageUrl = preparedMl.imageUrl ?? imageUrl;

        this.deps.customSearchRepo.updateRecentPoolOfferAffiliate(poolOffer.id, {
          canonicalUrl: preparedMl.canonicalUrl,
          affiliateUrl: preparedMl.affiliateUrl,
          title,
          imageUrl,
          price,
        });
      } catch (err) {
        if (err instanceof MlSessionExpiredError) {
          logger.warn(
            'customSearch',
            'Sessão ML expirada ao converter oferta sob demanda para busca customizada',
            { originalUrl: poolOffer.original_url },
          );
          return null;
        }
        logger.warn(
          'customSearch',
          'Falha na conversão sob demanda de oferta ML para busca customizada',
          {
            originalUrl: poolOffer.original_url,
            error: err instanceof Error ? err.message : String(err),
          },
        );
        return null;
      }
    } else if (
      poolOffer.is_ml === 0 &&
      !poolOffer.affiliate_url &&
      isShopeeUrl(poolOffer.original_url) &&
      this.deps.prepareShopeeOffer
    ) {
      // Conversão sob demanda para ofertas Shopee vindas de grupos extras (se houver credenciais Shopee)
      try {
        const preparedShopee = await this.deps.prepareShopeeOffer(
          poolOffer.original_url,
          poolOffer.raw_message,
          title,
          price,
        );
        if (preparedShopee) {
          finalUrl = preparedShopee.affiliateUrl;
          title = preparedShopee.title || title;
          price = preparedShopee.price ?? price;
          imageBuffer = preparedShopee.imageBuffer ?? imageBuffer;
          imageUrl = preparedShopee.imageUrl ?? imageUrl;

          this.deps.customSearchRepo.updateRecentPoolOfferAffiliate(
            poolOffer.id,
            {
              canonicalUrl: preparedShopee.canonicalUrl,
              affiliateUrl: preparedShopee.affiliateUrl,
              title,
              imageUrl,
              price,
            },
          );
        }
      } catch (err) {
        logger.warn(
          'customSearch',
          'Falha não-crítica na conversão sob demanda de oferta Shopee (seguindo com link original)',
          {
            originalUrl: poolOffer.original_url,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
    } else if (poolOffer.is_ml === 0 && (!title || (!imageBuffer && !imageUrl))) {
      // Enriquecimento leve para outras lojas (Amazon, Shopee, etc.) somente quando dá match
      try {
        const enriched = await enrichGenericProductPage(poolOffer.original_url);
        title = title || enriched.title || null;
        price = price ?? enriched.price ?? null;
        imageUrl = imageUrl || enriched.imageUrl || null;
      } catch {
        // segue com dados da mensagem original
      }
    }

    if (!imageBuffer && imageUrl) {
      imageBuffer = await downloadImageFromUrl(imageUrl);
    }

    return {
      title,
      price,
      finalUrl,
      imageBuffer,
    };
  }

  private async enqueueDeliveryForSearch(
    search: CustomSearchRecord,
    poolOffer: RecentPoolOfferRecord,
    prepared: {
      title: string | null;
      price: number | null;
      finalUrl: string;
      imageBuffer: Buffer | null;
    },
    matchReason: string,
  ): Promise<boolean> {
    const settings = this.deps.settingsRepo.getAll();

    // Verifica se o usuário ainda pertence ao grupo destino (ou é o admin)
    const isAdmin =
      Boolean(settings.adminPhone) && phonesMatch(search.user_jid, settings.adminPhone);
    if (!isAdmin && settings.destinationGroup) {
      const stillMember = await this.deps.whatsapp.isGroupMember(
        settings.destinationGroup,
        search.user_jid,
      );
      if (!stillMember) {
        logger.info(
          'customSearch',
          'Usuário não está mais no grupo destino; pulando entrega de alerta',
          { searchId: search.id, userKey: search.user_key },
        );
        return false;
      }
    }

    // Deduplicação por usuário + oferta
    if (
      this.deps.customSearchRepo.hasUserReceivedOffer(
        search.user_key,
        poolOffer.dedup_key,
        prepared.price,
        settings.dedupHours,
      )
    ) {
      return false;
    }

    // Teto diário de alertas por usuário
    const deliveredToday = this.deps.customSearchRepo.countUserDeliveriesToday(
      search.user_key,
    );
    if (deliveredToday >= settings.maxOffersPerUserPerDay) {
      logger.debug('customSearch', 'Usuário atingiu limite diário de alertas', {
        userKey: search.user_key,
        limit: settings.maxOffersPerUserPerDay,
      });
      return false;
    }

    const offerBody = renderOfferTemplate(settings.template, {
      title: prepared.title || 'Oferta encontrada',
      originalPrice: poolOffer.original_price,
      currentPrice: prepared.price,
      installments: poolOffer.installments,
      coupon: poolOffer.coupon,
      notes: poolOffer.notes,
      link: prepared.finalUrl,
    });

    const dmMessage = [
      `🎯 *Alerta da sua busca:* _${search.query_label}_`,
      '',
      offerBody,
      '',
      '_Responda "cancelar" para parar ou envie outro produto para trocar sua busca._',
    ].join('\n');

    const deliveryId = this.deps.customSearchRepo.insertDelivery({
      searchId: search.id,
      userKey: search.user_key,
      userJid: search.user_jid,
      offerDedupKey: poolOffer.dedup_key,
      offerTitle: prepared.title,
      offerPrice: prepared.price,
      offerUrl: prepared.finalUrl,
      sourceStore: poolOffer.store_host,
      matchReason,
      status: 'QUEUED',
    });

    this.emit('updated');

    this.deps.queue.enqueue({
      id: `cs-delivery-${deliveryId}`,
      offerId: deliveryId,
      kind: 'custom_search',
      description: `[Busca: ${search.query_label}] ${prepared.title || prepared.finalUrl}`,
      execute: async () => {
        await this.deps.whatsapp.sendOffer(search.user_jid, dmMessage, {
          buffer: prepared.imageBuffer,
        });
        this.deps.customSearchRepo.updateDeliveryStatus(deliveryId, 'SENT', {
          offerUrl: prepared.finalUrl,
        });
        this.deps.customSearchRepo.incrementMatchCount(search.id);
        logger.info('customSearch', 'Alerta de busca customizada enviado no privado', {
          deliveryId,
          searchId: search.id,
          queryLabel: search.query_label,
          store: poolOffer.store_host,
        });
        this.emit('updated');
      },
      onError: (err) => {
        this.deps.customSearchRepo.updateDeliveryStatus(deliveryId, 'ERROR', {
          errorReason: err.message,
        });
        this.emit('updated');
      },
    });

    return true;
  }

  /**
   * Varredura periódica: limpa pool antigo (> 3h) e expira buscas vencidas (30 dias),
   * avisando o usuário no privado que ele pode reativar quando quiser.
   */
  async runMaintenanceSweep(now = Date.now()): Promise<number> {
    this.deps.customSearchRepo.pruneOldPoolOffers(180, now);

    const expired = this.deps.customSearchRepo.findExpiredActive(now);
    if (expired.length === 0) return 0;

    const settings = this.deps.settingsRepo.getAll();

    for (const search of expired) {
      this.deps.customSearchRepo.updateSearchStatus(search.id, 'EXPIRED', now);

      if (settings.customSearchEnabled && !settings.isPaused) {
        this.deps.queue.enqueue({
          id: `cs-expire-${search.id}`,
          offerId: search.id,
          kind: 'custom_search',
          description: `[Expiração busca] ${search.query_label}`,
          execute: async () => {
            await this.deps.whatsapp.sendText(
              search.user_jid,
              [
                `⏰ Sua busca customizada por *${search.query_label}* expirou após ${settings.searchExpirationDays} dias.`,
                '',
                'Se ainda estiver procurando esse produto (ou quiser monitorar outro), é só me mandar o nome por aqui que eu ativo novamente!',
              ].join('\n'),
            );
          },
          onError: (err) => {
            logger.warn('customSearch', 'Falha ao enviar aviso de expiração de busca', {
              searchId: search.id,
              error: err.message,
            });
          },
        });
      }
    }

    logger.info('customSearch', `Expiradas ${expired.length} buscas customizadas`);
    this.emit('updated');
    return expired.length;
  }

  startMaintenanceLoop(): void {
    this.stopMaintenanceLoop();
    // Primeira varredura após 1 minuto e depois a cada 15 minutos
    setTimeout(() => {
      void this.runMaintenanceSweep().catch((err) => {
        logger.warn('customSearch', 'Erro na varredura inicial de manutenção', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, 60_000).unref();

    this.maintenanceTimer = setInterval(() => {
      void this.runMaintenanceSweep().catch((err) => {
        logger.warn('customSearch', 'Erro na varredura periódica de manutenção', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, 15 * 60 * 1000);
    this.maintenanceTimer.unref();
  }

  stopMaintenanceLoop(): void {
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
  }
}
