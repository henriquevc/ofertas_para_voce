import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchMatcher } from '../src/customSearch/searchMatcher.js';
import {
  canonicalUserKey,
  CustomSearchRepository,
} from '../src/db/customSearchRepo.js';
import { AppDatabase } from '../src/db/database.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import { DispatchQueue } from '../src/queue/dispatchQueue.js';

describe('SearchMatcher', () => {
  let database: AppDatabase;
  let settingsRepo: SettingsRepository;
  let customSearchRepo: CustomSearchRepository;
  let queue: DispatchQueue;
  let sendOffer: ReturnType<typeof vi.fn>;
  let sendText: ReturnType<typeof vi.fn>;
  let isGroupMember: ReturnType<typeof vi.fn>;
  let matchOfferAgainstSearches: ReturnType<typeof vi.fn>;
  let matchSearchAgainstRecentOffers: ReturnType<typeof vi.fn>;
  let prepareMlOffer: ReturnType<typeof vi.fn>;
  let matcher: SearchMatcher;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    settingsRepo = new SettingsRepository(database, '5511999990000');
    settingsRepo.update({
      destinationGroup: 'dest@g.us',
      customSearchEnabled: true,
      geminiApiKey: 'test-key',
      minDelayMs: 1000,
      maxDelayMs: 1000,
      maxOffersPerUserPerDay: 2,
      recentLookbackMinutes: 30,
    });
    customSearchRepo = new CustomSearchRepository(database);
    queue = new DispatchQueue(settingsRepo);
    queue.pause(); // inspecionamos enfileiramento sem esperar timer real

    sendOffer = vi.fn().mockResolvedValue(undefined);
    sendText = vi.fn().mockResolvedValue(undefined);
    isGroupMember = vi.fn().mockResolvedValue(true);
    matchOfferAgainstSearches = vi.fn().mockResolvedValue([]);
    matchSearchAgainstRecentOffers = vi.fn().mockResolvedValue([]);
    prepareMlOffer = vi.fn();

    matcher = new SearchMatcher({
      settingsRepo,
      customSearchRepo,
      gemini: {
        matchOfferAgainstSearches,
        matchSearchAgainstRecentOffers,
      },
      whatsapp: { isGroupMember, sendOffer, sendText },
      queue,
      prepareMlOffer,
    });
  });

  afterEach(() => {
    queue.clear();
    database.close();
  });

  it('converte link ML sob demanda apenas quando oferta de grupo extra dá match high-confidence', async () => {
    const userJid = '5511977776666@s.whatsapp.net';
    const search = customSearchRepo.createSearch({
      userJid,
      userKey: canonicalUserKey(userJid),
      userName: 'Ana',
      queryLabel: 'TV 75 polegadas',
      searchType: 'product',
      criteria: {
        item: 'TV 75 polegadas',
        category: 'TVs',
        attributes: ['75 polegadas'],
        brand: null,
        maxPrice: null,
        keywords: ['tv 75'],
        excludeKeywords: ['suporte'],
        notes: null,
      },
      expirationDays: 30,
    });

    // Oferta 1: Suporte (não dá match) -> NÃO chama prepareMlOffer
    matchOfferAgainstSearches.mockResolvedValueOnce([]);
    await matcher.evaluateCandidateOffer({
      dedupKey: 'cs:ml/suporte75',
      sourceGroupJid: 'extra-group@g.us',
      isMl: true,
      storeHost: 'mercadolivre.com.br',
      originalUrl: 'https://mercadolivre.com/sec/suporte',
      title: 'Suporte de Parede para TV até 75 polegadas',
      originalPrice: null,
      price: 89.9,
      installments: null,
      coupon: null,
      notes: null,
      rawMessage: 'Suporte TV 75 R$ 89,90 https://mercadolivre.com/sec/suporte',
    });
    expect(prepareMlOffer).not.toHaveBeenCalled();
    expect(queue.getStatus().pending).toBe(0);

    // Oferta 2: Smart TV 75" (match high) -> chama prepareMlOffer e enfileira entrega
    matchOfferAgainstSearches.mockResolvedValueOnce([
      { searchId: search.id, confidence: 'high', reason: 'Smart TV 75 polegadas' },
    ]);
    prepareMlOffer.mockResolvedValueOnce({
      canonicalUrl: 'https://produto.mercadolivre.com.br/MLB-757575',
      affiliateUrl: 'https://meli.la/MEU_LINK_75',
      title: 'Smart TV Samsung 75" Crystal UHD 4K',
      price: 4299,
      imageBuffer: null,
      imageUrl: null,
    });

    await matcher.evaluateCandidateOffer({
      dedupKey: 'cs:ml/tv75',
      sourceGroupJid: 'extra-group@g.us',
      isMl: true,
      storeHost: 'mercadolivre.com.br',
      originalUrl: 'https://mercadolivre.com/sec/tv75',
      title: 'Smart TV Samsung 75" 4K',
      originalPrice: 5499,
      price: 4299,
      installments: '10x sem juros',
      coupon: null,
      notes: null,
      rawMessage: 'Smart TV Samsung 75" 4K por R$ 4.299 https://mercadolivre.com/sec/tv75',
    });

    expect(prepareMlOffer).toHaveBeenCalledTimes(1);
    expect(queue.getStatus().pending).toBe(1);

    const deliveries = customSearchRepo.listRecentDeliveries(10);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].offer_url).toBe('https://meli.la/MEU_LINK_75');
    expect(deliveries[0].status).toBe('QUEUED');
  });

  it('ignora match de confiança média e respeita teto diário de ofertas por usuário', async () => {
    const userJid = '5511966665555@s.whatsapp.net';
    const search = customSearchRepo.createSearch({
      userJid,
      userKey: canonicalUserKey(userJid),
      queryLabel: 'Perfumes',
      searchType: 'category',
      criteria: {
        item: 'Perfumes',
        category: 'Perfumes',
        attributes: [],
        brand: null,
        maxPrice: null,
        keywords: ['perfume'],
        excludeKeywords: [],
        notes: null,
      },
      expirationDays: 30,
    });

    // Confiança média -> ignorado
    matchOfferAgainstSearches.mockResolvedValueOnce([
      { searchId: search.id, confidence: 'medium', reason: 'Incerto' },
    ]);
    await matcher.evaluateCandidateOffer({
      dedupKey: 'cs:amazon/item0',
      sourceGroupJid: 'src@g.us',
      isMl: false,
      storeHost: 'amazon.com.br',
      originalUrl: 'https://www.amazon.com.br/dp/ITEM0',
      title: 'Kit Banho Aromático',
      originalPrice: null,
      price: 45,
      installments: null,
      coupon: null,
      notes: null,
      rawMessage: 'Kit Banho R$ 45',
    });
    expect(queue.getStatus().pending).toBe(0);

    // 3 ofertas high-confidence, mas maxOffersPerUserPerDay = 2 -> só enfileira 2
    for (let i = 1; i <= 3; i++) {
      matchOfferAgainstSearches.mockResolvedValueOnce([
        { searchId: search.id, confidence: 'high', reason: `Perfume ${i}` },
      ]);
      await matcher.evaluateCandidateOffer({
        dedupKey: `cs:amazon/perfume-${i}`,
        sourceGroupJid: 'src@g.us',
        isMl: false,
        storeHost: 'amazon.com.br',
        originalUrl: `https://www.amazon.com.br/dp/PERF${i}`,
        title: `Perfume Importado #${i} 100ml`,
        originalPrice: null,
        price: 199 + i,
        installments: null,
        coupon: null,
        notes: null,
        imageBuffer: Buffer.from('fake-img'),
        rawMessage: `Perfume Importado #${i}`,
      });
    }

    expect(queue.getStatus().pending).toBe(2);
  });

  it('varre ofertas recentes dos últimos 30 minutos ao ativar nova busca e expira buscas vencidas', async () => {
    const now = Date.now();
    const userJid = '5511955554444@s.whatsapp.net';

    // Oferta gravada 10 min atrás (quando ainda não havia nenhuma busca)
    const { record } = customSearchRepo.recordRecentPoolOffer(
      {
        dedupKey: 'cs:shopee/cobertor1',
        sourceGroupJid: 'extra@g.us',
        isMl: false,
        storeHost: 'shopee.com.br',
        originalUrl: 'https://shopee.com.br/cobertor1',
        title: 'Cobertor Casal Microfibra Quentinho',
        price: 69.9,
        rawMessage: 'Cobertor Casal R$ 69,90',
        createdAt: now - 10 * 60 * 1000,
      },
      30,
    );

    const search = customSearchRepo.createSearch({
      userJid,
      userKey: canonicalUserKey(userJid),
      queryLabel: 'Cobertor',
      searchType: 'category',
      criteria: {
        item: 'Cobertor',
        category: 'Cama',
        attributes: [],
        brand: null,
        maxPrice: null,
        keywords: ['cobertor', 'manta'],
        excludeKeywords: [],
        notes: null,
      },
      expirationDays: 30,
      now,
    });

    matchSearchAgainstRecentOffers.mockResolvedValueOnce([
      { offerId: record.id, confidence: 'high', reason: 'Cobertor casal' },
    ]);

    const queued = await matcher.matchRecentPoolForNewSearch(search);
    expect(queued).toBe(1);
    expect(queue.getStatus().pending).toBe(1);

    // Expiração após 31 dias marca EXPIRED e enfileira aviso
    const expiredCount = await matcher.runMaintenanceSweep(
      now + 31 * 24 * 60 * 60 * 1000,
    );
    expect(expiredCount).toBe(1);
    expect(customSearchRepo.getSearchById(search.id)?.status).toBe('EXPIRED');
    expect(queue.getStatus().pending).toBe(2);
  });
});
