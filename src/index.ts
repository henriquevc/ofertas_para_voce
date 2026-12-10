import path from 'node:path';
import { GeminiClient } from './ai/geminiClient.js';
import { env } from './config/env.js';
import { CustomSearchDmHandler } from './customSearch/dmHandler.js';
import { SearchMatcher } from './customSearch/searchMatcher.js';
import { CustomSearchRepository } from './db/customSearchRepo.js';
import { AppDatabase } from './db/database.js';
import { OffersRepository } from './db/offersRepo.js';
import { SettingsRepository } from './db/settingsRepo.js';
import { MlLinkGenerator } from './ml/linkGenerator.js';
import { MlSessionManager } from './ml/sessionManager.js';
import { OfferProcessor } from './pipeline/offerProcessor.js';
import { DispatchQueue } from './queue/dispatchQueue.js';
import { ShopeeLinkGenerator } from './shopee/linkGenerator.js';
import { logger } from './utils/logger.js';
import { WebServer } from './web/server.js';
import { AdminCommandHandler } from './whatsapp/adminCommands.js';
import {
  BaileysClient,
  type IncomingWhatsAppMessage,
} from './whatsapp/baileysClient.js';

async function bootstrap(): Promise<void> {
  const dbPath = path.join(env.DATA_DIR_ABS, 'bot.sqlite');
  const database = new AppDatabase(dbPath);
  const settingsRepo = new SettingsRepository(
    database,
    env.ADMIN_PHONE_DIGITS,
    env.GEMINI_API_KEY,
    env.GEMINI_MODEL,
    {
      affiliateId: env.SHOPEE_AFFILIATE_ID,
      appId: env.SHOPEE_APP_ID,
      secret: env.SHOPEE_SECRET,
      subId: env.SHOPEE_SUB_ID,
    },
  );
  const offersRepo = new OffersRepository(database);
  const customSearchRepo = new CustomSearchRepository(database);

  const cleanedOrphans = offersRepo.cleanupOrphanedQueued();
  if (cleanedOrphans > 0) {
    logger.warn('app', `Limpas ${cleanedOrphans} ofertas órfãs que ficaram em QUEUED antes do reinício`);
  }
  const cleanedCsOrphans = customSearchRepo.cleanupOrphanedQueuedDeliveries();
  if (cleanedCsOrphans > 0) {
    logger.warn('app', `Limpos ${cleanedCsOrphans} alertas órfãos de busca customizada`);
  }

  const mlSession = new MlSessionManager(env.DATA_DIR_ABS);
  const linkGenerator = new MlLinkGenerator(mlSession);
  const shopeeGenerator = new ShopeeLinkGenerator();
  const queue = new DispatchQueue(settingsRepo);
  const whatsapp = new BaileysClient(env.DATA_DIR_ABS);
  const gemini = new GeminiClient();

  const processor = new OfferProcessor({
    settingsRepo,
    offersRepo,
    linkGenerator,
    mlSession,
    shopeeGenerator,
    whatsapp,
    queue,
  });

  const searchMatcher = new SearchMatcher({
    settingsRepo,
    customSearchRepo,
    gemini,
    whatsapp,
    queue,
    prepareMlOffer: (rawUrl, rawText, fallbackTitle, fallbackPrice) =>
      processor.prepareMlOfferOnDemand(rawUrl, rawText, fallbackTitle, fallbackPrice),
    prepareShopeeOffer: (rawUrl, rawText, fallbackTitle, fallbackPrice) =>
      processor.prepareShopeeOfferOnDemand(
        rawUrl,
        rawText,
        fallbackTitle,
        fallbackPrice,
      ),
  });

  processor.setSearchMatcher(searchMatcher);

  const customSearchDmHandler = new CustomSearchDmHandler({
    settingsRepo,
    customSearchRepo,
    gemini,
    whatsapp,
    onSearchActivated: async (search) => {
      await searchMatcher.matchRecentPoolForNewSearch(search);
    },
  });

  let webServer: WebServer;

  const adminCommands = new AdminCommandHandler({
    whatsapp,
    settingsRepo,
    offersRepo,
    customSearchRepo,
    mlSession,
    shopeeGenerator,
    queue,
    onTestUrl: async (text) => {
      const res = await processor.testConversion(text);
      return {
        renderedMessage: res.renderedMessage,
        canonicalUrl: res.resolved.canonicalUrl,
        affiliateUrl: res.affiliateUrl,
        imageUrl: res.imageUrl,
      };
    },
    onManualSend: (input) => processor.sendManualOffer(input),
    onPauseChanged: () => {
      webServer?.broadcastState();
    },
  });

  // Alerta o admin no WhatsApp quando a sessão do Mercado Livre expirar
  mlSession.on('expired', (reason: string) => {
    void adminCommands.notifyAdmin(
      [
        '⚠️ *Sessão do Mercado Livre expirada!*',
        '',
        `Motivo: ${reason}`,
        '',
        'O bot foi *pausado automaticamente*.',
        `Acesse o Painel Web (http://localhost:${env.PORT}) para renovar o login e depois clique em Retomar (ou envie *!retomar*).`,
      ].join('\n'),
    );
  });

  // Roteia mensagens recebidas do WhatsApp
  whatsapp.on('message', (msg: IncomingWhatsAppMessage) => {
    void (async () => {
      try {
        const handledByAdmin = await adminCommands.handleIfAdminCommand(msg);
        if (handledByAdmin) return;

        if (!msg.isGroup && !msg.fromMe) {
          await customSearchDmHandler.handleDirectMessage(msg);
          return;
        }

        await processor.processIncomingMessage(msg);
      } catch (err) {
        logger.error('app', 'Erro não tratado ao processar mensagem', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  });

  webServer = new WebServer({
    port: env.PORT,
    settingsRepo,
    offersRepo,
    customSearchRepo,
    gemini,
    searchMatcher,
    dmHandler: customSearchDmHandler,
    whatsapp,
    mlSession,
    shopeeGenerator,
    queue,
    processor,
  });

  searchMatcher.startMaintenanceLoop();
  await webServer.start();
  await whatsapp.start();

  const shutdown = async (signal: string) => {
    logger.info('app', `Encerrando aplicação (${signal})...`);
    searchMatcher.stopMaintenanceLoop();
    queue.pause();
    await Promise.allSettled([
      webServer.stop(),
      whatsapp.stop(),
      linkGenerator.closeBrowser(),
    ]);
    database.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('Erro fatal na inicialização:', err);
  process.exit(1);
});
