import crypto from "crypto";
import { rpc } from "@/lib/supabaseRpc";

// PayU's public sandbox credentials. Documented openly by PayU and only valid
// on the test gateway (no real money). Used as a fallback so test mode works
// out of the box; override with PAYU_KEY/PAYU_SALT env vars when needed.
const TEST_KEY = "gtKFFx";
const TEST_SALT = "eCwWELxi";

// PayU credentials come from environment variables. See .env.local.example.
// PAYU_MODE: "test" uses PayU's test gateway, "live" uses production.
export function getPayuConfig() {
  const mode = (process.env.PAYU_MODE ?? "test").toLowerCase();

  let key = process.env.PAYU_KEY;
  let salt = process.env.PAYU_SALT;

  // In test mode, fall back to PayU's public sandbox credentials.
  if (mode !== "live") {
    key = key || TEST_KEY;
    salt = salt || TEST_SALT;
  }

  if (!key || !salt) {
    throw new Error(
      "PayU is not configured. Set PAYU_KEY and PAYU_SALT (live mode requires them)."
    );
  }

  const paymentUrl =
    mode === "live"
      ? "https://secure.payu.in/_payment"
      : "https://test.payu.in/_payment";

  return { key, salt, mode, paymentUrl };
}

export type PayuRequest = {
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
};

// Request hash: sha512(key|txnid|amount|productinfo|firstname|email|||||||||||salt)
// NOTE: we deliberately do NOT use PayU's udf fields. Some PayU integrations
// don't echo udf values back in the redirect response, which breaks response
// hash verification. Instead, the approval code rides inside the txnid (which
// PayU always returns verbatim and includes in both hashes), so verification
// stays on the proven, udf-free path.
export function buildRequestHash(req: PayuRequest, key: string, salt: string) {
  const sequence = [
    key,
    req.txnid,
    req.amount,
    req.productinfo,
    req.firstname,
    req.email,
    "", "", "", "", "", // udf1-5
    "", "", "", "", "", // PayU reserved fields
    salt,
  ].join("|");

  return crypto.createHash("sha512").update(sequence).digest("hex");
}

// Reverse hash for verifying PayU's response:
// sha512(salt|status||||||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
// When PayU's live account applies `additionalCharges`, that value is prefixed:
// sha512(additionalCharges|salt|status|...|key). We accept either form.
export function verifyResponseHash(
  params: Record<string, string>,
  key: string,
  salt: string
) {
  const received = (params.hash ?? "").toLowerCase();
  if (!received) return false;

  const core = [
    params.status ?? "",
    "", "", "", "", "", // PayU reserved fields
    params.udf5 ?? "",
    params.udf4 ?? "",
    params.udf3 ?? "",
    params.udf2 ?? "",
    params.udf1 ?? "",
    params.email ?? "",
    params.firstname ?? "",
    params.productinfo ?? "",
    params.amount ?? "",
    params.txnid ?? "",
    key,
  ];

  const candidates = [[salt, ...core].join("|")];
  if (params.additionalCharges) {
    candidates.push([params.additionalCharges, salt, ...core].join("|"));
  }

  return candidates.some(
    (seq) => crypto.createHash("sha512").update(seq).digest("hex") === received
  );
}

// Authoritative server-to-server status check. Independent of the response
// hash, so it works even when PayU's redirect response is shaped unexpectedly.
// Returns the transaction record (with `status`, `amt`, etc.) or null.
export async function verifyPaymentByTxnid(
  txnid: string
): Promise<Record<string, string> | null> {
  const { key, salt, mode } = getPayuConfig();
  const command = "verify_payment";
  const hash = crypto
    .createHash("sha512")
    .update(`${key}|${command}|${txnid}|${salt}`)
    .digest("hex");

  const endpoint =
    mode === "live"
      ? "https://info.payu.in/merchant/postservice.php?form=2"
      : "https://test.payu.in/merchant/postservice.php?form=2";

  const body = new URLSearchParams({ key, command, var1: txnid, hash });
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  const json = (await res.json()) as {
    transaction_details?: Record<string, Record<string, string>>;
  };
  return json?.transaction_details?.[txnid] ?? null;
}

// Build a unique PayU transaction id. When an approval `code` is given, embed
// it at the FRONT of the txnid (lowercased 8 hex chars) so the callback can
// recover it from PayU's response — PayU returns the txnid verbatim. Kept well
// under PayU's 25-char limit. Without a code, falls back to a plain id.
export function newTxnId(code?: string) {
  const norm = (code ?? "").trim().toLowerCase().match(/[0-9a-f]{8}/)?.[0];
  const rand = crypto.randomBytes(2).toString("hex"); // 4 chars
  if (norm) return `${norm}${Date.now().toString(36)}${rand}`; // ~20 chars
  // At most 20 alphanumerics — ICICI's merchantTxnNo limit.
  return `SIU${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
}

// A transaction id for a student fee payment. Unlike an approval code, nothing
// about the student is encoded here — the details are stored server-side as a
// payment intent keyed by this id, so a tampered response cannot claim to be a
// different student or a different amount.
export function newStudentTxnId() {
  return `SFEE${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
}

// Complete a student fee payment that was recorded as an intent before
// checkout. Returns true when the transaction belonged to a student, which is
// how the callback tells a student payment apart from an approval-code one.
//
// The database credits the fee only for this server, which proves itself with
// ERP_PAYMENT_SECRET. Without it — or for a sandbox payment, where no money
// moved — the payment is noted as reported and the Accounts Department checks it.
export async function confirmStudentPayment(txnid: string, mode: string) {
  const secret = mode === "live" ? process.env.ERP_PAYMENT_SECRET?.trim() : undefined;
  if (mode === "live" && !secret) {
    console.error("ERP_PAYMENT_SECRET is not set: student payment reported but not credited", txnid);
  }
  try {
    return Boolean(
      await rpc<boolean>("student_payment_confirm", { p_txn: txnid, p_secret: secret ?? null })
    );
  } catch (err) {
    console.error("student_payment_confirm failed", txnid, err);
    return false;
  }
}

// Record a verified payment against the approval coupon whose code is embedded
// at the front of the txnid. Best-effort and idempotent, so the browser
// callback and the server-to-server webhook can both run safely.
//
// The function records ONLY the payment reference — it does NOT mark the code
// used or activated. "Used" means a center was actually created from the code,
// and activation is the Account Dept's decision in the admin app; paying just
// makes it "paid, awaiting verification".
//
// This used to PATCH the `coupons` table directly over a UUID-prefix range with
// the anon key. That stopped working when coupons were closed to anon, and the
// range trick was unsound anyway: a plain /pay-now txnid like
// "SIU1751234567890abc" has 8 leading digits that the regex happily read as a
// coupon prefix, so an unrelated payment still fired a write at the table.
// approval_code_mark_paid matches a real coupon or does nothing.
export async function markCouponPaid(rawCode: string, txnid: string) {
  const code = (rawCode.trim().toLowerCase().match(/[0-9a-f]{8}/) ?? [])[0];
  if (!code) return;
  try {
    await rpc<boolean>("approval_code_mark_paid", { p_code: code, p_txn: txnid });
  } catch {
    // best-effort — never throw from the payment notification path
  }
}
