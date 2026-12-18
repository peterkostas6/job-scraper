// Website (Stripe) subscriptions → RevenueCat, so its dashboard shows web and app subscribers
// together. RevenueCat reads the subscription from Stripe itself; we tell it whose it is, using the
// same user id the app logs in with (the Clerk user id).
//   REVENUECAT_STRIPE_KEY  the "PetesPostings (Stripe)" app's public key in RevenueCat (strp_...)
export const revenueCatStripeReady = () => Boolean(process.env.REVENUECAT_STRIPE_KEY);

export async function sendStripeSubscriptionToRevenueCat(appUserId, subscriptionId) {
  if (!revenueCatStripeReady() || !appUserId || !subscriptionId) return false;
  const res = await fetch("https://api.revenuecat.com/v1/receipts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.REVENUECAT_STRIPE_KEY}`,
      "X-Platform": "stripe",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ app_user_id: appUserId, fetch_token: subscriptionId }),
  });
  if (!res.ok) throw new Error(`RevenueCat ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return true;
}
