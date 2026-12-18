import { NextRequest, NextResponse } from "next/server";
import { rpc } from "@/lib/supabaseRpc";

// Pay Admission Partner Fee by the university's UPI QR instead of the online
// gateway. The partner pays the same amount by scanning the QR, then sends the
// UTR and their details here. The approval code is then marked "payment under
// review" exactly as an online payment is, and the Account Department verifies
// it against the bank statement — the rest of the process does not change.
//
// The details travel in payment_txn_id, which the Account Department already
// shows as the Transaction ID:  UPI-QR UTR:<utr> · <name> · <mobile> · <yyyy-mm-dd>

type LookupRow = { approval_code: string; is_paid: boolean; is_reviewing: boolean };

const clean = (v: unknown, max: number) =>
  String(v ?? "").replace(/[·|\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const code = clean(body.approvalCode, 40);
  const utr = clean(body.utr, 40).replace(/\s/g, "").toUpperCase();
  const payerName = clean(body.payerName, 80);
  const mobile = String(body.mobile ?? "").replace(/\D/g, "").slice(-10);
  const paidOn = String(body.paidOn ?? "");

  if (!code) return NextResponse.json({ error: "Approval code is missing." }, { status: 400 });
  if (!/^[A-Z0-9]{6,30}$/.test(utr)) {
    return NextResponse.json({ error: "Enter the UTR / transaction reference number shown in your UPI app (letters and numbers only)." }, { status: 400 });
  }
  if (payerName.length < 2) return NextResponse.json({ error: "Enter the name of the person who paid." }, { status: 400 });
  if (mobile.length !== 10) return NextResponse.json({ error: "Enter a valid 10-digit mobile number." }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(paidOn))) {
    return NextResponse.json({ error: "Enter the payment date." }, { status: 400 });
  }
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  if (new Date(paidOn) > today) {
    return NextResponse.json({ error: "The payment date cannot be in the future." }, { status: 400 });
  }

  try {
    const rows = await rpc<LookupRow[]>("approval_code_lookup", { p_code: code });
    const row = rows?.[0];
    if (!row) return NextResponse.json({ error: "No partner found for that approval code." }, { status: 404 });
    if (row.is_paid) return NextResponse.json({ error: "This approval code is already approved / paid." }, { status: 409 });
    if (row.is_reviewing) {
      return NextResponse.json({ error: "A payment for this approval code is already under review by the Account Department." }, { status: 409 });
    }

    const txn = `UPI-QR UTR:${utr} · ${payerName} · ${mobile} · ${paidOn}`;
    const ok = await rpc<boolean>("approval_code_mark_paid", { p_code: row.approval_code, p_txn: txn });
    if (!ok) {
      return NextResponse.json({ error: "Could not record the payment. It may already be under review — please contact the Account Department." }, { status: 409 });
    }
    return NextResponse.json({ ok: true, txn });
  } catch (err) {
    if (err instanceof Error && err.message === "not-configured") {
      return NextResponse.json({ error: "Payment service is not configured. Please contact support." }, { status: 500 });
    }
    return NextResponse.json({ error: "Could not reach the payment service. Please try again later." }, { status: 502 });
  }
}
