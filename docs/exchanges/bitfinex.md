# Bitfinex — API key setup

Bitfinex does **not** use a passphrase. You will end up with an **API Key** and
an **API Secret**.

## Steps

1. Log in to <https://www.bitfinex.com>.
2. Profile icon (top right) → **API Keys** (or
   <https://setting.bitfinex.com/api>).
3. Click **Create New Key**.
4. Permissions: enable **Orders** (read + write) and **Wallets** (read). Leave
   **Withdraw** **OFF**.
5. (Optional) Restrict to your IP address.
6. Confirm via email. Copy the **API Key** and **API Secret** — the secret is
   shown only once.

## Put into `.env`

```
EXCHANGE=bitfinex
BITFINEX_API_KEY=your_api_key
BITFINEX_API_SECRET=your_api_secret
```

ccxt id: `bitfinex` · Passphrase required: **No**
