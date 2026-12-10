export interface CouponEntry {
  code: string;
  discount?: string | null;
}

export interface ParsedOffer {
  headline?: string | null;
  title: string | null;
  originalPrice: number | null;
  currentPrice: number | null;
  installments: string | null;
  coupon: string | null;
  coupons?: CouponEntry[];
  notes: string | null;
  isCouponAnnouncement?: boolean;
  couponDiscount?: string | null;
}

const URL_REGEX = /https?:\/\/\S+/gi;

const SPAM_LINE_PATTERNS: RegExp[] = [
  /chat\.whatsapp\.com/i,
  /whatsapp\.com\/channel/i,
  /t\.me\//i,
  /instagram\.com\//i,
  /entre\s+no\s+(?:nosso\s+)?grupo/i,
  /fa[cç]a\s+parte\s+do\s+grupo/i,
  /acompanhe\s+(?:nossas|mais)\s+ofertas/i,
  /siga\s+nosso/i,
  /compre\s+(?:aqui|pelo\s+link|no\s+link)\s*:?\s*$/i,
  /link\s+(?:da\s+oferta|do\s+produto|de\s+compra|abaixo)\s*:?\s*$/i,
  /^\s*@\w[\w.]*\s*$/,
  /brick\s+lovers\s+club/i,
  /o\s+pre[cç]o\s+e\s+(?:a\s+)?disponibilidade\s+(?:do\s+produto\s+)?podem\s+variar/i,
  /sua\s+compra\s+gera\s+(?:uma\s+)?comiss[aã]o/i,
  /pre[cç]os?\s+(?:e\s+estoque\s+)?sujeitos?\s+a\s+altera[cç][aã]o/i,
];

const IGNORED_SOCIAL_URL_REGEX =
  /chat\.whatsapp\.com|whatsapp\.com\/channel|t\.me\/|instagram\.com\//i;

/**
 * Remove tudo que vier após o último link de oferta na mensagem
 * (ex: avisos de comissão, rodapés de variação de preço, convites de grupo).
 */
function stripContentAfterLastOfferUrl(rawText: string): string {
  let lastOfferUrlEnd = -1;
  let lastOfferUrlStart = -1;

  for (const match of rawText.matchAll(URL_REGEX)) {
    const url = match[0];
    if (IGNORED_SOCIAL_URL_REGEX.test(url)) continue;
    if (match.index !== undefined) {
      lastOfferUrlStart = match.index;
      lastOfferUrlEnd = match.index + url.length;
    }
  }

  if (lastOfferUrlEnd === -1) return rawText;

  // Só corta após o link se houver conteúdo antes dele (evita apagar mensagens que colocam o link no topo)
  const beforeUrl = rawText.slice(0, lastOfferUrlStart).trim();
  if (!beforeUrl) return rawText;

  return rawText.slice(0, lastOfferUrlEnd).trimEnd();
}

const OFFER_SECTION_BOUNDARY_PATTERNS: RegExp[] = [
  /^\s*(?:de|por(?:\s+(?:apenas|s[oó]))?|apenas|s[oó]|pre[cç]o)\s*:?\s*[~*_]*\s*R\$/i,
  /^\s*R\$\s*[\d.,]+/i,
  /^\s*(?:\d+[.)\-–]\s*)?(?:cupon?s?|c[oó]digo|use\s+o\s+(?:cupom|c[oó]digo)|resgat[ae]r?\s+o\s+cupom|apli(?:que|car)\s+o\s+cupom|ativ[ae]r?\s+o\s+cupom)/i,
  /^\s*op[cç][aã]o\s+(?:no\s+pix|parcelad[oa]|[àa]\s+vista)/i,
];

const NON_TITLE_META_LINE_PATTERNS: RegExp[] = [
  /^\s*(?:ou\s+)?(?:em\s+at[eé]\s+|em\s+)?\d{1,2}x\s+(?:(?:de\s+)?R\$|sem\s+juros|com\s+juros)/i,
  /^\s*(?:frete\s+gr[aá]tis|no\s+pix|menor\s+pre[cç]o)/i,
  /^\s*loja\s+oficial\b/i,
  /^\s*vendedor\s+(?:platinum|gold|l[ií]der|lider|oficial)\b/i,
  /^\s*\(?\s*exclusiv[oa]\b/i,
  /^\s*\([^)]+\)\s*$/,
  /^\s*(?:110v|127v|220v|127\/220v|bivolt)\s*$/i,
];

