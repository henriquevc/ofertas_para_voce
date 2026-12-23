import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type WhatsAppConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'QR_READY'
  | 'CONNECTED';

export interface WhatsAppStatus {
  state: WhatsAppConnectionState;
  qrDataUrl: string | null;
  phoneNumber: string | null;
  name: string | null;
  lastError: string | null;
}

export interface WhatsAppGroupInfo {
  jid: string;
  subject: string;
  participantsCount: number;
}

export type IncomingMediaType =
  | 'none'
  | 'image'
  | 'video'
  | 'audio'
  | 'sticker'
  | 'document'
  | 'other';

export interface IncomingWhatsAppMessage {
  id: string;
  remoteJid: string;
  senderJid: string;
  pushName: string | null;
  fromMe: boolean;
  isGroup: boolean;
  text: string;
  hasImage: boolean;
  mediaType: IncomingMediaType;
  timestampMs: number;
  raw: WAMessage;
}

function unwrapMessageText(msg: WAMessage): {
  text: string;
  hasImage: boolean;
  mediaType: IncomingMediaType;
} {
  let content = msg.message;
  if (!content) return { text: '', hasImage: false, mediaType: 'none' };

  // Desembrulha wrappers comuns (ephemeral, viewOnce, edited, documentWithCaption)
  for (let depth = 0; depth < 5 && content; depth += 1) {
    if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
      continue;
    }
    if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
      continue;
    }
    if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
      continue;
    }
    if (content.viewOnceMessageV2Extension?.message) {
      content = content.viewOnceMessageV2Extension.message;
      continue;
    }
    if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
      continue;
    }
    if (content.editedMessage?.message) {
      content =
        content.editedMessage.message.protocolMessage?.editedMessage ||
        content.editedMessage.message;
      continue;
    }
    break;
  }
  if (!content) return { text: '', hasImage: false, mediaType: 'none' };

  if (content.imageMessage) {
    return {
      text: content.imageMessage.caption || '',
      hasImage: true,
      mediaType: 'image',
    };
  }

  if (content.videoMessage) {
    return {
      text: content.videoMessage.caption || '',
      hasImage: false,
      mediaType: 'video',
    };
  }

  if (content.audioMessage) {
    return {
      text: '',
      hasImage: false,
      mediaType: 'audio',
    };
  }

  if (content.stickerMessage) {
    return {
      text: '',
      hasImage: false,
      mediaType: 'sticker',
    };
  }

  if (content.documentMessage) {
    return {
      text: content.documentMessage.caption || '',
      hasImage: false,
      mediaType: 'document',
    };
  }

  if (content.extendedTextMessage?.text) {
    return {
      text: content.extendedTextMessage.text,
      hasImage: false,
      mediaType: 'none',
    };
  }

  if (content.conversation) {
    return {
      text: content.conversation,
      hasImage: false,
      mediaType: 'none',
    };
  }

  return { text: '', hasImage: false, mediaType: 'none' };
}

export function normalizePhoneDigits(jidOrPhone: string): string {
  return jidOrPhone.split('@')[0].split(':')[0].replace(/\D/g, '');
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} (timeout ${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Compara números brasileiros tolerando variação do 9º dígito (55+DDD+9XXXX vs 55+DDD+XXXX).
 */
export function phonesMatch(a: string, b: string): boolean {
  const da = normalizePhoneDigits(a);
  const db = normalizePhoneDigits(b);
  if (!da || !db) return false;
  if (da === db) return true;

  const stripBr9 = (d: string) =>
    d.startsWith('55') && d.length === 13 && d[4] === '9'
      ? d.slice(0, 4) + d.slice(5)
      : d;

  return stripBr9(da) === stripBr9(db);
}

const WA_WEB_SW_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Sec-Fetch-Site': 'none',
  Accept: '*/*',
};

const VERSION_CACHE_TTL_MS = 60 * 60 * 1000;
const BOOT_BACKLOG_WINDOW_MS = 5 * 60 * 1000;
const MAX_SEEN_MESSAGE_IDS = 2000;

type WaVersionTuple = [number, number, number];

function isValidWaVersion(v: unknown): v is WaVersionTuple {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)
  );
}

