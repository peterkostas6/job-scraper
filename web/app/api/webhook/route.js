// POST /api/webhook — Stripe sends payment events here
// When a subscription is created or deleted, we update the user's Clerk metadata
import Stripe from "stripe";
import { clerkClient } from "@clerk/nextjs/server";
import { sendMetaServerEvent } from "@/lib/meta-capi";
import { sendRedditServerEvent } from "@/lib/reddit-capi";
import { PLANS } from "@/lib/plans";
import { Resend } from "resend";
import { sendEmail } from "@/lib/email";
import { newMemberEmail, NEW_MEMBER_NOTICE_TO } from "@/lib/email-templates";
import { captureServer } from "@/lib/posthog-server";
import { provisionGuestCheckout } from "@/lib/guest-checkout";
import { sendStripeSubscriptionToRevenueCat } from "@/lib/revenuecat-stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

export async function POST(req) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  let event;
  try {
    event = stripe.webhooks.constructEvent(
      body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("Webhook signature verification failed:", err.message);
    return Response.json({ error: "Invalid signature" }, { status: 400 });
  }

  const clerk = await clerkClient();

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    let clerkUserId = session.metadata?.clerkUserId;

    // Paid before having an account: make the account now (or wait for /welcome doing it).
    if (!clerkUserId && session.metadata?.guest === "1") {
      try {
        const done = await provisionGuestCheckout(session, { origin: new URL(req.url).origin });
        clerkUserId = done?.userId;
      } catch (err) {
        console.error("Guest checkout provisioning failed:", err);
        return Response.json({ error: "provisioning failed" }, { status: 500 }); // Stripe retries
      }
    }

    if (session.metadata?.clerkUserId) {
      await clerk.users.updateUserMetadata(clerkUserId, {
        publicMetadata: {
          subscribed: true,
          stripeCustomerId: session.customer,
          stripeSubscriptionId: session.subscription,
        },
      });
    }

    // RevenueCat's dashboard counts web subscribers too (lib/revenuecat-stripe.js). A failure
    // only goes to the logs; the hourly /api/cron/revenuecat-sync sends it again.
    if (clerkUserId && session.subscription) {
      await sendStripeSubscriptionToRevenueCat(clerkUserId, session.subscription).catch((err) => console.error("RevenueCat Stripe sync failed:", err.message));
    }

    // Same event IDs the browser uses on the welcome step, so Meta counts each once.
    const m = session.metadata || {};
    const who = { email: session.customer_details?.email || session.customer_email, externalId: clerkUserId, ip: m.ip, userAgent: m.ua, fbp: m.fbp, fbc: m.fbc };
    // New subscriptions start as a free trial: a StartTrial now, a Purchase when the first
    // invoice is paid (invoice.paid below). The value is what the trial turns into.
    const value = PLANS.monthly.price;
    await sendMetaServerEvent({ eventName: "StartTrial", eventId: `trial_${session.id}`, value, ...who });
    await sendRedditServerEvent({ eventType: "Lead", conversionId: `trial_${session.id}`, value, ...who });
    await captureServer(clerkUserId, "subscription_started", { plan: m.plan || "monthly", trial: true, value, currency: "USD", $set: { subscribed: true, plan: m.plan || "monthly" } });

    // Tell the owners about every new subscription. A failed notice only goes to the logs.
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const plan = `Premium, ${PLANS[m.plan]?.name || "monthly"}${PLANS.monthly.trialDays ? ` (${PLANS.monthly.trialDays}-day free trial)` : ""}`;
      const notice = newMemberEmail({
        subject: `New Pro subscriber: ${who.email || "no email"}`,
        heading: "Someone subscribed to Pro",
        rows: [
          ["Name", session.customer_details?.name || "Not given"],
          ["Email", who.email || "Not given"],
          ["Plan", plan],
          ["Paid today", `$${((session.amount_total || 0) / 100).toFixed(2)}`],
        ],
      });
      await sendEmail(resend, { to: NEW_MEMBER_NOTICE_TO, ...notice, idempotencyKey: `owner-sub-${session.id}`, tags: [{ name: "type", value: "owner-subscription" }] });
    } catch (err) {
      console.error("Failed to send new subscriber notice:", err);
    }
  }

  // Trials turning paid, and renewals. The first
  // invoice of a subscription is skipped: it was reported at checkout above.
  if (event.type === "invoice.paid") {
    const invoice = event.data.object;
    if (invoice.amount_paid > 0 && invoice.billing_reason !== "subscription_create") {
      // Newer Stripe API versions nest subscription details under invoice.parent.
      const m = invoice.parent?.subscription_details?.metadata || invoice.subscription_details?.metadata || {};
      await sendMetaServerEvent({
        eventName: "Purchase",
        eventId: `purchase_${invoice.id}`,
        value: invoice.amount_paid / 100,
        email: invoice.customer_email,
        ip: m.ip, userAgent: m.ua, fbp: m.fbp, fbc: m.fbc,
      });
      await captureServer(m.clerkUserId, "subscription_renewed", { plan: m.plan, value: invoice.amount_paid / 100, currency: "USD" });
      await sendRedditServerEvent({
        eventType: "Purchase",
        conversionId: `purchase_${invoice.id}`,
        value: invoice.amount_paid / 100,
        email: invoice.customer_email,
        ip: m.ip, userAgent: m.ua,
      });
    }
  }

  // Trial ended and card was declined / subscription went past_due or unpaid
  if (event.type === "customer.subscription.updated") {
    const subscription = event.data.object;
    const status = subscription.status;
    if (status === "past_due" || status === "unpaid" || status === "canceled") {
      const customerId = subscription.customer;
      const users = await clerk.users.getUserList({ limit: 100 });
      const user = users.data.find(
        (u) => u.publicMetadata?.stripeCustomerId === customerId
      );
      if (user) {
        await clerk.users.updateUserMetadata(user.id, {
          // An App Store subscription (lib/app-store.js) keeps them Premium.
          publicMetadata: { subscribed: user.publicMetadata?.appStoreActive === true },
        });
        await captureServer(user.id, "subscription_payment_failed", { status, $set: { subscribed: false } });
      }
    }
  }

  if (event.type === "customer.subscription.deleted") {
    const subscription = event.data.object;
    const customerId = subscription.customer;

    // Find the Clerk user by Stripe customer ID
    const users = await clerk.users.getUserList({ limit: 100 });
    const user = users.data.find(
      (u) => u.publicMetadata?.stripeCustomerId === customerId
    );

    if (user) {
      await clerk.users.updateUserMetadata(user.id, {
        publicMetadata: {
          subscribed: user.publicMetadata?.appStoreActive === true,
          stripeSubscriptionId: null,
        },
      });
      await captureServer(user.id, "subscription_canceled", { $set: { subscribed: false, plan: "free" } });
    }
  }

  return Response.json({ received: true });
}
