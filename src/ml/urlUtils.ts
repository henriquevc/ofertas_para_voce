import {
  ML_ALLOWED_HOST_PATTERNS,
  TRACKING_QUERY_PARAMS,
  USER_AGENT,
} from '../config/defaults.js';

export type MlUrlKind = 'product' | 'special';

export interface ResolvedMlUrl {
  originalUrl: string;
  resolvedUrl: string;
  canonicalUrl: string;
  mlbId: string | null;
  kind: MlUrlKind;
  dedupKey: string;
  socialImageUrl?: string;
  socialTitle?: string;
  socialPrice?: number;
}

const URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION_REGEX = /[),.;!?*_~\]}>]+$/;

const IGNORED_NON_PRODUCT_HOST_PATTERNS: RegExp[] = [
  /(^|\.)chat\.whatsapp\.com$/i,
  /(^|\.)whatsapp\.com$/i,
  /(^|\.)wa\.me$/i,
  /(^|\.)t\.me$/i,
  /(^|\.)telegram\.me$/i,
  /(^|\.)instagram\.com$/i,
  /(^|\.)facebook\.com$/i,
  /(^|\.)fb\.com$/i,
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)tiktok\.com$/i,
  /(^|\.)twitter\.com$/i,
  /(^|\.)x\.com$/i,
];

export function extractProductUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(URL_REGEX) ?? [];
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_PUNCTUATION_REGEX, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const host = parsed.hostname.toLowerCase();
      if (IGNORED_NON_PRODUCT_HOST_PATTERNS.some((p) => p.test(host))) continue;
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        urls.push(cleaned);
      }
    } catch {
      // ignora URL malformada
    }
  }

  return urls;
}

export function isMercadoLivreHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return ML_ALLOWED_HOST_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isMercadoLivreUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      isMercadoLivreHost(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Extrai apenas URLs pertencentes aos domínios oficiais do Mercado Livre.
 * Ignora outras lojas (Amazon, Shopee, Magalu, etc.) e encurtadores genéricos.
 */
export function extractMercadoLivreUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(URL_REGEX) ?? [];
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_PUNCTUATION_REGEX, '');
    if (!isMercadoLivreUrl(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      urls.push(cleaned);
    }
  }

  return urls;
}

/**
 * Extrai o ID MLB (ex: MLB1234567890) a partir da URL canônica ou parâmetros.
 */
export function extractMlbId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);

    // 1. Padrão /MLB-123456789, /p/MLB12345678 ou /up/MLBU12345678
    const pathMatch = url.pathname.match(/\/(?:p|up)\/(MLBU?)-?(\d{6,14})/i);
    if (pathMatch) {
      return `${pathMatch[1].toUpperCase()}${pathMatch[2]}`;
    }

    // 2. Qualquer ocorrência MLB-123456789 no pathname (ignora categorias /c/)
    if (!/^\/c\//i.test(url.pathname)) {
      const anyPathMatch = url.pathname.match(/(MLBU?)-?(\d{6,14})/i);
      if (anyPathMatch) {
        return `${anyPathMatch[1].toUpperCase()}${anyPathMatch[2]}`;
      }
    }

    // 3. Query params comuns (ex: item_id, wid)
    for (const param of ['item_id', 'wid', 'pdp_filters']) {
      const val = url.searchParams.get(param);
      if (val) {
        const m = val.match(/(MLBU?)-?(\d{6,14})/i);
        if (m) return `${m[1].toUpperCase()}${m[2]}`;
      }
    }

    return null;
  } catch {
    return null;
  }
}

export function classifyMlUrl(rawUrl: string, mlbId: string | null): MlUrlKind {
  if (mlbId) return 'product';
  try {
    const url = new URL(rawUrl);
    if (/^produto\.mercadoli[bv]re\.com/i.test(url.hostname)) {
      return 'product';
    }
    return 'special';
  } catch {
    return 'special';
  }
}

/**
 * Remove parâmetros de rastreamento de afiliados anteriores (matt_*, utm_*, tracking_id, etc.)
 * e fragmentos de sessão/recomendação, preservando a URL limpa do produto/página.
 */
