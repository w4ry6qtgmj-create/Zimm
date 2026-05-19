# Coinbase Advanced Trade — API key setup

This is **Coinbase Advanced Trade** (the successor to Coinbase Pro), ccxt id
`coinbase`. The newer keys come as an **API key name** plus an **EC private
key**. In this bot the API key name goes in `COINBASE_API_KEY`, the private key
in `COINBASE_API_SECRET`, and a passphrase if your key type uses one.

## Steps

1. Log in to <https://www.coinbase.com>.
2. Go to **Settings → API** (or <https://www.coinbase.com/settings/api>).
3. Click **New API Key**.
4. Select the portfolio/account to trade from.
5. Permissions: enable **Trade** and **View**. Do **not** enable **Transfer**.
6. (Optional) Add an IP allowlist.
7. Create the key, complete 2FA, and copy:
   - the **API key name/ID** → `COINBASE_API_KEY`
   - the **private/secret key** → `COINBASE_API_SECRET`
   - the **passphrase** (if shown) → `COINBASE_PASSPHRASE`

## Put into `.env`

```
EXCHANGE=coinbase
COINBASE_API_KEY=your_api_key
COINBASE_API_SECRET=your_secret_key
COINBASE_PASSPHRASE=your_passphrase_if_any
```

ccxt id: `coinbase` · Passphrase required: **Sometimes** (leave blank if not
issued one)
