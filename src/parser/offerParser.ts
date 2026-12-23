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
  couponActivationSteps?: string[];
  couponScheduleNote?: string | null;
  isAppClaimCoupon?: boolean;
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

/**
 * Remove apenas linhas de spam/assinatura de grupos concorrentes sem cortar o texto
 * após o link — essencial para anúncios de cupom onde o link fica no passo 1
 * e os passos 2..4 / horário de uso vêm depois.
 */
function stripSpamLinesOnly(rawText: string): string {
  return rawText
    .split(/\r?\n/)
    .filter((line) => !SPAM_LINE_PATTERNS.some((p) => p.test(line)))
    .join('\n')
    .trim();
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
  'ESTIVER',
  'FICAR',
  'SEJA',
  'SERA',
  'SERÁ',
  'VAI',
  'PODE',
  'ESTA',
  'ESTÁ',
  'FOI',
  'FOR',
  'MEIA',
  'NOITE',
  'AMANHA',
  'AMANHÃ',
  'ANTES',
  'DEPOIS',
  'APLICATIVO',
  'APLICADO',
  'SALVO',
  'ATIVADO',
  'DISPONIVEL',
  'DISPONÍVEL',
  'USADO',
  'VALIDO',
  'VÁLIDO',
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
    /(?:🎟️?|🎫|🏷️?)\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,21})[`*_"]*(?=\s|$|[.,!?)])/gu;
  for (const m of text.matchAll(emojiRegex)) {
    const candidate = m[1];
    if (
      candidate &&
      !/^(OFF|PIX|TOP|VIP|CUPOM|NOVO)$/i.test(candidate) &&
      isValidCouponCode(candidate, false)
    ) {
      return candidate.toUpperCase();
    }
  }

  // 2b. Regra de desconto terminando em ": *CODIGO*" ou "- *CODIGO* 🎟️" (ex: "Cupom *R$ 40 OFF* em R$ 399 - *MELI8R* 🎟️")
  for (const rawLine of text.split(/\r?\n/)) {
    const withoutUrls = rawLine.replace(URL_REGEX, '').trim();
    if (!withoutUrls) continue;
    const trailingMatch = withoutUrls.match(
      /^(.+?)\s*[:\-–]\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,23})[`*_"]*\s*(?:[🎟️🎫🏷️]+)?\s*$/u,
    );
    if (trailingMatch?.[1] && trailingMatch[2]) {
      const prefixClean = stripFormattingEdges(trailingMatch[1]);
      const candidate = trailingMatch[2];
      if (
        isCouponDiscountLine(prefixClean) &&
        isValidCouponCode(candidate, true)
      ) {
        return candidate.toUpperCase();
      }
    }
  }

  // 3. Cupom clicável no anúncio ("Resgate o cupom de R$ 30 no anúncio" / "Aplique o *Cupom de 20% OFF no Anúncio*")
  const cleanForClickable = text.replace(/[*_~`]/g, '');
  const clickableMatch = cleanForClickable.match(
    /((?:resgat[ae]r?|ativ[ae]r?|apli(?:c[ae]r?|que)|marqu?e)\s+(?:o\s+)?cupom(?:\s+(?:de\s+)?(?:R\$\s*[\d.,]+|\d{1,2}%)(?:\s*OFF)?)?(?:\s+(?:no\s+an[uú]ncio|na\s+p[aá]gina|no\s+site|no\s+app))?)/i,
  );
  if (clickableMatch?.[1]) {
    const phrase = clickableMatch[1].replace(/\s+/g, ' ').trim();
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }

  return null;
}

/**
 * Remove menções de parcelas, preços unitários ("R$ 8 cada", "R$ 2/un", "cada um por R$ 8")
 * e regras de cupom (pedido mínimo, limite de desconto, R$ X OFF)
 * para nunca confundir esses valores com o preço principal do produto/kit.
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
    .replace(
      /(?:\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*(?:off|de\s+desconto))\s+em\s+R\$\s*[\d.,]+/gi,
      ' ',
    )
    .replace(/R\$\s*[\d.,]+\s*(?:off|de\s+desconto)/gi, ' ')
    .replace(
      /(?:em\s+compras?\s+|compras?\s+)?(?:acima\s+de|a\s+partir\s+de|m[ií]n(?:im[oa])?\.?(?:\s+de)?|compras?\s+de)\s*R\$\s*[\d.,]+/gi,
      ' ',
    )
    .replace(
      /(?:lim(?:ite)?\.?|teto|m[aá]x(?:imo)?\.?|limitad[oa])(?:\s+(?:de|em|a))?\s*(?:desconto\s+(?:de\s+)?)?R\$\s*[\d.,]+/gi,
      ' ',
    )
    // Preço unitário entre parênteses: "(R$ 8 cada)", "(R$ 22/un)", "(sai a R$ 8 o par)", "(cada um por R$ 8)"
    .replace(
      /\([^()\n]*R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*[^()\n]*\)/gi,
      (match) =>
        /\b(?:cada|un(?:id(?:ade)?|d)?|unit[aá]ri[oa]|par|pe[cç]a|p[cç]|kg|quilo|litro|lata|rolo|fralda|pacote|pct|caixa|cx|pote|frasco|garrafa|barra|barrinha|sach[eê]|c[aá]psula|caps?|dose|item)\b|\/[ \t]*(?:un|und|unid|par|kg|l\b|ml|g\b|p[cç]|pe[cç]a|lata|rolo|fralda|pct|cx|cada)|\bsai(?:ndo)?[ \t]+(?:a|por)\b/i.test(
          match,
        )
          ? ' '
          : match,
    )
    // Preço seguido diretamente de "cada": "R$ 8 cada", "R$8 cada", "R$ 2,88 cada pote", "R$ 8/cada"
    .replace(
      /R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*[ \t]*(?:\/[ \t]*)?cada\b/gi,
      ' ',
    )
    // Preço com barra por unidade: "R$ 8/un", "R$ 8/unid.", "R$ 10/kg", "R$ 2,50/lata"
    .replace(
      /R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*[ \t]*\/[ \t]*(?:un(?:id(?:ade)?|d)?|par|pe[cç]a|p[cç]|kg|quilo|litro|l|ml|g|lata|rolo|fralda|pacote|pct|caixa|cx|pote|frasco|garrafa|barra|barrinha|sach[eê]|c[aá]psula|caps?|dose|item)\b\.?/gi,
      ' ',
    )
    // Preço seguido de "por unidade", "a unidade", "o par", "por kg", etc.
    .replace(
      /R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*[ \t]+(?:(?:por|p\/)[ \t]+(?:un(?:id(?:ade)?|d)?|par|pe[cç]a|p[cç]|kg|quilo|litro|lata|rolo|fralda|pacote|pct|caixa|cx|pote|frasco|garrafa|barra|barrinha|sach[eê]|c[aá]psula|caps?|dose|item)|(?:a|o)[ \t]+(?:unid(?:ade)?|par|pe[cç]a|kg|quilo|litro|lata|rolo|fralda|dose|c[aá]psula|barrinha|sach[eê]|item))\b\.?/gi,
      ' ',
    )
    // Frases de preço unitário com "cada ... por R$ X" ou "valor/preço unitário: R$ X"
    .replace(
      /\bcada(?:[ \t]+[A-Za-zÀ-ÿ0-9]+){0,3}[ \t]+(?:sai(?:ndo)?[ \t]+)?(?:por|a)[ \t]+(?:apenas[ \t]+|s[oó][ \t]+|menos[ \t]+de[ \t]+)?[~*_]*R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*/gi,
      ' ',
    )
    .replace(
      /\b(?:valor|pre[cç]o)[ \t]+unit[aá]rio[ \t]*:?[ \t]*[~*_]*R\$[ \t]*[~*_]*[ \t]*[\d.,]+[~*_]*/gi,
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
  let lastEntryWithoutDiscountIdx = -1;

  const pushEntry = (code: string, discount: string | null) => {
    const upper = code.toUpperCase();
    if (seen.has(upper)) return;
    seen.add(upper);
    const entry: CouponEntry = {
      code: upper,
      discount: discount?.trim() || null,
    };
    entries.push(entry);
    lastEntryWithoutDiscountIdx = entry.discount ? -1 : entries.length - 1;
  };

  for (const rawLine of lines) {
    const withoutUrls = rawLine.replace(URL_REGEX, '').trim();
    if (!withoutUrls) {
      // Linha em branco separa blocos: impede associar desconto de um bloco ao cupom do bloco anterior
      lastEntryWithoutDiscountIdx = -1;
      continue;
    }

    const cleanLine = stripFormattingEdges(withoutUrls);
    if (!cleanLine) continue;

    // Caso 1: Formato abreviado "ZOQMELI - R$20/159", "MELI10 - 10% OFF..." ou "`X0MELI` > R$20 OFF a partir de R$199"
    const shortMatch = cleanLine.match(
      /^([A-Z0-9][A-Z0-9_-]{3,20})\s*[-–:>]\s*((?:R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+|\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF).*)$/i,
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

    // Caso 1b: Regra de desconto seguida do código no final da linha
    // Ex: "🎟️ R$180 OFF acima de R$999: *NKMELI*" ou "Cupom *R$ 40 OFF* em R$ 399 - *MELI8R* 🎟️"
    const trailingCodeMatch = withoutUrls.match(
      /^(.+?)\s*[:\-–]\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,23})[`*_"]*\s*(?:[🎟️🎫🏷️]+)?\s*$/u,
    );
    if (trailingCodeMatch?.[1] && trailingCodeMatch[2]) {
      const prefixClean = stripFormattingEdges(
        trailingCodeMatch[1].replace(/^\s*cupom\s+/i, ''),
      );
      const candidate = trailingCodeMatch[2];
      if (
        isCouponDiscountLine(prefixClean) &&
        isValidCouponCode(candidate, true)
      ) {
        const discount =
          pendingDiscountParts.length > 0
            ? [...pendingDiscountParts, prefixClean].join(' ').replace(/\s+/g, ' ').trim()
            : prefixClean;
        pushEntry(candidate, discount);
        pendingDiscountParts = [];
        continue;
      }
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
      /(?:🎟️?|🎫|🏷️?)\s*[`*_"]*([A-Z0-9][A-Z0-9_-]{3,21})[`*_"]*(?=\s|$|[.,!?)])/u,
    );
    if (
      emojiMatch?.[1] &&
      !/^(OFF|PIX|TOP|VIP|CUPOM|NOVO)$/i.test(emojiMatch[1]) &&
      isValidCouponCode(emojiMatch[1], false)
    ) {
      const discount =
        pendingDiscountParts.length > 0
          ? pendingDiscountParts.join(' ').replace(/\s+/g, ' ').trim()
          : null;
      pushEntry(emojiMatch[1], discount);
      pendingDiscountParts = [];
      continue;
    }

    // Caso 4: Linha de descrição de desconto/regra logo APÓS "Cupom: CODIGO" (ex: Tênis Ofertas)
    // ou que precede o próximo código de cupom
    if (isCouponDiscountLine(cleanLine)) {
      if (lastEntryWithoutDiscountIdx >= 0 && pendingDiscountParts.length === 0) {
        entries[lastEntryWithoutDiscountIdx].discount = cleanLine;
        lastEntryWithoutDiscountIdx = -1;
      } else {
        pendingDiscountParts.push(cleanLine);
      }
      continue;
    }

    // Continuação de linha quebrada (ex: "Limite de\nR$ 150")
    if (pendingDiscountParts.length > 0 && /^R\$\s*[\d.,]+$/i.test(cleanLine)) {
      pendingDiscountParts.push(cleanLine);
      continue;
    }

    // Outra linha qualquer (cabeçalho/nota) reinicia o buffer de desconto pendente
    pendingDiscountParts = [];
    lastEntryWithoutDiscountIdx = -1;
  }

  return entries;
}

