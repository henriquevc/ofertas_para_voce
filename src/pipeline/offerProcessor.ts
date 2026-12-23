import { EventEmitter } from 'node:events';
import type { BotSettings } from '../config/defaults.js';
import type { OffersRepository } from '../db/offersRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import {
  MlSessionExpiredError,
  type MlLinkGenerator,
} from '../ml/linkGenerator.js';
import { getNextMlCouponImage } from '../ml/couponImages.js';
import {
  buildHighResMlImageCandidates,
  downloadBestMlImage,
  downloadImageFromUrl,
  enrichFromMlPage,
  enrichGenericProductPage,
} from '../ml/pageEnricher.js';
import {
  extractMercadoLivreUrls,
  extractProductUrls,
  isMercadoLivreUrl,
  resolveAndSanitizeMlUrl,
  type FetchLike,
  type ResolvedMlUrl,
} from '../ml/urlUtils.js';
import type {
  PreparedMlDelivery,
  SearchMatcher,
} from '../customSearch/searchMatcher.js';
import {
  isLikelyPromotionalHook,
  parseOfferMessage,
  type CouponEntry,
  type ParsedOffer,
} from '../parser/offerParser.js';
import {
  renderCouponTemplate,
  renderOfferTemplate,
} from '../parser/templateRenderer.js';
import type { MlSessionManager } from '../ml/sessionManager.js';
import type {
  DispatchQueue,
  DispatchScoreSnapshot,
} from '../queue/dispatchQueue.js';
import { ShopeeLinkGenerator } from '../shopee/linkGenerator.js';
import {
  extractShopeeUrls,
  isShopeeUrl,
  resolveAndSanitizeShopeeUrl,
  type ResolvedShopeeUrl,
} from '../shopee/urlUtils.js';
import { logger } from '../utils/logger.js';
import type {
  BaileysClient,
  IncomingWhatsAppMessage,
} from '../whatsapp/baileysClient.js';

export interface OfferProcessorDeps {
  settingsRepo: SettingsRepository;
  offersRepo: OffersRepository;
  linkGenerator: MlLinkGenerator;
  mlSession?: MlSessionManager;
  shopeeGenerator?: ShopeeLinkGenerator;
  shopeeFetch?: FetchLike;
  whatsapp: BaileysClient;
  queue: DispatchQueue;
  searchMatcher?: SearchMatcher;
}

export interface TestConversionResult {
  store?: 'ml' | 'shopee';
  resolved: ResolvedMlUrl | ResolvedShopeeUrl;
  parsed: ParsedOffer;
  affiliateUrl: string;
  renderedMessage: string;
  imageUrl?: string;
}

export interface ManualOfferFetchResult {
  url: string;
  isMercadoLivre: boolean;
  isShopee?: boolean;
  storeHost: string;
  canonicalUrl: string;
  title: string | null;
  price: number | null;
  originalPrice: number | null;
  imageUrl: string | null;
}

export interface ManualOfferInput {
  url: string;
  title?: string | null;
  originalPrice?: number | null;
  currentPrice?: number | null;
  installments?: string | null;
  coupon?: string | null;
  notes?: string | null;
  imageUrl?: string | null;
  imageBuffer?: Buffer | null;
  convertIfMl?: boolean;
}

export interface ManualOfferSendResult {
  offerId: number;
  isMercadoLivre: boolean;
  isShopee?: boolean;
  convertedToAffiliate: boolean;
  finalUrl: string;
  renderedMessage: string;
  hasImage: boolean;
}

/**
 * Detecta divergência absurda entre o preço extraído da mensagem e o preço real do anúncio
 * resolvido no Mercado Livre (ex: cache desatualizado na página /social/ retornando uma Bike
 * de R$ 6.940 para uma mensagem de Processador de R$ 694).
 */
export function detectPriceMismatch(
  parsedPrice: number | null,
  socialPrice: number | undefined,
  socialTitle?: string,
): string | null {
  if (parsedPrice === null || !socialPrice || socialPrice <= 0) {
    return null;
  }

  // Mensagem com preço < 25% do anúncio ML E diferença absoluta >= R$ 300 (ex: R$ 694 vs R$ 6.940)
  if (parsedPrice < socialPrice * 0.25 && socialPrice - parsedPrice >= 300) {
    return `Divergência de produto/preço: mensagem R$ ${parsedPrice.toFixed(2)} vs anúncio ML R$ ${socialPrice.toFixed(2)}${socialTitle ? ` (${socialTitle})` : ''}`;
  }

  // Mensagem com preço > 250% do anúncio ML E diferença absoluta >= R$ 300 (ex: R$ 5.399 vs R$ 694)
  if (parsedPrice > socialPrice * 2.5 && parsedPrice - socialPrice >= 300) {
    return `Divergência de produto/preço: mensagem R$ ${parsedPrice.toFixed(2)} vs anúncio ML R$ ${socialPrice.toFixed(2)}${socialTitle ? ` (${socialTitle})` : ''}`;
  }

  return null;
}

export interface OfferScoreEvaluation {
  score: number;
  parts: string[];
}

/**
 * Avalia o score inicial de potencial de conversão (0..110) de uma oferta
 * e retorna o detalhamento legível de cada critério pontuado.
 */
export function evaluateOfferScore(input: {
  originalPrice?: number | null;
  currentPrice?: number | null;
  coupon?: string | null;
  notes?: string | null;
  isPriceDrop?: boolean;
  sales?: number;
}): OfferScoreEvaluation {
  let score = 0;
  const parts: string[] = [];

  if (
    input.originalPrice &&
    input.currentPrice &&
    input.originalPrice > input.currentPrice &&
    input.currentPrice > 0
  ) {
    const discountPct =
      ((input.originalPrice - input.currentPrice) / input.originalPrice) * 100;
    const pts = Math.min(35, Math.round(discountPct * 0.7));
    if (pts > 0) {
      score += pts;
      parts.push(`Desc ${Math.round(discountPct)}% (+${pts})`);
    }
  }

  if (input.isPriceDrop) {
    score += 20;
    parts.push('Queda preço (+20)');
  }

  if (input.coupon && input.coupon.trim()) {
    score += 15;
    parts.push('Cupom (+15)');
  }

  if (input.notes) {
    if (/menor\s+pre[cç]o/i.test(input.notes)) {
      score += 15;
      parts.push('Menor preço (+15)');
    }
    if (/frete\s+gr[aá]tis|entrega\s+full|no\s+pix|com\s+moedas/i.test(input.notes)) {
      score += 5;
      parts.push('Benefícios (+5)');
    }
  }

  if (input.sales && input.sales > 0) {
    const pts = Math.min(20, Math.floor(Math.log10(input.sales + 1) * 6));
    if (pts > 0) {
      score += pts;
      parts.push(`Vendas (+${pts})`);
    }
  }

  return { score, parts };
}

export function formatOfferScoreDetails(
  baseParts: string[],
  snapshot?: DispatchScoreSnapshot,
): string {
  const parts = baseParts.length > 0 ? [...baseParts] : ['Base 0'];

  if (snapshot) {
    if (snapshot.groupBoost > 0) {
      const plural = snapshot.groupMentions > 1 ? 'grupos' : 'grupo';
      parts.push(`+${snapshot.groupMentions} ${plural} (+${snapshot.groupBoost})`);
    }
    if (snapshot.freshnessBonus > 0) {
      parts.push(`Frescor (+${snapshot.freshnessBonus})`);
    }
  }

  return parts.join(' • ');
}

/**
 * Calcula o score inicial de potencial de conversão (0..110) de uma oferta
 * para a fila inteligente (SMART), priorizando maior % de desconto, queda de preço,
 * cupom, menor preço histórico, volume de vendas e benefícios como Frete Grátis.
 */
export function computeOfferScore(input: {
  originalPrice?: number | null;
  currentPrice?: number | null;
  coupon?: string | null;
  notes?: string | null;
  isPriceDrop?: boolean;
  sales?: number;
}): number {
  return evaluateOfferScore(input).score;
}

export class OfferProcessor extends EventEmitter {
  private searchMatcher?: SearchMatcher;
  private readonly shopeeGenerator: ShopeeLinkGenerator;
  private readonly inFlightCouponLocks = new Set<string>();

  constructor(private readonly deps: OfferProcessorDeps) {
    super();
    this.searchMatcher = deps.searchMatcher;
    this.shopeeGenerator =
      deps.shopeeGenerator ?? new ShopeeLinkGenerator(deps.shopeeFetch);
  }

  private releaseCouponLocks(lockKeys: string[]): void {
    for (const key of lockKeys) {
      this.inFlightCouponLocks.delete(key);
    }
  }

