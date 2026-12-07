import { parseOfferMessage } from '../parser/offerParser.js';
import type {
  ManualOfferInput,
  ManualOfferSendResult,
} from '../pipeline/offerProcessor.js';
import type { CustomSearchRepository } from '../db/customSearchRepo.js';
import type { OffersRepository } from '../db/offersRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import type { MlSessionManager } from '../ml/sessionManager.js';
import type { DispatchQueue } from '../queue/dispatchQueue.js';
import type { ShopeeLinkGenerator } from '../shopee/linkGenerator.js';
import { logger } from '../utils/logger.js';
import {
  phonesMatch,
  type BaileysClient,
  type IncomingWhatsAppMessage,
} from './baileysClient.js';

export interface AdminCommandDeps {
  whatsapp: BaileysClient;
  settingsRepo: SettingsRepository;
  offersRepo: OffersRepository;
  customSearchRepo?: CustomSearchRepository;
  mlSession: MlSessionManager;
  shopeeGenerator?: ShopeeLinkGenerator;
  queue: DispatchQueue;
  onTestUrl: (text: string) => Promise<{
    renderedMessage: string;
    canonicalUrl: string;
    affiliateUrl: string;
    imageUrl?: string;
  }>;
  onManualSend: (input: ManualOfferInput) => Promise<ManualOfferSendResult>;
  onPauseChanged: (paused: boolean) => void;
}

export class AdminCommandHandler {
  constructor(private readonly deps: AdminCommandDeps) {}

  async notifyAdmin(message: string): Promise<void> {
    const { adminPhone } = this.deps.settingsRepo.getAll();
    if (!adminPhone) {
      logger.warn('admin', 'Alerta não enviado pois ADMIN_PHONE não está configurado', {
        message,
      });
      return;
    }

    try {
      await this.deps.whatsapp.sendTextToPhone(adminPhone, message);
    } catch (err) {
      logger.error('admin', 'Falha ao enviar alerta para o WhatsApp do admin', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async handleIfAdminCommand(msg: IncomingWhatsAppMessage): Promise<boolean> {
    if (msg.isGroup || msg.fromMe) return false;

    const settings = this.deps.settingsRepo.getAll();
    if (!settings.adminPhone || !phonesMatch(msg.senderJid, settings.adminPhone)) {
      return false;
    }

    const trimmed = msg.text.trim();
    if (!trimmed.startsWith('!')) return false;

    const [rawCmd, ...rest] = trimmed.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const arg = rest.join(' ').trim();

    logger.info('admin', `Comando recebido do admin: ${cmd}`);

    try {
      if (cmd === '!status') {
        const wa = this.deps.whatsapp.getStatus();
        const ml = this.deps.mlSession.getStatus();
        const shopee = this.deps.shopeeGenerator?.getStatus(settings);
        const q = this.deps.queue.getStatus();
        const stats = this.deps.offersRepo.getStatsToday();
        const csStats = this.deps.customSearchRepo?.getStats();

        const reply = [
          '📊 *Status — Ofertas Para Você*',
          '',
          `• Bot: ${settings.isPaused ? '⏸️ PAUSADO' : '▶️ ATIVO'}`,
          `• WhatsApp: ${wa.state}`,
          `• Sessão ML: ${ml.state}`,
          ...(shopee ? [`• Shopee: ${shopee.summary}`] : []),
          `• Grupos fonte: ${settings.sourceGroups.length} (+${settings.customSearchSourceGroups.length} extras p/ busca)`,
          `• Fila pendente: ${q.pending}`,
          `• Busca Customizada: ${settings.customSearchEnabled ? '🟢 ATIVA' : '⚪ DESATIVADA'}${csStats ? ` (${csStats.activeSearches} buscas ativas)` : ''}`,
          '',
          '📈 *Hoje:*',
          `• Enviadas no grupo: ${stats.sent}`,
          `• Duplicadas bloqueadas: ${stats.duplicate}`,
          `• Erros: ${stats.error + stats.sessionExpired}`,
          ...(csStats ? [`• Alertas Busca Customizada: ${csStats.sentToday}`] : []),
        ].join('\n');

        await this.deps.whatsapp.sendText(msg.remoteJid, reply);
        return true;
      }

      if (cmd === '!buscas') {
        if (!this.deps.customSearchRepo) {
          await this.deps.whatsapp.sendText(
            msg.remoteJid,
            'Busca customizada não inicializada.',
          );
          return true;
        }
        const csStats = this.deps.customSearchRepo.getStats();
        const active = this.deps.customSearchRepo.listAllActive().slice(0, 15);
        const listLines =
          active.length === 0
            ? ['_Nenhuma busca ativa no momento._']
            : active.map(
                (s, i) =>
                  `${i + 1}. *${s.query_label}* — ${s.user_name || s.user_key} (${s.match_count} envios)`,
              );

        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          [
            `🔎 *Buscas Customizadas* (${settings.customSearchEnabled ? 'ATIVA' : 'DESATIVADA'})`,
            `• Ativas: ${csStats.activeSearches} | Alertas hoje: ${csStats.sentToday}`,
            '',
            ...listLines,
          ].join('\n'),
        );
        return true;
      }

      if (cmd === '!pausar') {
        this.deps.settingsRepo.update({ isPaused: true });
        this.deps.queue.pause();
        this.deps.onPauseChanged(true);
        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          '⏸️ Bot *pausado*. Nenhuma oferta será enviada até você enviar *!retomar*.',
        );
        return true;
      }

      if (cmd === '!retomar') {
        this.deps.settingsRepo.update({ isPaused: false });
        this.deps.queue.resume();
        this.deps.onPauseChanged(false);
        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          '▶️ Bot *retomado*! Monitorando grupos e disparando ofertas normalmente.',
        );
        return true;
      }

      if (cmd === '!testar') {
        if (!arg) {
          await this.deps.whatsapp.sendText(
            msg.remoteJid,
            'Uso: *!testar <link ou mensagem do Mercado Livre ou da Shopee>*',
          );
          return true;
        }
        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          '⏳ Testando extração e conversão de link...',
        );
        const result = await this.deps.onTestUrl(arg);
        await this.deps.whatsapp.sendOffer(
          msg.remoteJid,
          `✅ *Teste concluído (não enviado ao grupo):*\n\n${result.renderedMessage}`,
          { imageUrl: result.imageUrl },
        );
        return true;
      }

      if (cmd === '!enviar') {
        if (!arg) {
          await this.deps.whatsapp.sendText(
            msg.remoteJid,
            'Uso: *!enviar <link ou mensagem completa de qualquer loja>* (você pode anexar foto junto se quiser)',
          );
          return true;
        }
        const urlMatch = arg.match(/https?:\/\/[^\s<>"'`]+/i);
        if (!urlMatch) {
          await this.deps.whatsapp.sendText(
            msg.remoteJid,
            '❌ Nenhum link válido encontrado. Envie no formato: *!enviar <texto/preço/cupom> <https://...>*',
          );
          return true;
        }

        const url = urlMatch[0].replace(/[),.;!?*_~\]}>]+$/, '');
        const parsed = parseOfferMessage(arg);
        const attachedImage = msg.hasImage
          ? await this.deps.whatsapp.downloadImage(msg.raw)
          : null;

        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          '⏳ Preparando e enviando oferta para o seu grupo...',
        );

