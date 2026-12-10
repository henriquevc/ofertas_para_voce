import * as cheerio from 'cheerio';
import { USER_AGENT } from '../config/defaults.js';
import { logger } from '../utils/logger.js';

export interface PageEnrichmentResult {
  title?: string;
  imageUrl?: string;
  price?: number;
  originalPrice?: number;
}

function cleanMlTitle(raw: string): string {
  return raw
    .replace(/\s*\|\s*Mercado\s*Livre.*$/i, '')
    .replace(/\s*-\s*R\$\s*[\d.,]+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Converte URLs de imagem do CDN do Mercado Livre (http2.mlstatic.com) para
 * candidatas JPEG em alta resolução (-F.jpg -> -O.jpg -> -P.jpg -> original),
 * garantindo foto limpa em alta nitidez e 100% compatível com WhatsApp.
 */
export function buildHighResMlImageCandidates(rawImageUrl: string): string[] {
  const candidates: string[] = [];
  const add = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  if (/mlstatic\.com\/D_NQ_NP_/i.test(rawImageUrl)) {
    const hasLetterSuffix = /-[A-Z]\.(?:webp|jpg|jpeg|png)$/i.test(rawImageUrl);
    if (hasLetterSuffix) {
      add(rawImageUrl.replace(/-[A-Z]\.(?:webp|jpg|jpeg|png)$/i, '-F.jpg'));
      add(rawImageUrl.replace(/-[A-Z]\.(?:webp|jpg|jpeg|png)$/i, '-O.jpg'));
      add(rawImageUrl.replace(/-[A-Z]\.(?:webp|jpg|jpeg|png)$/i, '-P.jpg'));
    } else if (/\.webp$/i.test(rawImageUrl)) {
      add(rawImageUrl.replace(/\.webp$/i, '.jpg'));
    }
  }

  add(rawImageUrl);
  return candidates;
}

/**
 * Baixa a melhor versão JPEG disponível da foto oficial limpa do produto no CDN do ML.
 */
export async function downloadBestMlImage(
  rawImageUrl: string,
): Promise<Buffer | null> {
  const candidates = buildHighResMlImageCandidates(rawImageUrl);

  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'image/jpeg,image/png,image/*;q=0.8',
        },
      });
      if (!res.ok) continue;

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) continue;

      const buf = Buffer.from(await res.arrayBuffer());
      // Ignora imagens quebradas/minúsculas (< 1 KB)
      if (buf.length >= 1024) {
        return buf;
      }
    } catch {
      // tenta próxima variante
    }
  }

  return null;
}

/**
 * Baixa imagem de qualquer loja (ou usa o upgrade de alta resolução se for mlstatic.com).
 */
