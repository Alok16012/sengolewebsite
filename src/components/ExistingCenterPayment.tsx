"use client";

import { useState } from "react";
import Image from "next/image";

const UPI_ID = "sengol.internationaluniversity@icici";
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const MAX_SLIP_BYTES = 4 * 1024 * 1024;

const inputClass =
  "w-full rounded-xl bg-white px-4 py-3 text-[15px] text-ink ring-1 ring-brand-cream transition placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-brand-1";
const labelClass = "mb-1.5 block text-sm font-semibold text-ink";

type Lookup = {
  approvalCode: string | null;
  centerName: string | null;
  email: string | null;
  mobile: string | null;
  amount: number | null;
  isPaid: boolean;
  isReviewing: boolean;
};

function formatINR(amount: number | null) {
  if (amount == null) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
}

export default function ExistingCenterPayment() {
  const [approvalCode, setApprovalCode] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [loading, setLoading] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Pay by the university's UPI QR instead of the online gateway.
  const [method, setMethod] = useState<"online" | "qr">("online");
  const [qr, setQr] = useState({ utr: "", payerName: "", mobile: "", paidOn: todayISO() });
  // The payment slip — the UPI app's screenshot, or a PDF receipt.
  const [slip, setSlip] = useState<File | null>(null);
  const [slipSaved, setSlipSaved] = useState(true);
  const [qrSending, setQrSending] = useState(false);
  const [qrDone, setQrDone] = useState(false);

  async function handleQrSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!lookup) return;
    setError(null);
    if (!slip) { setError("Upload the payment slip / screenshot of the payment."); return; }
    if (slip.size > MAX_SLIP_BYTES) { setError("The payment slip is larger than 4 MB. Please upload a smaller image or PDF."); return; }
    setQrSending(true);
    try {
      const form = new FormData();
      form.set("approvalCode", lookup.approvalCode ?? approvalCode.trim());
      form.set("utr", qr.utr);
      form.set("payerName", qr.payerName);
      form.set("mobile", qr.mobile);
      form.set("paidOn", qr.paidOn);
      form.set("slip", slip);
      const res = await fetch("/api/online-center/qr-paid", { method: "POST", body: form });
      const json = await res.json();
      if (!res.ok) setError(json.error ?? "Could not submit the payment details. Please try again.");
      else { setSlipSaved(json.slipSaved !== false); setQrDone(true); }
    } catch {
      setError("Network error. Please check your connection and try again.");
    }
    setQrSending(false);
  }

  async function handleShowAmount(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLookup(null);
    setLoading(true);
    try {
      const res = await fetch("/api/online-center/amount", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalCode }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not fetch the amount. Please try again.");
      } else if ((json as Lookup).isReviewing) {
        // Paid online but the Account Department hasn't verified it yet.
        setError("Payment reviewing — your payment is under review by the Account Department. Your approval code will be activated once it is verified.");
      } else if ((json as Lookup).isPaid) {
        // Already verified / used — must not be charged again.
        setError("This approval code is already approved / paid. No further payment is required.");
      } else {
        setLookup(json as Lookup);
      }
    } catch {
      setError("Network error. Please check your connection and try again.");
    }
    setLoading(false);
  }

  async function handlePayNow() {
    if (!lookup) return;
    setError(null);
    setPaying(true);
    try {
      const res = await fetch("/api/payu/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstname: lookup.centerName || "Center",
          email: lookup.email || "noreply@sengolinternationaluniversity.edu.in",
          phone: lookup.mobile || "9999999999",
          amount: lookup.amount,
          productinfo: "Admission Partner Fee",
          // Use the canonical approval code resolved by the lookup, not the raw
          // typed value (the partner may have typed the coupon_code instead).
          udf1: lookup.approvalCode ?? approvalCode.trim(),
        }),
      });
      const json = (await res.json()) as {
        paymentUrl?: string;
        params?: Record<string, string>;
        method?: "GET" | "POST";
        error?: string;
      };
      if (!res.ok || !json.paymentUrl || !json.params) {
        setError(json.error ?? "Could not start payment. Please try again.");
        setPaying(false);
        return;
      }

      // Build a hidden form for the gateway's hosted checkout (PayU or ICICI).
      const form = document.createElement("form");
      form.method = json.method === "GET" ? "GET" : "POST";
      form.action = json.paymentUrl;
      for (const [name, value] of Object.entries(json.params)) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    } catch {
      setError("Network error. Please check your connection and try again.");
      setPaying(false);
    }
  }

  // Steps 1 & 2 — enter details, show amount, pay.
  return (
    <div className="rounded-2xl bg-white p-7 ring-1 ring-brand-cream sm:p-10">
      <form onSubmit={handleShowAmount} className="grid gap-5">
        <div>
          <label htmlFor="approvalCode" className={labelClass}>
            Approval Code *
          </label>
          <input
            id="approvalCode"
            value={approvalCode}
            onChange={(e) => {
              setApprovalCode(e.target.value);
              setLookup(null);
              setQrDone(false);
              setSlip(null);
            }}
            type="text"
            required
            placeholder="Enter your approval code"
            className={inputClass}
          />
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-200">
            {error}
          </div>
        )}

        {!lookup && (
          <div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl brand-gradient px-7 py-3.5 font-semibold text-white shadow-md transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {loading ? "Checking…" : "Show Amount"}
            </button>
          </div>
        )}
      </form>

      {lookup && qrDone && (
        <div className="mt-6 rounded-2xl bg-emerald-50 p-6 text-center ring-1 ring-emerald-200">
          <p className="text-3xl">✅</p>
          <h3 className="mt-2 text-lg font-extrabold text-ink">Payment details submitted</h3>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Your payment of <b className="text-ink">{formatINR(lookup.amount)}</b> (UTR <b className="text-ink">{qr.utr.toUpperCase()}</b>) is now
            under review by the Account Department. Your approval code will be activated once it is verified.
          </p>
          {!slipSaved && (
            <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 ring-1 ring-amber-200">
              Your payment details are recorded, but the payment slip could not be uploaded. Please keep it with you —
              the Account Department may ask for it.
            </p>
          )}
        </div>
      )}

      {lookup && !qrDone && (
        <div className="mt-6 border-t border-brand-cream pt-6">
          <div className="mt-2 flex items-end justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                Amount Payable
              </p>
              <p className="mt-1 text-3xl font-extrabold text-ink">
                {formatINR(lookup.amount)}
              </p>
            </div>
          </div>

          <p className="mt-6 text-sm font-semibold text-ink">Choose how to pay</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {([
              ["online", "💳 Pay Online", "Card, net banking or UPI on the payment page"],
              ["qr", "📱 Pay by UPI QR", "Scan the university's QR, then enter the UTR"],
            ] as const).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                onClick={() => { setMethod(value); setError(null); }}
                aria-pressed={method === value}
                className={`rounded-xl px-4 py-3 text-left ring-1 transition ${
                  method === value ? "bg-brand-light ring-2 ring-brand-1" : "bg-white ring-brand-cream hover:bg-brand-light/50"
                }`}
              >
                <span className="block font-bold text-ink">{label}</span>
                <span className="mt-0.5 block text-xs text-muted">{hint}</span>
              </button>
            ))}
          </div>

          {method === "online" ? (
            <button
              type="button"
              onClick={handlePayNow}
              disabled={paying}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-7 py-3.5 font-semibold text-white shadow-md transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {paying ? "Processing…" : "💳 Pay Now"}
            </button>
          ) : (
            <div className="mt-6 grid gap-6 sm:grid-cols-[220px_1fr]">
              <div className="text-center">
                <Image
                  src="/images/university-upi-qr.png"
                  alt="Sengol International University UPI QR code"
                  width={525}
                  height={840}
                  className="mx-auto w-full max-w-[220px] rounded-xl ring-1 ring-brand-cream"
                />
                <p className="mt-2 break-all text-xs text-muted">
                  UPI ID: <span className="font-semibold text-ink">{UPI_ID}</span>
                </p>
              </div>
              <form onSubmit={handleQrSubmit} className="grid content-start gap-4">
                <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 ring-1 ring-amber-200">
                  <b>Step 1:</b> Scan the QR in any UPI app and pay exactly <b>{formatINR(lookup.amount)}</b>.
                  <br />
                  <b>Step 2:</b> Enter the payment details below, upload the payment slip and submit.
                </div>
                <div>
                  <label htmlFor="qrUtr" className={labelClass}>UTR / Transaction Reference No. *</label>
                  <input id="qrUtr" required value={qr.utr} placeholder="12-digit UTR from your UPI app"
                    onChange={(e) => setQr((q) => ({ ...q, utr: e.target.value }))} className={inputClass} />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="qrName" className={labelClass}>Paid By (Name) *</label>
                    <input id="qrName" required value={qr.payerName} placeholder="Name on the UPI account"
                      onChange={(e) => setQr((q) => ({ ...q, payerName: e.target.value }))} className={inputClass} />
                  </div>
                  <div>
                    <label htmlFor="qrMobile" className={labelClass}>Mobile No. *</label>
                    <input id="qrMobile" required inputMode="numeric" maxLength={10} value={qr.mobile} placeholder="10-digit mobile"
                      onChange={(e) => setQr((q) => ({ ...q, mobile: e.target.value }))} className={inputClass} />
                  </div>
                </div>
                <div>
                  <label htmlFor="qrDate" className={labelClass}>Payment Date *</label>
                  <input id="qrDate" type="date" required value={qr.paidOn} max={todayISO()}
                    onChange={(e) => setQr((q) => ({ ...q, paidOn: e.target.value }))} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="qrSlip" className={labelClass}>Payment Slip / Screenshot *</label>
                  <input id="qrSlip" type="file" required accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={(e) => setSlip(e.target.files?.[0] ?? null)}
                    className="block w-full rounded-xl bg-white px-3 py-2.5 text-sm text-ink ring-1 ring-brand-cream file:mr-3 file:rounded-lg file:border-0 file:bg-brand-light file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-ink focus:outline-none focus:ring-2 focus:ring-brand-1" />
                  <p className="mt-1.5 text-xs text-muted">
                    The screenshot of the payment from your UPI app, or the receipt — JPG, PNG or PDF, up to 4 MB.
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={qrSending}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-7 py-3.5 font-semibold text-white shadow-md transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  {qrSending ? "Submitting…" : "Submit Payment Details"}
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
