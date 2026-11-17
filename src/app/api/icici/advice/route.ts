import { NextRequest, NextResponse } from "next/server";
import { readParams, settleIcici } from "@/lib/iciciSettle";

// ICICI's server-to-server Payment Advice — arrives even when the customer
// never comes back to the site. Give ICICI this URL to configure:
//   https://www.sengolinternationaluniversity.edu.in/api/icici/advice
// Any 200 counts as delivered.
export async function POST(request: NextRequest) {
  const params = await readParams(request);
  const { success } = await settleIcici(params);
  return NextResponse.json({ ok: true, success });
}
