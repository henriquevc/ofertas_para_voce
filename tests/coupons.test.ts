import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_COUPON_TEMPLATE } from '../src/config/defaults.js';
import { AppDatabase } from '../src/db/database.js';
import { OffersRepository } from '../src/db/offersRepo.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import {
  getNextMlCouponImage,
  listMlCouponImageFiles,
  resetMlCouponImageRotation,
} from '../src/ml/couponImages.js';
import { parseOfferMessage } from '../src/parser/offerParser.js';
import { renderCouponTemplate } from '../src/parser/templateRenderer.js';
import { OfferProcessor } from '../src/pipeline/offerProcessor.js';
import { DispatchQueue } from '../src/queue/dispatchQueue.js';

describe('Cupons — Lista múltipla, imagem rotativa ML e envio imediato', () => {
  it('extrai e renderiza todos os cupons de uma lista com regras individuais', () => {
    const raw = `🔥 Cupons Novos no Mercado Livre!!

*10% OFF* em compras acima de R$ 199 - Limite de R$ 150
Cupom: *OFFPRATECHCASA*

*8% OFF* em compras acima de R$ 199 - Limite de R$ 100
Cupom: *OFERTAS*

*10% OFF* em compras acima de R$ 119 - Limite de R$ 40
Cupom: *USMELI*

*15% OFF* em compras acima de R$ 200 - Limite de R$ 80
Cupom: *MELIIY*

*25% OFF* em compras acima de R$ 1 - Limite de R$ 500
Cupom: *MELIPROMOJA*

Ative os cupons e pesquise o produto que deseja!
https://meli.la/1RJsFu8`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupons).toHaveLength(5);
    expect(parsed.coupons?.map((c) => c.code)).toEqual([
      'OFFPRATECHCASA',
      'OFERTAS',
      'USMELI',
      'MELIIY',
      'MELIPROMOJA',
    ]);
    expect(parsed.coupons?.[0].discount).toContain('10% OFF');
    expect(parsed.coupons?.[0].discount).toContain('R$ 150');
    expect(parsed.coupons?.[4].discount).toContain('25% OFF');
    expect(parsed.coupons?.[4].discount).toContain('R$ 500');

    const rendered = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      ...parsed,
      link: 'https://meli.la/MeuLink1',
    });

    expect(rendered).toContain('CUPONS NOVOS NO MERCADO LIVRE');
    expect(rendered).toContain('`OFFPRATECHCASA`');
    expect(rendered).toContain('`OFERTAS`');
    expect(rendered).toContain('`USMELI`');
    expect(rendered).toContain('`MELIIY`');
    expect(rendered).toContain('`MELIPROMOJA`');
    expect(rendered).toContain('10% OFF em compras acima de R$ 199 - Limite de R$ 150');
    expect(rendered).toContain('25% OFF em compras acima de R$ 1 - Limite de R$ 500');
    expect(rendered).toContain('https://meli.la/MeuLink1');
  });

  it('rotaciona imagens do Mercado Livre sem repetir consecutivamente', () => {
    resetMlCouponImageRotation();
    const files = listMlCouponImageFiles();
    expect(files.length).toBeGreaterThanOrEqual(4);

    const picked: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const img = getNextMlCouponImage();
      expect(img).not.toBeNull();
      expect(img!.buffer.length).toBeGreaterThan(1000);
      picked.push(img!.filename);
    }

    // Todos os arquivos distintos devem ter sido usados no ciclo
    expect(new Set(picked).size).toBe(files.length);
  });

  it('envia cupom da Shopee imediatamente sem enfileirar na DispatchQueue', async () => {
    const db = new AppDatabase(':memory:');
    const settingsRepo = new SettingsRepository(db);
    const offersRepo = new OffersRepository(db);
    settingsRepo.update({
      sourceGroups: ['fonte@g.us'],
      destinationGroup: 'destino@g.us',
      isPaused: false,
      minDelayMs: 600_000, // 10 min na fila
      maxDelayMs: 600_000,
      shopeeEnabled: true,
      shopeeAffiliateId: '183999888',
    });

    const queue = new DispatchQueue(settingsRepo);
    const enqueueSpy = vi.spyOn(queue, 'enqueue');
    const sendOffer = vi.fn(async () => {});

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: {
        generateAffiliateLink: vi.fn(async () => 'https://meli.la/x'),
      } as any,
      shopeeFetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        url: 'https://shopee.com.br/m/cupons',
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => '<html></html>',
      })) as any,
      whatsapp: {
        getGroupName: () => 'Grupo Teste',
        sendOffer,
        downloadImage: vi.fn(async () => null),
      } as any,
      queue,
    });

    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'fonte@g.us',
      text: `🔥 Cupons Novos na Shopee!!

*10% OFF* acima de R$ 100
Cupom: *SHOPEE10*

*20% OFF* acima de R$ 200
Cupom: *SHOPEE20*

https://shopee.com.br/m/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    // Não entrou na fila de 10 minutos!
    expect(enqueueSpy).not.toHaveBeenCalled();
    expect(queue.getStatus().pending).toBe(0);

    // Foi enviado imediatamente com os 2 cupons!
    expect(sendOffer).toHaveBeenCalledTimes(1);
    const [dest, text] = sendOffer.mock.calls[0] as unknown as [string, string];
    expect(dest).toBe('destino@g.us');
    expect(text).toContain('`SHOPEE10`');
    expect(text).toContain('`SHOPEE20`');

    const recent = offersRepo.listRecent(5);
    expect(recent[0]?.status).toBe('SENT');

    queue.clear();
    db.close();
  });

  it('extrai e renderiza cupom de resgate no app com horário (ex: Próximo Cupom 30% OFF meia-noite)', () => {
    const raw = `Próximo Cupom 30% OFF Mercado Livre

