import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./src/config/env.mjs";
import { closePool } from "./src/infrastructure/db.mjs";
import { logger } from "./src/infrastructure/logger.mjs";
import { Router, sendHtml, sendJson } from "./src/http/router.mjs";
import { registerApiV1Routes } from "./src/http/api-v1-controller.mjs";
import { registerAdminApiRoutes } from "./src/http/admin-api-controller.mjs";
import { renderAdminDashboardHtml } from "./src/http/admin-ui.mjs";

export function createAiEngineServer() {
  const router = new Router();

  // Root discovery endpoint (sanitized — zero secrets)
  router.get("/", (ctx) => {
    sendJson(ctx.res, 200, {
      service: "OSSZ Collection — Independent AI Engine",
      version: "1.0.0",
      architecture: "standalone-api-first",
      provider_hierarchy: ["groq (primary)", "gemini (secondary)"],
      endpoints: {
        health: "GET /api/v1/health",
        chat: "POST /api/v1/chat",
        conversations_create: "POST /api/v1/conversations",
        conversations_list: "GET /api/v1/conversations",
        conversations_get: "GET /api/v1/conversations/{id}",
        conversations_restart: "POST /api/v1/conversations/{id}/restart",
        conversations_clear: "DELETE /api/v1/conversations/{id}/messages",
        conversations_delete: "DELETE /api/v1/conversations/{id}",
        feedback: "POST /api/v1/feedback",
        escalate: "POST /api/v1/escalate",
        knowledge: "GET /api/v1/knowledge",
        admin_dashboard: "GET /admin",
      },
    });
  });

  // Independent 14-section Administration Dashboard
  router.get("/admin", (ctx) => {
    sendHtml(ctx.res, 200, renderAdminDashboardHtml());
  });

  // Versioned REST API v1 & Admin REST API
  registerApiV1Routes(router);
  registerAdminApiRoutes(router);

  return http.createServer((req, res) => {
    router.handle(req, res).catch((err) => {
      logger.error("Fatal HTTP handler error", { error: err?.message });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ success: false, error: { code: "FATAL", message: "Internal Server Error" } }));
      }
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAiEngineServer();
  const port = Number(process.env.PORT || config.port || 4100);
  const host = config.host || "127.0.0.1";

  server.listen(port, host, () => {
    logger.info("OSSZ Independent AI Engine started", {
      host,
      port,
      nodeEnv: config.nodeEnv,
      adminUrl: `http://${host}:${port}/admin`,
      healthUrl: `http://${host}:${port}/api/v1/health`,
    });
  });

  const shutdown = async (signal) => {
    logger.info(`Received ${signal}; shutting down AI Engine gracefully`);
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
