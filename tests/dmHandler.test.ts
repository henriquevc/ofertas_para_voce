import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserSearchAnalysis } from '../src/ai/geminiClient.js';
import { CustomSearchDmHandler } from '../src/customSearch/dmHandler.js';
import {
  canonicalUserKey,
  CustomSearchRepository,
} from '../src/db/customSearchRepo.js';
import { AppDatabase } from '../src/db/database.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import type { IncomingWhatsAppMessage } from '../src/whatsapp/baileysClient.js';

function makeDm(
  overrides: Partial<IncomingWhatsAppMessage> = {},
): IncomingWhatsAppMessage {
  return {
    id: `msg-${Math.random()}`,
    remoteJid: '5511988887777@s.whatsapp.net',
    senderJid: '5511988887777@s.whatsapp.net',
    pushName: 'João',
    fromMe: false,
    isGroup: false,
    text: 'tv 75 polegadas',
    hasImage: false,
    mediaType: 'none',
    timestampMs: Date.now(),
    raw: {} as IncomingWhatsAppMessage['raw'],
    ...overrides,
  };
}

describe('CustomSearchDmHandler', () => {
  let database: AppDatabase;
  let settingsRepo: SettingsRepository;
  let customSearchRepo: CustomSearchRepository;
  let sendText: ReturnType<typeof vi.fn>;
  let isGroupMember: ReturnType<typeof vi.fn>;
  let analyzeUserSearchMessage: ReturnType<typeof vi.fn>;
  let onSearchActivated: ReturnType<typeof vi.fn>;
  let handler: CustomSearchDmHandler;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    settingsRepo = new SettingsRepository(database, '5511999990000');
    settingsRepo.update({
      destinationGroup: 'dest@g.us',
      customSearchEnabled: true,
      geminiApiKey: 'test-gemini-key',
      maxSearchesPerUser: 1,
      maxDmTurnsPerDay: 5,
    });
    customSearchRepo = new CustomSearchRepository(database);
    sendText = vi.fn().mockResolvedValue(undefined);
    isGroupMember = vi.fn().mockResolvedValue(true);
    analyzeUserSearchMessage = vi.fn();
    onSearchActivated = vi.fn().mockResolvedValue(undefined);

    handler = new CustomSearchDmHandler({
      settingsRepo,
      customSearchRepo,
      gemini: { analyzeUserSearchMessage },
      whatsapp: { isGroupMember, sendText },
      onSearchActivated,
    });
  });

  afterEach(() => {
    database.close();
  });

  it('bloqueia não-membro do grupo destino com aviso educado (no máximo 1x em 24h)', async () => {
    isGroupMember.mockResolvedValue(false);
    const now = 1_700_000_000_000;

    await handler.handleDirectMessage(makeDm({ text: 'cobertor' }), now);
    await handler.handleDirectMessage(makeDm({ text: 'cobertor de novo' }), now + 10_000);

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][1]).toContain('exclusiva para membros');
    expect(analyzeUserSearchMessage).not.toHaveBeenCalled();
  });

  it('rejeita áudio/figurinha sem texto e mensagem gigante (>500 chars) sem gastar Gemini', async () => {
    const now = 1_700_000_000_000;

    await handler.handleDirectMessage(
      makeDm({ text: '', mediaType: 'audio' }),
      now,
    );
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][1]).toContain('envie em *texto*');

    await handler.handleDirectMessage(
      makeDm({ text: 'a'.repeat(550) }),
      now + 5000,
    );
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls[1][1]).toContain('muito longa');
    expect(analyzeUserSearchMessage).not.toHaveBeenCalled();
  });

  it('conduz esclarecimento, confirmação local ("sim"), substituição e cancelamento', async () => {
    const now = 1_700_000_000_000;

    // 1. Pedido ambíguo -> clarifica sem supor nada
    analyzeUserSearchMessage.mockResolvedValueOnce({
      intent: 'clarify',
      replyText: 'Qual tipo de presente ou produto você está procurando?',
      proposal: null,
    } satisfies UserSearchAnalysis);

    await handler.handleDirectMessage(makeDm({ text: 'quero um presente' }), now);
    expect(sendText.mock.calls[0][1]).toContain('Qual tipo de presente');

    // 2. Pedido claro -> propõe resumo e pede confirmação
    analyzeUserSearchMessage.mockResolvedValueOnce({
      intent: 'propose_search',
      replyText: 'Vou monitorar TV 75 polegadas.',
      proposal: {
        queryLabel: 'TV 75 polegadas',
        searchType: 'product',
        criteria: {
          item: 'TV 75 polegadas',
          category: 'TVs',
          attributes: ['75 polegadas'],
          brand: null,
          maxPrice: null,
          keywords: ['tv 75'],
          excludeKeywords: ['suporte', 'controle remoto'],
          notes: null,
        },
      },
    } satisfies UserSearchAnalysis);

    await handler.handleDirectMessage(
      makeDm({ text: 'tv 75 polegadas' }),
      now + 5000,
    );
    expect(sendText.mock.calls[1][1]).toContain('TV 75 polegadas');
    expect(sendText.mock.calls[1][1]).toContain('Responda *sim*');

    // 3. Confirmação local "sim" (sem chamar Gemini!) -> ativa busca e dispara lookback
    await handler.handleDirectMessage(makeDm({ text: 'sim' }), now + 10_000);
    expect(analyzeUserSearchMessage).toHaveBeenCalledTimes(2);
    expect(onSearchActivated).toHaveBeenCalledTimes(1);

    const userKey = canonicalUserKey('5511988887777@s.whatsapp.net');
    const active = customSearchRepo.listActiveByUser(userKey, now + 10_000);
    expect(active).toHaveLength(1);
    expect(active[0].query_label).toBe('TV 75 polegadas');

    // 4. Novo pedido enquanto já tem 1 busca -> propõe substituição
    analyzeUserSearchMessage.mockResolvedValueOnce({
      intent: 'propose_search',
      replyText: 'Vou monitorar perfumes.',
      proposal: {
        queryLabel: 'Perfumes',
        searchType: 'category',
        criteria: {
          item: 'Perfumes',
          category: 'Perfumes',
          attributes: [],
          brand: null,
          maxPrice: null,
          keywords: ['perfume', 'colônia', 'eau de parfum'],
          excludeKeywords: ['sabonete'],
          notes: null,
        },
      },
    } satisfies UserSearchAnalysis);

    await handler.handleDirectMessage(makeDm({ text: 'perfumes' }), now + 20_000);
    expect(sendText.mock.calls[3][1]).toContain('substituir');

    // Confirma substituição localmente
    await handler.handleDirectMessage(makeDm({ text: 'sim' }), now + 25_000);
    const afterReplace = customSearchRepo.listActiveByUser(userKey, now + 25_000);
    expect(afterReplace).toHaveLength(1);
    expect(afterReplace[0].query_label).toBe('Perfumes');

    // 5. Atalho local "cancelar" encerra busca sem gastar Gemini
    await handler.handleDirectMessage(makeDm({ text: 'cancelar' }), now + 30_000);
    expect(customSearchRepo.listActiveByUser(userKey, now + 30_000)).toHaveLength(0);
    expect(analyzeUserSearchMessage).toHaveBeenCalledTimes(3);
  });

  it('aplica cooldown de 1h após 3 tentativas seguidas fora de escopo', async () => {
    const now = 1_700_000_000_000;
    analyzeUserSearchMessage.mockResolvedValue({
      intent: 'off_topic',
      replyText: 'Só posso ajudar com alertas de ofertas de produtos.',
      proposal: null,
    } satisfies UserSearchAnalysis);

    await handler.handleDirectMessage(makeDm({ text: 'qual o clima hoje?' }), now);
    await handler.handleDirectMessage(makeDm({ text: 'conta uma piada' }), now + 5000);
    await handler.handleDirectMessage(makeDm({ text: 'escreve um codigo python' }), now + 10_000);

    expect(sendText).toHaveBeenCalledTimes(3);
    expect(sendText.mock.calls[2][1]).toContain('pausar nosso atendimento por 1 hora');

    // Durante o cooldown, não responde e não chama Gemini
    await handler.handleDirectMessage(makeDm({ text: 'oi de novo' }), now + 20_000);
    expect(sendText).toHaveBeenCalledTimes(3);
    expect(analyzeUserSearchMessage).toHaveBeenCalledTimes(3);
  });
});