👉 Resgate Agora e use Meia-Noite

1 Entre no APP do Meli aqui: https://meli.la/2tdsUbS
2 Clique em "Mais" no rodapé do APP
3 Depois clique em "Cupons do 12.12"
4 Resgate o cupom`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.isAppClaimCoupon).toBe(true);
    expect(parsed.coupon).toBeNull();
    expect(parsed.couponDiscount).toBe('30% OFF');
    expect(parsed.couponScheduleNote).toContain('Resgate Agora e use Meia-Noite');
    expect(parsed.couponActivationSteps).toEqual([
      'Entre no APP do Meli pelo link abaixo',
      'Clique em "Mais" no rodapé do APP',
      'Depois clique em "Cupons do 12.12"',
      'Resgate o cupom',
    ]);

    const rendered = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      ...parsed,
      link: 'https://meli.la/2JFUTVb',
    });

    expect(rendered).toContain('RESGATE CUPOM NO APP DO MERCADO LIVRE');
    expect(rendered).toContain('30% OFF');
    expect(rendered).toContain('⏰ *Resgate Agora e use Meia-Noite*');
    expect(rendered).toContain('📲 *Como resgatar no app:*');
    expect(rendered).toContain('1. Entre no APP do Meli pelo link abaixo');
    expect(rendered).toContain('2. Clique em "Mais" no rodapé do APP');
    expect(rendered).toContain('3. Depois clique em "Cupons do 12.12"');
    expect(rendered).toContain('4. Resgate o cupom');
    expect(rendered).toContain('Abra o app / resgate por aqui:');
    expect(rendered).toContain('https://meli.la/2JFUTVb');
    expect(rendered).not.toContain('2tdsUbS');
  });

  it('preserva passos numerados com emojis e aviso de horário que vêm DEPOIS do link', () => {
    const raw = `🎟 25% OFF limite de R$ 40 em ENTREGAS FULL

1️⃣ Abra o aplicativo do Meli NESTE LINK:
🔗 https://meli.la/1DAGM8y
2️⃣ Vá até a aba “Mais” (no rodapé)
3️⃣ Selecione “Cupons do 12.12”
4️⃣ Resgate o cupom.

