import crypto from "crypto";
import { db, pool } from "./db";
import {
  geminiPartnerKeys,
  geminiClientLinks,
  geminiTasks,
  geminiBatches,
  geminiCdkOperations,
  settings,
  type GeminiPartnerKeyRow,
  type GeminiClientLinkRow,
  type GeminiTaskRow,
} from "@shared/schema";
import { eq, desc, and, or, ilike, inArray, sql } from "drizzle-orm";
import { encryptSensitive, decryptSensitive, isEncrypted } from "./crypto-vault";
import { sendAdminPushNotification } from "./push-notifications";

export const DEFAULT_GEMINI_API_BASE = "https://bullshit.services/api/v1/gemini-3m";
export const LEGACY_GEMINI_API_BASE = "https://subcription.online/api/v1/gemini-3m";

export function normalizeProviderUrl(url?: string | null): string {
  const trimmed = String(url || "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_GEMINI_API_BASE;
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return trimmed.toLowerCase();
  }
}
const DEFAULT_LINK_IDLE_LIMIT_SECONDS = 24 * 3600; // 24 hours idle validity window
const ACTIVE_TASK_STATUSES = ["pending", "running", "queued", "unknown"];
const GEMINI_PEPPER =
  process.env.MASTER_ENCRYPTION_KEY ||
  process.env.SESSION_SECRET ||
  "youuhost_gemini_key_hash_pepper_2026";

export const GEMINI_KEY_REGEX = /^(?:G3M|YH)-[A-Z0-9_]{1,}(?:-[A-Z0-9_]{1,}){0,20}$/i;
export const PARTNER_CDK_REGEX = /^G3M-[A-Z0-9_]{1,}(?:-[A-Z0-9_]{1,}){0,20}$/i;

export interface GeminiQueueInfo {
  queued: number;
  subscribing: number;
  updated_at?: number;
}

export interface GeminiConfig {
  apiBaseUrl: string;
  maintenance: boolean;
  accepting: boolean;
  noticeText: string;
  noticeId: string;
  storeDomain: string;
}

const UPSTREAM_TO_PORTAL_ERROR: Record<string, string> = {
  wrong_password: "login_failed",
  invalid_2fa: "twofa_bad",
  "2fa_not_enabled": "twofa_off",
  backup_code_not_enabled: "backup_off",
  "2fa_option_unavailable_need_backup": "need_backup",
  "2fa_option_unavailable_need_totp": "need_totp",
  "2fa_option_unavailable": "twofa_unavail",
  parental_supervision: "supervised",
  payment_risk_blocked: "pay_risk",
  payment_profile_exists: "payment",
  google_one_already_active: "has_sub",
  captcha_blocked: "captcha",
  login_notification_denied: "login_denied",
  cannot_cancel_in_queue: "not_cancellable",
  task_not_cancelable: "not_cancellable",
  system_channel_error: "temp",
  network_error: "temp",
  name_field_not_found: "other",
  unknown_error: "other",
  rate_limited: "rate_limited",
  orders_paused: "orders_paused",
  maintenance: "maintenance",
  upstream_unavailable: "unavailable",
  provider_status_unconfirmed: "unavailable",
  submission_outcome_unknown: "uncertain",
  invalid_cdk: "key_missing",
  unauthorized: "key_missing",
  disabled_cdk: "key_disabled",
  forbidden: "key_disabled",
  active_tasks: "key_busy",
  refund_history: "key_locked",
  invalid_merge: "merge_bad",
  no_remaining_uses: "no_credit",
  insufficient_quota: "no_credit",
};

export function mapUpstreamErrorCode(upstreamCode?: string | null): string {
  if (!upstreamCode) return "other";
  const c = String(upstreamCode).trim().toLowerCase();
  return UPSTREAM_TO_PORTAL_ERROR[c] || "other";
}

export function normalizeKeyInput(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\s+/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "");
}

export function normalizeBackupCode(raw: unknown): string {
  // Convert Unicode decimal digits (\p{Nd}) to ASCII 0-9 and strip spaces, all Unicode dashes, and invisible chars
  const ascii = String(raw ?? "").replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0) ?? 48;
    if (cp < 128) return ch;
    let st = cp;
    while (st > 0 && /\p{Nd}/u.test(String.fromCodePoint(st - 1))) st--;
    return String((cp - st) % 10);
  });
  return ascii
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\s\u200b-\u200d\u2060\ufeff-]+/g, "");
}

const DUMMY_BACKUP_CODES = new Set([
  "12341234",
  "12344321",
  "11223344",
  "44332211",
  "00001111",
  "11112222",
]);

/**
 * Returns true if an 8-digit code matches common placeholder, repeated, or sequential runs
 * (e.g. 12345678, 87654321, 00000000-99999999, 01234567, 98765432).
 */
export function isDummyBackupCode(normalized: string): boolean {
  if (!/^\d{8}$/.test(normalized)) return false;
  if ("0123456789".includes(normalized) || "9876543210".includes(normalized)) return true;
  if (/^(\d)\1{7}$/.test(normalized)) return true;
  return DUMMY_BACKUP_CODES.has(normalized);
}

/**
 * Checks that a backup code normalizes to exactly 8 ASCII digits and is not a dummy/placeholder code.
 */
export function isValidRealBackupCode(raw: unknown): boolean {
  const c = normalizeBackupCode(raw);
  return /^\d{8}$/.test(c) && !isDummyBackupCode(c);
}

/**
 * Validates that at least two backup codes were supplied, each is a real 8-digit code, and the two differ.
 */
export function areValidBackupCodePair(codes: string[]): boolean {
  if (!Array.isArray(codes) || codes.length < 2) return false;
  const c0 = normalizeBackupCode(codes[0]);
  const c1 = normalizeBackupCode(codes[1]);
  return /^\d{8}$/.test(c0) && /^\d{8}$/.test(c1) && c0 !== c1 && !isDummyBackupCode(c0) && !isDummyBackupCode(c1);
}

export function isValidPortalEmail(raw: unknown): boolean {
  const e = String(raw ?? "").trim();
  return e.length > 0 && e.length <= 254 && /^[^\s@]{1,128}@[^\s@]{1,125}\.[^\s@]{2,}$/.test(e) && !/[:|,;]/.test(e);
}

export function hashGeminiKey(key: string): string {
  return crypto
    .createHmac("sha256", GEMINI_PEPPER)
    .update(normalizeKeyInput(key).toLowerCase())
    .digest("hex");
}

