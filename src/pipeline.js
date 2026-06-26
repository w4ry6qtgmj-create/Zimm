/**
 * Pipeline orchestrator.
 *
 *   TradingView alert
 *        -> normalise + validate
 *        -> Risk Manager pre-check     (is trading allowed at all right now?)
 *        -> Claude decision engine      (take it? side / size / stop / target)
 *        -> Risk Manager size & gate    (clamp to hard limits)
 *        -> Tradovate execution         (paper or live bracket order)
 *        -> record state + audit log
 *
 * Every stage is logged so the audit trail explains exactly why a trade did or
 * did not happen.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { decide } from "./claude.js";
import { preCheck, sizeAndGate, instrumentSpec } from "./risk.js";
import { loadState, saveState } from "./state.js";
import { Tradovate } from "./tradovate.js";
import { audit, log } from "./log.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_FILE = path.join(__dirname, "..", "risk.json");

export function loadRules() {
  return JSON.parse(fs.readFileSync(RULES_FILE, "utf8"));
}

// Normalise the raw TradingView payload into a consistent alert shape.
export function normaliseAlert(payload) {
  const action = String(payload.action ?? payload.side ?? "").toLowerCase();
  return {
    symbol: String(payload.symbol ?? payload.ticker ?? "").toUpperCase().trim(),
    action,
    price: numberOr(payload.price ?? payload.close, NaN),
    quantity: numberOr(payload.quantity ?? payload.qty, NaN),
    stop: numberOr(payload.stop ?? payload.stop_price ?? payload.sl, NaN),
    target: numberOr(payload.target ?? payload.target_price ?? payload.tp, NaN),
    strategy: payload.strategy ?? payload.comment ?? null,
    timeframe: payload.timeframe ?? payload.interval ?? null,
    raw: payload,
  };
}

function numberOr(v, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function validateAlert(alert, rules) {
  if (!alert.symbol) return "missing symbol";
  if (!["buy", "sell", "close"].includes(alert.action))
    return `unsupported action "${alert.action}"`;
  if (!Number.isFinite(alert.price)) return "missing/invalid price";
  try {
    instrumentSpec(rules, alert.symbol);
  } catch (e) {
    return e.message;
  }
  return null;
}

/**
 * Run one alert through the whole pipeline. Pure orchestration — all the policy
 * lives in the modules it calls. Returns a result summary object.
 */
export async function runPipeline(payload) {
  const rules = loadRules();
  const alert = normaliseAlert(payload);
  audit("alert_received", { alert });
  log.info(`Alert: ${alert.action} ${alert.symbol} @ ${alert.price} (${alert.strategy ?? "-"})`);

  // ---- validate ----------------------------------------------------------
  const invalid = validateAlert(alert, rules);
  if (invalid) {
    log.warn(`Rejected alert: ${invalid}`);
    return finish("rejected", { reason: invalid, alert });
  }

  const state = loadState(rules);

  // ---- a "close" alert just flattens, bypassing the entry checks ---------
  if (alert.action === "close") {
    return await handleClose({ alert, rules, state });
  }

  // ---- Risk Manager pre-check -------------------------------------------
  const pre = preCheck(rules, state);
  audit("risk_precheck", { allowed: pre.allowed, reasons: pre.reasons });
  if (!pre.allowed) {
    log.warn(`Blocked by risk pre-check: ${pre.reasons.join("; ")}`);
    return finish("blocked", { stage: "risk_precheck", reasons: pre.reasons, alert });
  }

  // ---- Claude decision engine -------------------------------------------
  const decision = await decide({ alert, rules, state });
  audit("decision", { decision });
  log.info(
    `Decision (${decision.source}): ${decision.action} ${decision.quantity} ${decision.symbol} ` +
      `stop=${decision.stop_price} target=${decision.target_price} conf=${decision.confidence}`
  );

  if (decision.action === "skip" || decision.action === "close") {
    return finish("skipped", { stage: "decision", decision, reason: decision.reasoning, alert });
  }

  // ---- Risk Manager size & gate -----------------------------------------
  const gated = sizeAndGate(rules, state, decision);
  audit("risk_gate", gated);
  if (!gated.approved) {
    log.warn(`Blocked by risk gate: ${gated.reasons.join("; ")}`);
    return finish("blocked", { stage: "risk_gate", reasons: gated.reasons, decision, alert });
  }
  if (gated.reasons.length) log.info(`Risk adjustments: ${gated.reasons.join("; ")}`);

  // ---- execution ---------------------------------------------------------
  const broker = new Tradovate();
  let order;
  try {
    order = await broker.placeBracketOrder({
      symbol: decision.symbol,
      action: decision.action,
      qty: gated.qty,
      entryType: "Market",
      entryPrice: decision.reference_price,
      stopPrice: gated.stop,
      targetPrice: gated.target,
      rules,
    });
  } catch (err) {
    log.error(`Execution failed: ${err.message}`);
    return finish("error", { stage: "execution", error: err.message, decision, gated, alert });
  }
  audit("order_placed", { order, qty: gated.qty, decision });

  // ---- record state ------------------------------------------------------
  state.trades_today += 1;
  state.open_positions.push({
    symbol: decision.symbol,
    action: decision.action,
    qty: gated.qty,
    entry: decision.reference_price,
    stop: gated.stop,
    target: gated.target,
    risk_usd: gated.risk_usd,
    order_id: order.order_id,
    opened_at: new Date().toISOString(),
  });
  saveState(state);

  log.info(
    `EXECUTED ${order.mode.toUpperCase()} ${decision.action} ${gated.qty} ${decision.symbol} ` +
      `(risk $${gated.risk_usd}) order=${order.order_id}`
  );

  return finish("executed", {
    order,
    qty: gated.qty,
    risk_usd: gated.risk_usd,
    decision,
    gated,
    alert,
  });
}

