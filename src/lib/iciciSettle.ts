import { confirmStudentPayment, markCouponPaid } from "@/lib/payu";
import { getIciciConfig, isSuccess, statusCheck, verifyHash } from "@/lib/icici";

// One ICICI outcome — from the browser's return POST or the server advice —
// settled the same way: the STATUS command decides; a payload carrying a
// valid secureHash and a success code is the fallback when STATUS cannot be
// reached. On success the payment is recorded exactly as a PayU one is —
// a student fee by its stored intent, otherwise the approval code at the
// front of the transaction number. Both are idempotent.
export async function settleIcici(params: Record<string, string>) {
  const txnid = params.merchantTxnNo ?? "";
  if (!txnid) return { txnid, success: false, amount: "" };

  const tx = await statusCheck(txnid);
  let success = isSuccess(tx);
  if (!success && !tx) {
    try {
      const { key } = getIciciConfig();
      const code = String(params.responseCode ?? "");
      success = verifyHash(params, key) && ["0", "00", "000", "0000"].includes(code);
    } catch {
      success = false;
    }
  }

  if (success) {
    const wasStudentFee = await confirmStudentPayment(txnid, getIciciConfig().mode);
    if (!wasStudentFee) await markCouponPaid(txnid, txnid);
  }
  return { txnid, success, amount: String(tx?.amount ?? params.amount ?? "") };
}

export async function readParams(request: Request) {
  const params: Record<string, string> = {};
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const j = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(j)) params[k] = v == null ? "" : String(v);
  } else {
    const form = await request.formData().catch(() => null);
    form?.forEach((v, k) => { params[k] = typeof v === "string" ? v : ""; });
  }
  return params;
}
