import { EventEmitter } from 'node:events';
import type { GeminiClient } from '../ai/geminiClient.js';
import {
  canonicalUserKey,
  type CustomSearchRecord,
  type CustomSearchRepository,
  type DmSessionRecord,
  type SearchDraft,
} from '../db/customSearchRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import { logger } from '../utils/logger.js';
import {
  phonesMatch,
  type BaileysClient,
  type IncomingWhatsAppMessage,
} from '../whatsapp/baileysClient.js';

export interface CustomSearchDmHandlerDeps {
  settingsRepo: SettingsRepository;
  customSearchRepo: CustomSearchRepository;
  gemini: Pick<GeminiClient, 'analyzeUserSearchMessage'>;
  whatsapp: Pick<BaileysClient, 'isGroupMember' | 'sendText'>;
  onSearchActivated?: (search: CustomSearchRecord) => Promise<void> | void;
}

const MAX_MESSAGE_LENGTH = 500;
const BURST_COOLDOWN_MS = 2500;
const NON_MEMBER_NOTIFY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const OFF_TOPIC_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_OFF_TOPIC_STRIKES = 3;

function normalizeShortcut(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[!?.]+$/g, '')
    .replace(/\s+/g, ' ');
}

function formatExpirationDate(ts: number): string {
  return new Date(ts).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatDraftSummary(draft: SearchDraft): string {
  const lines = [`🔎 *${draft.queryLabel}*`];
  if (draft.criteria.brand) lines.push(`• Marca: ${draft.criteria.brand}`);
  if (draft.criteria.attributes.length > 0) {
    lines.push(`• Detalhes: ${draft.criteria.attributes.join(', ')}`);
  }
  if (draft.criteria.maxPrice) {
    lines.push(
      `• Preço máximo: R$ ${draft.criteria.maxPrice.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    );
  }
  return lines.join('\n');
}

const CANCEL_SHORTCUTS = new Set([
  'cancelar',
  'parar',
  'desativar',
  'excluir',
  'encerrar',
  'remover',
  'cancelar busca',
  'parar busca',
  'desativar busca',
]);

const STATUS_SHORTCUTS = new Set([
  'minha busca',
  'status',
  'qual minha busca',
  'ver busca',
  'busca ativa',
]);

const HELP_SHORTCUTS = new Set(['ajuda', 'help', 'menu', 'como funciona']);

const AFFIRMATIVE_SHORTCUTS = new Set([
  'sim',
  's',
  'confirmo',
  'confirmar',
  'pode',
  'pode ativar',
  'ativar',
  'ok',
  'fechou',
  'beleza',
  'pode trocar',
  'substituir',
  'trocar',
]);

const NEGATIVE_SHORTCUTS = new Set([
  'nao',
  'n',
  'manter',
  'deixa',
  'deixa quieto',
  'nao quero',
]);

export class CustomSearchDmHandler extends EventEmitter {
  private readonly userLocks = new Map<string, Promise<void>>();

  constructor(private readonly deps: CustomSearchDmHandlerDeps) {
    super();
  }

  async handleDirectMessage(
    msg: IncomingWhatsAppMessage,
    now = Date.now(),
  ): Promise<boolean> {
    if (msg.isGroup || msg.fromMe) return false;

    const settings = this.deps.settingsRepo.getAll();
    if (!settings.customSearchEnabled) {
      return false;
    }

    const userKey = canonicalUserKey(msg.senderJid);
    if (!userKey) return false;

    // Serializa mensagens consecutivas do mesmo usuário para evitar corrida de estado
    const previous = this.userLocks.get(userKey) ?? Promise.resolve();
    const current = previous
      .catch(() => {})
      .then(() => this.processSerializedDm(msg, userKey, now));
    this.userLocks.set(userKey, current);

    try {
      await current;
      return true;
    } finally {
      if (this.userLocks.get(userKey) === current) {
        this.userLocks.delete(userKey);
      }
    }
  }

  private async processSerializedDm(
    msg: IncomingWhatsAppMessage,
    userKey: string,
    now: number,
  ): Promise<void> {
    const settings = this.deps.settingsRepo.getAll();
    const session = this.deps.customSearchRepo.getOrCreateSession(
      userKey,
      msg.remoteJid,
      msg.pushName,
      now,
    );

    // 1. Controle de acesso: somente membros do grupo destino (ou ADMIN_PHONE)
    const isAdmin =
      Boolean(settings.adminPhone) && phonesMatch(msg.senderJid, settings.adminPhone);

    if (!isAdmin) {
      if (!settings.destinationGroup) {
        return;
      }

      const isMember = await this.deps.whatsapp.isGroupMember(
        settings.destinationGroup,
        msg.senderJid,
      );

      if (!isMember) {
        if (now - session.non_member_notified_at >= NON_MEMBER_NOTIFY_COOLDOWN_MS) {
          session.non_member_notified_at = now;
          session.updated_at = now;
          this.deps.customSearchRepo.saveSession(session);
          await this.deps.whatsapp.sendText(msg.remoteJid, settings.nonMemberReplyText);
        }
        return;
      }
    }

    // 2. Proteção contra burst e cooldown de abuso fora de escopo
    if (session.cooldown_until > now) {
      logger.debug('customSearch', 'DM ignorada (usuário em cooldown por off-topic)', {
        userKey,
      });
      return;
    }

    if (session.last_message_at > 0 && now - session.last_message_at < BURST_COOLDOWN_MS) {
      return;
    }

    session.last_message_at = now;
    session.updated_at = now;

    // 3. Rejeita áudio/figurinha/mídia sem texto
    const trimmed = msg.text.trim();
    if (!trimmed) {
      if (msg.mediaType !== 'none') {
        this.deps.customSearchRepo.saveSession(session);
        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          '📝 Por favor, envie em *texto* o produto ou categoria que você procura (não consigo ler áudios, figurinhas ou mídias sem legenda).',
        );
      }
      return;
    }

    // 4. Limite de tamanho de mensagem
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      this.deps.customSearchRepo.saveSession(session);
      await this.deps.whatsapp.sendText(
        msg.remoteJid,
        '✂️ Sua mensagem ficou muito longa! Por favor, me diga de forma curta qual produto ou categoria você quer monitorar (ex: *cobertor*, *perfumes*, *TV 75 polegadas*).',
      );
      return;
    }

    const activeSearches = this.deps.customSearchRepo.listActiveByUser(userKey, now);
    const activeSearch = activeSearches[0] ?? null;
    const shortcut = normalizeShortcut(trimmed);

    // 5. Atalhos locais determinísticos (sem gastar API do Gemini)
    if (CANCEL_SHORTCUTS.has(shortcut)) {
      await this.handleCancelShortcut(msg.remoteJid, session, activeSearch, now);
      return;
    }

    if (STATUS_SHORTCUTS.has(shortcut)) {
      await this.handleStatusShortcut(msg.remoteJid, session, activeSearch, now);
      return;
    }

    if (HELP_SHORTCUTS.has(shortcut)) {
      this.deps.customSearchRepo.saveSession(session);
      await this.deps.whatsapp.sendText(
        msg.remoteJid,
        [
          '🤖 *Busca Customizada de Ofertas*',
          '',
          'Me diga qual *produto ou categoria* você quer monitorar (ex: _cobertor_, _perfumes_, _TV 75 polegadas_).',
          `• Limite atual: *${settings.maxSearchesPerUser} busca ativa* por número`,
          `• Validade: *${settings.searchExpirationDays} dias*`,
          '',
          'Atalhos rápidos:',
          '• *minha busca* — ver sua busca ativa',
          '• *cancelar* — encerrar sua busca atual',
        ].join('\n'),
      );
      return;
    }

    // Confirmação local rápida quando aguardando "sim"
    if (
      (session.state === 'AWAITING_CONFIRMATION' ||
        session.state === 'AWAITING_REPLACE_CONFIRMATION') &&
      session.draft
    ) {
      if (AFFIRMATIVE_SHORTCUTS.has(shortcut)) {
        await this.activateDraftSearch(msg.remoteJid, session, activeSearches, now);
        return;
      }

      if (NEGATIVE_SHORTCUTS.has(shortcut)) {
        const hadActive = Boolean(activeSearch);
        session.state = 'IDLE';
        session.draft = null;
        session.history = [];
        session.updated_at = now;
        this.deps.customSearchRepo.saveSession(session);

        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          hadActive
            ? `👍 Tudo bem! Mantive sua busca atual por *${activeSearch!.query_label}* ativa.`
            : '👍 Tudo bem! Quando quiser ativar uma busca, é só me enviar o produto ou categoria que você procura.',
        );
        return;
      }
    }

    // 6. Teto diário de interações com IA por usuário
    if (session.turns_today >= settings.maxDmTurnsPerDay) {
      this.deps.customSearchRepo.saveSession(session);
      await this.deps.whatsapp.sendText(
        msg.remoteJid,
        activeSearch
          ? `⚠️ Você atingiu o limite diário de mensagens por hoje. Sua busca ativa por *${activeSearch.query_label}* continua funcionando normalmente (envie *cancelar* para encerrar ou tente novamente amanhã).`
          : '⚠️ Você atingiu o limite diário de mensagens por hoje. Tente novamente amanhã!',
      );
      return;
    }

    if (!settings.geminiApiKey) {
      logger.warn('customSearch', 'Busca customizada ativa, mas GEMINI_API_KEY não configurada');
      return;
    }

    // 7. Análise conversacional via Google Gemini
    try {
      const analysis = await this.deps.gemini.analyzeUserSearchMessage({
        apiKey: settings.geminiApiKey,
        model: settings.geminiModel,
        userMessage: trimmed,
        history: session.history,
        activeSearch,
        currentDraft: session.draft,
        sessionState: session.state,
      });

      session.turns_today += 1;
      session.updated_at = now;

      // Tratamento de fora de escopo + strikes anti-abuso
      if (analysis.intent === 'off_topic') {
        session.off_topic_strikes += 1;
        if (session.off_topic_strikes >= MAX_OFF_TOPIC_STRIKES) {
          session.cooldown_until = now + OFF_TOPIC_COOLDOWN_MS;
          session.off_topic_strikes = 0;
          this.deps.customSearchRepo.saveSession(session);
          await this.deps.whatsapp.sendText(
            msg.remoteJid,
            '🚫 Eu só consigo ajudar com alertas de ofertas de produtos. Vou pausar nosso atendimento por 1 hora — quando quiser buscar algum produto, fale comigo novamente depois.',
          );
          return;
        }
        this.deps.customSearchRepo.saveSession(session);
        await this.deps.whatsapp.sendText(msg.remoteJid, analysis.replyText);
        return;
      }

      // Qualquer intenção válida dentro do escopo zera os strikes
      session.off_topic_strikes = 0;

      if (analysis.intent === 'cancel_search') {
        await this.handleCancelShortcut(msg.remoteJid, session, activeSearch, now);
        return;
      }

      if (analysis.intent === 'view_status') {
        await this.handleStatusShortcut(msg.remoteJid, session, activeSearch, now);
        return;
      }

      if (analysis.intent === 'confirm') {
        if (session.draft) {
          await this.activateDraftSearch(msg.remoteJid, session, activeSearches, now);
          return;
        }
        if (analysis.proposal) {
          session.draft = analysis.proposal;
          await this.activateDraftSearch(msg.remoteJid, session, activeSearches, now);
          return;
        }
      }

      if (analysis.intent === 'propose_search' && analysis.proposal) {
        session.draft = analysis.proposal;
        const willReplace = activeSearches.length >= settings.maxSearchesPerUser;
        session.state = willReplace
          ? 'AWAITING_REPLACE_CONFIRMATION'
          : 'AWAITING_CONFIRMATION';
        session.history = [
          ...session.history,
          { role: 'user' as const, text: trimmed },
          { role: 'model' as const, text: analysis.replyText },
        ].slice(-6);
        this.deps.customSearchRepo.saveSession(session);

        const summary = formatDraftSummary(analysis.proposal);
        const reply = willReplace && activeSearch
          ? [
              'Entendi! Vou monitorar:',
              summary,
              '',
              `⚠️ Você já tem uma busca ativa por *${activeSearch.query_label}* (limite de ${settings.maxSearchesPerUser} por número).`,
              'Deseja *substituir* pela nova busca? Responda *sim* para confirmar, *não* para manter a atual ou me diga o que quer ajustar.',
            ].join('\n')
          : [
              'Entendi! Vou monitorar ofertas de:',
              summary,
              '',
              'Posso ativar essa busca? Responda *sim* para confirmar ou me diga se quer ajustar algo.',
            ].join('\n');

        await this.deps.whatsapp.sendText(msg.remoteJid, reply);
        return;
      }

      if (analysis.intent === 'reject_or_edit') {
        session.state = 'CLARIFYING';
        session.history = [
          ...session.history,
          { role: 'user' as const, text: trimmed },
          { role: 'model' as const, text: analysis.replyText },
        ].slice(-6);
        this.deps.customSearchRepo.saveSession(session);
        await this.deps.whatsapp.sendText(msg.remoteJid, analysis.replyText);
        return;
      }

      // greeting ou clarify
      session.state = analysis.intent === 'clarify' ? 'CLARIFYING' : 'IDLE';
      session.history = [
        ...session.history,
        { role: 'user' as const, text: trimmed },
        { role: 'model' as const, text: analysis.replyText },
      ].slice(-6);
      this.deps.customSearchRepo.saveSession(session);
      await this.deps.whatsapp.sendText(msg.remoteJid, analysis.replyText);
    } catch (err) {
      logger.error('customSearch', 'Erro ao processar DM no Gemini', {
        userKey,
        error: err instanceof Error ? err.message : String(err),
      });
      this.deps.customSearchRepo.saveSession(session);
      await this.deps.whatsapp.sendText(
        msg.remoteJid,
        '⚠️ Tive uma instabilidade temporária ao processar seu pedido. Pode tentar enviar novamente em alguns instantes?',
      );
    }
  }

  private async handleCancelShortcut(
    remoteJid: string,
    session: DmSessionRecord,
    activeSearch: CustomSearchRecord | null,
    now: number,
  ): Promise<void> {
    const hadDraft = Boolean(session.draft);
    session.state = 'IDLE';
    session.draft = null;
    session.history = [];
    session.off_topic_strikes = 0;
    session.updated_at = now;
    this.deps.customSearchRepo.saveSession(session);

    if (activeSearch) {
      this.deps.customSearchRepo.replaceUserActiveSearches(
        session.user_key,
        'CANCELLED',
        now,
      );
      this.emit('updated');
      await this.deps.whatsapp.sendText(
        remoteJid,
        `✅ Sua busca customizada por *${activeSearch.query_label}* foi cancelada. Quando quiser monitorar outro produto, é só me mandar o nome por aqui!`,
      );
      return;
    }

    if (hadDraft) {
      await this.deps.whatsapp.sendText(
        remoteJid,
        '✅ Pedido cancelado! Se quiser procurar outro produto, é só me enviar o nome aqui.',
      );
      return;
    }

    await this.deps.whatsapp.sendText(
      remoteJid,
      'Você não tem nenhuma busca ativa no momento. Se quiser criar uma, me diga qual produto ou categoria você procura!',
    );
  }

  private async handleStatusShortcut(
    remoteJid: string,
    session: DmSessionRecord,
    activeSearch: CustomSearchRecord | null,
    now: number,
  ): Promise<void> {
    session.updated_at = now;
    this.deps.customSearchRepo.saveSession(session);

    if (!activeSearch) {
      await this.deps.whatsapp.sendText(
        remoteJid,
        'Você ainda não tem nenhuma busca ativa. Me diga qual produto ou categoria você procura (ex: *cobertor*, *perfumes*, *TV 75 polegadas*)!',
      );
      return;
    }

    await this.deps.whatsapp.sendText(
      remoteJid,
      [
        '🔎 *Sua busca ativa:*',
        `• Produto/Categoria: *${activeSearch.query_label}*`,
        `• Alertas enviados: ${activeSearch.match_count}`,
        `• Válida até: ${formatExpirationDate(activeSearch.expires_at)}`,
        '',
        'Envie *cancelar* para encerrar ou o nome de outro produto para trocar.',
      ].join('\n'),
    );
  }

  private async activateDraftSearch(
    remoteJid: string,
    session: DmSessionRecord,
    activeSearches: CustomSearchRecord[],
    now: number,
  ): Promise<void> {
    const draft = session.draft;
    if (!draft) return;

    const settings = this.deps.settingsRepo.getAll();
    const replaced = activeSearches.length >= settings.maxSearchesPerUser;

    if (replaced) {
      this.deps.customSearchRepo.replaceUserActiveSearches(
        session.user_key,
        'REPLACED',
        now,
      );
    }

    const created = this.deps.customSearchRepo.createSearch({
      userJid: remoteJid,
      userKey: session.user_key,
      userName: session.user_name,
      queryLabel: draft.queryLabel,
      searchType: draft.searchType,
      criteria: draft.criteria,
      expirationDays: settings.searchExpirationDays,
      now,
    });

    session.state = 'IDLE';
    session.draft = null;
    session.history = [];
    session.off_topic_strikes = 0;
    session.updated_at = now;
    this.deps.customSearchRepo.saveSession(session);

    logger.info('customSearch', 'Nova busca customizada ativada', {
      searchId: created.id,
      userKey: created.user_key,
      queryLabel: created.query_label,
      replaced,
    });

    this.emit('updated');

    const lookbackMsg =
      settings.recentLookbackMinutes > 0
        ? `Vou checar se já saiu algo nos últimos ${settings.recentLookbackMinutes} minutos e te aviso assim que aparecerem novas ofertas!`
        : 'Vou te avisar aqui no privado assim que aparecerem ofertas compatíveis!';

    await this.deps.whatsapp.sendText(
      remoteJid,
      [
        `✅ *Busca ativada:* ${created.query_label}`,
        `📅 Válida até: ${formatExpirationDate(created.expires_at)}`,
        '',
        lookbackMsg,
        '',
        '_A qualquer momento, envie *minha busca* para consultar, *cancelar* para parar ou outro produto para trocar._',
      ].join('\n'),
    );

    if (this.deps.onSearchActivated) {
      void Promise.resolve(this.deps.onSearchActivated(created)).catch((err) => {
        logger.error('customSearch', 'Erro ao executar lookback pós-ativação', {
          searchId: created.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }
}