⚠️ Corra e resgate já — o uso começa a partir da meia-noite! Quem não resgatar, não vai conseguir usar 00h.`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.isAppClaimCoupon).toBe(true);
    expect(parsed.coupon).toBeNull();
    expect(parsed.couponDiscount).toContain('25% OFF');
    expect(parsed.couponDiscount).toContain('R$ 40');
    expect(parsed.couponScheduleNote).toContain('meia-noite');
    expect(parsed.couponActivationSteps).toHaveLength(4);
    expect(parsed.couponActivationSteps?.[0]).toContain('pelo link abaixo');
  });

  it('reconhece formato RESGATE CUPOM MERCADO LIVRE sem desconto explícito e não extrai falso código', () => {
    const raw = `🚨*RESGATE CUPOM MERCADO LIVRE* 🚨
_Aplique nas ofertas do grupo_

1 - Entre no APP do MELI por esse link:
2- Clique em "Mais" no canto inferior direito do APP
3- Clique em *Cupons do 12.12*
4- Resgate o cupom para usar a partir de meia noite

*OBS*: _resgate *AGORA*, *somente* assim vai conseguir usar o cupom meia noite_

_Resgate o cupom aqui_ 🎟️
https://meli.la/1eHk3tY`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.isAppClaimCoupon).toBe(true);
    expect(parsed.coupon).toBeNull();
    expect(parsed.couponScheduleNote).toMatch(/resgate AGORA/i);
    expect(parsed.couponActivationSteps).toHaveLength(4);

    const rendered = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      ...parsed,
      link: 'https://meli.la/MeuLinkApp',
    });
    expect(rendered).toContain('RESGATE CUPOM NO APP DO MERCADO LIVRE');
    expect(rendered).toContain('📲 *Como resgatar no app:*');
    expect(rendered).not.toContain('🔑 *Cupom:*');
  });

  it('não confunde palavra em caixa alta ("CUPOM ESTIVER") com código de cupom', () => {
    const raw = `‼️RESGATE O CUPOM \`AGORA\` E USE MEIA NOITE, É IMPORTANTE RESGATAR ELE \`AGORA\`, AVISAREMOS QUANDO O CUPOM ESTIVER ATIVO PARA O USO

🔥 R$40 OFF EM R$199

1- Entre no app do ML: https://meli.la/1DAGM8y
2- Clique em "Início" no rodapé do APP
3- Clique no banner "Cupons 12.12" na página inicial do APP
4- Resgate o cupom`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.isAppClaimCoupon).toBe(true);
    expect(parsed.coupon).toBeNull();
    expect(parsed.couponDiscount).toContain('R$40 OFF');
    expect(parsed.couponDiscount).toContain('R$199');
    expect(parsed.couponActivationSteps).toHaveLength(4);
    expect(parsed.couponScheduleNote).toMatch(/MEIA NOITE/i);
  });

  it('mantém aviso de horário mesmo em cupom com código digitável', () => {
    const raw = `🔥 Cupom Novo no Mercado Livre!!

20% OFF acima de R$ 199
Cupom: MELI20H
Válido a partir das 20h

https://meli.la/1abc`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.isAppClaimCoupon).toBe(false);
    expect(parsed.coupon).toBe('MELI20H');
    expect(parsed.couponScheduleNote).toBe('Válido a partir das 20h');

    const rendered = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      ...parsed,
      link: 'https://meli.la/MeuLink20',
    });
    expect(rendered).toContain('CUPOM NOVO NO MERCADO LIVRE');
    expect(rendered).toContain('`MELI20H`');
    expect(rendered).toContain('⏰ *Válido a partir das 20h*');
  });

  it('NÃO transforma oferta de produto com "🏷️ Resgate o cupom 20% OFF no anúncio" em anúncio de cupom (ID 7902)', () => {
    const raw = `Tênis Masculino E Feminino Club Ii Puma Blue Crystal-puma White-gum Geométrico 39 Br

💵 R$ 138 no PIX
🏷️ Resgate o cupom 20% OFF no anúncio

✅ Link do produto:
https://meli.la/1M9k5Ga`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(false);
    expect(parsed.title).toContain('Tênis Masculino E Feminino Club Ii Puma');
    expect(parsed.currentPrice).toBe(138);
    expect(parsed.coupon).toMatch(/Resgate o cupom 20% OFF no anúncio/i);
  });

  it('extrai código no final da linha em formatos "Cupom *R$ 40 OFF* em R$ 399 - *MELI8R*" e "🎟️ R$180 OFF acima de R$999: *NKMELI*"', () => {
    const single = `*🚨🚨 NOVO CUPOM MERCADO LIVRE*

Cupom *R$ 40 OFF* em R$ 399 - *MELI8R* 🎟️

Ative aqui e utilize no produto desejado:
https://meli.la/14bXZ3D`;

    const parsedSingle = parseOfferMessage(single);
    expect(parsedSingle.isCouponAnnouncement).toBe(true);
    expect(parsedSingle.coupon).toBe('MELI8R');
    expect(parsedSingle.couponDiscount).toContain('R$ 40 OFF');
    expect(parsedSingle.couponDiscount).toContain('R$ 399');

    const multi = `*🚨CUPOM MERCADO LIVRE*

🎟️ R$180 OFF acima de R$999: *NKMELI*
🎟 R$20 OFF acima de R$119: *MELI21*
🎟 R$65 OFF acima de R$399: *RNMELI*

Ative aqui e utilize no produto desejado:
https://meli.la/2eUXzoa`;

    const parsedMulti = parseOfferMessage(multi);
    expect(parsedMulti.isCouponAnnouncement).toBe(true);
    expect(parsedMulti.coupons?.map((c) => c.code)).toEqual([
      'NKMELI',
      'MELI21',
      'RNMELI',
    ]);
    expect(parsedMulti.coupons?.[0].discount).toContain('R$180 OFF');
    expect(parsedMulti.coupons?.[2].discount).toContain('R$65 OFF');
  });

  it('associa regra de desconto escrita DEPOIS da linha "Cupom: CODIGO" (ID 7894)', () => {
    const raw = `CUPOM MERCADO LIVRE
válido em produtos selecionados

Cupom: \`Z2MELI\` 🎟️
25% OFF em R$ 79, Limite de R$ 50 OFF

Válido na Lista:
https://meli.la/2CjLUD7

Cupom: \`MELIRH\` 🎟️
15% OFF em R$ 89, Limite de R$ 20 OFF

Válido na Lista:
https://meli.la/24uXLe4`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupons).toHaveLength(2);
    expect(parsed.coupons?.[0]).toEqual({
      code: 'Z2MELI',
      discount: '25% OFF em R$ 79, Limite de R$ 50 OFF',
    });
    expect(parsed.coupons?.[1]).toEqual({
      code: 'MELIRH',
      discount: '15% OFF em R$ 89, Limite de R$ 20 OFF',
    });
  });

  it('extrai cupom clicável no anúncio mesmo com asteriscos ("Aplique o *Cupom de 20% OFF no Anúncio*")', () => {
    const raw = `3 CONTO NA MEIA MASH SOQUETE

Kit com 12 Pares de Meias Soquete Mash Invisíveis

De R$ 127 por R$ 38 no Pix
Aplique o *Cupom de 20% OFF no Anúncio* 🎟️ (logo abaixo do preço) + Selecione *Pix*

Vendido por Loja Oficial no ML
https://meli.la/1PqZH7E`;

    const parsed = parseOfferMessage(raw);
    expect(parsed.isCouponAnnouncement).toBe(false);
    expect(parsed.currentPrice).toBe(38);
    expect(parsed.coupon).toMatch(/Aplique o Cupom de 20% OFF no Anúncio/i);
  });

  it('bloqueia cupom avulso quando ele já foi enviado dentro de uma lista múltipla de outro grupo (MELIHC / 1WMELI)', async () => {
    const db = new AppDatabase(':memory:');
    const settingsRepo = new SettingsRepository(db);
    const offersRepo = new OffersRepository(db);
    settingsRepo.update({
      sourceGroups: ['grupo1@g.us', 'grupo2@g.us'],
      destinationGroup: 'destino@g.us',
      isPaused: false,
      dedupHours: 12,
    });

    const queue = new DispatchQueue(settingsRepo);
    const sendOffer = vi.fn(async () => {});

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: {
        generateAffiliateLink: vi.fn(async () => 'https://meli.la/MeuLinkCupom'),
      } as any,
      whatsapp: {
        getGroupName: (jid: string) =>
          jid === 'grupo1@g.us' ? 'Grupo 1' : 'Grupo 2',
        sendOffer,
        downloadImage: vi.fn(async () => null),
      } as any,
      queue,
    });

    // Grupo 1 envia lista com MELIHC + 1WMELI
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo1@g.us',
      text: `CUPOM MERCADO LIVRE
válido em produtos selecionados

Cupom: \`MELIHC\` 🎟️
15% OFF em R$ 299, Limite de R$ 60 OFF

Cupom: \`1WMELI\` 🎟️
15% OFF em R$ 159, Limite de R$ 40 OFF

https://www.mercadolivre.com.br/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    // Grupo 2 envia apenas MELIHC 1 minuto depois
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo2@g.us',
      text: `🔥 Cupom Mercado Livre

