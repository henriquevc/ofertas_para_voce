import { Router } from 'express';
import { z } from 'zod';
import type { GeminiClient } from '../ai/geminiClient.js';
import {
  DEFAULT_COUPON_TEMPLATE,
  DEFAULT_NON_MEMBER_REPLY,
  DEFAULT_TEMPLATE,
  type BotSettings,
} from '../config/defaults.js';
import type {
  CustomSearchRepository,
  CustomSearchStatus,
} from '../db/customSearchRepo.js';
import type { OffersRepository, OfferStatus } from '../db/offersRepo.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import type { MlSessionManager } from '../ml/sessionManager.js';
import { MlCouponTester } from '../ml/couponTester.js';
import { resolveAndSanitizeMlUrl } from '../ml/urlUtils.js';
import { parseOfferMessage } from '../parser/offerParser.js';
import {
  renderCouponTemplate,
  renderOfferTemplate,
} from '../parser/templateRenderer.js';
import type { OfferProcessor } from '../pipeline/offerProcessor.js';
import type { DispatchQueue } from '../queue/dispatchQueue.js';
import type { ShopeeLinkGenerator } from '../shopee/linkGenerator.js';
import { logger } from '../utils/logger.js';
import type { BaileysClient } from '../whatsapp/baileysClient.js';

export interface WebRouteDeps {
  settingsRepo: SettingsRepository;
  offersRepo: OffersRepository;
  customSearchRepo: CustomSearchRepository;
  gemini: GeminiClient;
  whatsapp: BaileysClient;
  mlSession: MlSessionManager;
  shopeeGenerator: ShopeeLinkGenerator;
  queue: DispatchQueue;
  processor: OfferProcessor;
  broadcastState: () => void;
  broadcastCustomSearches: () => void;
}

export function sanitizeSettingsForClient(settings: BotSettings) {
  const key = (settings.geminiApiKey || '').trim();
  const masked =
    key.length >= 10 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key ? '****' : '';

  const shopeeSec = (settings.shopeeSecret || '').trim();
  const shopeeMasked =
    shopeeSec.length >= 10
      ? `${shopeeSec.slice(0, 4)}...${shopeeSec.slice(-4)}`
      : shopeeSec
        ? '****'
        : '';

  return {
    ...settings,
    geminiApiKey: '',
    hasGeminiApiKey: Boolean(key),
    geminiApiKeyMasked: masked,
    shopeeSecret: '',
    hasShopeeSecret: Boolean(shopeeSec),
    shopeeSecretMasked: shopeeMasked,
  };
}

const updateSettingsSchema = z.object({
  sourceGroups: z.array(z.string()).optional(),
  customSearchSourceGroups: z.array(z.string()).optional(),
  destinationGroup: z.string().optional(),
  adminPhone: z.string().optional(),
  template: z.string().optional(),
  couponTemplate: z.string().optional(),
  isPaused: z.boolean().optional(),
  dedupHours: z.coerce.number().int().min(1).max(720).optional(),
  minDelayMs: z.coerce.number().int().min(1000).max(300000).optional(),
  maxDelayMs: z.coerce.number().int().min(1000).max(600000).optional(),
  queueStrategy: z.enum(['SMART', 'LIFO', 'FIFO']).optional(),
  maxQueueAgeMinutes: z.coerce.number().int().min(0).max(180).optional(),
  mlTag: z.string().max(100).optional(),
  preferCleanMlImage: z.boolean().optional(),
  shopeeEnabled: z.boolean().optional(),
  shopeeAffiliateId: z.string().max(100).optional(),
  shopeeAppId: z.string().max(100).optional(),
  shopeeSecret: z.string().max(200).optional(),
  clearShopeeSecret: z.boolean().optional(),
  shopeeSubId: z.string().max(120).optional(),
  customSearchEnabled: z.boolean().optional(),
  geminiApiKey: z.string().max(200).optional(),
  clearGeminiApiKey: z.boolean().optional(),
  geminiModel: z.string().min(1).max(80).optional(),
  maxSearchesPerUser: z.coerce.number().int().min(1).max(10).optional(),
  searchExpirationDays: z.coerce.number().int().min(1).max(365).optional(),
  maxDmTurnsPerDay: z.coerce.number().int().min(3).max(100).optional(),
  maxOffersPerUserPerDay: z.coerce.number().int().min(1).max(50).optional(),
  recentLookbackMinutes: z.coerce.number().int().min(0).max(180).optional(),
  nonMemberReplyText: z.string().max(500).optional(),
});

