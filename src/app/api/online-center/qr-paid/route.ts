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
//
// The payment slip (the UPI app's screenshot, or a PDF receipt) comes with
// them. It is stored in the admin app's `documents` bucket under
// approval-slips/ and its address kept on the approval code, where the Account
// Department opens it beside the Transaction ID (add_approval_payment_slip.sql
// in the admin app repo). Recording the payment never waits on the slip: if
// the slip cannot be stored the details are still recorded, and the answer
// says so (`slipSaved: false`).

type LookupRow = { approval_code: string; is_paid: boolean; is_reviewing: boolean };

const clean = (v: unknown, max: number) =>
  String(v ?? "").replace(/[·|\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// Kept under the host's request-body limit, with room for the other fields.
const MAX_SLIP_BYTES = 4 * 1024 * 1024;

// What the file really is, from its first bytes — the browser's own label is
// not trusted. Returns the extension and content type to store it under.
function slipKind(b: Uint8Array): { ext: string; type: string } | null {
  const at = (i: number, ...sig: number[]) => sig.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return { ext: "jpg", type: "image/jpeg" };
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return { ext: "png", type: "image/png" };
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { ext: "webp", type: "image/webp" };
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return { ext: "pdf", type: "application/pdf" };
  return null;
}

// Store the slip; returns its public address, or null when it could not be stored.
async function storeSlip(code: string, bytes: Uint8Array, kind: { ext: string; type: string }): Promise<string | null> {
  const baseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!baseUrl || !anonKey) return null;
  const folder = code.replace(/[^A-Za-z0-9_-]/g, "") || "code";
  const path = `approval-slips/${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${kind.ext}`;
  try {
    const res = await fetch(`${baseUrl}/storage/v1/object/documents/${path}`, {
      method: "POST",
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, "Content-Type": kind.type, "x-upsert": "false" },
      body: bytes as BodyInit,
      cache: "no-store",
    });
    return res.ok ? `${baseUrl}/storage/v1/object/public/documents/${path}` : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  let slip: { bytes: Uint8Array; kind: { ext: string; type: string } } | null = null;
  try {
    const form = await request.formData();
    body = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"));
    const file = form.get("slip");
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_SLIP_BYTES) {
        return NextResponse.json({ error: "The payment slip is larger than 4 MB. Please upload a smaller image or PDF." }, { status: 400 });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const kind = slipKind(bytes);
      if (!kind) {
        return NextResponse.json({ error: "Upload the payment slip as a JPG, PNG or WEBP image, or a PDF." }, { status: 400 });
      }
      slip = { bytes, kind };
    }
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!slip) {
    return NextResponse.json({ error: "Upload the payment slip / screenshot of the payment." }, { status: 400 });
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
    // The payment is on record; now the slip. Neither step failing undoes it.
    let slipSaved = false;
    const url = await storeSlip(row.approval_code, slip.bytes, slip.kind);
    if (url) {
      slipSaved = await rpc<boolean>("approval_code_attach_slip", { p_code: row.approval_code, p_txn: txn, p_slip: url })
        .then((x) => x === true, () => false);
    }
    return NextResponse.json({ ok: true, txn, slipSaved });
  } catch (err) {
    if (err instanceof Error && err.message === "not-configured") {
      return NextResponse.json({ error: "Payment service is not configured. Please contact support." }, { status: 500 });
    }
    return NextResponse.json({ error: "Could not reach the payment service. Please try again later." }, { status: 502 });
  }
}
