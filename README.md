# Zimm — TradingView → Claude → Tradovate trading pipeline

An automated futures trading pipeline for prop-firm accounts. A TradingView
alert hits a webhook server, Claude decides whether (and how) to trade, the
order is sent to Tradovate, and a Risk Manager enforces prop-firm drawdown
rules at every step. **Paper-trading by default — no real orders move until you
explicitly turn it off.**

```
TradingView Alert
   → Railway Webhook Server      (server.js)
   → Claude API decision engine  (src/claude.js)   — take it? side / size / stop / target
   → Tradovate API execution     (src/tradovate.js) — bracket order (entry + stop + target)
   → Risk Manager                (src/risk.js)      — prop-firm drawdown rules, enforced in code
```

## Quick start

```bash
npm install
cp .env.example .env      # set WEBHOOK_SECRET; add API keys when ready
npm start                 # starts the webhook server (paper mode)
```

Then point a TradingView alert at `https://<your-app>/webhook` with a JSON
message body:

```json
{
  "secret": "your-webhook-secret",
  "symbol": "MNQ",
  "action": "buy",
  "price": {{close}},
  "strategy": "ORB breakout",
  "timeframe": "5m"
}
```

`action` is `buy`, `sell`, or `close`. `stop` / `target` are optional — if you
omit them, Claude (or the fallback) sets sensible ones from `risk.json`.

## How it works

1. **Webhook server** (`server.js`) receives the alert and checks the shared
   `WEBHOOK_SECRET` (header `X-Webhook-Secret` or a `"secret"` field).
2. **Risk Manager pre-check** (`src/risk.js`) asks: is the account allowed to
   trade *at all* right now? (trailing drawdown, daily loss limit, max open
   positions, daily trade cap, trading-hours window).
3. **Claude decision engine** (`src/claude.js`) gets the alert plus the live
   account/risk snapshot and returns a structured decision — `buy`/`sell`/
   `close`/`skip`, contract quantity, stop, target, confidence and reasoning.
   Uses Claude Opus 4.8 with adaptive thinking and structured outputs. *No
   `ANTHROPIC_API_KEY`? It falls back to a deterministic decision so paper
   testing still works.*
4. **Risk Manager size & gate** clamps the proposal to hard limits: per-trade
   contract cap, max `$` risk per trade (derived from the stop distance), and a
   check that the worst case can't breach the drawdown floor or daily limit.
5. **Tradovate execution** places a bracket order (entry + protective stop +
   profit target) via the OSO endpoint. Simulated in paper mode.
6. Every alert, decision, risk check and order is appended to `audit-log.jsonl`,
   and account state (equity, high-water mark, daily P&L, open positions) is
   tracked in `risk-state.json`.

## Risk Manager (`risk.json`)

The prop-firm rules live in `risk.json` — edit it to match your evaluation /
funded account:

| Field | Meaning |
|---|---|
| `starting_balance`, `profit_target` | Account size and target |
| `max_trailing_drawdown`, `trailing_type` | Trailing drawdown (`intraday_peak` or `static`) |
| `daily_loss_limit` | Max realized loss before trading stops for the day |
| `max_contracts_per_trade`, `max_open_positions` | Position caps |
| `max_risk_per_trade_usd` | Per-trade `$` risk cap (sizes the position down) |
| `max_trades_per_day` | Daily trade cap |
| `default_stop_ticks`, `default_target_ticks` | Used when an alert omits stop/target |
| `trading_hours` | Session window for new entries (timezone-aware) |
| `instruments` | Tick size / tick value per instrument (MNQ, MES, ES, NQ, …) |

These are enforced **independently of Claude** — even if the model says "trade",
the Risk Manager can veto or shrink it.

## Endpoints

- `POST /webhook` — receive a TradingView alert (secret required).
- `GET /health` — status + current risk snapshot (equity, HWM, daily P&L, open
  positions). Handy for Railway monitoring.
- `GET /` — basic liveness.

## Deployment (Railway)

`railway.json` runs `node server.js` 24/7 and restarts on failure. Set your
variables, then deploy:

```bash
railway variables set WEBHOOK_SECRET=...           # required
railway variables set ANTHROPIC_API_KEY=...        # optional (fallback if unset)
# Go live only after watching it on the demo environment:
railway variables set TRADOVATE_ENV=demo           # demo until you're sure
railway variables set PAPER_TRADING=false          # real orders
railway variables set TRADOVATE_USERNAME=... TRADOVATE_PASSWORD=... \
                      TRADOVATE_CID=... TRADOVATE_SECRET=...
```

## Safety

- **Paper trading is the default.** Real Tradovate orders require *both*
  `PAPER_TRADING=false` *and* credentials, and default to the Tradovate **demo**
  environment until you set `TRADOVATE_ENV=live`.
- The Risk Manager caps are enforced in code, independently of the strategy and
  of the model.
- Always set `WEBHOOK_SECRET` in production — without it the endpoint is open.

## Tests

```bash
npm test        # node --test, covers the Risk Manager + alert parsing
```

## Also in this repo

`bot.js` is the earlier cron-driven crypto bot (TradingView strategy rules +
ccxt). It's independent of the webhook pipeline; run it with `npm run bot` /
`npm run tax`. See `prompts/` for its onboarding flow.

---

Nothing here is financial advice. Trade at your own risk.
