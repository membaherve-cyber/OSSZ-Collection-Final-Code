/**
 * Production HTTP server entry point for CloudLinux / Phusion Passenger / LiteSpeed
 * (Namecheap cPanel "Setup Node.js App") and standalone Node.js deployments.
 */
// CloudLinux Node.js Selector may pass NODE_ENV="Production" (capitalized);
// normalize strictly to lowercase before Next.js initializes.
const rawEnv = String(process.env.NODE_ENV || "production").toLowerCase();
process.env.NODE_ENV = rawEnv === "development" ? "development" : "production";

require("dotenv").config({ path: require("node:path").join(__dirname, ".env") });
// Re-normalize in case .env had mixed case
process.env.NODE_ENV =
  String(process.env.NODE_ENV || "production").toLowerCase() === "development"
    ? "development"
    : "production";

const http = require("node:http");
const { parse } = require("node:url");
const next = require("next");

const dev = process.env.NODE_ENV !== "production";
const port = Number.parseInt(process.env.PORT || "3000", 10);

const app = next({ dev, dir: __dirname });
const handle = app.getRequestHandler();

app
  .prepare()
  .then(() => {
    const server = http.createServer((req, res) => {
      const parsedUrl = parse(req.url || "/", true);
      handle(req, res, parsedUrl).catch((err) => {
        console.error("[ossz] Request error:", err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("Internal Server Error");
        }
      });
    });

    // Under Phusion Passenger / LiteSpeed LSNode, server.listen() is hooked
    // automatically without requiring an explicit hostname binding.
    server.listen(port, () => {
      console.log(`[ossz] Next.js server listening on port ${port} (${process.env.NODE_ENV})`);
    });
  })
  .catch((err) => {
    console.error("[ossz] Failed to prepare Next.js server:", err);
    process.exit(1);
  });
