import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { OffersRepository } from '../src/db/offersRepo.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import {
  computeOfferScore,
  evaluateOfferScore,
  formatOfferScoreDetails,
} from '../src/pipeline/offerProcessor.js';
import {
  DispatchQueue,
  type DispatchScoreSnapshot,
} from '../src/queue/dispatchQueue.js';
import { attachLiveQueueScores } from '../src/web/routes.js';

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

  it('dispara oferta manualmente da fila com dispatchNow mesmo pausada e retorna false se não existir', async () => {
    settingsRepo.update({ isPaused: true, minDelayMs: 60_000, maxDelayMs: 60_000 });
    const queue = new DispatchQueue(settingsRepo);
    const executed: number[] = [];

    queue.enqueue({
      id: 'offer-20',
      offerId: 20,
      kind: 'group_offer',
      description: 'Oferta 20',
      execute: async () => {
        executed.push(20);
      },
    });

    queue.enqueue({
      id: 'offer-21',
      offerId: 21,
      kind: 'group_offer',
      description: 'Oferta 21',
      execute: async () => {
        executed.push(21);
      },
    });

    const dispatched = await queue.dispatchNow(21);
    expect(dispatched).toBe(true);
    expect(executed).toEqual([21]);
    expect(queue.getStatus().pending).toBe(1);

    // Já foi enviada, segunda chamada deve retornar false
    expect(await queue.dispatchNow(21)).toBe(false);
    // ID inexistente retorna false
    expect(await queue.dispatchNow(999)).toBe(false);
  });

  it('gera detalhamento de nota, persiste score no histórico e calcula nota ao vivo para ofertas na fila', async () => {
    const offersRepo = new OffersRepository(database);
    const now = Date.now();

    const evalHot = evaluateOfferScore({
      originalPrice: 200,
      currentPrice: 100, // 50% -> +35
      coupon: 'MELI15', // +15
      notes: 'Frete grátis', // +5
    });
    expect(evalHot.score).toBe(55);
    expect(formatOfferScoreDetails(evalHot.parts)).toBe(
      'Desc 50% (+35) • Cupom (+15) • Benefícios (+5)',
    );

    const queuedId = offersRepo.insert({
      dedupKey: 'mlb:MLB777',
      mlbId: 'MLB777',
      sourceGroupJid: 'g1@g.us',
      originalUrl: 'https://mercadolivre.com/sec/777',
      price: 100,
      originalPrice: 200,
      coupon: 'MELI15',
      status: 'QUEUED',
      score: evalHot.score,
      scoreDetails: formatOfferScoreDetails(evalHot.parts),
      createdAt: now,
    });

    const zeroId = offersRepo.insert({
      dedupKey: 'mlb:MLB888',
      mlbId: 'MLB888',
      sourceGroupJid: 'g1@g.us',
      originalUrl: 'https://mercadolivre.com/sec/888',
      price: 50,
      status: 'QUEUED',
      score: 0,
      scoreDetails: 'Base 0',
      createdAt: now - 20 * 60_000,
    });

    let dispatchedSnapshot: DispatchScoreSnapshot | undefined;
    let expiredSnapshot: DispatchScoreSnapshot | undefined;

    queue.enqueue({
      id: `offer-${queuedId}`,
      offerId: queuedId,
      kind: 'group_offer',
      dedupKey: 'mlb:MLB777',
      baseScore: evalHot.score,
      enqueuedAt: now,
      description: 'Oferta Quente',
      execute: async (snapshot) => {
        dispatchedSnapshot = snapshot;
        offersRepo.updateStatus(queuedId, 'SENT', {
          score: snapshot?.effectiveScore ?? evalHot.score,
          scoreDetails: formatOfferScoreDetails(evalHot.parts, snapshot),
        });
      },
    });

    queue.enqueue({
      id: `offer-${zeroId}`,
      offerId: zeroId,
      kind: 'group_offer',
      dedupKey: 'mlb:MLB888',
      baseScore: 0,
      enqueuedAt: now - 20 * 60_000,
      description: 'Oferta Expirada',
      execute: async () => {},
      onExpire: (_ageMs, snapshot) => {
        expiredSnapshot = snapshot;
        offersRepo.updateStatus(zeroId, 'EXPIRED', {
          reason: 'Expirou',
          score: snapshot?.effectiveScore ?? 0,
          scoreDetails: formatOfferScoreDetails([], snapshot),
        });
      },
    });

    // Boost de 2º grupo na oferta quente -> +25 pts
    queue.boostQueuedOffer('mlb:MLB777');

    // Enquanto QUEUED, attachLiveQueueScores deve refletir base + boost + frescor
    const liveOffers = attachLiveQueueScores(offersRepo.listRecent(10), queue);
    const liveHot = liveOffers.find((o) => o.id === queuedId);
    expect(liveHot?.score).toBe(55 + 25 + 15);
    expect(liveHot?.score_details).toContain('+1 grupo (+25)');
    expect(liveHot?.score_details).toContain('Frescor (+15)');

    // Expirar a oferta antiga deve passar snapshot com score 0 e persistir 0 corretamente
    queue.pruneExpiredJobs(now);
    expect(expiredSnapshot?.effectiveScore).toBe(0);
    const savedExpired = offersRepo.listRecent(10).find((o) => o.id === zeroId);
    expect(savedExpired?.status).toBe('EXPIRED');
    expect(savedExpired?.score).toBe(0);
    expect(savedExpired?.score_details).toBe('Base 0');

    // Disparar manualmente a oferta quente deve persistir a nota final no banco
    await queue.dispatchNow(queuedId);
    expect(dispatchedSnapshot?.effectiveScore).toBeGreaterThanOrEqual(55 + 25);
    const savedSent = offersRepo.listRecent(10).find((o) => o.id === queuedId);
    expect(savedSent?.status).toBe('SENT');
    expect(savedSent?.score).toBe(dispatchedSnapshot?.effectiveScore);
    expect(savedSent?.score_details).toContain('Desc 50% (+35)');
    expect(savedSent?.score_details).toContain('+1 grupo (+25)');
  });
});