// Flatten any open position(s) for the alert's symbol. Realised P&L is marked
// against the alert price so the daily / drawdown counters stay honest.
async function handleClose({ alert, rules, state }) {
  const matching = state.open_positions.filter((p) => p.symbol === alert.symbol);
  if (matching.length === 0) {
    log.info(`Close alert for ${alert.symbol} but no open position`);
    return finish("noop", { reason: "no open position", alert });
  }

  const broker = new Tradovate();
  let realized = 0;
  const closed = [];
  for (const pos of matching) {
    const spec = instrumentSpec(rules, pos.symbol);
    const dir = pos.action === "buy" ? 1 : -1;
    const ticks = ((alert.price - pos.entry) / spec.tick_size) * dir;
    const pnl = ticks * spec.tick_value * pos.qty;
    realized += pnl;

    try {
      // Exit by sending the opposite market order (paper-simulated by default).
      const order = await broker.placeBracketOrder({
        symbol: pos.symbol,
        action: pos.action === "buy" ? "sell" : "buy",
        qty: pos.qty,
        entryType: "Market",
        entryPrice: alert.price,
        stopPrice: alert.price, // unused for a flat-out market exit
        targetPrice: alert.price,
        rules,
      });
      closed.push({ ...pos, exit: alert.price, pnl: round2(pnl), close_order_id: order.order_id });
    } catch (err) {
      log.error(`Close execution failed for ${pos.order_id}: ${err.message}`);
      return finish("error", { stage: "close", error: err.message, alert });
    }
  }

  // Update counters.
  state.realized_pnl_today = round2(state.realized_pnl_today + realized);
  state.realized_pnl_total = round2(state.realized_pnl_total + realized);
  state.equity = round2(state.equity + realized);
  state.equity_high_water_mark = Math.max(state.equity_high_water_mark, state.equity);
  state.open_positions = state.open_positions.filter((p) => p.symbol !== alert.symbol);
  saveState(state);

  audit("position_closed", { symbol: alert.symbol, realized: round2(realized), closed, equity: state.equity });
  log.info(
    `CLOSED ${alert.symbol}: realised $${round2(realized)} | equity $${state.equity} | ` +
      `today $${state.realized_pnl_today}`
  );

  return finish("closed", { symbol: alert.symbol, realized: round2(realized), closed, equity: state.equity });
}

function round2(n) {
  return Number(Number(n).toFixed(2));
}

function finish(status, data) {
  const result = { status, ...data };
  audit("pipeline_result", { status, stage: data.stage ?? null });
  return result;
}
