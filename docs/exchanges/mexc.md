# MEXC — API key setup

MEXC does **not** use a passphrase. You will end up with an **API Key** (Access
Key) and a **Secret Key**.

## Steps

1. Log in to <https://www.mexc.com>.
2. Profile icon (top right) → **API Management**.
3. Click **Create API**.
4. Permissions: enable **Spot Trading** (read + trade). Leave **Withdraw**
   **OFF**.
5. (Optional) Bind to your IP address — MEXC may require this for trading.
6. Complete 2FA. Copy the **Access Key** and **Secret Key** — the secret is
   shown only once.

## Put into `.env`

```
EXCHANGE=mexc
MEXC_API_KEY=your_access_key
MEXC_API_SECRET=your_secret_key
```

ccxt id: `mexc` · Passphrase required: **No**
