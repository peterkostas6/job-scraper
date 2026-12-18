// GET /api/cron/revenuecat-sync: hourly. Sends every active (or trialing) Stripe subscription to
// RevenueCat under its Pete's Postings user id. Safe to repeat: RevenueCat just refreshes it.
// The first run brings in subscribers from before the Stripe ↔ RevenueCat link; after that it
// catches anything the checkout webhook missed. Vercel runs crons on production only.
import Stripe from "stripe";
import { clerkClient } from "@clerk/nextjs/server";
import { sendStripeSubscriptionToRevenueCat, revenueCatStripeReady } from "@/lib/revenuecat-stripe";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!revenueCatStripeReady()) return Response.json({ skipped: "REVENUECAT_STRIPE_KEY not set" });

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const clerk = await clerkClient();
  const out = { sent: 0, noUser: [], failed: [] };
  for (const status of ["active", "trialing", "past_due"]) {
    for await (const sub of stripe.subscriptions.list({ status, limit: 100, expand: ["data.customer"] })) {
      // Who it belongs to: the checkout's user id, else the account with the customer's email
      // (guest checkouts made the account after paying).
      let userId = sub.metadata?.clerkUserId;
      if (!userId && sub.customer?.email) {
        const { data } = await clerk.users.getUserList({ emailAddress: [sub.customer.email], limit: 1 });
        userId = data?.[0]?.id;
      }
      if (!userId) { out.noUser.push(sub.id); continue; }
      try {
        await sendStripeSubscriptionToRevenueCat(userId, sub.id);
        out.sent++;
      } catch (err) {
        out.failed.push(`${sub.id}: ${err.message}`);
      }
    }
  }
  console.log(`revenuecat-sync: sent ${out.sent}, no user ${out.noUser.length}, failed ${out.failed.length}`, out.failed.join(" | "));
  return Response.json(out);
}
