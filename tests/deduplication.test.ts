import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { OffersRepository } from '../src/db/offersRepo.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import { phonesMatch } from '../src/whatsapp/baileysClient.js';

describe('deduplication & repositories', () => {
  let database: AppDatabase;
  let offersRepo: OffersRepository;
  let settingsRepo: SettingsRepository;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    offersRepo = new OffersRepository(database);
    settingsRepo = new SettingsRepository(database, '5511999998888');
  });

  afterEach(() => {
    database.close();
  });

  it('bloqueia produto repetido dentro da janela de 24h com preço igual ou maior', () => {
    const now = Date.now();
    offersRepo.insert({
      dedupKey: 'mlb:MLB123456',
      mlbId: 'MLB123456',
      sourceGroupJid: '123@g.us',
      originalUrl: 'https://mercadolivre.com/sec/orig1',
      canonicalUrl: 'https://produto.mercadolivre.com.br/MLB-123456',
      affiliateUrl: 'https://mercadolivre.com/sec/meu1',
      price: 199.9,
      status: 'SENT',
      createdAt: now - 2 * 60 * 60 * 1000, // 2h atrás
    });

    const samePrice = offersRepo.checkDuplicate('mlb:MLB123456', 199.9, 24, now);
    expect(samePrice.isDuplicate).toBe(true);

    const higherPrice = offersRepo.checkDuplicate('mlb:MLB123456', 219.9, 24, now);
    expect(higherPrice.isDuplicate).toBe(true);
  });

  it('libera produto dentro da janela de 24h quando o preço cai', () => {
    const now = Date.now();
    offersRepo.insert({
      dedupKey: 'mlb:MLB123456',
      mlbId: 'MLB123456',
      sourceGroupJid: '123@g.us',
      originalUrl: 'https://mercadolivre.com/sec/orig1',
      price: 199.9,
      status: 'SENT',
      createdAt: now - 3 * 60 * 60 * 1000,
    });

    const lowerPrice = offersRepo.checkDuplicate('mlb:MLB123456', 179.9, 24, now);
    expect(lowerPrice.isDuplicate).toBe(false);
    expect(lowerPrice.reason).toContain('Queda de preço');
  });

  it('libera produto após expirar a janela de deduplicação', () => {
    const now = Date.now();
    offersRepo.insert({
      dedupKey: 'mlb:MLB123456',
      mlbId: 'MLB123456',
      sourceGroupJid: '123@g.us',
      originalUrl: 'https://mercadolivre.com/sec/orig1',
      price: 199.9,
      status: 'SENT',
      createdAt: now - 25 * 60 * 60 * 1000, // 25h atrás
    });

    const afterWindow = offersRepo.checkDuplicate('mlb:MLB123456', 199.9, 24, now);
    expect(afterWindow.isDuplicate).toBe(false);
  });

  it('persiste e normaliza configurações do bot corretamente', () => {
    const updated = settingsRepo.update({
      sourceGroups: ['a@g.us', 'b@g.us', 'a@g.us'],
      destinationGroup: 'dest@g.us',
      adminPhone: '+55 (11) 99999-8888',
      minDelayMs: 12000,
      maxDelayMs: 5000, // menor que min -> deve ajustar para >= min
    });

    expect(updated.sourceGroups).toEqual(['a@g.us', 'b@g.us']);
    expect(updated.adminPhone).toBe('5511999998888');
    expect(updated.maxDelayMs).toBe(12000);
  });

  it('compara telefones brasileiros tolerando variação do 9º dígito', () => {
    expect(phonesMatch('5511999998888@s.whatsapp.net', '5511999998888')).toBe(true);
    expect(phonesMatch('551199998888@s.whatsapp.net', '5511999998888')).toBe(true);
    expect(phonesMatch('5511988887777@s.whatsapp.net', '5511999998888')).toBe(false);
  });
});