export function sanitizeMlUrl(rawUrl: string): string {
  const url = new URL(rawUrl);

  const keysToDelete: string[] = [];
  for (const key of url.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (
      lower.startsWith('utm_') ||
      lower.startsWith('matt_') ||
      TRACKING_QUERY_PARAMS.has(lower)
    ) {
      keysToDelete.push(key);
    }
  }

  for (const key of keysToDelete) {
    url.searchParams.delete(key);
  }

  // Remove fragmentos de tracking (#polycard_client=..., #position=..., etc.)
  url.hash = '';

  // Remove barra duplicada no fim de URLs de produto
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }

  return url.toString();
}

export function buildDedupKey(canonicalUrl: string, mlbId: string | null): string {
  if (mlbId) {
    return `mlb:${mlbId.toUpperCase()}`;
  }
  try {
    const parsed = new URL(canonicalUrl);
    const normalizedPath = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';
    // Mantém parâmetros relevantes em páginas de busca/cupom ordenados
    parsed.searchParams.sort();
    const qs = parsed.searchParams.toString();
    return `url:${parsed.hostname.toLowerCase()}${normalizedPath}${qs ? `?${qs}` : ''}`;
  } catch {
    return `url:${canonicalUrl.toLowerCase()}`;
  }
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Extrai a URL do produto em destaque de uma página intermediária /social/<perfil> do Mercado Livre,
 * ignorando links de categorias (/c/), scripts noscript (/gz/webdevice/config) e carrosséis de recomendação.
 */
export function extractFeaturedProductFromSocialHtml(html: string): string | null {
  const candidates =
    html.match(
      /https:\/\/(?:produto|www)\.mercadoli[bv]re\.com\.br\/[^"'<>\s]+/gi,
    ) ?? [];

  const isProductCandidate = (raw: string): boolean => {
    const decoded = raw.replace(/&amp;/g, '&');
    try {
      const parsed = new URL(decoded);
      if (/^\/(c|gz|social|sec)\//i.test(parsed.pathname)) return false;
      return (
        /^produto\.mercadoli[bv]re\.com/i.test(parsed.hostname) ||
        /\/(?:p|up)\/MLBU?-?\d{6,14}/i.test(parsed.pathname) ||
        /\/MLBU?-?\d{6,14}/i.test(parsed.pathname)
      );
    } catch {
      return false;
    }
  };

  const productUrls = candidates
    .map((u) => u.replace(/&amp;/g, '&'))
    .filter(isProductCandidate);

  if (productUrls.length === 0) return null;

  // 1. Prioridade máxima: card principal em destaque da página /social/
  const featured = productUrls.find(
    (u) =>
      /card-featured/i.test(u) ||
      (/home_affiliate-profile/i.test(u) && !/v2p-recommendations/i.test(u)),
  );
  if (featured) return featured;

  // 2. Fallback: primeiro link de produto que não seja de carrossel de recomendações
  const nonReco = productUrls.find((u) => !/v2p-recommendations/i.test(u));
  return nonReco ?? productUrls[0];
}

/**
 * Segue redirecionamentos (mercadolivre.com/sec/..., meli.la/..., /social/...)
 * até chegar na URL final canônica, remove rastreamento e gera chave de deduplicação.
 */
export async function resolveAndSanitizeMlUrl(
  rawUrl: string,
  fetchImpl: FetchLike = fetch,
  maxRedirects = 10,
): Promise<ResolvedMlUrl> {
  if (!isMercadoLivreUrl(rawUrl)) {
    throw new Error(`URL não pertence ao Mercado Livre: ${rawUrl}`);
  }

  let currentUrl = rawUrl;
  let hops = 0;
  let socialImageUrl: string | undefined;
  let socialTitle: string | undefined;
  let socialPrice: number | undefined;

  while (hops < maxRedirects) {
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
            Pragma: 'no-cache',
          },
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Se falhar ao resolver (timeout/rede), usa a última URL conhecida
      break;
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) break;

      const nextUrl = new URL(location, currentUrl).toString();
      // Nunca segue redirecionamento técnico de detecção noscript
      if (/\/gz\/webdevice\/config/i.test(nextUrl)) {
        break;
      }
      if (!isMercadoLivreUrl(nextUrl)) {
        // Se redirecionou para fora do ML (ex: loja externa), para e valida depois
        currentUrl = nextUrl;
        break;
      }
      currentUrl = nextUrl;
      continue;
    }

    // Alguns links /sec/ ou /social/ retornam 200 com card embutido ou meta-refresh real
    if (
      response.status === 200 &&
      /\/(sec|social)\//i.test(new URL(currentUrl).pathname)
    ) {
      try {
        const html = await response.text();
        const isSocialPage = /\/social\//i.test(new URL(currentUrl).pathname);

        // Em páginas /social/, extrai direto o produto em destaque (evita armadilha <noscript> webdevice/config)
        if (isSocialPage) {
          const ogImgMatch = html.match(
            /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
          );
          if (ogImgMatch?.[1] && /^https?:\/\//i.test(ogImgMatch[1])) {
            socialImageUrl = ogImgMatch[1].replace(/&amp;/g, '&');
          }
          const ogTitleMatch = html.match(
            /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
          );
          if (ogTitleMatch?.[1]) {
            const rawOgTitle = ogTitleMatch[1];
            const ogPriceMatch = rawOgTitle.match(/-\s*R\$\s*([\d.,]+)/i);
            if (ogPriceMatch?.[1]) {
              const cleaned = ogPriceMatch[1]
                .replace(/^[.,]+|[.,]+$/g, '')
                .trim();
              let normalized = cleaned;
              if (cleaned.includes(',') && cleaned.includes('.')) {
                normalized = cleaned.replace(/\./g, '').replace(',', '.');
              } else if (cleaned.includes(',')) {
                normalized = cleaned.replace(',', '.');
              } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
                normalized = cleaned.replace(/\./g, '');
              }
              const parsedSocialPrice = Number(normalized);
              if (Number.isFinite(parsedSocialPrice) && parsedSocialPrice > 0) {
                socialPrice = Math.round(parsedSocialPrice * 100) / 100;
              }
            }
            socialTitle = rawOgTitle
              .replace(/\s*\|\s*Mercado\s*Livre.*$/i, '')
              .replace(/\s*-\s*R\$\s*[\d.,]+.*$/i, '')
              .trim();
          }

          const featuredProduct = extractFeaturedProductFromSocialHtml(html);
          if (featuredProduct) {
            currentUrl = featuredProduct;
            break;
          }
        }

        // Remove blocos <noscript> antes de procurar meta-refresh para não cair em /gz/webdevice/config?noscript=true
        const htmlWithoutNoscript = html.replace(
          /<noscript[\s\S]*?<\/noscript>/gi,
          '',
        );
        const metaRefresh = htmlWithoutNoscript.match(
          /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i,
        );
        if (metaRefresh?.[1]) {
          const target = new URL(
            metaRefresh[1].replace(/&amp;/g, '&'),
            currentUrl,
          ).toString();
          if (
            isMercadoLivreUrl(target) &&
            !/\/gz\/webdevice\/config/i.test(target) &&
            target !== currentUrl
          ) {
            currentUrl = target;
            continue;
          }
        }
      } catch {
        // Ignora erro ao ler body
      }
    }

    break;
  }

  if (!isMercadoLivreUrl(currentUrl)) {
    throw new Error(`Link redirecionou para fora do Mercado Livre: ${currentUrl}`);
  }

  const mlbId = extractMlbId(currentUrl);
  const canonicalUrl = sanitizeMlUrl(currentUrl);
  const kind = classifyMlUrl(canonicalUrl, mlbId);
  const dedupKey = buildDedupKey(canonicalUrl, mlbId);

  return {
    originalUrl: rawUrl,
    resolvedUrl: currentUrl,
    canonicalUrl,
    mlbId,
    kind,
    dedupKey,
    socialImageUrl,
    socialTitle,
    socialPrice,
  };
}
