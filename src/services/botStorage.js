import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getLocalDay } from './time.js';

const DEFAULT_TIME_ZONE = 'Europe/Istanbul';
const VALID_DRAFT_STATUSES = new Set(['pending', 'replaced', 'shared', 'closed', 'late']);
const VALID_RUN_STATUSES = new Set(['running', 'ok', 'error', 'interrupted']);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {import('../content/index.js').Draft} Draft
 *
 * @typedef {'pending'|'replaced'|'shared'|'closed'|'late'} DraftStatus
 * @typedef {'cron'|'startup'|'command'|'button'} DraftTrigger
 * @typedef {'running'|'ok'|'error'|'interrupted'} RunStatus
 *
 * @typedef {{
 *   key: number,
 *   draft_id: string,
 *   parent_key: number | null,
 *   draft_json: string,
 *   draft: Draft,
 *   chat_id: string | null,
 *   message_id: number | null,
 *   status: DraftStatus,
 *   day: string,
 *   trigger: DraftTrigger,
 *   shared_by: string | null,
 *   created_at: string,
 *   updated_at: string
 * }} DraftRecord
 *
 * @typedef {{
 *   id: number,
 *   trigger: DraftTrigger,
 *   attempt: number,
 *   started_at: string,
 *   finished_at: string | null,
 *   status: RunStatus,
 *   draft_id: string | null,
 *   source: string | null,
 *   total_tokens: number | null,
 *   error_code: string | null,
 *   error: string | null
 * }} RunRecord
 */

/**
 * Veritabanından gelen draft satırını JSON ayrıştırılmış kayda çevirir.
 * @param {any} row
 * @returns {DraftRecord | null}
 */
