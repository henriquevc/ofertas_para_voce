import type { AppDatabase } from './database.js';

export type OfferStatus =
  | 'QUEUED'
  | 'SENT'
  | 'DUPLICATE'
  | 'SESSION_EXPIRED'
  | 'EXPIRED'
  | 'ERROR';

export interface OfferRecord {
  id: number;
  dedup_key: string;
  mlb_id: string | null;
  source_group_jid: string;
  source_group_name: string | null;
  original_url: string;
  canonical_url: string | null;
  affiliate_url: string | null;
  title: string | null;
  original_price: number | null;
  price: number | null;
  coupon: string | null;
  status: OfferStatus;
  reason: string | null;
  score: number | null;
  score_details: string | null;
  raw_message: string | null;
  rendered_message: string | null;
  created_at: number;
}

export interface NewOfferInput {
  dedupKey: string;
  mlbId?: string | null;
  sourceGroupJid: string;
  sourceGroupName?: string | null;
  originalUrl: string;
  canonicalUrl?: string | null;
  affiliateUrl?: string | null;
  title?: string | null;
  originalPrice?: number | null;
  price?: number | null;
  coupon?: string | null;
  status: OfferStatus;
  reason?: string | null;
  score?: number | null;
  scoreDetails?: string | null;
  rawMessage?: string | null;
  renderedMessage?: string | null;
  createdAt?: number;
}

export interface DedupDecision {
  isDuplicate: boolean;
  reason?: string;
  previousOffer?: OfferRecord;
}

export interface DailyStats {
  total: number;
  sent: number;
  queued: number;
  duplicate: number;
  expired: number;
  error: number;
  sessionExpired: number;
}

export class OffersRepository {
  constructor(private readonly database: AppDatabase) {}

