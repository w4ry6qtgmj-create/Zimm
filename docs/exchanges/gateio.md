# Gate.io — API key setup

Gate.io does **not** use a passphrase for API v4. You will end up with an **API
Key** and a **Secret Key** only.

## Steps

1. Log in to <https://www.gate.io>.
2. Profile icon (top right) → **API Keys** → **API v4 Keys**.
3. Click **Create API Key**.
4. Permissions: enable **Spot Trade** (read + trade). Leave **Withdraw**
   **OFF**.
5. (Optional) Bind to your IP address.
6. Complete 2FA. Copy the **API Key** and **Secret Key** — the secret is shown
   only once.

## Put into `.env`

```
EXCHANGE=gateio
GATEIO_API_KEY=your_api_key
GATEIO_API_SECRET=your_secret_key
```

ccxt id: `gateio` · Passphrase required: **No**
