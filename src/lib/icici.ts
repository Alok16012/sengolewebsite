import crypto from "crypto";

// ICICI Bank Payment Gateway — Sale API (redirection mode).
//
//   1. initiateSale — server-to-server, signed with secureHash; returns a
//      redirectURI and a tranCtx token.
//   2. The browser goes to {redirectURI}?tranCtx={tranCtx} and pays there.
//   3. ICICI form-POSTs the outcome to our returnURL (/api/icici/return), and
//      also server-to-server to the advice URL (/api/icici/advice).
//   4. Whatever those say, the STATUS command is the authority on whether the
//      transaction succeeded.
//
// secureHash: HMAC-SHA256 (hex) with the merchant key, over the values of the
// payload's top-level keys sorted alphabetically and concatenated — nested
// objects JSON-stringified, secureHash itself left out.
//
// ICICI_MODE: "test" uses ICICI's UAT gateway, "live" the production one.
// In test mode the UAT sandbox credentials from ICICI's own integration
// document are the fallback (no real money moves there); live mode needs
// ICICI_MERCHANT_ID, ICICI_AGGREGATOR_ID and ICICI_SECRET_KEY.

const UAT = {
  merchantId: "100000000007164",
  aggregatorId: "A100000000007164",
  key: "db06cca0-838b-4e01-8b20-6ac446ffb6bd",
};

export function getIciciConfig() {
  const mode = (process.env.ICICI_MODE ?? "test").toLowerCase() === "live" ? "live" : "test";
  let merchantId = process.env.ICICI_MERCHANT_ID;
  let aggregatorId = process.env.ICICI_AGGREGATOR_ID;
  let key = process.env.ICICI_SECRET_KEY;
  if (mode === "test") {
    merchantId = merchantId || UAT.merchantId;
    aggregatorId = aggregatorId || UAT.aggregatorId;
    key = key || UAT.key;
  }
  if (!merchantId || !aggregatorId || !key) {
    throw new Error(
      "ICICI payment gateway is not configured. Set ICICI_MERCHANT_ID, ICICI_AGGREGATOR_ID and ICICI_SECRET_KEY."
    );
  }
  const host = mode === "live" ? "https://pgpay.icicibank.com/pg" : "https://pgpayuat.icicibank.com/tsp/pg";
  return {
    mode,
    merchantId,
    aggregatorId,
    key,
    saleUrl: `${host}/api/v2/initiateSale`,
    commandUrl: `${host}/api/command?reqType=JSON`,
  };
}

export function secureHash(payload: Record<string, unknown>, key: string) {
  const text = Object.keys(payload)
    .filter((k) => k !== "secureHash")
    .sort()
    .map((k) => {
      const v = payload[k];
      if (v === undefined || v === null) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    })
    .join("");
  return crypto.createHmac("sha256", key).update(text).digest("hex");
}

export function verifyHash(payload: Record<string, unknown>, key: string) {
  const got = String(payload.secureHash ?? "").toLowerCase();
  return !!got && secureHash(payload, key) === got;
}

// YYYYMMDDHHMISS in India time — the gateway's txnDate.
function txnDateNow() {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${ist.getUTCFullYear()}${p(ist.getUTCMonth() + 1)}${p(ist.getUTCDate())}${p(ist.getUTCHours())}${p(ist.getUTCMinutes())}${p(ist.getUTCSeconds())}`;
}

async function post(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`ICICI gateway answered ${res.status}: ${text.slice(0, 200)}`);
  }
}

export type SaleRequest = {
  txnid: string;           // merchantTxnNo — alphanumeric, at most 20
  amount: string;          // "1234.00"
  name: string;
  email: string;
  phone: string;
  returnURL: string;
};

// Start a sale. Returns where to send the browser: a GET to redirectURI with
// tranCtx as its one parameter.
export async function initiateSale(req: SaleRequest) {
  const c = getIciciConfig();
  const payload: Record<string, unknown> = {
    merchantId: c.merchantId,
    aggregatorID: c.aggregatorId,
    merchantTxnNo: req.txnid,
    amount: req.amount,
    currencyCode: "356",
    payType: 0,
    customerEmailID: req.email || "noreply@sengolinternationaluniversity.edu.in",
    customerMobileNo: (req.phone || "").replace(/\D/g, "").slice(-10) || "9999999999",
    customerName: (req.name || "Customer").replace(/[^A-Za-z .]/g, "").trim().slice(0, 45) || "Customer",
    transactionType: "SALE",
    txnDate: txnDateNow(),
    returnURL: req.returnURL,
  };
  payload.secureHash = secureHash(payload, c.key);
  const r = await post(c.saleUrl, payload);
  const redirectURI = String(r.redirectURI ?? "");
  const tranCtx = String(r.tranCtx ?? "");
  if (String(r.responseCode) !== "R1000" || !redirectURI || !tranCtx) {
    throw new Error(
      `ICICI could not start the payment (${r.responseCode ?? "no code"}${r.respDescription ? `: ${r.respDescription}` : ""}).`
    );
  }
  return { paymentUrl: redirectURI, params: { tranCtx }, method: "GET" as const };
}

// The authoritative answer: did this merchantTxnNo succeed? Returns the
// gateway's record, or null when it cannot be read.
export async function statusCheck(txnid: string) {
  const c = getIciciConfig();
  const payload: Record<string, unknown> = {
    merchantId: c.merchantId,
    aggregatorID: c.aggregatorId,
    merchantTxnNo: `S${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`.slice(0, 20),
    originalTxnNo: txnid,
    transactionType: "STATUS",
  };
  payload.secureHash = secureHash(payload, c.key);
  try {
    return await post(c.commandUrl, payload);
  } catch {
    return null;
  }
}

export function isSuccess(tx: Record<string, unknown> | null) {
  if (!tx) return false;
  const status = String(tx.txnStatus ?? "").toUpperCase();
  const code = String(tx.txnResponseCode ?? tx.responseCode ?? "");
  return status === "SUC" && ["0", "00", "000", "0000"].includes(code);
}
