# KuCoin — API key setup

KuCoin **requires a passphrase** that you set when creating the key. You will
end up with an **API Key**, a **Secret Key**, and your **Passphrase**.

## Steps

1. Log in to <https://www.kucoin.com>.
2. Profile icon (top right) → **API Management**.
3. Click **Create API** → choose **API-based trading**.
4. Set an **API Name** and an **API Passphrase** — write the passphrase down.
5. Permissions: enable **Spot Trading**. Leave **Withdrawal** **OFF**.
6. (Optional) Add an IP allowlist.
7. Complete 2FA. Copy the **API Key**, **Secret Key**, and keep the
   **Passphrase**.

## Put into `.env`

```
EXCHANGE=kucoin
KUCOIN_API_KEY=your_api_key
KUCOIN_API_SECRET=your_secret_key
KUCOIN_PASSPHRASE=your_passphrase
```

ccxt id: `kucoin` · Passphrase required: **Yes**
