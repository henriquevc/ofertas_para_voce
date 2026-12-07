import {
  SHOPEE_ALLOWED_HOST_PATTERNS,
  SHOPEE_IGNORED_HOST_PATTERNS,
  SHOPEE_TRACKING_QUERY_PARAMS,
  TRACKING_QUERY_PARAMS,
  USER_AGENT,
} from '../config/defaults.js';
import type { FetchLike } from '../ml/urlUtils.js';

export type ShopeeUrlKind = 'product' | 'special';

export interface ShopeeProductIds {
  shopId: string;
  itemId: string;
}

export interface ResolvedShopeeUrl {
  originalUrl: string;
  resolvedUrl: string;
  canonicalUrl: string;
  shopId: string | null;
  itemId: string | null;
  kind: ShopeeUrlKind;
  dedupKey: string;
  ogImageUrl?: string;
  ogTitle?: string;
}

const URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION_REGEX = /[),.;!?*_~\]}>]+$/;

const RESERVED_FIRST_PATH_SEGMENTS = new Set([
  'product',
  'opaanlp',
  'universal-link',
  'an_redir',
  'm',
  'search',
  'buyer',
  'seller',
  'verify',
  'legaldoc',
  'campaigns',
  'daily_discover',
  'flash_sale',
  'cart',
  'checkout',
  'user',
  'web',
]);

export function isShopeeHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (SHOPEE_IGNORED_HOST_PATTERNS.some((p) => p.test(normalized))) {
    return false;
  }
  return SHOPEE_ALLOWED_HOST_PATTERNS.some((p) => p.test(normalized));
}

export function isShopeeShortenerHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 's.shopee.com.br' ||
    /(^|\.)shope\.ee$/i.test(normalized) ||
    /(^|\.)shp\.ee$/i.test(normalized)
  );
}

export function isShopeeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      isShopeeHost(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Extrai apenas URLs pertencentes aos domínios oficiais da Shopee Brasil (incluindo encurtadores s.shopee.com.br, shope.ee, shp.ee).
 */
export function extractShopeeUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(URL_REGEX) ?? [];
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_PUNCTUATION_REGEX, '');
    if (!isShopeeUrl(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      urls.push(cleaned);
    }
  }

  return urls;
}

function isLoginOrAntiBotWall(url: URL): boolean {
  return /^\/(?:buyer\/login|verify\/|captcha|security_check)/i.test(url.pathname);
}

/**
 * Desencapsula redirecionadores intermediários da Shopee (`an_redir`, `universal-link` e paredes `/buyer/login?next=...`)
 * sem precisar fazer requisições HTTP extras que cairiam em bloqueio anti-bot.
 */
export function unwrapShopeeIntermediateUrl(rawUrl: string): {
  url: string;
  hitWall: boolean;
} {
  let current = rawUrl;
  let hitWall = false;

  for (let i = 0; i < 5; i += 1) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      break;
    }

    // 1. Parede de login/verificação: resgata ?next=... se existir e sinaliza parada
    if (isLoginOrAntiBotWall(parsed)) {
      hitWall = true;
      const nextParam =
        parsed.searchParams.get('next') ||
        parsed.searchParams.get('redirect') ||
        parsed.searchParams.get('origin_link');
      if (nextParam) {
        try {
          const candidate = new URL(nextParam, 'https://shopee.com.br').toString();
          if (isShopeeUrl(candidate) && !isLoginOrAntiBotWall(new URL(candidate))) {
            current = candidate;
            continue;
          }
        } catch {
          // mantém atual
        }
      }
      break;
    }

    // 2. Link de afiliado direto /an_redir?origin_link=...
    if (/^\/an_redir\/?$/i.test(parsed.pathname)) {
      const origin =
        parsed.searchParams.get('origin_link') ||
        parsed.searchParams.get('url') ||
        parsed.searchParams.get('redir');
      if (origin) {
        try {
          const candidate = new URL(origin, 'https://shopee.com.br').toString();
          if (isShopeeUrl(candidate) && candidate !== current) {
            current = candidate;
            continue;
          }
        } catch {
          // segue
        }
      }
    }

    // 3. Universal link: /universal-link/product/123/456 ou ?redir=...
    if (/^\/universal-link(?:\/|$)/i.test(parsed.pathname)) {
      const embedded =
        parsed.searchParams.get('redir') ||
        parsed.searchParams.get('origin_link') ||
        parsed.searchParams.get('url');
      if (embedded) {
        try {
          const candidate = new URL(embedded, 'https://shopee.com.br').toString();
          if (isShopeeUrl(candidate) && candidate !== current) {
            current = candidate;
            continue;
          }
        } catch {
          // segue para remover prefixo /universal-link
        }
      }

      const strippedPath = parsed.pathname.replace(/^\/universal-link/i, '') || '/';
      if (strippedPath !== parsed.pathname && strippedPath !== '/') {
        const rebuilt = new URL(`https://shopee.com.br${strippedPath}`);
        rebuilt.search = parsed.search;
        current = rebuilt.toString();
        continue;
      }
    }

    break;
  }

  return { url: current, hitWall };
}

