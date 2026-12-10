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
});