  insert(input: NewOfferInput): number {
    const stmt = this.database.db.prepare(`
      INSERT INTO offers (
        dedup_key, mlb_id, source_group_jid, source_group_name,
        original_url, canonical_url, affiliate_url, title,
        original_price, price, coupon, status, reason,
        score, score_details,
        raw_message, rendered_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      input.dedupKey,
      input.mlbId ?? null,
      input.sourceGroupJid,
      input.sourceGroupName ?? null,
      input.originalUrl,
      input.canonicalUrl ?? null,
      input.affiliateUrl ?? null,
      input.title ?? null,
      input.originalPrice ?? null,
      input.price ?? null,
      input.coupon ?? null,
      input.status,
      input.reason ?? null,
      input.score ?? null,
      input.scoreDetails ?? null,
      input.rawMessage ?? null,
      input.renderedMessage ?? null,
      input.createdAt ?? Date.now(),
    );

    return Number(result.lastInsertRowid);
  }

  updateStatus(
    id: number,
    status: OfferStatus,
    extra?: {
      affiliateUrl?: string | null;
      renderedMessage?: string | null;
      reason?: string | null;
      score?: number | null;
      scoreDetails?: string | null;
    },
  ): void {
    const stmt = this.database.db.prepare(`
      UPDATE offers
      SET status = ?,
          affiliate_url = COALESCE(?, affiliate_url),
          rendered_message = COALESCE(?, rendered_message),
          reason = ?,
          score = COALESCE(?, score),
          score_details = COALESCE(?, score_details)
      WHERE id = ?
    `);
    stmt.run(
      status,
      extra?.affiliateUrl ?? null,
      extra?.renderedMessage ?? null,
      extra?.reason ?? null,
      extra?.score ?? null,
      extra?.scoreDetails ?? null,
      id,
    );
  }

  /**
   * Marca ofertas que ficaram em QUEUED de uma execução anterior encerrada/reiniciada
   * para que não fiquem presas visualmente nem bloqueiem deduplicação indevidamente.
   */
  cleanupOrphanedQueued(): number {
    const result = this.database.db
      .prepare(`
        UPDATE offers
        SET status = 'ERROR',
            reason = COALESCE(reason, 'Interrompido antes do disparo (reinício do servidor)')
        WHERE status = 'QUEUED'
      `)
      .run();
    return Number(result.changes || 0);
  }

  /**
   * Deduplicação inteligente:
   * - Bloqueia se já foi enviado (SENT) dentro da janela de `windowHours`,
   *   ou se está em QUEUED recente (últimos 15 min)
   * - EXCEÇÃO: libera automaticamente se o novo preço for estritamente menor que o último preço enviado.
   */
  checkDuplicate(
    dedupKey: string,
    newPrice: number | null,
    windowHours: number,
    now = Date.now(),
  ): DedupDecision {
    const cutoff = now - windowHours * 60 * 60 * 1000;
    const queuedCutoff = now - 15 * 60 * 1000;

    const previous = this.database.db
      .prepare(`
        SELECT *
        FROM offers
        WHERE dedup_key = ?
          AND (
            (status = 'SENT' AND created_at >= ?)
            OR (status = 'QUEUED' AND created_at >= ?)
          )
        ORDER BY created_at DESC
        LIMIT 1
      `)
      .get(dedupKey, cutoff, queuedCutoff) as OfferRecord | undefined;

    if (!previous) {
      return { isDuplicate: false };
    }

    // Libera se houve queda real de preço (mínimo R$ 0,01 de redução)
    if (
      newPrice !== null &&
      previous.price !== null &&
      newPrice < previous.price - 0.009
    ) {
      return {
        isDuplicate: false,
        reason: `Queda de preço detectada (R$ ${previous.price.toFixed(2)} -> R$ ${newPrice.toFixed(2)})`,
        previousOffer: previous,
      };
    }

    return {
      isDuplicate: true,
      reason:
        previous.price !== null && newPrice !== null
          ? `Já enviado nas últimas ${windowHours}h por R$ ${previous.price.toFixed(2)} (novo: R$ ${newPrice.toFixed(2)})`
          : `Já enviado nas últimas ${windowHours}h`,
      previousOffer: previous,
    };
  }

  /**
   * Retorna todos os códigos de cupom individuais já enviados (ou em andamento)
   * dentro da janela de deduplicação, abrangendo tanto anúncios de cupom único
   * (`coupon:CODIGO`) quanto listas múltiplas (`coupon-list:COD1,COD2`).
   */
  getRecentSentCouponCodes(
    store: 'ml' | 'shopee',
    windowHours: number,
    now = Date.now(),
  ): Set<string> {
    const cutoff = now - windowHours * 60 * 60 * 1000;
    const queuedCutoff = now - 15 * 60 * 1000;
    const singleLike = store === 'shopee' ? 'coupon:shopee:%' : 'coupon:%';
    const listLike =
      store === 'shopee' ? 'coupon-list:shopee:%' : 'coupon-list:%';

    const rows = this.database.db
      .prepare(`
        SELECT dedup_key
        FROM offers
        WHERE (
            (status = 'SENT' AND created_at >= ?)
            OR (status = 'QUEUED' AND created_at >= ?)
          )
          AND (dedup_key LIKE ? OR dedup_key LIKE ?)
      `)
      .all(cutoff, queuedCutoff, singleLike, listLike) as Array<{
      dedup_key: string;
    }>;

    const codes = new Set<string>();
    for (const row of rows) {
      const key = row.dedup_key;
      if (store === 'shopee') {
        if (key.startsWith('coupon-list:shopee:')) {
          for (const code of key.slice('coupon-list:shopee:'.length).split(',')) {
            const norm = code.trim().toUpperCase();
            if (norm) codes.add(norm);
          }
        } else if (key.startsWith('coupon:shopee:')) {
          const norm = key.slice('coupon:shopee:'.length).trim().toUpperCase();
          if (norm) codes.add(norm);
        }
      } else {
        if (
          key.startsWith('coupon-list:') &&
          !key.startsWith('coupon-list:shopee:')
        ) {
          for (const code of key.slice('coupon-list:'.length).split(',')) {
            const norm = code.trim().toUpperCase();
            if (norm) codes.add(norm);
          }
        } else if (
          key.startsWith('coupon:') &&
          !key.startsWith('coupon:shopee:')
        ) {
          const norm = key.slice('coupon:'.length).trim().toUpperCase();
          if (norm) codes.add(norm);
        }
      }
    }

    return codes;
  }

  /**
   * Verifica se já foi enviado algum anúncio de cupom de resgate no app (`coupon-app:...`)
   * recentemente para a loja informada (evita reenvio de avisos genéricos sem desconto).
   */
  hasRecentAppClaimCoupon(
    store: 'ml' | 'shopee',
    windowHours: number,
    now = Date.now(),
  ): boolean {
    const cutoff = now - windowHours * 60 * 60 * 1000;
    const queuedCutoff = now - 15 * 60 * 1000;
    const likePattern =
      store === 'shopee' ? 'coupon-app:shopee:%' : 'coupon-app:%';

    const rows = this.database.db
      .prepare(`
        SELECT dedup_key
        FROM offers
        WHERE (
            (status = 'SENT' AND created_at >= ?)
            OR (status = 'QUEUED' AND created_at >= ?)
          )
          AND dedup_key LIKE ?
        LIMIT 10
      `)
      .all(cutoff, queuedCutoff, likePattern) as Array<{ dedup_key: string }>;

    if (store === 'shopee') {
      return rows.length > 0;
    }

    return rows.some((r) => !r.dedup_key.startsWith('coupon-app:shopee:'));
  }

  listRecent(limit = 50, statusFilter?: OfferStatus): OfferRecord[] {
    if (statusFilter) {
      return this.database.db
        .prepare(`
          SELECT * FROM offers
          WHERE status = ?
          ORDER BY created_at DESC
          LIMIT ?
        `)
        .all(statusFilter, limit) as unknown as OfferRecord[];
    }

    return this.database.db
      .prepare(`
        SELECT * FROM offers
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(limit) as unknown as OfferRecord[];
  }

  getStatsToday(now = Date.now()): DailyStats {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);

    const rows = this.database.db
      .prepare(`
        SELECT status, COUNT(*) as cnt
        FROM offers
        WHERE created_at >= ?
        GROUP BY status
      `)
      .all(startOfDay.getTime()) as Array<{ status: OfferStatus; cnt: number }>;

    const stats: DailyStats = {
      total: 0,
      sent: 0,
      queued: 0,
      duplicate: 0,
      expired: 0,
      error: 0,
      sessionExpired: 0,
    };

    for (const row of rows) {
      const count = Number(row.cnt);
      stats.total += count;
      if (row.status === 'SENT') stats.sent = count;
      else if (row.status === 'QUEUED') stats.queued = count;
      else if (row.status === 'DUPLICATE') stats.duplicate = count;
      else if (row.status === 'EXPIRED') stats.expired = count;
      else if (row.status === 'ERROR') stats.error = count;
      else if (row.status === 'SESSION_EXPIRED') stats.sessionExpired = count;
    }

    return stats;
  }