/**
 * Extrai `{ shopId, itemId }` de qualquer padrão de URL de produto da Shopee Brasil:
 * - https://shopee.com.br/product/<shopId>/<itemId>
 * - https://shopee.com.br/<slug>-i.<shopId>.<itemId>
 * - https://shopee.com.br/opaanlp/<shopId>/<itemId>
 * - https://shopee.com.br/<loja_slug>/<shopId>/<itemId>
 * - Query params: ?shopid=...&itemid=...
 */
export function extractShopeeProductIds(rawUrl: string): ShopeeProductIds | null {
  try {
    const { url: unwrapped } = unwrapShopeeIntermediateUrl(rawUrl);
    const url = new URL(unwrapped);
    const pathname = url.pathname;

    // 1. /product/<shopId>/<itemId> ou /opaanlp/<shopId>/<itemId>
    const productPathMatch = pathname.match(
      /^\/(?:universal-link\/)?(?:product|opaanlp)\/(\d+)\/(\d+)(?:\/|$)/i,
    );
    if (productPathMatch) {
      return { shopId: productPathMatch[1], itemId: productPathMatch[2] };
    }

    // 2. /<Nome-do-Produto>-i.<shopId>.<itemId> (ou /i.<shopId>.<itemId>)
    const slugMatch = pathname.match(/(?:-i|\/i)\.(\d+)\.(\d+)(?:\/|$)/i);
    if (slugMatch) {
      return { shopId: slugMatch[1], itemId: slugMatch[2] };
    }

    // 3. Formato de compartilhamento mobile /<nome_loja>/<shopId>/<itemId>
    const storeItemMatch = pathname.match(
      /^\/([a-zA-Z0-9._-]+)\/(\d{5,15})\/(\d{6,18})\/?$/,
    );
    if (
      storeItemMatch &&
      !RESERVED_FIRST_PATH_SEGMENTS.has(storeItemMatch[1].toLowerCase())
    ) {
      return { shopId: storeItemMatch[2], itemId: storeItemMatch[3] };
    }

    // 4. Query parameters (item_id / itemid + shop_id / shopid)
    const shopId =
      url.searchParams.get('shopid') ||
      url.searchParams.get('shop_id') ||
      url.searchParams.get('shopId');
    const itemId =
      url.searchParams.get('itemid') ||
      url.searchParams.get('item_id') ||
      url.searchParams.get('itemId');

    if (shopId && itemId && /^\d+$/.test(shopId) && /^\d+$/.test(itemId)) {
      return { shopId, itemId };
    }

    return null;
  } catch {
    return null;
  }
}