  /**
   * Deduplica anúncios de cupom por CÓDIGO INDIVIDUAL (inclusive quando um grupo envia
   * uma lista múltipla `[A, B]` e outro grupo envia apenas `A` ou `[B, C]`), além de
   * proteger contra condição de corrida quando 2 grupos postam o mesmo cupom ao mesmo tempo.
   *
   * - Se todos os cupons já foram enviados: bloqueia como DUPLICATE.
   * - Se apenas parte de uma lista já foi enviada: filtra os repetidos e envia somente os novos.
   */
  private prepareCouponDeduplication(
    store: 'ml' | 'shopee',
    parsed: ParsedOffer,
    fallbackDedupKey: string,
    windowHours: number,
  ): {
    isDuplicate: boolean;
    reason?: string;
    dedupKey: string;
    filteredParsed: ParsedOffer;
    lockKeys: string[];
  } {
    const storePrefix = store === 'shopee' ? 'shopee:' : '';
    const isAlphanumericCode = (
      code: string | null | undefined,
    ): code is string => Boolean(code && /^[A-Z0-9_-]{3,24}$/i.test(code.trim()));

    const incomingEntries: CouponEntry[] =
      parsed.coupons && parsed.coupons.length > 0
        ? parsed.coupons.map((c) => ({
            code: c.code.trim().toUpperCase(),
            discount: c.discount ?? null,
          }))
        : isAlphanumericCode(parsed.coupon)
          ? [
              {
                code: parsed.coupon.trim().toUpperCase(),
                discount: parsed.couponDiscount ?? null,
              },
            ]
          : [];

    if (incomingEntries.length > 0) {
      const recentSentCodes = this.deps.offersRepo.getRecentSentCouponCodes(
        store,
        windowHours,
      );

      const freshEntries: CouponEntry[] = [];
      const skippedCodes: string[] = [];
      const seenInMsg = new Set<string>();

      for (const entry of incomingEntries) {
        if (seenInMsg.has(entry.code)) continue;
        seenInMsg.add(entry.code);

        const lockKey = `${store}:code:${entry.code}`;
        if (
          recentSentCodes.has(entry.code) ||
          this.inFlightCouponLocks.has(lockKey)
        ) {
          skippedCodes.push(entry.code);
        } else {
          freshEntries.push(entry);
        }
      }

      const allCodesSorted = Array.from(seenInMsg).sort();
      const originalDedupKey =
        allCodesSorted.length > 1
          ? `coupon-list:${storePrefix}${allCodesSorted.join(',')}`
          : `coupon:${storePrefix}${allCodesSorted[0]}`;

      if (freshEntries.length === 0) {
        const label = skippedCodes.length > 1 ? 'Cupons' : 'Cupom';
        const verb = skippedCodes.length > 1 ? 'já enviados' : 'já enviado';
        return {
          isDuplicate: true,
          reason: `${label} ${skippedCodes.join(', ')} ${verb} nas últimas ${windowHours}h`,
          dedupKey: originalDedupKey,
          filteredParsed: parsed,
          lockKeys: [],
        };
      }

      let filteredParsed = parsed;
      if (skippedCodes.length > 0) {
        const single = freshEntries.length === 1;
        const storeTitle = store === 'shopee' ? 'Shopee' : 'Mercado Livre';
        filteredParsed = {
          ...parsed,
          coupon: freshEntries[0].code,
          coupons: freshEntries,
          couponDiscount: single
            ? (freshEntries[0].discount ?? parsed.couponDiscount)
            : parsed.couponDiscount,
          title: single
            ? `Cupom ${storeTitle}: ${freshEntries[0].code}`
            : `Cupons ${storeTitle} (${freshEntries.length})`,
        };
      }

      const freshSorted = freshEntries.map((c) => c.code).sort();
      const dedupKey =
        freshSorted.length > 1
          ? `coupon-list:${storePrefix}${freshSorted.join(',')}`
          : `coupon:${storePrefix}${freshSorted[0]}`;

      const lockKeys = freshEntries.map((c) => `${store}:code:${c.code}`);
      for (const k of lockKeys) {
        this.inFlightCouponLocks.add(k);
      }

      return {
        isDuplicate: false,
        dedupKey,
        filteredParsed,
        lockKeys,
      };
    }

    // Cupom de resgate no app (sem código digitável) ou baseado em URL
    const appClaimSlug =
      parsed.isAppClaimCoupon && !parsed.coupon && parsed.couponDiscount
        ? parsed.couponDiscount
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9%]+/g, '-')
            .replace(/^-|-$/g, '')
        : null;

    const dedupKey = appClaimSlug
      ? `coupon-app:${storePrefix}${appClaimSlug}`
      : parsed.isAppClaimCoupon
        ? `coupon-app:${storePrefix}generic`
        : `coupon-url:${fallbackDedupKey}`;

    const lockKey = `${store}:key:${dedupKey}`;
    if (this.inFlightCouponLocks.has(lockKey)) {
      return {
        isDuplicate: true,
        reason: `Cupom já em processamento nas últimas ${windowHours}h`,
        dedupKey,
        filteredParsed: parsed,
        lockKeys: [],
      };
    }

    // Se for aviso genérico de resgate no app (sem valor de desconto), bloqueia caso qualquer
    // resgate no app da mesma loja já tenha sido enviado nas últimas horas
    if (parsed.isAppClaimCoupon && !appClaimSlug) {
      const appClaimWindow = Math.min(windowHours, 4);
      const hasInFlightAppClaim = Array.from(this.inFlightCouponLocks).some(
        (k) => k.startsWith(`${store}:key:coupon-app:`),
      );
      if (
        hasInFlightAppClaim ||
        this.deps.offersRepo.hasRecentAppClaimCoupon(store, appClaimWindow)
      ) {
        return {
          isDuplicate: true,
          reason: `Cupom de resgate no app já enviado nas últimas ${appClaimWindow}h`,
          dedupKey,
          filteredParsed: parsed,
          lockKeys: [],
        };
      }
    }

    const dedup = this.deps.offersRepo.checkDuplicate(
      dedupKey,
      null,
      windowHours,
    );
    if (dedup.isDuplicate) {
      return {
        isDuplicate: true,
        reason: dedup.reason,
        dedupKey,
        filteredParsed: parsed,
        lockKeys: [],
      };
    }

    this.inFlightCouponLocks.add(lockKey);
    return {
      isDuplicate: false,
      dedupKey,
      filteredParsed: parsed,
      lockKeys: [lockKey],
    };
  }

  setSearchMatcher(matcher: SearchMatcher): void {
    this.searchMatcher = matcher;
  }

  /**
   * Envia um anúncio de cupom imediatamente ao grupo destino, sem passar pela fila
   * de ofertas (evitando esperar o intervalo de 6-10 min e não roubando o turno de promoções reais).
   */
  private async sendCouponImmediately(params: {
    offerId: number;
    destGroup: string;
    renderedMessage: string;
    imageBuffer: Buffer | null;
    affiliateUrl: string;
    reason: string;
  }): Promise<void> {
    const {
      offerId,
      destGroup,
      renderedMessage,
      imageBuffer,
      affiliateUrl,
      reason,
    } = params;

    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.deps.whatsapp.sendOffer(destGroup, renderedMessage, {
          buffer: imageBuffer,
        });
        this.deps.offersRepo.updateStatus(offerId, 'SENT', {
          affiliateUrl,
          renderedMessage,
          reason,
        });
        logger.info('pipeline', 'Cupom enviado imediatamente ao grupo destino', {
          offerId,
          destGroup,
          affiliateUrl,
          hasImage: Boolean(imageBuffer),
        });
        this.emit('offerUpdated');
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < 2) {
          logger.warn('pipeline', 'Falha transitória ao enviar cupom imediato; tentando novamente', {
            offerId,
            attempt,
            error: lastError.message,
          });
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }

    this.deps.offersRepo.updateStatus(offerId, 'ERROR', {
      reason: lastError?.message ?? 'Erro ao enviar cupom imediatamente',
    });
    logger.error('pipeline', 'Falha definitiva ao enviar cupom imediato', {
      offerId,
      error: lastError?.message,
    });
    this.emit('offerUpdated');
  }

  /**
   * Processa uma mensagem recebida de um grupo monitorado do WhatsApp.
   * - `sourceGroups`: ofertas ML e Shopee (quando ativa) vão para o grupo destino + alimentam busca customizada;
   *   ofertas de outras lojas alimentam apenas a busca customizada.
   * - `customSearchSourceGroups`: ofertas (ML, Shopee ou outras lojas) alimentam apenas a busca customizada.
   */
  async processIncomingMessage(msg: IncomingWhatsAppMessage): Promise<void> {
    if (!msg.isGroup || msg.fromMe) return;

    const settings = this.deps.settingsRepo.getAll();

    // Anti-loop: nunca processa mensagens vindas do próprio grupo destino
    if (settings.destinationGroup && msg.remoteJid === settings.destinationGroup) {
      return;
    }

    const isPrimarySource = settings.sourceGroups.includes(msg.remoteJid);
    const isCustomSearchOnlySource =
      !isPrimarySource && settings.customSearchSourceGroups.includes(msg.remoteJid);

    if (!isPrimarySource && !isCustomSearchOnlySource) {
      return;
    }

    if (settings.isPaused) {
      logger.debug('pipeline', 'Mensagem ignorada porque o bot está pausado', {
        group: msg.remoteJid,
      });
      return;
    }

    const sourceGroupName = this.deps.whatsapp.getGroupName(msg.remoteJid);
    const mlUrls = extractMercadoLivreUrls(msg.text);

    // Grupos exclusivos de busca customizada nunca publicam no grupo destino
    if (isCustomSearchOnlySource) {
      await this.forwardToCustomSearchOnly(msg, sourceGroupName, mlUrls);
      return;
    }

    // Se não é Mercado Livre, verifica se é uma oferta da Shopee elegível para disparo automático
    if (mlUrls.length === 0) {
      const shopeeUrls = extractShopeeUrls(msg.text);
      const canConvertShopee =
        shopeeUrls.length > 0 &&
        settings.shopeeEnabled &&
        this.shopeeGenerator.hasAnyCredentials(settings);

      if (!canConvertShopee) {
        await this.forwardToCustomSearchOnly(msg, sourceGroupName, mlUrls);
        return;
      }

      if (!settings.destinationGroup) {
        logger.warn('pipeline', 'Grupo destino não configurado; ignorando oferta Shopee recebida');
        return;
      }

      await this.processIncomingShopeeOffer(
        msg,
        sourceGroupName,
        shopeeUrls[0],
        settings,
      );
      return;
    }

    if (!settings.destinationGroup) {
      logger.warn('pipeline', 'Grupo destino não configurado; ignorando oferta recebida');
      return;
    }

    const primaryRawUrl = mlUrls[0];

    logger.info('pipeline', 'Oferta do Mercado Livre detectada', {
      sourceGroupName,
      rawUrl: primaryRawUrl,
    });

    let resolved: ResolvedMlUrl;
    try {
      resolved = await resolveAndSanitizeMlUrl(primaryRawUrl);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn('pipeline', 'Link ignorado ao resolver redirecionamento', {
        rawUrl: primaryRawUrl,
        reason,
      });
      return;
    }

    const parsed = parseOfferMessage(msg.text);
    const isCouponPost = Boolean(parsed.isCouponAnnouncement);

    // Nunca envia anúncio de cupom vazio (sem código digitável e sem ser resgate no app, ex: "Prepare seu carrinho")
    if (
      isCouponPost &&
      !parsed.coupon &&
      !(parsed.coupons && parsed.coupons.length > 0) &&
      !parsed.isAppClaimCoupon
    ) {
      logger.info('pipeline', 'Anúncio de cupom ignorado (sem código e sem instrução de resgate no app)', {
        sourceGroupName,
        rawUrl: primaryRawUrl,
        discount: parsed.couponDiscount,
      });
      return;
    }

    // Guarda de coerência: se a página /social/ retornou em cache o produto anterior do afiliado
    // (ex: Bike de R$ 6.940 para uma mensagem de Ryzen de R$ 694), tenta re-resolver 1x após 2.5s;
    // se continuar divergente, aborta para nunca publicar produto/preço errado no grupo!
    if (!isCouponPost) {
      let mismatch = detectPriceMismatch(
        parsed.currentPrice,
        resolved.socialPrice,
        resolved.socialTitle,
      );
      if (mismatch) {
        logger.warn('pipeline', 'Possível cache desatualizado na URL /social/; tentando re-resolver', {
          rawUrl: primaryRawUrl,
          mismatch,
        });
        await new Promise((r) => setTimeout(r, 2500));
        try {
          resolved = await resolveAndSanitizeMlUrl(primaryRawUrl);
          mismatch = detectPriceMismatch(
            parsed.currentPrice,
            resolved.socialPrice,
            resolved.socialTitle,
          );
        } catch {
          // mantém resultado anterior e cai no bloqueio abaixo
        }
      }

      if (mismatch) {
        this.deps.offersRepo.insert({
          dedupKey: resolved.dedupKey,
          mlbId: resolved.mlbId,
          sourceGroupJid: msg.remoteJid,
          sourceGroupName,
          originalUrl: primaryRawUrl,
          canonicalUrl: resolved.canonicalUrl,
          title: parsed.title,
          originalPrice: parsed.originalPrice,
          price: parsed.currentPrice,
          coupon: parsed.coupon,
          status: 'ERROR',
          reason: mismatch,
          rawMessage: msg.text,
        });
        logger.error('pipeline', 'Oferta bloqueada por divergência de produto/preço', {
          rawUrl: primaryRawUrl,
          mismatch,
        });
        this.emit('offerUpdated');
        return;
      }
    }

    // Em anúncios de cupom novo, deduplica por CÓDIGO INDIVIDUAL (inclusive entre listas múltiplas
    // e cupons avulsos) + trava concorrente para evitar envio duplicado entre grupos.
    let activeParsed = parsed;
    let effectiveDedupKey = resolved.dedupKey;
    let dedup: { isDuplicate: boolean; reason?: string; previousOffer?: { status: string } };
    let couponLockKeys: string[] = [];

    if (isCouponPost) {
      const couponDedup = this.prepareCouponDeduplication(
        'ml',
        parsed,
        resolved.dedupKey,
        settings.dedupHours,
      );
      activeParsed = couponDedup.filteredParsed;
      effectiveDedupKey = couponDedup.dedupKey;
      dedup = {
        isDuplicate: couponDedup.isDuplicate,
        reason: couponDedup.reason,
      };
      couponLockKeys = couponDedup.lockKeys;
    } else {
      // Deduplicação inteligente (24h por padrão; libera automaticamente em caso de queda de preço)
      dedup = this.deps.offersRepo.checkDuplicate(
        effectiveDedupKey,
        parsed.currentPrice,
        settings.dedupHours,
      );
    }

    if (dedup.isDuplicate) {
      // Se o mesmo produto ainda estiver aguardando na fila, dá boost de viralização (+25 pts)!
      if (dedup.previousOffer?.status === 'QUEUED') {
        this.deps.queue.boostQueuedOffer(effectiveDedupKey);
      }

      const id = this.deps.offersRepo.insert({
        dedupKey: effectiveDedupKey,
        mlbId: isCouponPost ? null : resolved.mlbId,
        sourceGroupJid: msg.remoteJid,
        sourceGroupName,
        originalUrl: primaryRawUrl,
        canonicalUrl: resolved.canonicalUrl,
        title: activeParsed.title,
        originalPrice: activeParsed.originalPrice,
        price: activeParsed.currentPrice,
        coupon: activeParsed.coupon,
        status: 'DUPLICATE',
        reason: dedup.reason ?? 'Oferta duplicada',
        rawMessage: msg.text,
      });

      logger.info('pipeline', 'Oferta bloqueada pela deduplicação', {
        offerId: id,
        dedupKey: effectiveDedupKey,
        reason: dedup.reason,
      });
      this.emit('offerUpdated');
      return;
    }

    try {
    // Converte URL canônica limpa para o link curto oficial meli.la/... ou mercadolivre.com/sec/...
    let affiliateUrl: string;
    try {
      affiliateUrl = await this.deps.linkGenerator.generateAffiliateLink(
        resolved.canonicalUrl,
        settings.mlTag || undefined,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);

      if (err instanceof MlSessionExpiredError) {
        this.deps.offersRepo.insert({
          dedupKey: effectiveDedupKey,
          mlbId: isCouponPost ? null : resolved.mlbId,
          sourceGroupJid: msg.remoteJid,
          sourceGroupName,
          originalUrl: primaryRawUrl,
          canonicalUrl: resolved.canonicalUrl,
          title: activeParsed.title,
          originalPrice: activeParsed.originalPrice,
          price: activeParsed.currentPrice,
          coupon: activeParsed.coupon,
          status: 'SESSION_EXPIRED',
          reason,
          rawMessage: msg.text,
        });
        // Pausa automaticamente para evitar falhas em cascata até o usuário renovar a sessão
        this.deps.settingsRepo.update({ isPaused: true });
        this.deps.queue.pause();
        this.emit('offerUpdated');
        this.emit('pausedBySession');
        return;
      }

      this.deps.offersRepo.insert({
        dedupKey: effectiveDedupKey,
        mlbId: isCouponPost ? null : resolved.mlbId,
        sourceGroupJid: msg.remoteJid,
        sourceGroupName,
        originalUrl: primaryRawUrl,
        canonicalUrl: resolved.canonicalUrl,
        title: activeParsed.title,
        originalPrice: activeParsed.originalPrice,
        price: activeParsed.currentPrice,
        coupon: activeParsed.coupon,
        status: 'ERROR',
        reason,
        rawMessage: msg.text,
      });

      logger.error('pipeline', 'Erro ao converter link de afiliado ML', {
        canonicalUrl: resolved.canonicalUrl,
        error: reason,
      });
      this.emit('offerUpdated');
      return;
    }

    // Estratégia de imagem e enriquecimento:
    // - Anúncio de CUPOM NOVO: usa uma foto rotativa do Mercado Livre (assets/ml-coupons/),
    //   sem puxar foto/título de produto aleatório do link de ativação.
    // - Oferta de PRODUTO: prioriza sempre a foto oficial limpa do Mercado Livre (sem marca d'água/banner).
    let imageBuffer: Buffer | null = null;
    const finalParsed: ParsedOffer = { ...activeParsed };

    if (isCouponPost) {
      const couponImg = getNextMlCouponImage();
      if (couponImg) {
        imageBuffer = couponImg.buffer;
        logger.debug(
          'pipeline',
          'Imagem rotativa do Mercado Livre selecionada para cupom',
          { filename: couponImg.filename },
        );
      }
    }

    if (!isCouponPost) {
      const needsProductTitle = (t: string | null) =>
        !t || isLikelyPromotionalHook(t);

      const applyProductTitle = (newTitle: string) => {
        if (
          finalParsed.title &&
          isLikelyPromotionalHook(finalParsed.title) &&
          !finalParsed.headline
        ) {
          finalParsed.headline = finalParsed.title;
        }
        finalParsed.title = newTitle;
      };

      if (needsProductTitle(finalParsed.title) && resolved.socialTitle) {
        applyProductTitle(resolved.socialTitle);
      }

      let cleanMlImageUrl = resolved.socialImageUrl;

      if (settings.preferCleanMlImage) {
        if (!cleanMlImageUrl || needsProductTitle(finalParsed.title)) {
          const enriched = await enrichFromMlPage(affiliateUrl, resolved.canonicalUrl);
          if (!cleanMlImageUrl && enriched.imageUrl) {
            cleanMlImageUrl = enriched.imageUrl;
          }
          if (needsProductTitle(finalParsed.title) && enriched.title) {
            applyProductTitle(enriched.title);
          }
          if (finalParsed.currentPrice === null && enriched.price !== undefined) {
            finalParsed.currentPrice = enriched.price;
          }
        }

        if (cleanMlImageUrl) {
          imageBuffer = await downloadBestMlImage(cleanMlImageUrl);
        }
      } else {
        // Modo alternativo (se o usuário desativar preferCleanMlImage nas Configurações):
        // usa imagem da mensagem fonte e cai para ML só se não houver foto
        if (msg.hasImage) {
          imageBuffer = await this.deps.whatsapp.downloadImage(msg.raw);
        }
        if (needsProductTitle(finalParsed.title) || !imageBuffer) {
          const enriched = await enrichFromMlPage(affiliateUrl, resolved.canonicalUrl);
          if (needsProductTitle(finalParsed.title) && enriched.title) {
            applyProductTitle(enriched.title);
          }
          if (!imageBuffer && (cleanMlImageUrl || enriched.imageUrl)) {
            imageBuffer = await downloadBestMlImage(
              (cleanMlImageUrl || enriched.imageUrl)!,
            );
          }
          if (finalParsed.currentPrice === null && enriched.price !== undefined) {
            finalParsed.currentPrice = enriched.price;
          }
        }
      }
    }

    const renderedMessage = isCouponPost
      ? renderCouponTemplate(settings.couponTemplate, {
          ...finalParsed,
          link: affiliateUrl,
        })
      : renderOfferTemplate(settings.template, {
          ...finalParsed,
          link: affiliateUrl,
        });

    const scoreEval = isCouponPost
      ? null
      : evaluateOfferScore({
          originalPrice: finalParsed.originalPrice,
          currentPrice: finalParsed.currentPrice,
          coupon: finalParsed.coupon,
          notes: finalParsed.notes,
          isPriceDrop: Boolean(dedup.reason && /queda de preço/i.test(dedup.reason)),
        });

    const offerId = this.deps.offersRepo.insert({
      dedupKey: effectiveDedupKey,
      mlbId: isCouponPost ? null : resolved.mlbId,
      sourceGroupJid: msg.remoteJid,
      sourceGroupName,
      originalUrl: primaryRawUrl,
      canonicalUrl: resolved.canonicalUrl,
      affiliateUrl,
      title: finalParsed.title,
      originalPrice: finalParsed.originalPrice,
      price: finalParsed.currentPrice,
      coupon: finalParsed.coupon,
      status: 'QUEUED',
      reason: isCouponPost
        ? 'Anúncio de cupom'
        : (dedup.reason ?? null),
      score: scoreEval ? scoreEval.score : null,
      scoreDetails: scoreEval ? formatOfferScoreDetails(scoreEval.parts) : null,
      rawMessage: msg.text,
      renderedMessage,
    });

    // Alimenta também o pool e matching da busca customizada (com link afiliado e foto já prontos)
    if (this.searchMatcher) {
      void this.searchMatcher
        .evaluateCandidateOffer({
          dedupKey: effectiveDedupKey,
          sourceGroupJid: msg.remoteJid,
          sourceGroupName,
          isMl: true,
          storeHost: 'mercadolivre.com.br',
          originalUrl: primaryRawUrl,
          canonicalUrl: resolved.canonicalUrl,
          affiliateUrl,
          title: finalParsed.title,
          originalPrice: finalParsed.originalPrice,
          price: finalParsed.currentPrice,
          installments: finalParsed.installments,
          coupon: finalParsed.coupon,
          notes: finalParsed.notes,
          isCouponPost,
          imageUrl: resolved.socialImageUrl ?? null,
          imageBuffer,
          rawMessage: msg.text,
        })
        .catch((err) => {
          logger.error('customSearch', 'Erro ao avaliar oferta ML na busca customizada', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    const destGroup = settings.destinationGroup;

    // Cupons são enviados IMEDIATAMENTE fora da fila de ofertas para não esperar
    // o intervalo de 6-10 min e não roubar o turno de promoções reais.
    if (isCouponPost) {
      await this.sendCouponImmediately({
        offerId,
        destGroup,
        renderedMessage,
        imageBuffer,
        affiliateUrl,
        reason: 'Anúncio de cupom (envio imediato)',
      });
      return;
    }

    const baseScore = scoreEval?.score ?? 0;
    const baseParts = scoreEval?.parts ?? [];

    this.deps.queue.enqueue({
      id: `offer-${offerId}`,
      offerId,
      kind: 'group_offer',
      dedupKey: effectiveDedupKey,
      baseScore,
      description: finalParsed.title || resolved.canonicalUrl,
      execute: async (scoreSnapshot) => {
        await this.deps.whatsapp.sendOffer(destGroup, renderedMessage, {
          buffer: imageBuffer,
        });
        const finalScore = scoreSnapshot?.effectiveScore ?? baseScore;
        const finalScoreDetails = formatOfferScoreDetails(baseParts, scoreSnapshot);
        this.deps.offersRepo.updateStatus(offerId, 'SENT', {
          affiliateUrl,
          renderedMessage,
          reason: dedup.reason ?? null,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        logger.info('pipeline', 'Oferta enviada com sucesso ao grupo destino', {
          offerId,
          destGroup,
          affiliateUrl,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        this.emit('offerUpdated');
      },
      onExpire: (ageMs, scoreSnapshot) => {
        const mins = Math.max(1, Math.round(ageMs / 60_000));
        const finalScore = scoreSnapshot?.effectiveScore ?? baseScore;
        const finalScoreDetails = formatOfferScoreDetails(baseParts, scoreSnapshot);
        this.deps.offersRepo.updateStatus(offerId, 'EXPIRED', {
          reason: `Expirou na fila após ${mins} min (limite: ${settings.maxQueueAgeMinutes} min)`,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        this.emit('offerUpdated');
      },
      onError: (err) => {
        this.deps.offersRepo.updateStatus(offerId, 'ERROR', {
          reason: err.message,
        });
        this.emit('offerUpdated');
      },
    });
    this.emit('offerUpdated');
    } finally {
      this.releaseCouponLocks(couponLockKeys);
    }
  }

  /**
   * Pipeline isolado de processamento automático de ofertas da Shopee Brasil.
   * Nunca pausa o bot nem interfere no fluxo do Mercado Livre em caso de falha.
   */
  private async processIncomingShopeeOffer(
    msg: IncomingWhatsAppMessage,
    sourceGroupName: string | null,
    primaryRawUrl: string,
    settings: BotSettings,
  ): Promise<void> {
    logger.info('pipeline', 'Oferta da Shopee detectada', {
      sourceGroupName,
      rawUrl: primaryRawUrl,
    });

    let resolved: ResolvedShopeeUrl;
    try {
      resolved = await resolveAndSanitizeShopeeUrl(
        primaryRawUrl,
        this.deps.shopeeFetch,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn('pipeline', 'Link da Shopee ignorado ao resolver redirecionamento', {
        rawUrl: primaryRawUrl,
        reason,
      });
      return;
    }

    const parsed = parseOfferMessage(msg.text, { store: 'shopee' });
    const isCouponPost = Boolean(parsed.isCouponAnnouncement);

    if (
      isCouponPost &&
      !parsed.coupon &&
      !(parsed.coupons && parsed.coupons.length > 0) &&
      !parsed.isAppClaimCoupon
    ) {
      logger.info('pipeline', 'Anúncio de cupom Shopee ignorado (sem código e sem instrução de resgate no app)', {
        sourceGroupName,
        rawUrl: primaryRawUrl,
        discount: parsed.couponDiscount,
      });
      return;
    }

    let activeParsed = parsed;
    let effectiveDedupKey = resolved.dedupKey;
    let dedup: { isDuplicate: boolean; reason?: string; previousOffer?: { status: string } };
    let couponLockKeys: string[] = [];

    if (isCouponPost) {
      const couponDedup = this.prepareCouponDeduplication(
        'shopee',
        parsed,
        resolved.dedupKey,
        settings.dedupHours,
      );
      activeParsed = couponDedup.filteredParsed;
      effectiveDedupKey = couponDedup.dedupKey;
      dedup = {
        isDuplicate: couponDedup.isDuplicate,
        reason: couponDedup.reason,
      };
      couponLockKeys = couponDedup.lockKeys;
    } else {
      dedup = this.deps.offersRepo.checkDuplicate(
        effectiveDedupKey,
        parsed.currentPrice,
        settings.dedupHours,
      );
    }

    if (dedup.isDuplicate) {
      // Se o mesmo produto ainda estiver aguardando na fila, dá boost de viralização (+25 pts)!
      if (dedup.previousOffer?.status === 'QUEUED') {
        this.deps.queue.boostQueuedOffer(effectiveDedupKey);
      }

      const id = this.deps.offersRepo.insert({
        dedupKey: effectiveDedupKey,
        mlbId: null,
        sourceGroupJid: msg.remoteJid,
        sourceGroupName,
        originalUrl: primaryRawUrl,
        canonicalUrl: resolved.canonicalUrl,
        title: activeParsed.title,
        originalPrice: activeParsed.originalPrice,
        price: activeParsed.currentPrice,
        coupon: activeParsed.coupon,
        status: 'DUPLICATE',
        reason: dedup.reason ?? 'Oferta Shopee duplicada',
        rawMessage: msg.text,
      });

      logger.info('pipeline', 'Oferta Shopee bloqueada pela deduplicação', {
        offerId: id,
        dedupKey: effectiveDedupKey,
        reason: dedup.reason,
      });
      this.emit('offerUpdated');
      return;
    }

    try {
    let affiliateUrl: string;
    try {
      affiliateUrl = await this.shopeeGenerator.generateAffiliateLink(
        resolved.canonicalUrl,
        settings,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.deps.offersRepo.insert({
        dedupKey: effectiveDedupKey,
        mlbId: null,
        sourceGroupJid: msg.remoteJid,
        sourceGroupName,
        originalUrl: primaryRawUrl,
        canonicalUrl: resolved.canonicalUrl,
        title: activeParsed.title,
        originalPrice: activeParsed.originalPrice,
        price: activeParsed.currentPrice,
        coupon: activeParsed.coupon,
        status: 'ERROR',
        reason,
        rawMessage: msg.text,
      });

      logger.error('pipeline', 'Erro ao converter link de afiliado Shopee', {
        canonicalUrl: resolved.canonicalUrl,
        error: reason,
      });
      this.emit('offerUpdated');
      return;
    }

    // Cascata de foto e enriquecimento da Shopee:
    // 1. Tenta foto limpa oficial + metadados via Open API (productOfferV2) ou OpenGraph público
    // 2. Se a Shopee bloquear (ou sem Open API), usa automaticamente a foto da mensagem do grupo fonte
    let imageBuffer: Buffer | null = null;
    let resolvedImageUrl: string | null = null;
    let shopeeSales: number | undefined;
    const finalParsed: ParsedOffer = { ...activeParsed };

    if (!isCouponPost) {
      const enriched = await this.shopeeGenerator.enrichProduct(
        {
          canonicalUrl: resolved.canonicalUrl,
          affiliateUrl,
          shopId: resolved.shopId,
          itemId: resolved.itemId,
          ogTitle: resolved.ogTitle,
          ogImageUrl: resolved.ogImageUrl,
        },
        settings,
      );
      shopeeSales = enriched.sales;

      if (enriched.fromOpenApi && enriched.price !== undefined) {
        const mismatch = detectPriceMismatch(
          parsed.currentPrice,
          enriched.price,
          enriched.title,
        );
        if (mismatch) {
          this.deps.offersRepo.insert({
            dedupKey: effectiveDedupKey,
            mlbId: null,
            sourceGroupJid: msg.remoteJid,
            sourceGroupName,
            originalUrl: primaryRawUrl,
            canonicalUrl: resolved.canonicalUrl,
            title: parsed.title,
            originalPrice: parsed.originalPrice,
            price: parsed.currentPrice,
            coupon: parsed.coupon,
            status: 'ERROR',
            reason: mismatch,
            rawMessage: msg.text,
          });
          logger.error(
            'pipeline',
            'Oferta Shopee bloqueada por divergência de produto/preço',
            { rawUrl: primaryRawUrl, mismatch },
          );
          this.emit('offerUpdated');
          return;
        }
      }

      const needsProductTitle = (t: string | null) =>
        !t || isLikelyPromotionalHook(t);

      if (needsProductTitle(finalParsed.title) && enriched.title) {
        if (
          finalParsed.title &&
          isLikelyPromotionalHook(finalParsed.title) &&
          !finalParsed.headline
        ) {
          finalParsed.headline = finalParsed.title;
        }
        finalParsed.title = enriched.title;
      }

      if (finalParsed.currentPrice === null && enriched.price !== undefined) {
        finalParsed.currentPrice = enriched.price;
      }

      if (enriched.imageUrl) {
        resolvedImageUrl = enriched.imageUrl;
        imageBuffer = await downloadImageFromUrl(enriched.imageUrl);
      }

      if (!imageBuffer && msg.hasImage) {
        imageBuffer = await this.deps.whatsapp.downloadImage(msg.raw);
      }
    }

    const renderedMessage = isCouponPost
      ? renderCouponTemplate(settings.couponTemplate, {
          ...finalParsed,
          link: affiliateUrl,
          store: 'shopee',
        })
      : renderOfferTemplate(settings.template, {
          ...finalParsed,
          link: affiliateUrl,
          store: 'shopee',
        });

    const scoreEval = isCouponPost
      ? null
      : evaluateOfferScore({
          originalPrice: finalParsed.originalPrice,
          currentPrice: finalParsed.currentPrice,
          coupon: finalParsed.coupon,
          notes: finalParsed.notes,
          isPriceDrop: Boolean(dedup.reason && /queda de preço/i.test(dedup.reason)),
          sales: shopeeSales,
        });

    const offerId = this.deps.offersRepo.insert({
      dedupKey: effectiveDedupKey,
      mlbId: null,
      sourceGroupJid: msg.remoteJid,
      sourceGroupName,
      originalUrl: primaryRawUrl,
      canonicalUrl: resolved.canonicalUrl,
      affiliateUrl,
      title: finalParsed.title,
      originalPrice: finalParsed.originalPrice,
      price: finalParsed.currentPrice,
      coupon: finalParsed.coupon,
      status: 'QUEUED',
      reason: isCouponPost ? 'Anúncio de cupom Shopee' : (dedup.reason ?? null),
      score: scoreEval ? scoreEval.score : null,
      scoreDetails: scoreEval ? formatOfferScoreDetails(scoreEval.parts) : null,
      rawMessage: msg.text,
      renderedMessage,
    });

    if (this.searchMatcher) {
      void this.searchMatcher
        .evaluateCandidateOffer({
          dedupKey: effectiveDedupKey,
          sourceGroupJid: msg.remoteJid,
          sourceGroupName,
          isMl: false,
          storeHost: 'shopee.com.br',
          originalUrl: primaryRawUrl,
          canonicalUrl: resolved.canonicalUrl,
          affiliateUrl,
          title: finalParsed.title,
          originalPrice: finalParsed.originalPrice,
          price: finalParsed.currentPrice,
          installments: finalParsed.installments,
          coupon: finalParsed.coupon,
          notes: finalParsed.notes,
          isCouponPost,
          imageUrl: resolvedImageUrl,
          imageBuffer,
          rawMessage: msg.text,
        })
        .catch((err) => {
          logger.error(
            'customSearch',
            'Erro ao avaliar oferta Shopee na busca customizada',
            { error: err instanceof Error ? err.message : String(err) },
          );
        });
    }

    const destGroup = settings.destinationGroup;

    // Cupons da Shopee também são enviados IMEDIATAMENTE fora da fila de ofertas
    if (isCouponPost) {
      await this.sendCouponImmediately({
        offerId,
        destGroup,
        renderedMessage,
        imageBuffer,
        affiliateUrl,
        reason: 'Anúncio de cupom Shopee (envio imediato)',
      });
      return;
    }

    const baseScore = scoreEval?.score ?? 0;
    const baseParts = scoreEval?.parts ?? [];

    this.deps.queue.enqueue({
      id: `offer-${offerId}`,
      offerId,
      kind: 'group_offer',
      dedupKey: effectiveDedupKey,
      baseScore,
      description: finalParsed.title || resolved.canonicalUrl,
      execute: async (scoreSnapshot) => {
        await this.deps.whatsapp.sendOffer(destGroup, renderedMessage, {
          buffer: imageBuffer,
        });
        const finalScore = scoreSnapshot?.effectiveScore ?? baseScore;
        const finalScoreDetails = formatOfferScoreDetails(baseParts, scoreSnapshot);
        this.deps.offersRepo.updateStatus(offerId, 'SENT', {
          affiliateUrl,
          renderedMessage,
          reason: dedup.reason ?? null,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        logger.info('pipeline', 'Oferta Shopee enviada com sucesso ao grupo destino', {
          offerId,
          destGroup,
          affiliateUrl,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        this.emit('offerUpdated');
      },
      onExpire: (ageMs, scoreSnapshot) => {
        const mins = Math.max(1, Math.round(ageMs / 60_000));
        const finalScore = scoreSnapshot?.effectiveScore ?? baseScore;
        const finalScoreDetails = formatOfferScoreDetails(baseParts, scoreSnapshot);
        this.deps.offersRepo.updateStatus(offerId, 'EXPIRED', {
          reason: `Expirou na fila após ${mins} min (limite: ${settings.maxQueueAgeMinutes} min)`,
          score: finalScore,
          scoreDetails: finalScoreDetails,
        });
        this.emit('offerUpdated');
      },
      onError: (err) => {
        this.deps.offersRepo.updateStatus(offerId, 'ERROR', {
          reason: err.message,
        });
        this.emit('offerUpdated');
      },
    });
    this.emit('offerUpdated');
    } finally {
      this.releaseCouponLocks(couponLockKeys);
    }
  }

  /**
   * Executa extração + conversão + enriquecimento em modo teste (Mercado Livre ou Shopee) sem enviar ao grupo destino.
   */
  async testConversion(rawTextOrUrl: string): Promise<TestConversionResult> {
    const mlUrls = extractMercadoLivreUrls(rawTextOrUrl);
    if (mlUrls.length === 0) {
      const shopeeUrls = extractShopeeUrls(rawTextOrUrl);
      if (shopeeUrls.length > 0) {
        return this.testShopeeConversion(rawTextOrUrl, shopeeUrls[0]);
      }
      throw new Error(
        'Nenhum link válido do Mercado Livre ou da Shopee encontrado no texto informado.',
      );
    }

    const settings = this.deps.settingsRepo.getAll();
    const resolved = await resolveAndSanitizeMlUrl(mlUrls[0]);
    const parsed = parseOfferMessage(rawTextOrUrl);
    const affiliateUrl = await this.deps.linkGenerator.generateAffiliateLink(
      resolved.canonicalUrl,
      settings.mlTag || undefined,
    );

    if (parsed.isCouponAnnouncement) {
      const renderedMessage = renderCouponTemplate(settings.couponTemplate, {
        ...parsed,
        link: affiliateUrl,
      });

      return {
        store: 'ml',
        resolved,
        parsed,
        affiliateUrl,
        renderedMessage,
        imageUrl: undefined,
      };
    }

    const enriched = await enrichFromMlPage(affiliateUrl, resolved.canonicalUrl);
    const parsedIsHookOnly = Boolean(
      parsed.title && isLikelyPromotionalHook(parsed.title),
    );
    const resolvedTitle = parsedIsHookOnly
      ? resolved.socialTitle || enriched.title || parsed.title || null
      : parsed.title || resolved.socialTitle || enriched.title || null;
    const merged: ParsedOffer = {
      ...parsed,
      headline:
        parsed.headline ||
        (parsedIsHookOnly && resolvedTitle && resolvedTitle !== parsed.title
          ? parsed.title
          : null),
      title: resolvedTitle,
      currentPrice:
        parsed.currentPrice !== null
          ? parsed.currentPrice
          : (enriched.price ?? null),
    };

    const renderedMessage = renderOfferTemplate(settings.template, {
      ...merged,
      link: affiliateUrl,
    });

    const rawImg = resolved.socialImageUrl || enriched.imageUrl;
    const highResImageUrl = rawImg
      ? rawImg.replace(/-[A-Z]\.(?:webp|jpg|jpeg|png)$/i, '-F.jpg')
      : undefined;

    return {
      store: 'ml',
      resolved,
      parsed: merged,
      affiliateUrl,
      renderedMessage,
      imageUrl: highResImageUrl,
    };
  }

  private async testShopeeConversion(
    rawTextOrUrl: string,
    rawShopeeUrl: string,
  ): Promise<TestConversionResult> {
    const settings = this.deps.settingsRepo.getAll();
    const resolved = await resolveAndSanitizeShopeeUrl(
      rawShopeeUrl,
      this.deps.shopeeFetch,
    );
    const parsed = parseOfferMessage(rawTextOrUrl, { store: 'shopee' });
    const affiliateUrl = await this.shopeeGenerator.generateAffiliateLink(
      resolved.canonicalUrl,
      settings,
    );

    if (parsed.isCouponAnnouncement) {
      const renderedMessage = renderCouponTemplate(settings.couponTemplate, {
        ...parsed,
        link: affiliateUrl,
        store: 'shopee',
      });

      return {
        store: 'shopee',
        resolved,
        parsed,
        affiliateUrl,
        renderedMessage,
        imageUrl: undefined,
      };
    }

    const enriched = await this.shopeeGenerator.enrichProduct(
      {
        canonicalUrl: resolved.canonicalUrl,
        affiliateUrl,
        shopId: resolved.shopId,
        itemId: resolved.itemId,
        ogTitle: resolved.ogTitle,
        ogImageUrl: resolved.ogImageUrl,
      },
      settings,
    );

    const parsedIsHookOnly = Boolean(
      parsed.title && isLikelyPromotionalHook(parsed.title),
    );
    const resolvedTitle = parsedIsHookOnly
      ? enriched.title || parsed.title || null
      : parsed.title || enriched.title || null;

    const merged: ParsedOffer = {
      ...parsed,
      headline:
        parsed.headline ||
        (parsedIsHookOnly && resolvedTitle && resolvedTitle !== parsed.title
          ? parsed.title
          : null),
      title: resolvedTitle,
      currentPrice:
        parsed.currentPrice !== null
          ? parsed.currentPrice
          : (enriched.price ?? null),
    };

    const renderedMessage = renderOfferTemplate(settings.template, {
      ...merged,
      link: affiliateUrl,
      store: 'shopee',
    });

    return {
      store: 'shopee',
      resolved,
      parsed: merged,
      affiliateUrl,
      renderedMessage,
      imageUrl: enriched.imageUrl,
    };
  }

  /**
   * Busca dados básicos (título, preço, foto) de QUALQUER loja para preencher o formulário de Envio Manual.
   */
  async fetchManualOfferMetadata(rawUrl: string): Promise<ManualOfferFetchResult> {
    const trimmed = rawUrl.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('Protocolo inválido');
      }
    } catch {
      throw new Error('Informe uma URL válida começando com http:// ou https://');
    }

    const isMl = isMercadoLivreUrl(trimmed);
    const isShopee = !isMl && isShopeeUrl(trimmed);
    const storeHost = parsedUrl.hostname.replace(/^www\./i, '');

    if (isMl) {
      const resolved = await resolveAndSanitizeMlUrl(trimmed);
      let title = resolved.socialTitle ?? null;
      let imageUrl = resolved.socialImageUrl ?? null;
      let price: number | null = null;
      let originalPrice: number | null = null;

      if (!title || !imageUrl || price === null) {
        const cookieHeader = this.deps.mlSession?.getCookieHeader() || undefined;
        const enriched = await enrichFromMlPage(
          trimmed,
          resolved.canonicalUrl,
          cookieHeader,
        );
        title = title || enriched.title || null;
        imageUrl = imageUrl || enriched.imageUrl || null;
        price = enriched.price ?? null;
        originalPrice = enriched.originalPrice ?? null;
      }

      if (imageUrl) {
        imageUrl = buildHighResMlImageCandidates(imageUrl)[0] ?? imageUrl;
      }

      return {
        url: trimmed,
        isMercadoLivre: true,
        isShopee: false,
        storeHost,
        canonicalUrl: resolved.canonicalUrl,
        title,
        price,
        originalPrice,
        imageUrl,
      };
    }

    if (isShopee) {
      const settings = this.deps.settingsRepo.getAll();
      const resolved = await resolveAndSanitizeShopeeUrl(
        trimmed,
        this.deps.shopeeFetch,
      );
      const enriched = await this.shopeeGenerator.enrichProduct(
        {
          canonicalUrl: resolved.canonicalUrl,
          shopId: resolved.shopId,
          itemId: resolved.itemId,
          ogTitle: resolved.ogTitle,
          ogImageUrl: resolved.ogImageUrl,
        },
        settings,
      );

      return {
        url: trimmed,
        isMercadoLivre: false,
        isShopee: true,
        storeHost: 'shopee.com.br',
        canonicalUrl: resolved.canonicalUrl,
        title: enriched.title ?? null,
        price: enriched.price ?? null,
        originalPrice: null,
        imageUrl: enriched.imageUrl ?? null,
      };
    }

    const enriched = await enrichGenericProductPage(trimmed);
    return {
      url: trimmed,
      isMercadoLivre: false,
      isShopee: false,
      storeHost,
      canonicalUrl: trimmed,
      title: enriched.title ?? null,
      price: enriched.price ?? null,
      originalPrice: enriched.originalPrice ?? null,
      imageUrl: enriched.imageUrl ?? null,
    };
  }

  /**
   * Envia uma oferta manual de QUALQUER loja diretamente para o grupo destino.
   * - Se for Mercado Livre (e convertIfMl !== false), converte automaticamente para o link de afiliado do usuário.
   * - Se for qualquer outra loja (Amazon, Shopee, Magalu, Kabum, etc.), mantém o link original e envia formatado.
   */
  async sendManualOffer(input: ManualOfferInput): Promise<ManualOfferSendResult> {
    const trimmedUrl = input.url.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmedUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('URL inválida');
      }
    } catch {
      throw new Error('Informe uma URL válida começando com http:// ou https://');
    }

    const settings = this.deps.settingsRepo.getAll();
    if (!settings.destinationGroup) {
      throw new Error(
        'Grupo destino não configurado. Selecione seu grupo na aba "Grupos" primeiro.',
      );
    }

    const isMl = isMercadoLivreUrl(trimmedUrl);
    const isShopee = !isMl && isShopeeUrl(trimmedUrl);
    const shouldConvertMl = isMl && input.convertIfMl !== false;
    const shouldConvertShopee =
      isShopee &&
      input.convertIfMl !== false &&
      this.shopeeGenerator.hasAnyCredentials(settings);

    let finalUrl = trimmedUrl;
    let canonicalUrl = trimmedUrl;
    let mlbId: string | null = null;
    let dedupKey = `manual:${parsedUrl.hostname.toLowerCase()}${parsedUrl.pathname}`;
    let convertedToAffiliate = false;
    let fallbackTitle: string | null = null;
    let fallbackImageUrl: string | null = null;
    let fallbackPrice: number | null = null;

    if (isMl) {
      const resolved = await resolveAndSanitizeMlUrl(trimmedUrl);
      canonicalUrl = resolved.canonicalUrl;
      mlbId = resolved.mlbId;
      dedupKey = resolved.dedupKey;
      fallbackTitle = resolved.socialTitle ?? null;
      fallbackImageUrl = resolved.socialImageUrl ?? null;

      if (shouldConvertMl) {
        finalUrl = await this.deps.linkGenerator.generateAffiliateLink(
          resolved.canonicalUrl,
          settings.mlTag || undefined,
        );
        convertedToAffiliate = true;
      }

      if (!input.imageUrl && !input.imageBuffer && !fallbackImageUrl) {
        const enriched = await enrichFromMlPage(finalUrl, resolved.canonicalUrl);
        fallbackImageUrl = enriched.imageUrl ?? null;
        fallbackTitle = fallbackTitle || enriched.title || null;
        fallbackPrice = enriched.price ?? null;
      }
    } else if (isShopee) {
      const resolved = await resolveAndSanitizeShopeeUrl(
        trimmedUrl,
        this.deps.shopeeFetch,
      );
      canonicalUrl = resolved.canonicalUrl;
      dedupKey = resolved.dedupKey;

      if (shouldConvertShopee) {
        finalUrl = await this.shopeeGenerator.generateAffiliateLink(
          resolved.canonicalUrl,
          settings,
        );
        convertedToAffiliate = true;
      }

      if (!input.title || (!input.imageUrl && !input.imageBuffer)) {
        const enriched = await this.shopeeGenerator.enrichProduct(
          {
            canonicalUrl: resolved.canonicalUrl,
            affiliateUrl: finalUrl,
            shopId: resolved.shopId,
            itemId: resolved.itemId,
            ogTitle: resolved.ogTitle,
            ogImageUrl: resolved.ogImageUrl,
          },
          settings,
        );
        fallbackTitle = enriched.title ?? null;
        fallbackImageUrl = enriched.imageUrl ?? null;
        fallbackPrice = enriched.price ?? null;
      }
    } else if (!input.title || (!input.imageUrl && !input.imageBuffer)) {
      const enriched = await enrichGenericProductPage(trimmedUrl);
      fallbackTitle = enriched.title ?? null;
      fallbackImageUrl = enriched.imageUrl ?? null;
      fallbackPrice = enriched.price ?? null;
    }

    const finalOffer: ParsedOffer = {
      title: input.title?.trim() || fallbackTitle || 'Oferta Especial',
      originalPrice:
        input.originalPrice !== undefined ? input.originalPrice : null,
      currentPrice:
        input.currentPrice !== undefined && input.currentPrice !== null
          ? input.currentPrice
          : fallbackPrice,
      installments: input.installments?.trim() || null,
      coupon: input.coupon?.trim() || null,
      notes: input.notes?.trim() || null,
    };

    const renderedMessage = renderOfferTemplate(settings.template, {
      ...finalOffer,
      link: finalUrl,
      store: isMl ? 'ml' : isShopee ? 'shopee' : 'other',
    });

    let imageBuffer: Buffer | null = input.imageBuffer ?? null;
    const chosenImageUrl =
      input.imageUrl !== undefined ? input.imageUrl?.trim() || null : fallbackImageUrl;

    if (!imageBuffer && chosenImageUrl) {
      imageBuffer = await downloadImageFromUrl(chosenImageUrl);
    }

    await this.deps.whatsapp.sendOffer(settings.destinationGroup, renderedMessage, {
      buffer: imageBuffer,
    });

    const sourceLabel = isMl
      ? 'Envio Manual (ML)'
      : isShopee
        ? 'Envio Manual (Shopee)'
        : `Envio Manual (${parsedUrl.hostname.replace(/^www\./i, '')})`;

    const offerId = this.deps.offersRepo.insert({
      dedupKey,
      mlbId,
      sourceGroupJid: 'manual',
      sourceGroupName: sourceLabel,
      originalUrl: trimmedUrl,
      canonicalUrl,
      affiliateUrl: finalUrl,
      title: finalOffer.title,
      originalPrice: finalOffer.originalPrice,
      price: finalOffer.currentPrice,
      coupon: finalOffer.coupon,
      status: 'SENT',
      reason: convertedToAffiliate
        ? isShopee
          ? 'Envio manual (convertido para afiliado Shopee)'
          : 'Envio manual (convertido para afiliado ML)'
        : 'Envio manual (outra loja)',
      rawMessage: trimmedUrl,
      renderedMessage,
    });

    logger.info('pipeline', 'Oferta manual enviada com sucesso ao grupo destino', {
      offerId,
      store: parsedUrl.hostname,
      convertedToAffiliate,
      finalUrl,
    });
    this.emit('offerUpdated');

    if (this.searchMatcher) {
      void this.searchMatcher
        .evaluateCandidateOffer({
          dedupKey,
          sourceGroupJid: 'manual',
          sourceGroupName: sourceLabel,
          isMl,
          storeHost: isShopee
            ? 'shopee.com.br'
            : parsedUrl.hostname.replace(/^www\./i, ''),
          originalUrl: trimmedUrl,
          canonicalUrl,
          affiliateUrl: finalUrl,
          title: finalOffer.title,
          originalPrice: finalOffer.originalPrice,
          price: finalOffer.currentPrice,
          installments: finalOffer.installments,
          coupon: finalOffer.coupon,
          notes: finalOffer.notes,
          isCouponPost: false,
          imageUrl: chosenImageUrl,
          imageBuffer,
          rawMessage: `${finalOffer.title || ''} ${finalOffer.notes || ''} ${trimmedUrl}`.trim(),
        })
        .catch((err) => {
          logger.error('customSearch', 'Erro ao avaliar oferta manual na busca customizada', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    return {
      offerId,
      isMercadoLivre: isMl,
      isShopee,
      convertedToAffiliate,
      finalUrl,
      renderedMessage,
      hasImage: Boolean(imageBuffer),
    };
  }

  /**
   * Encaminha mensagens de grupos extras (ou de outras lojas nos grupos fonte)
   * exclusivamente para o pool e matching da busca customizada, sem publicar no grupo destino.
   */
  private async forwardToCustomSearchOnly(
    msg: IncomingWhatsAppMessage,
    sourceGroupName: string,
    mlUrls: string[],
  ): Promise<void> {
    if (!this.searchMatcher) return;

    const productUrls = mlUrls.length > 0 ? mlUrls : extractProductUrls(msg.text);
    if (productUrls.length === 0) return;

    const primaryUrl = productUrls[0];
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(primaryUrl);
    } catch {
      return;
    }

    const isMl = mlUrls.length > 0 || isMercadoLivreUrl(primaryUrl);
    const storeHost = parsedUrl.hostname.replace(/^www\./i, '').toLowerCase();
    const parsed = parseOfferMessage(msg.text);
    const isCouponPost = Boolean(parsed.isCouponAnnouncement);

    const dedupKey = isCouponPost && parsed.coupon
      ? `coupon:${parsed.coupon.toUpperCase()}`
      : `cs:${storeHost}${parsedUrl.pathname.replace(/\/+$/, '')}`;

    let imageBuffer: Buffer | null = null;
    if (!isMl && msg.hasImage) {
      imageBuffer = await this.deps.whatsapp.downloadImage(msg.raw);
    }

    await this.searchMatcher.evaluateCandidateOffer({
      dedupKey,
      sourceGroupJid: msg.remoteJid,
      sourceGroupName,
      isMl,
      storeHost,
      originalUrl: primaryUrl,
      canonicalUrl: null,
      affiliateUrl: null,
      title: parsed.title,
      originalPrice: parsed.originalPrice,
      price: parsed.currentPrice,
      installments: parsed.installments,
      coupon: parsed.coupon,
      notes: parsed.notes,
      isCouponPost,
      imageUrl: null,
      imageBuffer,
      rawMessage: msg.text,
    });
  }

  /**
   * Conversão preguiçosa (sob demanda) de uma oferta ML vinda de grupo extra
   * somente quando ela dá match com uma busca customizada ativa.
   */
  async prepareMlOfferOnDemand(
    rawUrl: string,
    rawText: string,
    fallbackTitle: string | null,
    fallbackPrice: number | null,
  ): Promise<PreparedMlDelivery | null> {
    const settings = this.deps.settingsRepo.getAll();
    const resolved = await resolveAndSanitizeMlUrl(rawUrl);
    const parsed = parseOfferMessage(rawText);

    const mismatch = detectPriceMismatch(
      parsed.currentPrice ?? fallbackPrice,
      resolved.socialPrice,
      resolved.socialTitle,
    );
    if (mismatch) {
      logger.warn('customSearch', 'Oferta ML sob demanda bloqueada por divergência de preço', {
        rawUrl,
        mismatch,
      });
      return null;
    }

    const affiliateUrl = await this.deps.linkGenerator.generateAffiliateLink(
      resolved.canonicalUrl,
      settings.mlTag || undefined,
    );

    const rawCandidateTitle = fallbackTitle || parsed.title || null;
    const needsProductTitle = (t: string | null) =>
      !t || isLikelyPromotionalHook(t);
    let title =
      (needsProductTitle(rawCandidateTitle)
        ? resolved.socialTitle || rawCandidateTitle
        : rawCandidateTitle) || null;
    let price = fallbackPrice ?? parsed.currentPrice ?? null;
    let cleanMlImageUrl = resolved.socialImageUrl ?? null;

    if (!cleanMlImageUrl || needsProductTitle(title)) {
      const enriched = await enrichFromMlPage(affiliateUrl, resolved.canonicalUrl);
      cleanMlImageUrl = cleanMlImageUrl || enriched.imageUrl || null;
      if (needsProductTitle(title) && enriched.title) {
        title = enriched.title;
      }
      if (price === null && enriched.price !== undefined) {
        price = enriched.price;
      }
    }

    const imageBuffer = cleanMlImageUrl
      ? await downloadBestMlImage(cleanMlImageUrl)
      : null;

    return {
      canonicalUrl: resolved.canonicalUrl,
      affiliateUrl,
      title,
      price,
      imageBuffer,
      imageUrl: cleanMlImageUrl,
    };
  }

  /**
   * Conversão preguiçosa (sob demanda) de uma oferta da Shopee vinda de grupo extra
   * quando ela dá match com uma busca customizada ativa e há credenciais da Shopee configuradas.
   */
  async prepareShopeeOfferOnDemand(
    rawUrl: string,
    rawText: string,
    fallbackTitle: string | null,
    fallbackPrice: number | null,
  ): Promise<PreparedMlDelivery | null> {
    const settings = this.deps.settingsRepo.getAll();
    if (!this.shopeeGenerator.hasAnyCredentials(settings)) {
      return null;
    }

    const resolved = await resolveAndSanitizeShopeeUrl(
      rawUrl,
      this.deps.shopeeFetch,
    );
    const parsed = parseOfferMessage(rawText, { store: 'shopee' });

    const affiliateUrl = await this.shopeeGenerator.generateAffiliateLink(
      resolved.canonicalUrl,
      settings,
    );

    const enriched = await this.shopeeGenerator.enrichProduct(
      {
        canonicalUrl: resolved.canonicalUrl,
        affiliateUrl,
        shopId: resolved.shopId,
        itemId: resolved.itemId,
        ogTitle: resolved.ogTitle,
        ogImageUrl: resolved.ogImageUrl,
      },
      settings,
    );

    if (enriched.fromOpenApi && enriched.price !== undefined) {
      const mismatch = detectPriceMismatch(
        parsed.currentPrice ?? fallbackPrice,
        enriched.price,
        enriched.title,
      );
      if (mismatch) {
        logger.warn(
          'customSearch',
          'Oferta Shopee sob demanda bloqueada por divergência de preço',
          { rawUrl, mismatch },
        );
        return null;
      }
    }

    const rawCandidateTitle = fallbackTitle || parsed.title || null;
    const needsProductTitle = (t: string | null) =>
      !t || isLikelyPromotionalHook(t);
    const title =
      (needsProductTitle(rawCandidateTitle)
        ? enriched.title || rawCandidateTitle
        : rawCandidateTitle) || null;
    const price = fallbackPrice ?? parsed.currentPrice ?? enriched.price ?? null;
    const imageUrl = enriched.imageUrl ?? null;
    const imageBuffer = imageUrl ? await downloadImageFromUrl(imageUrl) : null;

    return {
      canonicalUrl: resolved.canonicalUrl,
      affiliateUrl,
      title,
      price,
      imageBuffer,
      imageUrl,
    };
  }
}