const STRONG_PROMO_HOOK_PATTERNS: RegExp[] = [
  /\b(?:corr+e{2,}|baixou{2,}|aproveit+a{2,}|pre[cç][aã]+o{2,}|muit+o{3,}|ao{3,})\b/i,
  /\b(?:corr+e+\s+(?:que|muito|pra|pro)|caiu\s+mais|imperd[ií]vel|inacredit[aá]vel)\b/i,
  /\b(?:t[aá]\s+(?:dado|muito\s+barat[oa]|barat[oa]\s+demais|no\s+precinho|no\s+menor\s+pre[cç]o)|no\s+precinho|metade\s+do\s+pre[cç]o|por\s+menos\s+de\s+\d|s[oó]\s+por\s+\d|por\s+\d+(?:[.,]\d+)?\s*(?:pila|conto|cada)|(?:pila|conto)\b)\b/i,
  /\b(?:custo[\s-]benef[ií]cio|cxb)\b/i,
  /\b(?:pra\s+te\s+dar|para\s+quem\s+(?:quer|tem)|quem\s+n[aã]o\s+ama|eu\s+(?:prefiro|penso|n[aã]o\s+aceito)|tenho\s+pena|aten[cç][aã]o\s+ricos)\b/i,
  /^(?:corr+e+|baixou+|aproveit+a+|pre[cç][aã]+o+|oportunidade|ofertas?\s+rel[aâ]mpago|achadinho)[\s!?.]*$/i,
];

const INVALID_COUPON_WORDS = new Set([
  'DE',
  'NO',
  'NA',
  'DO',
  'DA',
  'EM',
  'PARA',
  'POR',
  'COM',
  'SEM',
  'OFF',
  'SITE',
  'APP',
  'LINK',
  'LOJA',
  'ANUNCIO',
  'ANÚNCIO',
  'PAGINA',
  'PÁGINA',
  'AQUI',
  'RESGATE',
  'ATIVAR',
  'ATIVE',
  'APLICAR',
  'APLIQUE',
  'NOVO',
  'NOVA',
  'MERCADO',
  'LIVRE',
  'SHOPEE',
  'LIBERADO',
  'ATIVO',
  'ESPECIAL',
  'EXCLUSIVO',
  'RELAMPAGO',
  'DESCONTO',
  'BLACK',
  'HOJE',
  'AGORA',
]);

export function parseBrlNumber(raw: string): number | null {
  const cleaned = raw
    .replace(/[^\d.,]/g, '')
    .replace(/^[.,]+|[.,]+$/g, '')
    .trim();
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '');
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0 || num > 1_000_000) {
    return null;
  }
  return Math.round(num * 100) / 100;
}