export function isUnresolvedShopeeShortLink(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!isShopeeShortenerHost(parsed.hostname)) return false;
    if (/^\/an_redir\/?$/i.test(parsed.pathname)) {
      return !parsed.searchParams.get('origin_link');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove parâmetros de afiliados terceiros e rastreamento (utm_*, mmp_pid, uls_trackid, af_*, sub_id, etc.)
 * e padroniza URLs de produtos no formato canônico oficial `https://shopee.com.br/product/<shopId>/<itemId>`.
 */
export function sanitizeShopeeUrl(rawUrl: string): string {
  const { url: unwrapped } = unwrapShopeeIntermediateUrl(rawUrl);
  const ids = extractShopeeProductIds(unwrapped);
  if (ids) {
    return `https://shopee.com.br/product/${ids.shopId}/${ids.itemId}`;
  }

  const url = new URL(unwrapped);
  if (/^(?:www\.|m\.)?shopee\.com\.br$/i.test(url.hostname)) {
    url.hostname = 'shopee.com.br';
  }

  const keysToDelete: string[] = [];
  for (const key of url.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (
      lower.startsWith('utm_') ||
      lower.startsWith('matt_') ||
      lower.startsWith('af_') ||
      TRACKING_QUERY_PARAMS.has(lower) ||
      SHOPEE_TRACKING_QUERY_PARAMS.has(lower)
    ) {
      keysToDelete.push(key);
    }
  }

  for (const key of keysToDelete) {
    url.searchParams.delete(key);
  }

  url.hash = '';
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }

  return url.toString();
}

export function buildShopeeDedupKey(
  canonicalUrl: string,
  ids: ShopeeProductIds | null,
): string {
  if (ids) {
    return `shopee:${ids.shopId}:${ids.itemId}`;
  }
  try {
    const parsed = new URL(canonicalUrl);
    const normalizedPath = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';
    parsed.searchParams.sort();
    const qs = parsed.searchParams.toString();
    return `url:${parsed.hostname.toLowerCase()}${normalizedPath}${qs ? `?${qs}` : ''}`;
  } catch {
    return `url:${canonicalUrl.toLowerCase()}`;
  }
}

function extractDestinationFromShortenerHtml(
  html: string,
  baseUrl: string,
): { targetUrl?: string; ogImageUrl?: string; ogTitle?: string } {
  let ogImageUrl: string | undefined;
  let ogTitle: string | undefined;

  const ogImgMatch = html.match(
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
  );
  if (ogImgMatch?.[1] && /^https?:\/\//i.test(ogImgMatch[1])) {
    ogImageUrl = ogImgMatch[1].replace(/&amp;/g, '&');
  }

  const ogTitleMatch = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  );
  if (ogTitleMatch?.[1]) {
    const cleaned = ogTitleMatch[1]
      .replace(/\s*\|\s*Shopee\s*Brasil.*$/i, '')
      .trim();
    if (cleaned && !/^shopee(?:\s*brasil)?$/i.test(cleaned)) {
      ogTitle = cleaned;
    }
  }

  // 1. og:url apontando para shopee.com.br
  const ogUrlMatch = html.match(
    /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i,
  );
  if (ogUrlMatch?.[1]) {
    const candidate = ogUrlMatch[1].replace(/&amp;/g, '&');
    if (isShopeeUrl(candidate) && !isUnresolvedShopeeShortLink(candidate)) {
      return { targetUrl: candidate, ogImageUrl, ogTitle };
    }
  }

  // 2. Meta refresh
  const withoutNoscript = html.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  const metaRefresh = withoutNoscript.match(
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i,
  );
  if (metaRefresh?.[1]) {
    try {
      const candidate = new URL(
        metaRefresh[1].replace(/&amp;/g, '&'),
        baseUrl,
      ).toString();
      if (isShopeeUrl(candidate) && candidate !== baseUrl) {
        return { targetUrl: candidate, ogImageUrl, ogTitle };
      }
    } catch {
      // segue
    }
  }

  // 3. URL direta de produto/campanha shopee.com.br embutida em scripts da página intermediária
  const directMatch = html.match(
    /https:\/\/(?:www\.)?shopee\.com\.br\/[^"'<>\s\\]+/i,
  );
  if (directMatch?.[0]) {
    const candidate = directMatch[0].replace(/&amp;/g, '&');
    if (isShopeeUrl(candidate)) {
      return { targetUrl: candidate, ogImageUrl, ogTitle };
    }
  }

  return { ogImageUrl, ogTitle };
}

