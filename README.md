# Zimm — automated crypto trading bot

An automated trading bot that connects TradingView, Claude, and a crypto
exchange. It reads market data, evaluates the strategy in `rules.json`, applies
hard safety guardrails, and places trades on a schedule. **Paper-trading by
default — no real money moves until you explicitly turn it off.**

> Run the onboarding agent: paste `prompts/02-one-shot-trade.md` into Claude
> Code and follow along. It walks you through every step below.

## Quick start

```bash
npm install
cp .env.example .env      # then fill in your exchange API keys
node bot.js               # run one safety check + (paper) trade
node bot.js --tax-summary # print trade / volume / fee totals
```

## How it works

1. `bot.js` loads `.env` and `rules.json`.
2. It connects to the exchange in `EXCHANGE` via [ccxt](https://github.com/ccxt/ccxt)
   (10 exchanges supported: BitGet, Binance, Bybit, OKX, Coinbase Advanced,
   Kraken, KuCoin, Gate.io, MEXC, Bitfinex).
3. It fetches OHLCV for the strategy's `symbol` / `timeframe` and computes the
   indicators (`vwap`, `rsi`, `ema`, `sma`).
4. It evaluates every entry condition and prints PASS/FAIL with the actual
   numbers it saw.
5. Independent guardrails enforce `MAX_TRADE_SIZE_USD` and
   `MAX_TRADES_PER_DAY` regardless of the strategy.
6. If everything passes it places a market order (simulated when
   `PAPER_TRADING=true`).
7. Every decision is appended to `safety-check-log.json`; every trade (and
   blocked attempt) to `trades.csv`.

## Strategy (`rules.json`)

Declarative JSON. The shipped demo is a 1-minute VWAP + RSI(3) + EMA(8)
scalper. Operands can be numbers, `close/open/high/low/volume`, an indicator
`id`, or `id[-N]` for N bars back. Ops: `> < >= <= == crosses_above
crosses_below`. Groups use `logic: "all"` (AND) or `"any"` (OR). See
`prompts/01-extract-strategy.md` for the full schema — that prompt also lets
Claude build a `rules.json` from a YouTube trader's transcripts via Apify.

## Deployment

`railway.json` runs `node bot.js` on a cron schedule (default every 4 hours).
Flip to live trading only when you're ready:

```bash
railway variables set PAPER_TRADING=false
```

## Docs

- `docs/exchanges/*.md` — per-exchange API key instructions.
- `docs/setup-windows.md`, `docs/setup-linux.md` — platform setup + TradingView
  MCP.

## Safety

- Paper trading is the default. Real orders require `PAPER_TRADING=false`.
- API keys must never have withdrawal permission enabled.
- `MAX_TRADE_SIZE_USD` and `MAX_TRADES_PER_DAY` are hard caps enforced
  independently of the strategy.

Nothing here is financial advice. Trade at your own risk.
