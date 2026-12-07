import type { AppDatabase } from './database.js';

export type SearchType = 'product' | 'category';

export type CustomSearchStatus =
  | 'ACTIVE'
  | 'REPLACED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'DISABLED_BY_ADMIN';

export interface SearchCriteria {
  item: string;
  category: string;
  attributes: string[];
  brand: string | null;
  maxPrice: number | null;
  keywords: string[];
  excludeKeywords: string[];
  notes: string | null;
}

export interface CustomSearchRecord {
  id: number;
  user_jid: string;
  user_key: string;
  user_name: string | null;
  query_label: string;
  search_type: SearchType;
  criteria_json: string;
  criteria: SearchCriteria;
  status: CustomSearchStatus;
  match_count: number;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

export type DmSessionState =
  | 'IDLE'
  | 'CLARIFYING'
  | 'AWAITING_CONFIRMATION'
  | 'AWAITING_REPLACE_CONFIRMATION';

export interface DmConversationTurn {
  role: 'user' | 'model';
  text: string;
}

export interface SearchDraft {
  queryLabel: string;
  searchType: SearchType;
  criteria: SearchCriteria;
}

export interface DmSessionRecord {
  user_key: string;
  user_jid: string;
  user_name: string | null;
  state: DmSessionState;
  draft: SearchDraft | null;
  history: DmConversationTurn[];
  turns_today: number;
  turns_day: string;
  off_topic_strikes: number;
  cooldown_until: number;
  last_message_at: number;
  non_member_notified_at: number;
  updated_at: number;
}

export type DeliveryStatus = 'QUEUED' | 'SENT' | 'ERROR';

export interface CustomSearchDeliveryRecord {
  id: number;
  search_id: number;
  user_key: string;
  user_jid: string;
  offer_dedup_key: string;
  offer_title: string | null;
  offer_price: number | null;
  offer_url: string | null;
  source_store: string | null;
  match_reason: string | null;
  status: DeliveryStatus;
  error_reason: string | null;
  created_at: number;
  query_label?: string | null;
  user_name?: string | null;
}

export interface RecentPoolOfferRecord {
  id: number;
  dedup_key: string;
  source_group_jid: string;
  source_group_name: string | null;
  is_ml: number;
  store_host: string;
  original_url: string;
  canonical_url: string | null;
  affiliate_url: string | null;
  title: string | null;
  original_price: number | null;
  price: number | null;
  installments: string | null;
  coupon: string | null;
  notes: string | null;
  is_coupon_post: number;
  image_url: string | null;
  raw_message: string;
  created_at: number;
}

export interface NewRecentPoolOfferInput {
  dedupKey: string;
  sourceGroupJid: string;
  sourceGroupName?: string | null;
  isMl: boolean;
  storeHost: string;
  originalUrl: string;
  canonicalUrl?: string | null;
  affiliateUrl?: string | null;
  title?: string | null;
  originalPrice?: number | null;
  price?: number | null;
  installments?: string | null;
  coupon?: string | null;
  notes?: string | null;
  isCouponPost?: boolean;
  imageUrl?: string | null;
  rawMessage: string;
  createdAt?: number;
}

export interface CustomSearchStats {
  activeSearches: number;
  uniqueUsers: number;
  sentToday: number;
  queuedToday: number;
  errorToday: number;
  totalMatchesAllTime: number;
}

/**
 * Normaliza o identificador de usuário para deduplicação e limite por número.
 * Tolera LIDs e variação do 9º dígito brasileiro em números @s.whatsapp.net.
 */
export function canonicalUserKey(jidOrPhone: string): string {
  const trimmed = (jidOrPhone || '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.endsWith('@lid')) {
    const left = trimmed.split('@')[0].split(':')[0];
    return `lid:${left}`;
  }
  const digits = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!digits) return trimmed;
  if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') {
    return digits.slice(0, 4) + digits.slice(5);
  }
  return digits;
}