/**
 * Resolve links curtos da Shopee (`s.shopee.com.br/...`, `shope.ee/...`, `shp.ee/...`),
 * desencapsula `an_redir` / `universal-link`, evita paredes `/buyer/login`, remove afiliado anterior
 * e devolve a URL canônica limpa + chave de deduplicação.
 */
export async function resolveAndSanitizeShopeeUrl(
  rawUrl: string,
  fetchImpl: FetchLike = fetch,
  maxRedirects = 10,
): Promise<ResolvedShopeeUrl> {
  if (!isShopeeUrl(rawUrl)) {
    throw new Error(`URL não pertence à Shopee: ${rawUrl}`);
  }

  const initialUnwrap = unwrapShopeeIntermediateUrl(rawUrl);
  let currentUrl = initialUnwrap.url;
  let hops = 0;
  let ogImageUrl: string | undefined;
  let ogTitle: string | undefined;

  while (hops < maxRedirects) {
    // Se já temos os IDs do produto ou uma página limpa da shopee.com.br (não-encurtador),
    // paramos imediatamente para evitar cair em /buyer/login da Shopee!
    const earlyIds = extractShopeeProductIds(currentUrl);
    if (earlyIds || !isUnresolvedShopeeShortLink(currentUrl)) {
      break;
    }

    hops += 1;
    let response: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        response = await fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': USER_AGENT,
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9',
            'Cache-Control': 'no-cache',
          },
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      break;
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) break;

      const rawNext = new URL(location, currentUrl).toString();
      const unwrappedNext = unwrapShopeeIntermediateUrl(rawNext);

      if (unwrappedNext.hitWall) {
        if (
          isShopeeUrl(unwrappedNext.url) &&
          !isLoginOrAntiBotWall(new URL(unwrappedNext.url))
        ) {
          currentUrl = unwrappedNext.url;
        }
        break;
      }

      currentUrl = unwrappedNext.url;
      if (!isShopeeUrl(currentUrl)) {
        break;
      }
      continue;
    }

    if (response.status === 200 && isUnresolvedShopeeShortLink(currentUrl)) {
      try {
        const html = await response.text();
        const extracted = extractDestinationFromShortenerHtml(html, currentUrl);
        if (extracted.ogImageUrl) ogImageUrl = extracted.ogImageUrl;
        if (extracted.ogTitle) ogTitle = extracted.ogTitle;
        if (extracted.targetUrl && extracted.targetUrl !== currentUrl) {
          currentUrl = unwrapShopeeIntermediateUrl(extracted.targetUrl).url;
          continue;
        }
      } catch {
        // ignora erro ao ler body
      }
    }

    break;
  }

  if (!isShopeeUrl(currentUrl)) {
    throw new Error(`Link redirecionou para fora da Shopee: ${currentUrl}`);
  }

  if (isUnresolvedShopeeShortLink(currentUrl)) {
    throw new Error(
      `Não foi possível expandir o link curto da Shopee (${currentUrl}).`,
    );
  }

  const ids = extractShopeeProductIds(currentUrl);
  const canonicalUrl = sanitizeShopeeUrl(currentUrl);
  const kind: ShopeeUrlKind = ids ? 'product' : 'special';
  const dedupKey = buildShopeeDedupKey(canonicalUrl, ids);

  return {
    originalUrl: rawUrl,
    resolvedUrl: currentUrl,
    canonicalUrl,
    shopId: ids?.shopId ?? null,
    itemId: ids?.itemId ?? null,
    kind,
    dedupKey,
    ogImageUrl,
    ogTitle,
  };
}