export function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function stripFormattingEdges(text: string): string {
  return text
    .replace(
      /^[\s*_~🔥⚡🚨💥🎯🛒👉👇🔗💰💸💵🏷️🎟️🎫✅✨📣🎉📌➡️•\-–—🔴⚫🟢🟡🔵🟠🟣⚠️‼️❗📢🎁🚀💎🏆⭐🌟🚚📦🛍️💳\u200B-\u200D\uFE0E\uFE0F\u2060]+/u,
      '',
    )
    .replace(/[\s*_~👉👇🔗‼️❗⚠️🔥⚡🚨💥\u200B-\u200D\uFE0E\uFE0F\u2060]+$/u, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractInstallments(text: string): string | null {
  const match =
    text.match(
      /(?:em\s+at[eé]\s+)?(\d{1,2}x\s+(?:de\s+)?R\$\s*[\d.,]+(?:\s*sem\s+juros)?)/i,
    ) || text.match(/((?:em\s+at[eé]\s+)?\d{1,2}x\s+sem\s+juros)/i);

  if (!match) return null;
  return match[1].replace(/\s+/g, ' ').trim();
}

function isValidCouponCode(rawCandidate: string, hasExplicitSeparator: boolean): boolean {
  const trimmed = rawCandidate.trim();
  if (trimmed.length < 3 || trimmed.length > 24) return false;
  const upper = trimmed.toUpperCase();
  if (INVALID_COUPON_WORDS.has(upper)) {
    // Exceção: se veio explicitamente após "Cupom: RELAMPAGO" (com dois-pontos) em MAIÚSCULAS, aceita!
    if (!(hasExplicitSeparator && trimmed === upper && trimmed.length >= 4)) {
      return false;
    }
  }
  // Precisa estar em CAIXA ALTA ou conter dígito (evita palavras comuns em minúscula/Title Case como "Novo")
  return trimmed === upper || /\d/.test(trimmed);
}

function extractCoupon(text: string): string | null {
  // 1. Varre TODAS as ocorrências de "Cupom:", "Código:", "Use o cupom:" (não para em "Cupom Novo")
  const explicitRegex =
    /(?:cupom|c[oó]digo(?:\s+promocional)?|use\s+o\s+(?:cupom|c[oó]digo)|aplique\s+o\s+cupom)\s*([:\-–]?)\s*[`*_"]*\s*([A-Za-z0-9][A-Za-z0-9_-]{2,23})\s*[`*_"]*(?=\s|$|[.,!?)])/gi;

  for (const m of text.matchAll(explicitRegex)) {
    const separator = m[1] || '';
    const candidate = m[2];
    if (candidate && isValidCouponCode(candidate, separator.length > 0)) {
      return candidate.toUpperCase();
    }
  }

  // 2. Emoji de cupom seguido diretamente de código em caixa alta (ex: 🎟️ MELI10)
  const emojiRegex =
    /[🎟️🎫🏷️]\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,21})[`*_"]*(?=\s|$|[.,!?)])/gu;
  for (const m of text.matchAll(emojiRegex)) {
    const candidate = m[1];
    if (candidate && !/^(OFF|PIX|TOP|VIP|CUPOM|NOVO)$/i.test(candidate)) {
      return candidate.toUpperCase();
    }
  }

  // 3. Cupom clicável no anúncio ("Resgate o cupom de R$ 30 no anúncio" / "Aplicar cupom na página")
  const clickableMatch = text.match(
    /((?:resgat[ae]r?|ativ[ae]r?|aplic[ae]r?|marqu?e)\s+(?:o\s+)?cupom(?:\s+de\s+(?:R\$\s*[\d.,]+|\d+%))?(?:\s+(?:no\s+an[uú]ncio|na\s+p[aá]gina|no\s+site|no\s+app))?)/i,
  );
  if (clickableMatch?.[1]) {
    const phrase = clickableMatch[1].replace(/\s+/g, ' ').trim();
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }

  return null;
}

/**
 * Remove menções de parcelas e regras de cupom (pedido mínimo, limite de desconto, R$ X OFF)
 * para nunca confundir valores de cupom com preço de produto.
 */
function stripNonProductPricePhrases(text: string): string {
  return text
    .replace(
      /(?:em\s+at[eé]\s+)?\d{1,2}x\s+(?:de\s+)?R\$\s*[\d.,]+(?:\s*sem\s+juros)?/gi,
      ' ',
    )
    .replace(
      /(?:cupom|desconto|cashback|economize|ganhe)\s+(?:de\s+)?(?:at[eé]\s+)?R\$\s*[\d.,]+/gi,
      ' ',
    )
    .replace(/R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+/gi, ' ')
    .replace(/R\$\s*[\d.,]+\s*(?:off|de\s+desconto)/gi, ' ')
    .replace(
      /(?:em\s+compras?\s+|compras?\s+)?(?:acima\s+de|a\s+partir\s+de|m[ií]n(?:im[oa])?\.?(?:\s+de)?|compras?\s+de)\s*R\$\s*[\d.,]+/gi,
      ' ',
    )
    .replace(
      /(?:lim(?:ite)?\.?|teto|m[aá]x(?:imo)?\.?|limitad[oa])(?:\s+(?:de|em|a))?\s*(?:desconto\s+(?:de\s+)?)?R\$\s*[\d.,]+/gi,
      ' ',
    );
}

function extractPrices(text: string): {
  originalPrice: number | null;
  currentPrice: number | null;
} {
  const sanitized = stripNonProductPricePhrases(text);

  // 1. Padrão explícito: "De ~R$ X~ por R$ Y" ou "De R$ X por apenas R$ Y"
  const dePorMatch = sanitized.match(
    /\bde\s*[~*_]*\s*R\$\s*([\d.,]+)\s*[~*_]*\s*(?:por|para|->|→)\s*(?:apenas\s+|s[oó]\s+)?[*_]*\s*R\$\s*([\d.,]+)/i,
  );
  if (dePorMatch) {
    const p1 = parseBrlNumber(dePorMatch[1]);
    const p2 = parseBrlNumber(dePorMatch[2]);
    if (p1 && p2) {
      return p1 > p2
        ? { originalPrice: p1, currentPrice: p2 }
        : { originalPrice: null, currentPrice: p2 };
    }
  }

  // 2. Preço tachado (~R$ X~ ou R$ ~X~) como preço antigo
  let originalPrice: number | null = null;
  const strikeMatch =
    sanitized.match(/~\s*R\$\s*([\d.,]+)\s*~/i) ||
    sanitized.match(/R\$\s*~\s*([\d.,]+)\s*~/i);
  if (strikeMatch) {
    originalPrice = parseBrlNumber(strikeMatch[1]);
  }

  // 3. Coleta todos os preços R$ restantes (aceita R$ ~249,99~ ou R$ *167,11*)
  const allMatches = Array.from(sanitized.matchAll(/R\$\s*[~*_]*\s*([\d.,]+)/gi));
  const values: number[] = [];
  for (const m of allMatches) {
    const val = parseBrlNumber(m[1]);
    if (val !== null) {
      values.push(val);
    }
  }

  if (values.length === 0) {
    return { originalPrice: null, currentPrice: null };
  }

  if (originalPrice !== null) {
    const candidates = values.filter((v) => Math.abs(v - originalPrice!) > 0.009);
    const currentPrice = candidates.length > 0 ? Math.min(...candidates) : originalPrice;
    return {
      originalPrice: originalPrice > currentPrice ? originalPrice : null,
      currentPrice,
    };
  }

  if (values.length >= 2) {
    const max = Math.max(...values);
    const min = Math.min(...values);
    if (max > min) {
      return { originalPrice: max, currentPrice: min };
    }
  }

  return { originalPrice: null, currentPrice: values[0] };
}

function extractNotes(text: string): string | null {
  const badges: string[] = [];

  if (/\bno\s+pix\b|\bvia\s+pix\b|\bà\s+vista\s+no\s+pix\b/i.test(text)) {
    badges.push('No Pix');
  } else if (/\bà\s+vista\b/i.test(text)) {
    badges.push('À vista');
  }

  if (/\bfrete\s+gr[aá]tis\b/i.test(text)) {
    badges.push('Frete Grátis');
  }

  if (/\bmeli\s*\+/i.test(text)) {
    badges.push('Meli+');
  }

  if (/\bmenor\s+pre[cç]o(?:\s+hist[oó]rico)?\b/i.test(text)) {
    badges.push('Menor preço histórico');
  }

  if (/\bfull\b/i.test(text) && /\bentrega\s+full\b|\benvio\s+full\b|\bfrete\s+full\b/i.test(text)) {
    badges.push('Entrega Full');
  }

  if (/\bcom\s+moedas\b|\bmoedas\s+shopee\b/i.test(text)) {
    badges.push('Com Moedas');
  }

  return badges.length > 0 ? badges.join(' • ') : null;
}

function isCouponDiscountLine(line: string): boolean {
  return (
    /(?:\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*(?:OFF|de\s+desconto)|R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+)/i.test(
      line,
    ) ||
    /(?:em\s+compras?\s+)?(?:acima\s+de|a\s+partir\s+de|m[ií]n(?:imo)?\.?(?:\s+de)?)\s*R\$\s*[\d.,]+/i.test(
      line,
    ) ||
    /(?:lim(?:ite)?\.?|teto|m[aá]x(?:imo)?\.?|limitad[oa])(?:\s+(?:de|em|a))?\s*(?:desconto\s+(?:de\s+)?)?R\$\s*[\d.,]+/i.test(
      line,
    )
  );
}

/**
 * Extrai todos os cupons (código + regra de desconto associada) de uma mensagem
 * que contém um ou múltiplos cupons (ex: listas de cupons novos do Mercado Livre).
 */
function extractCouponEntries(rawText: string): CouponEntry[] {
  const lines = rawText.split(/\r?\n/);
  const entries: CouponEntry[] = [];
  const seen = new Set<string>();
  let pendingDiscountParts: string[] = [];

  const pushEntry = (code: string, discount: string | null) => {
    const upper = code.toUpperCase();
    if (seen.has(upper)) return;
    seen.add(upper);
    entries.push({
      code: upper,
      discount: discount?.trim() || null,
    });
  };

  for (const rawLine of lines) {
    const withoutUrls = rawLine.replace(URL_REGEX, '').trim();
    if (!withoutUrls) {
      // Linha em branco separa blocos; só limpa se já tivermos um cupom antes
      continue;
    }

    const cleanLine = stripFormattingEdges(withoutUrls);
    if (!cleanLine) continue;

    // Caso 1: Formato abreviado "ZOQMELI - R$20/159" ou "MELI10 - 10% OFF acima de R$ 100"
    const shortMatch = cleanLine.match(
      /^([A-Z0-9][A-Z0-9_-]{3,20})\s*[-–:]\s*((?:R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+|\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF).*)$/i,
    );
    if (
      shortMatch?.[1] &&
      shortMatch[2] &&
      isValidCouponCode(shortMatch[1], true)
    ) {
      pushEntry(shortMatch[1], shortMatch[2].replace(/\s+/g, ' ').trim());
      pendingDiscountParts = [];
      continue;
    }

    // Caso 2: Linha com rótulo explícito "Cupom: CODIGO" / "Código: CODIGO"
    const explicitMatch = withoutUrls.match(
      /(?:cupom|c[oó]digo(?:\s+promocional)?|use\s+o\s+(?:cupom|c[oó]digo)|aplique\s+o\s+cupom)\s*([:\-–]?)\s*[`*_"]*\s*([A-Za-z0-9][A-Za-z0-9_-]{2,23})\s*[`*_"]*(?=\s|$|[.,!?)])/i,
    );
    if (explicitMatch?.[2]) {
      const separator = explicitMatch[1] || '';
      const candidate = explicitMatch[2];
      if (isValidCouponCode(candidate, separator.length > 0)) {
        // Verifica se a própria linha também traz a descrição do desconto antes/depois do cupom
        const lineWithoutCoupon = stripFormattingEdges(
          withoutUrls.replace(explicitMatch[0], '').replace(/[-–:|•]+$/g, ''),
        );
        const inlineDiscount = isCouponDiscountLine(lineWithoutCoupon)
          ? lineWithoutCoupon
          : null;
        const discount =
          inlineDiscount ||
          (pendingDiscountParts.length > 0
            ? pendingDiscountParts.join(' ').replace(/\s+/g, ' ').trim()
            : null);
        pushEntry(candidate, discount);
        pendingDiscountParts = [];
        continue;
      }
    }

    // Caso 3: Emoji de cupom seguido diretamente do código (ex: 🎟️ MELI10)
    const emojiMatch = withoutUrls.match(
      /[🎟️🎫🏷️]\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,21})[`*_"]*(?=\s|$|[.,!?)])/u,
    );
    if (
      emojiMatch?.[1] &&
      !/^(OFF|PIX|TOP|VIP|CUPOM|NOVO)$/i.test(emojiMatch[1])
    ) {
      const discount =
        pendingDiscountParts.length > 0
          ? pendingDiscountParts.join(' ').replace(/\s+/g, ' ').trim()
          : null;
      pushEntry(emojiMatch[1], discount);
      pendingDiscountParts = [];
      continue;
    }

    // Caso 4: Linha de descrição de desconto/regra que precede o código do cupom
    if (isCouponDiscountLine(cleanLine)) {
      pendingDiscountParts.push(cleanLine);
      continue;
    }

    // Continuação de linha quebrada (ex: "Limite de\nR$ 150")
    if (pendingDiscountParts.length > 0 && /^R\$\s*[\d.,]+$/i.test(cleanLine)) {
      pendingDiscountParts.push(cleanLine);
      continue;
    }

    // Outra linha qualquer (cabeçalho/nota) reinicia o buffer de desconto pendente
    pendingDiscountParts = [];
  }

  return entries;
}

function extractCouponDiscountSummary(rawText: string): string | null {
  const cleanText = rawText.replace(/[*_~`]/g, '');

  // Junta linhas que descrevem percentual/valor OFF, mínimo e limite
  const parts: string[] = [];

  const offMatch = cleanText.match(
    /(\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF|at[eé]\s*\d{1,2}%\s*OFF|at[eé]\s*R\$\s*[\d.,]+\s*(?:OFF|de\s+desconto))/i,
  );
  if (offMatch?.[1]) {
    parts.push(offMatch[1].replace(/\s+/g, ' ').trim());
  }

  const minMatch = cleanText.match(
    /((?:em\s+compras?\s+)?(?:acima\s+de|a\s+partir\s+de|m[ií]n(?:imo)?\.?(?:\s+de)?)\s*R\$\s*[\d.,]+)/i,
  );
  if (minMatch?.[1]) {
    parts.push(
      minMatch[1].replace(/\s+/g, ' ').replace(/[,.;:\s]+$/, '').trim(),
    );
  }

  const limitMatch = cleanText.match(
    /((?:lim(?:ite)?\.?|teto|m[aá]x(?:imo)?\.?|limitad[oa])(?:\s+(?:de|em|a))?\s*(?:desconto\s+de\s+)?R\$\s*[\d.,]+)/i,
  );
  if (limitMatch?.[1]) {
    parts.push(
      limitMatch[1].replace(/\s+/g, ' ').replace(/[,.;:\s]+$/, '').trim(),
    );
  }

  if (parts.length > 0) {
    return parts.join(' • ');
  }

  // Formato abreviado de múltiplos cupons: "ZOQMELI - R$20/159"
  const shortCoupons = Array.from(
    cleanText.matchAll(
      /([A-Z0-9]{4,20})\s*[-–:]\s*(R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+)/gi,
    ),
  ).map((m) => `${m[1].toUpperCase()} (${m[2].replace(/\s+/g, '')})`);
  if (shortCoupons.length > 0) {
    return shortCoupons.join(' • ');
  }

  return null;
}

