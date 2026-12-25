// POST /api/checkout — creates a Stripe Checkout session for the subscription
import Stripe from "stripe";
import { auth } from "@clerk/nextjs/server";
import { clerkClient } from "@clerk/nextjs/server";
import { PLANS } from "@/lib/plans";
import { guestMetadata } from "@/lib/guest-checkout";
import { liveSubscriptionsForEmail, everSubscribed } from "@/lib/stripe-subs";
import { sql } from "@vercel/postgres";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// An alert text or email's short-link code (/pricing?alert=<code>) says whose alert it was, so
// someone who tapped it on their phone can pay without signing in first: the payment goes on
// that account. Only alert links count (sms/email), and only real accounts.
async function alertCodeUser(code) {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{3,40}$/.test(code)) return null;
  const { rows } = await sql`SELECT user_id, source FROM short_links WHERE code = ${code}`;
  const row = rows[0];
  return row && (row.source === "sms" || row.source === "email") && row.user_id?.startsWith("user_") ? row.user_id : null;
}

export async function POST(req) {
  const signedIn = (await auth()).userId;

  // One plan. The /start page asks to come back to itself so it can finish turning on texts.
  // Without an account, checkout still opens: Stripe collects the email and the account is
  // made right after payment (lib/guest-checkout.js), then /welcome signs them in.
  const plan = "monthly";
  let returnTo = "";
  let body = {};
  try {
    body = await req.json();
    if (body.returnTo === "/start") returnTo = body.returnTo;
  } catch {}
  const alertUser = !signedIn ? await alertCodeUser(body.alertCode).catch(() => null) : null;
  const userId = signedIn || alertUser;
  // Backing out of Stripe returns to the page they came from (only /pricing asks; default is home).
  const cancelTo = body.cancelTo === "/pricing" ? "/pricing" : returnTo;
  const guest = !userId;
  const guestEmail = guest && typeof body.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) ? body.email.trim() : "";

  const priceId = process.env.STRIPE_PRICE_ID;
  if (!priceId) {
    return Response.json({ error: "That plan isn't available right now." }, { status: 500 });
  }

  // The trial length is set in Stripe, as metadata trial_days on the price or its product
  // (0 = no trial). Until it is set there, the site's default applies.
  const price = await stripe.prices.retrieve(priceId, { expand: ["product"] });
  const fromStripe = parseInt(price.metadata?.trial_days ?? price.product?.metadata?.trial_days, 10);
  let trialDays = Number.isInteger(fromStripe) && fromStripe >= 0 && fromStripe <= 90 ? fromStripe : PLANS.monthly.trialDays;

  // Signed in: the account's email. Guest: what they typed on /start, if anything (Stripe asks otherwise).
  const clerk = await clerkClient();
  const account = guest ? null : await clerk.users.getUser(userId);
  const email = guest ? guestEmail : account.emailAddresses[0]?.emailAddress;

  // Already has Pro: don't start a second subscription. A signed-in account whose Stripe
  // subscription exists but isn't on the account yet gets it attached, so a reload shows Pro.
  // (A guest who gives no email here is caught after payment, in lib/guest-checkout.js.)
  if (account?.publicMetadata?.subscribed === true) return Response.json({ alreadyPro: true }, { status: 409 });
  const existing = await liveSubscriptionsForEmail(stripe, email);
  if (existing.length > 0) {
    if (account) {
      await clerk.users.updateUserMetadata(userId, {
        publicMetadata: { subscribed: true, stripeCustomerId: existing[0].customer, stripeSubscriptionId: existing[0].id },
      });
    }
    return Response.json({ alreadyPro: true }, { status: 409 });
  }

  // The free trial is for first-time subscribers only.
  if (trialDays > 0 && email && (await everSubscribed(stripe, email))) trialDays = 0;

  // Meta browser identifiers and plan, stored on the session and subscription so the
  // Stripe webhook can report payments to the ad platforms' Conversions APIs.
  const meta = {
    plan,
    fbp: req.cookies?.get("_fbp")?.value || "",
    fbc: req.cookies?.get("_fbc")?.value || "",
    ip: (req.headers.get("x-forwarded-for") || "").split(",")[0].trim(),
    ua: (req.headers.get("user-agent") || "").slice(0, 400),
  };

  // Back to the site the visitor came from, so a dev.petespostings.com checkout returns to dev.
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    // No payment_method_types: Stripe shows what's turned on in the dashboard (cards, Apple Pay,
    // Google Pay, Cash App Pay, Link...) and hides anything that can't do a subscription.
    ...(email && { customer_email: email }),
    line_items: [
      {
        price: priceId,
        quantity: 1,
      },
    ],
    // The card is taken now and charged when the free trial ends, then monthly.
    subscription_data: {
      ...(trialDays > 0 && { trial_period_days: trialDays }),
      // clerkUserId lets renewals and cancellations be tied back to the account.
      metadata: { ...meta, ...(userId && { clerkUserId: userId }) },
    },
    metadata: guest ? { ...meta, ...guestMetadata(body) } : { clerkUserId: userId, ...meta },
    success_url: alertUser
      // Paid from an alert link: straight on to the job they tapped (/j/ lets this session through).
      ? `${siteUrl}/j/${encodeURIComponent(body.alertCode)}?session_id={CHECKOUT_SESSION_ID}`
      : guest
      ? `${siteUrl}/welcome?session_id={CHECKOUT_SESSION_ID}`
      : returnTo
      ? `${siteUrl}${returnTo}?paid=true&session_id={CHECKOUT_SESSION_ID}`
      : `${siteUrl}?subscribed=true&plan=${plan}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: alertUser ? `${siteUrl}/pricing?alert=${encodeURIComponent(body.alertCode)}` : `${siteUrl}${cancelTo}`,
  });

  return Response.json({ url: session.url });
}