💸 15% OFF acima de R$ 299, Limite de R$ 60
🎟️ Cupom: \`MELIHC\`

https://www.mercadolivre.com.br/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    // Deve ter enviado APENAS a primeira mensagem!
    expect(sendOffer).toHaveBeenCalledTimes(1);
    const recent = offersRepo.listRecent(5);
    expect(recent.find((o) => o.dedup_key === 'coupon:MELIHC')?.status).toBe(
      'DUPLICATE',
    );

    queue.clear();
    db.close();
  });

  it('filtra cupons repetidos de uma lista múltipla e envia somente os códigos ainda inéditos', async () => {
    const db = new AppDatabase(':memory:');
    const settingsRepo = new SettingsRepository(db);
    const offersRepo = new OffersRepository(db);
    settingsRepo.update({
      sourceGroups: ['grupo1@g.us', 'grupo2@g.us', 'grupo3@g.us'],
      destinationGroup: 'destino@g.us',
      isPaused: false,
      dedupHours: 12,
    });

    const queue = new DispatchQueue(settingsRepo);
    const sendOffer = vi.fn(async () => {});

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: {
        generateAffiliateLink: vi.fn(async () => 'https://meli.la/MeuLinkCupom'),
      } as any,
      whatsapp: {
        getGroupName: () => 'Grupo Teste',
        sendOffer,
        downloadImage: vi.fn(async () => null),
      } as any,
      queue,
    });

    // Grupo 1 envia apenas MELIHC
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo1@g.us',
      text: `🔥 Cupom Novo no Mercado Livre!!

