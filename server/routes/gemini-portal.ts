import { Router, type Express, type Request, type Response, type NextFunction } from "express";
import express from "express";
import fs from "fs";
import path from "path";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { geminiPartnerKeys, geminiClientLinks, geminiTasks, geminiCdkOperations } from "@shared/schema";
import {
  GeminiService,
  GEMINI_KEY_REGEX,
  DEFAULT_GEMINI_API_BASE,
  LEGACY_GEMINI_API_BASE,
  normalizeProviderUrl,
  UpstreamApiError,
  mapTaskToPortalJson,
  mapUpstreamErrorCode,
  normalizeKeyInput,
  normalizeBackupCode,
  areValidBackupCodePair,
  isValidPortalEmail,
  hashGeminiKey,
} from "../gemini-service";
import { getClientIp } from "../security-shield";

function resolveGeminiPortalDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "public", "gemini-portal"),
    path.resolve(process.cwd(), "dist", "public", "gemini-portal"),
    path.resolve(__dirname, "..", "public", "gemini-portal"),
    path.resolve(__dirname, "public", "gemini-portal"),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, "index.html"))) || candidates[0];
}

function sendPortalError(res: Response, err: unknown) {
  if (err instanceof UpstreamApiError) {
    const mapped = mapUpstreamErrorCode(err.errorCode);
    // Keep specific portal error codes verbatim when already in portal format
    const passthrough = new Set([
      "key_missing",
      "key_disabled",
      "key_frozen",
      "no_credit",
      "in_progress",
      "dup_account",
      "bad_rows",
      "key_busy",
      "key_locked",
      "merge_bad",
      "merge_unsure",
      "not_cancellable",
      "rate_limited",
      "unavailable",
      "bad_key",
      "backup_bad",
      "orders_paused",
      "maintenance",
    ]);
    const code = passthrough.has(err.errorCode) ? err.errorCode : mapped;
    const payload: any = {
      error: code,
      msg: { code },
    };
    if (err.retryAfter) payload.retry = err.retryAfter;
    if (code === "orders_paused" || code === "maintenance") {
      if (err.data?.reason) payload.reason = String(err.data.reason);
      if (err.data?.resume_at != null && Number.isFinite(Number(err.data.resume_at))) {
        payload.resume_at = Number(err.data.resume_at);
      }
      if (err.data?.remaining_seconds != null && Number.isFinite(Number(err.data.remaining_seconds))) {
        payload.remaining_seconds = Math.max(0, Math.floor(Number(err.data.remaining_seconds)));
      }
    }
    if (err.data?.localVerified === true && err.data?.order) payload.order = err.data.order;
    if (err.data?.localVerified === true && err.data?.rows) payload.rows = err.data.rows;
    return res.status(err.status >= 400 && err.status < 600 ? err.status : 400).json(payload);
  }
  const rawMsg = err instanceof Error ? err.message : "Service unavailable";
  const isInternal = /postgres|psql|doadmin|ondigitalocean|econnrefused|relation\s+"|column\s+"|sql|drizzle|25060/i.test(rawMsg);
  return res.status(503).json({
    error: "unavailable",
    msg: { code: "unavailable" },
    message: isInternal ? "Service temporarily unavailable" : rawMsg,
  });
}

// Per-IP sliding-window brute-force limiter for Gemini Portal key checking & order endpoints
const portalRateMap = new Map<string, { count: number; resetAt: number }>();
function portalRateLimit(maxPerMinute: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const rawIp = getClientIp(req);
    const bucketKey = `${rawIp}:${req.path}`;
    const now = Date.now();
    const rec = portalRateMap.get(bucketKey);
    if (!rec || now > rec.resetAt) {
      portalRateMap.set(bucketKey, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    rec.count += 1;
    if (rec.count > maxPerMinute) {
      return res.status(429).json({ error: "rate_limited", retry: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) });
    }
    next();
  };
}