function extractCouponUsageNotes(rawText: string): string | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => stripFormattingEdges(l.replace(URL_REGEX, '')))
    .filter((l) => l.length >= 8);

  const notes: string[] = [];
  for (const line of lines) {
    if (
      /itens?\s+selecionados|mostrar\s+mais|pesquise\s+o\s+produto|todo\s+o\s+site|produtos?\s+selecionados|v[aá]lido\s+(?:para|em|no|at[eé])|exclusivo/i.test(
        line,
      )
    ) {
      notes.push(line);
    }
  }

  return notes.length > 0 ? notes.slice(0, 2).join('\n') : null;
}

/**
 * Detecta quando a mensagem é um ANÚNCIO DE CUPOM (ex: "Cupom Novo no Mercado Livre!! 20% OFF acima de R$ 199")
 * e NÃO a oferta de um produto específico.
 */
function detectCouponAnnouncement(
  rawText: string,
  extractedPrices: { originalPrice: number | null; currentPrice: number | null },
  coupon: string | null,
): boolean {
  const clean = rawText.replace(/[*_~`]/g, '');

  const hasExplicitProductDePor =
    /\bde\s*R\$\s*[\d.,]+\s*(?:por|para|->|→)\s*(?:apenas\s+|s[oó]\s+)?R\$\s*[\d.,]+/i.test(
      clean,
    );

  const hasCouponHeadline =
    /(?:^|\n)\s*[🔥⚡🚨💥🎟️🎫🏷️💸📣✨]*\s*(?:(?:liberado|novo|saiu)\s+)?cupo(?:m|ns)\s+(?:novo|novos|mercado\s*livre|no\s+mercado\s*livre|do\s+mercado\s*livre|ml|shopee|na\s+shopee|da\s+shopee|liberado|ativo|rel[aâ]mpago|especial|exclusivo|black|de\s+desconto|de\s+\d+%|dispon[ií]vel)/iu.test(
      clean,
    );

  // Cabeçalho explícito de anúncio de cupom (ex: "*CUPOM MERCADO LIVRE*") sempre vence,
  // mesmo se algum texto tiver uma abreviação inédita com R$ (exceto se tiver "De R$ X por R$ Y")
  if (hasCouponHeadline && !hasExplicitProductDePor) {
    return true;
  }

  // Se já existe preço de produto real (depois de remover regras de mínimo/limite), é oferta de produto
  if (extractedPrices.currentPrice !== null) {
    return false;
  }

  const hasCouponRulePattern =
    /(?:\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF|R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+)/i.test(clean) &&
    /(?:acima\s+de|a\s+partir\s+de|lim(?:ite)?\.?|limitad[oa]\s+(?:a|em)|teto\s+de|m[ií]n(?:imo)?\.?|m[aá]x(?:imo)?\.?|itens?\s+selecionados|todo\s+o\s+site|pesquise\s+o\s+produto|cupom|ative\s+aqui)/i.test(
      clean,
    );

  const hasGenericCouponInstruction =
    /(?:ative\s+o\s+cupom\s+e\s+pesquise|ative\s+aqui\s+e\s+utilize\s+no\s+produto|em\s+itens\s+selecionados.*mostrar\s+mais|lista\s+de\s+produtos\s+eleg[ií]veis)/i.test(
      clean,
    );

  return Boolean(
    hasCouponRulePattern ||
      (hasGenericCouponInstruction && coupon),
  );
}

function countAlphaNumeric(text: string): number {
  return (text.match(/[a-zA-ZÀ-ÿ0-9]/g) ?? []).length;
}

function getUppercaseRatio(text: string): { letterCount: number; ratio: number } {
  const letters = text.match(/[a-zA-ZÀ-ÿ]/g) ?? [];
  if (letters.length === 0) return { letterCount: 0, ratio: 0 };
  let upper = 0;
  for (const ch of letters) {
    if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
      upper += 1;
    }
  }
  return { letterCount: letters.length, ratio: upper / letters.length };
}

/**
 * Indica se um texto se parece com uma frase de chamada/hype promocional
 * (ex: "CORREEEE", "TÁ MUITO BARATO", "VERSÃO DE 512GB CORREEEE") em vez do nome do produto.
 */
export function isLikelyPromotionalHook(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  return STRONG_PROMO_HOOK_PATTERNS.some((p) => p.test(cleaned));
}

function isCandidateHookBeforeProduct(first: string, second: string): boolean {
  // O segundo candidato precisa parecer um nome de produto plausível
  if (countAlphaNumeric(second) < 5) return false;
  if (
    /^(?:obs|nota|aviso|aten[cç][aã]o|dica|importante|clique|acesse|confira|resgate|aplique|ative|use)\b/i.test(
      second,
    )
  ) {
    return false;
  }

  const firstCase = getUppercaseRatio(first);
  const secondCase = getUppercaseRatio(second);

  // Caso principal: Linha 1 em CAIXA ALTA (chamada/hook) + Linha 2 em Title Case/misto (nome real do produto)
  // Ex: "TESTO PRA TE DAR ENERGIA" -> "Testo Essencial - Precursor da Testosterona 60caps"
  // Ex: "CxB DA UNDER ARMOUR" -> "Tênis Charged Skyline 5 Under Armour (37 a 44)"
  // Ex: "18000 BTUs EM 10X S/ JUROS" -> "Ar-condicionado Samsung Inverter..."
  if (firstCase.letterCount >= 4 && firstCase.ratio >= 0.8 && secondCase.ratio < 0.75) {
    return true;
  }

  // Caso 2: Linha 1 contém expressão clara de chamada/hype (mesmo em minúsculas ou se ambas forem caixa alta)
  // Ex: "CAIU MAIS! Inacreditável" -> "Samsung Odyssey G5 2.7 Qhd 180 Hz..."
  if (isLikelyPromotionalHook(first) && !isLikelyPromotionalHook(second)) {
    return true;
  }

  // Caso 3: Linha 1 termina com ! ou ? (chamada interativa/exclamativa) e Linha 2 é nome limpo
  if (/[!?]\s*$/.test(first) && !/[!?]\s*$/.test(second) && second.length >= 8) {
    return true;
  }

  return false;
}

function extractTitleAndHeadline(rawText: string): {
  headline: string | null;
  title: string | null;
} {
  const rawLines = rawText.split(/\r?\n/);
  const candidates: Array<{ text: string; isItalic: boolean }> = [];

  for (const rawLine of rawLines) {
    const line = rawLine.replace(URL_REGEX, '').trim();
    if (!line) continue;
    if (SPAM_LINE_PATTERNS.some((p) => p.test(line))) continue;

    const cleaned = stripFormattingEdges(line);
    if (!cleaned) continue;

    // Atingiu a seção de preço/cupom/opção: se já coletamos candidatos antes dela, paramos aqui
    if (OFFER_SECTION_BOUNDARY_PATTERNS.some((p) => p.test(cleaned))) {
      if (candidates.length > 0) break;
      continue;
    }

    // Ignora linhas de metadados que podem aparecer entre a chamada e o nome do produto
    // (ex: "_Loja Oficial Kappa no ML_", "_em 10x sem juros_", "(Exclusivo Meli+)", "*220v*")
    if (NON_TITLE_META_LINE_PATTERNS.some((p) => p.test(cleaned))) continue;

    // Remove preço inline grudado no fim do título (ex: "Fone JBL - R$ 99,90")
    const withoutInlinePrice = cleaned
      .replace(/\s*[-–|:]?\s*(?:de\s+R\$|por\s+R\$|R\$)\s*[\d.,]+.*$/i, '')
      .trim();

    if (withoutInlinePrice.length < 4 || countAlphaNumeric(withoutInlinePrice) < 3) {
      continue;
    }

    const isItalic = /^(?:_[\s\S]+_|\*_[\s\S]+_\*|_\*[\s\S]+\*_)$/.test(line);
    candidates.push({ text: withoutInlinePrice, isItalic });
  }

  if (candidates.length === 0) {
    return { headline: null, title: null };
  }

  // Subtítulos em itálico (_tem na cor preta tbm_) não devem competir com o nome real do produto
  const nonItalic = candidates.filter((c) => !c.isItalic);
  const pool = (nonItalic.length > 0 ? nonItalic : candidates).map((c) => c.text);

  let selectedIdx = 0;
  while (
    selectedIdx + 1 < pool.length &&
    isCandidateHookBeforeProduct(pool[selectedIdx], pool[selectedIdx + 1])
  ) {
    selectedIdx += 1;
  }

  return {
    headline: selectedIdx > 0 ? pool[0] : null,
    title: pool[selectedIdx],
  };
}

export interface ParseOfferOptions {
  store?: 'ml' | 'shopee';
}

/**
 * Extrai título, preço antigo, preço atual, parcelamento, cupom e observações
 * de mensagens reais de grupos de promoção brasileiros — diferenciando
 * ofertas de produtos vs anúncios de cupom novo.
 */
export function parseOfferMessage(
  rawText: string,
  options?: ParseOfferOptions,
): ParsedOffer {
  if (!rawText || !rawText.trim()) {
    return {
      headline: null,
      title: null,
      originalPrice: null,
      currentPrice: null,
      installments: null,
      coupon: null,
      notes: null,
      isCouponAnnouncement: false,
      couponDiscount: null,
    };
  }

  const cleanedInput = stripContentAfterLastOfferUrl(rawText);

  const isShopeeContext =
    options?.store === 'shopee' ||
    (!options?.store && /\bshopee\b|shope\.ee|shp\.ee/i.test(cleanedInput));

  const installments = extractInstallments(cleanedInput);
  const coupon = extractCoupon(cleanedInput);
  const prices = extractPrices(cleanedInput);
  const isCouponAnnouncement = detectCouponAnnouncement(cleanedInput, prices, coupon);

  if (isCouponAnnouncement) {
    const couponEntries = extractCouponEntries(cleanedInput);
    const couponDiscount = extractCouponDiscountSummary(cleanedInput);
    const usageNotes = extractCouponUsageNotes(cleanedInput);
    const extraBadges = extractNotes(cleanedInput);
    const notes = [usageNotes, extraBadges].filter(Boolean).join('\n') || null;

    const primaryCoupon = couponEntries[0]?.code ?? coupon;
    const isMultiCoupon = couponEntries.length > 1;

    const defaultCouponTitle = isShopeeContext
      ? isMultiCoupon
        ? `Cupons Shopee (${couponEntries.length})`
        : primaryCoupon
          ? `Cupom Shopee: ${primaryCoupon}`
          : 'Cupom Novo na Shopee'
      : isMultiCoupon
        ? `Cupons Mercado Livre (${couponEntries.length})`
        : primaryCoupon
          ? `Cupom Mercado Livre: ${primaryCoupon}`
          : 'Cupom Novo no Mercado Livre';

    return {
      headline: null,
      title: defaultCouponTitle,
      originalPrice: null,
      currentPrice: null,
      installments: null,
      coupon: primaryCoupon,
      coupons: couponEntries.length > 0 ? couponEntries : undefined,
      notes,
      isCouponAnnouncement: true,
      couponDiscount,
    };
  }

  const notes = extractNotes(cleanedInput);
  const { headline, title } = extractTitleAndHeadline(cleanedInput);

  return {
    headline,
    title,
    originalPrice: prices.originalPrice,
    currentPrice: prices.currentPrice,
    installments,
    coupon,
    notes,
    isCouponAnnouncement: false,
    couponDiscount: null,
  };
}
