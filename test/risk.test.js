import { test } from "node:test";
import assert from "node:assert/strict";

import {
  symbolRoot,
  instrumentSpec,
  tradeRiskUsd,
  drawdownFloor,
  preCheck,
  sizeAndGate,
} from "../src/risk.js";
import { normaliseAlert } from "../src/pipeline.js";
import { fallbackDecision } from "../src/claude.js";

const rules = {
  starting_balance: 50000,
  max_trailing_drawdown: 2000,
  trailing_type: "intraday_peak",
  daily_loss_limit: 1000,
  max_contracts_per_trade: 5,
  max_open_positions: 1,
  max_risk_per_trade_usd: 300,
  max_trades_per_day: 10,
  default_stop_ticks: 40,
  default_target_ticks: 80,
  trading_hours: { start: "00:00", end: "23:59", timezone: "America/New_York" },
  instruments: {
    MNQ: { tick_size: 0.25, tick_value: 0.5, name: "Micro Nasdaq" },
    ES: { tick_size: 0.25, tick_value: 12.5, name: "E-mini S&P" },
  },
};

function freshState(overrides = {}) {
  return {
    equity: 50000,
    equity_high_water_mark: 50000,
    realized_pnl_total: 0,
    day_key: "2099-01-01",
    realized_pnl_today: 0,
    trades_today: 0,
    open_positions: [],
    ...overrides,
  };
}

test("symbolRoot strips contract month/year and continuous suffixes", () => {
  assert.equal(symbolRoot("MNQ"), "MNQ");
  assert.equal(symbolRoot("MNQH5"), "MNQ");
  assert.equal(symbolRoot("MNQ1!"), "MNQ");
  assert.equal(symbolRoot("es"), "ES");
});

test("instrumentSpec resolves known roots, throws on unknown", () => {
  assert.equal(instrumentSpec(rules, "MNQH5").tick_value, 0.5);
  assert.throws(() => instrumentSpec(rules, "ZZZ"), /Unknown instrument/);
});

test("tradeRiskUsd computes dollar risk from stop distance", () => {
  // MNQ: 40 ticks * 0.25 = 10 points; risk = 40 ticks * $0.5 * 2 = $40
  assert.equal(tradeRiskUsd(rules, "MNQ", 2, 18500, 18490), 40);
});

test("drawdownFloor trails the high-water mark", () => {
  const s = freshState({ equity_high_water_mark: 51000 });
  assert.equal(drawdownFloor(rules, s), 49000);
});

test("preCheck blocks when daily loss limit is hit", () => {
  const s = freshState({ realized_pnl_today: -1000 });
  const r = preCheck(rules, s);
  assert.equal(r.allowed, false);
  assert.match(r.reasons.join(), /daily loss limit/);
});

test("preCheck blocks when equity is at the drawdown floor", () => {
  const s = freshState({ equity: 48000, equity_high_water_mark: 50000 });
  const r = preCheck(rules, s);
  assert.equal(r.allowed, false);
  assert.match(r.reasons.join(), /trailing drawdown/);
});

test("preCheck allows a healthy account", () => {
  assert.equal(preCheck(rules, freshState()).allowed, true);
});

test("sizeAndGate clamps contracts to the per-trade cap", () => {
  const decision = {
    action: "buy",
    symbol: "MNQ",
    quantity: 50,
    reference_price: 18500,
    stop_price: 18499.75, // 1 tick -> tiny risk so the contract cap binds first
    target_price: 18505,
  };
  const g = sizeAndGate(rules, freshState(), decision);
  assert.equal(g.qty, rules.max_contracts_per_trade);
});

test("sizeAndGate shrinks size to respect max risk per trade", () => {
  // ES: 40-tick stop = 40 * $12.5 = $500 per contract > $300 cap -> 0 contracts
  const decision = {
    action: "buy",
    symbol: "ES",
    quantity: 3,
    reference_price: 5000,
    stop_price: 4990, // 40 ticks
    target_price: 5020,
  };
  const g = sizeAndGate(rules, freshState(), decision);
  assert.equal(g.qty, 0);
  assert.equal(g.approved, false);
});

test("sizeAndGate fills in a default stop when none is supplied", () => {
  const decision = {
    action: "buy",
    symbol: "MNQ",
    quantity: 1,
    reference_price: 18500,
    stop_price: NaN,
    target_price: NaN,
  };
  const g = sizeAndGate(rules, freshState(), decision);
  // default 40 ticks below entry
  assert.equal(g.stop, 18490);
  assert.equal(g.approved, true);
});

test("normaliseAlert maps TradingView field aliases", () => {
  const a = normaliseAlert({ ticker: "mnq", side: "BUY", close: 18500, sl: 18490, tp: 18520 });
  assert.equal(a.symbol, "MNQ");
  assert.equal(a.action, "buy");
  assert.equal(a.price, 18500);
  assert.equal(a.stop, 18490);
  assert.equal(a.target, 18520);
});

test("fallbackDecision mirrors the alert with a default stop/target", () => {
  const d = fallbackDecision({ symbol: "MNQ", action: "buy", price: 18500 }, rules);
  assert.equal(d.action, "buy");
  assert.equal(d.quantity, 1);
  assert.equal(d.stop_price, 18490); // 40 ticks
  assert.equal(d.target_price, 18520); // 80 ticks
});
