/**
 * Risk Manager — prop firm drawdown rules.
 *
 * This is the hard guardrail layer. It runs *independently* of whatever Claude
 * decides: even if the decision engine says "take the trade", the Risk Manager
 * can veto it or shrink it. Prop firm accounts (Topstep, Apex, etc.) blow up
 * when one of these limits is breached, so they are enforced here, in code,
 * not left to the model's judgement.
 *
 * Rules enforced:
 *   - Trailing max drawdown (account is "blown" if equity drops below the
 *     trailing threshold measured from the high-water mark)
 *   - Daily loss limit
 *   - Max contracts per trade
 *   - Max open positions
 *   - Max risk ($) per trade — derived from the stop distance
 *   - Max trades per day
 *   - Trading-hours window (no new entries outside the session)
 */

// --- helpers ---------------------------------------------------------------

export function instrumentSpec(rules, symbol) {
  const root = symbolRoot(symbol);
  const spec = rules.instruments?.[root];
  if (!spec) {
    throw new Error(
      `Unknown instrument "${symbol}". Add "${root}" to risk.json instruments.`
    );
  }
  return { root, ...spec };
}

// "MNQH5" / "MNQ1!" / "MNQ" -> "MNQ". TradingView sends a few different shapes.
export function symbolRoot(symbol) {
  const s = String(symbol).toUpperCase().trim();
  const m = s.match(/^[A-Z]+(?=[A-Z0-9!]*$)/); // leading letters
  // Strip a trailing month/year code or "1!" continuous-contract suffix.
  const root = s.replace(/[FGHJKMNQUVXZ]\d{1,2}$/, "").replace(/\d*!$/, "");
  return (root || (m ? m[0] : s)).replace(/[^A-Z]/g, "") || s;
}

// Current trailing-drawdown floor: equity is not allowed below this.
export function drawdownFloor(rules, state) {
  if (rules.trailing_type === "static") {
    return rules.starting_balance - rules.max_trailing_drawdown;
  }
  // intraday_peak: floor trails the high-water mark but never exceeds the
  // starting-balance + profit-target cap (typical prop-firm behaviour: once the
  // trailing threshold reaches the starting balance it usually locks there, but
  // we keep it simple and trail from the peak).
  return state.equity_high_water_mark - rules.max_trailing_drawdown;
}

// Dollar risk of a trade given its stop distance.
export function tradeRiskUsd(rules, symbol, qty, entry, stop) {
  const spec = instrumentSpec(rules, symbol);
  const ticks = Math.abs(entry - stop) / spec.tick_size;
  return ticks * spec.tick_value * qty;
}

function withinTradingHours(rules) {
  const tz = rules.trading_hours?.timezone || "America/New_York";
  const now = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());
  const [h, m] = now.split(":").map((n) => parseInt(n, 10));
  const mins = h * 60 + m;
  const [sh, sm] = (rules.trading_hours?.start || "00:00").split(":").map(Number);
  const [eh, em] = (rules.trading_hours?.end || "23:59").split(":").map(Number);
  return mins >= sh * 60 + sm && mins <= eh * 60 + em;
}

// --- pre-trade check -------------------------------------------------------

/**
 * Decide whether the account is *allowed* to open any new trade right now,
 * before we even ask Claude. Returns { allowed, reasons[] }.
 */
export function preCheck(rules, state) {
  const reasons = [];
  const floor = drawdownFloor(rules, state);

  if (state.equity <= floor) {
    reasons.push(
      `account at/over trailing drawdown: equity ${state.equity.toFixed(
        2
      )} <= floor ${floor.toFixed(2)}`
    );
  }
  if (state.realized_pnl_today <= -Math.abs(rules.daily_loss_limit)) {
    reasons.push(
      `daily loss limit hit: ${state.realized_pnl_today.toFixed(2)} <= -${
        rules.daily_loss_limit
      }`
    );
  }
  if (state.trades_today >= rules.max_trades_per_day) {
    reasons.push(
      `daily trade cap reached (${state.trades_today}/${rules.max_trades_per_day})`
    );
  }
  if (state.open_positions.length >= rules.max_open_positions) {
    reasons.push(
      `max open positions reached (${state.open_positions.length}/${rules.max_open_positions})`
    );
  }
  if (!withinTradingHours(rules)) {
    reasons.push(
      `outside trading hours (${rules.trading_hours?.start}-${rules.trading_hours?.end} ${rules.trading_hours?.timezone})`
    );
  }

  return { allowed: reasons.length === 0, reasons, drawdown_floor: floor };
}

// --- sizing / final gate ---------------------------------------------------

/**
 * Take Claude's proposed trade and clamp it to the risk rules. Returns
 * { approved, qty, stop, target, reasons[], risk_usd }.
 *
 * `decision` is the structured output from the decision engine:
 *   { action, symbol, quantity, stop_price, target_price, ... }
 */
export function sizeAndGate(rules, state, decision) {
  const reasons = [];
  const symbol = decision.symbol;
  const spec = instrumentSpec(rules, symbol);

  let qty = Math.max(0, Math.floor(decision.quantity || 0));

  // Hard cap on contracts per trade.
  if (qty > rules.max_contracts_per_trade) {
    reasons.push(
      `clamped contracts ${qty} -> ${rules.max_contracts_per_trade} (per-trade cap)`
    );
    qty = rules.max_contracts_per_trade;
  }

  const entry = decision.reference_price;
  let stop = decision.stop_price;
  let target = decision.target_price;

  // If the model didn't supply a stop, derive one from the default tick stop.
  if (!Number.isFinite(stop)) {
    const dist = rules.default_stop_ticks * spec.tick_size;
    stop = decision.action === "buy" ? entry - dist : entry + dist;
    reasons.push(`no stop supplied; using default ${rules.default_stop_ticks} ticks`);
  }
  if (!Number.isFinite(target)) {
    const dist = rules.default_target_ticks * spec.tick_size;
    target = decision.action === "buy" ? entry + dist : entry - dist;
  }

  // Shrink quantity until the dollar risk fits the per-trade cap.
  while (qty > 0 && tradeRiskUsd(rules, symbol, qty, entry, stop) > rules.max_risk_per_trade_usd) {
    qty -= 1;
  }
  if (qty === 0) {
    reasons.push(
      `risk per contract exceeds max_risk_per_trade_usd ($${rules.max_risk_per_trade_usd}); cannot size`
    );
  }

  const risk_usd = qty > 0 ? tradeRiskUsd(rules, symbol, qty, entry, stop) : 0;

  // Don't let this trade's worst case breach the trailing drawdown floor.
  const floor = drawdownFloor(rules, state);
  if (qty > 0 && state.equity - risk_usd < floor) {
    reasons.push(
      `worst-case loss would breach drawdown floor (${(state.equity - risk_usd).toFixed(
        2
      )} < ${floor.toFixed(2)})`
    );
    qty = 0;
  }

  // Don't let this trade's worst case breach today's loss limit.
  const remainingDaily = rules.daily_loss_limit + state.realized_pnl_today; // pnl_today is negative when down
  if (qty > 0 && risk_usd > remainingDaily) {
    reasons.push(
      `worst-case loss ${risk_usd.toFixed(2)} exceeds remaining daily allowance ${remainingDaily.toFixed(
        2
      )}`
    );
    qty = 0;
  }

  return {
    approved: qty > 0,
    qty,
    stop: round(stop, 4),
    target: round(target, 4),
    risk_usd: round(risk_usd, 2),
    reasons,
  };
}

function round(n, dp) {
  return Number(Number(n).toFixed(dp));
}
