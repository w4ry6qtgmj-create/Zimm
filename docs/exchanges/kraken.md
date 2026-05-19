# Kraken — API key setup

Kraken does **not** use a passphrase. You will end up with an **API Key** and a
**Private Key** (the secret).

## Steps

1. Log in to <https://www.kraken.com>.
2. Go to **Settings → API** (or <https://www.kraken.com/u/security/api>).
3. Click **Add key**.
4. Key permissions: enable **Query Funds**, **Query Open/Closed Orders**, and
   **Create & Modify Orders**. Leave **Withdraw Funds** **OFF**.
5. (Optional) Restrict to your IP / set a key expiry.
6. Click **Generate key**. Copy the **API Key** and **Private Key**.

## Put into `.env`

```
EXCHANGE=kraken
KRAKEN_API_KEY=your_api_key
KRAKEN_API_SECRET=your_private_key
```

ccxt id: `kraken` · Passphrase required: **No**
