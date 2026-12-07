import { DEFAULT_SETTINGS, type BotSettings } from '../config/defaults.js';
import type { AppDatabase } from './database.js';

export interface ShopeeEnvDefaults {
  affiliateId?: string;
  appId?: string;
  secret?: string;
  subId?: string;
}

export class SettingsRepository {
  constructor(
    private readonly database: AppDatabase,
    private readonly defaultAdminPhone = '',
    private readonly defaultGeminiApiKey = '',
    private readonly defaultGeminiModel = DEFAULT_SETTINGS.geminiModel,
    private readonly defaultShopee: ShopeeEnvDefaults = {},
  ) {}

  getAll(): BotSettings {
    const rows = this.database.db
      .prepare('SELECT key, value FROM settings')
      .all() as Array<{ key: string; value: string }>;

    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }

    const parseJson = <T>(key: string, fallback: T): T => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };

    const minDelayMs = Math.max(
      1000,
      Number(parseJson('minDelayMs', DEFAULT_SETTINGS.minDelayMs)) || DEFAULT_SETTINGS.minDelayMs,
    );
    const maxDelayMs = Math.max(
      minDelayMs,
      Number(parseJson('maxDelayMs', DEFAULT_SETTINGS.maxDelayMs)) || DEFAULT_SETTINGS.maxDelayMs,
    );

    const storedGeminiKey = parseJson<string>('geminiApiKey', '').trim();
    const storedGeminiModel = parseJson<string>('geminiModel', '').trim();
    const storedShopeeAffiliateId = parseJson<string>('shopeeAffiliateId', '').trim();
    const storedShopeeAppId = parseJson<string>('shopeeAppId', '').trim();
    const storedShopeeSecret = parseJson<string>('shopeeSecret', '').trim();
    const storedShopeeSubId = parseJson<string>('shopeeSubId', '').trim();

    const effectiveShopeeAffiliateId =
      storedShopeeAffiliateId || (this.defaultShopee.affiliateId || '').trim();
    const effectiveShopeeAppId =
      storedShopeeAppId || (this.defaultShopee.appId || '').trim();
    const effectiveShopeeSecret =
      storedShopeeSecret || (this.defaultShopee.secret || '').trim();
    const effectiveShopeeSubId =
      storedShopeeSubId || (this.defaultShopee.subId || '').trim();
    const hasEnvShopeeCreds = Boolean(
      (this.defaultShopee.appId && this.defaultShopee.secret) ||
        this.defaultShopee.affiliateId,
    );

    const rawQueueStrategy = parseJson<string>(
      'queueStrategy',
      DEFAULT_SETTINGS.queueStrategy,
    );
    const queueStrategy: BotSettings['queueStrategy'] =
      rawQueueStrategy === 'LIFO' || rawQueueStrategy === 'FIFO'
        ? rawQueueStrategy
        : 'SMART';
    const maxQueueAgeMinutes = Math.max(
      0,
      Math.min(
        180,
        Math.round(
          Number(
            parseJson('maxQueueAgeMinutes', DEFAULT_SETTINGS.maxQueueAgeMinutes),
          ),
        ),
      ),
    );

    return {
      sourceGroups: parseJson<string[]>('sourceGroups', DEFAULT_SETTINGS.sourceGroups),
      customSearchSourceGroups: parseJson<string[]>(
        'customSearchSourceGroups',
        DEFAULT_SETTINGS.customSearchSourceGroups,
      ),
      destinationGroup: parseJson<string>('destinationGroup', DEFAULT_SETTINGS.destinationGroup),
      adminPhone: parseJson<string>('adminPhone', this.defaultAdminPhone || DEFAULT_SETTINGS.adminPhone),
      template: parseJson<string>('template', DEFAULT_SETTINGS.template),
      couponTemplate: parseJson<string>(
        'couponTemplate',
        DEFAULT_SETTINGS.couponTemplate,
      ),
      isPaused: parseJson<boolean>('isPaused', DEFAULT_SETTINGS.isPaused),
      dedupHours: Math.max(
        1,
        Number(parseJson('dedupHours', DEFAULT_SETTINGS.dedupHours)) || DEFAULT_SETTINGS.dedupHours,
      ),
      minDelayMs,
      maxDelayMs,
      queueStrategy,
      maxQueueAgeMinutes: Number.isFinite(maxQueueAgeMinutes)
        ? maxQueueAgeMinutes
        : DEFAULT_SETTINGS.maxQueueAgeMinutes,
      mlTag: parseJson<string>('mlTag', DEFAULT_SETTINGS.mlTag),
      preferCleanMlImage: parseJson<boolean>(
        'preferCleanMlImage',
        DEFAULT_SETTINGS.preferCleanMlImage,
      ),
      shopeeEnabled: parseJson<boolean>(
        'shopeeEnabled',
        hasEnvShopeeCreds || DEFAULT_SETTINGS.shopeeEnabled,
      ),
      shopeeAffiliateId: effectiveShopeeAffiliateId,
      shopeeAppId: effectiveShopeeAppId,
      shopeeSecret: effectiveShopeeSecret,
      shopeeSubId: effectiveShopeeSubId,
      customSearchEnabled: parseJson<boolean>(
        'customSearchEnabled',
        DEFAULT_SETTINGS.customSearchEnabled,
      ),
      geminiApiKey: storedGeminiKey || this.defaultGeminiApiKey,
      geminiModel: storedGeminiModel || this.defaultGeminiModel || DEFAULT_SETTINGS.geminiModel,
      maxSearchesPerUser: Math.max(
        1,
        Math.min(
          10,
          Math.round(
            Number(parseJson('maxSearchesPerUser', DEFAULT_SETTINGS.maxSearchesPerUser)) ||
              DEFAULT_SETTINGS.maxSearchesPerUser,
          ),
        ),
      ),
      searchExpirationDays: Math.max(
        1,
        Math.min(
          365,
          Math.round(
            Number(parseJson('searchExpirationDays', DEFAULT_SETTINGS.searchExpirationDays)) ||
              DEFAULT_SETTINGS.searchExpirationDays,
          ),
        ),
      ),
      maxDmTurnsPerDay: Math.max(
        3,
        Math.min(
          100,
          Math.round(
            Number(parseJson('maxDmTurnsPerDay', DEFAULT_SETTINGS.maxDmTurnsPerDay)) ||
              DEFAULT_SETTINGS.maxDmTurnsPerDay,
          ),
        ),
      ),
      maxOffersPerUserPerDay: Math.max(
        1,
        Math.min(
          50,
          Math.round(
            Number(parseJson('maxOffersPerUserPerDay', DEFAULT_SETTINGS.maxOffersPerUserPerDay)) ||
              DEFAULT_SETTINGS.maxOffersPerUserPerDay,
          ),
        ),
      ),
      recentLookbackMinutes: Math.max(
        0,
        Math.min(
          180,
          Math.round(
            Number(parseJson('recentLookbackMinutes', DEFAULT_SETTINGS.recentLookbackMinutes)),
          ),
        ),
      ),
      nonMemberReplyText:
        parseJson<string>('nonMemberReplyText', DEFAULT_SETTINGS.nonMemberReplyText) ||
        DEFAULT_SETTINGS.nonMemberReplyText,
    };
  }

  update(patch: Partial<BotSettings>): BotSettings {
    const current = this.getAll();
    const merged: BotSettings = {
      ...current,
      ...patch,
    };

    // Normaliza campos críticos
    merged.adminPhone = (merged.adminPhone || '').replace(/\D/g, '');
    merged.sourceGroups = Array.from(new Set(merged.sourceGroups.filter(Boolean)));
    merged.customSearchSourceGroups = Array.from(
      new Set((merged.customSearchSourceGroups || []).filter(Boolean)),
    );
    merged.dedupHours = Math.max(1, Math.min(720, Math.round(merged.dedupHours)));
    merged.minDelayMs = Math.max(1000, Math.round(merged.minDelayMs));
    merged.maxDelayMs = Math.max(merged.minDelayMs, Math.round(merged.maxDelayMs));
    merged.queueStrategy =
      merged.queueStrategy === 'LIFO' || merged.queueStrategy === 'FIFO'
        ? merged.queueStrategy
        : 'SMART';
    merged.maxQueueAgeMinutes = Math.max(
      0,
      Math.min(
        180,
        Math.round(
          Number.isFinite(merged.maxQueueAgeMinutes)
            ? merged.maxQueueAgeMinutes
            : DEFAULT_SETTINGS.maxQueueAgeMinutes,
        ),
      ),
    );
    merged.mlTag = (merged.mlTag || '').trim();
    merged.shopeeEnabled = Boolean(merged.shopeeEnabled);
    merged.shopeeAffiliateId = (merged.shopeeAffiliateId || '').trim();
    merged.shopeeAppId = (merged.shopeeAppId || '').trim();
    merged.shopeeSecret = (merged.shopeeSecret || '').trim();
    merged.shopeeSubId = (merged.shopeeSubId || '').trim();
    merged.geminiApiKey = (merged.geminiApiKey || '').trim();
    merged.geminiModel = (merged.geminiModel || DEFAULT_SETTINGS.geminiModel).trim();
    merged.maxSearchesPerUser = Math.max(
      1,
      Math.min(10, Math.round(merged.maxSearchesPerUser || DEFAULT_SETTINGS.maxSearchesPerUser)),
    );
    merged.searchExpirationDays = Math.max(
      1,
      Math.min(
        365,
        Math.round(merged.searchExpirationDays || DEFAULT_SETTINGS.searchExpirationDays),
      ),
    );
    merged.maxDmTurnsPerDay = Math.max(
      3,
      Math.min(100, Math.round(merged.maxDmTurnsPerDay || DEFAULT_SETTINGS.maxDmTurnsPerDay)),
    );
    merged.maxOffersPerUserPerDay = Math.max(
      1,
      Math.min(
        50,
        Math.round(
          merged.maxOffersPerUserPerDay || DEFAULT_SETTINGS.maxOffersPerUserPerDay,
        ),
      ),
    );
    merged.recentLookbackMinutes = Math.max(
      0,
      Math.min(
        180,
        Math.round(
          Number.isFinite(merged.recentLookbackMinutes)
            ? merged.recentLookbackMinutes
            : DEFAULT_SETTINGS.recentLookbackMinutes,
        ),
      ),
    );
    merged.nonMemberReplyText =
      (merged.nonMemberReplyText || '').trim() || DEFAULT_SETTINGS.nonMemberReplyText;

    const now = Date.now();
    const stmt = this.database.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `);

    for (const [key, value] of Object.entries(merged)) {
      stmt.run(key, JSON.stringify(value), now);
    }

    return merged;
  }
}
