# Bybit — API key setup

Bybit does **not** use a passphrase. You will end up with an **API Key** and a
**Secret Key** only.

## Steps

1. Log in to <https://www.bybit.com>.
2. Top right profile icon → **API**.
3. Click **Create New Key** → choose **System-generated API Keys**.
4. API key usage: **API Transaction**.
5. Permissions: enable **Spot Trading** (and Unified Trading if you use it).
   Leave **Withdraw** **OFF**.
6. (Optional) Bind to your IP address.
7. Complete 2FA. Copy the **API Key** and **Secret Key** — the secret is shown
   only once.

## Put into `.env`

```
EXCHANGE=bybit
BYBIT_API_KEY=your_api_key
BYBIT_API_SECRET=your_secret_key
```

ccxt id: `bybit` · Passphrase required: **No**