const manualSendSchema = z.object({
  url: z.string().url('Informe uma URL válida começando com http:// ou https://'),
  title: z.string().max(300).optional().nullable(),
  originalPrice: z.union([z.coerce.number().positive(), z.literal(''), z.null()]).optional(),
  currentPrice: z.union([z.coerce.number().positive(), z.literal(''), z.null()]).optional(),
  installments: z.string().max(120).optional().nullable(),
  coupon: z.string().max(120).optional().nullable(),
  notes: z.string().max(200).optional().nullable(),
  imageUrl: z.string().max(2000).optional().nullable(),
  convertIfMl: z.boolean().optional().default(true),
});

export function buildApiRouter(deps: WebRouteDeps): Router {
  const router = Router();

  router.get('/status', (_req, res) => {
    const rawSettings = deps.settingsRepo.getAll();
    res.json({
      whatsapp: deps.whatsapp.getStatus(),
      mlSession: deps.mlSession.getStatus(),
      shopee: deps.shopeeGenerator.getStatus(rawSettings),
      queue: deps.queue.getStatus(),
      settings: sanitizeSettingsForClient(rawSettings),
      stats: deps.offersRepo.getStatsToday(),
      customSearchStats: deps.customSearchRepo.getStats(),
      defaultTemplate: DEFAULT_TEMPLATE,
      defaultCouponTemplate: DEFAULT_COUPON_TEMPLATE,
      defaultNonMemberReply: DEFAULT_NON_MEMBER_REPLY,
    });
  });

  router.get('/groups', async (_req, res) => {
    try {
      const groups = await deps.whatsapp.listGroups();
      res.json({ groups });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao listar grupos',
      });
    }
  });

  router.get('/settings', (_req, res) => {
    res.json({
      settings: sanitizeSettingsForClient(deps.settingsRepo.getAll()),
      defaultTemplate: DEFAULT_TEMPLATE,
    });
  });

  router.put('/settings', (req, res) => {
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Configurações inválidas',
        details: parsed.error.flatten(),
      });
      return;
    }

    const {
      clearGeminiApiKey,
      geminiApiKey,
      clearShopeeSecret,
      shopeeSecret,
      ...rest
    } = parsed.data;
    const patch: Partial<BotSettings> = { ...rest };
    if (clearGeminiApiKey) {
      patch.geminiApiKey = '';
    } else if (typeof geminiApiKey === 'string' && geminiApiKey.trim()) {
      patch.geminiApiKey = geminiApiKey.trim();
    }

    if (clearShopeeSecret) {
      patch.shopeeSecret = '';
    } else if (typeof shopeeSecret === 'string' && shopeeSecret.trim()) {
      patch.shopeeSecret = shopeeSecret.trim();
    }

    const updated = deps.settingsRepo.update(patch);

    if (parsed.data.isPaused === true) {
      deps.queue.pause();
    } else if (parsed.data.isPaused === false) {
      deps.queue.resume();
    }

    deps.broadcastState();
    res.json({
      settings: sanitizeSettingsForClient(updated),
      shopee: deps.shopeeGenerator.getStatus(updated),
    });
  });

  router.post('/template/preview', (req, res) => {
    const settings = deps.settingsRepo.getAll();
    const template =
      typeof req.body?.template === 'string'
        ? req.body.template
        : settings.template;
    const couponTemplate =
      typeof req.body?.couponTemplate === 'string'
        ? req.body.couponTemplate
        : settings.couponTemplate;
    const sampleText =
      typeof req.body?.sampleText === 'string' ? req.body.sampleText : '';

    const parsed = parseOfferMessage(sampleText);
    const isShopeeSample = /\bshopee\b|shope\.ee|shp\.ee/i.test(sampleText);
    const sampleLink = isShopeeSample
      ? 'https://s.shopee.com.br/EXEMPLO123'
      : 'https://meli.la/EXEMPLO123';
    const sampleStore = isShopeeSample ? 'shopee' : 'ml';
    const rendered = parsed.isCouponAnnouncement
      ? renderCouponTemplate(couponTemplate, {
          ...parsed,
          link: sampleLink,
          store: sampleStore,
        })
      : renderOfferTemplate(template, {
          ...parsed,
          link: sampleLink,
          store: sampleStore,
        });

    res.json({ parsed, rendered });
  });

  router.post('/ml/login', (_req, res) => {
    const status = deps.mlSession.getStatus();
    if (status.state === 'LOGIN_IN_PROGRESS') {
      res.status(409).json({
        error: 'Já existe uma janela de login aberta. Conclua o login no navegador.',
      });
      return;
    }

    // Inicia login em segundo plano e notifica progresso via SSE
    void deps.mlSession.launchInteractiveLogin().catch((err) => {
      logger.error('web', 'Falha no login interativo ML', {
        error: err instanceof Error ? err.message : String(err),
      });
    });

    res.json({
      ok: true,
      message:
        'Janela do navegador sendo aberta. Faça login manualmente no Link Builder do Mercado Livre.',
    });
  });

  router.post('/ml/cookies', (req, res) => {
    const rawCookies =
      typeof req.body?.cookies === 'string' ? req.body.cookies : '';
    try {
      const status = deps.mlSession.importCookies(rawCookies);
      deps.broadcastState();
      res.json({ ok: true, mlSession: status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Cookies inválidos',
      });
    }
  });

  router.post('/ml/test', async (req, res) => {
    const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    if (!input) {
      res.status(400).json({
        error: 'Informe um link ou mensagem do Mercado Livre ou da Shopee.',
      });
      return;
    }

    try {
      const result = await deps.processor.testConversion(input);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Erro ao testar conversão',
      });
    }
  });

  router.post('/shopee/test-connection', async (req, res) => {
    const saved = deps.settingsRepo.getAll();
    const affiliateId =
      typeof req.body?.shopeeAffiliateId === 'string'
        ? req.body.shopeeAffiliateId.trim()
        : saved.shopeeAffiliateId;
    const appId =
      typeof req.body?.shopeeAppId === 'string'
        ? req.body.shopeeAppId.trim()
        : saved.shopeeAppId;
    const secret =
      typeof req.body?.shopeeSecret === 'string' && req.body.shopeeSecret.trim()
        ? req.body.shopeeSecret.trim()
        : saved.shopeeSecret;
    const subId =
      typeof req.body?.shopeeSubId === 'string'
        ? req.body.shopeeSubId.trim()
        : saved.shopeeSubId;

    try {
      const result = await deps.shopeeGenerator.testConnection({
        shopeeAffiliateId: affiliateId,
        shopeeAppId: appId,
        shopeeSecret: secret,
        shopeeSubId: subId,
      });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao testar credenciais da Shopee',
      });
    }
  });

  router.post('/manual/fetch', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'Informe um link para buscar os dados.' });
      return;
    }

    try {
      const metadata = await deps.processor.fetchManualOfferMetadata(url);
      res.json({ ok: true, metadata });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Erro ao consultar link',
      });
    }
  });

  router.post('/manual/send', async (req, res) => {
    const parsed = manualSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Dados da oferta inválidos. Verifique a URL e os valores numéricos.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const d = parsed.data;
    const toNum = (v: number | '' | null | undefined): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;

    try {
      const result = await deps.processor.sendManualOffer({
        url: d.url,
        title: d.title || null,
        originalPrice: toNum(d.originalPrice),
        currentPrice: toNum(d.currentPrice),
        installments: d.installments || null,
        coupon: d.coupon || null,
        notes: d.notes || null,
        imageUrl: d.imageUrl ?? null,
        convertIfMl: d.convertIfMl,
      });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Erro ao enviar oferta manual',
      });
    }
  });

  router.post('/whatsapp/reconnect', async (_req, res) => {
    try {
      await deps.whatsapp.reconnect();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao reconectar WhatsApp',
      });
    }
  });

  router.post('/whatsapp/logout', async (_req, res) => {
    try {
      await deps.whatsapp.logout();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao desconectar WhatsApp',
      });
    }
  });

  router.get('/offers', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const statusParam =
      typeof req.query.status === 'string' && req.query.status !== 'ALL'
        ? (req.query.status as OfferStatus)
        : undefined;

    const offers = deps.offersRepo.listRecent(limit, statusParam);
    const stats = deps.offersRepo.getStatsToday();
    res.json({ offers, stats });
  });

  router.get('/logs', (_req, res) => {
    res.json({ logs: logger.getRecent(120) });
  });

  router.get('/custom-searches', (req, res) => {
    const statusParam =
      typeof req.query.status === 'string' && req.query.status !== 'ALL'
        ? (req.query.status as CustomSearchStatus)
        : undefined;
    const searches = deps.customSearchRepo.listRecent(100, statusParam);
    const deliveries = deps.customSearchRepo.listRecentDeliveries(50);
    const stats = deps.customSearchRepo.getStats();
    res.json({ searches, deliveries, stats });
  });

  router.delete('/custom-searches/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de busca inválido.' });
      return;
    }
    const updated = deps.customSearchRepo.updateSearchStatus(
      id,
      'DISABLED_BY_ADMIN',
    );
    if (!updated) {
      res.status(404).json({ error: 'Busca não encontrada.' });
      return;
    }
    deps.broadcastCustomSearches();
    deps.broadcastState();
    res.json({ ok: true });
  });

  router.post('/custom-searches/test-gemini', async (req, res) => {
    const settings = deps.settingsRepo.getAll();
    const apiKey =
      typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()
        ? req.body.apiKey.trim()
        : settings.geminiApiKey;
    const model =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim()
        : settings.geminiModel;

    if (!apiKey) {
      res.status(400).json({
        error: 'Informe uma chave da API do Google Gemini antes de testar.',
      });
      return;
    }

    try {
      const result = await deps.gemini.testConnection(apiKey, model);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao conectar no Gemini',
      });
    }
  });

  // =========================================================================
  // Endpoints públicos para a Landing Page (Testador de Cupons ML)
  // =========================================================================
  const publicRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const couponTester = new MlCouponTester(deps.mlSession);

  router.use('/public', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  router.get('/public/ml-coupons', (_req, res) => {
    const coupons = deps.offersRepo.listRecentMlCoupons(72, 12);
    res.json({ ok: true, coupons, queueDepth: couponTester.getQueueDepth() });
  });

  router.get('/public/ml-coupons/test', async (req, res) => {
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';

    const now = Date.now();
    const bucket = publicRateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      publicRateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 6) {
      res.status(429).json({
        error: 'Muitos testes em sequência. Aguarde 1 minuto e tente novamente.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !/(mercadolivre\.com|mercadolibre\.com|meli\.la)/i.test(rawUrl)) {
      res.status(400).json({
        error: 'Cole um link válido de produto do Mercado Livre.',
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const sendSse = (event: string, data: unknown) => {
      if (closed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      sendSse('stage', { message: 'Gerando seu link oficial e carregando cupons...' });
      const recentCoupons = deps.offersRepo.listRecentMlCoupons(72, 10);
      const extraRaw =
        typeof req.query.extra === 'string' ? req.query.extra.split(',') : [];
      const couponCodes = [
        ...recentCoupons.map((c) => c.code),
        ...extraRaw.map((c) => c.trim()).filter(Boolean),
      ];

      let productUrlForTest = rawUrl;
      try {
        const resolved = await resolveAndSanitizeMlUrl(rawUrl);
        if (resolved?.canonicalUrl) {
          productUrlForTest = resolved.canonicalUrl;
        }
      } catch {
        // segue com rawUrl se não conseguir resolver via HTTP
      }

      try {
        const converted = await deps.processor.testConversion(rawUrl);
        sendSse('product', {
          title: converted.parsed.title || 'Produto do Mercado Livre',
          price: converted.parsed.currentPrice ?? null,
          originalPrice: converted.parsed.originalPrice ?? null,
          affiliateUrl: converted.affiliateUrl,
        });
      } catch {
        sendSse('product', {
          title: 'Produto do Mercado Livre',
          price: null,
          originalPrice: null,
          affiliateUrl: rawUrl,
        });
      }

      await couponTester.runTest(productUrlForTest, couponCodes, (ev) => {
        sendSse(ev.type, ev);
      });
    } catch (err) {
      sendSse('error', {
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao testar cupons automaticamente.',
      });
    } finally {
      if (!closed) {
        res.end();
      }
    }
  });

  router.post('/public/ml-coupons', async (req, res) => {
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';

    const now = Date.now();
    const bucket = publicRateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      publicRateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 12) {
      res.status(429).json({
        error: 'Muitas consultas em sequência. Aguarde alguns segundos e tente novamente.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl || !/(mercadolivre\.com|mercadolibre\.com|meli\.la)/i.test(rawUrl)) {
      res.status(400).json({
        error: 'Cole um link válido de produto do Mercado Livre (ex: mercadolivre.com.br/...).',
      });
      return;
    }

    const coupons = deps.offersRepo.listRecentMlCoupons(72, 12);

    try {
      const converted = await deps.processor.testConversion(rawUrl);
      res.json({
        ok: true,
        product: {
          title: converted.parsed.title || 'Produto do Mercado Livre',
          price: converted.parsed.currentPrice ?? null,
          originalPrice: converted.parsed.originalPrice ?? null,
          affiliateUrl: converted.affiliateUrl,
        },
        coupons,
      });
    } catch (err) {
      logger.warn('web', 'Falha na conversão pública de cupom ML', {
        err: err instanceof Error ? err.message : String(err),
      });
      res.status(503).json({
        error:
          'Não foi possível gerar o link agora, mas você pode testar os cupons ativos abaixo.',
        coupons,
      });
    }
  });

  return router;
}