function extractCouponDiscountSummary(rawText: string): string | null {
  const cleanText = rawText.replace(/[*_~`]/g, '');

  // Junta linhas que descrevem percentual/valor OFF, mínimo e limite
  const parts: string[] = [];

  const offMatch = cleanText.match(
    /(\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF|\bat[eé]\s*\d{1,2}%\s*OFF|\bat[eé]\s*R\$\s*[\d.,]+\s*(?:OFF|de\s+desconto)|\bcupom\s+de\s+R\$\s*[\d.,]+)/i,
  );
  if (offMatch?.[1]) {
    const normalizedOff = offMatch[1]
      .replace(/^cupom\s+de\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    parts.push(/OFF|desconto/i.test(normalizedOff) ? normalizedOff : `${normalizedOff} OFF`);
  }

  const minMatch =
    cleanText.match(
      /((?:em\s+compras?\s+)?(?:acima\s+de|a\s+partir\s+de|m[ií]n(?:imo)?\.?(?:\s+de)?)\s*R\$\s*[\d.,]+)/i,
    ) ||
    cleanText.match(
      /(?:\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF)\s+(em\s+R\$\s*[\d.,]+)/i,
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

  const scopeMatch = cleanText.match(
    /(em\s+(?:entregas?\s+full|lojas?\s+oficiais))/i,
  );
  if (scopeMatch?.[1] && parts.length > 0) {
    parts.push(scopeMatch[1].replace(/\s+/g, ' ').trim());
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

const NUMBERED_STEP_REGEX =
  /^\s*(?:([1-9])\s*(?:[.)\-–:]|\uFE0F?\u20E3)\s*|([1-9])\s+(?=[A-Za-zÀ-ÿ]))(.+)$/u;

const SCHEDULE_LINE_PATTERNS: RegExp[] = [
  /meia[\s-]*noite/i,
  /a\s+partir\s+d(?:as?|e|o)\s+(?:\d{1,2}\s*(?:h(?:\d{2})?|:\d{2})|meia[\s-]*noite|amanh[aã]|hoje)/i,
  /(?:use|usar|utiliz(?:ar|e)|v[aá]lido|ativo|liberado|come[cç]a|funciona|dispon[ií]vel)\s+(?:[àa]s|ap[oó]s|depois\s+d[aeo]|a\s+partir|hoje\s+[àa]s|amanh[aã]|meia[\s-]*noite)\b/i,
  /\b(?:00h(?:00)?|00:00|\d{1,2}h(?:\d{2})?)\b.*\b(?:use|usar|utiliz|resgat|v[aá]lido|ativo|liber|come[cç]|funciona|hor[aá]rio|cupom)\b/i,
  /\b(?:use|usar|utiliz|resgat|v[aá]lido|ativo|liber|come[cç]|funciona|hor[aá]rio|cupom)\b.*\b(?:00h(?:00)?|00:00|\d{1,2}h(?:\d{2})?)\b/i,
  /resgate\s+(?:agora|hoje|j[aá]).*(?:use|usar|utiliz|amanh[aã]|meia[\s-]*noite|00h|\d{1,2}h)/i,
];

function isScheduleLine(line: string): boolean {
  return SCHEDULE_LINE_PATTERNS.some((p) => p.test(line));
}

function normalizeStepText(rawStep: string, hadUrl: boolean): string {
  let step = rawStep
    .replace(URL_REGEX, '')
    .replace(/[*_~`]/g, '')
    .replace(/\u200B|\u200C|\u200D|\uFE0E|\uFE0F|\u2060/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Normaliza referências ao link da mensagem original ("aqui:", "NESTE LINK:", "por esse link:", "pelo link:")
  const mentionsLink =
    hadUrl ||
    /\b(?:neste\s+link|nesse\s+link|por\s+es[st]e\s+link|pelo\s+link|no\s+link|aqui)\s*:?\s*$/i.test(
      step,
    ) ||
    /(?:entre|abra|acesse)\s+no\s+(?:app|aplicativo)[^:]*:\s*$/i.test(step);

  if (mentionsLink) {
    step = step
      .replace(
        /\s*(?:neste\s+link|nesse\s+link|por\s+es[st]e\s+link|pelo\s+link|no\s+link|aqui)\s*:?\s*$/i,
        '',
      )
      .replace(/:\s*$/, '')
      .trim();
    if (step && !/link\s+abaixo/i.test(step)) {
      step = `${step} pelo link abaixo`;
    }
  } else {
    step = step.replace(/:\s*$/, '').trim();
  }

  return step;
}

/**
 * Extrai passos numerados de resgate no aplicativo (ex: "1 Entre no APP...", "2 Clique em Mais...").
 */
function extractCouponActivationSteps(rawText: string): string[] {
  const lines = rawText.split(/\r?\n/);
  const steps: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const match = trimmed.match(NUMBERED_STEP_REGEX);
    if (!match) continue;

    const hadUrl = URL_REGEX.test(trimmed);
    URL_REGEX.lastIndex = 0;

    const stepBody = normalizeStepText(match[3] || '', hadUrl);
    if (stepBody.length < 4) continue;
    // Evita confundir listagens de produtos com preço ("1. Mouse R$ 99") com passos de resgate
    if (/R\$\s*[\d.,]+/i.test(stepBody)) continue;

    steps.push(stepBody);
    if (steps.length >= 6) break;
  }

  return steps.length >= 2 ? steps : [];
}

