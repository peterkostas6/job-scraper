// Subscriptions that still count as "has Pro" for an email, across every Stripe customer with
// that email (each checkout used to make a new customer). Used to stop a second subscription.
const LIVE = new Set(["active", "trialing", "past_due", "unpaid", "incomplete"]);

export async function liveSubscriptionsForEmail(stripe, email, { exclude } = {}) {
  if (!email) return [];
  // Stripe matches emails case-sensitively; check as typed and lowercased.
  const variants = [...new Set([email.trim(), email.trim().toLowerCase()])];
  const customers = (await Promise.all(variants.map((e) => stripe.customers.list({ email: e, limit: 20 })))).flatMap((r) => r.data);
  const subs = [];
  for (const c of new Map(customers.map((x) => [x.id, x])).values()) {
    const { data } = await stripe.subscriptions.list({ customer: c.id, status: "all", limit: 20 });
    subs.push(...data.filter((s) => LIVE.has(s.status) && s.id !== exclude));
  }
  return subs;
}

// Whether this email has ever had a subscription (any status, cancelled ones included): the
// free trial is for first-time subscribers only.
export async function everSubscribed(stripe, email) {
  if (!email) return false;
  const variants = [...new Set([email.trim(), email.trim().toLowerCase()])];
  const customers = (await Promise.all(variants.map((e) => stripe.customers.list({ email: e, limit: 20 })))).flatMap((r) => r.data);
  for (const c of new Map(customers.map((x) => [x.id, x])).values()) {
    const { data } = await stripe.subscriptions.list({ customer: c.id, status: "all", limit: 1 });
    if (data.length) return true;
  }
  return false;
}
