import { createHash } from 'node:crypto';
import type { BotSettings } from '../config/defaults.js';
import { enrichGenericProductPage, type PageEnrichmentResult } from '../ml/pageEnricher.js';
import type { FetchLike } from '../ml/urlUtils.js';
import { logger } from '../utils/logger.js';
import { isShopeeUrl, sanitizeShopeeUrl } from './urlUtils.js';

export const SHOPEE_OPEN_API_ENDPOINT =
  'https://open-api.affiliate.shopee.com.br/graphql';

export type ShopeeMode =
  | 'OPEN_API'
  | 'DIRECT_ID'
  | 'NOT_CONFIGURED'
  | 'DISABLED';

export type ShopeeConversionMethod =
  | 'OPEN_API'
  | 'DIRECT_ID'
  | 'DIRECT_ID_FALLBACK';

export interface ShopeeStatus {
  enabled: boolean;
  ready: boolean;
  mode: ShopeeMode;
  hasOpenApi: boolean;
  hasAffiliateId: boolean;
  affiliateId: string;
  appId: string;
  subId: string;
  summary: string;
}

export interface ShopeeConversionOutput {
  affiliateUrl: string;
  method: ShopeeConversionMethod;
}

export interface ShopeeCredentialsInput {
  shopeeEnabled?: boolean;
  shopeeAffiliateId?: string;
  shopeeAppId?: string;
  shopeeSecret?: string;
  shopeeSubId?: string;
}

/**
 * Calcula a assinatura SHA-256 exigida pela Open API de Afiliados da Shopee:
 * SHA256(AppId + Timestamp + PayloadJSON + Secret)
 */
export function computeShopeeSignature(
  appId: string,
  timestamp: number,
  payloadJson: string,
  secret: string,
): string {
  return createHash('sha256')
    .update(`${appId}${timestamp}${payloadJson}${secret}`, 'utf8')
    .digest('hex');
}

export function buildShopeeAuthHeader(
  appId: string,
  timestamp: number,
  payloadJson: string,
  secret: string,
): string {
  const sig = computeShopeeSignature(appId, timestamp, payloadJson, secret);
  return `SHA256 Credential=${appId},Timestamp=${timestamp},Signature=${sig}`;
}

export function normalizeShopeeSubIds(rawSubId?: string): string[] {
  if (!rawSubId || !rawSubId.trim()) return [];
  return rawSubId
    .split(/[,;\s]+/)
    .map((s) => s.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50))
    .filter(Boolean)
    .slice(0, 5);
}

/**
 * Monta o link rastreável oficial da Shopee (`an_redir`) usando apenas o ID numérico de Afiliado.
 * Funciona imediatamente sem navegador, sem cookies e sem precisar aguardar liberação da Open API.
 */
export function buildDirectAnRedirLink(
  cleanUrl: string,
  affiliateId: string,
  rawSubId?: string,
): string {
  const trimmedId = affiliateId.trim();
  if (!trimmedId) {
    throw new Error('ID de Afiliado da Shopee não configurado.');
  }

  const sanitizedOrigin = sanitizeShopeeUrl(cleanUrl);
  const subIds = normalizeShopeeSubIds(rawSubId);
  const params = new URLSearchParams();
  params.set('origin_link', sanitizedOrigin);
  params.set('affiliate_id', trimmedId);
  if (subIds.length > 0) {
    params.set('sub_id', subIds.join('-'));
  }

  return `https://s.shopee.com.br/an_redir?${params.toString()}`;
}

function cleanShopeeHtmlTitle(rawTitle?: string): string | undefined {
  if (!rawTitle) return undefined;
  const cleaned = rawTitle
    .replace(/^compre\s+/i, '')
    .replace(/\s+na\s+shopee\s+brasil!?.*$/i, '')
    .replace(/\s*\|\s*shopee(?:\s+brasil)?.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    cleaned.length < 4 ||
    /^(?:shopee(?:\s+brasil)?|fa[cç]a\s+login|login|verifique|ops!?)$/i.test(cleaned)
  ) {
    return undefined;
  }
  return cleaned;
}

