/**
 * Claude API decision engine.
 *
 * The webhook gives us a raw TradingView alert. Instead of blindly forwarding
 * it to the broker, we hand Claude the alert *plus* the live account / risk
 * context and let it make the final call: take the trade or skip it, on which
 * side, how many contracts, and where to put the stop and target.
 *
 * The Risk Manager still has the last word (see src/risk.js) — Claude proposes,
 * risk disposes. Claude's job is the judgement call ("is this a clean signal,
 * given how much room I have left in the account today?").
 *
 * Uses the official Anthropic SDK with Claude Opus 4.8, adaptive thinking, and
 * structured outputs so the response is always a valid decision object.
 */

import Anthropic from "@anthropic-ai/sdk";
import { instrumentSpec, drawdownFloor } from "./risk.js";
import { log } from "./log.js";

const MODEL = "claude-opus-4-8";

// JSON schema the model must conform to (structured outputs).
const DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["buy", "sell", "close", "skip"],
      description:
        "buy/sell to open or add, close to flatten, skip to take no action.",
    },
    symbol: { type: "string", description: "Instrument root, e.g. MNQ." },
    quantity: {
      type: "integer",
      description: "Proposed contract count (Risk Manager may shrink this).",
    },
    reference_price: {
      type: "number",
      description: "Price the decision is anchored to (usually the alert price).",
    },
    stop_price: { type: "number", description: "Protective stop price." },
    target_price: { type: "number", description: "Profit target price." },
    confidence: {
      type: "number",
      description: "0..1 confidence in this decision.",
    },
    reasoning: {
      type: "string",
      description: "One or two sentences explaining the decision.",
    },
  },
  required: [
    "action",
    "symbol",
    "quantity",
    "reference_price",
    "stop_price",
    "target_price",
    "confidence",
    "reasoning",
  ],
};

const SYSTEM_PROMPT = `You are the decision engine for an automated futures trading bot that trades
prop-firm evaluation accounts. You receive a TradingView alert and a snapshot of
the account's current risk state, and you decide what order (if any) to send to
the broker.

Principles:
- Capital preservation first. Prop accounts are lost by breaching the trailing
  drawdown or the daily loss limit, not by missing one trade. When room is tight,
  size down or skip.
- Respect the signal. If the alert is a clean entry and there is ample risk
  budget, take it at a sensible size.
- Always define a stop and a target. If the alert supplies them, prefer them;
  otherwise place a stop a reasonable distance from entry based on the
  instrument and a target at least as far as the stop (>= 1:1).
- Never propose more contracts than the per-trade cap you are told.
- If the account is already near a limit, return action "skip" and say why.

You only decide direction, size, stop and target. A separate Risk Manager will
clamp your proposal to hard limits afterwards, so propose what you believe is
correct and let it enforce the ceilings.`;

export function isEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * Ask Claude for a decision. Returns the structured decision object plus a
 * `source` field ("claude" or "fallback").
 */
export async function decide({ alert, rules, state }) {
  const context = buildContext({ alert, rules, state });

  if (!isEnabled()) {
    // No API key configured — fall back to a deterministic decision so the
    // pipeline still works for paper testing. The Risk Manager still gates it.
    return { ...fallbackDecision(alert, rules), source: "fallback" };
  }

  const client = new Anthropic();
  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      thinking: { type: "adaptive" },
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: DECISION_SCHEMA },
      },
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Here is the incoming alert and the account state. Decide what to do.\n\n${context}`,
        },
      ],
    });

    const decision = extractJson(response);
    return { ...decision, source: "claude" };
  } catch (err) {
    log.error(`Claude decision failed (${err.message}); using fallback`);
    return { ...fallbackDecision(alert, rules), source: "fallback", error: err.message };
  }
}

// Pull the JSON text block out of the response and parse it.
function extractJson(response) {
  const textBlock = [...response.content].reverse().find((b) => b.type === "text");
  if (!textBlock) throw new Error("no text block in Claude response");
  return JSON.parse(textBlock.text);
}

// Human-readable context block we hand the model.
function buildContext({ alert, rules, state }) {
  const spec = safeSpec(rules, alert.symbol);
  const floor = drawdownFloor(rules, state);
  return [
    "## TradingView alert",
    JSON.stringify(alert, null, 2),
    "",
    "## Instrument",
    spec
      ? `${spec.root} (${spec.name}) tick_size=${spec.tick_size} tick_value=$${spec.tick_value}`
      : `Unknown instrument ${alert.symbol}`,
    "",
    "## Account / risk state",
    `equity: $${state.equity.toFixed(2)}`,
    `equity_high_water_mark: $${state.equity_high_water_mark.toFixed(2)}`,
    `trailing_drawdown_floor: $${floor.toFixed(2)} (equity must stay above this)`,
    `room_to_floor: $${(state.equity - floor).toFixed(2)}`,
    `realized_pnl_today: $${state.realized_pnl_today.toFixed(2)}`,
    `daily_loss_limit: $${rules.daily_loss_limit} (remaining today: $${(
      rules.daily_loss_limit + state.realized_pnl_today
    ).toFixed(2)})`,
    `trades_today: ${state.trades_today}/${rules.max_trades_per_day}`,
    `open_positions: ${JSON.stringify(state.open_positions)}`,
    "",
    "## Hard limits you must respect",
    `max_contracts_per_trade: ${rules.max_contracts_per_trade}`,
    `max_open_positions: ${rules.max_open_positions}`,
    `max_risk_per_trade_usd: $${rules.max_risk_per_trade_usd}`,
  ].join("\n");
}

function safeSpec(rules, symbol) {
  try {
    return instrumentSpec(rules, symbol);
  } catch {
    return null;
  }
}

/**
 * Deterministic fallback used when the API is unavailable or errors. Mirrors the
 * alert's intent with a conservative single-contract default; the Risk Manager
 * sizes and gates it afterwards.
 */
export function fallbackDecision(alert, rules) {
  const action = ["buy", "sell", "close"].includes(String(alert.action).toLowerCase())
    ? String(alert.action).toLowerCase()
    : "skip";
  const entry = Number(alert.price);
  let stop = Number(alert.stop);
  let target = Number(alert.target);
  const spec = safeSpec(rules, alert.symbol);

  if (spec && action !== "skip" && action !== "close") {
    if (!Number.isFinite(stop)) {
      const d = rules.default_stop_ticks * spec.tick_size;
      stop = action === "buy" ? entry - d : entry + d;
    }
    if (!Number.isFinite(target)) {
      const d = rules.default_target_ticks * spec.tick_size;
      target = action === "buy" ? entry + d : entry - d;
    }
  }

  return {
    action,
    symbol: alert.symbol,
    quantity: Number.isFinite(Number(alert.quantity)) ? Number(alert.quantity) : 1,
    reference_price: entry,
    stop_price: Number.isFinite(stop) ? stop : entry,
    target_price: Number.isFinite(target) ? target : entry,
    confidence: 0.4,
    reasoning: "Fallback decision (Claude unavailable): mirroring the alert with a conservative default size.",
  };
}