export function maskGeminiKey(key: string): string {
  const k = normalizeKeyInput(key);
  if (!k) return "";
  if (k.length <= 10) return `${k.slice(0, 4)}…${k.slice(-2)}`;
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

export function portalHint(key: string): string {
  const k = normalizeKeyInput(key);
  const body = /^(?:G3M|YH)-/i.test(k) && k.length > 12 ? k.replace(/^(?:G3M|YH)-/i, "") : k;
  return body ? `${body.slice(0, 4)}…${body.slice(-4)}` : "";
}

function randomAlphaNum(len: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function randomDigits(len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += String(crypto.randomInt(0, 10));
  }
  return out;
}

export function generateBrandedAccessKey(customTag?: string): string {
  const seg1 = randomAlphaNum(4);
  const seg2 = randomAlphaNum(8);
  const seg3 = randomAlphaNum(6);
  const digits = randomDigits(5);
  const cleanTag = String(customTag || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 28);

  if (cleanTag) {
    return `YH-${seg1}-${seg2}-${seg3}-${cleanTag}-${digits}`;
  }
  return `YH-${seg1}-${seg2}-${seg3}-${digits}`;
}

function makeTaskPublicId(_upstreamTaskId?: number | null): string {
  // Cryptographically random unguessable public ID (never reveals internal upstream sequential IDs)
  return `GM-${randomAlphaNum(16).toUpperCase()}`;
}

function formatPortalTimestamp(d?: Date | string | null): string {
  const dt = d ? new Date(d) : new Date();
  if (Number.isNaN(dt.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())} ${p(dt.getUTCHours())}:${p(dt.getUTCMinutes())}:${p(dt.getUTCSeconds())}`;
}

function buildStepsForTask(status: string, statusText?: string | null, errorCode?: string | null) {
  const st = (status || "pending").toLowerCase();
  const txt = (statusText || "").toLowerCase();
  const err = (errorCode || "").toLowerCase();

  if (st === "success") {
    return [
      { k: "queue", s: "done" },
      { k: "signin", s: "done" },
      { k: "twofa", s: "done" },
      { k: "eligible", s: "done" },
      { k: "subscribe", s: "done" },
      { k: "done", s: "done" },
    ];
  }
  if (st === "cancelled") {
    return [{ k: "queue", s: "cancelled" }];
  }
  if (st === "failed") {
    if (err === "wrong_password") {
      return [
        { k: "queue", s: "done" },
        { k: "signin", s: "failed" },
      ];
    }
    if (err.includes("2fa") || err.includes("backup")) {
      return [
        { k: "queue", s: "done" },
        { k: "signin", s: "done" },
        { k: "twofa", s: "failed" },
      ];
    }
    if (err.includes("payment") || err.includes("google_one") || err.includes("parental")) {
      return [
        { k: "queue", s: "done" },
        { k: "signin", s: "done" },
        { k: "twofa", s: "done" },
        { k: "eligible", s: "failed" },
      ];
    }
    return [
      { k: "queue", s: "done" },
      { k: "signin", s: "done" },
      { k: "subscribe", s: "failed" },
    ];
  }
  if (st === "running") {
    let activeStep = "signin";
    if (txt.includes("subscrib") || txt.includes("activat") || txt.includes("plan")) activeStep = "subscribe";
    else if (txt.includes("pay") || txt.includes("eligib") || txt.includes("check")) activeStep = "eligible";
    else if (txt.includes("2fa") || txt.includes("verif") || txt.includes("totp")) activeStep = "twofa";

    const order = ["queue", "signin", "twofa", "eligible", "subscribe", "done"];
    const activeIdx = order.indexOf(activeStep);
    return order.map((k, idx) => ({
      k,
      s: idx < activeIdx ? "done" : idx === activeIdx ? "active" : "pending",
    }));
  }
  return [
    { k: "queue", s: "active" },
    { k: "signin", s: "pending" },
    { k: "twofa", s: "pending" },
    { k: "eligible", s: "pending" },
    { k: "subscribe", s: "pending" },
    { k: "done", s: "pending" },
  ];
}

export function mapTaskToPortalJson(task: GeminiTaskRow) {
  const st = (task.status || "pending").toLowerCase();
  let portalState = "queued";
  if (st === "running") portalState = "running";
  else if (st === "success") portalState = "activated";
  else if (st === "cancelled") portalState = "cancelled";
  else if (st === "unknown") portalState = "unknown";
  else if (st === "failed") {
    portalState = task.errorCode === "wrong_password" ? "bad_login" : "failed";
  }

  const mappedCode = task.errorCode ? mapUpstreamErrorCode(task.errorCode) : "";
  const msg =
    portalState === "failed" || portalState === "bad_login"
      ? { code: mappedCode || "other" }
      : portalState === "cancelled"
        ? { code: "cancel_ok" }
        : undefined;

  return {
    id: task.publicId,
    email: task.email,
    state: portalState,
    kind: "full",
    queue: task.queuePosition || 0,
    steps: buildStepsForTask(st, task.statusText, task.errorCode),
    msg,
    note: portalState === "running" && task.statusText ? { code: "step" } : undefined,
    charged: task.charged ?? 1,
    refunded: task.refunded ? 1 : 0,
    cancellable: portalState === "queued",
    queue_total: task.queueTotal ?? null,
    eta_min_minutes: task.etaMinMinutes ?? null,
    eta_max_minutes: task.etaMaxMinutes ?? null,
    created: formatPortalTimestamp(task.createdAt),
    updated: formatPortalTimestamp(task.updatedAt),
  };
}

export interface UpstreamMaintenanceState {
  enabled: boolean;
  reason: string | null;
  ordersPaused: boolean;
  pauseReason: string | null;
  pauseRemainingSeconds: number | null;
  pauseResumeAt: number | null;
  fetchedAt: number;
}

export class UpstreamApiError extends Error {
  status: number;
  errorCode: string;
  retryAfter?: number;
  data: any;
  constructor(status: number, errorCode: string, message: string, data?: any, retryAfter?: number) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
    this.retryAfter = retryAfter;
    this.data = data;
  }
}

// Lightweight in-memory caches to keep subcription.online well within rate limits
let cachedQueue: { data: GeminiQueueInfo | null; fetchedAt: number } = { data: null, fetchedAt: 0 };
let queueInFlight: Promise<GeminiQueueInfo | null> | null = null;
let cachedConfig: { data: GeminiConfig; fetchedAt: number } | null = null;
let warmPortalStatus: { httpStatus: number; payload: Record<string, any>; fetchedAt: number } | null = null;
let lastUpstreamMaintenance: UpstreamMaintenanceState | null = null;
let statusRefreshInFlight: Promise<{ httpStatus: number; payload: Record<string, any>; fetchedAt: number }> | null = null;
let statusWarmupStarted = false;
let refMissStreak = 0;
let activeTaskPollInFlight: Promise<void> | null = null;
const notifiedTaskIds = new Set<number>();
const cachedBalanceMap = new Map<string, { data: any; fetchedAt: number }>();
const cachedTaskListMap = new Map<string, { fetchedAt: number }>();
const syncInFlightMap = new Map<string, Promise<any>>();

export class GeminiService {
  private static tablesEnsured = false;

  public static async ensureTables(): Promise<void> {
    if (this.tablesEnsured) return;
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS gemini_partner_keys (
          id SERIAL PRIMARY KEY,
          label TEXT,
          partner_cdk_encrypted TEXT NOT NULL,
          key_hash TEXT UNIQUE NOT NULL,
          key_mask TEXT NOT NULL,
          product TEXT NOT NULL DEFAULT 'gemini_3_months',
          total_uses INTEGER NOT NULL DEFAULT 0,
          used_uses INTEGER NOT NULL DEFAULT 0,
          remaining_uses INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          notes TEXT,
          last_checked_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS gemini_client_links (
          id SERIAL PRIMARY KEY,
          partner_key_id INTEGER NOT NULL REFERENCES gemini_partner_keys(id) ON DELETE CASCADE,
          access_key TEXT UNIQUE NOT NULL,
          key_hash TEXT UNIQUE NOT NULL,
          full_slug TEXT UNIQUE NOT NULL,
          client_name TEXT,
          max_uses INTEGER NOT NULL DEFAULT 1,
          used_uses INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          notes TEXT,
          last_accessed_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS gemini_tasks (
          id SERIAL PRIMARY KEY,
          public_id TEXT UNIQUE NOT NULL,
          upstream_task_id INTEGER,
          partner_key_id INTEGER REFERENCES gemini_partner_keys(id) ON DELETE SET NULL,
          client_link_id INTEGER REFERENCES gemini_client_links(id) ON DELETE SET NULL,
          key_hash TEXT NOT NULL,
          key_mask TEXT NOT NULL,
          email TEXT NOT NULL,
          verification_method TEXT NOT NULL DEFAULT 'authenticator',
          idempotency_key TEXT UNIQUE NOT NULL,
          batch_public_id TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          status_text TEXT,
          error_code TEXT,
          message TEXT,
          result_url TEXT,
          refunded BOOLEAN NOT NULL DEFAULT FALSE,
          charged INTEGER NOT NULL DEFAULT 1,
          queue_position INTEGER,
          queue_total INTEGER,
          eta_min_minutes INTEGER,
          eta_max_minutes INTEGER,
          last_synced_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS gemini_batches (
          id SERIAL PRIMARY KEY,
          batch_public_id TEXT UNIQUE NOT NULL,
          client_batch_id TEXT UNIQUE NOT NULL,
          state TEXT NOT NULL DEFAULT 'processing',
          rows_json JSONB NOT NULL,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS gemini_cdk_operations (
          id SERIAL PRIMARY KEY,
          operation_type TEXT NOT NULL,
          source_keys_json JSONB NOT NULL,
          output_keys_json JSONB NOT NULL,
          client_merge_id TEXT,
          total_remaining INTEGER NOT NULL DEFAULT 0,
          performed_by TEXT NOT NULL DEFAULT 'admin',
          created_at TIMESTAMP DEFAULT NOW()
        );

        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS freeze_reason TEXT;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMP;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS idle_limit_seconds INTEGER;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS idle_elapsed_seconds INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS idle_clock_started_at TIMESTAMP;
        ALTER TABLE gemini_tasks ADD COLUMN IF NOT EXISTS eta_min_minutes INTEGER;
        ALTER TABLE gemini_tasks ADD COLUMN IF NOT EXISTS eta_max_minutes INTEGER;
        ALTER TABLE gemini_partner_keys ADD COLUMN IF NOT EXISTS provider_url TEXT;
        ALTER TABLE gemini_client_links ADD COLUMN IF NOT EXISTS provider_url TEXT;
        ALTER TABLE gemini_tasks ADD COLUMN IF NOT EXISTS provider_url TEXT;
        ALTER TABLE gemini_cdk_operations ADD COLUMN IF NOT EXISTS provider_url TEXT;

        UPDATE gemini_partner_keys
        SET provider_url = CASE
          WHEN created_at < '2026-12-12T00:00:00Z'::timestamp THEN '${LEGACY_GEMINI_API_BASE}'
          ELSE '${DEFAULT_GEMINI_API_BASE}'
        END
        WHERE provider_url IS NULL;

        UPDATE gemini_client_links cl
        SET provider_url = COALESCE(
          (SELECT pk.provider_url FROM gemini_partner_keys pk WHERE pk.id = cl.partner_key_id LIMIT 1),
          CASE
            WHEN cl.created_at < '2026-12-12T00:00:00Z'::timestamp THEN '${LEGACY_GEMINI_API_BASE}'
            ELSE '${DEFAULT_GEMINI_API_BASE}'
          END
        )
        WHERE cl.provider_url IS NULL;

        UPDATE gemini_tasks t
        SET provider_url = COALESCE(
          (SELECT cl.provider_url FROM gemini_client_links cl WHERE cl.id = t.client_link_id LIMIT 1),
          (SELECT pk.provider_url FROM gemini_partner_keys pk WHERE pk.id = t.partner_key_id LIMIT 1),
          CASE
            WHEN t.created_at < '2026-12-12T00:00:00Z'::timestamp THEN '${LEGACY_GEMINI_API_BASE}'
            ELSE '${DEFAULT_GEMINI_API_BASE}'
          END
        )
        WHERE t.provider_url IS NULL;

        UPDATE gemini_cdk_operations
        SET provider_url = CASE
          WHEN created_at < '2026-12-12T00:00:00Z'::timestamp THEN '${LEGACY_GEMINI_API_BASE}'
          ELSE '${DEFAULT_GEMINI_API_BASE}'
        END
        WHERE provider_url IS NULL;
      `);
      this.tablesEnsured = true;
    } catch (err: any) {
      console.error("[GEMINI] Failed to ensure tables:", err?.message || err);
    }
  }

  private static async getSetting(key: string): Promise<string | null> {
    try {
      const [row] = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
      if (!row?.value) return null;
      return isEncrypted(row.value) ? decryptSensitive(row.value) : row.value;
    } catch {
      return null;
    }
  }

  private static async setSetting(key: string, value: string): Promise<void> {
    const val = key.includes("API_KEY") || key.includes("BASE_URL") ? encryptSensitive(value) : value;
    await db.execute(sql`
      INSERT INTO settings (key, value, updated_at)
      VALUES (${key}, ${val}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `);
  }

  public static async getConfig(force = false): Promise<GeminiConfig> {
    const now = Date.now();
    if (!force && cachedConfig && now - cachedConfig.fetchedAt < 5000) {
      return cachedConfig.data;
    }
    const [apiBaseUrl, maint, accepting, noticeText, noticeId, storeDomain] = await Promise.all([
      this.getSetting("GEMINI_API_BASE_URL"),
      this.getSetting("GEMINI_MAINTENANCE"),
      this.getSetting("GEMINI_ACCEPTING"),
      this.getSetting("GEMINI_NOTICE_TEXT"),
      this.getSetting("GEMINI_NOTICE_ID"),
      this.getSetting("GEMINI_STORE_DOMAIN"),
    ]);

    const cfg: GeminiConfig = {
      apiBaseUrl: (apiBaseUrl || DEFAULT_GEMINI_API_BASE).trim().replace(/\/+$/, ""),
      maintenance: maint === "true",
      accepting: accepting !== "false",
      noticeText: noticeText || "",
      noticeId: noticeId || "",
      storeDomain: (storeDomain || "youuhost.com").trim().replace(/^https?:\/\//, "").replace(/\/+$/, ""),
    };
    cachedConfig = { data: cfg, fetchedAt: now };
    return cfg;
  }

  public static async saveConfig(partial: Partial<GeminiConfig>): Promise<GeminiConfig> {
    if (partial.apiBaseUrl !== undefined) {
      const clean = partial.apiBaseUrl.trim().replace(/\/+$/, "") || DEFAULT_GEMINI_API_BASE;
      await this.setSetting("GEMINI_API_BASE_URL", clean);
    }
    if (partial.maintenance !== undefined) {
      await this.setSetting("GEMINI_MAINTENANCE", partial.maintenance ? "true" : "false");
    }
    if (partial.accepting !== undefined) {
      await this.setSetting("GEMINI_ACCEPTING", partial.accepting ? "true" : "false");
    }
    if (partial.noticeText !== undefined) {
      await this.setSetting("GEMINI_NOTICE_TEXT", partial.noticeText.trim());
      await this.setSetting("GEMINI_NOTICE_ID", partial.noticeText.trim() ? String(Date.now()) : "");
    }
    if (partial.storeDomain !== undefined) {
      const cleanDomain = partial.storeDomain.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "") || "youuhost.com";
      await this.setSetting("GEMINI_STORE_DOMAIN", cleanDomain);
    }
    cachedConfig = null;
    const cfg = await this.getConfig(true);
    this.refreshWarmStatusSnapshot().catch(() => {});
    return cfg;
  }

  public static async upstreamRequest<T = any>(
    method: "GET" | "POST",
    endpointPath: string,
    opts: {
      cdk?: string;
      body?: any;
      idempotencyKey?: string;
      timeoutMs?: number;
    } = {},
  ): Promise<{ status: number; data: T; replayed?: boolean }> {
    const cfg = await this.getConfig();
    const cleanPath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
    const url = `${cfg.apiBaseUrl}${cleanPath}`;

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "YouuHost-Gemini-Partner/2026",
    };

    if (opts.cdk) {
      headers["Authorization"] = `Bearer ${opts.cdk.trim()}`;
    }
    if (opts.idempotencyKey) {
      headers["Idempotency-Key"] = opts.idempotencyKey;
    }
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000);

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(opts.body ?? {}) : undefined,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = await res.text();
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { success: false, message: text || `HTTP ${res.status}` };
      }

      const retryHeader = res.headers.get("retry-after");
      const retryAfter =
        typeof data?.retry_after === "number"
          ? data.retry_after
          : retryHeader
            ? Number(retryHeader) || undefined
            : undefined;

      if (res.status === 202 && data?.error_code === "submission_outcome_unknown") {
        throw new UpstreamApiError(202, "submission_outcome_unknown", data?.message || "Submission outcome unknown", data, retryAfter);
      }

      if (!res.ok) {
        const errCode =
          data?.error_code ||
          (res.status === 401
            ? "invalid_cdk"
            : res.status === 403
              ? "disabled_cdk"
              : res.status === 429
                ? "rate_limited"
                : res.status >= 500
                  ? "upstream_unavailable"
                  : "bad_request");
        // Immediately sync warm portal status if a live submission or operation hits upstream pause/maintenance
        if (
          res.status === 503 &&
          (errCode === "orders_paused" || errCode === "maintenance") &&
          !cleanPath.startsWith("/maintenance") &&
          !cleanPath.startsWith("/queue")
        ) {
          this.refreshWarmStatusSnapshot().catch(() => {});
        }
        throw new UpstreamApiError(res.status, errCode, data?.message || `Partner API error (${res.status})`, data, retryAfter);
      }

      return {
        status: res.status,
        data,
        replayed: res.headers.get("idempotency-replayed") === "true",
      };
    } catch (err: any) {
      clearTimeout(timeout);
      if (err instanceof UpstreamApiError) throw err;
      const isAbort = err?.name === "AbortError";
      throw new UpstreamApiError(
        isAbort ? 504 : 502,
        isAbort ? "submission_outcome_unknown" : "upstream_unavailable",
        err?.message || "Failed to contact Gemini partner API",
      );
    }
  }

  public static async getAnyActivePartnerCdk(): Promise<string | null> {
    await this.ensureTables();
    const rows = await db
      .select()
      .from(geminiPartnerKeys)
      .where(inArray(geminiPartnerKeys.status, ["active", "exhausted"]))
      .orderBy(desc(geminiPartnerKeys.remainingUses), desc(geminiPartnerKeys.updatedAt))
      .limit(1);
    if (!rows.length) return null;
    const raw = decryptSensitive(rows[0].partnerCdkEncrypted);
    return raw || null;
  }

  private static async getLocalActiveQueueCounts(): Promise<GeminiQueueInfo> {
    try {
      const res = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('pending', 'queued'))::int AS queued,
           COUNT(*) FILTER (WHERE status = 'running')::int AS subscribing
         FROM gemini_tasks`,
      );
      const row = res.rows?.[0];
      return {
        queued: Number(row?.queued ?? 0),
        subscribing: Number(row?.subscribing ?? 0),
        updated_at: Math.floor(Date.now() / 1000),
      };
    } catch {
      return { queued: 0, subscribing: 0, updated_at: Math.floor(Date.now() / 1000) };
    }
  }

  private static async probeReferenceStatus(): Promise<
    | { ok: true; data: any }
    | { ok: false; status: number }
  > {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch("https://redeem.serviceactivation.in/api/v1/status", {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache",
          Pragma: "no-cache",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const json: any = await res.json().catch(() => null);
      if (!json || typeof json !== "object") {
        return { ok: false, status: 503 };
      }
      return { ok: true, data: json };
    } catch {
      return { ok: false, status: 0 };
    } finally {
      clearTimeout(t);
    }
  }

  public static startStatusWarmup(): void {
    if (statusWarmupStarted) return;
    statusWarmupStarted = true;
    this.reconcileClientLinkRefunds().catch(() => {});
    this.refreshWarmStatusSnapshot().catch(() => {});
    const timer = setInterval(() => {
      this.refreshWarmStatusSnapshot().catch(() => {});
    }, 4000);
    if (typeof (timer as any).unref === "function") (timer as any).unref();

    const taskTimer = setInterval(() => {
      this.pollActiveTasks().catch(() => {});
    }, 10000);
    if (typeof (taskTimer as any).unref === "function") (taskTimer as any).unref();
  }

  /**
   * Sends Admin Web Push + Telegram notification when a Gemini activation task transitions to success or failed.
   */
  public static async notifyGeminiTaskResult(prevStatus: string, updated: GeminiTaskRow): Promise<void> {
    const prev = String(prevStatus || "").toLowerCase();
    const next = String(updated.status || "").toLowerCase();
    if (["success", "failed"].includes(prev)) return;
    if (!["success", "failed"].includes(next)) return;
    if (notifiedTaskIds.has(updated.id)) return;
    if (notifiedTaskIds.size > 2000) notifiedTaskIds.clear();
    notifiedTaskIds.add(updated.id);

    try {
      let clientLabel = "";
      let partnerLabel = "";
      if (updated.clientLinkId) {
        const [link] = await db
          .select({ clientName: geminiClientLinks.clientName, accessKey: geminiClientLinks.accessKey })
          .from(geminiClientLinks)
          .where(eq(geminiClientLinks.id, updated.clientLinkId))
          .limit(1);
        clientLabel = String(link?.clientName || "").trim() || String(link?.accessKey || "").trim();
      }
      if (updated.partnerKeyId) {
        const [pk] = await db
          .select({ label: geminiPartnerKeys.label })
          .from(geminiPartnerKeys)
          .where(eq(geminiPartnerKeys.id, updated.partnerKeyId))
          .limit(1);
        partnerLabel = String(pk?.label || "").trim();
      }

      const label = clientLabel
        ? partnerLabel && partnerLabel !== clientLabel
          ? `${clientLabel} · ${partnerLabel}`
          : clientLabel
        : partnerLabel || updated.keyMask;

      const isSuccess = next === "success";
      const title = isSuccess
        ? `✅ Gemini Activated — ${label}`
        : `❌ Gemini Failed — ${label}`;
      const reasonPart = !isSuccess
        ? ` · Reason: ${updated.errorCode || updated.statusText || "failed"}${updated.refunded ? " (Refunded)" : ""}`
        : "";
      const body = `${updated.email} · Key: ${updated.keyMask}${reasonPart}`;

      await sendAdminPushNotification({
        title,
        body,
        url: "/imeshadmindashbord/gemini",
      });
    } catch (err: any) {
      console.error("[GeminiService] Admin push notification failed:", err?.message || err);
    }
  }

  /**
   * Background poller so active client/partner tasks settle & push-notify admin even if the user closes the page.
   */
  public static async pollActiveTasks(): Promise<void> {
    if (activeTaskPollInFlight) return activeTaskPollInFlight;
    activeTaskPollInFlight = (async () => {
      try {
        await this.ensureTables();
        await this.reconcileExpiredLinks().catch(() => {});
        const activeRows = await db
          .select()
          .from(geminiTasks)
          .where(inArray(geminiTasks.status, ACTIVE_TASK_STATUSES))
          .orderBy(desc(geminiTasks.id))
          .limit(50);
        const syncable = activeRows.filter((r) => !!r.upstreamTaskId);
        if (syncable.length > 0) {
          await this.syncMultipleTasks(syncable);
        }
      } catch {
        // swallow background poll errors
      } finally {
        activeTaskPollInFlight = null;
      }
    })();
    return activeTaskPollInFlight;
  }

  public static async refreshWarmStatusSnapshot(): Promise<{
    httpStatus: number;
    payload: Record<string, any>;
    fetchedAt: number;
  }> {
    if (statusRefreshInFlight) return statusRefreshInFlight;
    statusRefreshInFlight = (async () => {
      const now = Date.now();
      const cfg = await this.getConfig().catch(() => ({
        apiBaseUrl: DEFAULT_GEMINI_API_BASE,
        maintenance: false,
        accepting: true,
        noticeText: "",
        noticeId: "",
        storeDomain: "youuhost.com",
      }));
      const christmasRaw = await this.getSetting("CHRISTMAS_MODE");
      const christmasEnabled = christmasRaw !== "false";

      const parseUpstreamMaintenance = (m: any, nowMs: number): UpstreamMaintenanceState => {
        const nowSec = Math.floor(nowMs / 1000);
        const enabled = Boolean(m?.enabled);
        const ordersPaused = Boolean(m?.orders_paused);
        const pauseResumeAt =
          m?.pause_resume_at != null && Number.isFinite(Number(m.pause_resume_at))
            ? Number(m.pause_resume_at)
            : null;
        let pauseRemainingSeconds =
          m?.pause_remaining_seconds != null && Number.isFinite(Number(m.pause_remaining_seconds))
            ? Math.max(0, Math.floor(Number(m.pause_remaining_seconds)))
            : null;
        if (pauseRemainingSeconds === null && pauseResumeAt !== null) {
          pauseRemainingSeconds = Math.max(0, pauseResumeAt - nowSec);
        }
        const reason = m?.reason ? String(m.reason).trim() : "";
        const pauseReason = m?.pause_reason ? String(m.pause_reason).trim() : "";
        return {
          enabled,
          reason: reason || null,
          ordersPaused,
          pauseReason: pauseReason || null,
          pauseRemainingSeconds,
          pauseResumeAt,
          fetchedAt: nowMs,
        };
      };

      const buildOkPayload = (opts: {
        maintenance?: boolean;
        accepting?: boolean;
        notice?: any;
        notice_id?: any;
        ordersPaused?: boolean;
        pauseReason?: string | null;
        pauseResumeAt?: number | null;
        pauseRemainingSeconds?: number | null;
        maintenanceReason?: string | null;
        queue: { waiting: number; processing: number } | null;
      }) => {
        const nowSec = Math.floor(Date.now() / 1000);
        const resumeAt = opts.pauseResumeAt ?? null;
        const remaining =
          opts.pauseRemainingSeconds != null
            ? Math.max(0, opts.pauseRemainingSeconds)
            : resumeAt != null
              ? Math.max(0, resumeAt - nowSec)
              : null;
        return {
          ok: true,
          maintenance: opts.maintenance ?? cfg.maintenance,
          accepting: (opts.accepting ?? cfg.accepting) && !opts.ordersPaused && !(opts.maintenance ?? cfg.maintenance),
          orders_paused: Boolean(opts.ordersPaused),
          pause_reason: opts.pauseReason ?? null,
          pause_resume_at: resumeAt,
          pause_remaining_seconds: remaining,
          maintenance_reason: opts.maintenanceReason ?? null,
          server_time: nowSec,
          christmas: christmasEnabled,
          notice: opts.notice ?? (cfg.noticeText ? { code: "other", vars: { text: cfg.noticeText } } : null),
          notice_id: opts.notice_id ?? (cfg.noticeId || null),
          cost: 1,
          tz: 480,
          queue: opts.queue,
        };
      };

      if (cfg.maintenance) {
        lastUpstreamMaintenance = null;
        const snap = {
          httpStatus: 200,
          payload: buildOkPayload({
            maintenance: true,
            accepting: false,
            queue: cachedQueue.data ? { waiting: cachedQueue.data.queued, processing: cachedQueue.data.subscribing } : null,
          }),
          fetchedAt: now,
        };
        warmPortalStatus = snap;
        return snap;
      }

      let upstreamMaint: UpstreamMaintenanceState | null = null;
      let upstreamMaintenance = false;
      let upstreamNoticeText = "";

      // New provider supports unauthenticated GET /maintenance with live queue, maintenance reason & orders_paused countdown.
      // Legacy provider (subcription.online) returns 404 on /maintenance and falls back to /queue + probeReferenceStatus.
      let maintenanceSupported = false;
      try {
        const mRes = await this.upstreamRequest("GET", "/maintenance", { timeoutMs: 4000 });
        if (mRes.data && typeof mRes.data === "object" && (mRes.data.queue || mRes.data.maintenance)) {
          maintenanceSupported = true;
          upstreamMaint = parseUpstreamMaintenance(mRes.data.maintenance, Date.now());
          lastUpstreamMaintenance = upstreamMaint;
          upstreamMaintenance = upstreamMaint.enabled;
          upstreamNoticeText =
            (upstreamMaint.enabled ? upstreamMaint.reason : upstreamMaint.ordersPaused ? upstreamMaint.pauseReason : "") || "";

          let qObj: { waiting: number; processing: number } | null = null;
          if (mRes.data.queue && typeof mRes.data.queue === "object") {
            const qData: GeminiQueueInfo = {
              queued: Number(mRes.data.queue.queued ?? 0),
              subscribing: Number(mRes.data.queue.subscribing ?? 0),
              updated_at: mRes.data.queue.updated_at ? Number(mRes.data.queue.updated_at) : Math.floor(now / 1000),
            };
            cachedQueue = { data: qData, fetchedAt: Date.now() };
            qObj = { waiting: qData.queued, processing: qData.subscribing };
          } else if (cachedQueue.data && !upstreamMaint.enabled) {
            qObj = { waiting: cachedQueue.data.queued, processing: cachedQueue.data.subscribing };
          } else if (upstreamMaint.enabled) {
            cachedQueue = { data: null, fetchedAt: Date.now() };
          }

          refMissStreak = 0;
          const snap = {
            httpStatus: 200,
            payload: buildOkPayload({
              maintenance: Boolean(cfg.maintenance || upstreamMaint.enabled),
              accepting: cfg.accepting && !upstreamMaint.enabled && !upstreamMaint.ordersPaused,
              ordersPaused: upstreamMaint.ordersPaused && !upstreamMaint.enabled,
              pauseReason: upstreamMaint.pauseReason,
              pauseResumeAt: upstreamMaint.pauseResumeAt,
              pauseRemainingSeconds: upstreamMaint.pauseRemainingSeconds,
              maintenanceReason: upstreamMaint.reason,
              notice: cfg.noticeText
                ? { code: "other", vars: { text: cfg.noticeText } }
                : upstreamNoticeText
                  ? { code: "other", vars: { text: upstreamNoticeText } }
                  : null,
              queue: qObj,
            }),
            fetchedAt: Date.now(),
          };
          warmPortalStatus = snap;
          return snap;
        }
      } catch (err: any) {
        if (!(err instanceof UpstreamApiError && err.status === 404)) {
          if (
            err instanceof UpstreamApiError &&
            (err.errorCode === "orders_paused" || err.errorCode === "maintenance")
          ) {
            const isPaused = err.errorCode === "orders_paused";
            const resumeAt = err.data?.resume_at != null ? Number(err.data.resume_at) : null;
            const remaining =
              err.data?.remaining_seconds != null
                ? Math.max(0, Number(err.data.remaining_seconds))
                : resumeAt != null
                  ? Math.max(0, resumeAt - Math.floor(Date.now() / 1000))
                  : null;
            const reason = err.data?.reason ? String(err.data.reason).trim() : null;
            lastUpstreamMaintenance = {
              enabled: !isPaused,
              reason: !isPaused ? reason : null,
              ordersPaused: isPaused,
              pauseReason: isPaused ? reason : null,
              pauseRemainingSeconds: remaining,
              pauseResumeAt: resumeAt,
              fetchedAt: Date.now(),
            };
            refMissStreak = 0;
            const snap = {
              httpStatus: 200,
              payload: buildOkPayload({
                maintenance: Boolean(cfg.maintenance || !isPaused),
                accepting: false,
                ordersPaused: isPaused,
                pauseReason: isPaused ? reason : null,
                pauseResumeAt: resumeAt,
                pauseRemainingSeconds: remaining,
                maintenanceReason: !isPaused ? reason : null,
                notice: reason ? { code: "other", vars: { text: reason } } : null,
                queue: cachedQueue.data ? { waiting: cachedQueue.data.queued, processing: cachedQueue.data.subscribing } : null,
              }),
              fetchedAt: Date.now(),
            };
            warmPortalStatus = snap;
            return snap;
          }
          if (
            err instanceof UpstreamApiError &&
            (err.errorCode === "upstream_unavailable" || err.status >= 500)
          ) {
            cachedQueue = { data: null, fetchedAt: Date.now() };
            const snap = {
              httpStatus: 503,
              payload: { error: "unavailable", msg: { code: "unavailable" }, christmas: christmasEnabled },
              fetchedAt: Date.now(),
            };
            warmPortalStatus = snap;
            return snap;
          }
        }
      }

      const cdk = await this.getAnyActivePartnerCdk().catch(() => null);
      let subcriptionOnlineUp = maintenanceSupported;

      if (cdk) {
        try {
          const r = await this.upstreamRequest("GET", "/queue", { cdk, timeoutMs: 4000 });
          if (r.data?.maintenance && typeof r.data.maintenance === "object") {
            upstreamMaint = parseUpstreamMaintenance(r.data.maintenance, Date.now());
            lastUpstreamMaintenance = upstreamMaint;
            upstreamMaintenance = upstreamMaint.enabled;
            upstreamNoticeText =
              (upstreamMaint.enabled ? upstreamMaint.reason : upstreamMaint.ordersPaused ? upstreamMaint.pauseReason : "") || "";
          }
          if (r.data?.queue && typeof r.data.queue === "object") {
            const qData: GeminiQueueInfo = {
              queued: Number(r.data.queue.queued ?? 0),
              subscribing: Number(r.data.queue.subscribing ?? 0),
              updated_at: r.data.queue.updated_at ? Number(r.data.queue.updated_at) : Math.floor(now / 1000),
            };
            cachedQueue = { data: qData, fetchedAt: Date.now() };
            refMissStreak = 0;
            const snap = {
              httpStatus: 200,
              payload: buildOkPayload({
                maintenance: Boolean(cfg.maintenance || upstreamMaintenance),
                accepting: cfg.accepting && !upstreamMaintenance && !(upstreamMaint?.ordersPaused),
                ordersPaused: Boolean(upstreamMaint?.ordersPaused && !upstreamMaintenance),
                pauseReason: upstreamMaint?.pauseReason ?? null,
                pauseResumeAt: upstreamMaint?.pauseResumeAt ?? null,
                pauseRemainingSeconds: upstreamMaint?.pauseRemainingSeconds ?? null,
                maintenanceReason: upstreamMaint?.reason ?? null,
                notice: cfg.noticeText
                  ? { code: "other", vars: { text: cfg.noticeText } }
                  : upstreamNoticeText
                    ? { code: "other", vars: { text: upstreamNoticeText } }
                    : null,
                queue: { waiting: qData.queued, processing: qData.subscribing },
              }),
              fetchedAt: Date.now(),
            };
            warmPortalStatus = snap;
            return snap;
          }
        } catch (err: any) {
          if (
            err instanceof UpstreamApiError &&
            (err.errorCode === "maintenance" || err.errorCode === "upstream_unavailable" || err.status >= 500)
          ) {
            cachedQueue = { data: null, fetchedAt: Date.now() };
            const snap = {
              httpStatus: 503,
              payload: { error: "unavailable", msg: { code: "unavailable" }, christmas: christmasEnabled },
              fetchedAt: Date.now(),
            };
            warmPortalStatus = snap;
            return snap;
          }
        }
      } else if (!maintenanceSupported) {
        // Legacy provider fallback before a Partner Key is stored: probe Partner API /queue directly:
        // 401 invalid_cdk proves upstream is ONLINE; 503/5xx/network proves upstream maintenance.
        try {
          await this.upstreamRequest("GET", "/queue", { timeoutMs: 3500 });
          subcriptionOnlineUp = true;
        } catch (err: any) {
          if (err instanceof UpstreamApiError && err.status === 401) {
            subcriptionOnlineUp = true;
          } else if (
            err instanceof UpstreamApiError &&
            (err.errorCode === "maintenance" || err.errorCode === "upstream_unavailable" || err.status >= 500)
          ) {
            cachedQueue = { data: null, fetchedAt: Date.now() };
            const snap = {
              httpStatus: 503,
              payload: { error: "unavailable", msg: { code: "unavailable" }, christmas: christmasEnabled },
              fetchedAt: Date.now(),
            };
            warmPortalStatus = snap;
            return snap;
          }
        }
      }

      if (cfg.apiBaseUrl.includes("subcription.online")) {
        const ref = await this.probeReferenceStatus();
        if (ref.ok) {
          refMissStreak = 0;
          const j = ref.data;
          let qObj: { waiting: number; processing: number } | null = null;
          if (j.queue && typeof j.queue === "object" && j.queue.waiting != null) {
            qObj = {
              waiting: Number(j.queue.waiting ?? 0),
              processing: Number(j.queue.processing ?? 0),
            };
            cachedQueue = {
              data: { queued: qObj.waiting, subscribing: qObj.processing, updated_at: Math.floor(Date.now() / 1000) },
              fetchedAt: Date.now(),
            };
          } else {
            const local = await this.getLocalActiveQueueCounts();
            cachedQueue = { data: local, fetchedAt: Date.now() };
            qObj = { waiting: local.queued, processing: local.subscribing };
          }
          const snap = {
            httpStatus: 200,
            payload: buildOkPayload({
              maintenance: Boolean(cfg.maintenance || j.maintenance),
              accepting: cfg.accepting && j.accepting !== false,
              notice: cfg.noticeText ? { code: "other", vars: { text: cfg.noticeText } } : j.notice ?? null,
              notice_id: cfg.noticeId || j.notice_id || null,
              queue: qObj,
            }),
            fetchedAt: Date.now(),
          };
          warmPortalStatus = snap;
          return snap;
        }
        if (ref.status === 503 || ref.status === 502) {
          cachedQueue = { data: null, fetchedAt: Date.now() };
          const snap = {
            httpStatus: 503,
            payload: { error: "unavailable", msg: { code: "unavailable" }, christmas: christmasEnabled },
            fetchedAt: Date.now(),
          };
          warmPortalStatus = snap;
          return snap;
        }
      }

      // Partner API responded ONLINE -> stay operational & auto-sync
      if (subcriptionOnlineUp) {
        if (!upstreamMaint) lastUpstreamMaintenance = null;
        refMissStreak = 0;
        const local = await this.getLocalActiveQueueCounts();
        cachedQueue = { data: local, fetchedAt: Date.now() };
        const snap = {
          httpStatus: 200,
          payload: buildOkPayload({
            maintenance: Boolean(cfg.maintenance || upstreamMaintenance),
            accepting: cfg.accepting && !upstreamMaintenance && !(upstreamMaint?.ordersPaused),
            ordersPaused: Boolean(upstreamMaint?.ordersPaused && !upstreamMaintenance),
            pauseReason: upstreamMaint?.pauseReason ?? null,
            pauseResumeAt: upstreamMaint?.pauseResumeAt ?? null,
            pauseRemainingSeconds: upstreamMaint?.pauseRemainingSeconds ?? null,
            maintenanceReason: upstreamMaint?.reason ?? null,
            queue: { waiting: local.queued, processing: local.subscribing },
          }),
          fetchedAt: Date.now(),
        };
        warmPortalStatus = snap;
        return snap;
      }

      if (++refMissStreak >= 2) {
        cachedQueue = { data: null, fetchedAt: Date.now() };
        const snap = {
          httpStatus: 503,
          payload: { error: "unavailable", msg: { code: "unavailable" }, christmas: christmasEnabled },
          fetchedAt: Date.now(),
        };
        warmPortalStatus = snap;
        return snap;
      }

      const local = await this.getLocalActiveQueueCounts();
      cachedQueue = { data: local, fetchedAt: Date.now() };
      const snap = {
        httpStatus: 200,
        payload: buildOkPayload({ queue: { waiting: local.queued, processing: local.subscribing } }),
        fetchedAt: Date.now(),
      };
      warmPortalStatus = snap;
      return snap;
    })().finally(() => {
      statusRefreshInFlight = null;
    });
    return statusRefreshInFlight;
  }

  public static getUpstreamMaintenanceState(): UpstreamMaintenanceState | null {
    if (!lastUpstreamMaintenance) return null;
    if (lastUpstreamMaintenance.pauseResumeAt != null && lastUpstreamMaintenance.ordersPaused) {
      const nowSec = Math.floor(Date.now() / 1000);
      return {
        ...lastUpstreamMaintenance,
        pauseRemainingSeconds: Math.max(0, lastUpstreamMaintenance.pauseResumeAt - nowSec),
      };
    }
    return lastUpstreamMaintenance;
  }

  public static async getPortalStatusFast(): Promise<{
    httpStatus: number;
    payload: Record<string, any>;
    fetchedAt: number;
  }> {
    this.startStatusWarmup();
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);

    if (warmPortalStatus) {
      const staleMs = nowMs - warmPortalStatus.fetchedAt;
      const resumeAt = warmPortalStatus.payload?.pause_resume_at;
      const pauseJustExpired =
        Boolean(warmPortalStatus.payload?.orders_paused) &&
        typeof resumeAt === "number" &&
        nowSec >= resumeAt &&
        Math.floor(warmPortalStatus.fetchedAt / 1000) <= resumeAt;

      if (pauseJustExpired) {
        await Promise.race([
          this.refreshWarmStatusSnapshot().catch(() => warmPortalStatus),
          new Promise((resolve) => setTimeout(resolve, 1200)),
        ]);
      } else if (staleMs > 5000 && !statusRefreshInFlight) {
        this.refreshWarmStatusSnapshot().catch(() => {});
      }

      if (warmPortalStatus.httpStatus === 200 && warmPortalStatus.payload) {
        const freshNowSec = Math.floor(Date.now() / 1000);
        const snapResumeAt = warmPortalStatus.payload.pause_resume_at;
        const freshRemaining =
          warmPortalStatus.payload.orders_paused && typeof snapResumeAt === "number"
            ? Math.max(0, snapResumeAt - freshNowSec)
            : warmPortalStatus.payload.pause_remaining_seconds ?? null;
        return {
          ...warmPortalStatus,
          payload: {
            ...warmPortalStatus.payload,
            server_time: freshNowSec,
            pause_remaining_seconds: freshRemaining,
          },
        };
      }
      return warmPortalStatus;
    }

    const fallback = {
      httpStatus: 200,
      payload: {
        ok: true,
        maintenance: false,
        accepting: true,
        orders_paused: false,
        pause_reason: null,
        pause_resume_at: null,
        pause_remaining_seconds: null,
        maintenance_reason: null,
        server_time: nowSec,
        notice: null,
        notice_id: null,
        cost: 1,
        tz: 480,
        queue: { waiting: 0, processing: 0 },
      },
      fetchedAt: nowMs,
    };
    const raced = await Promise.race([
      this.refreshWarmStatusSnapshot().catch(() => fallback),
      new Promise<typeof fallback>((resolve) => setTimeout(() => resolve(fallback), 800)),
    ]);
    return warmPortalStatus || raced;
  }

  public static async getSharedQueue(force = false): Promise<GeminiQueueInfo | null> {
    this.startStatusWarmup();
    if (!force && warmPortalStatus) {
      return cachedQueue.data;
    }
    const now = Date.now();
    if (!force && cachedQueue.data && now - cachedQueue.fetchedAt < 2500) {
      return cachedQueue.data;
    }
    if (queueInFlight) {
      return queueInFlight;
    }

    queueInFlight = (async () => {
      const snap = await this.refreshWarmStatusSnapshot();
      if (snap.httpStatus === 503) return null;
      return cachedQueue.data;
    })().finally(() => {
      queueInFlight = null;
    });

    return queueInFlight;
  }

  private static async syncUpstreamTaskRows(
    keyHash: string,
    keyMask: string,
    partnerKeyId: number | null,
    tasks: any[],
  ): Promise<void> {
    if (!Array.isArray(tasks) || !tasks.length) return;
    for (const ut of tasks) {
      const upstreamId = Number(ut?.task_id);
      if (!Number.isFinite(upstreamId) || upstreamId <= 0) continue;
      const nextStatus = String(ut.status || "pending");
      const isTerminal = ["success", "failed", "cancelled"].includes(nextStatus.toLowerCase());
      try {
        const [existing] = await db
          .select()
          .from(geminiTasks)
          .where(
            and(
              eq(geminiTasks.upstreamTaskId, upstreamId),
              eq(geminiTasks.keyHash, keyHash),
            ),
          )
          .limit(1);

        if (existing) {
          const [updated] = await db
            .update(geminiTasks)
            .set({
              status: nextStatus,
              statusText: ut.message ?? ut.status_text ?? existing.statusText,
              errorCode: ut.error_code ?? existing.errorCode,
              queuePosition: ut.queue_position ?? (isTerminal ? null : existing.queuePosition),
              queueTotal: ut.queue_total ?? existing.queueTotal,
              etaMinMinutes: isTerminal ? null : (ut.eta_min_minutes ?? existing.etaMinMinutes),
              etaMaxMinutes: isTerminal ? null : (ut.eta_max_minutes ?? existing.etaMaxMinutes),
              lastSyncedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(geminiTasks.id, existing.id))
            .returning();
          if (ut.refunded) {
            await this.applyTerminalRefundIfFailedOrCancelled(updated, ut.refunded, null);
          }
          void this.notifyGeminiTaskResult(existing.status, updated);
        }
      } catch {
        // non-fatal sync helper
      }
    }
  }

  public static async checkKeyUpstream(cdk: string, refresh = true): Promise<{
    product: string;
    total_uses: number;
    used_uses: number;
    remaining_uses: number;
    disabled: boolean;
    redeemable: boolean;
    maintenance?: { enabled: boolean; reason?: string };
    queue?: GeminiQueueInfo;
    tasks: any[];
  }> {
    const clean = normalizeKeyInput(cdk);
    const now = Date.now();
    let resData: any = null;
    try {
      const res = await this.upstreamRequest("POST", "/check", {
        cdk: clean,
        body: { refresh },
        timeoutMs: 12000,
      });
      resData = res.data;
    } catch (err: any) {
      if (err instanceof UpstreamApiError && err.status === 404) {
        const bal = await this.upstreamRequest("GET", "/balance", { cdk: clean, timeoutMs: 12000 });
        resData = bal.data;
      } else {
        throw err;
      }
    }

    if (resData?.queue) {
      cachedQueue = {
        data: {
          queued: Number(resData.queue.queued ?? 0),
          subscribing: Number(resData.queue.subscribing ?? 0),
          updated_at: Number(resData.queue.updated_at || Math.floor(now / 1000)),
        },
        fetchedAt: now,
      };
    }

    const payload = {
      product: String(resData?.product || "gemini_3_months"),
      total_uses: Number(resData?.total_uses ?? 0),
      used_uses: Number(resData?.used_uses ?? 0),
      remaining_uses: Number(resData?.remaining_uses ?? 0),
      disabled: Boolean(resData?.disabled),
      redeemable: resData?.redeemable !== false && !resData?.disabled,
      maintenance: resData?.maintenance,
      queue: resData?.queue,
      tasks: Array.isArray(resData?.tasks) ? resData.tasks : [],
    };
    cachedBalanceMap.set(hashGeminiKey(clean), { data: payload, fetchedAt: now });
    return payload;
  }

  public static async fetchBalance(cdk: string, force = false): Promise<{
    product: string;
    total_uses: number;
    used_uses: number;
    remaining_uses: number;
    disabled?: boolean;
    redeemable?: boolean;
    queue?: GeminiQueueInfo;
    tasks?: any[];
  }> {
    const clean = normalizeKeyInput(cdk);
    const cacheKey = hashGeminiKey(clean);
    const now = Date.now();
    const cached = cachedBalanceMap.get(cacheKey);
    if (!force && cached && now - cached.fetchedAt < 2500) {
      return cached.data;
    }
    return this.checkKeyUpstream(clean, force);
  }

  // =========================================================================
  // PARTNER KEYS VAULT (ADMIN)
  // =========================================================================

  public static async upsertPartnerKey(
    rawCdk: string,
    opts: { label?: string; notes?: string; verifyUpstream?: boolean } = {},
  ): Promise<GeminiPartnerKeyRow> {
    await this.ensureTables();
    const clean = normalizeKeyInput(rawCdk);
    if (!PARTNER_CDK_REGEX.test(clean)) {
      throw new Error("Invalid Partner CDK format. Partner keys must start with G3M-...");
    }

    const keyHash = hashGeminiKey(clean);
    const keyMask = maskGeminiKey(clean);
    const encrypted = encryptSensitive(clean);

    let totalUses = 0;
    let usedUses = 0;
    let remainingUses = 0;
    let status = "active";
    let product = "gemini_3_months";
    let verifiedUpstream = false;

    if (opts.verifyUpstream !== false) {
      try {
        const bal = await this.fetchBalance(clean, true);
        totalUses = bal.total_uses;
        usedUses = bal.used_uses;
        remainingUses = bal.remaining_uses;
        product = bal.product;
        status = remainingUses > 0 ? "active" : "exhausted";
        verifiedUpstream = true;
      } catch (err: any) {
        if (err instanceof UpstreamApiError && (err.status === 401 || err.status === 403)) {
          throw err;
        }
        // Upstream temporarily 503/maintenance/network error: still persist valid G3M-... key in DB for later sync
      }
    }

    const cfg = await this.getConfig();
    const activeProvider = normalizeProviderUrl(cfg.apiBaseUrl);

    const [existing] = await db
      .select()
      .from(geminiPartnerKeys)
      .where(eq(geminiPartnerKeys.keyHash, keyHash))
      .limit(1);

    if (existing) {
      const [updated] = await db
        .update(geminiPartnerKeys)
        .set({
          label: opts.label !== undefined ? opts.label : existing.label,
          notes: opts.notes !== undefined ? opts.notes : existing.notes,
          partnerCdkEncrypted: encrypted,
          keyMask,
          providerUrl: activeProvider,
          product: verifiedUpstream ? product : existing.product,
          totalUses: verifiedUpstream ? totalUses : existing.totalUses,
          usedUses: verifiedUpstream ? usedUses : existing.usedUses,
          remainingUses: verifiedUpstream ? remainingUses : existing.remainingUses,
          status: verifiedUpstream ? status : existing.status,
          lastCheckedAt: verifiedUpstream ? new Date() : existing.lastCheckedAt,
          updatedAt: new Date(),
        })
        .where(eq(geminiPartnerKeys.id, existing.id))
        .returning();
      return updated;
    }

    const [inserted] = await db
      .insert(geminiPartnerKeys)
      .values({
        label: opts.label || null,
        notes: opts.notes || null,
        partnerCdkEncrypted: encrypted,
        keyHash,
        keyMask,
        providerUrl: activeProvider,
        product,
        totalUses,
        usedUses,
        remainingUses,
        status,
        lastCheckedAt: verifiedUpstream ? new Date() : null,
      })
      .returning();
    return inserted;
  }

  private static async getLatestTasksMap(column: "client_link_id" | "partner_key_id"): Promise<Map<number, any>> {
    const colSql = column === "client_link_id" ? "client_link_id" : "partner_key_id";
    const res = await pool.query(
      `SELECT DISTINCT ON (${colSql})
         id, public_id, upstream_task_id, partner_key_id, client_link_id, email,
         status, status_text, error_code, message, refunded, queue_position, queue_total,
         eta_min_minutes, eta_max_minutes, created_at, updated_at
       FROM gemini_tasks
       WHERE ${colSql} IS NOT NULL
       ORDER BY ${colSql}, id DESC`,
    );
    const map = new Map<number, any>();
    for (const r of res.rows) {
      const key = Number(r[colSql]);
      if (key > 0) {
        map.set(key, {
          publicId: r.public_id,
          upstreamTaskId: r.upstream_task_id,
          email: r.email,
          status: r.status,
          statusText: r.status_text,
          errorCode: r.error_code,
          message: r.message,
          refunded: !!r.refunded,
          queuePosition: r.queue_position,
          queueTotal: r.queue_total,
          etaMinMinutes: r.eta_min_minutes ?? null,
          etaMaxMinutes: r.eta_max_minutes ?? null,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        });
      }
    }
    return map;
  }

  private static async getActiveTaskLinkIdSet(): Promise<Set<number>> {
    const res = await pool.query(
      `SELECT DISTINCT client_link_id FROM gemini_tasks
       WHERE client_link_id IS NOT NULL AND status IN ('pending', 'running', 'queued', 'unknown')`,
    );
    const set = new Set<number>();
    for (const r of res.rows) {
      if (r.client_link_id) set.add(Number(r.client_link_id));
    }
    return set;
  }

  private static async isLinkOrderActive(linkId: number): Promise<boolean> {
    const res = await pool.query(
      `SELECT 1 FROM gemini_tasks WHERE client_link_id = $1 AND status IN ('pending', 'running', 'queued', 'unknown') LIMIT 1`,
      [linkId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private static computeLinkTimerSnapshot(link: GeminiClientLinkRow, isOrderActive: boolean) {
    const hasTimer = link.idleLimitSeconds !== null && link.idleLimitSeconds !== undefined && link.idleLimitSeconds > 0;
    if (!hasTimer) {
      return {
        enabled: false,
        paused: isOrderActive,
        frozen: !!link.isFrozen,
        freeze_reason: link.freezeReason || null,
        limit_seconds: null as number | null,
        elapsed_seconds: 0,
        remaining_seconds: null as number | null,
        sync_at: Date.now(),
      };
    }

    const limitSec = Number(link.idleLimitSeconds);
    const baseElapsed = Math.max(0, Number(link.idleElapsedSeconds || 0));
    const canTick =
      !isOrderActive &&
      !link.isFrozen &&
      link.status === "active" &&
      link.usedUses < link.maxUses &&
      !!link.idleClockStartedAt;

    const liveDelta = canTick
      ? Math.max(0, Math.floor((Date.now() - new Date(link.idleClockStartedAt!).getTime()) / 1000))
      : 0;
    const elapsed = Math.min(limitSec, baseElapsed + liveDelta);
    const remaining = Math.max(0, limitSec - elapsed);

    return {
      enabled: true,
      paused: isOrderActive && !link.isFrozen,
      frozen: !!link.isFrozen,
      freeze_reason: link.freezeReason || null,
      limit_seconds: limitSec,
      elapsed_seconds: elapsed,
      remaining_seconds: remaining,
      sync_at: Date.now(),
    };
  }

  private static async pauseLinkIdleClock(linkId: number): Promise<void> {
    await pool.query(
      `UPDATE gemini_client_links
       SET idle_elapsed_seconds = CASE
             WHEN idle_clock_started_at IS NOT NULL THEN
               LEAST(
                 COALESCE(idle_limit_seconds, 2147483647),
                 idle_elapsed_seconds + GREATEST(0, EXTRACT(EPOCH FROM (NOW() - idle_clock_started_at))::int)
               )
             ELSE idle_elapsed_seconds
           END,
           idle_clock_started_at = NULL,
           updated_at = NOW()
       WHERE id = $1 AND idle_clock_started_at IS NOT NULL`,
      [linkId],
    );
  }

  private static async resumeLinkIdleClockIfIdle(linkId: number): Promise<void> {
    const active = await this.isLinkOrderActive(linkId);
    if (active) return;
    const [link] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, linkId)).limit(1);
    if (!link || link.idleLimitSeconds === null || link.idleLimitSeconds <= 0) return;
    if (link.isFrozen || link.status !== "active" || link.usedUses >= link.maxUses) return;

    if (link.idleElapsedSeconds >= link.idleLimitSeconds) {
      await db
        .update(geminiClientLinks)
        .set({
          isFrozen: true,
          freezeReason: "expired",
          frozenAt: new Date(),
          idleElapsedSeconds: link.idleLimitSeconds,
          idleClockStartedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(geminiClientLinks.id, linkId));
      return;
    }

    if (!link.idleClockStartedAt) {
      await db
        .update(geminiClientLinks)
        .set({ idleClockStartedAt: new Date(), updatedAt: new Date() })
        .where(eq(geminiClientLinks.id, linkId));
    }
  }

  private static async syncLinkFreezeAndExpiry(linkId: number): Promise<GeminiClientLinkRow | null> {
    const [link] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, linkId)).limit(1);
    if (!link) return null;
    if (link.idleLimitSeconds === null || link.idleLimitSeconds <= 0) return link;

    const isOrderActive = await this.isLinkOrderActive(link.id);
    if (isOrderActive) {
      if (link.idleClockStartedAt) {
        await this.pauseLinkIdleClock(link.id);
        const [refreshed] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, link.id)).limit(1);
        return refreshed || link;
      }
      return link;
    }

    const snap = this.computeLinkTimerSnapshot(link, false);
    if (!link.isFrozen && link.status === "active" && link.usedUses < link.maxUses && snap.remaining_seconds === 0) {
      const [frozen] = await db
        .update(geminiClientLinks)
        .set({
          isFrozen: true,
          freezeReason: "expired",
          frozenAt: new Date(),
          idleElapsedSeconds: link.idleLimitSeconds,
          idleClockStartedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(geminiClientLinks.id, link.id))
        .returning();
      return frozen || link;
    }

    if (!link.isFrozen && link.status === "active" && link.usedUses < link.maxUses && !link.idleClockStartedAt && (snap.remaining_seconds ?? 0) > 0) {
      const [resumed] = await db
        .update(geminiClientLinks)
        .set({ idleClockStartedAt: new Date(), updatedAt: new Date() })
        .where(eq(geminiClientLinks.id, link.id))
        .returning();
      return resumed || link;
    }

    return link;
  }

  public static async reconcileExpiredLinks(): Promise<void> {
    const candidates = await pool.query(
      `SELECT id FROM gemini_client_links
       WHERE is_frozen = FALSE
         AND status = 'active'
         AND used_uses < max_uses
         AND idle_limit_seconds IS NOT NULL
         AND idle_clock_started_at IS NOT NULL
         AND (idle_elapsed_seconds + GREATEST(0, EXTRACT(EPOCH FROM (NOW() - idle_clock_started_at))::int)) >= idle_limit_seconds
       LIMIT 100`,
    );
    for (const r of candidates.rows) {
      await this.syncLinkFreezeAndExpiry(Number(r.id)).catch(() => {});
    }
  }

  public static async listPartnerKeys(providerUrl?: string): Promise<
    Array<Omit<GeminiPartnerKeyRow, "partnerCdkEncrypted"> & { linkCount: number; latestTask: any | null }>
  > {
    await this.ensureTables();
    const [rows, links, latestTaskMap] = await Promise.all([
      db.select().from(geminiPartnerKeys).orderBy(desc(geminiPartnerKeys.createdAt)),
      db.select().from(geminiClientLinks),
      this.getLatestTasksMap("partner_key_id"),
    ]);
    const targetProvider = providerUrl ? normalizeProviderUrl(providerUrl) : null;
    const filteredRows = targetProvider
      ? rows.filter((r) => normalizeProviderUrl(r.providerUrl || LEGACY_GEMINI_API_BASE) === targetProvider)
      : rows;
    const countMap = new Map<number, number>();
    for (const l of links) {
      countMap.set(l.partnerKeyId, (countMap.get(l.partnerKeyId) || 0) + 1);
    }
    return filteredRows.map(({ partnerCdkEncrypted: _enc, ...rest }) => ({
      ...rest,
      linkCount: countMap.get(rest.id) || 0,
      latestTask: latestTaskMap.get(rest.id) || null,
    }));
  }

  public static async revealPartnerKey(id: number): Promise<string> {
    await this.ensureTables();
    const [row] = await db.select().from(geminiPartnerKeys).where(eq(geminiPartnerKeys.id, id)).limit(1);
    if (!row) throw new Error("Partner key not found");
    return decryptSensitive(row.partnerCdkEncrypted);
  }

  public static async syncPartnerKey(id: number): Promise<GeminiPartnerKeyRow> {
    await this.ensureTables();
    const [row] = await db.select().from(geminiPartnerKeys).where(eq(geminiPartnerKeys.id, id)).limit(1);
    if (!row) throw new Error("Partner key not found");
    const cdk = decryptSensitive(row.partnerCdkEncrypted);
    try {
      const bal = await this.fetchBalance(cdk, true);
      if (Array.isArray(bal.tasks) && bal.tasks.length > 0) {
        await this.syncUpstreamTaskRows(row.keyHash, row.keyMask, row.id, bal.tasks);
      }
      const nextStatus =
        row.status === "replaced" || row.status === "merged" || row.status === "split"
          ? row.status
          : bal.disabled
            ? "disabled"
            : bal.remaining_uses > 0
              ? "active"
              : "exhausted";
      const [updated] = await db
        .update(geminiPartnerKeys)
        .set({
          totalUses: bal.total_uses,
          usedUses: bal.used_uses,
          remainingUses: bal.remaining_uses,
          status: nextStatus,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(geminiPartnerKeys.id, id))
        .returning();
      return updated;
    } catch (err: any) {
      if (err instanceof UpstreamApiError && (err.status === 401 || err.status === 403)) {
        const [updated] = await db
          .update(geminiPartnerKeys)
          .set({
            status: err.status === 403 ? "disabled" : "invalid",
            lastCheckedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(geminiPartnerKeys.id, id))
          .returning();
        return updated;
      }
      throw err;
    }
  }

  public static async batchSyncAllPartnerKeys(): Promise<{
    synced: number;
    has_active: boolean;
    summary: { total: number; available: number; refunded: number; active: number; used: number; disabled: number; invalid: number };
    results: any[];
  }> {
    await this.ensureTables();
    const cfg = await this.getConfig();
    const targetProvider = normalizeProviderUrl(cfg.apiBaseUrl);
    const allActiveRows = await db
      .select()
      .from(geminiPartnerKeys)
      .where(inArray(geminiPartnerKeys.status, ["active", "exhausted", "disabled", "invalid"]));
    const activeRows = allActiveRows.filter(
      (r) => normalizeProviderUrl(r.providerUrl || LEGACY_GEMINI_API_BASE) === targetProvider,
    );
    const emptySummary = { total: 0, available: 0, refunded: 0, active: 0, used: 0, disabled: 0, invalid: 0 };
    if (!activeRows.length) return { synced: 0, has_active: false, summary: emptySummary, results: [] };

    const cdks = activeRows.map((r) => decryptSensitive(r.partnerCdkEncrypted));
    const allResults: any[] = [];
    const summary = { ...emptySummary };
    let hasActive = false;

    for (let offset = 0; offset < cdks.length; offset += 200) {
      const chunk = cdks.slice(offset, offset + 200);
      const chunkRows = activeRows.slice(offset, offset + 200);
      const res = await this.upstreamRequest("POST", "/batch/check", { body: { cdks: chunk, cursor: 0 } });
      if (res.data?.has_active) hasActive = true;
      const items = Array.isArray(res.data?.results) ? res.data.results : [];
      for (const item of items) {
        const idx = Number(item.line) - 1;
        const row = chunkRows[idx];
        if (!row) continue;
        const remaining = Number(item.remaining ?? 0);
        const isDisabled = item.error_code === "disabled_cdk" || Boolean(item.disabled);
        const activeTask = item.latest_task && ["pending", "running", "queued"].includes(String(item.latest_task.status || "").toLowerCase());
        if (activeTask) hasActive = true;
        const category = String(
          item.category ||
            (!item.ok
              ? isDisabled
                ? "disabled"
                : "invalid"
              : activeTask
                ? "active"
                : remaining > 0
                  ? "available"
                  : "used"),
        ).toLowerCase();

        summary.total += 1;
        if (category === "available") summary.available += 1;
        else if (category === "refunded") summary.refunded += 1;
        else if (category === "active") summary.active += 1;
        else if (category === "used") summary.used += 1;
        else if (category === "disabled" || isDisabled) summary.disabled += 1;
        else summary.invalid += 1;

        allResults.push({
          ...item,
          partnerKeyId: row.id,
          label: row.label,
          keyMask: item.key_mask || row.keyMask,
          category: isDisabled ? "disabled" : category,
          latest_task: item.latest_task
            ? {
                ...item.latest_task,
                eta_min_minutes: item.latest_task.eta_min_minutes ?? null,
                eta_max_minutes: item.latest_task.eta_max_minutes ?? null,
              }
            : null,
        });

        if (item.ok) {
          await db
            .update(geminiPartnerKeys)
            .set({
              totalUses: Number(item.total ?? 0),
              usedUses: Number(item.used ?? 0),
              remainingUses: remaining,
              status: isDisabled ? "disabled" : remaining > 0 ? "active" : "exhausted",
              lastCheckedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(geminiPartnerKeys.id, row.id));
          if (item.latest_task?.task_id) {
            await this.syncUpstreamTaskRows(row.keyHash, row.keyMask, row.id, [item.latest_task]);
          }
        } else {
          await db
            .update(geminiPartnerKeys)
            .set({
              status: isDisabled ? "disabled" : "invalid",
              lastCheckedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(geminiPartnerKeys.id, row.id));
        }
      }
    }
    return { synced: allResults.length, has_active: hasActive, summary, results: allResults };
  }

  public static async adminBatchCheckKeys(rawKeys: string[]): Promise<{
    total: number;
    valid: number;
    invalid: number;
    has_active: boolean;
    summary: { total: number; available: number; refunded: number; active: number; used: number; disabled: number; invalid: number };
    results: any[];
  }> {
    await this.ensureTables();
    const cleaned = Array.from(new Set(rawKeys.map(normalizeKeyInput).filter(Boolean))).slice(0, 200);
    const results: any[] = [];
    const summary = { total: 0, available: 0, refunded: 0, active: 0, used: 0, disabled: 0, invalid: 0 };
    let valid = 0;
    let invalid = 0;
    let hasActive = false;

    const directPairs: Array<{ idx: number; key: string }> = [];

    for (let i = 0; i < cleaned.length; i++) {
      const k = cleaned[i];
      if (!GEMINI_KEY_REGEX.test(k)) {
        summary.total += 1;
        summary.invalid += 1;
        invalid += 1;
        results.push({
          line: i + 1,
          key: k,
          key_mask: maskGeminiKey(k),
          ok: false,
          category: "invalid",
          error_code: "bad_key",
          message: "Invalid CDK format.",
        });
        continue;
      }

      if (/^YH-/i.test(k)) {
        const res = await this.checkKeyForPortal(k, true);
        const resolved = await this.resolveKeyForPortal(k).catch(() => null);
        let latestTask: any = null;
        if (resolved?.clientLinkRow) {
          const [lt] = await db
            .select()
            .from(geminiTasks)
            .where(eq(geminiTasks.clientLinkId, resolved.clientLinkRow.id))
            .orderBy(desc(geminiTasks.id))
            .limit(1);
          if (lt) {
            latestTask = {
              task_id: lt.upstreamTaskId || lt.publicId,
              status: lt.status,
              email: lt.email,
              queue_position: lt.queuePosition ?? null,
              queue_total: lt.queueTotal ?? null,
              eta_min_minutes: lt.etaMinMinutes ?? null,
              eta_max_minutes: lt.etaMaxMinutes ?? null,
            };
          }
        }
        const isActiveTask = latestTask && ["pending", "running", "queued"].includes(String(latestTask.status || "").toLowerCase());
        if (isActiveTask) hasActive = true;
        const category = !res.exists
          ? "invalid"
          : !res.active
            ? "disabled"
            : isActiveTask
              ? "active"
              : Number(res.credits ?? 0) > 0
                ? latestTask && (latestTask.status === "failed" || latestTask.status === "cancelled")
                  ? "refunded"
                  : "available"
                : "used";

        summary.total += 1;
        if (res.exists && res.active) valid += 1;
        else invalid += 1;
        (summary as any)[category] = ((summary as any)[category] || 0) + 1;

        results.push({
          line: i + 1,
          key: k,
          key_mask: maskGeminiKey(k),
          label: resolved?.clientLinkRow?.clientName || null,
          ok: Boolean(res.exists && res.active),
          category,
          total: Number(res.total ?? 0),
          used: Math.max(0, Number(res.total ?? 0) - Number(res.credits ?? 0)),
          remaining: Number(res.credits ?? 0),
          latest_task: latestTask,
          error_code: !res.exists ? "invalid_cdk" : !res.active ? "disabled_cdk" : undefined,
        });
      } else {
        directPairs.push({ idx: i, key: k });
      }
    }

    if (directPairs.length) {
      for (let off = 0; off < directPairs.length; off += 200) {
        const chunk = directPairs.slice(off, off + 200);
        const res = await this.upstreamRequest("POST", "/batch/check", {
          body: { cdks: chunk.map((c) => c.key), cursor: 0 },
        });
        if (res.data?.has_active) hasActive = true;
        const items = Array.isArray(res.data?.results) ? res.data.results : [];
        for (const item of items) {
          const chunkIdx = Number(item.line) - 1;
          const orig = chunk[chunkIdx];
          if (!orig) continue;
          const remaining = Number(item.remaining ?? 0);
          const isDisabled = item.error_code === "disabled_cdk" || Boolean(item.disabled);
          const activeTask = item.latest_task && ["pending", "running", "queued"].includes(String(item.latest_task.status || "").toLowerCase());
          if (activeTask) hasActive = true;
          const category = String(
            item.category ||
              (!item.ok
                ? isDisabled
                  ? "disabled"
                  : "invalid"
                : activeTask
                  ? "active"
                  : remaining > 0
                    ? "available"
                    : "used"),
          ).toLowerCase();
          const finalCat = isDisabled ? "disabled" : category;

          summary.total += 1;
          if (item.ok && !isDisabled) valid += 1;
          else invalid += 1;
          if (finalCat in summary) (summary as any)[finalCat] += 1;
          else summary.invalid += 1;

          results.push({
            ...item,
            line: orig.idx + 1,
            key: orig.key,
            key_mask: item.key_mask || maskGeminiKey(orig.key),
            category: finalCat,
            latest_task: item.latest_task
              ? {
                  ...item.latest_task,
                  eta_min_minutes: item.latest_task.eta_min_minutes ?? null,
                  eta_max_minutes: item.latest_task.eta_max_minutes ?? null,
                }
              : null,
          });
        }
      }
    }

    results.sort((a, b) => Number(a.line) - Number(b.line));
    return { total: results.length, valid, invalid, has_active: hasActive, summary, results };
  }

  public static async replacePartnerKey(id: number): Promise<{ newKey: GeminiPartnerKeyRow; rawNewCdk: string; migratedLinks: number }> {
    await this.ensureTables();
    const [oldRow] = await db.select().from(geminiPartnerKeys).where(eq(geminiPartnerKeys.id, id)).limit(1);
    if (!oldRow) throw new Error("Partner key not found");
    const oldCdk = decryptSensitive(oldRow.partnerCdkEncrypted);
    const res = await this.upstreamRequest("POST", "/cdk/replace", { cdk: oldCdk, body: {} });
    const issued = res.data?.keys?.[0];
    if (!issued?.cdk) throw new Error("Upstream did not return a replacement CDK");

    await db
      .update(geminiPartnerKeys)
      .set({ status: "replaced", remainingUses: 0, updatedAt: new Date() })
      .where(eq(geminiPartnerKeys.id, oldRow.id));

    const newKey = await this.upsertPartnerKey(issued.cdk, {
      label: oldRow.label ? `${oldRow.label} (Replaced)` : "Replaced Key",
      verifyUpstream: true,
    });

    const updatedLinks = await db
      .update(geminiClientLinks)
      .set({ partnerKeyId: newKey.id, updatedAt: new Date() })
      .where(and(eq(geminiClientLinks.partnerKeyId, oldRow.id), eq(geminiClientLinks.status, "active")))
      .returning();

    await db.insert(geminiCdkOperations).values({
      operationType: "replace",
      sourceKeysJson: [{ id: oldRow.id, keyMask: oldRow.keyMask }],
      outputKeysJson: [{ id: newKey.id, keyMask: newKey.keyMask, remaining: issued.remaining }],
      totalRemaining: Number(res.data?.total_remaining ?? issued.remaining ?? 0),
      performedBy: "admin",
      providerUrl: normalizeProviderUrl(oldRow.providerUrl || (await this.getConfig()).apiBaseUrl),
    });

    return { newKey, rawNewCdk: issued.cdk, migratedLinks: updatedLinks.length };
  }

  public static async mergePartnerKeys(ids: number[], label?: string): Promise<{ newKey: GeminiPartnerKeyRow; rawNewCdk: string; totalRemaining: number }> {
    await this.ensureTables();
    if (ids.length < 2 || ids.length > 100) {
      throw new Error("Select between 2 and 100 partner keys to merge");
    }
    const rows = await db.select().from(geminiPartnerKeys).where(inArray(geminiPartnerKeys.id, ids));
    if (rows.length < 2) throw new Error("At least 2 valid partner keys are required");
    const cdks = rows.map((r) => decryptSensitive(r.partnerCdkEncrypted));
    const [firstCdk, ...otherCdks] = cdks;

    const res = await this.upstreamRequest("POST", "/cdk/merge", {
      cdk: firstCdk,
      body: { cdks: otherCdks },
    });
    const issued = res.data?.keys?.[0];
    if (!issued?.cdk) throw new Error("Upstream did not return a merged CDK");

    await db
      .update(geminiPartnerKeys)
      .set({ status: "merged", remainingUses: 0, updatedAt: new Date() })
      .where(inArray(geminiPartnerKeys.id, rows.map((r) => r.id)));

    const newKey = await this.upsertPartnerKey(issued.cdk, {
      label: label || `Merged (${rows.length} keys)`,
      verifyUpstream: true,
    });

    await db
      .update(geminiClientLinks)
      .set({ partnerKeyId: newKey.id, updatedAt: new Date() })
      .where(and(inArray(geminiClientLinks.partnerKeyId, rows.map((r) => r.id)), eq(geminiClientLinks.status, "active")));

    await db.insert(geminiCdkOperations).values({
      operationType: "merge",
      sourceKeysJson: rows.map((r) => ({ id: r.id, keyMask: r.keyMask })),
      outputKeysJson: [{ id: newKey.id, keyMask: newKey.keyMask, remaining: issued.remaining }],
      totalRemaining: Number(res.data?.total_remaining ?? issued.remaining ?? 0),
      performedBy: "admin",
      providerUrl: normalizeProviderUrl(rows[0]?.providerUrl || (await this.getConfig()).apiBaseUrl),
    });

    return {
      newKey,
      rawNewCdk: issued.cdk,
      totalRemaining: Number(res.data?.total_remaining ?? issued.remaining ?? 0),
    };
  }

  public static async splitPartnerKey(
    id: number,
    opts: { quantity?: number; parts?: number[] },
  ): Promise<{ keys: Array<{ row: GeminiPartnerKeyRow; rawCdk: string; remaining: number }>; totalRemaining: number }> {
    await this.ensureTables();
    const [sourceRow] = await db.select().from(geminiPartnerKeys).where(eq(geminiPartnerKeys.id, id)).limit(1);
    if (!sourceRow) throw new Error("Partner key not found");
    const sourceCdk = decryptSensitive(sourceRow.partnerCdkEncrypted);

    const body =
      Array.isArray(opts.parts) && opts.parts.length >= 2
        ? { parts: opts.parts.map((n) => Number(n)) }
        : { quantity: Number(opts.quantity || 2) };

    const res = await this.upstreamRequest("POST", "/cdk/split", { cdk: sourceCdk, body });
    const issuedKeys: Array<{ cdk: string; remaining: number }> = Array.isArray(res.data?.keys) ? res.data.keys : [];
    if (!issuedKeys.length) throw new Error("Upstream did not return split CDKs");

    await db
      .update(geminiPartnerKeys)
      .set({ status: "split", remainingUses: 0, updatedAt: new Date() })
      .where(eq(geminiPartnerKeys.id, sourceRow.id));

    const saved: Array<{ row: GeminiPartnerKeyRow; rawCdk: string; remaining: number }> = [];
    for (let i = 0; i < issuedKeys.length; i++) {
      const k = issuedKeys[i];
      const row = await this.upsertPartnerKey(k.cdk, {
        label: sourceRow.label ? `${sourceRow.label} #${i + 1}` : `Split #${i + 1}`,
        verifyUpstream: false,
      });
      const [updated] = await db
        .update(geminiPartnerKeys)
        .set({
          totalUses: Number(k.remaining ?? 0),
          usedUses: 0,
          remainingUses: Number(k.remaining ?? 0),
          status: Number(k.remaining ?? 0) > 0 ? "active" : "exhausted",
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(geminiPartnerKeys.id, row.id))
        .returning();
      saved.push({ row: updated, rawCdk: k.cdk, remaining: Number(k.remaining ?? 0) });
    }

    await db.insert(geminiCdkOperations).values({
      operationType: "split",
      sourceKeysJson: [{ id: sourceRow.id, keyMask: sourceRow.keyMask }],
      outputKeysJson: saved.map((s) => ({ id: s.row.id, keyMask: s.row.keyMask, remaining: s.remaining })),
      totalRemaining: Number(res.data?.total_remaining ?? 0),
      performedBy: "admin",
      providerUrl: normalizeProviderUrl(sourceRow.providerUrl || (await this.getConfig()).apiBaseUrl),
    });

    return {
      keys: saved,
      totalRemaining: Number(res.data?.total_remaining ?? 0),
    };
  }

  public static async deletePartnerKey(id: number): Promise<void> {
    await this.ensureTables();
    await db.delete(geminiPartnerKeys).where(eq(geminiPartnerKeys.id, id));
  }

  // =========================================================================
  // CLIENT LINK GENERATOR (youuhost.com/service-activation-gemini-com-YH-...)
  // =========================================================================

  public static async generateClientLink(input: {
    partnerKeyId?: number;
    rawPartnerCdk?: string;
    partnerLabel?: string;
    clientName?: string;
    customTag?: string;
    maxUses?: number;
    notes?: string;
  }): Promise<{ link: GeminiClientLinkRow; partnerKey: Omit<GeminiPartnerKeyRow, "partnerCdkEncrypted"> }> {
    await this.ensureTables();

    let partnerRow: GeminiPartnerKeyRow | undefined;
    if (input.rawPartnerCdk && input.rawPartnerCdk.trim()) {
      partnerRow = await this.upsertPartnerKey(input.rawPartnerCdk.trim(), {
        label: input.partnerLabel || input.clientName || undefined,
        verifyUpstream: true,
      });
    } else if (input.partnerKeyId) {
      try {
        partnerRow = await this.syncPartnerKey(input.partnerKeyId);
      } catch (err: any) {
        if (err instanceof UpstreamApiError && (err.status === 401 || err.status === 403)) {
          throw err;
        }
        const [stored] = await db
          .select()
          .from(geminiPartnerKeys)
          .where(eq(geminiPartnerKeys.id, input.partnerKeyId))
          .limit(1);
        if (!stored) throw err;
        partnerRow = stored;
      }
    } else {
      throw new Error("Please select a Partner API Key or paste a valid G3M-... Partner CDK");
    }

    if (["disabled", "invalid", "merged", "replaced", "split"].includes(partnerRow.status)) {
      throw new Error(`Partner key ${partnerRow.keyMask} cannot be used (status: ${partnerRow.status})`);
    }
    if (partnerRow.status === "exhausted" && partnerRow.lastCheckedAt && partnerRow.remainingUses <= 0) {
      throw new Error(`Partner key ${partnerRow.keyMask} has 0 remaining uses (status: ${partnerRow.status})`);
    }

    const maxUses = Math.max(1, Math.floor(Number(input.maxUses || 1)));
    const accessKey = generateBrandedAccessKey(input.customTag);
    const fullSlug = `service-activation-gemini-com-${accessKey}`;
    const keyHash = hashGeminiKey(accessKey);

    const cfg = await this.getConfig();
    const activeProvider = normalizeProviderUrl(partnerRow.providerUrl || cfg.apiBaseUrl);

    const [created] = await db
      .insert(geminiClientLinks)
      .values({
        partnerKeyId: partnerRow.id,
        accessKey,
        keyHash,
        fullSlug,
        clientName: input.clientName?.trim() || null,
        maxUses,
        usedUses: 0,
        status: "active",
        isFrozen: false,
        idleLimitSeconds: DEFAULT_LINK_IDLE_LIMIT_SECONDS,
        idleElapsedSeconds: 0,
        idleClockStartedAt: new Date(),
        providerUrl: activeProvider,
        notes: input.notes?.trim() || null,
      })
      .returning();

    const { partnerCdkEncrypted: _enc, ...safePartner } = partnerRow;
    return { link: created, partnerKey: safePartner };
  }

  public static async listClientLinks(providerUrl?: string): Promise<any[]> {
    await this.ensureTables();
    await this.reconcileExpiredLinks().catch(() => {});
    const [links, pKeys, latestTaskMap, activeLinkIds] = await Promise.all([
      db.select().from(geminiClientLinks).orderBy(desc(geminiClientLinks.createdAt)),
      db.select().from(geminiPartnerKeys),
      this.getLatestTasksMap("client_link_id"),
      this.getActiveTaskLinkIdSet(),
    ]);
    const pMap = new Map<number, Omit<GeminiPartnerKeyRow, "partnerCdkEncrypted">>();
    for (const p of pKeys) {
      const { partnerCdkEncrypted: _enc, ...rest } = p;
      pMap.set(p.id, rest);
    }
    const targetProvider = providerUrl ? normalizeProviderUrl(providerUrl) : null;
    const filteredLinks = targetProvider
      ? links.filter((l) => {
          const effectiveProvider = l.providerUrl || pMap.get(l.partnerKeyId)?.providerUrl || LEGACY_GEMINI_API_BASE;
          return normalizeProviderUrl(effectiveProvider) === targetProvider;
        })
      : links;
    return filteredLinks.map((l) => ({
      ...l,
      partnerKey: pMap.get(l.partnerKeyId) || null,
      latestTask: latestTaskMap.get(l.id) || null,
      timer: this.computeLinkTimerSnapshot(l, activeLinkIds.has(l.id)),
    }));
  }

  public static async updateClientLink(
    id: number,
    patch: { status?: string; maxUses?: number; clientName?: string; notes?: string },
  ): Promise<GeminiClientLinkRow> {
    await this.ensureTables();
    const [existing] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, id)).limit(1);
    if (!existing) throw new Error("Client link not found");

    const nextMax = patch.maxUses !== undefined ? Math.max(existing.usedUses, Math.floor(Number(patch.maxUses))) : existing.maxUses;
    let nextStatus = patch.status ?? existing.status;
    if (patch.status === "active" && existing.usedUses >= nextMax) {
      throw new Error("All quota uses are already consumed; increase Max Uses first to reactivate.");
    }
    if (patch.status === undefined && nextMax > existing.usedUses && existing.status === "exhausted") {
      nextStatus = "active";
    }

    const [updated] = await db
      .update(geminiClientLinks)
      .set({
        status: nextStatus,
        maxUses: nextMax,
        clientName: patch.clientName !== undefined ? patch.clientName.trim() || null : existing.clientName,
        notes: patch.notes !== undefined ? patch.notes.trim() || null : existing.notes,
        updatedAt: new Date(),
      })
      .where(eq(geminiClientLinks.id, id))
      .returning();
    return updated;
  }

  /**
   * Cancels a generated client link from Admin: cancels any queued tasks tied to it and marks the link revoked.
   */
  public static async cancelClientLink(id: number): Promise<{ link: GeminiClientLinkRow; cancelledTasks: number }> {
    await this.ensureTables();
    const [existing] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, id)).limit(1);
    if (!existing) throw new Error("Client link not found");

    const queuedTasks = await db
      .select()
      .from(geminiTasks)
      .where(and(eq(geminiTasks.clientLinkId, id), inArray(geminiTasks.status, ["pending", "queued"])));

    let cancelledTasks = 0;
    for (const t of queuedTasks) {
      try {
        await this.adminCancelTask(t.publicId);
        cancelledTasks += 1;
      } catch {
        // Task may already be processing upstream; continue revoking link
      }
    }

    const [updated] = await db
      .update(geminiClientLinks)
      .set({
        status: "revoked",
        updatedAt: new Date(),
      })
      .where(eq(geminiClientLinks.id, id))
      .returning();

    return { link: updated, cancelledTasks };
  }

  public static async freezeClientLink(id: number, reason = "manual"): Promise<GeminiClientLinkRow> {
    await this.ensureTables();
    const [existing] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, id)).limit(1);
    if (!existing) throw new Error("Client link not found");

    await this.pauseLinkIdleClock(id);
    const [updated] = await db
      .update(geminiClientLinks)
      .set({
        isFrozen: true,
        freezeReason: reason,
        frozenAt: new Date(),
        idleClockStartedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(geminiClientLinks.id, id))
      .returning();
    return updated;
  }

  public static async unfreezeClientLink(id: number): Promise<GeminiClientLinkRow> {
    await this.ensureTables();
    const [existing] = await db.select().from(geminiClientLinks).where(eq(geminiClientLinks.id, id)).limit(1);
    if (!existing) throw new Error("Client link not found");

    const hasTimer = existing.idleLimitSeconds !== null && existing.idleLimitSeconds > 0;
    const isExpired = hasTimer && (existing.idleElapsedSeconds >= existing.idleLimitSeconds! || existing.freezeReason === "expired");
    const active = await this.isLinkOrderActive(id);
    const nextElapsed = isExpired ? 0 : existing.idleElapsedSeconds;
    const shouldTick = hasTimer && !active && existing.status === "active" && existing.usedUses < existing.maxUses;

    const [updated] = await db
      .update(geminiClientLinks)
      .set({
        isFrozen: false,
        freezeReason: null,
        frozenAt: null,
        idleElapsedSeconds: nextElapsed,
        idleClockStartedAt: shouldTick ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(geminiClientLinks.id, id))
      .returning();
    return updated;
  }

  public static async deleteClientLink(id: number): Promise<void> {
    await this.ensureTables();
    await db.delete(geminiClientLinks).where(eq(geminiClientLinks.id, id));
  }

  // =========================================================================
  // PORTAL RESOLUTION & EXECUTION (/api/gemini-portal/api/v1/*)
  // =========================================================================

  public static async resolveKeyForPortal(rawKey: string): Promise<{
    kind: "client_link" | "partner_cdk";
    presentedKey: string;
    keyHash: string;
    keyMask: string;
    partnerCdk: string;
    partnerKeyRow: GeminiPartnerKeyRow | null;
    clientLinkRow: GeminiClientLinkRow | null;
  } | null> {
    await this.ensureTables();
    const clean = normalizeKeyInput(rawKey);
    if (!GEMINI_KEY_REGEX.test(clean)) return null;
    const keyHash = hashGeminiKey(clean);

    // 1. Branded YouuHost Client Link (YH-...)
    if (/^YH-/i.test(clean)) {
      const [link] = await db
        .select()
        .from(geminiClientLinks)
        .where(eq(geminiClientLinks.keyHash, keyHash))
        .limit(1);
      if (!link) return null;

      const [partnerRow] = await db
        .select()
        .from(geminiPartnerKeys)
        .where(eq(geminiPartnerKeys.id, link.partnerKeyId))
        .limit(1);
      if (!partnerRow) return null;

      const partnerCdk = decryptSensitive(partnerRow.partnerCdkEncrypted);
      if (!partnerCdk) return null;

      await db
        .update(geminiClientLinks)
        .set({ lastAccessedAt: new Date() })
        .where(eq(geminiClientLinks.id, link.id));

      return {
        kind: "client_link",
        presentedKey: link.accessKey,
        keyHash: link.keyHash,
        keyMask: maskGeminiKey(link.accessKey),
        partnerCdk,
        partnerKeyRow: partnerRow,
        clientLinkRow: link,
      };
    }

    // 2. Direct Partner CDK (G3M-...)
    const [partnerRow] = await db
      .select()
      .from(geminiPartnerKeys)
      .where(eq(geminiPartnerKeys.keyHash, keyHash))
      .limit(1);

    return {
      kind: "partner_cdk",
      presentedKey: clean,
      keyHash,
      keyMask: maskGeminiKey(clean),
      partnerCdk: clean,
      partnerKeyRow: partnerRow || null,
      clientLinkRow: null,
    };
  }

  public static async checkKeyForPortal(rawKey: string, force = false) {
    const clean = normalizeKeyInput(rawKey);
    const resolved = await this.resolveKeyForPortal(clean);

    if (!resolved) {
      // Check if a G3M key was merged/replaced locally
      if (/^G3M-/i.test(clean)) {
        const kh = hashGeminiKey(clean);
        const [oldRow] = await db.select().from(geminiPartnerKeys).where(eq(geminiPartnerKeys.keyHash, kh)).limit(1);
        if (oldRow && (oldRow.status === "merged" || oldRow.status === "replaced")) {
          return { exists: false, msg: { code: "key_merged" } };
        }
      }
      return { exists: false };
    }

    if (resolved.kind === "client_link" && resolved.clientLinkRow && resolved.partnerKeyRow) {
      let link = resolved.clientLinkRow;
      if (link.status === "revoked") return { exists: false };

      // Self-heal: refund any failed/cancelled tasks, then check 24h pause-aware expiry/freeze state
      await this.reconcileClientLinkRefunds(link.id);
      const syncedLink = await this.syncLinkFreezeAndExpiry(link.id);
      if (syncedLink) link = syncedLink;

      const activeOrder = await this.isLinkOrderActive(link.id);
      const timer = this.computeLinkTimerSnapshot(link, activeOrder);
      let partnerRemaining = resolved.partnerKeyRow.remainingUses;
      let partnerStatus = resolved.partnerKeyRow.status;
      let syncedNow = false;
      try {
        const bal = await this.fetchBalance(resolved.partnerCdk, force);
        partnerRemaining = bal.remaining_uses;
        partnerStatus = bal.disabled ? "disabled" : bal.remaining_uses > 0 ? "active" : "exhausted";
        syncedNow = true;
        if (Array.isArray(bal.tasks) && bal.tasks.length > 0) {
          await this.syncUpstreamTaskRows(resolved.partnerKeyRow.keyHash, resolved.partnerKeyRow.keyMask, resolved.partnerKeyRow.id, bal.tasks);
          await this.syncUpstreamTaskRows(resolved.keyHash, resolved.keyMask, resolved.partnerKeyRow.id, bal.tasks);
        }
        await db
          .update(geminiPartnerKeys)
          .set({
            totalUses: bal.total_uses,
            usedUses: bal.used_uses,
            remainingUses: bal.remaining_uses,
            status: partnerStatus,
            lastCheckedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(geminiPartnerKeys.id, resolved.partnerKeyRow.id));
      } catch (err: any) {
        if (err instanceof UpstreamApiError && (err.status === 401 || err.status === 403)) {
          const isFrozenFallback = Boolean(link.isFrozen);
          return {
            exists: true,
            active: false,
            frozen: isFrozenFallback,
            freeze_reason: link.freezeReason || null,
            timer,
            credits: 0,
            total: link.maxUses,
            left: 0,
            cap: link.maxUses,
            msg: isFrozenFallback ? { code: "key_frozen" } : undefined,
          };
        }
      }
      const linkRemaining = Math.max(0, link.maxUses - link.usedUses);
      const pendingInitialSync = !syncedNow && resolved.partnerKeyRow.lastCheckedAt === null;
      const effectiveLeft = pendingInitialSync ? linkRemaining : Math.max(0, Math.min(linkRemaining, partnerRemaining));
      const isFrozen = Boolean(link.isFrozen);
      const isActive = !isFrozen && link.status === "active" && partnerStatus !== "disabled";

      return {
        exists: true,
        active: isActive,
        frozen: isFrozen,
        freeze_reason: link.freezeReason || null,
        timer,
        credits: effectiveLeft,
        total: link.maxUses,
        left: effectiveLeft,
        cap: link.maxUses,
        msg: isFrozen ? { code: "key_frozen" } : undefined,
      };
    }

    // Direct Partner CDK
    if (resolved.partnerKeyRow && (resolved.partnerKeyRow.status === "merged" || resolved.partnerKeyRow.status === "replaced")) {
      return { exists: false, msg: { code: "key_merged" } };
    }

    try {
      const bal = await this.fetchBalance(resolved.partnerCdk, force);
      if (Array.isArray(bal.tasks) && bal.tasks.length > 0) {
        await this.syncUpstreamTaskRows(resolved.keyHash, resolved.keyMask, resolved.partnerKeyRow?.id ?? null, bal.tasks);
      }
      const nextStatus = bal.disabled ? "disabled" : bal.remaining_uses > 0 ? "active" : "exhausted";
      if (resolved.partnerKeyRow) {
        await db
          .update(geminiPartnerKeys)
          .set({
            totalUses: bal.total_uses,
            usedUses: bal.used_uses,
            remainingUses: bal.remaining_uses,
            status: nextStatus,
            lastCheckedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(geminiPartnerKeys.id, resolved.partnerKeyRow.id));
      } else {
        // Persist verified direct portal keys into PostgreSQL so History & Vault track them automatically
        await this.upsertPartnerKey(resolved.partnerCdk, {
          label: "Portal Direct Key",
          verifyUpstream: false,
        }).then(async (savedRow) => {
          await db
            .update(geminiPartnerKeys)
            .set({
              product: bal.product,
              totalUses: bal.total_uses,
              usedUses: bal.used_uses,
              remainingUses: bal.remaining_uses,
              status: nextStatus,
              lastCheckedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(geminiPartnerKeys.id, savedRow.id));
        }).catch(() => {});
      }
      return {
        exists: true,
        active: !bal.disabled,
        credits: bal.remaining_uses,
        total: bal.total_uses,
        left: bal.remaining_uses,
        cap: bal.total_uses,
      };
    } catch (err: any) {
      if (err instanceof UpstreamApiError) {
        if (err.status === 401) return { exists: false };
        if (err.status === 403) return { exists: true, active: false, credits: 0, total: 0, left: 0, cap: 0 };
      }
      throw err;
    }
  }

  private static async reserveClientLinkUse(linkId: number): Promise<boolean> {
    const res = await pool.query(
      `UPDATE gemini_client_links
       SET used_uses = used_uses + 1,
           status = CASE WHEN used_uses + 1 >= max_uses THEN 'exhausted' ELSE status END,
           updated_at = NOW()
       WHERE id = $1 AND status = 'active' AND is_frozen = FALSE AND used_uses < max_uses
       RETURNING id`,
      [linkId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private static async releaseClientLinkUse(linkId: number): Promise<void> {
    await pool.query(
      `UPDATE gemini_client_links
       SET used_uses = GREATEST(0, used_uses - 1),
           status = CASE WHEN status IN ('exhausted', 'disabled') AND GREATEST(0, used_uses - 1) < max_uses THEN 'active' ELSE status END,
           updated_at = NOW()
       WHERE id = $1`,
      [linkId],
    );
    await this.resumeLinkIdleClockIfIdle(linkId).catch(() => {});
  }

  private static async markTaskRefundedIfEligible(task: GeminiTaskRow): Promise<void> {
    if (task.refunded) return;
    const upd = await pool.query(
      `UPDATE gemini_tasks SET refunded = TRUE, updated_at = NOW() WHERE id = $1 AND refunded = FALSE RETURNING id`,
      [task.id],
    );
    if ((upd.rowCount ?? 0) > 0 && task.clientLinkId) {
      await this.releaseClientLinkUse(task.clientLinkId);
    }
  }

  /**
   * Ensures any failed or cancelled task refunds its client link quota slot, manages idle clock state, and clears cache.
   */
  private static async applyTerminalRefundIfFailedOrCancelled(
    updated: GeminiTaskRow,
    upstreamRefunded?: unknown,
    partnerCdk?: string | null,
  ): Promise<void> {
    const st = String(updated.status || "").toLowerCase();
    if (st === "success") {
      if (updated.clientLinkId) {
        await this.pauseLinkIdleClock(updated.clientLinkId).catch(() => {});
      }
      return;
    }
    if (st === "failed" || st === "cancelled" || Boolean(upstreamRefunded)) {
      await this.markTaskRefundedIfEligible(updated);
      updated.refunded = true;
      if (updated.clientLinkId) {
        await this.resumeLinkIdleClockIfIdle(updated.clientLinkId).catch(() => {});
      }
      if (partnerCdk) {
        cachedBalanceMap.delete(hashGeminiKey(partnerCdk));
      }
    }
  }

  /**
   * Reconciles any failed or cancelled tasks that have not yet released their client link quota slot.
   */
  public static async reconcileClientLinkRefunds(clientLinkId?: number): Promise<number> {
    const cond = clientLinkId
      ? and(
          eq(geminiTasks.clientLinkId, clientLinkId),
          inArray(geminiTasks.status, ["failed", "cancelled"]),
          eq(geminiTasks.refunded, false),
        )
      : and(inArray(geminiTasks.status, ["failed", "cancelled"]), eq(geminiTasks.refunded, false));

    const rows = await db.select().from(geminiTasks).where(cond).limit(200);
    for (const r of rows) {
      await this.markTaskRefundedIfEligible(r);
    }

    if (clientLinkId) {
      await pool.query(
        `UPDATE gemini_client_links
         SET status = 'active', updated_at = NOW()
         WHERE id = $1 AND status IN ('exhausted', 'disabled') AND used_uses < max_uses`,
        [clientLinkId],
      );
    }
    return rows.length;
  }

  public static async submitPortalOrder(input: {
    key: string;
    email: string;
    password: string;
    totp?: string;
    method?: string;
    codes?: string[];
  }): Promise<{ created?: Array<{ id: string; email: string }>; rejected?: any[]; uncertain?: boolean; since?: number }> {
    const resolved = await this.resolveKeyForPortal(input.key);
    if (!resolved) {
      throw new UpstreamApiError(401, "key_missing", "Invalid or unknown CDK key.");
    }

    const email = input.email.trim();
    const isBackup = input.method === "backup" || (Array.isArray(input.codes) && input.codes.length > 0);
    const normalizedCodes = isBackup ? (input.codes || []).map((c) => normalizeBackupCode(c)) : [];
    if (isBackup && !areValidBackupCodePair(normalizedCodes)) {
      throw new UpstreamApiError(
        400,
        "backup_bad",
        "Two distinct real 8-digit Google backup codes are required (not 6-digit codes or sample codes like 12345678 / 87654321).",
      );
    }

    // Check active duplicate task locally
    const activeExisting = await db
      .select()
      .from(geminiTasks)
      .where(
        and(
          eq(geminiTasks.keyHash, resolved.keyHash),
          ilike(geminiTasks.email, email),
          inArray(geminiTasks.status, ["pending", "running"]),
        ),
      )
      .limit(1);

    if (activeExisting.length) {
      throw new UpstreamApiError(409, "in_progress", "An activation for this account is already in progress.", {
        order: activeExisting[0].publicId,
        localVerified: true,
      });
    }

    // Reserve credit on client link atomically (strictly blocks paused, revoked, frozen, and expired links)
    let reservedLinkId: number | null = null;
    if (resolved.kind === "client_link" && resolved.clientLinkRow) {
      const freshLink = (await this.syncLinkFreezeAndExpiry(resolved.clientLinkRow.id)) || resolved.clientLinkRow;
      if (freshLink.status === "paused" || freshLink.status === "revoked") {
        throw new UpstreamApiError(403, "key_disabled", "This activation link is disabled.");
      }
      if (freshLink.isFrozen) {
        throw new UpstreamApiError(403, "key_frozen", "This activation link is frozen and cannot accept submissions.");
      }
      const ok = await this.reserveClientLinkUse(freshLink.id);
      if (!ok) {
        throw new UpstreamApiError(409, "no_credit", "No remaining activations on this link.");
      }
      reservedLinkId = freshLink.id;
      await this.pauseLinkIdleClock(reservedLinkId).catch(() => {});
    }

    const idempotencyKey = crypto.randomUUID();
    const upstreamBody = isBackup
      ? {
          email,
          password: input.password,
          verification_method: "backup_code",
          backup_code_1: normalizedCodes[0],
          backup_code_2: normalizedCodes[1],
        }
      : {
          email,
          password: input.password,
          verification_method: "authenticator",
          secret_key: String(input.totp || "").toUpperCase(),
        };

    try {
      const up = await this.upstreamRequest("POST", "/tasks", {
        cdk: resolved.partnerCdk,
        body: upstreamBody,
        idempotencyKey,
        timeoutMs: 25000,
      });

      const t = up.data?.task;
      const isDuplicate = !!up.data?.duplicate;

      // Upstream duplicate returned existing task without consuming a new use -> refund link reservation
      if (isDuplicate && reservedLinkId) {
        await this.releaseClientLinkUse(reservedLinkId);
        reservedLinkId = null;
      }

      if (!t?.task_id) {
        if (reservedLinkId) await this.releaseClientLinkUse(reservedLinkId);
        return { uncertain: true, since: Math.floor(Date.now() / 1000) };
      }

      // Check upstream task ID across ALL tasks so a shared Partner CDK NEVER leaks or duplicates across client links
      const existingByUpstream = await db
        .select()
        .from(geminiTasks)
        .where(eq(geminiTasks.upstreamTaskId, Number(t.task_id)))
        .limit(5);

      const existingSameKey = existingByUpstream.find((r) => r.keyHash === resolved.keyHash);
      if (existingSameKey) {
        if (isDuplicate && ["success", "failed", "cancelled"].includes(existingSameKey.status)) {
          throw new UpstreamApiError(409, "dup_account", "This account already has a completed task on this key.", {
            order: mapTaskToPortalJson(existingSameKey),
            localVerified: true,
          });
        }
        return { created: [{ id: existingSameKey.publicId, email: existingSameKey.email }], rejected: [] };
      }

      if (existingByUpstream.length > 0 || (isDuplicate && resolved.kind === "client_link")) {
        // Task belongs to a different link or historical Partner CDK activation: strictly isolate and refund any link reservation
        if (reservedLinkId) {
          await this.releaseClientLinkUse(reservedLinkId);
          reservedLinkId = null;
        }
        throw new UpstreamApiError(
          409,
          "dup_account",
          "This Google account already has an activation record and cannot be resubmitted on this link.",
        );
      }

      // Ensure direct Partner CDK is also persisted in gemini_partner_keys when a task is created
      let linkedPartnerKeyId = resolved.partnerKeyRow?.id ?? null;
      if (!linkedPartnerKeyId && resolved.kind === "partner_cdk") {
        const autoSaved = await this.upsertPartnerKey(resolved.partnerCdk, {
          label: "Portal Direct Key",
          verifyUpstream: false,
        }).catch(() => null);
        if (autoSaved) linkedPartnerKeyId = autoSaved.id;
      }

      const cfg = await this.getConfig();
      const taskProviderUrl = normalizeProviderUrl(
        resolved.clientLinkRow?.providerUrl || resolved.partnerKeyRow?.providerUrl || cfg.apiBaseUrl,
      );
      const publicId = makeTaskPublicId(Number(t.task_id));
      const [saved] = await db
        .insert(geminiTasks)
        .values({
          publicId,
          upstreamTaskId: Number(t.task_id),
          partnerKeyId: linkedPartnerKeyId,
          clientLinkId: resolved.clientLinkRow?.id ?? null,
          keyHash: resolved.keyHash,
          keyMask: resolved.keyMask,
          email: t.email || email,
          verificationMethod: isBackup ? "backup_code" : "authenticator",
          idempotencyKey,
          status: String(t.status || "pending"),
          queuePosition: t.queue_position ?? null,
          queueTotal: t.queue_total ?? null,
          etaMinMinutes: t.eta_min_minutes ?? null,
          etaMaxMinutes: t.eta_max_minutes ?? null,
          providerUrl: taskProviderUrl,
          refunded: false,
          charged: 1,
          lastSyncedAt: new Date(),
        })
        .returning();

      if (linkedPartnerKeyId && t.remaining_uses !== undefined) {
        await db
          .update(geminiPartnerKeys)
          .set({
            remainingUses: Number(t.remaining_uses),
            status: Number(t.remaining_uses) > 0 ? "active" : "exhausted",
            updatedAt: new Date(),
          })
          .where(eq(geminiPartnerKeys.id, linkedPartnerKeyId));
      }

      cachedBalanceMap.delete(hashGeminiKey(resolved.partnerCdk));
      await this.applyTerminalRefundIfFailedOrCancelled(saved, t.refunded, resolved.partnerCdk);
      if (["success", "failed"].includes(String(saved.status || "").toLowerCase())) {
        void this.notifyGeminiTaskResult("pending", saved);
      }
      return { created: [{ id: saved.publicId, email: saved.email }], rejected: [] };
    } catch (err: any) {
      if (err instanceof UpstreamApiError) {
        if (err.errorCode === "submission_outcome_unknown" || err.status === 202 || err.status === 504) {
          // Uncertain: keep reservation for now; reconciliation/sync will settle it
          return { uncertain: true, since: Math.floor(Date.now() / 1000) };
        }
        if (reservedLinkId) {
          await this.releaseClientLinkUse(reservedLinkId);
        }
        throw err;
      }
      if (reservedLinkId) {
        await this.releaseClientLinkUse(reservedLinkId);
      }
      throw err;
    }
  }

  public static async syncTaskRow(task: GeminiTaskRow, force = false): Promise<GeminiTaskRow> {
    if (!task.upstreamTaskId) return task;
    if (["success", "failed", "cancelled"].includes(task.status)) return task;

    const now = Date.now();
    const lastSync = task.lastSyncedAt ? new Date(task.lastSyncedAt).getTime() : 0;
    if (!force && now - lastSync < 2500) {
      return task;
    }

    let partnerCdk: string | null = null;
    if (task.partnerKeyId) {
      const [pk] = await db
        .select()
        .from(geminiPartnerKeys)
        .where(eq(geminiPartnerKeys.id, task.partnerKeyId))
        .limit(1);
      if (pk) partnerCdk = decryptSensitive(pk.partnerCdkEncrypted);
    }
    if (!partnerCdk) return task;

    const lockKey = `task_${task.id}`;
    const existingSync = syncInFlightMap.get(lockKey);
    if (existingSync) return existingSync;

    const p = (async () => {
      try {
        const res = await this.upstreamRequest("GET", `/tasks/${task.upstreamTaskId}`, {
          cdk: partnerCdk!,
          timeoutMs: 12000,
        });
        const t = res.data?.task;
        if (!t) return task;

        const nextStatus = String(t.status || task.status);
        const isTerminal = ["success", "failed", "cancelled"].includes(nextStatus.toLowerCase());
        const [updated] = await db
          .update(geminiTasks)
          .set({
            status: nextStatus,
            statusText: t.message || t.status_text || task.statusText,
            errorCode: t.error_code ?? task.errorCode,
            message: t.message ?? task.message,
            resultUrl: t.result_url ?? task.resultUrl,
            queuePosition: t.queue_position ?? (isTerminal ? null : task.queuePosition),
            queueTotal: t.queue_total ?? task.queueTotal,
            etaMinMinutes: isTerminal ? null : (t.eta_min_minutes ?? task.etaMinMinutes),
            etaMaxMinutes: isTerminal ? null : (t.eta_max_minutes ?? task.etaMaxMinutes),
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(geminiTasks.id, task.id))
          .returning();

        await this.applyTerminalRefundIfFailedOrCancelled(updated, t.refunded, partnerCdk);
        void this.notifyGeminiTaskResult(task.status, updated);
        if (task.partnerKeyId && t.remaining_uses !== undefined) {
          await db
            .update(geminiPartnerKeys)
            .set({
              remainingUses: Number(t.remaining_uses),
              status: Number(t.remaining_uses) > 0 ? "active" : "exhausted",
              updatedAt: new Date(),
            })
            .where(eq(geminiPartnerKeys.id, task.partnerKeyId));
        }
        return updated;
      } catch {
        return task;
      } finally {
        syncInFlightMap.delete(lockKey);
      }
    })();

    syncInFlightMap.set(lockKey, p);
    return p;
  }

  public static async syncMultipleTasks(tasks: GeminiTaskRow[]): Promise<GeminiTaskRow[]> {
    const active = tasks.filter((t) => {
      if (!t.upstreamTaskId || ["success", "failed", "cancelled"].includes(t.status)) return false;
      const last = t.lastSyncedAt ? new Date(t.lastSyncedAt).getTime() : 0;
      return Date.now() - last >= 2500;
    });
    if (!active.length) return tasks;

    const partnerIds = Array.from(new Set(active.map((t) => t.partnerKeyId).filter((x): x is number => !!x)));
    const pkRows = partnerIds.length
      ? await db.select().from(geminiPartnerKeys).where(inArray(geminiPartnerKeys.id, partnerIds))
      : [];
    const cdkByPartnerId = new Map<number, string>();
    for (const r of pkRows) {
      cdkByPartnerId.set(r.id, decryptSensitive(r.partnerCdkEncrypted));
    }

    const batchPayload: Array<{ cdk: string; task_id: number }> = [];
    const byUpstreamKey = new Map<string, GeminiTaskRow>();
    for (const t of active.slice(0, 200)) {
      const cdk = t.partnerKeyId ? cdkByPartnerId.get(t.partnerKeyId) : undefined;
      if (cdk && t.upstreamTaskId) {
        batchPayload.push({ cdk, task_id: t.upstreamTaskId });
        byUpstreamKey.set(`${t.upstreamTaskId}:${t.partnerKeyId}`, t);
      }
    }

    if (!batchPayload.length) return tasks;

    try {
      const res = await this.upstreamRequest("POST", "/batch/status", {
        body: { tasks: batchPayload, cursor: 0 },
        timeoutMs: 15000,
      });
      const updatedList = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
      const updatedByPublicId = new Map<string, GeminiTaskRow>();

      for (const ut of updatedList) {
        const matched = active.find((a) => a.upstreamTaskId === Number(ut.task_id));
        if (!matched) continue;
        const nextStatus = String(ut.status || matched.status);
        const isTerminal = ["success", "failed", "cancelled"].includes(nextStatus.toLowerCase());
        const [updated] = await db
          .update(geminiTasks)
          .set({
            status: nextStatus,
            statusText: ut.status_text ?? matched.statusText,
            errorCode: ut.error_code ?? matched.errorCode,
            message: ut.status_text ?? matched.message,
            queuePosition: ut.queue_position ?? (isTerminal ? null : matched.queuePosition),
            queueTotal: ut.queue_total ?? matched.queueTotal,
            etaMinMinutes: isTerminal ? null : (ut.eta_min_minutes ?? matched.etaMinMinutes),
            etaMaxMinutes: isTerminal ? null : (ut.eta_max_minutes ?? matched.etaMaxMinutes),
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(geminiTasks.id, matched.id))
          .returning();
        const cdkForTask = matched.partnerKeyId ? cdkByPartnerId.get(matched.partnerKeyId) : undefined;
        await this.applyTerminalRefundIfFailedOrCancelled(updated, ut.refunded, cdkForTask);
        void this.notifyGeminiTaskResult(matched.status, updated);
        updatedByPublicId.set(updated.publicId, updated);
      }

      return tasks.map((t) => updatedByPublicId.get(t.publicId) || t);
    } catch {
      return tasks;
    }
  }

  public static async listPortalOrders(input: { key: string; q?: string; page?: number; size?: number }) {
    const resolved = await this.resolveKeyForPortal(input.key);
    if (!resolved) {
      throw new UpstreamApiError(401, "key_missing", "Invalid or unknown CDK key.");
    }

    const q = String(input.q || "").trim();
    const page = Math.max(1, Number(input.page || 1));
    const size = Math.min(100, Math.max(1, Number(input.size || 20)));

    // For direct raw G3M-... keys that are not stored in our DB yet (or also stored), sync latest tasks from upstream
    if (resolved.kind === "partner_cdk") {
      const cacheKey = `list_${resolved.keyHash}`;
      const last = cachedTaskListMap.get(cacheKey)?.fetchedAt || 0;
      if (Date.now() - last >= 2500) {
        cachedTaskListMap.set(cacheKey, { fetchedAt: Date.now() });
        try {
          const up = await this.upstreamRequest("GET", "/tasks?limit=100", { cdk: resolved.partnerCdk, timeoutMs: 12000 });
          const tasks = Array.isArray(up.data?.tasks) ? up.data.tasks : [];
          for (const ut of tasks) {
            const [existing] = await db
              .select()
              .from(geminiTasks)
              .where(
                and(
                  eq(geminiTasks.upstreamTaskId, Number(ut.task_id)),
                  eq(geminiTasks.keyHash, resolved.keyHash),
                ),
              )
              .limit(1);
            if (existing) {
              const nextStatus = String(ut.status || existing.status);
              const isTerminal = ["success", "failed", "cancelled"].includes(nextStatus.toLowerCase());
              const [updated] = await db
                .update(geminiTasks)
                .set({
                  status: nextStatus,
                  statusText: ut.status_text ?? existing.statusText,
                  errorCode: ut.error_code ?? existing.errorCode,
                  queuePosition: ut.queue_position ?? (isTerminal ? null : existing.queuePosition),
                  queueTotal: ut.queue_total ?? existing.queueTotal,
                  etaMinMinutes: isTerminal ? null : (ut.eta_min_minutes ?? existing.etaMinMinutes),
                  etaMaxMinutes: isTerminal ? null : (ut.eta_max_minutes ?? existing.etaMaxMinutes),
                  lastSyncedAt: new Date(),
                  updatedAt: new Date(),
                })
                .where(eq(geminiTasks.id, existing.id))
                .returning();
              await this.applyTerminalRefundIfFailedOrCancelled(updated, ut.refunded, resolved.partnerCdk);
              void this.notifyGeminiTaskResult(existing.status, updated);
            } else {
              await db.insert(geminiTasks).values({
                publicId: makeTaskPublicId(Number(ut.task_id)),
                upstreamTaskId: Number(ut.task_id),
                partnerKeyId: resolved.partnerKeyRow?.id ?? null,
                clientLinkId: null,
                keyHash: resolved.keyHash,
                keyMask: resolved.keyMask,
                email: ut.email || "unknown@gmail.com",
                verificationMethod: "authenticator",
                idempotencyKey: `sync-${resolved.keyHash.slice(0, 12)}-${ut.task_id}`,
                status: String(ut.status || "pending"),
                statusText: ut.status_text ?? null,
                errorCode: ut.error_code ?? null,
                refunded: !!ut.refunded,
                charged: 1,
                queuePosition: ut.queue_position ?? null,
                queueTotal: ut.queue_total ?? null,
                etaMinMinutes: ut.eta_min_minutes ?? null,
                etaMaxMinutes: ut.eta_max_minutes ?? null,
                providerUrl: normalizeProviderUrl(resolved.partnerKeyRow?.providerUrl || (await this.getConfig()).apiBaseUrl),
                lastSyncedAt: new Date(),
              });
            }
          }
        } catch {
          // fall back to local DB rows
        }
      }
    }

    const cond = resolved.clientLinkRow
      ? q
        ? and(eq(geminiTasks.clientLinkId, resolved.clientLinkRow.id), ilike(geminiTasks.email, `%${q}%`))
        : eq(geminiTasks.clientLinkId, resolved.clientLinkRow.id)
      : q
        ? and(eq(geminiTasks.keyHash, resolved.keyHash), ilike(geminiTasks.email, `%${q}%`))
        : eq(geminiTasks.keyHash, resolved.keyHash);

    const allRows = await db.select().from(geminiTasks).where(cond).orderBy(desc(geminiTasks.createdAt));
    const total = allRows.length;
    const slice = allRows.slice((page - 1) * size, page * size);
    const synced = await this.syncMultipleTasks(slice);

    return {
      total,
      items: synced.map(mapTaskToPortalJson),
    };
  }

  public static async getSinglePortalOrder(publicId: string) {
    await this.ensureTables();
    const [task] = await db.select().from(geminiTasks).where(eq(geminiTasks.publicId, publicId)).limit(1);
    if (!task) return null;
    const synced = await this.syncTaskRow(task);
    return mapTaskToPortalJson(synced);
  }

  public static async getBatchPortalOrderStatus(ids: string[]) {
    await this.ensureTables();
    const cleanIds = ids.filter((x) => typeof x === "string" && /^[A-Za-z0-9-]{8,64}$/.test(x)).slice(0, 200);
    if (!cleanIds.length) return [];
    const rows = await db.select().from(geminiTasks).where(inArray(geminiTasks.publicId, cleanIds));
    const synced = await this.syncMultipleTasks(rows);
    return synced.map(mapTaskToPortalJson);
  }

  public static async cancelPortalOrder(publicId: string, presentedKey: string) {
    const resolved = await this.resolveKeyForPortal(presentedKey);
    if (!resolved) {
      throw new UpstreamApiError(401, "key_missing", "Invalid or unknown key.");
    }
    const [task] = await db
      .select()
      .from(geminiTasks)
      .where(and(eq(geminiTasks.publicId, publicId), eq(geminiTasks.keyHash, resolved.keyHash)))
      .limit(1);

    if (!task || !task.upstreamTaskId) {
      throw new UpstreamApiError(404, "task_missing", "Task not found for this key.");
    }

    const res = await this.upstreamRequest("POST", `/tasks/${task.upstreamTaskId}/cancel`, {
      cdk: resolved.partnerCdk,
      body: {},
    });

    const [updated] = await db
      .update(geminiTasks)
      .set({
        status: "cancelled",
        errorCode: "cancelled",
        message: res.data?.task?.message || "Cancelled",
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(geminiTasks.id, task.id))
      .returning();

    await this.markTaskRefundedIfEligible(updated);
    updated.refunded = true;
    cachedBalanceMap.delete(hashGeminiKey(resolved.partnerCdk));

    return mapTaskToPortalJson(updated);
  }

  public static async adminCancelTask(publicId: string) {
    await this.ensureTables();
    const [task] = await db.select().from(geminiTasks).where(eq(geminiTasks.publicId, publicId)).limit(1);
    if (!task || !task.upstreamTaskId) {
      throw new Error("Task not found");
    }
    if (!task.partnerKeyId) {
      throw new Error("Partner key is not stored locally for this task");
    }
    const partnerCdk = await this.revealPartnerKey(task.partnerKeyId);
    const resUp = await this.upstreamRequest("POST", `/tasks/${task.upstreamTaskId}/cancel`, {
      cdk: partnerCdk,
      body: {},
    });
    const [updated] = await db
      .update(geminiTasks)
      .set({
        status: "cancelled",
        errorCode: "cancelled",
        message: resUp.data?.task?.message || "Cancelled by admin",
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(geminiTasks.id, task.id))
      .returning();

    await this.markTaskRefundedIfEligible(updated);
    cachedBalanceMap.delete(hashGeminiKey(partnerCdk));
    return updated;
  }

  public static async portalBatchCheckKeys(keys: string[]) {
    const cleanKeys = keys.map(normalizeKeyInput).slice(0, 200);
    const items: any[] = [];
    const directPairs: Array<{ idx: number; key: string }> = [];

    for (let i = 0; i < cleanKeys.length; i++) {
      const k = cleanKeys[i];
      if (!GEMINI_KEY_REGEX.test(k)) {
        return { badKeyIndex: i };
      }
      if (/^YH-/i.test(k)) {
        const res = await this.checkKeyForPortal(k, false);
        const resolved = await this.resolveKeyForPortal(k).catch(() => null);
        let latestTask: any = null;
        if (resolved?.clientLinkRow) {
          const [lt] = await db
            .select()
            .from(geminiTasks)
            .where(eq(geminiTasks.clientLinkId, resolved.clientLinkRow.id))
            .orderBy(desc(geminiTasks.id))
            .limit(1);
          if (lt) {
            latestTask = {
              status: lt.status,
              queue_position: lt.queuePosition ?? null,
              queue_total: lt.queueTotal ?? null,
              eta_min_minutes: lt.etaMinMinutes ?? null,
              eta_max_minutes: lt.etaMaxMinutes ?? null,
            };
          }
        }
        const activeTask = latestTask && ["pending", "running", "queued"].includes(String(latestTask.status || "").toLowerCase());
        const category = !res.exists
          ? "invalid"
          : res.active === false
            ? "disabled"
            : activeTask
              ? "active"
              : (res.credits ?? 0) > 0
                ? latestTask && (latestTask.status === "failed" || latestTask.status === "cancelled")
                  ? "refunded"
                  : "available"
                : "used";
        items.push({
          i,
          exists: !!res.exists,
          active: res.active !== false,
          credits: res.credits ?? 0,
          total: res.total ?? 0,
          open: !!activeTask,
          category,
          latest_task: latestTask,
        });
      } else {
        directPairs.push({ idx: i, key: k });
      }
    }

    if (directPairs.length) {
      for (let off = 0; off < directPairs.length; off += 200) {
        const chunk = directPairs.slice(off, off + 200);
        const res = await this.upstreamRequest("POST", "/batch/check", {
          body: { cdks: chunk.map((c) => c.key), cursor: 0 },
        });
        const results = Array.isArray(res.data?.results) ? res.data.results : [];
        for (const r of results) {
          const chunkIdx = Number(r.line) - 1;
          const orig = chunk[chunkIdx];
          if (!orig) continue;
          const activeTask = r.latest_task && ["pending", "running", "queued"].includes(String(r.latest_task.status || "").toLowerCase());
          const isDisabled = r.error_code === "disabled_cdk" || Boolean(r.disabled);
          const remaining = Number(r.remaining ?? 0);
          const category = isDisabled
            ? "disabled"
            : String(
                r.category ||
                  (!r.ok ? "invalid" : activeTask ? "active" : remaining > 0 ? "available" : "used"),
              ).toLowerCase();
          items.push({
            i: orig.idx,
            exists: !!r.ok,
            active: !isDisabled,
            credits: remaining,
            total: Number(r.total ?? 0),
            open: !!activeTask,
            category,
            latest_task: r.latest_task
              ? {
                  status: r.latest_task.status,
                  queue_position: r.latest_task.queue_position ?? null,
                  queue_total: r.latest_task.queue_total ?? null,
                  eta_min_minutes: r.latest_task.eta_min_minutes ?? null,
                  eta_max_minutes: r.latest_task.eta_max_minutes ?? null,
                }
              : null,
          });
        }
      }
    }

    items.sort((a, b) => a.i - b.i);
    return { items, next: null };
  }

  public static async portalSubmitBatch(clientBatchId: string, rows: any[]) {
    await this.ensureTables();
    const [existing] = await db
      .select()
      .from(geminiBatches)
      .where(eq(geminiBatches.clientBatchId, clientBatchId))
      .limit(1);
    if (existing) {
      return { batch: existing.batchPublicId };
    }

    const batchPublicId = `GMB-${randomAlphaNum(14).toUpperCase()}`;
    const resolvedRows: Array<{
      line: number;
      resolved: NonNullable<Awaited<ReturnType<typeof GeminiService.resolveKeyForPortal>>>;
      email: string;
      password: string;
      isBackup: boolean;
      totp?: string;
      codes?: string[];
    }> = [];
    const badRows: Array<{ line: number; code: string }> = [];
    const reservedLinkIds: number[] = [];

    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      const line = idx + 1;
      const resolved = await this.resolveKeyForPortal(r.key);
      if (!resolved) {
        badRows.push({ line, code: "key_missing" });
        continue;
      }
      if (resolved.clientLinkRow) {
        const freshLink = (await this.syncLinkFreezeAndExpiry(resolved.clientLinkRow.id)) || resolved.clientLinkRow;
        if (freshLink.status === "paused" || freshLink.status === "revoked") {
          badRows.push({ line, code: "key_disabled" });
          continue;
        }
        if (freshLink.isFrozen) {
          badRows.push({ line, code: "key_frozen" });
          continue;
        }
      }
      const codes = Array.isArray(r.codes) ? r.codes.map((x: any) => normalizeBackupCode(x)) : [];
      if (!areValidBackupCodePair(codes)) {
        badRows.push({ line, code: "backup_bad" });
        continue;
      }
      const cleanEmail = String(r.email || "").trim();
      const rawPassword = String(r.password ?? "");
      if (!isValidPortalEmail(cleanEmail) || !rawPassword.trim() || rawPassword.length > 512) {
        badRows.push({ line, code: "bad_request" });
        continue;
      }
      resolvedRows.push({
        line,
        resolved,
        email: cleanEmail,
        password: rawPassword,
        isBackup: true,
        codes: [codes[0], codes[1]],
      });
    }

    if (badRows.length) {
      throw new UpstreamApiError(400, "bad_rows", "Validation failed on one or more rows", { rows: badRows, localVerified: true });
    }

    // Reserve all client link credits atomically; roll back all if any fails
    for (const rr of resolvedRows) {
      if (rr.resolved.clientLinkRow) {
        const ok = await this.reserveClientLinkUse(rr.resolved.clientLinkRow.id);
        if (!ok) {
          for (const lid of reservedLinkIds) await this.releaseClientLinkUse(lid);
          throw new UpstreamApiError(400, "bad_rows", "Insufficient credit on client link", {
            rows: [{ line: rr.line, code: "no_credit" }],
            localVerified: true,
          });
        }
        reservedLinkIds.push(rr.resolved.clientLinkRow.id);
        await this.pauseLinkIdleClock(rr.resolved.clientLinkRow.id).catch(() => {});
      }
    }

    const entries = resolvedRows.map((rr) =>
      rr.isBackup
        ? {
            cdk: rr.resolved.partnerCdk,
            email: rr.email,
            password: rr.password,
            verification_method: "backup_code",
            backup_code_1: rr.codes![0],
            backup_code_2: rr.codes![1],
          }
        : {
            cdk: rr.resolved.partnerCdk,
            email: rr.email,
            password: rr.password,
            verification_method: "authenticator",
            secret_key: rr.totp!,
          },
    );

    try {
      const res = await this.upstreamRequest("POST", "/batch/tasks", {
        body: { entries },
        idempotencyKey: clientBatchId,
        timeoutMs: 30000,
      });

      const createdTasks = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
      const savedRowsJson: any[] = [];

      for (const rr of resolvedRows) {
        const ct = createdTasks.find((x: any) => Number(x.line) === rr.line);
        if (ct?.task_id) {
          const existingUpstream = await db
            .select()
            .from(geminiTasks)
            .where(eq(geminiTasks.upstreamTaskId, Number(ct.task_id)))
            .limit(3);
          const sameKey = existingUpstream.find((e) => e.keyHash === rr.resolved.keyHash);
          if (sameKey) {
            if (rr.resolved.clientLinkRow) await this.releaseClientLinkUse(rr.resolved.clientLinkRow.id);
            savedRowsJson.push({ line: rr.line, state: "created", id: sameKey.publicId, code: "" });
            continue;
          }
          if (existingUpstream.length > 0) {
            // Never attach an upstream task belonging to another key/client link
            if (rr.resolved.clientLinkRow) await this.releaseClientLinkUse(rr.resolved.clientLinkRow.id);
            savedRowsJson.push({ line: rr.line, state: "rejected", id: "", code: "dup_account" });
            continue;
          }
          const publicId = makeTaskPublicId(Number(ct.task_id));
          const [savedBatchTask] = await db
            .insert(geminiTasks)
            .values({
              publicId,
              upstreamTaskId: Number(ct.task_id),
              partnerKeyId: rr.resolved.partnerKeyRow?.id ?? null,
              clientLinkId: rr.resolved.clientLinkRow?.id ?? null,
              keyHash: rr.resolved.keyHash,
              keyMask: rr.resolved.keyMask,
              email: ct.email || rr.email,
              verificationMethod: rr.isBackup ? "backup_code" : "authenticator",
              idempotencyKey: `${clientBatchId}-${rr.line}`,
              batchPublicId,
              status: String(ct.status || "pending"),
              queuePosition: ct.queue_position ?? null,
              queueTotal: ct.queue_total ?? null,
              etaMinMinutes: ct.eta_min_minutes ?? null,
              etaMaxMinutes: ct.eta_max_minutes ?? null,
              providerUrl: normalizeProviderUrl(
                rr.resolved.clientLinkRow?.providerUrl ||
                  rr.resolved.partnerKeyRow?.providerUrl ||
                  (await this.getConfig()).apiBaseUrl,
              ),
              refunded: false,
              charged: 1,
              lastSyncedAt: new Date(),
            })
            .returning();
          await this.applyTerminalRefundIfFailedOrCancelled(savedBatchTask, ct.refunded, rr.resolved.partnerCdk);
          savedRowsJson.push({ line: rr.line, state: "created", id: publicId, code: "" });
        } else {
          if (rr.resolved.clientLinkRow) {
            await this.releaseClientLinkUse(rr.resolved.clientLinkRow.id);
          }
          savedRowsJson.push({ line: rr.line, state: "rejected", id: "", code: "rejected" });
        }
      }

      await db.insert(geminiBatches).values({
        batchPublicId,
        clientBatchId,
        state: "done",
        rowsJson: savedRowsJson,
      });

      return { batch: batchPublicId };
    } catch (err) {
      for (const lid of reservedLinkIds) await this.releaseClientLinkUse(lid);
      throw err;
    }
  }

  public static async getPortalBatch(batchPublicId: string) {
    await this.ensureTables();
    const [row] = await db
      .select()
      .from(geminiBatches)
      .where(eq(geminiBatches.batchPublicId, batchPublicId))
      .limit(1);
    if (!row) return null;
    return {
      state: row.state,
      rows: Array.isArray(row.rowsJson) ? row.rowsJson : [],
    };
  }

  public static async portalMergeKeys(keys: string[], clientMergeId?: string) {
    await this.ensureTables();
    const cleanKeys = keys.map(normalizeKeyInput);

    if (cleanKeys.some((k) => /^YH-/i.test(k))) {
      throw new UpstreamApiError(409, "key_locked", "Managed client access links cannot be merged directly.");
    }

    if (clientMergeId) {
      const [prev] = await db
        .select()
        .from(geminiCdkOperations)
        .where(eq(geminiCdkOperations.clientMergeId, clientMergeId))
        .limit(1);
      if (prev && Array.isArray(prev.outputKeysJson) && prev.outputKeysJson[0]) {
        const out: any = prev.outputKeysJson[0];
        if (out.rawKeyEncrypted) {
          return {
            key: decryptSensitive(out.rawKeyEncrypted),
            credits: prev.totalRemaining,
            merged: cleanKeys.length,
          };
        }
      }
    }

    const [firstCdk, ...otherCdks] = cleanKeys;
    const res = await this.upstreamRequest("POST", "/cdk/merge", {
      cdk: firstCdk,
      body: { cdks: otherCdks },
    });
    const issued = res.data?.keys?.[0];
    if (!issued?.cdk) {
      throw new UpstreamApiError(502, "merge_unsure", "Merge response incomplete");
    }

    // Update any local partner key records that participated
    const hashes = cleanKeys.map(hashGeminiKey);
    await db
      .update(geminiPartnerKeys)
      .set({ status: "merged", remainingUses: 0, updatedAt: new Date() })
      .where(inArray(geminiPartnerKeys.keyHash, hashes));

    await db.insert(geminiCdkOperations).values({
      operationType: "merge",
      sourceKeysJson: cleanKeys.map((k) => ({ keyMask: maskGeminiKey(k) })),
      outputKeysJson: [
        {
          keyMask: maskGeminiKey(issued.cdk),
          remaining: Number(issued.remaining ?? res.data?.total_remaining ?? 0),
          rawKeyEncrypted: encryptSensitive(issued.cdk),
        },
      ],
      clientMergeId: clientMergeId || null,
      totalRemaining: Number(res.data?.total_remaining ?? issued.remaining ?? 0),
      performedBy: "portal",
      providerUrl: normalizeProviderUrl((await this.getConfig()).apiBaseUrl),
    });

    return {
      key: issued.cdk,
      credits: Number(res.data?.total_remaining ?? issued.remaining ?? 0),
      merged: Number(res.data?.input_count ?? cleanKeys.length),
    };
  }
}
