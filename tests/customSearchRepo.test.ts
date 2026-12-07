import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalUserKey,
  CustomSearchRepository,
  type SearchCriteria,
} from '../src/db/customSearchRepo.js';
import { AppDatabase } from '../src/db/database.js';
import { extractProductUrls } from '../src/ml/urlUtils.js';

const sampleCriteria: SearchCriteria = {
  item: 'TV 75 polegadas',
  category: 'Eletrônicos',
  attributes: ['75 polegadas'],
  brand: null,
  maxPrice: null,
  keywords: ['tv 75', 'smart tv 75'],
  excludeKeywords: ['suporte', 'controle remoto'],
  notes: null,
};

describe('CustomSearchRepository & url helpers', () => {
  let database: AppDatabase;
  let repo: CustomSearchRepository;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    repo = new CustomSearchRepository(database);
  });

  afterEach(() => {
    database.close();
  });

  it('normaliza userKey tolerando variação do 9º dígito brasileiro e LIDs', () => {
    expect(canonicalUserKey('5511999998888@s.whatsapp.net')).toBe('551199998888');
    expect(canonicalUserKey('551199998888@s.whatsapp.net')).toBe('551199998888');
    expect(canonicalUserKey('1234567890:12@lid')).toBe('lid:1234567890');
  });

  it('cria, substitui e expira buscas customizadas corretamente', () => {
    const now = 1_700_000_000_000;
    const userKey = canonicalUserKey('5511988887777@s.whatsapp.net');

    const created = repo.createSearch({
      userJid: '5511988887777@s.whatsapp.net',
      userKey,
      userName: 'Maria',
      queryLabel: 'TV 75 polegadas',
      searchType: 'product',
      criteria: sampleCriteria,
      expirationDays: 30,
      now,
    });

    expect(created.status).toBe('ACTIVE');
    expect(repo.listActiveByUser(userKey, now)).toHaveLength(1);

    // Substituição
    repo.replaceUserActiveSearches(userKey, 'REPLACED', now + 1000);
    expect(repo.listActiveByUser(userKey, now + 1000)).toHaveLength(0);
    expect(repo.getSearchById(created.id)?.status).toBe('REPLACED');

    // Nova busca e expiração após 30 dias
    const second = repo.createSearch({
      userJid: '5511988887777@s.whatsapp.net',
      userKey,
      queryLabel: 'Perfumes',
      searchType: 'category',
      criteria: { ...sampleCriteria, item: 'Perfumes', category: 'Perfumes' },
      expirationDays: 30,
      now,
    });

    const after31Days = now + 31 * 24 * 60 * 60 * 1000;
    const expired = repo.findExpiredActive(after31Days);
    expect(expired.map((s) => s.id)).toEqual([second.id]);
    expect(repo.listActiveByUser(userKey, after31Days)).toHaveLength(0);
  });

  it('deduplica entregas por usuário dentro da janela e libera em queda de preço', () => {
    const now = Date.now();
    const userKey = '551199998888';
    const search = repo.createSearch({
      userJid: '5511999998888@s.whatsapp.net',
      userKey,
      queryLabel: 'Cobertor',
      searchType: 'category',
      criteria: { ...sampleCriteria, item: 'Cobertor' },
      expirationDays: 30,
      now,
    });

    repo.insertDelivery({
      searchId: search.id,
      userKey,
      userJid: search.user_jid,
      offerDedupKey: 'mlb:MLB999',
      offerTitle: 'Cobertor Casal Microfibra',
      offerPrice: 120,
      offerUrl: 'https://meli.la/abc',
      sourceStore: 'mercadolivre.com.br',
      status: 'SENT',
      createdAt: now - 2 * 60 * 60 * 1000,
    });

    expect(repo.hasUserReceivedOffer(userKey, 'mlb:MLB999', 120, 24, now)).toBe(true);
    expect(repo.hasUserReceivedOffer(userKey, 'mlb:MLB999', 130, 24, now)).toBe(true);
    expect(repo.hasUserReceivedOffer(userKey, 'mlb:MLB999', 99.9, 24, now)).toBe(false);
    expect(repo.countUserDeliveriesToday(userKey, now)).toBe(1);
  });

  it('mantém pool recente respeitando janela de 30 minutos e deduplicação', () => {
    const now = Date.now();

    const first = repo.recordRecentPoolOffer(
      {
        dedupKey: 'cs:amazon.com.br/dp/B001',
        sourceGroupJid: 'extra@g.us',
        isMl: false,
        storeHost: 'amazon.com.br',
        originalUrl: 'https://www.amazon.com.br/dp/B001',
        title: 'Perfume Malbec 100ml',
        price: 159.9,
        rawMessage: 'Perfume Malbec R$ 159,90 https://www.amazon.com.br/dp/B001',
        createdAt: now - 10 * 60 * 1000,
      },
      30,
    );
    expect(first.isNewOrPriceDrop).toBe(true);

    // Mesma oferta com mesmo preço em outro grupo não re-dispara matching
    const dup = repo.recordRecentPoolOffer(
      {
        dedupKey: 'cs:amazon.com.br/dp/B001',
        sourceGroupJid: 'extra2@g.us',
        isMl: false,
        storeHost: 'amazon.com.br',
        originalUrl: 'https://www.amazon.com.br/dp/B001',
        title: 'Perfume Malbec 100ml',
        price: 159.9,
        rawMessage: 'Perfume Malbec R$ 159,90',
        createdAt: now - 5 * 60 * 1000,
      },
      30,
    );
    expect(dup.isNewOrPriceDrop).toBe(false);

    // Oferta antiga (> 30 min) não aparece no lookback de 30 min
    repo.recordRecentPoolOffer(
      {
        dedupKey: 'cs:shopee.com.br/item/old',
        sourceGroupJid: 'extra@g.us',
        isMl: false,
        storeHost: 'shopee.com.br',
        originalUrl: 'https://shopee.com.br/item/old',
        title: 'Cobertor Antigo',
        price: 59.9,
        rawMessage: 'Cobertor antigo',
        createdAt: now - 45 * 60 * 1000,
      },
      30,
    );

    const recent30 = repo.listRecentPoolOffers(30, 20, now);
    expect(recent30).toHaveLength(1);
    expect(recent30[0].title).toBe('Perfume Malbec 100ml');
  });

  it('extrai URLs de lojas ignorando links de convite WhatsApp e redes sociais', () => {
    const urls = extractProductUrls(
      'Oferta boa! https://www.amazon.com.br/dp/B099X Entre no grupo https://chat.whatsapp.com/ABC123 e siga https://instagram.com/ofertas',
    );
    expect(urls).toEqual(['https://www.amazon.com.br/dp/B099X']);
  });
});
