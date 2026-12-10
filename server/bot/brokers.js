// ═══════════════════════════════════════════════════════════════
// Brokers — where orders actually go.
//   PaperBroker   : simulated fills at live Binance prices (no keys, no money)
//   BinanceBroker : signed orders to Binance Spot testnet or live
// Both expose the same interface so the bot doesn't care which it uses.
// ═══════════════════════════════════════════════════════════════

import crypto from "crypto";

const MAINNET = "https://api.binance.com";
const TESTNET = "https://testnet.binance.vision";
const FEE_RATE = 0.001;      // 0.1% Binance spot taker fee
const PAPER_SLIPPAGE = 0.0005; // 0.05% simulated slippage

async function publicGet(base, path) {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Binance ${path}: ${res.status} ${body.msg || ""}`.trim());
  return body;
}

export function floorToStep(qty, stepSize) {
  const step = Number(stepSize);
  if (!step) return qty;
  const decimals = Math.max(0, (stepSize.split(".")[1] || "").replace(/0+$/, "").length);
  const floored = Math.floor(qty / step + 1e-9) * step;
  return Number(floored.toFixed(decimals));
}

// ─── Paper trading ───

export class PaperBroker {
  constructor({ startingBalance = 10_000, state }) {
    this.name = "paper";
    // Paper balances live inside the bot's persisted state so they survive restarts
    if (!state.paperBalances) state.paperBalances = { USDT: startingBalance };
    this.balances = state.paperBalances;
  }

  async init() {}

  async getPrice(symbol) {
    const { price } = await publicGet(MAINNET, `/api/v3/ticker/price?symbol=${symbol}`);
    return Number(price);
  }

  async getQuoteBalance() {
    return this.balances.USDT || 0;
  }

  async marketBuy(symbol, quoteAmount) {
    if (quoteAmount > this.balances.USDT) throw new Error("Paper: insufficient USDT");
    const price = (await this.getPrice(symbol)) * (1 + PAPER_SLIPPAGE);
    const fee = quoteAmount * FEE_RATE;
    const qty = (quoteAmount - fee) / price;
    const base = symbol.replace(/USDT$/, "");
    this.balances.USDT -= quoteAmount;
    this.balances[base] = (this.balances[base] || 0) + qty;
    return { qty, avgPrice: price, quoteSpent: quoteAmount, fee, orderId: `paper-${Date.now()}` };
  }

  async marketSell(symbol, qty) {
    const base = symbol.replace(/USDT$/, "");
    const held = this.balances[base] || 0;
    const sellQty = Math.min(qty, held);
    if (sellQty <= 0) throw Object.assign(new Error(`Paper: no ${base} to sell`), { code: "NO_BALANCE" });
    const price = (await this.getPrice(symbol)) * (1 - PAPER_SLIPPAGE);
    const gross = sellQty * price;
    const fee = gross * FEE_RATE;
    this.balances[base] = held - sellQty;
    this.balances.USDT += gross - fee;
    return { qty: sellQty, avgPrice: price, quoteReceived: gross - fee, fee, orderId: `paper-${Date.now()}` };
  }
}

// ─── Binance Spot (testnet or live) ───

export class BinanceBroker {
  constructor({ apiKey, apiSecret, testnet }) {
    if (!apiKey || !apiSecret) throw new Error("BINANCE_API_KEY and BINANCE_API_SECRET are required for testnet/live mode");
    this.name = testnet ? "testnet" : "live";
    this.base = testnet ? TESTNET : MAINNET;
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.timeOffset = 0;
    this.filters = {};
  }

  async init(symbols) {
    // Sync clock with Binance to avoid "timestamp outside recvWindow" errors
    const { serverTime } = await publicGet(this.base, "/api/v3/time");
    this.timeOffset = serverTime - Date.now();

    const info = await publicGet(this.base, `/api/v3/exchangeInfo?symbols=${encodeURIComponent(JSON.stringify(symbols))}`);
    for (const s of info.symbols) {
      const lot = s.filters.find(f => f.filterType === "MARKET_LOT_SIZE" && Number(f.stepSize) > 0)
        || s.filters.find(f => f.filterType === "LOT_SIZE");
      const notional = s.filters.find(f => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL");
      this.filters[s.symbol] = {
        stepSize: lot?.stepSize || "0.00000001",
        minQty: Number(lot?.minQty || 0),
        minNotional: Number(notional?.minNotional || 5),
        baseAsset: s.baseAsset,
        quoteAsset: s.quoteAsset,
        status: s.status,
      };
    }
    for (const sym of symbols) {
      if (!this.filters[sym]) throw new Error(`Symbol ${sym} not found on ${this.name}`);
      if (this.filters[sym].status !== "TRADING") throw new Error(`Symbol ${sym} is not trading (${this.filters[sym].status})`);
    }
    // Fail fast if the keys are wrong or lack trading permission
    const account = await this.signed("GET", "/api/v3/account", { omitZeroBalances: "true" });
    if (account.canTrade === false) throw new Error("API key does not have spot trading permission");
  }

  async signed(method, path, params = {}) {
    const query = new URLSearchParams({
      ...params,
      recvWindow: "5000",
      timestamp: String(Date.now() + this.timeOffset),
    }).toString();
    const signature = crypto.createHmac("sha256", this.apiSecret).update(query).digest("hex");
    const res = await fetch(`${this.base}${path}?${query}&signature=${signature}`, {
      method,
      headers: { "X-MBX-APIKEY": this.apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Binance ${method} ${path}: ${res.status} ${body.msg || ""} (code ${body.code ?? "?"})`);
    return body;
  }

  async getPrice(symbol) {
    const { price } = await publicGet(this.base, `/api/v3/ticker/price?symbol=${symbol}`);
    return Number(price);
  }

  async getBalance(asset) {
    const account = await this.signed("GET", "/api/v3/account", { omitZeroBalances: "true" });
    const bal = account.balances.find(b => b.asset === asset);
    return bal ? Number(bal.free) : 0;
  }

  async getQuoteBalance() {
    return this.getBalance("USDT");
  }

  static summarizeFill(order, baseAsset) {
    const qty = Number(order.executedQty);
    const quote = Number(order.cummulativeQuoteQty);
    let feeBase = 0, feeQuote = 0;
    for (const f of order.fills || []) {
      if (f.commissionAsset === baseAsset) feeBase += Number(f.commission);
      else if (f.commissionAsset === "USDT") feeQuote += Number(f.commission);
    }
    return { qty, quote, avgPrice: qty ? quote / qty : 0, feeBase, feeQuote, orderId: order.orderId };
  }

  async marketBuy(symbol, quoteAmount) {
    const f = this.filters[symbol];
    if (quoteAmount < f.minNotional) throw new Error(`Order $${quoteAmount.toFixed(2)} is below ${symbol} minimum $${f.minNotional}`);
    const order = await this.signed("POST", "/api/v3/order", {
      symbol, side: "BUY", type: "MARKET",
      quoteOrderQty: quoteAmount.toFixed(2),
      newOrderRespType: "FULL",
    });
    const fill = BinanceBroker.summarizeFill(order, f.baseAsset);
    // If the fee was charged in the base asset, we hold less than executedQty
    const netQty = floorToStep(fill.qty - fill.feeBase, f.stepSize);
    return { qty: netQty, avgPrice: fill.avgPrice, quoteSpent: fill.quote, fee: fill.feeQuote + fill.feeBase * fill.avgPrice, orderId: fill.orderId };
  }

  async marketSell(symbol, qty) {
    const f = this.filters[symbol];
    const free = await this.getBalance(f.baseAsset);
    const sellQty = floorToStep(Math.min(qty, free), f.stepSize);
    if (sellQty <= 0 || sellQty < f.minQty) {
      throw Object.assign(new Error(`Cannot sell ${sellQty} ${f.baseAsset} (free ${free}, min ${f.minQty})`), { code: "NO_BALANCE" });
    }
    const order = await this.signed("POST", "/api/v3/order", {
      symbol, side: "SELL", type: "MARKET",
      quantity: String(sellQty),
      newOrderRespType: "FULL",
    });
    const fill = BinanceBroker.summarizeFill(order, f.baseAsset);
    return { qty: fill.qty, avgPrice: fill.avgPrice, quoteReceived: fill.quote - fill.feeQuote, fee: fill.feeQuote + fill.feeBase * fill.avgPrice, orderId: fill.orderId };
  }
}