        const sent = await this.deps.onManualSend({
          url,
          title: parsed.title,
          originalPrice: parsed.originalPrice,
          currentPrice: parsed.currentPrice,
          installments: parsed.installments,
          coupon: parsed.coupon,
          notes: parsed.notes,
          imageBuffer: attachedImage,
          convertIfMl: true,
        });

        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          `✅ *Enviado ao grupo!*\n${sent.convertedToAffiliate ? `🔗 Convertido para seu link ${sent.isShopee ? 'Shopee' : 'ML'}: ${sent.finalUrl}` : `🔗 Link enviado: ${sent.finalUrl}`}`,
        );
        return true;
      }

      if (cmd === '!ajuda' || cmd === '!help') {
        await this.deps.whatsapp.sendText(
          msg.remoteJid,
          [
            '🤖 *Comandos disponíveis:*',
            '• *!status* — status do bot, sessão ML, Shopee e métricas de hoje',
            '• *!pausar* — pausa envios automáticos',
            '• *!retomar* — retoma envios automáticos',
            '• *!testar <link ML ou Shopee>* — converte e mostra o preview só aqui no privado',
            '• *!enviar <link ou mensagem>* — envia oferta de QUALQUER loja no seu grupo (converte se for ML ou Shopee)',
            '• *!buscas* — resumo das buscas customizadas ativas e alertas de hoje',
          ].join('\n'),
        );
        return true;
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await this.deps.whatsapp.sendText(
        msg.remoteJid,
        `❌ Erro ao executar *${cmd}*: ${errorMsg}`,
      );
    }

    return true;
  }
}
