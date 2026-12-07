import { describe, expect, it } from 'vitest';
import {
  isLikelyPromotionalHook,
  parseOfferMessage,
} from '../src/parser/offerParser.js';

describe('offerParser', () => {
  it('extrai oferta completa com preço de/por, parcelamento, cupom explícito e notas', () => {
    const msg = `
🔥 *Smart TV Samsung 50" Crystal UHD 4K*
De ~R$ 2.599,00~ por R$ 1.899,00 no Pix
ou em até 10x de R$ 199,90 sem juros
🎟️ Cupom: MELI200
🚚 Frete grátis
👉 https://mercadolivre.com/sec/1AbCdEf
Entre no nosso grupo: https://chat.whatsapp.com/XYZ
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.title).toBe('Smart TV Samsung 50" Crystal UHD 4K');
    expect(parsed.originalPrice).toBe(2599);
    expect(parsed.currentPrice).toBe(1899);
    expect(parsed.installments).toBe('10x de R$ 199,90 sem juros');
    expect(parsed.coupon).toBe('MELI200');
    expect(parsed.notes).toBe('No Pix • Frete Grátis');
  });

  it('não confunde valor de cupom clicável com o preço do produto', () => {
    const msg = `
⚡ *Air Fryer Mondial 5L Family Inox*
💰 *R$ 269,90* (resgate o cupom de R$ 30 no anúncio)
🚚 Frete grátis com Meli+
🔗 https://mercadolivre.com/sec/2XyZ
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.title).toBe('Air Fryer Mondial 5L Family Inox');
    expect(parsed.originalPrice).toBeNull();
    expect(parsed.currentPrice).toBe(269.9);
    expect(parsed.coupon).toMatch(/Resgate o cupom de R\$ 30 no anúncio/i);
    expect(parsed.notes).toBe('Frete Grátis • Meli+');
  });

  it('extrai cupom entre backticks e ignora spam de @canal', () => {
    const msg = `
@achadinhos_top
*Tênis Nike Revolution 7 Masculino*
Por apenas R$ 249,99!
Use o código: \`ESPORTE15\`
https://produto.mercadolivre.com.br/MLB-1234567890-tenis-nike
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.title).toBe('Tênis Nike Revolution 7 Masculino');
    expect(parsed.currentPrice).toBe(249.99);
    expect(parsed.coupon).toBe('ESPORTE15');
  });

  it('extrai título removendo preço inline e identifica menor preço histórico', () => {
    const msg = `
Fone Bluetooth JBL Tune 520BT - R$ 199,00
Menor preço histórico! Em até 6x sem juros
https://mercadolivre.com/sec/3Jbl
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.title).toBe('Fone Bluetooth JBL Tune 520BT');
    expect(parsed.currentPrice).toBe(199);
    expect(parsed.installments).toMatch(/6x sem juros/i);
    expect(parsed.notes).toBe('Menor preço histórico');
  });

  it('lida graciosamente com mensagem contendo apenas o link', () => {
    const parsed = parseOfferMessage('https://mercadolivre.com/sec/OnlyLink');
    expect(parsed.title).toBeNull();
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.coupon).toBeNull();
    expect(parsed.isCouponAnnouncement).toBe(false);
  });

  it('reconhece anúncio de Cupom Novo (BLACKMELI) sem transformar mínimo/limite em preço de produto', () => {
    const msg = `
🔥 Cupom Novo no Mercado Livre!!

*20% OFF* em compras acima de R$ 199 - Limite de R$ 60

Cupom: *BLACKMELI*

Ative o cupom e pesquise o produto que deseja!
https://meli.la/1f7cBnk
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('BLACKMELI');
    expect(parsed.originalPrice).toBeNull();
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.couponDiscount).toContain('20% OFF');
    expect(parsed.couponDiscount).toContain('R$ 199');
    expect(parsed.couponDiscount).toContain('R$ 60');
  });

  it('reconhece anúncio de Cupom em itens selecionados (MELIUOT) sem confundir valores', () => {
    const msg = `
🔥 Cupom Mercado Livre

• Em itens selecionados, clique no link e após isso em "Mostrar mais" para ver a lista de produtos

💸 20% OFF acima de R$ 249, Limite de R$ 70
🎟️ Cupom: \`MELIUOT\`
✅ Confira: https://meli.la/2jxvseU

✅ Resgate aqui
https://mercadolivre.com/sec/1952Lr5
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('MELIUOT');
    expect(parsed.originalPrice).toBeNull();
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.couponDiscount).toContain('20% OFF');
    expect(parsed.couponDiscount).toContain('R$ 249');
    expect(parsed.couponDiscount).toContain('R$ 70');
    expect(parsed.notes).toContain('Mostrar mais');
  });

  it('NÃO confunde oferta real de produto com cupom (ex: Camisa Hering com cupom RELAMPAGO)', () => {
    const msg = `
🔥 CAMISA SOCIAL DA HERING
De: R$ 199,00
Por apenas: R$ 71,00
Cupom: RELAMPAGO
No Pix
https://meli.la/2mkjW32
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(false);
    expect(parsed.title).toBe('CAMISA SOCIAL DA HERING');
    expect(parsed.originalPrice).toBe(199);
    expect(parsed.currentPrice).toBe(71);
    expect(parsed.coupon).toBe('RELAMPAGO');
  });

  it('reconhece cupom com "limitado em R$50" (MELIG21) sem transformar teto em preço de produto', () => {
    const msg = `
*Liberado cupom de 15% OFF em Lojas Oficiais* no Mercado Livre🇧🇷

Aproveite os 15% OFF em Lojas Oficiais a partir de R$150 usando o cupom \`MELIG21\` limitado em R$50.
- Playstation (oficial) https://meli.la/2Yoidpv
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('MELIG21');
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.couponDiscount).toContain('15% OFF');
    expect(parsed.couponDiscount).toContain('R$150');
    expect(parsed.couponDiscount).toContain('R$50');
  });

  it('reconhece lista de múltiplos cupons no formato R$20/159 (ZOQMELI / MELIT94)', () => {
    const msg = `
*CUPOM MERCADO LIVRE*

🎟️ *ZOQMELI* - R$20/159
🎟️ *MELIT94* - R$230/1499

_Ative aqui e utilize no produto desejado:_
https://meli.la/1qNXygB
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('ZOQMELI');
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.originalPrice).toBeNull();
    expect(parsed.couponDiscount).toContain('ZOQMELI (R$20/159)');
    expect(parsed.couponDiscount).toContain('MELIT94 (R$230/1499)');
  });

  it('reconhece cupom com abreviação "máx R$15" (MODAPROMO) sem virar produto de R$ 15', () => {
    const msg = `
*CUPOM MERCADO LIVRE*

🎟️ *MODAPROMO*
15% OFF acima de R$59 máx R$15

_Ative aqui e utilize no produto desejado:_
https://meli.la/1qNXygB
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('MODAPROMO');
    expect(parsed.currentPrice).toBeNull();
    expect(parsed.originalPrice).toBeNull();
    expect(parsed.couponDiscount).toContain('15% OFF');
    expect(parsed.couponDiscount).toContain('R$59');
    expect(parsed.couponDiscount).toContain('R$15');
  });

  it('ignora texto chamativo (hook) e extrai o nome real do produto na segunda linha', () => {
    const msg = `
TESTO PRA TE DAR ENERGIA

Testo Essencial - Precursor da Testosterona 60caps

De R$ 99 por R$ 34 🦸‍♂️
Cupom: SUPERPROMO35 🎟️

https://meli.la/129mRQm
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(false);
    expect(parsed.headline).toBe('TESTO PRA TE DAR ENERGIA');
    expect(parsed.title).toBe('Testo Essencial - Precursor da Testosterona 60caps');
    expect(parsed.originalPrice).toBe(99);
    expect(parsed.currentPrice).toBe(34);
    expect(parsed.coupon).toBe('SUPERPROMO35');
  });

  it('ignora chamada em caixa alta e linha de Loja Oficial para extrair o nome real do produto', () => {
    const msg = `
*ESSE KAPPA TÁ DADO*
_Loja Oficial *Kappa* no ML_

*Tênis Kappa Run 200 (4 cores)*

De R$ 169 por *R$ 66* 🦸🏻‍♂️
Cupom: *MODAHOJE* 🎟️

https://meli.la/2ukNMnT
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.headline).toBe('ESSE KAPPA TÁ DADO');
    expect(parsed.title).toBe('Tênis Kappa Run 200 (4 cores)');
    expect(parsed.originalPrice).toBe(169);
    expect(parsed.currentPrice).toBe(66);
    expect(parsed.coupon).toBe('MODAHOJE');
  });

  it('ignora subtítulos em itálico, parcelamento intermediário e observações entre parênteses', () => {
    const msg1 = `
*NOTEBOOK BEM VIVO*
_em 10x sem juros_

*Notebook ASUS Vivobook Go 15 E1504 AMD RYZEN 5 7520U*

De R$ 4.199 por *R$ 2.499*
https://meli.la/2vGv31n
    `;
    expect(parseOfferMessage(msg1).title).toBe(
      'Notebook ASUS Vivobook Go 15 E1504 AMD RYZEN 5 7520U',
    );

    const msg2 = `
TENHO PENA É DOS VIZINHOS

Caixa De Som Amplificada Philco Flash Lights 250W PCX3800 Bivolt
(Exclusivo Meli+)

Por R$ 213 no Pix
https://meli.la/1eoK7fM
    `;
    expect(parseOfferMessage(msg2).title).toBe(
      'Caixa De Som Amplificada Philco Flash Lights 250W PCX3800 Bivolt',
    );

    const msg3 = `
Kit 4 Capas De Almofadas 45x45 Quadrada Sofá Natal
(Frete Grátis a partir de 2 kits)

Por R$ 12 à vista
https://meli.la/1Pq6vbp
    `;
    expect(parseOfferMessage(msg3).title).toBe(
      'Kit 4 Capas De Almofadas 45x45 Quadrada Sofá Natal',
    );
  });

  it('ignora linha apenas com emojis ou chamada mista (CAIU MAIS!) antes do nome do produto', () => {
    const emojiHook = `
😎😎😎

Óculos de Sol Quadrado Proteção Uv400

De R$ 99 por R$ 29
https://meli.la/1abc
    `;
    expect(parseOfferMessage(emojiHook).title).toBe(
      'Óculos de Sol Quadrado Proteção Uv400',
    );

    const mixedHook = `
🔥🔥 CAIU MAIS! Inacreditável

Samsung Odyssey G5 2.7 Qhd 180 Hz 0,03 ms G-sync Freesync

💵 R$ 1.199
https://meli.la/2abc
    `;
    expect(parseOfferMessage(mixedHook).title).toBe(
      'Samsung Odyssey G5 2.7 Qhd 180 Hz 0,03 ms G-sync Freesync',
    );
  });

  it('identifica corretamente frases puramente chamativas vs nomes reais em caixa alta', () => {
    expect(isLikelyPromotionalHook('CORREEEE O ULTRA CAIU MAIS!!!')).toBe(true);
    expect(isLikelyPromotionalHook('VERSÃO DE 512GB CORREEEE')).toBe(true);
    expect(
      isLikelyPromotionalHook(
        'LAVA E SECA SAMSUNG FRONT LOAD 13KG SMART COM AI CONTROL 127V',
      ),
    ).toBe(false);
    expect(isLikelyPromotionalHook('CAMISA SOCIAL DA HERING')).toBe(false);
  });

  it('remove assinatura Brick Lovers Club e tudo que vier depois do link da oferta', () => {
    const msg = `
*_Brick Lovers Club_*
‼️ LEGO Speed Champions Hipercarro Esportivo Bugatti Vision Gran Turismo 77253; Carro de brinquedo para montar ‼️

🛒 Vendido por Mercado Livre
😱 33% OFF
💸 De: R$ ~249,99~
🔥 Por: *R$ 167,11*
✅ Utilize o cupom: MUNDOINFANTIL
✅ MUNDOINFANTIL 12%Off Compra mínima R$ 129 Limite de R$ 50

🔎 Link de compra:
https://meli.la/18Lf1k8

*O preço e disponibilidade do produto podem variar. Sua compra gera uma comissão a Brick Lovers Club
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.headline).toBeNull();
    expect(parsed.title).toBe(
      'LEGO Speed Champions Hipercarro Esportivo Bugatti Vision Gran Turismo 77253; Carro de brinquedo para montar',
    );
    expect(parsed.originalPrice).toBe(249.99);
    expect(parsed.currentPrice).toBe(167.11);
    expect(parsed.coupon).toBe('MUNDOINFANTIL');
    expect(parsed.notes).toBeNull();
  });
});