export async function downloadImageFromUrl(
  rawImageUrl: string,
): Promise<Buffer | null> {
  if (!rawImageUrl || !/^https?:\/\//i.test(rawImageUrl)) {
    return null;
  }

  if (/mlstatic\.com\/D_NQ_NP_/i.test(rawImageUrl)) {
    return downloadBestMlImage(rawImageUrl);
  }

  try {
    const res = await fetch(rawImageUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
      },
    });
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) return null;

    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length >= 1024 ? buf : null;
  } catch (err) {
    logger.debug('enricher', 'Falha ao baixar imagem externa', {
      url: rawImageUrl,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Extrai metadados (título, imagem e preço) de qualquer loja via OpenGraph / Meta tags / JSON-LD.
 */
export function parseMetadataFromHtml(
  html: string,
  baseUrl: string,
): PageEnrichmentResult {
  const $ = cheerio.load(html);

  let title =
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="twitter:title"]').attr('content') ||
    $('h1.ui-pdp-title').first().text() ||
    $('h1').first().text() ||
    $('title').first().text() ||
    undefined;

  let imageUrl =
    $('meta[property="og:image:secure_url"]').attr('content') ||
    $('meta[property="og:image"]').attr('content') ||
    $('meta[name="twitter:image"]').attr('content') ||
    undefined;

  let price: number | undefined;
  let originalPrice: number | undefined;

  const extractAndesPrice = (el: cheerio.Cheerio<any>): number | undefined => {
    if (!el || el.length === 0) return undefined;
    const rawFrac = el.find('.andes-money-amount__fraction').first().text().trim();
    if (!rawFrac) return undefined;
    const digitsFrac = rawFrac.replace(/\./g, '').replace(/[^\d]/g, '');
    if (!digitsFrac) return undefined;
    const rawCents = el.find('.andes-money-amount__cents').first().text().trim().replace(/[^\d]/g, '');
    const cents = rawCents ? rawCents.padEnd(2, '0').slice(0, 2) : '00';
    const num = Number(`${digitsFrac}.${cents}`);
    return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : undefined;
  };

  const metaPrice =
    $('meta[property="product:price:amount"]').attr('content') ||
    $('meta[property="og:price:amount"]').attr('content') ||
    $('meta[itemprop="price"]').attr('content');

  if (metaPrice) {
    const parsedMeta = Number(metaPrice.replace(',', '.').replace(/[^\d.]/g, ''));
    if (Number.isFinite(parsedMeta) && parsedMeta > 0) {
      price = Math.round(parsedMeta * 100) / 100;
    }
  }

  // Tenta ler JSON-LD (Schema.org Product)
  $('script[type="application/ld+json"]').each((_i, el) => {
    try {
      const rawJson = $(el).text();
      if (!rawJson) return;
      const parsed = JSON.parse(rawJson);
      const stack: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];

      while (stack.length > 0) {
        const current = stack.shift();
        if (!current || typeof current !== 'object') continue;
        const item = current as Record<string, unknown>;

        if (Array.isArray(item['@graph'])) {
          stack.push(...item['@graph']);
        }

        const type = item['@type'];
        const isProduct =
          type === 'Product' ||
          (Array.isArray(type) && type.includes('Product'));

        if (isProduct) {
          if (!title && typeof item.name === 'string') {
            title = item.name;
          }
          if (!imageUrl) {
            if (typeof item.image === 'string') imageUrl = item.image;
            else if (Array.isArray(item.image) && typeof item.image[0] === 'string') {
              imageUrl = item.image[0];
            } else if (
              item.image &&
              typeof item.image === 'object' &&
              typeof (item.image as Record<string, unknown>).url === 'string'
            ) {
              imageUrl = (item.image as Record<string, unknown>).url as string;
            }
          }
          const offers = item.offers as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
          const offer = Array.isArray(offers) ? offers[0] : offers;
          const rawOfferPrice = offer?.price ?? offer?.lowPrice;
          if (rawOfferPrice !== undefined && price === undefined) {
            const num = Number(String(rawOfferPrice).replace(',', '.'));
            if (Number.isFinite(num) && num > 0) {
              price = Math.round(num * 100) / 100;
            }
          }
        }
      }
    } catch {
      // Ignora JSON-LD inválido
    }
  });

  // Extração de preços específicos do Mercado Livre (PDP e páginas /social/ com .poly-card)
  const pdpPriceBox = $('.ui-pdp-price').first();
  if (pdpPriceBox.length > 0) {
    if (originalPrice === undefined) {
      originalPrice = extractAndesPrice(pdpPriceBox.find('.ui-pdp-price__original-value').first());
    }
    if (price === undefined) {
      price = extractAndesPrice(pdpPriceBox.find('.ui-pdp-price__second-line .andes-money-amount').first());
    }
  }

  const polyCard = $('.poly-card').first();
  if (polyCard.length > 0) {
    if (originalPrice === undefined) {
      originalPrice = extractAndesPrice(
        polyCard.find('s.andes-money-amount, .poly-price__previous').first(),
      );
    }
    if (price === undefined) {
      price = extractAndesPrice(
        polyCard.find('.poly-price__amount, .poly-price__current .andes-money-amount').first(),
      );
    }
  }

  if (originalPrice !== undefined && price !== undefined && originalPrice <= price) {
    originalPrice = undefined;
  }

  if (title) {
    title = cleanMlTitle(title);
    if (title.length < 3 || /^mercado\s*li[bv]re$/i.test(title)) {
      title = undefined;
    }
  }

  if (imageUrl) {
    try {
      imageUrl = new URL(imageUrl, baseUrl).toString();
      if (!/^https?:\/\//i.test(imageUrl)) {
        imageUrl = undefined;
      }
    } catch {
      imageUrl = undefined;
    }
  }

  return { title, imageUrl, price, originalPrice };
}

async function fetchMetadataFromUrl(
  url: string,
  cookieHeader?: string,
): Promise<PageEnrichmentResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const isMlDomain = (u: string) => /mercadoli[bv]re\.com/i.test(u);
    const buildHeaders = (targetUrl: string): Record<string, string> => {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      };
      if (cookieHeader && isMlDomain(targetUrl)) {
        headers.Cookie = cookieHeader;
      }
      return headers;
    };

    let res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: buildHeaders(url),
    });

    if (!res.ok) {
      return {};
    }

    // Node fetch remove o header Cookie em redirecionamentos cross-origin (ex: meli.la -> mercadolivre.com.br).
    // Refaz o GET na URL final do ML com os cookies da sessão para capturar preços com cupom/Pix logado.
    if (cookieHeader && !isMlDomain(url) && isMlDomain(res.url)) {
      const authedRes = await fetch(res.url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: buildHeaders(res.url),
      });
      if (authedRes.ok) {
        res = authedRes;
      }
    }

    const html = await res.text();
    return parseMetadataFromHtml(html, res.url || url);
  } catch (err) {
    logger.debug('ml:enricher', 'Falha não-crítica ao extrair metadados da URL', {
      url,
      error: err instanceof Error ? err.message : String(err),
    });
    return {};
  } finally {
    clearTimeout(timeout);
  }
}

export async function enrichGenericProductPage(
  url: string,
): Promise<PageEnrichmentResult> {
  return fetchMetadataFromUrl(url);
}

/**
 * Busca metadados oficiais (título e foto limpa do produto no CDN mlstatic.com).
 * Prioriza o link curto /social/ (ex: https://meli.la/...) pois sempre expõe og:image e og:title
 * públicos sem bloqueio anti-bot, usando a URL canônica como fallback.
 */
export async function enrichFromMlPage(
  primaryUrl: string,
  fallbackUrl?: string,
  cookieHeader?: string,
): Promise<PageEnrichmentResult> {
  const first = await fetchMetadataFromUrl(primaryUrl, cookieHeader);
  if (first.imageUrl && first.title && first.price !== undefined) {
    return first;
  }

  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const second = await fetchMetadataFromUrl(fallbackUrl, cookieHeader);
    return {
      title: first.title ?? second.title,
      imageUrl: first.imageUrl ?? second.imageUrl,
      price: first.price ?? second.price,
      originalPrice: first.originalPrice ?? second.originalPrice,
    };
  }

  return first;
}
