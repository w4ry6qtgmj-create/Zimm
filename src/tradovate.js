/**
 * Tradovate API client (execution layer).
 *
 * Tradovate is the futures broker most prop firms (Topstep, Apex, TakeProfit…)
 * run on. This client authenticates, looks up the trading account, and places
 * bracket orders (entry + protective stop + profit target) via Tradovate's
 * OSO ("order sends order") endpoint.
 *
 * Safety: PAPER_TRADING defaults to true. In paper mode no HTTP call is ever
 * made to Tradovate — orders are simulated and logged. Real orders require
 * BOTH PAPER_TRADING=false AND credentials, and (unless you override the host)
 * they go to the Tradovate *demo* environment, never live, until you set
 * TRADOVATE_ENV=live deliberately.
 */

import { instrumentSpec } from "./risk.js";
import { log } from "./log.js";

const HOSTS = {
  demo: "https://demo.tradovateapi.com/v1",
  live: "https://live.tradovateapi.com/v1",
};

export class Tradovate {
  constructor(env = process.env) {
    this.paper =
      String(env.PAPER_TRADING ?? "true").toLowerCase() !== "false";
    this.environment = (env.TRADOVATE_ENV || "demo").toLowerCase();
    this.baseUrl = HOSTS[this.environment] || HOSTS.demo;
    this.creds = {
      name: env.TRADOVATE_USERNAME,
      password: env.TRADOVATE_PASSWORD,
      appId: env.TRADOVATE_APP_ID || "Zimm",
      appVersion: env.TRADOVATE_APP_VERSION || "1.0",
      cid: env.TRADOVATE_CID,
      sec: env.TRADOVATE_SECRET,
      deviceId: env.TRADOVATE_DEVICE_ID || "zimm-bot",
    };
    this.accountSpec = env.TRADOVATE_ACCOUNT_SPEC || null;
    this._token = null;
    this._tokenExpiry = 0;
    this._account = null;
  }

  hasCredentials() {
    return Boolean(this.creds.name && this.creds.password && this.creds.cid && this.creds.sec);
  }

  // Live orders only when explicitly out of paper mode *and* fully configured.
  canTradeLive() {
    return !this.paper && this.hasCredentials();
  }

  async _request(pathName, { method = "GET", body, auth = true } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (auth) {
      const token = await this.authenticate();
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${this.baseUrl}${pathName}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      throw new Error(`Tradovate ${pathName} ${res.status}: ${text}`);
    }
    return data;
  }

  async authenticate() {
    const now = Date.now();
    if (this._token && now < this._tokenExpiry - 60_000) return this._token;
    const data = await this._request("/auth/accesstokenrequest", {
      method: "POST",
      auth: false,
      body: {
        name: this.creds.name,
        password: this.creds.password,
        appId: this.creds.appId,
        appVersion: this.creds.appVersion,
        cid: this.creds.cid,
        sec: this.creds.sec,
        deviceId: this.creds.deviceId,
      },
    });
    if (data.errorText) throw new Error(`Tradovate auth failed: ${data.errorText}`);
    this._token = data.accessToken;
    this._tokenExpiry = data.expirationTime ? Date.parse(data.expirationTime) : now + 60 * 60_000;
    return this._token;
  }

  async getAccount() {
    if (this._account) return this._account;
    const accounts = await this._request("/account/list");
    const acct = this.accountSpec
      ? accounts.find((a) => a.name === this.accountSpec)
      : accounts[0];
    if (!acct) throw new Error("No Tradovate account found");
    this._account = acct;
    return acct;
  }

  /**
   * Place a bracket order: a market (or limit) entry with an attached stop and
   * target. In paper mode this is simulated; in live mode it uses Tradovate's
   * placeOSO endpoint.
   *
   * @returns { order_id, mode, simulated, raw? }
   */
  async placeBracketOrder({ symbol, action, qty, entryType = "Market", entryPrice, stopPrice, targetPrice, rules }) {
    const spec = instrumentSpec(rules, symbol);
    const tvAction = action === "buy" ? "Buy" : "Sell";
    const exitAction = action === "buy" ? "Sell" : "Buy";

    if (!this.canTradeLive()) {
      const reason = this.paper ? "paper mode" : "missing Tradovate credentials";
      const orderId = `paper-${Date.now()}`;
      log.info(
        `[tradovate] SIMULATED (${reason}): ${tvAction} ${qty} ${symbol} ${entryType} ` +
          `stop=${stopPrice} target=${targetPrice}`
      );
      return { order_id: orderId, mode: "paper", simulated: true, reason };
    }

    const account = await this.getAccount();
    const accountSpec = account.name;
    const accountId = account.id;

    // Entry order.
    const entry = {
      accountSpec,
      accountId,
      action: tvAction,
      symbol,
      orderQty: qty,
      orderType: entryType,
      isAutomated: true,
    };
    if (entryType === "Limit" && Number.isFinite(entryPrice)) entry.price = entryPrice;

    // Bracket: a stop (loss) and a limit (target) that exit the position.
    const bracket1 = {
      action: exitAction,
      orderType: "Stop",
      stopPrice: roundToTick(stopPrice, spec.tick_size),
    };
    const bracket2 = {
      action: exitAction,
      orderType: "Limit",
      price: roundToTick(targetPrice, spec.tick_size),
    };

    const data = await this._request("/order/placeOSO", {
      method: "POST",
      body: { ...entry, bracket1, bracket2 },
    });

    if (data.failureReason) {
      throw new Error(`Tradovate order rejected: ${data.failureReason} ${data.failureText || ""}`);
    }
    log.info(`[tradovate] LIVE order placed: ${data.orderId || JSON.stringify(data)}`);
    return { order_id: String(data.orderId || `live-${Date.now()}`), mode: "live", simulated: false, raw: data };
  }
}

function roundToTick(price, tick) {
  return Number((Math.round(price / tick) * tick).toFixed(6));
}
