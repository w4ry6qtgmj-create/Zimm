# OKX — API key setup

OKX **requires a passphrase** that you choose when creating the key. You will
end up with an **API Key**, a **Secret Key**, and your **Passphrase**.

## Steps

1. Log in to <https://www.okx.com>.
2. Profile icon (top right) → **API**.
3. Click **Create V5 API Key**.
4. Choose a name and set a **Passphrase** — write it down, it cannot be
   recovered.
5. Permissions: select **Trade** (and Read). Do **not** enable **Withdraw**.
6. (Optional) Bind to your IP address.
7. Complete verification. Copy the **API Key** and **Secret Key**, and keep the
   **Passphrase** you set.

## Put into `.env`

```
EXCHANGE=okx
OKX_API_KEY=your_api_key
OKX_API_SECRET=your_secret_key
OKX_PASSPHRASE=your_passphrase
```

ccxt id: `okx` · Passphrase required: **Yes**