/**
 * Extrai aviso de horário/regra de ativação antecipada
 * (ex: "Resgate Agora e use Meia-Noite", "o uso começa a partir da meia-noite!", "válido a partir das 20h").
 */
function extractCouponScheduleNote(rawText: string): string | null {
  const lines = rawText.split(/\r?\n/);
  let fallbackFromStep: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const isNumbered = NUMBERED_STEP_REGEX.test(trimmed);
    const cleaned = stripFormattingEdges(
      trimmed.replace(URL_REGEX, ' pelo link abaixo '),
    ).replace(/^(?:obs\.?|importante|aten[cç][aã]o|aviso)\s*:?\s*/i, '');
    if (cleaned.length < 8) continue;

    if (!isScheduleLine(cleaned)) continue;

    // Se a linha traz múltiplas frases (ex: aviso + instrução de resgate com link),
    // extrai só a frase do horário para ficar bem objetiva.
    let candidate = cleaned;
    if (candidate.includes('pelo link abaixo')) {
      const sentences = candidate
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const scheduleSentence = sentences.find(
        (s) => isScheduleLine(s) && !/pelo link abaixo/i.test(s),
      );
      if (scheduleSentence) {
        candidate = scheduleSentence;
      }
    }

    if (isNumbered) {
      if (!fallbackFromStep) {
        fallbackFromStep = candidate.replace(/^\d+\s*[.)\-–:]?\s*/, '').trim();
      }
      continue;
    }

    // Capitaliza a primeira letra caso venha em minúscula (ex: "resgate AGORA...")
    return candidate.charAt(0).toUpperCase() + candidate.slice(1);
  }

  return fallbackFromStep;
}