15% OFF acima de R$ 299, Limite de R$ 60
Cupom: *MELIHC*

https://www.mercadolivre.com.br/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    // Grupo 2 envia lista com MELIHC (já enviado) + 1WMELI (novo)
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo2@g.us',
      text: `CUPOM MERCADO LIVRE

Cupom: \`MELIHC\` 🎟️
15% OFF em R$ 299, Limite de R$ 60 OFF

Cupom: \`1WMELI\` 🎟️
15% OFF em R$ 159, Limite de R$ 40 OFF

https://www.mercadolivre.com.br/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    // Grupo 3 envia lista com ambos (agora os 2 já foram enviados)
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo3@g.us',
      text: `CUPOM MERCADO LIVRE

Cupom: \`MELIHC\` 🎟️
15% OFF em R$ 299

Cupom: \`1WMELI\` 🎟️
15% OFF em R$ 159

https://www.mercadolivre.com.br/cupons`,
      hasImage: false,
      raw: {} as any,
    });

    expect(sendOffer).toHaveBeenCalledTimes(2);
    const [, firstMsg] = sendOffer.mock.calls[0] as unknown as [string, string];
    const [, secondMsg] = sendOffer.mock.calls[1] as unknown as [string, string];

    expect(firstMsg).toContain('`MELIHC`');
    expect(secondMsg).toContain('`1WMELI`');
    expect(secondMsg).not.toContain('MELIHC');
    expect(secondMsg).toContain('15% OFF em R$ 159');

    queue.clear();
    db.close();
  });

  it('evita duplicidade por condição de corrida quando 2 grupos enviam o mesmo cupom simultaneamente', async () => {
    const db = new AppDatabase(':memory:');
    const settingsRepo = new SettingsRepository(db);
    const offersRepo = new OffersRepository(db);
    settingsRepo.update({
      sourceGroups: ['grupo1@g.us', 'grupo2@g.us'],
      destinationGroup: 'destino@g.us',
      isPaused: false,
      dedupHours: 12,
    });

    const queue = new DispatchQueue(settingsRepo);
    const sendOffer = vi.fn(async () => {});

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: {
        generateAffiliateLink: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 80));
          return 'https://meli.la/MeuLinkRace';
        }),
      } as any,
      whatsapp: {
        getGroupName: () => 'Grupo Teste',
        sendOffer,
        downloadImage: vi.fn(async () => null),
      } as any,
      queue,
    });

    const msgText = `🔥 Cupom Novo no Mercado Livre!!

15% OFF acima de R$ 199
Cupom: *HSMELI*

https://www.mercadolivre.com.br/cupons`;

    await Promise.all([
      processor.processIncomingMessage({
        isGroup: true,
        fromMe: false,
        remoteJid: 'grupo1@g.us',
        text: msgText,
        hasImage: false,
        raw: {} as any,
      }),
      processor.processIncomingMessage({
        isGroup: true,
        fromMe: false,
        remoteJid: 'grupo2@g.us',
        text: msgText,
        hasImage: false,
        raw: {} as any,
      }),
    ]);

    expect(sendOffer).toHaveBeenCalledTimes(1);

    queue.clear();
    db.close();
  });

  it('bloqueia aviso genérico repetido de resgate no app quando outro grupo já enviou o resgate com desconto', async () => {
    const db = new AppDatabase(':memory:');
    const settingsRepo = new SettingsRepository(db);
    const offersRepo = new OffersRepository(db);
    settingsRepo.update({
      sourceGroups: ['grupo1@g.us', 'grupo2@g.us'],
      destinationGroup: 'destino@g.us',
      isPaused: false,
      dedupHours: 12,
    });

    const queue = new DispatchQueue(settingsRepo);
    const sendOffer = vi.fn(async () => {});

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: {
        generateAffiliateLink: vi.fn(async () => 'https://meli.la/MeuLinkApp'),
      } as any,
      whatsapp: {
        getGroupName: () => 'Grupo Teste',
        sendOffer,
        downloadImage: vi.fn(async () => null),
      } as any,
      queue,
    });

    // Grupo 1 envia resgate no app COM valor do desconto (20% OFF)
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo1@g.us',
      text: `Próximo Cupom 20% OFF Mercado Livre

👉 Resgate Agora e use Meia-Noite

1 Entre no APP do Meli aqui: https://www.mercadolivre.com.br/cupons
2 Clique em "Mais" no rodapé do APP
3 Depois clique em "Cupons de Natal"
4 Resgate o cupom`,
      hasImage: false,
      raw: {} as any,
    });

    // Grupo 2 envia o mesmo aviso de resgate no app SEM mencionar o percentual
    await processor.processIncomingMessage({
      isGroup: true,
      fromMe: false,
      remoteJid: 'grupo2@g.us',
      text: `🚨*RESGATE CUPOM MERCADO LIVRE* 🚨

1 - Entre no APP do MELI por esse link:
2- Clique em "Mais" no canto inferior direito do APP
3- Clique em *Cupons de Natal*
4- Resgate o cupom para usar a partir de meia noite

https://www.mercadolivre.com.br/natal`,
      hasImage: false,
      raw: {} as any,
    });

    expect(sendOffer).toHaveBeenCalledTimes(1);

    queue.clear();
    db.close();
  });
});
