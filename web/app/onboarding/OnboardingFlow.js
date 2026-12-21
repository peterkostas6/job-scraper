"use client";

// The iPhone app's first launch, one screen at a time (Duolingo style): Pete says hi, four
// questions (role type, level, location, firms), how many live roles match, why timing matters,
// then the paywall (Pro, or carry on free), an optional account (Apple or an emailed code) and
// notifications. Skipping the account signs them in to a hidden app-only account tied to this
// iPhone (app/api/app/session). Answers are kept on the phone until then, in the same shape as
// the website's alert settings.
//
// "login" is the Log in page: from the welcome screen, a phone that had an account before,
// Settings (from=settings) for someone on a hidden account, or from=pro (AppGate) for a hidden
// account that pays, which must save it to an account. The hidden account's picks, saved roles
// and Pro then move to the account they log in to (app/api/app/merge). Pro bought during
// onboarding always makes an account (no Skip).
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useClerk, useUser, useSignIn } from "@clerk/nextjs";
import { purchasesReady, getPremiumPackage, buyPremium, restorePremium, linkPurchaseToAccount, purchasesAppUserId, enablePush, freeTrialDays, appleSignInReady, appleIdentityToken } from "@/lib/native";
import BankLogo from "@/lib/bank-logo";
import { decodeEntities } from "@/lib/text";
import { capture } from "@/lib/analytics";
import { matchesAlertPrefs, AREAS, ALL_CITIES, splitCities, joinCities } from "@/lib/alert-options";
import { LEVELS } from "@/lib/levels";
import { FIRM_LABEL, ALL_FIRMS } from "@/lib/firms";
import { PLANS } from "@/lib/plans";
import { isAppPro, isTestHost, unlockForTesting } from "@/lib/app-access";
import { isAppOnly } from "@/lib/app-user";
import FirmPicker from "@/app/FirmPicker";
import Pete from "./Pete";
import { TOUR_KEY, TOUR_SEEN_KEY } from "@/app/AppTour";

const STORAGE_KEY = "pp-onboarding-v1";
const MERGE_KEY = "pp_merge_code"; // hidden account -> real one: the code that moves its things over
const STEPS = ["login", "welcome", "area", "level", "location", "firms", "match", "timing", "paywall", "account", "notify"];
const TEST_MEMBER_KEY = "pp_test_member"; // dev "Skip payment": this phone's stand-in purchase id
const PROGRESS = { area: 20, level: 40, location: 60, firms: 80, match: 100 };
// Every setup screen (and the paywall) has a back arrow so answers can be changed.
const BACK = { area: "welcome", level: "area", location: "level", firms: "location", match: "firms", timing: "match" };
// answers.city holds the picked cities as one string ("Chicago; New York"), the shape alert
// settings save; blank means anywhere.
const WELCOME = "Hi! I\u2019m Pete, your agent who checks career pages for you. I\u2019ll notify you the second jobs go live!";
const TYPE_MS = 26;
const price = PLANS.monthly.price.toFixed(2);