function isUsableShopeeImageUrl(rawImageUrl?: string): boolean {
  if (!rawImageUrl || !/^https?:\/\//i.test(rawImageUrl)) return false;
  // Descarta logos estáticos genéricos da home/login da Shopee
  if (/shopee-pcmall-live-sg\/assets|favicon|logo_shopee/i.test(rawImageUrl)) {
    return false;
  }
  return true;
}

export class ShopeeLinkGenerator {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  getStatus(
    settings: Pick<
      BotSettings,
      | 'shopeeEnabled'
      | 'shopeeAffiliateId'
      | 'shopeeAppId'
      | 'shopeeSecret'
      | 'shopeeSubId'
    >,
  ): ShopeeStatus {
    const affiliateId = (settings.shopeeAffiliateId || '').trim();
    const appId = (settings.shopeeAppId || '').trim();
    const secret = (settings.shopeeSecret || '').trim();
    const subId = (settings.shopeeSubId || '').trim();

    const hasOpenApi = Boolean(appId && secret);
    const hasAffiliateId = Boolean(affiliateId);
    const enabled = Boolean(settings.shopeeEnabled);

    if (!enabled) {
      return {
        enabled: false,
        ready: false,
        mode: 'DISABLED',
        hasOpenApi,
        hasAffiliateId,
        affiliateId,
        appId,
        subId,
        summary: hasOpenApi || hasAffiliateId
          ? 'Desativada (credenciais salvas)'
          : 'Desativada',
      };
    }

    if (hasOpenApi) {
      return {
        enabled: true,
        ready: true,
        mode: 'OPEN_API',
        hasOpenApi,
        hasAffiliateId,
        affiliateId,
        appId,
        subId,
        summary: hasAffiliateId
          ? 'Ativa — Open API Oficial + fallback por ID'
          : 'Ativa — Open API Oficial (links curtos)',
      };
    }

    if (hasAffiliateId) {
      return {
        enabled: true,
        ready: true,
        mode: 'DIRECT_ID',
        hasOpenApi: false,
        hasAffiliateId: true,
        affiliateId,
        appId,
        subId,
        summary: `Ativa — Link Direto (ID ${affiliateId})`,
      };
    }

    return {
      enabled: true,
      ready: false,
      mode: 'NOT_CONFIGURED',
      hasOpenApi: false,
      hasAffiliateId: false,
      affiliateId,
      appId,
      subId,
      summary: 'Faltam credenciais (informe ID de Afiliado ou Open API)',
    };
  }

  hasAnyCredentials(creds: ShopeeCredentialsInput): boolean {
    const hasOpenApi = Boolean(
      creds.shopeeAppId?.trim() && creds.shopeeSecret?.trim(),
    );
    const hasAffiliateId = Boolean(creds.shopeeAffiliateId?.trim());
    return hasOpenApi || hasAffiliateId;
  }

  /**
   * Executa uma chamada GraphQL autenticada na Open API oficial da Shopee Brasil.
   */
  private async executeGraphQl<TData>(
    query: string,
    appId: string,
    secret: string,
  ): Promise<TData> {
    const payloadJson = JSON.stringify({ query });
    const timestamp = Math.floor(Date.now() / 1000);
    const authHeader = buildShopeeAuthHeader(
      appId.trim(),
      timestamp,
      payloadJson,
      secret.trim(),
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    let response: Response;
    try {
      response = await this.fetchImpl(SHOPEE_OPEN_API_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: authHeader,
        },
        body: payloadJson,
      });
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    let parsed: {
      data?: TData;
      errors?: Array<{ message?: string; extensions?: unknown }>;
    };

    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      throw new Error(
        `Resposta inválida da Open API Shopee (HTTP ${response.status}): ${rawText.slice(0, 180)}`,
      );
    }

    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const msg = parsed.errors
        .map((e) => e.message || 'Erro desconhecido na Open API Shopee')
        .join('; ');
      throw new Error(msg);
    }

    if (!response.ok || !parsed.data) {
      throw new Error(
        `Falha HTTP ${response.status} na Open API Shopee: ${rawText.slice(0, 180)}`,
      );
    }

    return parsed.data;
  }

  /**
   * Gera link de afiliado da Shopee:
   * 1. Tenta `generateShortLink` via Open API oficial (retorna `https://s.shopee.com.br/xxxxx`).
   * 2. Se Open API não estiver configurada (ou oscilar quando há Affiliate ID), usa `an_redir` oficial.
   */
  async generateAffiliateLink(
    cleanUrl: string,
    creds: ShopeeCredentialsInput,
  ): Promise<string> {
    const res = await this.generateAffiliateLinkDetailed(cleanUrl, creds);
    return res.affiliateUrl;
  }

  async generateAffiliateLinkDetailed(
    cleanUrl: string,
    creds: ShopeeCredentialsInput,
  ): Promise<ShopeeConversionOutput> {
    if (!isShopeeUrl(cleanUrl)) {
      throw new Error(`URL informada não pertence à Shopee: ${cleanUrl}`);
    }

    const sanitizedOrigin = sanitizeShopeeUrl(cleanUrl);
    const appId = (creds.shopeeAppId || '').trim();
    const secret = (creds.shopeeSecret || '').trim();
    const affiliateId = (creds.shopeeAffiliateId || '').trim();
    const subIds = normalizeShopeeSubIds(creds.shopeeSubId);

    if (appId && secret) {
      const subIdsLiteral =
        subIds.length > 0 ? `, subIds: ${JSON.stringify(subIds)}` : '';
      const mutation = `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(sanitizedOrigin)}${subIdsLiteral} }) { shortLink } }`;

      try {
        const data = await this.executeGraphQl<{
          generateShortLink?: { shortLink?: string };
        }>(mutation, appId, secret);

        const shortLink = data.generateShortLink?.shortLink?.trim();
        if (!shortLink) {
          throw new Error('Open API Shopee não retornou shortLink.');
        }

        logger.info('shopee:converter', 'Link curto gerado via Open API Shopee', {
          shortLink,
        });
        return { affiliateUrl: shortLink, method: 'OPEN_API' };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (affiliateId) {
          logger.warn(
            'shopee:converter',
            'Falha na Open API Shopee; aplicando fallback automático via an_redir',
            { error: reason },
          );
          const fallbackUrl = buildDirectAnRedirLink(
            sanitizedOrigin,
            affiliateId,
            creds.shopeeSubId,
          );
          return { affiliateUrl: fallbackUrl, method: 'DIRECT_ID_FALLBACK' };
        }
        throw new Error(`Erro na Open API Shopee: ${reason}`);
      }
    }

    if (affiliateId) {
      const directUrl = buildDirectAnRedirLink(
        sanitizedOrigin,
        affiliateId,
        creds.shopeeSubId,
      );
      logger.info(
        'shopee:converter',
        'Link de afiliado gerado via ID Direto (an_redir)',
        { affiliateId },
      );
      return { affiliateUrl: directUrl, method: 'DIRECT_ID' };
    }

    throw new Error(
      'Credenciais da Shopee não configuradas. Preencha seu ID de Afiliado ou App ID + Secret no Painel Web.',
    );
  }

  /**
   * Busca título limpo, imagem oficial sem marca d'água e preço direto na Open API (`productOfferV2`)
   * quando `App ID` + `Secret` estão configurados. Nunca propaga erro fatal.
   */
  async fetchProductOfferMetadata(
    ids: { shopId?: string | null; itemId?: string | null },
    creds: ShopeeCredentialsInput,
  ): Promise<PageEnrichmentResult & { sales?: number }> {
    const appId = (creds.shopeeAppId || '').trim();
    const secret = (creds.shopeeSecret || '').trim();
    const itemId = (ids.itemId || '').trim();
    const shopId = (ids.shopId || '').trim();

    if (!appId || !secret || !/^\d+$/.test(itemId)) {
      return {};
    }

    const queries = [
      ...(shopId && /^\d+$/.test(shopId)
        ? [
            `query { productOfferV2(shopId: ${shopId}, itemId: ${itemId}, limit: 1) { nodes { productName imageUrl priceMin sales } } }`,
          ]
        : []),
      `query { productOfferV2(itemId: ${itemId}, limit: 1) { nodes { productName imageUrl priceMin sales } } }`,
    ];

    for (const q of queries) {
      try {
        const data = await this.executeGraphQl<{
          productOfferV2?: {
            nodes?: Array<{
              productName?: string;
              imageUrl?: string;
              priceMin?: string | number;
              sales?: string | number;
            }>;
          };
        }>(q, appId, secret);

        const node = data.productOfferV2?.nodes?.[0];
        if (!node) continue;

        const title = node.productName?.trim() || undefined;
        const imageUrl = isUsableShopeeImageUrl(node.imageUrl)
          ? node.imageUrl!.trim()
          : undefined;

        let price: number | undefined;
        if (node.priceMin !== undefined && node.priceMin !== null) {
          const parsedPrice = Number(
            String(node.priceMin).replace(',', '.').replace(/[^\d.]/g, ''),
          );
          if (Number.isFinite(parsedPrice) && parsedPrice > 0) {
            price = Math.round(parsedPrice * 100) / 100;
          }
        }

        let sales: number | undefined;
        if (node.sales !== undefined && node.sales !== null) {
          const parsedSales = Number(node.sales);
          if (Number.isFinite(parsedSales) && parsedSales >= 0) {
            sales = Math.round(parsedSales);
          }
        }

        if (title || imageUrl || price !== undefined || sales !== undefined) {
          return { title, imageUrl, price, sales };
        }
      } catch (err) {
        logger.debug(
          'shopee:enricher',
          'Consulta productOfferV2 não retornou metadados (seguindo para fallback)',
          {
            itemId,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
    }

    return {};
  }

  /**
   * Tenta enriquecer produto da Shopee primeiro via Open API (`productOfferV2`)
   * e, se indisponível, tenta OpenGraph público filtrando páginas de bloqueio/login.
   */
  async enrichProduct(
    urls: {
      canonicalUrl: string;
      affiliateUrl?: string;
      shopId?: string | null;
      itemId?: string | null;
      ogTitle?: string;
      ogImageUrl?: string;
    },
    creds: ShopeeCredentialsInput,
  ): Promise<PageEnrichmentResult & { fromOpenApi: boolean; sales?: number }> {
    const apiMeta = await this.fetchProductOfferMetadata(
      { shopId: urls.shopId, itemId: urls.itemId },
      creds,
    );

    if (apiMeta.imageUrl && apiMeta.title) {
      return { ...apiMeta, fromOpenApi: true };
    }

    let htmlTitle = cleanShopeeHtmlTitle(urls.ogTitle);
    let htmlImage = isUsableShopeeImageUrl(urls.ogImageUrl)
      ? urls.ogImageUrl
      : undefined;
    let htmlPrice: number | undefined;

    if (!htmlImage || !htmlTitle) {
      const generic = await enrichGenericProductPage(urls.canonicalUrl);
      htmlTitle = htmlTitle || cleanShopeeHtmlTitle(generic.title);
      if (!htmlImage && isUsableShopeeImageUrl(generic.imageUrl)) {
        htmlImage = generic.imageUrl;
      }
      htmlPrice = generic.price;
    }

    return {
      title: apiMeta.title ?? htmlTitle,
      imageUrl: apiMeta.imageUrl ?? htmlImage,
      price: apiMeta.price ?? htmlPrice,
      sales: apiMeta.sales,
      fromOpenApi: Boolean(
        apiMeta.title || apiMeta.imageUrl || apiMeta.price !== undefined,
      ),
    };
  }

  /**
   * Valida as credenciais informadas gerando um link real de teste (Open API ou an_redir).
   */
  async testConnection(creds: ShopeeCredentialsInput): Promise<{
    mode: ShopeeConversionMethod;
    sampleLink: string;
    message: string;
  }> {
    const sampleOrigin = 'https://shopee.com.br/m/cupons-diarios';
    const appId = (creds.shopeeAppId || '').trim();
    const secret = (creds.shopeeSecret || '').trim();
    const affiliateId = (creds.shopeeAffiliateId || '').trim();

    if (appId && secret) {
      // No teste explícito de credenciais, se o usuário preencheu App ID + Secret,
      // queremos validar de verdade a Open API (sem mascarar erro de chave errada com fallback!)
      const subIds = normalizeShopeeSubIds(creds.shopeeSubId);
      const subIdsLiteral =
        subIds.length > 0 ? `, subIds: ${JSON.stringify(subIds)}` : '';
      const mutation = `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(sampleOrigin)}${subIdsLiteral} }) { shortLink } }`;

      const data = await this.executeGraphQl<{
        generateShortLink?: { shortLink?: string };
      }>(mutation, appId, secret);

      const shortLink = data.generateShortLink?.shortLink?.trim();
      if (!shortLink) {
        throw new Error('Open API respondeu sem shortLink.');
      }

      return {
        mode: 'OPEN_API',
        sampleLink: shortLink,
        message: `Open API Shopee validada com sucesso! Link curto gerado: ${shortLink}`,
      };
    }

    if (affiliateId) {
      const directLink = buildDirectAnRedirLink(
        sampleOrigin,
        affiliateId,
        creds.shopeeSubId,
      );
      return {
        mode: 'DIRECT_ID',
        sampleLink: directLink,
        message: `Modo Link Direto pronto com ID ${affiliateId}! (Quando tiver App ID + Secret liberados na Open API, preencha para encurtar automaticamente).`,
      };
    }

    throw new Error(
      'Informe pelo menos o seu ID de Afiliado Shopee (ou App ID + Secret da Open API) antes de testar.',
    );
  }
}