  invalidateMlCoupon(code: string, reason: string, now = Date.now()): boolean {
    const normalized = code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,28}$/.test(normalized) || !/[A-Z]/.test(normalized)) {
      return false;
    }

    this.database.db
      .prepare(`
        INSERT INTO invalid_ml_coupons (code, reason, invalidated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(code) DO UPDATE SET
          reason = excluded.reason,
          invalidated_at = excluded.invalidated_at
      `)
      .run(normalized, reason.slice(0, 140), now);

    return true;
  }

  listRecentMlCoupons(
    hours = 72,
    limit = 15,
    now = Date.now(),
  ): Array<{
    code: string;
    lastSeenAt: number;
    sampleTitle: string | null;
    occurrences: number;
  }> {
    const since = now - hours * 60 * 60 * 1000;
    const invalidRows = this.database.db
      .prepare(`SELECT code, invalidated_at FROM invalid_ml_coupons`)
      .all() as Array<{ code: string; invalidated_at: number }>;
    const invalidatedAtByCode = new Map<string, number>(
      invalidRows.map((r) => [r.code.toUpperCase(), Number(r.invalidated_at)]),
    );

    const rows = this.database.db
      .prepare(`
        SELECT coupon, title, created_at
        FROM offers
        WHERE coupon IS NOT NULL
          AND TRIM(coupon) != ''
          AND created_at >= ?
          AND (
            original_url LIKE '%mercadolivre%'
            OR original_url LIKE '%mercadolibre%'
            OR original_url LIKE '%meli.la%'
            OR canonical_url LIKE '%mercadolivre%'
          )
        ORDER BY created_at DESC
        LIMIT 250
      `)
      .all(since) as Array<{
      coupon: string;
      title: string | null;
      created_at: number;
    }>;

    const map = new Map<
      string,
      { code: string; lastSeenAt: number; sampleTitle: string | null; occurrences: number }
    >();

    for (const row of rows) {
      const code = row.coupon.trim().toUpperCase();
      // Cupom válido do ML é sempre tudo junto (sem espaços, sem R$, sem acentos/frases)
      if (!/^[A-Z0-9_-]{3,28}$/.test(code) || !/[A-Z]/.test(code)) {
        continue;
      }

      // Se o cupom foi marcado como expirado/indisponível e não surgiu oferta mais nova depois, ignora
      const invalidatedAt = invalidatedAtByCode.get(code);
      if (invalidatedAt !== undefined && row.created_at <= invalidatedAt) {
        continue;
      }

      const existing = map.get(code);
      if (existing) {
        existing.occurrences += 1;
      } else {
        map.set(code, {
          code,
          lastSeenAt: row.created_at,
          sampleTitle: row.title,
          occurrences: 1,
        });
      }

      if (map.size >= limit) break;
    }

    return Array.from(map.values());
  }
}
