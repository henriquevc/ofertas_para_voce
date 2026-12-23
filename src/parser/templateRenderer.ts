import {
  DEFAULT_COUPON_TEMPLATE,
  DEFAULT_TEMPLATE,
} from '../config/defaults.js';
import { formatBrl, type ParsedOffer } from './offerParser.js';

export interface RenderOfferData extends ParsedOffer {
  link: string;
  store?: 'ml' | 'shopee' | 'other';
}

function detectStoreFromData(data: RenderOfferData): 'ml' | 'shopee' | 'other' {
  if (data.store) return data.store;
  if (/shopee\.com\.br|shope\.ee|shp\.ee/i.test(data.link || '')) {
    return 'shopee';
  }
  return 'ml';
}

function isCouponCode(coupon: string): boolean {
  return /^[A-Z0-9_-]{3,24}$/.test(coupon.trim());
}

/**
 * Renderiza o template fixo configurável pelo usuário.
 * Variáveis suportadas:
 * - {{chamada}} / {{chamada_linha}}
 * - {{titulo}}
 * - {{loja}}
 * - {{preco}}
 * - {{preco_antigo}} / {{preco_antigo_linha}}
 * - {{parcelamento}} / {{parcelamento_linha}}
 * - {{cupom}} / {{cupom_linha}}
 * - {{observacao}} / {{observacao_linha}}
 * - {{link}}
 */
export function renderOfferTemplate(
  template: string,
  data: RenderOfferData,
): string {
  const tpl = template && template.trim() ? template : DEFAULT_TEMPLATE;
  const store = detectStoreFromData(data);
  const storeLabel =
    store === 'shopee' ? 'Shopee' : store === 'other' ? 'Oferta' : 'Mercado Livre';

  const fallbackTitle =
    store === 'shopee'
      ? 'Oferta Shopee'
      : store === 'other'
        ? 'Oferta Especial'
        : 'Oferta Mercado Livre';

  const titulo = data.title?.trim() || fallbackTitle;
  const rawHeadline = data.headline?.trim() || '';
  const chamada =
    rawHeadline && rawHeadline.toLowerCase() !== titulo.toLowerCase()
      ? rawHeadline
      : '';
  const preco =
    data.currentPrice !== null ? formatBrl(data.currentPrice) : 'Confira no link';
  const precoAntigo =
    data.originalPrice !== null ? formatBrl(data.originalPrice) : '';
  const parcelamento = data.installments?.trim() || '';
  const cupom = data.coupon?.trim() || '';
  const observacao = data.notes?.trim() || '';

  const chamadaLinha = chamada ? `${chamada}\n` : '';
  const precoAntigoLinha = precoAntigo ? `~De: ${precoAntigo}~\n` : '';
  const parcelamentoLinha = parcelamento ? `💳 ${parcelamento}\n` : '';
  const cupomLinha = cupom
    ? isCouponCode(cupom)
      ? `🎟️ *Cupom:* \`${cupom}\`\n`
      : `🎟️ *Cupom:* ${cupom}\n`
    : '';
  const observacaoLinha = observacao ? `✨ ${observacao}\n` : '';

  const hasExplicitHeadlineToken =
    tpl.includes('{{chamada}}') || tpl.includes('{{chamada_linha}}');

  let output = tpl;

  // Se o template não usa {{chamada}} explicitamente e a oferta tem frase chamativa,
  // mantém os dois juntos: frase chamativa em cima e nome real do produto logo abaixo.
  if (chamada && !hasExplicitHeadlineToken) {
    output = output.split('*{{titulo}}*').join(`*${chamada}*\n*${titulo}*`);
    output = output.split('{{titulo}}').join(`${chamada}\n${titulo}`);
  }

  const replacements: Record<string, string> = {
    '{{chamada}}': chamada,
    '{{chamada_linha}}': chamadaLinha,
    '{{titulo}}': titulo,
    '{{loja}}': storeLabel,
    '{{preco}}': preco,
    '{{preco_antigo}}': precoAntigo,
    '{{preco_antigo_linha}}': precoAntigoLinha,
    '{{parcelamento}}': parcelamento,
    '{{parcelamento_linha}}': parcelamentoLinha,
    '{{cupom}}': cupom,
    '{{cupom_linha}}': cupomLinha,
    '{{observacao}}': observacao,
    '{{observacao_linha}}': observacaoLinha,
    '{{link}}': data.link,
  };

  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value);
  }

  // Normaliza excesso de quebras de linha geradas quando blocos opcionais estão vazios
  return output
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Renderiza anúncios de cupom novo (Mercado Livre ou Shopee) sem preço de produto falso.
 * Variáveis suportadas:
 * - {{titulo}}
 * - {{loja}}
 * - {{desconto}} / {{desconto_linha}}
 * - {{cupom}} / {{cupom_linha}}
 * - {{observacao}} / {{observacao_linha}}
 * - {{link}}
 */