export class BaileysClient extends EventEmitter {
  private readonly authDir: string;
  private readonly versionCachePath: string;
  private sock: WASocket | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private connecting = false;
  private startedAtMs = Date.now();
  private seenMessageIds = new Set<string>();
  private cachedVersion: { version: WaVersionTuple; fetchedAt: number } | null = null;
  private groupCache = new Map<string, WhatsAppGroupInfo>();
  private groupParticipantsCache = new Map<
    string,
    {
      fetchedAt: number;
      participants: Array<{ id: string; jid?: string; lid?: string }>;
    }
  >();
  private groupRefreshAt = new Map<string, number>();

  private status: WhatsAppStatus = {
    state: 'DISCONNECTED',
    qrDataUrl: null,
    phoneNumber: null,
    name: null,
    lastError: null,
  };

  constructor(dataDir: string = env.DATA_DIR_ABS) {
    super();
    this.authDir = path.join(dataDir, 'baileys-auth');
    this.versionCachePath = path.join(dataDir, 'wa-version-cache.json');
  }

  getStatus(): WhatsAppStatus {
    return { ...this.status };
  }

  private setStatus(patch: Partial<WhatsAppStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.getStatus());
  }

  private saveDiskVersionCache(version: WaVersionTuple): void {
    try {
      fs.mkdirSync(path.dirname(this.versionCachePath), { recursive: true });
      fs.writeFileSync(
        this.versionCachePath,
        JSON.stringify({ version, updatedAt: Date.now() }),
        'utf8',
      );
    } catch {
      // ignora falha de escrita do cache
    }
  }

  private loadDiskVersionCache(): WaVersionTuple | null {
    try {
      if (!fs.existsSync(this.versionCachePath)) return null;
      const raw = JSON.parse(fs.readFileSync(this.versionCachePath, 'utf8')) as {
        version?: unknown;
      };
      return isValidWaVersion(raw?.version) ? raw.version : null;
    } catch {
      return null;
    }
  }

  private async resolveWaWebVersion(forceRefresh = false): Promise<{
    version: WaVersionTuple | undefined;
    source: string;
  }> {
    if (
      !forceRefresh &&
      this.cachedVersion &&
      Date.now() - this.cachedVersion.fetchedAt < VERSION_CACHE_TTL_MS
    ) {
      return { version: this.cachedVersion.version, source: 'memory-cache' };
    }

    try {
      const waWeb = await fetchLatestWaWebVersion({
        timeout: 10_000,
        headers: WA_WEB_SW_HEADERS,
      });
      if (waWeb.isLatest && isValidWaVersion(waWeb.version)) {
        this.cachedVersion = { version: waWeb.version, fetchedAt: Date.now() };
        this.saveDiskVersionCache(waWeb.version);
        return { version: waWeb.version, source: 'wa-web' };
      }
    } catch {
      // tenta fallback direto abaixo
    }

    try {
      const res = await fetch('https://web.whatsapp.com/sw.js', {
        headers: WA_WEB_SW_HEADERS,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const body = await res.text();
        const match = body.match(/client_revision\D+(\d+)/);
        const rev = match?.[1] ? Number(match[1]) : NaN;
        if (Number.isInteger(rev) && rev > 1_000_000_000) {
          const liveVersion: WaVersionTuple = [2, 3000, rev];
          this.cachedVersion = { version: liveVersion, fetchedAt: Date.now() };
          this.saveDiskVersionCache(liveVersion);
          return { version: liveVersion, source: 'wa-sw-direct' };
        }
      }
    } catch {
      // tenta cache em disco abaixo
    }

    const diskVersion = this.loadDiskVersionCache();
    if (diskVersion) {
      return { version: diskVersion, source: 'disk-cache' };
    }

    try {
      const fallback = await fetchLatestBaileysVersion({ timeout: 8_000 });
      if (isValidWaVersion(fallback.version)) {
        return { version: fallback.version, source: 'baileys-fallback' };
      }
    } catch (err) {
      logger.warn('whatsapp', 'Não foi possível consultar última versão do WA; usando padrão Baileys', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return { version: undefined, source: 'default' };
  }

  private cleanupSocket(): void {
    const prev = this.sock;
    this.sock = null;
    if (!prev) return;
    try {
      prev.ev.removeAllListeners('connection.update');
      prev.ev.removeAllListeners('creds.update');
      prev.ev.removeAllListeners('group-participants.update');
      prev.ev.removeAllListeners('messages.upsert');
      prev.end(undefined);
    } catch {
      // ignora
    }
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.startedAtMs = Date.now();
    await this.connect();
  }

  async reconnect(): Promise<void> {
    if (this.stopping) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    this.cachedVersion = null;
    this.cleanupSocket();
    await this.connect(true);
  }

  private async connect(forceVersionRefresh = false): Promise<void> {
    if (this.stopping || this.connecting) return;
    this.connecting = true;

    try {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      this.cleanupSocket();
      fs.mkdirSync(this.authDir, { recursive: true });
      this.setStatus({ state: 'CONNECTING', lastError: null });

      const [{ state, saveCreds }, { version, source }] = await Promise.all([
        useMultiFileAuthState(this.authDir),
        this.resolveWaWebVersion(forceVersionRefresh),
      ]);

      logger.info('whatsapp', 'Iniciando conexão WhatsApp', {
        waVersion: version ? version.join('.') : 'default',
        source,
      });

      const baileysLogger = pino(
        { level: 'warn' },
        {
          write(chunk: string) {
            try {
              const parsed = JSON.parse(chunk) as Record<string, unknown>;
              const msgText =
                typeof parsed.msg === 'string' && parsed.msg
                  ? parsed.msg
                  : 'Evento Baileys';
              const errField =
                parsed.err && typeof parsed.err === 'object'
                  ? (parsed.err as { message?: string }).message || String(parsed.err)
                  : parsed.error
                    ? String(parsed.error)
                    : undefined;
              logger.warn('whatsapp:baileys', msgText, {
                level: parsed.level,
                ...(errField ? { error: errField } : {}),
                ...(parsed.key ? { key: parsed.key } : {}),
              });
            } catch {
              const trimmed = chunk.trim();
              if (trimmed) logger.warn('whatsapp:baileys', trimmed);
            }
          },
        },
      );

      const sock = makeWASocket({
        version,
        auth: state,
        logger: baileysLogger,
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        defaultQueryTimeoutMs: 25_000,
        browser: ['OfertasParaVoce', 'Chrome', '1.0.0'],
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 300 });
            const qrAscii = await QRCode.toString(qr, { type: 'terminal', small: true });
            console.log('\n=== ESCANEIE O QR CODE NO WHATSAPP (ou abra o Painel Web) ===\n');
            console.log(qrAscii);
            this.setStatus({
              state: 'QR_READY',
              qrDataUrl,
              lastError: null,
            });
          } catch (err) {
            logger.error('whatsapp', 'Erro ao gerar QR Code', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (connection === 'open') {
          this.reconnectAttempts = 0;
          const userId = sock.user?.id || '';
          const phoneNumber = normalizePhoneDigits(userId);
          const name = sock.user?.name || null;

          this.setStatus({
            state: 'CONNECTED',
            qrDataUrl: null,
            phoneNumber: phoneNumber || null,
            name,
            lastError: null,
          });

          logger.info('whatsapp', 'WhatsApp conectado com sucesso', {
            phoneNumber,
            name,
          });

          // Pré-carrega lista de grupos em segundo plano
          void this.listGroups().catch(() => {});
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as Boom | undefined)?.output
            ?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;

          logger.warn('whatsapp', 'Conexão WhatsApp fechada', {
            statusCode,
            isLoggedOut,
          });

          if (statusCode === 405) {
            this.cachedVersion = null;
          }

          if (isLoggedOut) {
            this.setStatus({
              state: 'DISCONNECTED',
              qrDataUrl: null,
              phoneNumber: null,
              name: null,
              lastError: 'Sessão encerrada no celular. Escaneie o novo QR Code.',
            });
            fs.rmSync(this.authDir, { recursive: true, force: true });
            if (!this.stopping) {
              this.scheduleReconnect(2000, true);
            }
            return;
          }

          // Se falhar repetidamente com 405 antes mesmo de parear um dispositivo, limpa chaves temporárias
          if (statusCode === 405 && !state.creds.me && this.reconnectAttempts >= 2) {
            fs.rmSync(this.authDir, { recursive: true, force: true });
          }

          this.setStatus({
            state: 'DISCONNECTED',
            qrDataUrl: null,
            lastError: `Desconectado (código ${statusCode ?? 'desconhecido'}). Reconectando...`,
          });

          if (!this.stopping) {
            this.reconnectAttempts += 1;
            const delay = Math.min(30000, 2000 * Math.pow(1.6, this.reconnectAttempts - 1));
            this.scheduleReconnect(Math.round(delay), statusCode === 405);
          }
        }
      });

      sock.ev.on('group-participants.update', (update) => {
        if (update?.id) {
          this.groupParticipantsCache.delete(update.id);
        }
      });

      sock.ev.on('messages.upsert', (upsert) => {
        if (upsert.type !== 'notify' && upsert.type !== 'append') return;
        const isHistorySync = upsert.type === 'append';

        for (const msg of upsert.messages) {
          const remoteJid = msg.key.remoteJid;
          if (!remoteJid || remoteJid === 'status@broadcast') continue;

          const isGroup = remoteJid.endsWith('@g.us');
          // Em sincronização de histórico (append), processa apenas mensagens recentes de grupos
          if (isHistorySync && !isGroup) continue;

          const tsSec = Number(msg.messageTimestamp || 0);
          if (isHistorySync && tsSec <= 0) continue;
          const timestampMs = tsSec > 0 ? tsSec * 1000 : Date.now();

          if (isGroup && !msg.message && msg.messageStubType) {
            logger.warn('whatsapp', 'Mensagem de grupo sem conteúdo (possível falha de descriptografia)', {
              remoteJid,
              groupName: this.getGroupName(remoteJid),
              upsertType: upsert.type,
              stubType: msg.messageStubType,
              stubParams: msg.messageStubParameters,
              timestamp: new Date(timestampMs).toISOString(),
            });
            continue;
          }

          // Ignora backlog muito antigo (> 5 minutos antes do boot)
          if (timestampMs < this.startedAtMs - BOOT_BACKLOG_WINDOW_MS) {
            if (isGroup && !isHistorySync) {
              logger.info('whatsapp', 'Mensagem de grupo descartada por janela de backlog do boot', {
                remoteJid,
                groupName: this.getGroupName(remoteJid),
                upsertType: upsert.type,
                msgTime: new Date(timestampMs).toISOString(),
                startedAt: new Date(this.startedAtMs).toISOString(),
              });
            }
            continue;
          }

          const msgKeyId = msg.key.id;
          if (msgKeyId) {
            const seenKey = `${remoteJid}:${msgKeyId}`;
            if (this.seenMessageIds.has(seenKey)) continue;
            this.seenMessageIds.add(seenKey);
            if (this.seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
              const oldest = this.seenMessageIds.values().next().value;
              if (oldest) this.seenMessageIds.delete(oldest);
            }
          }

          const { text, hasImage, mediaType } = unwrapMessageText(msg);
          if (isGroup && !text && !hasImage) {
            const msgKeys = msg.message ? Object.keys(msg.message) : [];
            if (
              msgKeys.length > 0 &&
              !msgKeys.every(
                (k) =>
                  k === 'senderKeyDistributionMessage' ||
                  k === 'protocolMessage' ||
                  k === 'reactionMessage' ||
                  k === 'messageContextInfo',
              )
            ) {
              logger.warn('whatsapp', 'Mensagem de grupo ignorada (tipo sem texto/imagem suportado)', {
                remoteJid,
                groupName: this.getGroupName(remoteJid),
                upsertType: upsert.type,
                msgKeys,
              });
            }
            continue;
          }
          if (!isGroup && !text && !hasImage && mediaType === 'none') continue;

          const senderJid = isGroup
            ? msg.key.participant || remoteJid
            : remoteJid;

          const incoming: IncomingWhatsAppMessage = {
            id: msg.key.id || `${Date.now()}`,
            remoteJid,
            senderJid,
            pushName: msg.pushName?.trim() || null,
            fromMe: Boolean(msg.key.fromMe),
            isGroup,
            text,
            hasImage,
            mediaType,
            timestampMs,
            raw: msg,
          };

          this.emit('message', incoming);
        }
      });
    } finally {
      this.connecting = false;
    }
  }

  private scheduleReconnect(delayMs: number, forceVersionRefresh = false): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect(forceVersionRefresh).catch((err) => {
        logger.error('whatsapp', 'Erro ao reconectar Baileys', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, delayMs);
  }

  async listGroups(): Promise<WhatsAppGroupInfo[]> {
    if (!this.sock || this.status.state !== 'CONNECTED') {
      return Array.from(this.groupCache.values());
    }

    const participating = await this.sock.groupFetchAllParticipating();
    const groups: WhatsAppGroupInfo[] = Object.values(participating)
      .map((g) => ({
        jid: g.id,
        subject: g.subject || g.id,
        participantsCount: g.participants?.length ?? 0,
      }))
      .sort((a, b) => a.subject.localeCompare(b.subject, 'pt-BR'));

    this.groupCache.clear();
    for (const g of groups) {
      this.groupCache.set(g.jid, g);
    }

    return groups;
  }

  getGroupName(jid: string): string {
    return this.groupCache.get(jid)?.subject || jid;
  }

  /**
   * Verifica se um usuário (JID de telefone ou LID) participa de um grupo específico.
   * Usa cache de 5 minutos com revalidação sob demanda (throttled a 30s) e invalidação por evento.
   */
  async isGroupMember(groupJid: string, userJid: string): Promise<boolean> {
    if (!groupJid || !userJid) return false;
    if (!this.sock || this.status.state !== 'CONNECTED') return false;

    const stripDevice = (j: string) => {
      const [left, domain] = j.trim().toLowerCase().split('@');
      return domain ? `${left.split(':')[0]}@${domain}` : left.split(':')[0];
    };

    const targetNorm = stripDevice(userJid);
    const targetIsLid = targetNorm.endsWith('@lid');

    const matchesList = (
      participants: Array<{ id: string; jid?: string; lid?: string }>,
    ): boolean => {
      for (const p of participants) {
        const candidates = [p.id, p.jid, p.lid].filter((x): x is string => Boolean(x));
        for (const c of candidates) {
          const norm = stripDevice(c);
          if (norm === targetNorm) return true;
          if (!targetIsLid && !norm.endsWith('@lid') && phonesMatch(norm, targetNorm)) {
            return true;
          }
        }
      }
      return false;
    };

    const now = Date.now();
    const cached = this.groupParticipantsCache.get(groupJid);
    if (cached && now - cached.fetchedAt < 5 * 60 * 1000) {
      if (matchesList(cached.participants)) return true;
      // Se não encontrou no cache e já passaram 30s do último fetch, revalida uma vez (usuário recém-entrou)
      const lastRefresh = this.groupRefreshAt.get(groupJid) || 0;
      if (now - lastRefresh < 30_000) {
        return false;
      }
    }

    try {
      this.groupRefreshAt.set(groupJid, now);
      const metadata = await withTimeout(
        this.sock.groupMetadata(groupJid),
        15_000,
        'Timeout ao consultar participantes do grupo',
      );
      const participants = (metadata.participants || []).map((p) => ({
        id: p.id,
        jid: p.jid,
        lid: p.lid,
      }));
      this.groupParticipantsCache.set(groupJid, {
        fetchedAt: Date.now(),
        participants,
      });
      return matchesList(participants);
    } catch (err) {
      logger.warn('whatsapp', 'Falha ao verificar participação no grupo', {
        groupJid,
        error: err instanceof Error ? err.message : String(err),
      });
      // Em caso de falha transitória de rede, usa cache anterior se existir
      return cached ? matchesList(cached.participants) : false;
    }
  }

  async downloadImage(msg: WAMessage): Promise<Buffer | null> {
    if (!this.sock) return null;
    try {
      const buffer = await downloadMediaMessage(
        msg,
        'buffer',
        {},
        {
          logger: pino({ level: 'silent' }),
          reuploadRequest: this.sock.updateMediaMessage,
        },
      );
      return Buffer.isBuffer(buffer) ? buffer : null;
    } catch (err) {
      logger.warn('whatsapp', 'Falha ao baixar imagem da mensagem original', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async sendText(jid: string, text: string): Promise<void> {
    if (!this.sock || this.status.state !== 'CONNECTED') {
      throw new Error('WhatsApp não está conectado.');
    }
    await withTimeout(
      this.sock.sendMessage(jid, { text }),
      20_000,
      'Timeout ao enviar texto no WhatsApp',
    );
  }

  async sendTextToPhone(phoneDigits: string, text: string): Promise<void> {
    const clean = normalizePhoneDigits(phoneDigits);
    if (!clean) return;
    await this.sendText(`${clean}@s.whatsapp.net`, text);
  }

  async sendOffer(
    groupJid: string,
    text: string,
    media?: { buffer?: Buffer | null; imageUrl?: string | null },
  ): Promise<void> {
    if (!this.sock || this.status.state !== 'CONNECTED') {
      throw new Error('WhatsApp não está conectado.');
    }

    let imgBuf = media?.buffer && media.buffer.length > 0 ? media.buffer : null;

    if (!imgBuf && media?.imageUrl) {
      try {
        const res = await fetch(media.imageUrl, {
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const arrayBuf = await res.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          if (buf.length > 0) {
            imgBuf = buf;
          }
        }
      } catch (err) {
        logger.debug('whatsapp', 'Falha ao baixar imagem enriquecida; enviando somente texto', {
          imageUrl: media.imageUrl,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (imgBuf) {
      try {
        await withTimeout(
          this.sock.sendMessage(groupJid, {
            image: imgBuf,
            caption: text,
          }),
          25_000,
          'Timeout ao enviar imagem no WhatsApp',
        );
        return;
      } catch (err) {
        logger.warn('whatsapp', 'Falha/timeout no envio com imagem; tentando fallback somente texto', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await withTimeout(
      this.sock.sendMessage(groupJid, { text }),
      20_000,
      'Timeout ao enviar oferta em texto no WhatsApp',
    );
  }

  async logout(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    try {
      await this.sock?.logout();
    } catch {
      // ignora se já estava desconectado
    }
    this.cleanupSocket();
    fs.rmSync(this.authDir, { recursive: true, force: true });
    this.setStatus({
      state: 'DISCONNECTED',
      qrDataUrl: null,
      phoneNumber: null,
      name: null,
      lastError: null,
    });
    if (!this.stopping) {
      this.scheduleReconnect(1000, true);
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
  }
}
