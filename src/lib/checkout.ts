import { buildRequestHash, getPayuConfig } from "@/lib/payu";
import { initiateSale } from "@/lib/icici";

// Which payment gateway takes the money: PAYMENT_GATEWAY = "icici" or "payu"
// (the default until ICICI's live credentials are in place). Every payment —
// /pay-now, Student Fee and the student portal's Pay Now — starts here, so
// switching is one environment variable.
export const gateway = () =>
  (process.env.PAYMENT_GATEWAY ?? "payu").toLowerCase() === "icici" ? "icici" : "payu";

export type Checkout = {
  txnid: string;
  amount: string;          // "1234.00"
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  origin: string;          // this site, for the return URL
};

// Where the browser goes to pay: a form `method` to `paymentUrl` carrying
// `params`.
export async function startCheckout(c: Checkout): Promise<{
  paymentUrl: string;
  params: Record<string, string>;
  method: "GET" | "POST";
}> {
  if (gateway() === "icici") {
    return initiateSale({
      txnid: c.txnid,
      amount: c.amount,
      name: c.firstname,
      email: c.email,
      phone: c.phone,
      returnURL: `${c.origin}/api/icici/return`,
    });
  }
  const config = getPayuConfig();
  const hash = buildRequestHash(
    { txnid: c.txnid, amount: c.amount, productinfo: c.productinfo, firstname: c.firstname, email: c.email },
    config.key,
    config.salt
  );
  return {
    paymentUrl: config.paymentUrl,
    method: "POST",
    params: {
      key: config.key,
      txnid: c.txnid,
      amount: c.amount,
      productinfo: c.productinfo,
      firstname: c.firstname,
      email: c.email,
      phone: c.phone,
      surl: `${c.origin}/api/payu/callback`,
      furl: `${c.origin}/api/payu/callback`,
      hash,
    },
  };
}