export function renderCouponTemplate(
  couponTemplate: string,
  data: RenderOfferData,
): string {
  const store = detectStoreFromData(data);
  const storeLabel = store === 'shopee' ? 'Shopee' : 'Mercado Livre';

  let tpl =
    couponTemplate && couponTemplate.trim()
      ? couponTemplate
      : DEFAULT_COUPON_TEMPLATE;

  // Se o template salvo tiver o cabeçalho padrão "NO MERCADO LIVRE", adapta automaticamente para "NA SHOPEE" apenas em cupons da Shopee
  if (store === 'shopee') {
    tpl = tpl
      .replace(/NO\s+MERCADO\s+LIVRE/g, 'NA SHOPEE')
      .replace(/no\s+Mercado\s+Livre/gi, 'na Shopee')
      .replace(/MERCADO\s+LIVRE/g, 'SHOPEE');
  }

  const couponsList =
    data.coupons && data.coupons.length > 1 ? data.coupons : null;
  const isAppClaim = Boolean(data.isAppClaimCoupon && !couponsList);

  if (couponsList) {
    tpl = tpl
      .replace(/CUPOM\s+NOVO/g, 'CUPONS NOVOS')
      .replace(/Cupom\s+Novo/gi, 'Cupons Novos')
      .replace(/Ative\s+o\s+cupom/gi, 'Ative os cupons');
  } else if (isAppClaim) {
    tpl = tpl
      .replace(/CUPOM\s+NOVO\s+NO\s+MERCADO\s+LIVRE/g, 'RESGATE CUPOM NO APP DO MERCADO LIVRE')
      .replace(/Cupom\s+Novo\s+no\s+Mercado\s+Livre/gi, 'Resgate Cupom no App do Mercado Livre')
      .replace(/CUPOM\s+NOVO\s+NA\s+SHOPEE/g, 'RESGATE CUPOM NO APP DA SHOPEE')
      .replace(/Cupom\s+Novo\s+na\s+Shopee/gi, 'Resgate Cupom no App da Shopee')
      .replace(/CUPOM\s+NOVO/g, 'RESGATE CUPOM NO APP')
      .replace(/Ative\s+o\s+cupom\s*\/\s*confira\s+os\s+produtos/gi, 'Abra o app / resgate por aqui');
  }

  const titulo =
    data.title?.trim() ||
    (store === 'shopee'
      ? isAppClaim
        ? 'Resgate Cupom no App — Shopee'
        : couponsList
          ? 'Cupons Novos na Shopee'
          : 'Cupom Novo na Shopee'
      : isAppClaim
        ? 'Resgate Cupom no App — Mercado Livre'
        : couponsList
          ? 'Cupons Novos no Mercado Livre'
          : 'Cupom Novo no Mercado Livre');
  const desconto = data.couponDiscount?.trim() || '';
  const cupom = data.coupon?.trim() || '';
  const horario = data.couponScheduleNote?.trim() || '';
  const passosLista = (data.couponActivationSteps || [])
    .map((s) => s.trim())
    .filter(Boolean);
  const passos = passosLista.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
  const observacao = data.notes?.trim() || '';

  let descontoLinha: string;
  let cupomLinha: string;

  if (couponsList) {
    const blocks = couponsList.map((entry) => {
      const codeFormatted = isCouponCode(entry.code)
        ? `🔑 *Cupom:* \`${entry.code}\``
        : `🔑 *Cupom:* ${entry.code}`;
      return entry.discount
        ? `💸 *${entry.discount}*\n${codeFormatted}`
        : codeFormatted;
    });
    descontoLinha = '';
    cupomLinha = `${blocks.join('\n\n')}\n\n`;
  } else {
    descontoLinha = desconto ? `💸 *${desconto}*\n` : '';
    cupomLinha = cupom
      ? isCouponCode(cupom)
        ? `🔑 *Cupom:* \`${cupom}\`\n`
        : `🔑 *Cupom:* ${cupom}\n`
      : '';
  }

  const horarioLinha = horario ? `⏰ *${horario}*\n` : '';
  const passosLinha = passos ? `\n📲 *Como resgatar no app:*\n${passos}\n` : '';
  const baseObservacaoLinha = observacao ? `ℹ️ ${observacao}\n` : '';

  const hasExplicitScheduleToken =
    tpl.includes('{{horario}}') || tpl.includes('{{horario_linha}}');
  const hasExplicitStepsToken =
    tpl.includes('{{passos}}') || tpl.includes('{{passos_linha}}');

  // Se o template salvo não usa {{horario_linha}} ou {{passos_linha}} explicitamente,
  // injeta automaticamente no bloco {{observacao_linha}} para nunca perder horário nem passo a passo.
  const observacaoLinha = [
    !hasExplicitScheduleToken ? horarioLinha : '',
    baseObservacaoLinha,
    !hasExplicitStepsToken ? passosLinha : '',
  ]
    .filter(Boolean)
    .join('');

  const replacements: Record<string, string> = {
    '{{titulo}}': titulo,
    '{{loja}}': storeLabel,
    '{{desconto}}': desconto,
    '{{desconto_linha}}': descontoLinha,
    '{{cupom}}': cupom,
    '{{cupom_linha}}': cupomLinha,
    '{{horario}}': horario,
    '{{horario_linha}}': horarioLinha,
    '{{passos}}': passos,
    '{{passos_linha}}': passosLinha,
    '{{observacao}}': observacao,
    '{{observacao_linha}}': observacaoLinha,
    '{{link}}': data.link,
  };

  let output = tpl;
  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value);
  }

  return output
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
