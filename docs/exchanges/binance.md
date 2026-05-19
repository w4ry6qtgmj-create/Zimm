# Binance — API key setup

Binance does **not** use a passphrase. You will end up with an **API Key** and a
**Secret Key** only.

## Steps

1. Log in to <https://www.binance.com> on desktop.
2. Hover over your profile icon (top right) → **Account** → **API Management**.
3. Click **Create API** → choose **System generated**.
4. Give it a label, e.g. `zimm-bot`. Complete 2FA / email verification.
5. Your **API Key** and **Secret Key** are shown once — copy both now. The
   secret is not shown again.
6. Click **Edit restrictions** on the new key:
   - Enable **Enable Spot & Margin Trading**.
   - Leave **Enable Withdrawals** **OFF**. Never turn this on.
   - (Optional) Restrict access to your IP address for extra safety.
7. Save.

## Put into `.env`

```
EXCHANGE=binance
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_secret_key
```

ccxt id: `binance` · Passphrase required: **No**