function mapDraftRow(row) {
  if (!row) return null;
  return {
    key: row.key,
    draft_id: row.draft_id,
    parent_key: row.parent_key ?? null,
    draft_json: row.draft_json,
    draft: JSON.parse(row.draft_json),
    chat_id: row.chat_id ?? null,
    message_id: row.message_id ?? null,
    status: row.status,
    day: row.day,
    trigger: row.trigger,
    shared_by: row.shared_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Dağıtım katmanına ait SQLite tablolarını (`drafts`, `runs`) yönetir.
 * Kişi A'nın tablolarına doğrudan dokunmaz; aynı veritabanı dosyasını ayrı bağlantıyla açar (ADR-005).
 */
export class BotStorage {
  /**
   * @param {string} dbPath ':memory:' veya dosya yolu
   * @param {{ timeZone?: string, now?: () => Date }} [options]
   */
  constructor(dbPath, { timeZone = DEFAULT_TIME_ZONE, now = () => new Date() } = {}) {
    if (!dbPath) {
      throw new Error('BotStorage için dbPath zorunludur.');
    }
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.dbPath = dbPath;
    this.timeZone = timeZone;
    this.now = now;
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS drafts (
        key          INTEGER PRIMARY KEY AUTOINCREMENT,
        draft_id     TEXT NOT NULL,
        parent_key   INTEGER,
        draft_json   TEXT NOT NULL,
        chat_id      TEXT,
        message_id   INTEGER,
        status       TEXT NOT NULL DEFAULT 'pending',
        day          TEXT NOT NULL,
        trigger      TEXT NOT NULL,
        shared_by    TEXT,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_drafts_message ON drafts (chat_id, message_id);
      CREATE INDEX IF NOT EXISTS idx_drafts_day ON drafts (day, status);

      CREATE TABLE IF NOT EXISTS runs (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger       TEXT NOT NULL,
        attempt       INTEGER NOT NULL DEFAULT 1,
        started_at    TEXT NOT NULL,
        finished_at   TEXT,
        status        TEXT NOT NULL,
        draft_id      TEXT,
        source        TEXT,
        total_tokens  INTEGER,
        error_code    TEXT,
        error         TEXT
      );
    `);
  }

  /**
   * Yeni bir taslak kaydı ekler ve `callback_data` için kısa sayısal anahtarı (`key`) döndürür.
   *
   * @param {{
   *   draft: Draft,
   *   trigger: DraftTrigger,
   *   day?: string,
   *   parentKey?: number | null,
   *   status?: DraftStatus,
   *   chatId?: string | number | null,
   *   messageId?: number | null,
   *   createdAt?: string
   * }} params
   * @returns {number} Oluşturulan kaydın sayısal `key` değeri
   */
  saveDraft({
    draft,
    trigger,
    day,
    parentKey = null,
    status = 'pending',
    chatId = null,
    messageId = null,
    createdAt,
  }) {
    if (!VALID_DRAFT_STATUSES.has(status)) {
      throw new Error(`Geçersiz taslak durumu: ${status}`);
    }
    const timestamp = createdAt || this.now().toISOString();
    const localDay = day || getLocalDay(new Date(timestamp), this.timeZone);
    const info = this.db
      .prepare(`
        INSERT INTO drafts (
          draft_id, parent_key, draft_json, chat_id, message_id,
          status, day, trigger, shared_by, created_at, updated_at
        ) VALUES (
          @draft_id, @parent_key, @draft_json, @chat_id, @message_id,
          @status, @day, @trigger, NULL, @created_at, @updated_at
        )
      `)
      .run({
        draft_id: draft.id,
        parent_key: parentKey ?? null,
        draft_json: JSON.stringify(draft),
        chat_id: chatId === null || chatId === undefined ? null : String(chatId),
        message_id: messageId ?? null,
        status,
        day: localDay,
        trigger,
        created_at: timestamp,
        updated_at: timestamp,
      });

    return Number(info.lastInsertRowid);
  }

  /**
   * Kısa sayısal anahtarla taslak kaydını getirir. `draft` alanı JSON parse edilmiş halidir.
   *
   * @param {number} key
   * @returns {DraftRecord | null}
   */
  getDraft(key) {
    const row = this.db.prepare('SELECT * FROM drafts WHERE key = ?').get(key);
    return mapDraftRow(row);
  }

  /**
   * Taslak kaydına gönderilen Telegram mesajının `chat_id` ve `message_id` bilgisini bağlar.
   *
   * @param {number} key
   * @param {string | number} chatId
   * @param {number} messageId
   * @returns {boolean} Güncelleme yapıldıysa true
   */
  attachMessage(key, chatId, messageId) {
    const info = this.db
      .prepare(`
        UPDATE drafts
        SET chat_id = ?, message_id = ?, updated_at = ?
        WHERE key = ?
      `)
      .run(String(chatId), messageId, this.now().toISOString(), key);
    return info.changes > 0;
  }

  /**
   * Taslak durumunu (ve isteğe bağlı olarak `shared_by` alanını) günceller.
   *
   * @param {number} key
   * @param {DraftStatus} status
   * @param {string | null} [sharedBy]
   * @returns {boolean} Güncelleme yapıldıysa true
   */
  setStatus(key, status, sharedBy) {
    if (!VALID_DRAFT_STATUSES.has(status)) {
      throw new Error(`Geçersiz taslak durumu: ${status}`);
    }
    const updatedAt = this.now().toISOString();
    const info =
      sharedBy === undefined
        ? this.db
            .prepare(`
              UPDATE drafts
              SET status = ?, updated_at = ?
              WHERE key = ?
            `)
            .run(status, updatedAt, key)
        : this.db
            .prepare(`
              UPDATE drafts
              SET status = ?, shared_by = ?, updated_at = ?
              WHERE key = ?
            `)
            .run(status, sharedBy, updatedAt, key);
    return info.changes > 0;
  }

  /**
   * Belirli bir yerel gün için işlem yapılabilir taslakları (`pending` ve `late`) döndürür (ADR-011).
   *
   * @param {string} day YYYY-MM-DD biçiminde yerel gün
   * @returns {DraftRecord[]}
   */
  pendingForDay(day) {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM drafts
        WHERE day = ? AND status IN ('pending', 'late')
        ORDER BY key ASC
      `)
      .all(day);
    return rows.map(mapDraftRow);
  }

  /**
   * Verilen yerel günde `shared` durumunda en az bir taslak olup olmadığını kontrol eder (ADR-014).
   *
   * @param {string} day YYYY-MM-DD biçiminde yerel gün
   * @returns {boolean}
   */
  hasSharedForDay(day) {
    const row = this.db
      .prepare("SELECT 1 FROM drafts WHERE day = ? AND status = 'shared' LIMIT 1")
      .get(day);
    return Boolean(row);
  }

  /**
   * Verilen `key` ve `parent_key` zincirindeki tüm benzersiz `draft_id` değerlerini döndürür (`nx` için).
   *
   * @param {number} key
   * @returns {string[]}
   */
  chain(key) {
    const selectStmt = this.db.prepare('SELECT key, draft_id, parent_key FROM drafts WHERE key = ?');
    const visitedKeys = new Set();
    const draftIds = new Set();
    let currentKey = key;

    while (currentKey !== null && currentKey !== undefined && !visitedKeys.has(currentKey)) {
      visitedKeys.add(currentKey);
      const row = selectStmt.get(currentKey);
      if (!row) break;
      draftIds.add(row.draft_id);
      currentKey = row.parent_key;
    }

    return [...draftIds];
  }

  /**
   * Yeni bir çalışma (`runs`) kaydını `running` durumuyla başlatır.
   *
   * @param {{ trigger: DraftTrigger, attempt?: number, startedAt?: string }} params
   * @returns {number} Oluşturulan `runs.id` değeri
   */
  startRun({ trigger, attempt = 1, startedAt }) {
    const timestamp = startedAt || this.now().toISOString();
    const info = this.db
      .prepare(`
        INSERT INTO runs (trigger, attempt, started_at, status)
        VALUES (?, ?, ?, 'running')
      `)
      .run(trigger, attempt, timestamp);
    return Number(info.lastInsertRowid);
  }

  /**
   * Başlatılmış bir çalışma kaydını sonuç alanlarıyla kapatır.
   *
   * @param {number} id
   * @param {{
   *   status: Exclude<RunStatus, 'running'>,
   *   finishedAt?: string,
   *   draftId?: string | null,
   *   source?: string | null,
   *   totalTokens?: number | null,
   *   errorCode?: string | null,
   *   error?: string | null
   * }} params
   * @returns {boolean} Güncelleme yapıldıysa true
   */
  finishRun(
    id,
    { status, finishedAt, draftId = null, source = null, totalTokens = null, errorCode = null, error = null },
  ) {
    if (!VALID_RUN_STATUSES.has(status)) {
      throw new Error(`Geçersiz çalışma durumu: ${status}`);
    }
    const timestamp = finishedAt || this.now().toISOString();
    const info = this.db
      .prepare(`
        UPDATE runs
        SET finished_at = ?,
            status = ?,
            draft_id = ?,
            source = ?,
            total_tokens = ?,
            error_code = ?,
            error = ?
        WHERE id = ?
      `)
      .run(timestamp, status, draftId, source, totalTokens, errorCode, error, id);
    return info.changes > 0;
  }

  /**
   * En son çalışma kaydını döndürür.
   *
   * @returns {RunRecord | null}
   */
  lastRun() {
    const row = this.db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 1').get();
    return row ?? null;
  }

  /**
   * Verilen yerel günde `trigger ∈ {cron, startup}` olan başarılı (`status = 'ok'`) çalışma var mı kontrol eder (ADR-013).
   *
   * @param {string} day YYYY-MM-DD biçiminde yerel gün
   * @param {string} [timeZone]
   * @returns {boolean}
   */
  hasMorningRun(day, timeZone = this.timeZone) {
    const dayStartUtc = Date.parse(`${day}T00:00:00.000Z`);
    const minIso = new Date(dayStartUtc - DAY_MS).toISOString();
    const maxIso = new Date(dayStartUtc + 2 * DAY_MS).toISOString();
    const rows = this.db
      .prepare(`
        SELECT started_at
        FROM runs
        WHERE trigger IN ('cron', 'startup')
          AND status = 'ok'
          AND started_at >= ?
          AND started_at <= ?
      `)
      .all(minIso, maxIso);

    return rows.some((row) => getLocalDay(new Date(row.started_at), timeZone) === day);
  }

  /**
   * Verilen yerel günde `trigger ∈ {command, button}` olan ve `BUSY`/`RATE_LIMITED` dışındaki çalışma sayısını döndürür.
   *
   * @param {string} day YYYY-MM-DD biçiminde yerel gün
   * @param {string} [timeZone]
   * @returns {number}
   */
  countManualRunsForDay(day, timeZone = this.timeZone) {
    const dayStartUtc = Date.parse(`${day}T00:00:00.000Z`);
    const minIso = new Date(dayStartUtc - DAY_MS).toISOString();
    const maxIso = new Date(dayStartUtc + 2 * DAY_MS).toISOString();
    const rows = this.db
      .prepare(`
        SELECT started_at
        FROM runs
        WHERE trigger IN ('command', 'button')
          AND (error_code IS NULL OR error_code NOT IN ('BUSY', 'RATE_LIMITED'))
          AND started_at >= ?
          AND started_at <= ?
      `)
      .all(minIso, maxIso);

    return rows.filter((row) => getLocalDay(new Date(row.started_at), timeZone) === day).length;
  }

  /**
   * `trigger ∈ {command, button}` olan ve `BUSY`/`RATE_LIMITED` dışındaki en son çalışma kaydını döndürür.
   *
   * @returns {RunRecord | null}
   */
  lastManualRun() {
    const row = this.db
      .prepare(`
        SELECT *
        FROM runs
        WHERE trigger IN ('command', 'button')
          AND status != 'interrupted'
          AND (error_code IS NULL OR error_code NOT IN ('BUSY', 'RATE_LIMITED'))
        ORDER BY id DESC
        LIMIT 1
      `)
      .get();
    return row ?? null;
  }

  /**
   * Açılışta yarım kalmış (`status = 'running'`) çalışma kayıtlarını `interrupted` olarak işaretler (ADR-015).
   *
   * @param {string} [finishedAt]
   * @returns {number} İşaretlenen kayıt sayısı
   */
  markInterruptedRuns(finishedAt) {
    const timestamp = finishedAt || this.now().toISOString();
    const info = this.db
      .prepare(`
        UPDATE runs
        SET status = 'interrupted', finished_at = ?
        WHERE status = 'running'
      `)
      .run(timestamp);
    return info.changes;
  }

  /**
   * SQLite bağlantısını kapatır.
   */
  close() {
    this.db.close();
  }
}

/**
 * Yeni bir `BotStorage` örneği oluşturur.
 *
 * @param {string} dbPath ':memory:' veya dosya yolu
 * @param {{ timeZone?: string, now?: () => Date }} [options]
 * @returns {BotStorage}
 */
export function createBotStorage(dbPath, options) {
  return new BotStorage(dbPath, options);
}
