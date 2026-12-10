import express, { type Response } from 'express';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GeminiClient } from '../ai/geminiClient.js';
import type { CustomSearchDmHandler } from '../customSearch/dmHandler.js';
import type { SearchMatcher } from '../customSearch/searchMatcher.js';
import type { CustomSearchRepository } from '../db/customSearchRepo.js';
import type { OffersRepository } from '../db/offersRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import type { MlSessionManager } from '../ml/sessionManager.js';
import type { OfferProcessor } from '../pipeline/offerProcessor.js';
import type { DispatchQueue } from '../queue/dispatchQueue.js';
import type { ShopeeLinkGenerator } from '../shopee/linkGenerator.js';
import { logger, type LogEntry } from '../utils/logger.js';
import type { BaileysClient } from '../whatsapp/baileysClient.js';
import {
  attachLiveQueueScores,
  buildApiRouter,
  sanitizeSettingsForClient,
} from './routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface WebServerDeps {
  port: number;
  settingsRepo: SettingsRepository;
  offersRepo: OffersRepository;
  customSearchRepo: CustomSearchRepository;
  gemini: GeminiClient;
  searchMatcher: SearchMatcher;
  dmHandler: CustomSearchDmHandler;
  whatsapp: BaileysClient;
  mlSession: MlSessionManager;
  shopeeGenerator: ShopeeLinkGenerator;
  queue: DispatchQueue;
  processor: OfferProcessor;
}

export class WebServer {
  private readonly app = express();
  private server: http.Server | null = null;
  private readonly sseClients = new Set<Response>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: WebServerDeps) {
    this.setupMiddlewareAndRoutes();
    this.wireRealtimeEvents();
  }

  private getSnapshot() {
    const rawSettings = this.deps.settingsRepo.getAll();
    return {
      whatsapp: this.deps.whatsapp.getStatus(),
      mlSession: this.deps.mlSession.getStatus(),
      shopee: this.deps.shopeeGenerator.getStatus(rawSettings),
      queue: this.deps.queue.getStatus(),
      settings: sanitizeSettingsForClient(rawSettings),
      stats: this.deps.offersRepo.getStatsToday(),
      customSearchStats: this.deps.customSearchRepo.getStats(),
    };
  }

  private sendEvent(eventName: string, data: unknown): void {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.sseClients) {
      res.write(payload);
    }
  }

  public broadcastState = (): void => {
    this.sendEvent('state', this.getSnapshot());
  };

  public broadcastCustomSearches = (): void => {
    this.sendEvent('customSearches', {
      searches: this.deps.customSearchRepo.listRecent(100),
      deliveries: this.deps.customSearchRepo.listRecentDeliveries(50),
      stats: this.deps.customSearchRepo.getStats(),
    });
  };

  private setupMiddlewareAndRoutes(): void {
    this.app.use(express.json({ limit: '2mb' }));

    // SSE em tempo real para o Painel Web
    this.app.get('/api/events', (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      this.sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`);

      req.on('close', () => {
        this.sseClients.delete(res);
      });
    });

    this.app.use(
      '/api',
      buildApiRouter({
        ...this.deps,
        broadcastState: this.broadcastState,
        broadcastCustomSearches: this.broadcastCustomSearches,
      }),
    );

    const publicDir = path.resolve(__dirname, '../../public');
    this.app.use(express.static(publicDir));

    this.app.get('/', (_req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  private wireRealtimeEvents(): void {
    this.deps.whatsapp.on('status', this.broadcastState);
    this.deps.mlSession.on('status', this.broadcastState);
    this.deps.queue.on('updated', this.broadcastState);
    this.deps.processor.on('offerUpdated', () => {
      this.broadcastState();
      this.sendEvent('offers', {
        offers: attachLiveQueueScores(
          this.deps.offersRepo.listRecent(50),
          this.deps.queue,
        ),
        stats: this.deps.offersRepo.getStatsToday(),
      });
    });
    this.deps.processor.on('pausedBySession', this.broadcastState);

    const onCustomSearchUpdated = () => {
      this.broadcastState();
      this.broadcastCustomSearches();
    };
    this.deps.searchMatcher.on('updated', onCustomSearchUpdated);
    this.deps.dmHandler.on('updated', onCustomSearchUpdated);

    logger.on('log', (entry: LogEntry) => {
      this.sendEvent('log', entry);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server = this.app.listen(this.deps.port, () => {
        logger.info(
          'web',
          `Painel Web disponível em http://localhost:${this.deps.port}`,
        );
        resolve();
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const res of this.sseClients) {
        res.write(': ping\n\n');
      }
    }, 25000);
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const res of this.sseClients) {
      res.end();
    }
    this.sseClients.clear();

    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server?.close(() => resolve());
      });
      this.server = null;
    }
  }
}
