import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import { computeOfferScore } from '../src/pipeline/offerProcessor.js';
import { DispatchQueue } from '../src/queue/dispatchQueue.js';

describe('DispatchQueue — Fila Inteligente, TTL e Boost', () => {
  let database: AppDatabase;
  let settingsRepo: SettingsRepository;
  let queue: DispatchQueue;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    settingsRepo = new SettingsRepository(database);
    settingsRepo.update({
      isPaused: true, // mantém pausada enquanto enfileiramos para testar ordem determinística
      minDelayMs: 1000,
      maxDelayMs: 1000,
      queueStrategy: 'SMART',
      maxQueueAgeMinutes: 15,
    });
    queue = new DispatchQueue(settingsRepo);
  });

  afterEach(() => {
    queue.clear();
    database.close();
  });

  it('calcula score de potencial de venda combinando desconto, cupom, queda, vendas e benefícios', () => {
    const basic = computeOfferScore({
      originalPrice: null,
      currentPrice: 100,
      coupon: null,
      notes: null,
    });
    const hot = computeOfferScore({
      originalPrice: 400,
      currentPrice: 200, // 50% OFF -> +35
      coupon: 'PROMO20', // +15
      notes: 'Menor preço histórico • Frete Grátis', // +15 + 5
      isPriceDrop: true, // +20
      sales: 1000, // +18
    });

    expect(basic).toBe(0);
    expect(hot).toBeGreaterThanOrEqual(100);
  });

  it('descarta ofertas expiradas (> maxQueueAgeMinutes) mas preserva alertas de busca customizada', () => {
    const now = Date.now();
    const expiredSpy = vi.fn();
    const csExpiredSpy = vi.fn();

    queue.enqueue({
      id: 'offer-old',
      offerId: 1,
      kind: 'group_offer',
      description: 'Oferta antiga de 20 min atrás',
      enqueuedAt: now - 20 * 60_000,
      execute: async () => {},
      onExpire: expiredSpy,
    });

    queue.enqueue({
      id: 'offer-fresh',
      offerId: 2,
      kind: 'group_offer',
      description: 'Oferta fresca de 2 min atrás',
      enqueuedAt: now - 2 * 60_000,
      execute: async () => {},
    });

    queue.enqueue({
      id: 'cs-dm-1',
      offerId: 3,
      kind: 'custom_search',
      description: 'Alerta DM de usuário',
      enqueuedAt: now - 25 * 60_000,
      execute: async () => {},
      onExpire: csExpiredSpy,
    });

    const removed = queue.pruneExpiredJobs(now);
    expect(removed).toBe(1);
    expect(expiredSpy).toHaveBeenCalledTimes(1);
    expect(csExpiredSpy).not.toHaveBeenCalled();
    expect(queue.getStatus().pending).toBe(2);
  });

  it('prioriza busca customizada > cupom novo > oferta com boost de 2º grupo / maior score no modo SMART', async () => {
    const executedOrder: string[] = [];
    const now = Date.now();

    queue.enqueue({
      id: 'offer-low',
      offerId: 10,
      kind: 'group_offer',
      dedupKey: 'mlb:MLB10',
      baseScore: 10,
      enqueuedAt: now - 5_000,
      description: 'Oferta comum',
      execute: async () => {
        executedOrder.push('offer-low');
      },
    });

    queue.enqueue({
      id: 'offer-viral',
      offerId: 11,
      kind: 'group_offer',
      dedupKey: 'mlb:MLB11',
      baseScore: 20,
      enqueuedAt: now - 4_000,
      description: 'Oferta postada em 2 grupos',
      execute: async () => {
        executedOrder.push('offer-viral');
      },
    });

    // Simula 2º grupo postando a mesma oferta -> +25 pts (total 45 > 35)
    expect(queue.boostQueuedOffer('mlb:MLB11')).toBe(true);

    queue.enqueue({
      id: 'offer-high-discount',
      offerId: 12,
      kind: 'group_offer',
      dedupKey: 'mlb:MLB12',
      baseScore: 35,
      enqueuedAt: now - 3_000,
      description: 'Oferta 50% OFF',
      execute: async () => {
        executedOrder.push('offer-high-discount');
      },
    });

    queue.enqueue({
      id: 'coupon-1',
      offerId: 13,
      kind: 'coupon',
      dedupKey: 'coupon:MELI20',
      baseScore: 0,
      enqueuedAt: now - 2_000,
      description: 'Cupom Relâmpago',
      execute: async () => {
        executedOrder.push('coupon-1');
      },
    });

    queue.enqueue({
      id: 'cs-1',
      offerId: 14,
      kind: 'custom_search',
      description: 'DM Busca Customizada',
      enqueuedAt: now - 1_000,
      execute: async () => {
        executedOrder.push('cs-1');
      },
    });

    // Retoma a fila e aguarda disparo dos 5 itens
    settingsRepo.update({ isPaused: false, minDelayMs: 1000, maxDelayMs: 1000 });
    queue.resume();

    await vi.waitFor(
      () => {
        expect(executedOrder).toHaveLength(5);
      },
      { timeout: 8000 },
    );

    expect(executedOrder).toEqual([
      'cs-1',
      'coupon-1',
      'offer-viral',
      'offer-high-discount',
      'offer-low',
    ]);
  }, 10000);
});