const areaCategories = (keys = []) => AREAS.filter((x) => keys.includes(x.key)).flatMap((x) => x.categories);
const toPrefs = (a) => ({ banks: a.banks, categories: areaCategories(a.areas), jobType: "all", levels: a.levels, location: a.city });
const postedAt = (j) => Date.parse(j.postedDate) || j.detectedAt || 0;
const ago = (t) => {
  const m = Math.max(1, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `${m}m ago` : m < 24 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clerkMessage = (err, fallback) => err?.errors?.[0]?.longMessage || err?.errors?.[0]?.message || fallback;
const Check = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M7 12.5l3.2 3L17 9" stroke="var(--ob-check-ink, #fff)" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

export default function OnboardingFlow() {
  const { isLoaded, isSignedIn, user } = useUser();
  const clerk = useClerk();
  const router = useRouter();
  const { signIn: clerkSignIn, setActive } = useSignIn();
  const [step, setStep] = useState("welcome");
  const [pkg, setPkg] = useState(null); // Apple's Pro package (price in the local currency)
  const [trialDays, setTrialDays] = useState(0); // Apple's free trial, when this Apple ID can have it
  const [bought, setBought] = useState(false); // bought Pro during this onboarding
  const [fromSettings, setFromSettings] = useState(false); // Settings > Log in, or a Pro hidden account (below)
  const [proNeedsAccount, setProNeedsAccount] = useState(false); // from=pro: paying, but no real account yet
  // Email sign-in: what they typed, the 6-digit code, and whether the code is for a sign-in or a new account.
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(null); // null | "signin" | "signup"
  // "What level?" starts with only Internship picked (Pete); people tap to add more.
  const [answers, setAnswers] = useState({ banks: [], levels: ["intern"], city: "", areas: [] });
  const [restored, setRestored] = useState(false);
  const [jobs, setJobs] = useState(null);
  const [busy, setBusy] = useState(false);
  // Signing in after payment carries on behind the alerts screen; leaving it waits for that.
  const entering = useRef(Promise.resolve());
  const [note, setNote] = useState("");
  const [typed, setTyped] = useState(0); // letters of the welcome shown so far

  // Pick up where they left off (also after coming back from the sign-in box).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved?.answers) setAnswers({ areas: [], ...saved.answers });
      if (saved?.bought) setBought(true);
      const params = new URL(window.location.href).searchParams;
      let fromUrl = params.get("step");
      if (fromUrl === "signin") fromUrl = "login"; // older links
      setFromSettings(params.get("from") === "settings" || params.get("from") === "pro");
      setProNeedsAccount(params.get("from") === "pro");
      const s = STEPS.includes(fromUrl) ? fromUrl : saved?.step;
      if (STEPS.includes(s)) setStep(s);
    } catch {}
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    // Not the Log in page: it isn't a place to come back to.
    if (step !== "login") { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ step, answers, bought })); } catch {} }
    capture("app_onboarding_step", { step });
  }, [restored, step, answers, bought]);

  useEffect(() => {
    if (purchasesReady()) getPremiumPackage().then(async (p) => { setPkg(p); setTrialDays(await freeTrialDays(p)); }).catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/jobs-live")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setJobs((d.jobs || []).map((j) => ({ ...j, title: decodeEntities(j.title) }))))
      .catch(() => setJobs([]));
  }, []);

  const matches = useMemo(() => {
    if (!jobs) return null;
    const prefs = toPrefs(answers);
    return jobs.filter((j) => matchesAlertPrefs(j, prefs)).sort((a, b) => postedAt(b) - postedAt(a));
  }, [jobs, answers]);

  const paid = isLoaded && isAppPro(user);
  // Signed in to a real account (not the hidden one a phone gets when they skip signing up).
  const realAccount = isLoaded && isSignedIn && !isAppOnly(user);

  // Pete types his hello out letter by letter (all at once for people who turn off motion).
  const showWelcome = restored && isLoaded && step === "welcome";
  useEffect(() => {
    if (!showWelcome) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setTyped(WELCOME.length); return; }
    setTyped(0);
    let id, wait, gone = false;
    // Start only once everything has loaded: the page, its fonts, and the app's loading screen
    // (Pete hopping) has cleared, so nobody misses the first words.
    const loaded = document.readyState === "complete" ? Promise.resolve() : new Promise((r) => window.addEventListener("load", r, { once: true }));
    const splashGone = () => new Promise((r) => {
      const t0 = Date.now();
      const check = () => (!document.querySelector(".app-splash") || Date.now() - t0 > 8000 ? r() : setTimeout(check, 100));
      check();
    });
    loaded.then(() => document.fonts?.ready).then(splashGone).then(() => {
      if (gone) return;
      wait = setTimeout(() => {
        id = setInterval(() => setTyped((n) => { if (n + 1 >= WELCOME.length) clearInterval(id); return n + 1; }), TYPE_MS);
      }, 350);
    });
    return () => { gone = true; clearTimeout(wait); clearInterval(id); };
  }, [showWelcome]);

  // Already signed in on the welcome or Log in screen: straight to their jobs (except someone on a
  // hidden account who came from Settings to log in). On the paywall, a Pro account goes in too.
  useEffect(() => {
    if (!restored || !isLoaded || !isSignedIn || busy) return;
    if ((step === "welcome" || step === "login") && !(fromSettings && isAppOnly(user))) finish();
    else if (step === "paywall" && paid) finish();
  }, [restored, isLoaded, isSignedIn, step]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (s) => {
    setNote(""); setStep(s); window.scrollTo(0, 0);
    // The alerts screen is tappable right away, not greyed out while sign-in finishes.
    if (s === "notify") setBusy(false);
  };
  const set = (patch) => setAnswers((a) => ({ ...a, ...patch }));
  const toggleBank = (k) => set({ banks: answers.banks.includes(k) ? answers.banks.filter((x) => x !== k) : [...answers.banks, k] });
  const toggleLevel = (k) => set({ levels: answers.levels.includes(k) ? answers.levels.filter((x) => x !== k) : [...answers.levels, k] });
  const toggleCity = (c) => { const now = splitCities(answers.city); set({ city: joinCities(now.includes(c) ? now.filter((x) => x !== c) : [...now, c]) }); };
  const toggleArea = (k) => set({ areas: answers.areas.includes(k) ? answers.areas.filter((x) => x !== k) : [...answers.areas, k] });

  // A purchase made on this phone is recorded on the account once there is one.
  async function attachPurchase() {
    const u = clerk.user || user;
    if (!purchasesReady() || !u?.id) return;
    await linkPurchaseToAccount(u.id);
    await u.reload().catch(() => {});
  }

  // ---- Accounts: Sign in with Apple, or a 6-digit code by email (no passwords) ----
  // Someone on a hidden account (they skipped signing up) gets a code that moves their picks,
  // saved roles and Pro to the account they're about to use, then is signed out of the hidden one.
  async function leaveHiddenAccount() {
    if (!clerk.user || !isAppOnly(clerk.user)) return;
    const res = await fetch("/api/app/merge-code", { method: "POST" }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    if (!res?.ok || !data?.code) throw new Error("Couldn’t get your account ready. Try again.");
    try { localStorage.setItem(MERGE_KEY, data.code); } catch {}
    await clerk.signOut({ redirectUrl: `${window.location.pathname}${window.location.search}` });
  }

  // Signed in (created: a brand-new account). Brings over a hidden account's things, attaches any
  // purchase on this phone, then: the account screen saves their answers and asks about
  // notifications; the Log in page goes to their jobs.
  async function afterAuth(created, method) {
    capture(created ? "app_account_created" : "app_logged_in", { method, step, from_settings: fromSettings });
    let merge = null;
    try { merge = localStorage.getItem(MERGE_KEY); } catch {}
    if (merge) {
      await fetch("/api/app/merge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: merge }) }).catch(() => {});
      try { localStorage.removeItem(MERGE_KEY); } catch {}
    }
    await attachPurchase().catch(() => {});
    await clerk.user?.reload().catch(() => {});
    if (step === "account") { go("notify"); await savePrefs(); } else finish();
  }

  async function appleSignIn() {
    const token = await appleIdentityToken();
    if (!token) return;
    setBusy(true); setNote("");
    try {
      await leaveHiddenAccount();
      const c = clerk.client;
      let session = null, created = false;
      const attempt = await c.signIn.create({ strategy: "oauth_token_apple", token });
      if (attempt.status === "complete") session = attempt.createdSessionId;
      else if (attempt.firstFactorVerification?.status === "transferable") {
        // A new Apple ID: becomes a new account.
        const made = await c.signUp.create({ transfer: true, unsafeMetadata: { signedUpInApp: true } });
        session = made.createdSessionId; created = true;
      }
      if (!session) throw new Error("not complete");
      await clerk.setActive({ session });
      await afterAuth(created, "apple");
    } catch (err) {
      capture("app_apple_signin_failed", { reason: clerkMessage(err, err?.message || "unknown") });
      setNote(`Couldn’t sign in with Apple. ${clerkMessage(err, "")} Try email instead.`.replace(/\s+/g, " "));
    }
    setBusy(false);
  }

  // Email: an existing account gets a sign-in code; a new address gets a sign-up code.
  async function sendCode() {
    const address = email.trim();
    if (!EMAIL.test(address)) { setNote("Enter your email address."); return; }
    setBusy(true); setNote("");
    try {
      await leaveHiddenAccount();
      const c = clerk.client;
      try {
        const si = await c.signIn.create({ identifier: address });
        const factor = si.supportedFirstFactors?.find((f) => f.strategy === "email_code");
        if (!factor) throw new Error("This account signs in another way. Try Sign in with Apple.");
        await si.prepareFirstFactor({ strategy: "email_code", emailAddressId: factor.emailAddressId });
        setPending("signin");
      } catch (err) {
        if (err?.errors?.[0]?.code !== "form_identifier_not_found") throw err;
        const su = await c.signUp.create({ emailAddress: address, unsafeMetadata: { signedUpInApp: true } });
        await su.prepareEmailAddressVerification({ strategy: "email_code" });
        setPending("signup");
      }
      setCode("");
      capture("app_email_code_sent", { step });
    } catch (err) {
      setNote(clerkMessage(err, err?.message || "Couldn’t send a code. Try again."));
    }
    setBusy(false);
  }

  async function checkCode() {
    if (!/^\d{6}$/.test(code.trim())) { setNote("Enter the 6-digit code from your email."); return; }
    setBusy(true); setNote("");
    try {
      const c = clerk.client;
      const res = pending === "signin"
        ? await c.signIn.attemptFirstFactor({ strategy: "email_code", code: code.trim() })
        : await c.signUp.attemptEmailAddressVerification({ code: code.trim() });
      if (res.status !== "complete" || !res.createdSessionId) throw new Error("That didn’t finish signing you in. Try again.");
      await clerk.setActive({ session: res.createdSessionId });
      await afterAuth(pending === "signup", "email");
    } catch (err) {
      setNote(clerkMessage(err, err?.message || "That code didn’t work. Try again."));
    }
    setBusy(false);
  }

  // The onboarding answers become their alert preferences (alerts stay off until notifications
  // are on; the answers still power "My Preferences").
  async function savePrefs() {
    await fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false, ...toPrefs(answers), smsEnabled: false, smsConsent: false, phoneNumber: "" }),
    }).catch(() => {});
  }

  // No account (they skipped signing up, or restored a purchase): the server hands back a one-time
  // sign-in token for the hidden account tied to this iPhone's purchase id, made now if it's new.
  // It's Pro when RevenueCat has an active purchase for it, free otherwise. fromSurvey: they just
  // answered the questions, so those become their preferences even on an older account.
  async function enterApp({ test = false, fromSurvey = true } = {}) {
    let rcId = null;
    if (test) {
      try { rcId = localStorage.getItem(TEST_MEMBER_KEY); } catch {}
      if (!rcId) { rcId = `test:${crypto.randomUUID()}`; try { localStorage.setItem(TEST_MEMBER_KEY, rcId); } catch {} }
    } else rcId = await purchasesAppUserId();
    if (!rcId) throw new Error("no purchase id");
    const res = await fetch("/api/app/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rcId, test, free: true }) }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    if (!res?.ok || !data?.token) throw new Error(data?.error || "no session");
    const fresh = data.created || fromSurvey;
    // Move on before the session lands, so the "already paid" check doesn't skip notifications.
    if (fresh) go("notify");
    const signingIn = (async () => {
      const attempt = await clerkSignIn.create({ strategy: "ticket", ticket: data.token });
      await setActive({ session: attempt.createdSessionId });
    })();
    entering.current = signingIn.catch(() => {});
    await signingIn;
    capture(data.created ? "app_member_created" : "app_member_signed_in", { test });
    // RevenueCat now files this phone's purchase under the account, so renewals and
    // cancellations reach it (lib/app-store.js, the RevenueCat webhook).
    if (!test) await linkPurchaseToAccount(data.userId).catch(() => {});
    if (fresh) await savePrefs(); else finish();
  }

  // After the paywall: someone already signed in to an account goes on to notifications; everyone
  // else is offered an account (optional).
  async function afterPaywall() {
    if (realAccount) { go("notify"); await savePrefs(); } else go("account");
  }

  async function subscribe() {
    capture("app_subscribe_tapped", { trial_days: trialDays });
    if (purchasesReady() && pkg) {
      setBusy(true);
      let ok = false;
      try { ok = await buyPremium(pkg, user?.id); } catch { setNote("The purchase didn’t go through. Try again."); }
      if (ok) {
        capture("app_subscribed", { trial_days: trialDays });
        setBought(true);
        if (realAccount) await attachPurchase().catch(() => {});
        await afterPaywall();
      }
      setBusy(false);
      return;
    }
    if (isTestHost()) { await skipPayment(); return; }
    setNote("Pro opens in the App Store version of the app.");
  }

  function continueFree() {
    capture("app_paywall_skipped");
    afterPaywall();
  }

  // Skip for now on the account screen: in with the hidden account (Pro if they just paid).
  async function skipAccount() {
    capture("app_account_skipped", { bought });
    setBusy(true); setNote("");
    try { await enterApp({ test: !purchasesReady() && isTestHost() }); } catch (err) {
      setNote(bought ? "You’re subscribed, but the app couldn’t open. Tap Restore purchases on the Log in screen." : `Couldn’t open the app (${err?.message || "unknown"}). Try again.`);
    }
    setBusy(false);
  }

  // dev.petespostings.com / localhost only: Pro without Apple's purchase sheet.
  async function skipPayment() {
    unlockForTesting();
    setBought(true);
    await afterPaywall();
  }

  async function restore() {
    if (!purchasesReady()) { setNote("Restoring works in the App Store version of the app."); return; }
    setBusy(true);
    const ok = await restorePremium(user?.id).catch(() => false);
    if (!ok) { setBusy(false); setNote("No Pro subscription found for this Apple ID."); return; }
    capture("app_restored");
    try {
      if (realAccount) { await attachPurchase(); finish(); } else await enterApp({ fromSurvey: step === "paywall" });
    } catch {
      setNote("We found your subscription but couldn’t open the app. Try again.");
    }
    setBusy(false);
  }

  async function finish() {
    await entering.current;
    // The app tour runs once on the jobs screen, the first time someone gets past onboarding.
    try {
      localStorage.removeItem(STORAGE_KEY);
      if (!localStorage.getItem(TOUR_SEEN_KEY)) localStorage.setItem(TOUR_KEY, "pending");
    } catch {}
    router.replace("/jobs"); // in place, no full-page reload flash
  }

  // Wait for the sign-in to load before showing anything: a returning member goes straight to
  // their jobs instead of seeing "Hi!" flash first.
  if (!restored || !isLoaded || (isSignedIn && !busy && (step === "welcome" || step === "login") && !(fromSettings && isAppOnly(user))) || (isSignedIn && paid && step === "paywall")) {
    return <div className="ob ob-navy ob-loading" role="status" aria-label="Loading"><span className="pete-hop" aria-hidden="true" /></div>;
  }

  const back = BACK[step] && (
    <button type="button" className="ob-back" aria-label="Back" onClick={() => go(BACK[step])}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
    </button>
  );
  const bar = (
    <div className="ob-top">
      {back}
      {PROGRESS[step] != null && <div className="ob-progress" role="progressbar" aria-valuenow={PROGRESS[step]} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${PROGRESS[step]}%` }} /></div>}
    </div>
  );
  const ask = (text) => (
    <div className="ob-ask"><Pete size={60} /><p className="ob-bubble">{text}</p></div>
  );

  // Sign in with Apple, or an email and then the 6-digit code it gets (Log in and Create account).
  const AppleLogo = () => <svg width="18" height="20" viewBox="0 0 17 20" fill="currentColor" aria-hidden="true"><path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9C3.6 4.7 2 5.7 1.1 7.3c-1.9 3.2-.5 8 1.3 10.6.9 1.3 1.9 2.7 3.3 2.6 1.3-.1 1.8-.9 3.4-.9 1.6 0 2 .9 3.4.8 1.4 0 2.3-1.3 3.2-2.6 1-1.5 1.4-2.9 1.4-3-.1 0-2.9-1.1-3-4.2zM11.5 3c.7-.9 1.2-2 1.1-3.2-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.1.1 2.3-.6 3-1.5z" /></svg>;
  const authBlock = pending ? (
    <div className="ob-auth">
      <p className="ob-auth-sent">We sent a 6-digit code to <b>{email.trim()}</b>.</p>
      <label className="ob-field-label" htmlFor="ob-code">Code</label>
      <input id="ob-code" className="ob-field ob-field-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456"
        value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} onKeyDown={(e) => { if (e.key === "Enter") checkCode(); }} />
      <button className="ob-btn" disabled={busy} onClick={checkCode}>{busy ? "Checking…" : step === "login" ? "Log in" : "Continue"}</button>
      <p className="ob-auth-row">
        <button type="button" className="ob-link" disabled={busy} onClick={sendCode}>Resend code</button>
        <button type="button" className="ob-link" disabled={busy} onClick={() => { setPending(null); setCode(""); setNote(""); }}>Use a different email</button>
      </p>
    </div>
  ) : (
    <div className="ob-auth">
      {appleSignInReady() && (
        <>
          <button className="ob-btn ob-btn-apple" disabled={busy} onClick={appleSignIn}><AppleLogo />Continue with Apple</button>
          <p className="ob-or">or</p>
        </>
      )}
      <label className="ob-field-label" htmlFor="ob-email">Email</label>
      <input id="ob-email" className="ob-field" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" placeholder="you@school.edu"
        value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sendCode(); }} />
      <button className="ob-btn ob-btn-light" disabled={busy} onClick={sendCode}>{busy ? "Sending…" : "Send me a code"}</button>
    </div>
  );

  if (step === "login") return (
    <main key={step} className="ob ob-navy">
      <div className="ob-top">
        {!proNeedsAccount && (
          <button type="button" className="ob-back" aria-label="Back" onClick={() => { if (fromSettings) router.replace("/jobs"); else { setPending(null); go("welcome"); } }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
        )}
      </div>
      <div className="ob-auth-head">
        <Pete size={58} />
        <h1 className="ob-h1">{proNeedsAccount ? "Save your Pro to an account" : fromSettings ? "Log in or create an account" : "Welcome back"}</h1>
      </div>
      <p className="ob-sub ob-auth-sub">{proNeedsAccount
        ? "Pro lives on your account, so it works on any phone and on petespostings.com. It takes a few seconds, and your picks and saved roles come with you."
        : fromSettings
        ? "Your picks, saved roles and Pro move to the account, so they follow you to a new phone and petespostings.com."
        : "Log in with the account you use in the app or on petespostings.com. Your picks, saved roles and Pro come with you."}</p>
      {authBlock}
      {note && <p className="ob-note" role="status">{note}</p>}
      {!fromSettings && !pending && (
        <div className="ob-auth-foot">
          <button type="button" className="ob-link" disabled={busy} onClick={restore}>Restore a purchase</button>
          <button type="button" className="ob-link" onClick={() => { capture("app_signin_new_here"); go("welcome"); }}>New here? Get started</button>
        </div>
      )}
    </main>
  );

  if (step === "account") return (
    <main key={step} className="ob ob-navy">
      <div className="ob-auth-head">
        <Pete size={58} mood="happy" />
        <h1 className="ob-h1">{bought ? "You’re Pro! Create your account" : "Save your picks"}</h1>
      </div>
      <p className="ob-sub ob-auth-sub">{bought
        ? "Pro lives on your account, so it works on a new phone and on petespostings.com."
        : "Make a free account so nothing is lost if you change phones. Your picks and saved roles work on petespostings.com too."}</p>
      {authBlock}
      {note && <p className="ob-note" role="status">{note}</p>}
      {/* Pro always gets a real account; only free users can skip. */}
      {!pending && !bought && <button type="button" className="ob-link ob-auth-skip" disabled={busy} onClick={skipAccount}>{busy ? "One moment…" : "Skip for now"}</button>}
    </main>
  );

  if (step === "welcome") return (
    <main key={step} className="ob ob-navy">
      <div className="ob-brand"><img src="/logo-mark.svg" alt="" width="22" height="22" /> Pete&rsquo;s Postings</div>
      <div className="ob-hero">
        <p className="ob-say ob-say-long">
          <span className="sr-only">{WELCOME}</span>
          <span aria-hidden="true">{WELCOME.slice(0, typed)}</span>
          {typed < WELCOME.length && <span className="tour-caret" aria-hidden="true" />}
          <span aria-hidden="true" className="tour-rest">{WELCOME.slice(typed)}</span>
        </p>
        <Pete size={170} wave />
      </div>
      <div className="ob-actions">
        <button className="ob-btn" onClick={() => go("area")}>Get started</button>
        <button type="button" className="ob-link" onClick={() => { capture("app_welcome_login"); go("login"); }}>I already have an account</button>
      </div>
    </main>
  );

  if (step === "firms") return (
    <main key={step} className="ob ob-cream">
      {bar}
      {ask("Last one. Which firms should I notify you about?")}
      <button type="button" className="ob-tile ob-tile-big" aria-pressed={answers.banks.length === 0} onClick={() => set({ banks: [] })}>
        <span>All {FIRM_LABEL} firms</span>{answers.banks.length === 0 && <Check />}
      </button>
      <p className="ob-label">Or pick your targets</p>
      <FirmPicker chipClass="ob-chip" searchClass="ob-search" on={(k) => answers.banks.includes(k)} onPick={toggleBank} />
      <div className="ob-actions ob-sticky"><button className="ob-btn" onClick={() => go("match")}>Continue</button></div>
    </main>
  );

  if (step === "area") return (
    <main key={step} className="ob ob-cream">
      {bar}
      {ask("What type of role are you looking for?")}
      <button type="button" className="ob-tile ob-tile-big" aria-pressed={answers.areas.length === 0} onClick={() => set({ areas: [] })}>
        <span>Any type of role</span>{answers.areas.length === 0 && <Check />}
      </button>
      <p className="ob-label">Or pick yours</p>
      <div className="ob-stack">
        {AREAS.map((x) => (
          <button key={x.key} type="button" className="ob-tile" aria-pressed={answers.areas.includes(x.key)} onClick={() => toggleArea(x.key)}>
            <span className="ob-tile-text"><strong>{x.label}</strong></span>
            {answers.areas.includes(x.key) && <Check />}
          </button>
        ))}
      </div>
      <div className="ob-actions"><button className="ob-btn" onClick={() => go("level")}>Continue</button></div>
    </main>
  );

  if (step === "level") return (
    <main key={step} className="ob ob-cream">
      {bar}
      {ask("What level?")}
      <div className="ob-stack">
        {LEVELS.map((l) => (
          <button key={l.key} type="button" className="ob-tile" aria-pressed={answers.levels.includes(l.key)} onClick={() => toggleLevel(l.key)}>
            <span className="ob-tile-text"><strong>{l.label}</strong><small>{l.sub}</small></span>
            {answers.levels.includes(l.key) && <Check />}
          </button>
        ))}
      </div>
      <div className="ob-actions">
        <button className="ob-btn" disabled={!answers.levels.length} onClick={() => go("location")}>Continue</button>
        {!answers.levels.length && <p className="ob-note">Pick at least one.</p>}
      </div>
    </main>
  );

  if (step === "location") return (
    <main key={step} className="ob ob-cream">
      {bar}
      {ask("Where do you want to work?")}
      <div className="ob-chips">
        <button type="button" className="ob-chip ob-chip-big" aria-pressed={!answers.city} onClick={() => set({ city: "" })}>Anywhere</button>
        {ALL_CITIES.map((c) => (
          <button key={c} type="button" className="ob-chip ob-chip-big" aria-pressed={splitCities(answers.city).includes(c)} onClick={() => toggleCity(c)}>{c}</button>
        ))}
      </div>
      <div className="ob-actions ob-sticky"><button className="ob-btn" onClick={() => go("firms")}>Continue</button></div>
    </main>
  );

  if (step === "match") {
    const levels = answers.levels.map((k) => LEVELS.find((l) => l.key === k)?.label).join(" + ");
    const picked = splitCities(answers.city);
    const cities = picked.length === 0 ? "Anywhere" : picked.length <= 2 ? picked.join(" + ") : `${picked.length} cities`;
    const firms = answers.banks.length === 0 ? "all firms" : answers.banks.length === 1 ? ALL_FIRMS[answers.banks[0]]?.name : `${answers.banks.length} firms`;
    return (
      <main key={step} className="ob ob-navy">
        {bar}
        <div className="ob-center">
          <span className="ob-bounce"><Pete size={100} mood="happy" /></span>
          <h1 className="ob-h1">WooHoo! I&rsquo;ve found</h1>
          <p className="ob-count tnum">{matches ? matches.length.toLocaleString() : "…"}</p>
          <h1 className="ob-h1">{matches?.length === 1 ? "role that matches" : "roles that match"}</h1>
          <p className="ob-sub">{levels} · {cities} · {firms}</p>
        </div>
        {matches?.length > 0 && (
          <ul className="ob-preview" aria-label="Your newest matches, locked">
            {matches.slice(0, 3).map((j) => (
              <li key={j.link}>
                <BankLogo bankKey={j.bankKey} bank={j.bank} size={34} />
                <span className="ob-preview-text"><span className="ob-redact" aria-hidden="true" /><small>{j.bank} · {(j.location || "").split(/[;,]/)[0]}</small></span>
                <span className="ob-preview-time">{ago(postedAt(j))}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="ob-actions"><button className="ob-btn" onClick={() => go("timing")}>See my roles</button></div>
      </main>
    );
  }

  // Why speed matters, between the match count and the paywall.
  if (step === "timing") return (
    <main key={step} className="ob ob-navy">
      {bar}
      <div className="ob-mid">
        <div className="ob-center">
          <p className="ob-kicker">Timing is everything</p>
          <h1 className="ob-h1">Early applicants land <span className="ob-hl">2.3x</span> more interviews</h1>
          <div className="ob-bars" role="img" aria-label="Applying in the first few hours: 2.3 times the interviews of applying 2 days later">
            <div className="ob-bar-col"><b className="tnum">2.3x</b><span className="ob-bar ob-bar-win" /><small>First few hours</small></div>
            <div className="ob-bar-col"><span className="ob-bar ob-bar-late" /><small>2 days later</small></div>
          </div>
        </div>
        <div className="ob-ask"><Pete size={60} /><p className="ob-bubble">That&rsquo;s why I tell you the second a job goes live.</p></div>
      </div>
      <div className="ob-actions"><button className="ob-btn" onClick={() => go("paywall")}>Let&rsquo;s go</button></div>
    </main>
  );

  // Free vs Pro side by side. The X and "Continue with free" carry on without paying.
  if (step === "paywall") {
    const tick = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Included"><path d="M5 12l5 5L19 7" /></svg>;
    const priceStr = pkg?.product?.priceString || `$${price}`;
    return (
      <main key={step} className="ob ob-cream">
        <div className="ob-top">
          <button type="button" className="ob-back" aria-label="Close and continue with free" disabled={busy} onClick={continueFree}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="ob-mid">
          <div className="ob-pay-head"><Pete size={56} mood="lock" /><h1 className="ob-h1">Land more interviews</h1></div>
          <p className="ob-pay-proof">Apply before your competition. Here&rsquo;s how:</p>
          <table className="ob-cmp">
            <thead><tr><th scope="col"><span className="sr-only">Feature</span></th><th scope="col">Free</th><th scope="col" className="ob-cmp-pro">Pro</th></tr></thead>
            <tbody>
              <tr><th scope="row">Every open role at {FIRM_LABEL} firms</th><td>{tick}</td><td className="ob-cmp-pro">{tick}</td></tr>
              <tr><th scope="row">Roles posted in the last 48 hours</th><td>Locked</td><td className="ob-cmp-pro">{tick}</td></tr>
              <tr><th scope="row">A push the second a role goes live</th><td>Daily</td><td className="ob-cmp-pro">{tick}</td></tr>
              <tr><th scope="row">Tracked from bank career sites, not a third party</th><td>{tick}</td><td className="ob-cmp-pro">{tick}</td></tr>
            </tbody>
          </table>
          <div className="ob-plan">
            <span><strong>{trialDays ? `${trialDays} days free` : "Pro"}</strong><small>{trialDays ? "Then billed monthly" : "Billed monthly"}</small></span>
            <b className="tnum">{priceStr}<small>/mo</small></b>
          </div>
        </div>
        <div className="ob-actions">
          <button className="ob-btn" disabled={busy} onClick={subscribe}>{trialDays ? `Try ${trialDays} days free` : "Start landing interviews"}</button>
          {note && <p className="ob-note" role="status">{note}</p>}
          <button type="button" className="ob-link ob-link-dark" disabled={busy} onClick={continueFree}>Continue with free</button>
          <p className="ob-fine">{trialDays
            ? `Free for ${trialDays} days, then ${priceStr}/month, charged to your Apple ID. Cancel in Settings before the trial ends and you won’t be charged.`
            : `${priceStr}/month, charged to your Apple ID. Renews monthly until you cancel in Settings.`}</p>
          <p className="ob-legal">
            <button type="button" className="ob-link ob-link-quiet" disabled={busy} onClick={restore}>Restore purchases</button>
            <a href="/terms">Terms</a><a href="/privacy">Privacy</a>
          </p>
          {/* dev.petespostings.com / localhost only (never the live site the App Store app uses):
              skip Apple's purchase sheet, which needs a sandbox Apple account on a test install. */}
          {isTestHost() && (
            <button type="button" className="ob-link ob-link-quiet" disabled={busy} onClick={skipPayment}>
              Skip payment (test build only)
            </button>
          )}
        </div>
      </main>
    );
  }

  // notify: Pro gets a push for every new role; free gets one summary a day.
  const pro = bought || paid;
  return (
    <main key={step} className="ob ob-navy">
      <div className="ob-center ob-center-top">
        <h1 className="ob-h1">{pro ? <>You&rsquo;re in! The second a role posts, you&rsquo;ll know</> : <>You&rsquo;re in! Want a daily summary?</>}</h1>
        <p className="ob-sub">{pro
          ? "Turn on notifications so you hear about new roles before other job platforms do."
          : "Once a day, Pete tells you how many new roles matched your picks."}</p>
      </div>
      <div className="ob-push" aria-hidden="true">
        {pro ? (
          <>
            <div><img src="/logo-mark.svg" alt="" width="22" height="22" /><p><b>Pete&rsquo;s Postings <i>now</i></b>Goldman Sachs just posted: 2027 Investment Banking Summer Analyst. Apply →</p></div>
            <div><img src="/logo-mark.svg" alt="" width="22" height="22" /><p><b>Pete&rsquo;s Postings <i>4m ago</i></b>Morgan Stanley just posted: 2027 Sales &amp; Trading Summer Analyst. Apply →</p></div>
          </>
        ) : (
          <div><img src="/logo-mark.svg" alt="" width="22" height="22" /><p><b>Pete&rsquo;s Postings <i>8:00 AM</i></b>14 new roles matched your picks yesterday, including 3 at Goldman Sachs. Tap to see them.</p></div>
        )}
      </div>
      <div className="ob-actions">
        <button className="ob-btn" disabled={busy} onClick={async () => {
          capture("app_notifications_tapped", { pro });
          setBusy(true);
          await entering.current;
          const on = await enablePush();
          capture(on ? "app_notifications_on" : "app_notifications_declined", { pro });
          finish();
        }}>{pro ? "Turn on alerts" : "Turn on daily summary"}</button>
        <button className="ob-btn ob-btn-text" disabled={busy} onClick={finish}>Not now</button>
      </div>
    </main>
  );
}