function detectAppClaimCoupon(
  rawText: string,
  hasAlphanumericCode: boolean,
  activationSteps: string[],
): boolean {
  if (hasAlphanumericCode) return false;
  if (activationSteps.length >= 2) return true;

  const clean = rawText.replace(/[*_~`]/g, '');
  return (
    /(?:no\s+(?:app|aplicativo)|rodap[eé]|canto\s+inferior|clicar?\s+em\s+["“']?resgatar|pr[oó]ximo\s+cupom|resgate\s+(?:o\s+)?cupom\s+(?:agora|hoje|j[aá]|para\s+usar|no\s+app|no\s+aplicativo)|liberou\s+o\s+resgate\s+de\s+um\s+cupom)/i.test(
      clean,
    )
  );
}

function extractCouponUsageNotes(
  rawText: string,
  scheduleNote: string | null,
  activationSteps: string[],
): string | null {
  const lines = rawText.split(/\r?\n/);
  const notes: string[] = [];
  const scheduleLower = scheduleNote?.toLowerCase() ?? '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Passos numerados já são exibidos em bloco dedicado
    if (activationSteps.length >= 2 && NUMBERED_STEP_REGEX.test(trimmed)) {
      continue;
    }

    const hadUrl = URL_REGEX.test(trimmed);
    URL_REGEX.lastIndex = 0;

    let line = stripFormattingEdges(
      trimmed.replace(URL_REGEX, hadUrl ? 'pelo link abaixo' : ''),
    ).replace(/^(?:obs\.?|importante|aten[cç][aã]o|aviso)\s*:?\s*/i, '');
    if (line.length < 8) continue;

    // Se a linha inteira já foi capturada como aviso de horário, não duplica
    if (scheduleLower && line.toLowerCase().includes(scheduleLower)) {
      // Mas se havia uma segunda frase útil (ex: "Pra resgatar, é só entrar pelo link abaixo e clicar em Resgatar"), mantém só ela
      const remaining = line
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(
          (s) =>
            s.length >= 8 &&
            !scheduleLower.includes(s.toLowerCase()) &&
            /resgat|clicar|app|aplicativo|selecionad|mostrar\s+mais/i.test(s),
        )
        .join(' ');
      if (remaining) {
        notes.push(remaining.replace(/entrar\s+aqui\s+pelo\s+link\s+abaixo/gi, 'entrar pelo link abaixo'));
      }
      continue;
    }

    if (
      /itens?\s+selecionados|mostrar\s+mais|pesquise\s+o\s+produto|todo\s+o\s+site|produtos?\s+selecionados|v[aá]lido\s+(?:para|em|no|at[eé])|exclusivo|clicar?\s+em\s+["“']?resgatar/i.test(
        line,
      )
    ) {
      line = line.replace(/entrar\s+aqui\s+pelo\s+link\s+abaixo/gi, 'entrar pelo link abaixo');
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

  // Ofertas de produto reais (ex: "💵 R$ 138 no PIX" + "🏷️ Resgate o cupom 20% OFF no anúncio" + "Link do produto:")
  // NUNCA devem ser confundidas com anúncio de cupom genérico.
  const hasExplicitProductOfferCue =
    hasExplicitProductDePor ||
    /link\s+do\s+produto/i.test(clean) ||
    /(?:^|\n)\s*[💵💰]+\s*(?:por(?:\s+(?:apenas|s[oó]))?\s*:?\s*)?R\$\s*[\d.,]+/iu.test(
      clean,
    );

  // Cabeçalhos de cupom devem aparecer no topo da mensagem (primeiras 2 linhas não vazias),
  // nunca no meio de uma oferta de produto (como "🏷️ Resgate o cupom 20% OFF no anúncio").
  const topLines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join('\n');

  const hasCouponHeadline =
    /(?:^|\n)\s*[🔥⚡🚨💥🎟️🎫🏷️💸📣✨🔴‼️❗👉⚠️]*\s*(?:(?:liberado|novo|novos|saiu|pr[oó]ximo|resgat[ae]r?(?:\s+o)?|resgatem!?)\s+)?cupo(?:m|ns)\s+(?:novo|novos|mercado\s*livre|no\s+mercado\s*livre|do\s+mercado\s*livre|ml|shopee|na\s+shopee|da\s+shopee|liberado|ativo|rel[aâ]mpago|especial|exclusivo|black|de\s+desconto|de\s+\d+%|dispon[ií]vel|\d{1,2}%\s*off|r\$\s*[\d.,]+\s*off|no\s+app|do\s+app|no\s+aplicativo|agora)/iu.test(
      topLines,
    ) ||
    /(?:^|\n)\s*[🔥⚡🚨💥🎟️🎫🏷️💸📣✨🔴‼️❗👉⚠️]*\s*(?:pr[oó]ximo\s+cupo(?:m|ns)|resgat[ae]r?\s+(?:o\s+)?cupo(?:m|ns)(?!\s+(?:\d{1,2}%\s*off\s+)?no\s+an[uú]ncio)|resgat[ae]r?\s+(?:r\$\s*[\d.,]+|\d{1,2}%)\s*off|sextou\s+com\s+uma\s+chuva\s+de\s+cupo(?:m|ns)|chuva\s+de\s+cupo(?:m|ns))/iu.test(
      topLines,
    );

  // Cabeçalho explícito de anúncio de cupom (ex: "*CUPOM MERCADO LIVRE*") sempre vence,
  // exceto quando há sinais explícitos de oferta de produto real (De/Por, 💵 R$ X, Link do produto)
  if (hasCouponHeadline && !hasExplicitProductOfferCue) {
    return true;
  }

  // Se já existe preço de produto real (depois de remover regras de mínimo/limite), é oferta de produto
  if (extractedPrices.currentPrice !== null) {
    return false;
  }

  const hasCouponRulePattern =
    /(?:\d{1,2}%\s*OFF|R\$\s*[\d.,]+\s*OFF|R\$\s*[\d.,]+\s*\/\s*(?:R\$\s*)?[\d.,]+)/i.test(clean) &&
    /(?:acima\s+de|a\s+partir\s+de|lim(?:ite)?\.?|limitad[oa]\s+(?:a|em)|teto\s+de|m[ií]n(?:imo)?\.?|m[aá]x(?:imo)?\.?|itens?\s+selecionados|todo\s+o\s+site|pesquise\s+o\s+produto|cupom|ative\s+aqui|resgat[ae]r?|meia[\s-]*noite|no\s+app|no\s+aplicativo|rodap[eé])/i.test(
      clean,
    );

  const hasGenericCouponInstruction =
    /(?:ative\s+o\s+cupom\s+e\s+pesquise|ative\s+aqui\s+e\s+utilize\s+no\s+produto|em\s+itens\s+selecionados.*mostrar\s+mais|lista\s+de\s+produtos\s+eleg[ií]veis)/i.test(
      clean,
    );

  const hasAppClaimTutorial =
    /cupo(?:m|ns)/i.test(clean) &&
    /resgat[ae]r?/i.test(clean) &&
    /(?:no\s+(?:app|aplicativo)|rodap[eé]|canto\s+inferior|meia[\s-]*noite|a\s+partir\s+d(?:as?|e|o)\s+\d{1,2}h)/i.test(
      clean,
    );

  return Boolean(
    hasCouponRulePattern ||
      hasAppClaimTutorial ||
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
  const fullWithoutSpam = stripSpamLinesOnly(rawText);

  const isShopeeContext =
    options?.store === 'shopee' ||
    (!options?.store && /\bshopee\b|shope\.ee|shp\.ee/i.test(fullWithoutSpam));

  const installments = extractInstallments(cleanedInput);
  const coupon = extractCoupon(cleanedInput);
  const prices = extractPrices(cleanedInput);
  const fullPrices = extractPrices(fullWithoutSpam);
  const isCouponAnnouncement =
    detectCouponAnnouncement(cleanedInput, prices, coupon) ||
    (prices.currentPrice === null &&
      fullPrices.currentPrice === null &&
      detectCouponAnnouncement(fullWithoutSpam, fullPrices, extractCoupon(fullWithoutSpam)));

  if (isCouponAnnouncement) {
    const couponSource = fullWithoutSpam || cleanedInput;
    const couponEntries = extractCouponEntries(couponSource);
    const couponDiscount = extractCouponDiscountSummary(couponSource);
    const activationSteps = extractCouponActivationSteps(couponSource);
    const scheduleNote = extractCouponScheduleNote(couponSource);
    const usageNotes = extractCouponUsageNotes(
      couponSource,
      scheduleNote,
      activationSteps,
    );
    const extraBadges = extractNotes(couponSource);
    const notes = [usageNotes, extraBadges].filter(Boolean).join('\n') || null;

    const rawPrimaryCoupon =
      couponEntries[0]?.code ?? extractCoupon(couponSource) ?? coupon;
    const hasAlphanumericCode = Boolean(
      couponEntries.length > 0 ||
        (rawPrimaryCoupon && /^[A-Z0-9_-]{3,24}$/.test(rawPrimaryCoupon.trim())),
    );
    const isAppClaimCoupon = detectAppClaimCoupon(
      couponSource,
      hasAlphanumericCode,
      activationSteps,
    );

    // Em cupons de resgate no app (sem código digitável), não polui o campo `coupon` com texto genérico ("Resgate o cupom")
    const primaryCoupon = isAppClaimCoupon ? null : rawPrimaryCoupon;
    const isMultiCoupon = couponEntries.length > 1;

    const defaultCouponTitle = isShopeeContext
      ? isAppClaimCoupon
        ? 'Resgate Cupom no App — Shopee'
        : isMultiCoupon
          ? `Cupons Shopee (${couponEntries.length})`
          : primaryCoupon
            ? `Cupom Shopee: ${primaryCoupon}`
            : 'Cupom Novo na Shopee'
      : isAppClaimCoupon
        ? 'Resgate Cupom no App — Mercado Livre'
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
      couponActivationSteps: activationSteps.length > 0 ? activationSteps : undefined,
      couponScheduleNote: scheduleNote,
      isAppClaimCoupon,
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
