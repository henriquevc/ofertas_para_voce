import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class AppDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS offers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedup_key TEXT NOT NULL,
        mlb_id TEXT,
        source_group_jid TEXT NOT NULL,
        source_group_name TEXT,
        original_url TEXT NOT NULL,
        canonical_url TEXT,
        affiliate_url TEXT,
        title TEXT,
        original_price REAL,
        price REAL,
        coupon TEXT,
        status TEXT NOT NULL,
        reason TEXT,
        score INTEGER,
        score_details TEXT,
        raw_message TEXT,
        rendered_message TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_offers_dedup_created
        ON offers (dedup_key, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_offers_status_created
        ON offers (status, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_offers_created
        ON offers (created_at DESC);

      CREATE TABLE IF NOT EXISTS custom_searches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_jid TEXT NOT NULL,
        user_key TEXT NOT NULL,
        user_name TEXT,
        query_label TEXT NOT NULL,
        search_type TEXT NOT NULL,
        criteria_json TEXT NOT NULL,
        status TEXT NOT NULL,
        match_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_custom_searches_status_expires
        ON custom_searches (status, expires_at);

      CREATE INDEX IF NOT EXISTS idx_custom_searches_user_status
        ON custom_searches (user_key, status);

      CREATE TABLE IF NOT EXISTS custom_search_sessions (
        user_key TEXT PRIMARY KEY,
        user_jid TEXT NOT NULL,
        user_name TEXT,
        state TEXT NOT NULL,
        draft_json TEXT,
        history_json TEXT NOT NULL,
        turns_today INTEGER NOT NULL DEFAULT 0,
        turns_day TEXT NOT NULL,
        off_topic_strikes INTEGER NOT NULL DEFAULT 0,
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        last_message_at INTEGER NOT NULL DEFAULT 0,
        non_member_notified_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_search_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        search_id INTEGER NOT NULL REFERENCES custom_searches(id),
        user_key TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        offer_dedup_key TEXT NOT NULL,
        offer_title TEXT,
        offer_price REAL,
        offer_url TEXT,
        source_store TEXT,
        match_reason TEXT,
        status TEXT NOT NULL,
        error_reason TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_cs_deliveries_user_dedup
        ON custom_search_deliveries (user_key, offer_dedup_key, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_cs_deliveries_user_created
        ON custom_search_deliveries (user_key, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_cs_deliveries_created
        ON custom_search_deliveries (created_at DESC);

      CREATE TABLE IF NOT EXISTS invalid_ml_coupons (
        code TEXT PRIMARY KEY,
        reason TEXT,
        invalidated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recent_offer_pool (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedup_key TEXT NOT NULL,
        source_group_jid TEXT NOT NULL,
        source_group_name TEXT,
        is_ml INTEGER NOT NULL,
        store_host TEXT NOT NULL,
        original_url TEXT NOT NULL,
        canonical_url TEXT,
        affiliate_url TEXT,
        title TEXT,
        original_price REAL,
        price REAL,
        installments TEXT,
        coupon TEXT,
        notes TEXT,
        is_coupon_post INTEGER NOT NULL DEFAULT 0,
        image_url TEXT,
        raw_message TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_recent_pool_dedup_created
        ON recent_offer_pool (dedup_key, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_recent_pool_created
        ON recent_offer_pool (created_at DESC);
    `);

    this.ensureColumnExists('offers', 'score', 'INTEGER');
    this.ensureColumnExists('offers', 'score_details', 'TEXT');
  }

  private ensureColumnExists(
    table: string,
    column: string,
    definition: string,
  ): void {
    const columns = this.db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as Array<{ name: string }>;
    if (!columns.some((col) => col.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }
}
