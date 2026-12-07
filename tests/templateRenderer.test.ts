import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COUPON_TEMPLATE,
  DEFAULT_TEMPLATE,
} from '../src/config/defaults.js';
import {
  renderCouponTemplate,
  renderOfferTemplate,
} from '../src/parser/templateRenderer.js';

describe('templateRenderer', () => {
  it('renderiza todos os campos quando presentes', () => {
    const text = renderOfferTemplate(DEFAULT_TEMPLATE, {
      title: 'Smart TV Samsung 50" 4K',
      originalPrice: 2599,
      currentPrice: 1899,
      installments: '10x de R$ 199,90 sem juros',
      coupon: 'MELI200',
      notes: 'No Pix • Frete Grátis',
      link: 'https://mercadolivre.com/sec/MeuLink1',
    });

    expect(text).toContain('🔥 *Smart TV Samsung 50" 4K*');
    expect(text).toContain('~De: R$');
    expect(text).toContain('2.599,00~');
    expect(text).toContain('1.899,00');
    expect(text).toContain('💳 10x de R$ 199,90 sem juros');
    expect(text).toContain('🎟️ *Cupom:* `MELI200`');
    expect(text).toContain('✨ No Pix • Frete Grátis');
    expect(text).toContain('https://mercadolivre.com/sec/MeuLink1');
    expect(text).not.toContain('\n\n\n');
  });

  it('omite linhas opcionais vazias sem deixar rótulos órfãos', () => {
    const text = renderOfferTemplate(DEFAULT_TEMPLATE, {
      title: 'Cabo USB-C Baseus 100W',
      originalPrice: null,
      currentPrice: 39.9,
      installments: null,
      coupon: null,
      notes: null,
      link: 'https://mercadolivre.com/sec/MeuLink2',
    });

    expect(text).toContain('🔥 *Cabo USB-C Baseus 100W*');
    expect(text).toContain('39,90');
    expect(text).not.toContain('~De:');
    expect(text).not.toContain('Cupom');
    expect(text).not.toContain('💳');
    expect(text).not.toContain('✨');
    expect(text).not.toContain('\n\n\n');
  });

  it('usa fallback limpo quando título e preço não existem (ex: página de cupons)', () => {
    const text = renderOfferTemplate(DEFAULT_TEMPLATE, {
      title: null,
      originalPrice: null,
      currentPrice: null,
      installments: null,
      coupon: 'Resgate o cupom na página',
      notes: null,
      link: 'https://mercadolivre.com/sec/CuponsML',
    });

    expect(text).toContain('🔥 *Oferta Mercado Livre*');
    expect(text).toContain('Confira no link');
    expect(text).toContain('🎟️ *Cupom:* Resgate o cupom na página');
  });

  it('renderiza anúncio de cupom novo com template dedicado sem preços falsos', () => {
    const text = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      title: 'Cupom Mercado Livre: BLACKMELI',
      originalPrice: null,
      currentPrice: null,
      installments: null,
      coupon: 'BLACKMELI',
      notes: 'Ative o cupom e pesquise o produto que deseja!',
      isCouponAnnouncement: true,
      couponDiscount: '20% OFF • em compras acima de R$ 199 • Limite de R$ 60',
      link: 'https://meli.la/MeuCupom1',
    });

    expect(text).toContain('CUPOM NOVO NO MERCADO LIVRE');
    expect(text).toContain('20% OFF • em compras acima de R$ 199 • Limite de R$ 60');
    expect(text).toContain('🔑 *Cupom:* `BLACKMELI`');
    expect(text).toContain('https://meli.la/MeuCupom1');
    expect(text).not.toContain('Por apenas');
    expect(text).not.toContain('De:');
  });

  it('mantém frase chamativa e nome do produto abaixo quando ambos existem', () => {
    const customTemplate = `🔥 {{titulo}}\n\n{{preco_antigo_linha}}💰 Por apenas: {{preco}}\n{{cupom_linha}}\n🛒 Compre aqui:\n{{link}}`;
    const renderedCustom = renderOfferTemplate(customTemplate, {
      headline: 'TESTO PRA TE DAR ENERGIA',
      title: 'Testo Essencial - Precursor da Testosterona 60caps',
      originalPrice: 99,
      currentPrice: 34,
      installments: null,
      coupon: 'SUPERPROMO35',
      notes: null,
      link: 'https://meli.la/299rSXU',
    });

    expect(renderedCustom).toContain(
      '🔥 TESTO PRA TE DAR ENERGIA\nTesto Essencial - Precursor da Testosterona 60caps',
    );

    const renderedDefault = renderOfferTemplate(DEFAULT_TEMPLATE, {
      headline: 'TESTO PRA TE DAR ENERGIA',
      title: 'Testo Essencial - Precursor da Testosterona 60caps',
      originalPrice: 99,
      currentPrice: 34,
      installments: null,
      coupon: 'SUPERPROMO35',
      notes: null,
      link: 'https://meli.la/299rSXU',
    });

    expect(renderedDefault).toContain(
      '🔥 *TESTO PRA TE DAR ENERGIA*\n*Testo Essencial - Precursor da Testosterona 60caps*',
    );
  });
});
