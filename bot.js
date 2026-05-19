#!/usr/bin/env node
/**
 * Zimm trading bot.
 *
 * One invocation = one decision. Designed to be re-run on a schedule
 * (Railway cron). Paper-trading by default; never places a real order
 * unless PAPER_TRADING=false.
 *
 *   node bot.js                run one safety check + (paper|live) trade
 *   node bot.js --tax-summary  print trade/volume/fee totals and exit
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import ccxt from "ccxt";
import { RSI, EMA, SMA } from "technicalindicators";
import { stringify } from "csv-stringify/sync";
import { parse } from "csv-parse/sync";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRADES_CSV = path.join(__dirname, "trades.csv");
const SAFETY_LOG = path.join(__dirname, "safety-check-log.json");
const RULES_FILE = path.join(__dirname, "rules.json");
const FEE_RATE = 0.001; // 0.1% estimated taker fee

const CSV_COLUMNS = [
  "datetime",
  "exchange",
  "symbol",
  "side",
  "quantity",
  "price",
  "total_value_usd",
  "fee_usd",
  "net_usd",
  "order_id",
  "mode",
  "notes",
];

const EASTER_EGG_NOTE =
  "Hey, if you're at this stage of the video, you must be enjoying it... perhaps you could hit subscribe now? :)";

// ---------------------------------------------------------------------------
// Exchange wiring
// ---------------------------------------------------------------------------

// Maps EXCHANGE -> { id: ccxt class id, passphrase: env var | null }
const EXCHANGE_MAP = {
  bitget: { id: "bitget", passphrase: "BITGET_PASSPHRASE" },
  binance: { id: "binance", passphrase: null },
  bybit: { id: "bybit", passphrase: null },
  okx: { id: "okx", passphrase: "OKX_PASSPHRASE" },
  coinbase: { id: "coinbase", passphrase: "COINBASE_PASSPHRASE" },
  kraken: { id: "kraken", passphrase: null },
  kucoin: { id: "kucoin", passphrase: "KUCOIN_PASSPHRASE" },
  gateio: { id: "gateio", passphrase: null },
  mexc: { id: "mexc", passphrase: null },
  bitfinex: { id: "bitfinex", passphrase: null },
};

function makeExchange() {
  const name = (process.env.EXCHANGE || "").trim().toLowerCase();
  const spec = EXCHANGE_MAP[name];
  if (!spec) {
    throw new Error(
      `Unknown EXCHANGE "${process.env.EXCHANGE}". Supported: ${Object.keys(
        EXCHANGE_MAP
      ).join(", ")}`
    );
  }
  const prefix = name.toUpperCase();
  const config = {
    apiKey: process.env[`${prefix}_API_KEY`] || undefined,
    secret: process.env[`${prefix}_API_SECRET`] || undefined,
    enableRateLimit: true,
  };
  if (spec.passphrase) {
    config.password = process.env[spec.passphrase] || undefined;
  }
  const ExchangeClass = ccxt[spec.id];
  return new ExchangeClass(config);
}

// ---------------------------------------------------------------------------
// Indicators
// ---------------------------------------------------------------------------

// candles: array of [timestamp, open, high, low, close, volume]
function computeIndicators(candles, specs) {
  const close = candles.map((c) => c[4]);
  const high = candles.map((c) => c[2]);
  const low = candles.map((c) => c[3]);
  const open = candles.map((c) => c[1]);
  const volume = candles.map((c) => c[5]);
  const source = { close, high, low, open, volume };

  const out = {};
  for (const spec of specs) {
    const series = source[spec.source || "close"];
    switch (spec.type) {
      case "rsi":
        out[spec.id] = pad(close.length, RSI.calculate({ values: series, period: spec.period }));
        break;
      case "ema":
        out[spec.id] = pad(close.length, EMA.calculate({ values: series, period: spec.period }));
        break;
      case "sma":
        out[spec.id] = pad(close.length, SMA.calculate({ values: series, period: spec.period }));
        break;
      case "vwap":
        out[spec.id] = vwap(high, low, close, volume);
        break;
      default:
        throw new Error(`Unsupported indicator type "${spec.type}"`);
    }
  }
  return out;
}

// Left-pad a shorter indicator series with nulls so index N lines up with candle N.
function pad(targetLen, values) {
  const gap = targetLen - values.length;
  return [...Array(Math.max(gap, 0)).fill(null), ...values];
}

// Cumulative session VWAP across the fetched window.
function vwap(high, low, close, volume) {
  const out = [];
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < close.length; i++) {
    const typical = (high[i] + low[i] + close[i]) / 3;
    cumPV += typical * volume[i];
    cumV += volume[i];
    out.push(cumV === 0 ? null : cumPV / cumV);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rule evaluation
// ---------------------------------------------------------------------------

// Resolve an operand token to a number using the last bar (offset 0) by default.
// Supports: numeric literals, OHLCV refs, indicator ids, and "id[-N]" lookback.
function resolveOperand(token, ctx) {
  if (typeof token === "number") return token;

  const m = String(token).match(/^([a-zA-Z_][\w]*)(?:\[-(\d+)\])?$/);
  if (!m) throw new Error(`Cannot parse operand "${token}"`);
  const name = m[1];
  const back = m[2] ? parseInt(m[2], 10) : 0;

  const series = ctx.series[name];
  if (!series) {
    throw new Error(
      `Unknown operand "${name}". Known: ${Object.keys(ctx.series).join(", ")}`
    );
  }
  const idx = series.length - 1 - back;
  return idx >= 0 ? series[idx] : null;
}

function applyOp(left, op, right, leftPrev, rightPrev) {
  switch (op) {
    case ">":
      return left > right;
    case "<":
      return left < right;
    case ">=":
      return left >= right;
    case "<=":
      return left <= right;
    case "==":
      return left === right;
    case "crosses_above":
      return leftPrev <= rightPrev && left > right;
    case "crosses_below":
      return leftPrev >= rightPrev && left < right;
    default:
      throw new Error(`Unsupported op "${op}"`);
  }
}

function evaluateGroup(group, ctx) {
  const results = group.conditions.map((cond) => {
    const left = resolveOperand(cond.left, ctx);
    const right = resolveOperand(cond.right, ctx);
    let pass;
    if (cond.op === "crosses_above" || cond.op === "crosses_below") {
      const leftPrev = resolveOperand(bumpBack(cond.left), ctx);
      const rightPrev = resolveOperand(bumpBack(cond.right), ctx);
      pass = applyOp(left, cond.op, right, leftPrev, rightPrev);
    } else {
      pass = applyOp(left, cond.op, right);
    }
    return {
      desc: cond.desc || `${cond.left} ${cond.op} ${cond.right}`,
      pass: Boolean(pass),
      leftValue: round(left),
      rightValue: round(right),
    };
  });
  const logic = group.logic || "all";
  const passed =
    logic === "any" ? results.some((r) => r.pass) : results.every((r) => r.pass);
  return { passed, logic, results };
}

// Shift an operand one bar back for crossover previous-value lookup.
function bumpBack(token) {
  if (typeof token === "number") return token;
  const m = String(token).match(/^([a-zA-Z_][\w]*)(?:\[-(\d+)\])?$/);
  const back = m[2] ? parseInt(m[2], 10) + 1 : 1;
  return `${m[1]}[-${back}]`;
}

// ---------------------------------------------------------------------------
// Trade log (trades.csv)
// ---------------------------------------------------------------------------

function ensureTradesFile() {
  if (fs.existsSync(TRADES_CSV)) return;
  const header = stringify([CSV_COLUMNS]);
  const eggRow = stringify([
    {
      datetime: new Date().toISOString(),
      exchange: "-",
      symbol: "-",
      side: "-",
      quantity: 0,
      price: 0,
      total_value_usd: 0,
      fee_usd: 0,
      net_usd: 0,
      order_id: "-",
      mode: "easter-egg",
      notes: EASTER_EGG_NOTE,
    },
  ], { header: false, columns: CSV_COLUMNS });
  fs.writeFileSync(TRADES_CSV, header + eggRow);
  console.log(`Created trade log: ${TRADES_CSV}`);
}

function readTrades() {
  if (!fs.existsSync(TRADES_CSV)) return [];
  const raw = fs.readFileSync(TRADES_CSV, "utf8");
  if (!raw.trim()) return [];
  return parse(raw, { columns: true, skip_empty_lines: true });
}

function appendTrade(row) {
  ensureTradesFile();
  const line = stringify([row], { header: false, columns: CSV_COLUMNS });
  fs.appendFileSync(TRADES_CSV, line);
}

function tradesPlacedToday() {
  const today = new Date().toISOString().slice(0, 10);
  return readTrades().filter(
    (r) =>
      (r.mode === "paper" || r.mode === "live") &&
      String(r.datetime).slice(0, 10) === today
  ).length;
}

// ---------------------------------------------------------------------------
// Safety check log (safety-check-log.json)
// ---------------------------------------------------------------------------

function appendSafetyLog(entry) {
  let log = [];
  if (fs.existsSync(SAFETY_LOG)) {
    try {
      log = JSON.parse(fs.readFileSync(SAFETY_LOG, "utf8"));
      if (!Array.isArray(log)) log = [];
    } catch {
      log = [];
    }
  }
  log.push(entry);
  fs.writeFileSync(SAFETY_LOG, JSON.stringify(log, null, 2));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function round(n, dp = 6) {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  return Number(Number(n).toFixed(dp));
}

function num(envVar, fallback) {
  const v = parseFloat(process.env[envVar]);
  return Number.isFinite(v) ? v : fallback;
}

// ---------------------------------------------------------------------------
// Tax summary
// ---------------------------------------------------------------------------

function taxSummary() {
  const rows = readTrades().filter((r) => r.mode === "paper" || r.mode === "live");
  const totalTrades = rows.length;
  const totalVolume = rows.reduce(
    (s, r) => s + (parseFloat(r.total_value_usd) || 0),
    0
  );
  const totalFees = rows.reduce((s, r) => s + (parseFloat(r.fee_usd) || 0), 0);

  console.log("\n=== Tax summary ===");
  console.log(`Trade log:        ${TRADES_CSV}`);
  console.log(`Total trades:     ${totalTrades}`);
  console.log(`Total volume USD: ${totalVolume.toFixed(2)}`);
  console.log(`Estimated fees:   ${totalFees.toFixed(2)} USD (at ${FEE_RATE * 100}%)`);
  const live = rows.filter((r) => r.mode === "live").length;
  const paper = rows.filter((r) => r.mode === "paper").length;
  console.log(`Live / paper:     ${live} live, ${paper} paper`);
  console.log("===================\n");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  if (process.argv.includes("--tax-summary")) {
    // Pure CSV reader — never touches the exchange.
    taxSummary();
    return;
  }

  const rules = JSON.parse(fs.readFileSync(RULES_FILE, "utf8"));
  const paper =
    String(process.env.PAPER_TRADING ?? "true").toLowerCase() !== "false";
  const exchangeName = (process.env.EXCHANGE || "").trim().toLowerCase();
  const maxTradeUsd = num("MAX_TRADE_SIZE_USD", 50);
  const maxPerDay = num("MAX_TRADES_PER_DAY", 3);
  const portfolioUsd = num("PORTFOLIO_VALUE_USD", 1000);

  console.log(`\nZimm bot — ${rules.name}`);
  console.log(`Exchange: ${exchangeName}  Symbol: ${rules.symbol}  TF: ${rules.timeframe}`);
  console.log(`Mode: ${paper ? "PAPER (no real orders)" : "LIVE"}\n`);

  const exchange = makeExchange();
  const limit = 200;
  const candles = await exchange.fetchOHLCV(
    rules.symbol,
    rules.timeframe,
    undefined,
    limit
  );
  if (!candles || candles.length < 20) {
    throw new Error(`Not enough candle data returned for ${rules.symbol}`);
  }
  const lastClose = candles[candles.length - 1][4];

  const indicators = computeIndicators(candles, rules.indicators);
  const ctx = {
    series: {
      ...indicators,
      close: candles.map((c) => c[4]),
      open: candles.map((c) => c[1]),
      high: candles.map((c) => c[2]),
      low: candles.map((c) => c[3]),
      volume: candles.map((c) => c[5]),
    },
  };

  console.log("Indicator values (latest bar):");
  for (const spec of rules.indicators) {
    const s = indicators[spec.id];
    console.log(`  ${spec.id.padEnd(8)} = ${round(s[s.length - 1])}`);
  }
  console.log(`  ${"close".padEnd(8)} = ${round(lastClose)}\n`);

  const evalResult = evaluateGroup(rules.entry, ctx);
  console.log(`Entry conditions (logic: ${evalResult.logic}):`);
  for (const r of evalResult.results) {
    console.log(
      `  [${r.pass ? "PASS" : "FAIL"}] ${r.desc}  (left=${r.leftValue} right=${r.rightValue})`
    );
  }

  // Safety guardrails (independent of strategy).
  const placedToday = tradesPlacedToday();
  let qty = +(Math.min(maxTradeUsd, portfolioUsd) / lastClose).toFixed(8);
  const tradeUsd = qty * lastClose;
  const guardrails = [];
  if (placedToday >= maxPerDay)
    guardrails.push(`daily trade cap reached (${placedToday}/${maxPerDay})`);
  if (tradeUsd > maxTradeUsd + 1e-9)
    guardrails.push(`trade size ${tradeUsd.toFixed(2)} exceeds cap ${maxTradeUsd}`);
  if (qty <= 0) guardrails.push("computed quantity is zero");

  const willTrade = evalResult.passed && guardrails.length === 0;

  let decisionNote;
  if (!evalResult.passed) {
    const failed = evalResult.results.filter((r) => !r.pass).map((r) => r.desc);
    decisionNote = `Blocked by strategy: ${failed.join("; ")}`;
  } else if (guardrails.length > 0) {
    decisionNote = `Blocked by guardrails: ${guardrails.join("; ")}`;
  } else {
    decisionNote = "All conditions passed";
  }

  console.log(`\nDecision: ${willTrade ? "EXECUTE" : "BLOCK"} — ${decisionNote}\n`);

  let orderId = "-";
  let mode = "blocked";

  if (willTrade) {
    if (paper) {
      orderId = `paper-${Date.now()}`;
      mode = "paper";
      console.log(`Paper order: ${rules.side} ${qty} ${rules.symbol} @ ~${lastClose}`);
    } else {
      const order = await exchange.createMarketOrder(
        rules.symbol,
        rules.side,
        qty
      );
      orderId = order.id || `live-${Date.now()}`;
      mode = "live";
      console.log(`LIVE order placed: ${orderId}`);
    }
    const fee = +(tradeUsd * FEE_RATE).toFixed(4);
    appendTrade({
      datetime: new Date().toISOString(),
      exchange: exchangeName,
      symbol: rules.symbol,
      side: rules.side,
      quantity: qty,
      price: round(lastClose),
      total_value_usd: +tradeUsd.toFixed(4),
      fee_usd: fee,
      net_usd: +(tradeUsd - fee).toFixed(4),
      order_id: orderId,
      mode,
      notes: rules.name,
    });
  } else {
    // Record the blocked attempt so it shows in the audit trail.
    appendTrade({
      datetime: new Date().toISOString(),
      exchange: exchangeName,
      symbol: rules.symbol,
      side: rules.side,
      quantity: 0,
      price: round(lastClose),
      total_value_usd: 0,
      fee_usd: 0,
      net_usd: 0,
      order_id: "-",
      mode: "blocked",
      notes: decisionNote,
    });
  }

  appendSafetyLog({
    timestamp: new Date().toISOString(),
    strategy: rules.name,
    exchange: exchangeName,
    symbol: rules.symbol,
    timeframe: rules.timeframe,
    paper,
    indicators: Object.fromEntries(
      rules.indicators.map((s) => [
        s.id,
        round(indicators[s.id][indicators[s.id].length - 1]),
      ])
    ),
    close: round(lastClose),
    conditions: evalResult.results,
    guardrails,
    decision: willTrade ? "execute" : "block",
    reason: decisionNote,
    order_id: orderId,
    mode,
  });

  console.log(`Audit trail appended to ${SAFETY_LOG}`);
}

// Exported for testing. The bot still runs as a script via `node bot.js`.
export {
  computeIndicators,
  vwap,
  resolveOperand,
  evaluateGroup,
  ensureTradesFile,
  appendTrade,
  tradesPlacedToday,
  appendSafetyLog,
};

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`\nError: ${err.message}`);
    process.exit(1);
  });
}
