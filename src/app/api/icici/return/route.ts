import { NextRequest, NextResponse } from "next/server";
import { readParams, settleIcici } from "@/lib/iciciSettle";

// ICICI form-POSTs the payment outcome here (the returnURL sent with the
// sale). Settle it, then send the browser to the result page.
export async function POST(request: NextRequest) {
  const params = await readParams(request);
  const { txnid, success, amount } = await settleIcici(params);
  const origin =
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || new URL(request.url).origin;
  const query = new URLSearchParams({
    txnid,
    amount,
    status: success ? "success" : "failure",
    ...(success ? {} : { reason: params.respDescription || "verification_failed" }),
  });
  return NextResponse.redirect(
    `${origin}${success ? "/pay-now/success" : "/pay-now/failure"}?${query.toString()}`,
    { status: 303 }
  );
}
