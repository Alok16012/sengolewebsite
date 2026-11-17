import { NextRequest, NextResponse } from "next/server";
import { newTxnId } from "@/lib/payu";
import { startCheckout } from "@/lib/checkout";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const firstname = String(body.firstname ?? "").trim();
  const email = String(body.email ?? "").trim();
  const phone = String(body.phone ?? "").trim();
  const productinfo = String(body.productinfo ?? "Fee Payment").trim();
  // Approval code (if this is an existing-partner payment) rides inside the
  // txnid, not a udf field. Accept either `udf1` or `approvalCode` for it.
  const approvalCode = String(body.udf1 ?? body.approvalCode ?? "").trim();
  const rawAmount = Number(body.amount);

  if (!firstname || !email || !phone) {
    return NextResponse.json(
      { error: "Name, email and phone are required" },
      { status: 400 }
    );
  }
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return NextResponse.json(
      { error: "Enter a valid amount" },
      { status: 400 }
    );
  }

  const amount = rawAmount.toFixed(2);
  const txnid = newTxnId(approvalCode);

  const origin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ||
    new URL(request.url).origin;

  // PayU or ICICI, whichever PAYMENT_GATEWAY names (lib/checkout.ts).
  try {
    return NextResponse.json(
      await startCheckout({ txnid, amount, productinfo, firstname, email, phone, origin })
    );
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
