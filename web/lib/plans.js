// The one paid plan (Pro, shown as "Apply first."), in one place. Website checkout starts with a
// 7-day free trial (like the app's Apple trial), for people who have never subscribed before
// (app/api/checkout skips it for returning subscribers). Checkout uses the
// trial_days metadata on the Stripe price or product when it is set, so keep the two the same. The price here must match the Stripe price that
// STRIPE_PRICE_ID points to. Subscribers on the old weekly/yearly plans keep them in Stripe.
export const PLANS = {
  monthly: { name: "Apply first.", price: 4.99, period: "mo", billed: "Billed monthly", trialDays: 7 },
};

export const PLAN_KEYS = ["monthly"];

export const planPrice = (key) => PLANS[key]?.price ?? PLANS.monthly.price;
