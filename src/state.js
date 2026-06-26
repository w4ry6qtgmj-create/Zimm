/**
 * Persistent risk state.
 *
 * The Risk Manager needs to remember things between webhook calls:
 *   - the equity high-water mark (for trailing drawdown)
 *   - realized P&L so far today (for the daily loss limit)
 *   - how many trades were placed today / how many positions are open
 *
 * State is kept in a small JSON file. NOTE: Railway containers are ephemeral —
 * for production you would back this with a database (Postgres, Redis, etc.).
 * The file is good enough for paper trading and a single-instance deployment,
 * and the shape is intentionally DB-friendly so swapping the backend is easy.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(__dirname, "..", "risk-state.json");

function todayKey(timezone) {
  // YYYY-MM-DD in the configured trading timezone, so "daily" limits reset on
  // the right calendar boundary rather than UTC midnight.
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function defaultState(rules) {
  return {
    equity: rules.starting_balance,
    equity_high_water_mark: rules.starting_balance,
    realized_pnl_total: 0,
    day_key: todayKey(rules.trading_hours?.timezone),
    realized_pnl_today: 0,
    trades_today: 0,
    open_positions: [], // [{ symbol, action, qty, entry, stop, target, order_id, opened_at }]
  };
}

export function loadState(rules) {
  let state;
  if (fs.existsSync(STATE_FILE)) {
    try {
      state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    } catch {
      state = defaultState(rules);
    }
  } else {
    state = defaultState(rules);
  }

  // Roll the day forward if the calendar date changed since we last wrote.
  const key = todayKey(rules.trading_hours?.timezone);
  if (state.day_key !== key) {
    state.day_key = key;
    state.realized_pnl_today = 0;
    state.trades_today = 0;
  }
  return state;
}

export function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  return state;
}

export const STATE_FILE_PATH = STATE_FILE;
