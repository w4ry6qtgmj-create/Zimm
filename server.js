#!/usr/bin/env node
/**
 * Zimm webhook server.
 *
 * Railway runs this 24/7. It listens for TradingView alerts and pushes each one
 * through the decision pipeline:
 *
 *   TradingView Alert -> this server -> Claude (decision) -> Tradovate (exec)
 *                         with the Risk Manager enforcing prop-firm limits.
 *
 * Point a TradingView alert's webhook URL at:  https://<your-app>/webhook
 * and set the alert message to a JSON body, e.g.
 *
 *   {
 *     "secret": "your-webhook-secret",
 *     "symbol": "MNQ",
 *     "action": "buy",
 *     "price": {{close}},
 *     "strategy": "ORB breakout",
 *     "timeframe": "5m"
 *   }
 *
 * Paper trading is the default — no real orders are sent until PAPER_TRADING=false.
 */

import express from "express";
import "dotenv/config";

import { runPipeline, loadRules } from "./src/pipeline.js";
import { loadState } from "./src/state.js";
import { audit, log } from "./src/log.js";

const app = express();
app.use(express.json({ limit: "64kb" }));
// TradingView can send a plain-text JSON body; accept that too.
app.use(express.text({ type: ["text/*", "application/json"], limit: "64kb" }));

const PORT = process.env.PORT || 3000;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";

function parseBody(req) {
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return req.body && Object.keys(req.body).length ? req.body : null;
}

// Validate the shared secret (header or body field). Constant-time-ish compare.
function authorized(req, body) {
  if (!WEBHOOK_SECRET) return true; // no secret configured -> open (dev only)
  const provided = req.get("x-webhook-secret") || body?.secret || "";
  return (
    provided.length === WEBHOOK_SECRET.length &&
    provided === WEBHOOK_SECRET
  );
}

// --- routes ---------------------------------------------------------------

app.get("/", (_req, res) => {
  res.json({ name: "zimm-webhook", status: "ok", paper: isPaper() });
});

// Health check + current risk snapshot (handy for monitoring on Railway).
app.get("/health", (_req, res) => {
  try {
    const rules = loadRules();
    const state = loadState(rules);
    res.json({
      status: "ok",
      paper: isPaper(),
      tradovate_env: process.env.TRADOVATE_ENV || "demo",
      equity: state.equity,
      equity_high_water_mark: state.equity_high_water_mark,
      realized_pnl_today: state.realized_pnl_today,
      trades_today: state.trades_today,
      open_positions: state.open_positions.length,
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

app.post("/webhook", async (req, res) => {
  const body = parseBody(req);
  if (!body) {
    return res.status(400).json({ status: "error", error: "invalid or empty JSON body" });
  }
  if (!authorized(req, body)) {
    audit("webhook_unauthorized", { ip: req.ip });
    log.warn(`Unauthorized webhook from ${req.ip}`);
    return res.status(401).json({ status: "error", error: "unauthorized" });
  }

  // Don't leak the secret into the trade logs.
  const { secret, ...alertPayload } = body;

  try {
    const result = await runPipeline(alertPayload);
    const code = result.status === "error" ? 500 : 200;
    return res.status(code).json(result);
  } catch (err) {
    log.error(`Pipeline crashed: ${err.stack || err.message}`);
    audit("pipeline_error", { error: err.message });
    return res.status(500).json({ status: "error", error: err.message });
  }
});

function isPaper() {
  return String(process.env.PAPER_TRADING ?? "true").toLowerCase() !== "false";
}

app.listen(PORT, () => {
  log.info(`Zimm webhook server listening on :${PORT}`);
  log.info(`Mode: ${isPaper() ? "PAPER (no real orders)" : "LIVE"}`);
  log.info(`Tradovate env: ${process.env.TRADOVATE_ENV || "demo"}`);
  if (!WEBHOOK_SECRET) log.warn("WEBHOOK_SECRET not set — the /webhook endpoint is unauthenticated!");
  if (!process.env.ANTHROPIC_API_KEY) log.warn("ANTHROPIC_API_KEY not set — using deterministic fallback decisions.");
});
