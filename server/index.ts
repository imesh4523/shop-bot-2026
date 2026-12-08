import "dotenv/config";
import express, { type Request, Response, NextFunction } from "express";
import { securityShieldMiddleware, clearAllJailedIps } from "./security-shield";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { log } from "./log";
import { createServer } from "http";
import { Server } from "socket.io";

process.on("unhandledRejection", (reason, promise) => {
  console.error("⚠️ [GLOBAL SAFETY] Unhandled Rejection caught (server will NOT crash):", reason);
});

process.on("uncaughtException", (error) => {
  console.error("⚠️ [GLOBAL SAFETY] Uncaught Exception caught (server will NOT crash):", error?.message || error);
});

const app = express();
app.set("trust proxy", true);

const httpServer = createServer(app);
// Cloudflare Keep-Alive timeout alignment to eliminate Error 520 / 521 / 522 Host Errors
httpServer.keepAliveTimeout = 65000; // > 60s Cloudflare timeout
httpServer.headersTimeout = 66000;

const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

io.on("connection", (socket) => {
  log(`Client connected: ${socket.id}`, "socket.io");
});

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

// Immediate Cloudflare & Load Balancer Health Check Probes (Bypass rate limit & shields)
app.get(["/health", "/api/health", "/ping"], (_req, res) => {
  res.status(200).json({ status: "ok", uptime: process.uptime(), timestamp: new Date().toISOString() });
});

app.use(
  express.json({
    limit: "50mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Enterprise Cybersecurity Shield (WAF, Scanner Blocker, Anti-Injection, IP Jail, Rate Limiter)
app.use(securityShieldMiddleware);



app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      log(logLine);
    }
  });

  next();
});

async function startServer() {
  try {
    const port = parseInt(process.env.PORT || "5000", 10);

    // Cloudflare Keep-Alive timeout alignment to eliminate Error 520 / 521 / 522 Host Errors
    httpServer.keepAliveTimeout = 65000; // > 60s Cloudflare timeout
    httpServer.headersTimeout = 66000;
    httpServer.requestTimeout = 300000;
    httpServer.maxHeadersCount = 0;

    console.log("[SERVER] Registering routes...");
    clearAllJailedIps();
    await registerRoutes(httpServer, app, io);

    // Mount static frontend & SPA fallback before opening the listening socket so `/` and admin routes never 404
    if (process.env.NODE_ENV === "production") {
      console.log("[SERVER] Serving static assets...");
      serveStatic(app);
    }

    // Global Final Error Boundary Handler (Sanitize internal DB/infra errors to prevent info leakage)
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      const status = err.status || err.statusCode || 500;
      const rawMessage = String(err.message || "Internal Server Error");
      const leaksInternal =
        status >= 500 ||
        /postgres|psql|doadmin|ondigitalocean|econnrefused|relation\s+"|column\s+"|syntax\s+error|sql|drizzle|25060/i.test(
          rawMessage,
        );
      const safeMessage = leaksInternal ? "Internal Server Error" : rawMessage;

      if (!res.headersSent) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.status(status).json({ message: safeMessage, status });
      }
    });

    console.log(`[SERVER] Attempting to listen on port ${port}...`);
    httpServer.on("error", (err: any) => {
      if (err.code === "EADDRINUSE") {
        console.warn(`⚠️ [SERVER PORT WARNING] Port ${port} is occupied. Retrying connection in 1.5s...`);
        setTimeout(() => {
          httpServer.close();
          httpServer.listen({ port, host: "0.0.0.0" });
        }, 1500);
      } else {
        console.error("❌ Server HTTP error:", err?.message || err);
      }
    });

    httpServer.listen(
      {
        port,
        host: "0.0.0.0",
      },
      () => {
        log(`Server started: Port ${port}`);
        console.log(`✅ Server successfully listening on http://0.0.0.0:${port}`);
      },
    );

    if (process.env.NODE_ENV !== "production") {
      console.log("[SERVER] Setting up Vite dev server...");
      import("./vite").then(async ({ setupVite }) => {
        await setupVite(httpServer, app);
        console.log("✅ Vite dev server setup complete!");
      }).catch(err => {
        console.error("Vite setup error:", err);
      });
    }

    // Run background DB/service initializers asynchronously without blocking HTTP traffic
    void (async () => {
      try {
        console.log("[SERVER] Initializing admin...");
        const { storage } = await import("./storage");
        await storage.initializeAdmin().catch((e: any) => console.error("[INIT] initializeAdmin error:", e?.message || e));

        if (process.env.DISABLE_BACKGROUND_JOBS !== "true") {
          console.log("[SERVER] Starting AWS sync...");
          const { startAwsBackgroundSync } = await import("./aws-service");
          startAwsBackgroundSync();
        }

        console.log("[SERVER] Initializing push notifications...");
        const { initPushNotifications } = await import("./push-notifications");
        await initPushNotifications().catch((e: any) => console.error("[INIT] initPushNotifications error:", e?.message || e));

        console.log("[SERVER] Initializing store mesh federation...");
        const { initMeshDatabase } = await import("./mesh-service");
        await initMeshDatabase().catch((e: any) => console.error("[INIT] initMeshDatabase error:", e?.message || e));
      } catch (bgErr: any) {
        console.error("[SERVER] Background initialization warning:", bgErr?.message || bgErr);
      }
    })();

    // Pre-initialize Rclone binary for Google Drive backups
    import("./rclone-service").then(({ RcloneService }) => {
      RcloneService.ensureBinary().catch(e => console.warn("[RCLONE] Startup ensure binary notice:", e.message));
    }).catch(() => {});
  } catch (error) {
    log(`Failed to start server: ${error}`);
    console.error("❌ Failed to start server:", error);
    process.exit(1);
  }
}

startServer();