export function registerGeminiRoutes(
  app: Express,
  isAuth: (req: Request, res: Response, next: NextFunction) => void,
) {
  GeminiService.startStatusWarmup();
  const portalDir = resolveGeminiPortalDir();
  let cachedIndexHtml: string | null = null;

  GeminiService.startStatusWarmup();

  // Serve the downloaded portal assets under /gemini-portal (CSS, JS, fonts, flags, MP4 video guides)
  if (fs.existsSync(portalDir)) {
    app.use(
      "/gemini-portal",
      express.static(portalDir, {
        maxAge: 0,
        etag: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".css")) {
            res.setHeader("Content-Type", "text/css; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache, must-revalidate");
          } else if (filePath.endsWith(".js")) {
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache, must-revalidate");
          } else if (filePath.endsWith(".json") || filePath.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-cache, must-revalidate");
          } else if (filePath.endsWith(".vtt")) {
            res.setHeader("Content-Type", "text/vtt; charset=utf-8");
            res.setHeader("Cache-Control", "public, max-age=86400");
          } else {
            res.setHeader("Cache-Control", "public, max-age=86400");
          }
        },
      }),
    );
  }

  // Serve the downloaded portal HTML for /service-activation-gemini-com and /service-activation-gemini-com-YH-...
  const servePortalPage = (_req: Request, res: Response) => {
    const indexPath = path.join(portalDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      return res.status(404).send("Gemini Activation Portal assets not found.");
    }
    try {
      cachedIndexHtml = fs.readFileSync(indexPath, "utf8");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      );
      return res.status(200).send(cachedIndexHtml);
    } catch (err: any) {
      return res.status(500).send("Failed to load portal: " + (err?.message || "Unknown error"));
    }
  };

  app.get(/^\/service-activation-gemini-com(?:-[A-Za-z0-9_.-]+|\/[A-Za-z0-9_.-]+)?\/?$/i, servePortalPage);

  // =========================================================================
  // PUBLIC PORTAL API (/api/gemini-portal/api/v1/*)
  // =========================================================================
  const portalApi = Router();

  portalApi.get("/status", async (_req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const snap = await GeminiService.getPortalStatusFast();
      return res.status(snap.httpStatus).json(snap.payload);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/key", portalRateLimit(60), async (req, res) => {
    try {
      const cfg = await GeminiService.getConfig();
      if (cfg.maintenance) {
        return res.status(503).json({ error: "unavailable", msg: { code: "maintenance" } });
      }
      const key = normalizeKeyInput(req.body?.key);
      if (!key || key.length > 120 || !GEMINI_KEY_REGEX.test(key)) {
        return res.status(400).json({ error: "bad_key" });
      }
      const result = await GeminiService.checkKeyForPortal(key, req.headers["x-req"] !== "bg");
      return res.json(result);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/orders", portalRateLimit(30), async (req, res) => {
    try {
      const cfg = await GeminiService.getConfig();
      if (cfg.maintenance) {
        return res.status(503).json({ error: "unavailable", msg: { code: "maintenance" } });
      }
      if (!cfg.accepting) {
        return res.status(503).json({ error: "service_closed", msg: { code: "service_closed" } });
      }

      const key = normalizeKeyInput(req.body?.key);
      if (!key || key.length > 120 || !GEMINI_KEY_REGEX.test(key)) {
        return res.status(400).json({ error: "bad_key" });
      }

      const acct = Array.isArray(req.body?.accounts) ? req.body.accounts[0] : null;
      const email = String(acct?.email || "").trim();
      const rawPassword = typeof acct?.password === "string" ? acct.password : "";
      if (!acct || !isValidPortalEmail(email) || !rawPassword.trim() || rawPassword.length > 512) {
        return res.status(400).json({ error: "bad_request", msg: { code: "bad_request" } });
      }

      const rawCodes = Array.isArray(acct.codes)
        ? acct.codes
        : Array.isArray(req.body?.codes)
          ? req.body.codes
          : [];
      const codes = rawCodes.map((c: any) => normalizeBackupCode(c));
      if (!areValidBackupCodePair(codes)) {
        return res.status(400).json({ error: "backup_bad", msg: { code: "backup_bad" } });
      }

      const result = await GeminiService.submitPortalOrder({
        key,
        email,
        password: rawPassword,
        method: "backup",
        codes: [codes[0], codes[1]],
      });

      return res.json(result);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/orders/list", portalRateLimit(60), async (req, res) => {
    try {
      const key = normalizeKeyInput(req.body?.key);
      if (!key || key.length > 120 || !GEMINI_KEY_REGEX.test(key)) {
        return res.status(400).json({ error: "bad_key" });
      }
      const data = await GeminiService.listPortalOrders({
        key,
        q: req.body?.q,
        page: req.body?.page,
        size: req.body?.size,
      });
      return res.json(data);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.get("/orders/:id", portalRateLimit(60), async (req, res) => {
    try {
      const id = String(req.params.id || "");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
        return res.status(404).json({ error: "task_missing" });
      }
      const task = await GeminiService.getSinglePortalOrder(id);
      if (!task) return res.status(404).json({ error: "task_missing" });
      return res.json(task);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/orders/status", portalRateLimit(120), async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const orders = await GeminiService.getBatchPortalOrderStatus(ids);
      return res.json({ orders, partial: false });
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/cancel", portalRateLimit(30), async (req, res) => {
    try {
      const id = String(req.body?.id || "");
      const key = normalizeKeyInput(req.body?.key);
      if (!key || !GEMINI_KEY_REGEX.test(key)) {
        return res.status(400).json({ error: "bad_key" });
      }
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
        return res.status(404).json({ error: "task_missing" });
      }
      const task = await GeminiService.cancelPortalOrder(id, key);
      return res.json({ ok: true, task });
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/keys/check", portalRateLimit(25), async (req, res) => {
    try {
      const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
      if (!keys.length || keys.length > 200) {
        return res.status(400).json({ error: "bad_request" });
      }
      const out = await GeminiService.portalBatchCheckKeys(keys);
      if ("badKeyIndex" in out) {
        return res.status(400).json({ error: "bad_key", i: out.badKeyIndex });
      }
      return res.json(out);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/orders/batch", portalRateLimit(15), async (req, res) => {
    try {
      const cfg = await GeminiService.getConfig();
      if (cfg.maintenance) return res.status(503).json({ error: "unavailable" });
      if (!cfg.accepting) return res.status(503).json({ error: "service_closed" });

      const clientBatch = String(req.body?.client_batch || "");
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (!clientBatch || clientBatch.length < 8 || !rows.length || rows.length > 200) {
        return res.status(400).json({ error: "bad_request" });
      }
      const result = await GeminiService.portalSubmitBatch(clientBatch, rows);
      return res.json(result);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.get("/orders/batch/:id", portalRateLimit(60), async (req, res) => {
    try {
      const id = String(req.params.id || "");
      const data = await GeminiService.getPortalBatch(id);
      if (!data) return res.status(404).json({ error: "not_found" });
      return res.json(data);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  portalApi.post("/keys/merge", portalRateLimit(15), async (req, res) => {
    try {
      const cfg = await GeminiService.getConfig();
      if (cfg.maintenance) return res.status(503).json({ error: "unavailable" });
      const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
      if (keys.length < 2 || keys.length > 100) {
        return res.status(400).json({ error: "merge_bad" });
      }
      for (let i = 0; i < keys.length; i++) {
        const k = normalizeKeyInput(keys[i]);
        if (!GEMINI_KEY_REGEX.test(k)) {
          return res.status(400).json({ error: "bad_key", i });
        }
      }
      const result = await GeminiService.portalMergeKeys(keys, req.body?.client_merge);
      return res.json(result);
    } catch (err) {
      sendPortalError(res, err);
    }
  });

  app.use("/api/gemini-portal/api/v1", portalApi);
  app.use("/api/gemini-portal/v1", portalApi);

  // =========================================================================
  // ADMIN DASHBOARD API (/api/admin/gemini/*)
  // =========================================================================

  app.get("/api/admin/gemini/overview", isAuth, async (_req, res) => {
    try {
      await GeminiService.ensureTables();
      const config = await GeminiService.getConfig(true);
      const activeProvider = normalizeProviderUrl(config.apiBaseUrl);
      const [queue, partnerKeys, clientLinks, allRecentTasks, allOperations] = await Promise.all([
        GeminiService.getSharedQueue(false),
        GeminiService.listPartnerKeys(activeProvider),
        GeminiService.listClientLinks(activeProvider),
        db.select().from(geminiTasks).orderBy(desc(geminiTasks.createdAt)).limit(300),
        db.select().from(geminiCdkOperations).orderBy(desc(geminiCdkOperations.createdAt)).limit(100),
      ]);

      const recentTasks = allRecentTasks
        .filter((t) => normalizeProviderUrl(t.providerUrl || LEGACY_GEMINI_API_BASE) === activeProvider)
        .slice(0, 100);
      const operations = allOperations
        .filter((op) => normalizeProviderUrl(op.providerUrl || LEGACY_GEMINI_API_BASE) === activeProvider)
        .slice(0, 50);

      const totalPartnerUses = partnerKeys
        .filter((k) => k.status === "active" || k.status === "exhausted")
        .reduce((acc, k) => acc + (k.remainingUses || 0), 0);

      res.json({
        config,
        providerPresets: {
          defaultUrl: DEFAULT_GEMINI_API_BASE,
          legacyUrl: LEGACY_GEMINI_API_BASE,
        },
        queue,
        upstreamMaintenance: GeminiService.getUpstreamMaintenanceState(),
        serverTime: Math.floor(Date.now() / 1000),
        stats: {
          partnerKeysCount: partnerKeys.length,
          activePartnerKeysCount: partnerKeys.filter((k) => k.status === "active").length,
          totalRemainingUses: totalPartnerUses,
          clientLinksCount: clientLinks.length,
          activeClientLinksCount: clientLinks.filter((l) => l.status === "active").length,
          totalTasksCount: recentTasks.length,
          activeTasksCount: recentTasks.filter((t) => t.status === "pending" || t.status === "running").length,
          successTasksCount: recentTasks.filter((t) => t.status === "success").length,
        },
        partnerKeys,
        clientLinks,
        tasks: recentTasks,
        operations,
      });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to load Gemini overview" });
    }
  });

  app.post("/api/admin/gemini/lookup-hash", isAuth, (req, res) => {
    try {
      const raw = String(req.body?.query || "").trim();
      if (!raw) return res.json({ keyHash: null, normalized: "" });
      const clean = normalizeKeyInput(raw.replace(/^https?:\/\/[^/]+\/(?:service-activation-gemini-com-)?/i, ""));
      const keyHash = clean ? hashGeminiKey(clean) : null;
      res.json({ keyHash, normalized: clean });
    } catch {
      res.json({ keyHash: null, normalized: "" });
    }
  });

  app.post("/api/admin/gemini/config", isAuth, async (req, res) => {
    try {
      const updated = await GeminiService.saveConfig(req.body || {});
      res.json({ success: true, config: updated });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to update config" });
    }
  });

  app.post("/api/admin/gemini/queue/refresh", isAuth, async (_req, res) => {
    try {
      const queue = await GeminiService.getSharedQueue(true);
      res.json({ success: true, queue });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to refresh queue" });
    }
  });

  app.post("/api/admin/gemini/partner-keys", isAuth, async (req, res) => {
    try {
      const rawKeysText = String(req.body?.cdk || req.body?.cdks || "").trim();
      if (!rawKeysText) {
        return res.status(400).json({ message: "Please enter at least one Partner CDK key (G3M-...)" });
      }
      const lines = rawKeysText
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const saved = [];
      const errors = [];
      for (const line of lines) {
        try {
          const row = await GeminiService.upsertPartnerKey(line, {
            label: req.body?.label,
            notes: req.body?.notes,
            verifyUpstream: req.body?.verifyUpstream !== false,
          });
          const { partnerCdkEncrypted: _enc, ...safe } = row;
          saved.push(safe);
        } catch (e: any) {
          errors.push({ key: line.slice(0, 12) + "…", message: e?.message || "Verification failed" });
        }
      }

      if (!saved.length && errors.length) {
        return res.status(400).json({ message: errors[0].message, errors });
      }

      res.json({ success: true, saved, errors });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to add partner key" });
    }
  });

  app.post("/api/admin/gemini/partner-keys/sync-all", isAuth, async (_req, res) => {
    try {
      const result = await GeminiService.batchSyncAllPartnerKeys();
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to batch check partner keys" });
    }
  });

  app.post("/api/admin/gemini/keys/batch-check", isAuth, async (req, res) => {
    try {
      const rawText = String(req.body?.keysText || "").trim();
      const rawArr = Array.isArray(req.body?.keys) ? req.body.keys : [];
      const keys: string[] = rawArr.length
        ? rawArr.map((x: any) => String(x || "").trim()).filter(Boolean)
        : rawText
            .split(/[\r\n,;\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);

      if (!keys.length) {
        return res.status(400).json({ message: "Please paste at least one G3M-... or YH-... key to check" });
      }
      if (keys.length > 200) {
        return res.status(400).json({ message: "Maximum 200 keys can be checked per batch" });
      }
      const result = await GeminiService.adminBatchCheckKeys(keys);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to batch check keys" });
    }
  });

  app.post("/api/admin/gemini/partner-keys/:id/sync", isAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const updated = await GeminiService.syncPartnerKey(id);
      const { partnerCdkEncrypted: _enc, ...safe } = updated;
      res.json({ success: true, partnerKey: safe });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to sync partner key" });
    }
  });

  app.get("/api/admin/gemini/partner-keys/:id/reveal", isAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const rawKey = await GeminiService.revealPartnerKey(id);
      res.json({ success: true, cdk: rawKey });
    } catch (err: any) {
      res.status(404).json({ message: err?.message || "Partner key not found" });
    }
  });

  app.delete("/api/admin/gemini/partner-keys/:id", isAuth, async (req, res) => {
    try {
      await GeminiService.deletePartnerKey(Number(req.params.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to delete partner key" });
    }
  });

  app.post("/api/admin/gemini/partner-keys/:id/replace", isAuth, async (req, res) => {
    try {
      const result = await GeminiService.replacePartnerKey(Number(req.params.id));
      const { partnerCdkEncrypted: _enc, ...safe } = result.newKey;
      res.json({
        success: true,
        newKey: safe,
        rawNewCdk: result.rawNewCdk,
        migratedLinks: result.migratedLinks,
      });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to replace CDK" });
    }
  });

  app.post("/api/admin/gemini/partner-keys/merge", isAuth, async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
      const result = await GeminiService.mergePartnerKeys(ids, req.body?.label);
      const { partnerCdkEncrypted: _enc, ...safe } = result.newKey;
      res.json({
        success: true,
        newKey: safe,
        rawNewCdk: result.rawNewCdk,
        totalRemaining: result.totalRemaining,
      });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to merge CDKs" });
    }
  });

  app.post("/api/admin/gemini/partner-keys/:id/split", isAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const result = await GeminiService.splitPartnerKey(id, {
        quantity: req.body?.quantity,
        parts: req.body?.parts,
      });
      res.json({
        success: true,
        totalRemaining: result.totalRemaining,
        keys: result.keys.map((k) => {
          const { partnerCdkEncrypted: _enc, ...safe } = k.row;
          return { partnerKey: safe, rawCdk: k.rawCdk, remaining: k.remaining };
        }),
      });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to split CDK" });
    }
  });

  app.post("/api/admin/gemini/client-links", isAuth, async (req, res) => {
    try {
      const result = await GeminiService.generateClientLink({
        partnerKeyId: req.body?.partnerKeyId ? Number(req.body.partnerKeyId) : undefined,
        rawPartnerCdk: req.body?.rawPartnerCdk,
        partnerLabel: req.body?.partnerLabel,
        clientName: req.body?.clientName,
        customTag: req.body?.customTag,
        maxUses: req.body?.maxUses ? Number(req.body.maxUses) : 1,
        notes: req.body?.notes,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to generate client link" });
    }
  });

  app.patch("/api/admin/gemini/client-links/:id", isAuth, async (req, res) => {
    try {
      const updated = await GeminiService.updateClientLink(Number(req.params.id), req.body || {});
      res.json({ success: true, link: updated });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to update client link" });
    }
  });

  app.post("/api/admin/gemini/client-links/:id/cancel", isAuth, async (req, res) => {
    try {
      const result = await GeminiService.cancelClientLink(Number(req.params.id));
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to cancel client link" });
    }
  });

  app.post("/api/admin/gemini/client-links/:id/freeze", isAuth, async (req, res) => {
    try {
      const link = await GeminiService.freezeClientLink(Number(req.params.id), "manual");
      res.json({ success: true, link });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to freeze client link" });
    }
  });

  app.post("/api/admin/gemini/client-links/:id/unfreeze", isAuth, async (req, res) => {
    try {
      const link = await GeminiService.unfreezeClientLink(Number(req.params.id));
      res.json({ success: true, link });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to unfreeze client link" });
    }
  });

  app.delete("/api/admin/gemini/client-links/:id", isAuth, async (req, res) => {
    try {
      await GeminiService.deleteClientLink(Number(req.params.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to delete client link" });
    }
  });

  app.post("/api/admin/gemini/tasks", isAuth, async (req, res) => {
    try {
      const keyInput = normalizeKeyInput(req.body?.key);
      let cdk = keyInput;
      if (req.body?.partnerKeyId && !cdk) {
        cdk = await GeminiService.revealPartnerKey(Number(req.body.partnerKeyId));
      }
      if (!cdk) return res.status(400).json({ message: "Partner CDK or Client Key is required" });

      const result = await GeminiService.submitPortalOrder({
        key: cdk,
        email: String(req.body?.email || ""),
        password: String(req.body?.password || ""),
        totp: req.body?.totp,
        method: req.body?.method,
        codes: req.body?.codes,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      if (err instanceof UpstreamApiError) {
        return res.status(err.status).json({ message: err.message, errorCode: err.errorCode });
      }
      res.status(400).json({ message: err?.message || "Failed to submit task" });
    }
  });

  app.post("/api/admin/gemini/tasks/sync", isAuth, async (_req, res) => {
    try {
      await GeminiService.ensureTables();
      const cfg = await GeminiService.getConfig();
      const activeProvider = normalizeProviderUrl(cfg.apiBaseUrl);
      const allActiveTasks = await db
        .select()
        .from(geminiTasks)
        .where(inArray(geminiTasks.status, ["pending", "running", "unknown"]))
        .orderBy(desc(geminiTasks.createdAt))
        .limit(200);
      const activeTasks = allActiveTasks.filter(
        (t) => normalizeProviderUrl(t.providerUrl || LEGACY_GEMINI_API_BASE) === activeProvider,
      );
      const synced = await GeminiService.syncMultipleTasks(activeTasks);
      res.json({ success: true, syncedCount: synced.length });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to sync tasks" });
    }
  });

  app.post("/api/admin/gemini/tasks/:publicId/cancel", isAuth, async (req, res) => {
    try {
      const publicId = String(req.params.publicId || "");
      const task = await GeminiService.adminCancelTask(publicId);
      res.json({ success: true, task });
    } catch (err: any) {
      res.status(400).json({ message: err?.message || "Failed to cancel task" });
    }
  });
}