export function getDayStamp(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseCriteria(raw: string): SearchCriteria {
  try {
    const obj = JSON.parse(raw) as Partial<SearchCriteria>;
    return {
      item: typeof obj.item === 'string' ? obj.item : '',
      category: typeof obj.category === 'string' ? obj.category : '',
      attributes: Array.isArray(obj.attributes)
        ? obj.attributes.filter((x): x is string => typeof x === 'string')
        : [],
      brand: typeof obj.brand === 'string' && obj.brand.trim() ? obj.brand.trim() : null,
      maxPrice:
        typeof obj.maxPrice === 'number' && Number.isFinite(obj.maxPrice) && obj.maxPrice > 0
          ? obj.maxPrice
          : null,
      keywords: Array.isArray(obj.keywords)
        ? obj.keywords.filter((x): x is string => typeof x === 'string')
        : [],
      excludeKeywords: Array.isArray(obj.excludeKeywords)
        ? obj.excludeKeywords.filter((x): x is string => typeof x === 'string')
        : [],
      notes: typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : null,
    };
  } catch {
    return {
      item: '',
      category: '',
      attributes: [],
      brand: null,
      maxPrice: null,
      keywords: [],
      excludeKeywords: [],
      notes: null,
    };
  }
}

function mapSearchRow(row: Record<string, unknown>): CustomSearchRecord {
  const criteriaJson = String(row.criteria_json || '{}');
  return {
    id: Number(row.id),
    user_jid: String(row.user_jid),
    user_key: String(row.user_key),
    user_name: row.user_name ? String(row.user_name) : null,
    query_label: String(row.query_label),
    search_type: (row.search_type === 'category' ? 'category' : 'product') as SearchType,
    criteria_json: criteriaJson,
    criteria: parseCriteria(criteriaJson),
    status: String(row.status) as CustomSearchStatus,
    match_count: Number(row.match_count || 0),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    expires_at: Number(row.expires_at),
  };
}

export class CustomSearchRepository {
  constructor(private readonly database: AppDatabase) {}

  createSearch(input: {
    userJid: string;
    userKey: string;
    userName?: string | null;
    queryLabel: string;
    searchType: SearchType;
    criteria: SearchCriteria;
    expirationDays: number;
    now?: number;
  }): CustomSearchRecord {
    const now = input.now ?? Date.now();
    const expiresAt = now + Math.max(1, input.expirationDays) * 24 * 60 * 60 * 1000;
    const criteriaJson = JSON.stringify(input.criteria);

    const res = this.database.db
      .prepare(`
        INSERT INTO custom_searches (
          user_jid, user_key, user_name, query_label, search_type,
          criteria_json, status, match_count, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?, ?, ?)
      `)
      .run(
        input.userJid,
        input.userKey,
        input.userName ?? null,
        input.queryLabel.trim(),
        input.searchType,
        criteriaJson,
        now,
        now,
        expiresAt,
      );

    return this.getSearchById(Number(res.lastInsertRowid))!;
  }

  getSearchById(id: number): CustomSearchRecord | null {
    const row = this.database.db
      .prepare('SELECT * FROM custom_searches WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapSearchRow(row) : null;
  }

  listActiveByUser(userKey: string, now = Date.now()): CustomSearchRecord[] {
    const rows = this.database.db
      .prepare(`
        SELECT * FROM custom_searches
        WHERE user_key = ?
          AND status = 'ACTIVE'
          AND expires_at > ?
        ORDER BY created_at DESC
      `)
      .all(userKey, now) as Array<Record<string, unknown>>;
    return rows.map(mapSearchRow);
  }

  listAllActive(now = Date.now()): CustomSearchRecord[] {
    const rows = this.database.db
      .prepare(`
        SELECT * FROM custom_searches
        WHERE status = 'ACTIVE'
          AND expires_at > ?
        ORDER BY created_at DESC
      `)
      .all(now) as Array<Record<string, unknown>>;
    return rows.map(mapSearchRow);
  }

  listRecent(limit = 100, statusFilter?: CustomSearchStatus): CustomSearchRecord[] {
    if (statusFilter) {
      const rows = this.database.db
        .prepare(`
          SELECT * FROM custom_searches
          WHERE status = ?
          ORDER BY updated_at DESC
          LIMIT ?
        `)
        .all(statusFilter, limit) as Array<Record<string, unknown>>;
      return rows.map(mapSearchRow);
    }

    const rows = this.database.db
      .prepare(`
        SELECT * FROM custom_searches
        ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, updated_at DESC
        LIMIT ?
      `)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(mapSearchRow);
  }

  updateSearchStatus(
    id: number,
    status: CustomSearchStatus,
    now = Date.now(),
  ): boolean {
    const res = this.database.db
      .prepare(`
        UPDATE custom_searches
        SET status = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(status, now, id);
    return Number(res.changes || 0) > 0;
  }

  replaceUserActiveSearches(
    userKey: string,
    newStatus: 'REPLACED' | 'CANCELLED' = 'REPLACED',
    now = Date.now(),
  ): number {
    const res = this.database.db
      .prepare(`
        UPDATE custom_searches
        SET status = ?, updated_at = ?
        WHERE user_key = ? AND status = 'ACTIVE'
      `)
      .run(newStatus, now, userKey);
    return Number(res.changes || 0);
  }

  incrementMatchCount(searchId: number, now = Date.now()): void {
    this.database.db
      .prepare(`
        UPDATE custom_searches
        SET match_count = match_count + 1, updated_at = ?
        WHERE id = ?
      `)
      .run(now, searchId);
  }

  findExpiredActive(now = Date.now()): CustomSearchRecord[] {
    const rows = this.database.db
      .prepare(`
        SELECT * FROM custom_searches
        WHERE status = 'ACTIVE' AND expires_at <= ?
        ORDER BY expires_at ASC
      `)
      .all(now) as Array<Record<string, unknown>>;
    return rows.map(mapSearchRow);
  }

  // ---------- DM SESSIONS ----------

  getOrCreateSession(
    userKey: string,
    userJid: string,
    userName?: string | null,
    now = Date.now(),
  ): DmSessionRecord {
    const today = getDayStamp(now);
    const row = this.database.db
      .prepare('SELECT * FROM custom_search_sessions WHERE user_key = ?')
      .get(userKey) as Record<string, unknown> | undefined;

    if (!row) {
      const fresh: DmSessionRecord = {
        user_key: userKey,
        user_jid: userJid,
        user_name: userName ?? null,
        state: 'IDLE',
        draft: null,
        history: [],
        turns_today: 0,
        turns_day: today,
        off_topic_strikes: 0,
        cooldown_until: 0,
        last_message_at: 0,
        non_member_notified_at: 0,
        updated_at: now,
      };
      this.saveSession(fresh);
      return fresh;
    }

    const storedDay = String(row.turns_day || today);
    const sameDay = storedDay === today;

    let draft: SearchDraft | null = null;
    if (row.draft_json) {
      try {
        draft = JSON.parse(String(row.draft_json)) as SearchDraft;
      } catch {
        draft = null;
      }
    }

    let history: DmConversationTurn[] = [];
    if (row.history_json) {
      try {
        const parsed = JSON.parse(String(row.history_json));
        if (Array.isArray(parsed)) {
          history = parsed.slice(-6) as DmConversationTurn[];
        }
      } catch {
        history = [];
      }
    }

    return {
      user_key: String(row.user_key),
      user_jid: userJid || String(row.user_jid),
      user_name: userName ?? (row.user_name ? String(row.user_name) : null),
      state: String(row.state || 'IDLE') as DmSessionState,
      draft,
      history,
      turns_today: sameDay ? Number(row.turns_today || 0) : 0,
      turns_day: today,
      off_topic_strikes: Number(row.off_topic_strikes || 0),
      cooldown_until: Number(row.cooldown_until || 0),
      last_message_at: Number(row.last_message_at || 0),
      non_member_notified_at: Number(row.non_member_notified_at || 0),
      updated_at: Number(row.updated_at || now),
    };
  }

  saveSession(session: DmSessionRecord): void {
    const trimmedHistory = session.history.slice(-6);
    this.database.db
      .prepare(`
        INSERT INTO custom_search_sessions (
          user_key, user_jid, user_name, state, draft_json, history_json,
          turns_today, turns_day, off_topic_strikes, cooldown_until,
          last_message_at, non_member_notified_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_key) DO UPDATE SET
          user_jid = excluded.user_jid,
          user_name = COALESCE(excluded.user_name, custom_search_sessions.user_name),
          state = excluded.state,
          draft_json = excluded.draft_json,
          history_json = excluded.history_json,
          turns_today = excluded.turns_today,
          turns_day = excluded.turns_day,
          off_topic_strikes = excluded.off_topic_strikes,
          cooldown_until = excluded.cooldown_until,
          last_message_at = excluded.last_message_at,
          non_member_notified_at = excluded.non_member_notified_at,
          updated_at = excluded.updated_at
      `)
      .run(
        session.user_key,
        session.user_jid,
        session.user_name,
        session.state,
        session.draft ? JSON.stringify(session.draft) : null,
        JSON.stringify(trimmedHistory),
        session.turns_today,
        session.turns_day,
        session.off_topic_strikes,
        session.cooldown_until,
        session.last_message_at,
        session.non_member_notified_at,
        session.updated_at,
      );
  }

  // ---------- DELIVERIES & PER-USER DEDUP ----------

  hasUserReceivedOffer(
    userKey: string,
    offerDedupKey: string,
    newPrice: number | null,
    windowHours: number,
    now = Date.now(),
  ): boolean {
    const cutoff = now - windowHours * 60 * 60 * 1000;
    const queuedCutoff = now - 15 * 60 * 1000;

    const previous = this.database.db
      .prepare(`
        SELECT offer_price
        FROM custom_search_deliveries
        WHERE user_key = ?
          AND offer_dedup_key = ?
          AND (
            (status = 'SENT' AND created_at >= ?)
            OR (status = 'QUEUED' AND created_at >= ?)
          )
        ORDER BY created_at DESC
        LIMIT 1
      `)
      .get(userKey, offerDedupKey, cutoff, queuedCutoff) as
      | { offer_price: number | null }
      | undefined;

    if (!previous) return false;

    // Libera em caso de queda real de preço
    if (
      newPrice !== null &&
      previous.offer_price !== null &&
      newPrice < previous.offer_price - 0.009
    ) {
      return false;
    }

    return true;
  }

  countUserDeliveriesToday(userKey: string, now = Date.now()): number {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);

    const row = this.database.db
      .prepare(`
        SELECT COUNT(*) as cnt
        FROM custom_search_deliveries
        WHERE user_key = ?
          AND status IN ('SENT', 'QUEUED')
          AND created_at >= ?
      `)
      .get(userKey, startOfDay.getTime()) as { cnt: number };

    return Number(row?.cnt || 0);
  }

  insertDelivery(input: {
    searchId: number;
    userKey: string;
    userJid: string;
    offerDedupKey: string;
    offerTitle?: string | null;
    offerPrice?: number | null;
    offerUrl?: string | null;
    sourceStore?: string | null;
    matchReason?: string | null;
    status: DeliveryStatus;
    errorReason?: string | null;
    createdAt?: number;
  }): number {
    const res = this.database.db
      .prepare(`
        INSERT INTO custom_search_deliveries (
          search_id, user_key, user_jid, offer_dedup_key,
          offer_title, offer_price, offer_url, source_store,
          match_reason, status, error_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.searchId,
        input.userKey,
        input.userJid,
        input.offerDedupKey,
        input.offerTitle ?? null,
        input.offerPrice ?? null,
        input.offerUrl ?? null,
        input.sourceStore ?? null,
        input.matchReason ?? null,
        input.status,
        input.errorReason ?? null,
        input.createdAt ?? Date.now(),
      );

    return Number(res.lastInsertRowid);
  }

  updateDeliveryStatus(
    id: number,
    status: DeliveryStatus,
    extra?: { offerUrl?: string | null; errorReason?: string | null },
  ): void {
    this.database.db
      .prepare(`
        UPDATE custom_search_deliveries
        SET status = ?,
            offer_url = COALESCE(?, offer_url),
            error_reason = ?
        WHERE id = ?
      `)
      .run(status, extra?.offerUrl ?? null, extra?.errorReason ?? null, id);
  }

  cleanupOrphanedQueuedDeliveries(): number {
    const res = this.database.db
      .prepare(`
        UPDATE custom_search_deliveries
        SET status = 'ERROR',
            error_reason = COALESCE(error_reason, 'Interrompido antes do disparo (reinício do servidor)')
        WHERE status = 'QUEUED'
      `)
      .run();
    return Number(res.changes || 0);
  }

  listRecentDeliveries(limit = 50): CustomSearchDeliveryRecord[] {
    return this.database.db
      .prepare(`
        SELECT d.*, s.query_label, s.user_name
        FROM custom_search_deliveries d
        LEFT JOIN custom_searches s ON s.id = d.search_id
        ORDER BY d.created_at DESC
        LIMIT ?
      `)
      .all(limit) as unknown as CustomSearchDeliveryRecord[];
  }

  getStats(now = Date.now()): CustomSearchStats {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);

    const activeRow = this.database.db
      .prepare(`
        SELECT COUNT(*) as cnt, COUNT(DISTINCT user_key) as users
        FROM custom_searches
        WHERE status = 'ACTIVE' AND expires_at > ?
      `)
      .get(now) as { cnt: number; users: number };

    const totalMatchesRow = this.database.db
      .prepare('SELECT COALESCE(SUM(match_count), 0) as total FROM custom_searches')
      .get() as { total: number };

    const deliveryRows = this.database.db
      .prepare(`
        SELECT status, COUNT(*) as cnt
        FROM custom_search_deliveries
        WHERE created_at >= ?
        GROUP BY status
      `)
      .all(startOfDay.getTime()) as Array<{ status: DeliveryStatus; cnt: number }>;

    let sentToday = 0;
    let queuedToday = 0;
    let errorToday = 0;

    for (const r of deliveryRows) {
      if (r.status === 'SENT') sentToday = Number(r.cnt);
      else if (r.status === 'QUEUED') queuedToday = Number(r.cnt);
      else if (r.status === 'ERROR') errorToday = Number(r.cnt);
    }

    return {
      activeSearches: Number(activeRow?.cnt || 0),
      uniqueUsers: Number(activeRow?.users || 0),
      sentToday,
      queuedToday,
      errorToday,
      totalMatchesAllTime: Number(totalMatchesRow?.total || 0),
    };
  }

  // ---------- RECENT OFFER POOL (30 MIN LOOKBACK) ----------

  /**
   * Registra uma oferta candidata no pool recente.
   * Retorna { inserted: false } se a mesma dedupKey já entrou nos últimos `dedupMinutes`
   * sem queda de preço (evita re-avaliar no Gemini ofertas duplicadas entre os 8 grupos).
   */
  recordRecentPoolOffer(
    input: NewRecentPoolOfferInput,
    dedupMinutes = 30,
  ): { record: RecentPoolOfferRecord; isNewOrPriceDrop: boolean } {
    const now = input.createdAt ?? Date.now();
    const cutoff = now - dedupMinutes * 60 * 1000;

    const existing = this.database.db
      .prepare(`
        SELECT * FROM recent_offer_pool
        WHERE dedup_key = ? AND created_at >= ?
        ORDER BY created_at DESC
        LIMIT 1
      `)
      .get(input.dedupKey, cutoff) as unknown as RecentPoolOfferRecord | undefined;

    if (existing) {
      const priceDropped =
        input.price !== null &&
        input.price !== undefined &&
        existing.price !== null &&
        input.price < existing.price - 0.009;

      if (!priceDropped) {
        // Se agora temos affiliate_url ou título melhor, atualiza silenciosamente sem re-disparar matching
        if (
          (input.affiliateUrl && !existing.affiliate_url) ||
          (input.imageUrl && !existing.image_url) ||
          (input.title && !existing.title)
        ) {
          this.database.db
            .prepare(`
              UPDATE recent_offer_pool
              SET affiliate_url = COALESCE(?, affiliate_url),
                  canonical_url = COALESCE(?, canonical_url),
                  image_url = COALESCE(?, image_url),
                  title = COALESCE(?, title)
              WHERE id = ?
            `)
            .run(
              input.affiliateUrl ?? null,
              input.canonicalUrl ?? null,
              input.imageUrl ?? null,
              input.title ?? null,
              existing.id,
            );
        }
        return { record: existing, isNewOrPriceDrop: false };
      }
    }

    const res = this.database.db
      .prepare(`
        INSERT INTO recent_offer_pool (
          dedup_key, source_group_jid, source_group_name, is_ml, store_host,
          original_url, canonical_url, affiliate_url, title, original_price,
          price, installments, coupon, notes, is_coupon_post, image_url,
          raw_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.dedupKey,
        input.sourceGroupJid,
        input.sourceGroupName ?? null,
        input.isMl ? 1 : 0,
        input.storeHost,
        input.originalUrl,
        input.canonicalUrl ?? null,
        input.affiliateUrl ?? null,
        input.title ?? null,
        input.originalPrice ?? null,
        input.price ?? null,
        input.installments ?? null,
        input.coupon ?? null,
        input.notes ?? null,
        input.isCouponPost ? 1 : 0,
        input.imageUrl ?? null,
        input.rawMessage,
        now,
      );

    const inserted = this.database.db
      .prepare('SELECT * FROM recent_offer_pool WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as RecentPoolOfferRecord;

    return { record: inserted, isNewOrPriceDrop: true };
  }

  updateRecentPoolOfferAffiliate(
    id: number,
    data: {
      canonicalUrl?: string | null;
      affiliateUrl?: string | null;
      title?: string | null;
      imageUrl?: string | null;
      price?: number | null;
    },
  ): void {
    this.database.db
      .prepare(`
        UPDATE recent_offer_pool
        SET canonical_url = COALESCE(?, canonical_url),
            affiliate_url = COALESCE(?, affiliate_url),
            title = COALESCE(?, title),
            image_url = COALESCE(?, image_url),
            price = COALESCE(?, price)
        WHERE id = ?
      `)
      .run(
        data.canonicalUrl ?? null,
        data.affiliateUrl ?? null,
        data.title ?? null,
        data.imageUrl ?? null,
        data.price ?? null,
        id,
      );
  }

  listRecentPoolOffers(
    windowMinutes: number,
    limit = 40,
    now = Date.now(),
  ): RecentPoolOfferRecord[] {
    if (windowMinutes <= 0) return [];
    const cutoff = now - windowMinutes * 60 * 1000;
    return this.database.db
      .prepare(`
        SELECT * FROM recent_offer_pool
        WHERE created_at >= ?
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(cutoff, limit) as unknown as RecentPoolOfferRecord[];
  }

  pruneOldPoolOffers(maxAgeMinutes = 180, now = Date.now()): number {
    const cutoff = now - maxAgeMinutes * 60 * 1000;
    const res = this.database.db
      .prepare('DELETE FROM recent_offer_pool WHERE created_at < ?')
      .run(cutoff);
    return Number(res.changes || 0);
  }
}
