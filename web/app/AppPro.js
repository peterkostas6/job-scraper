"use client";

// Pro in the iPhone app: buying it (Apple in-app purchase through RevenueCat, with the free trial
// when Apple offers one), the Pro tab free users see, and the sheet a locked role opens.
import { useEffect, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { purchasesReady, getPremiumPackage, buyPremium, restorePremium, linkPurchaseToAccount, freeTrialDays } from "@/lib/native";
import { isTestHost, unlockForTesting } from "@/lib/app-access";
import { PLANS } from "@/lib/plans";
import { capture } from "@/lib/analytics";
import BankLogo from "@/lib/bank-logo";

const HOUR = 3600 * 1000;
const postedAt = (j) => Date.parse(j.postedDate) || j.detectedAt || 0;
const hoursAgo = (j) => Math.max(1, Math.round((Date.now() - postedAt(j)) / HOUR));
const agoText = (j) => { const h = hoursAgo(j); return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`; };

// onPro runs once Pro is active (the page re-reads the account).
export function useAppPurchase(onPro) {
  const { user } = useUser();
  const [pkg, setPkg] = useState(null);
  const [trialDays, setTrialDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!purchasesReady()) return;
    getPremiumPackage(user?.id).then(async (p) => { setPkg(p); setTrialDays(await freeTrialDays(p)); }).catch(() => {});
  }, [user?.id]);
  const price = pkg?.product?.priceString || `$${PLANS.monthly.price.toFixed(2)}`;

  async function done() {
    if (user) { await linkPurchaseToAccount(user.id).catch(() => {}); await user.reload().catch(() => {}); }
    onPro?.();
  }

  async function buy(where) {
    capture("app_pro_buy_tapped", { where, trial_days: trialDays });
    setNote("");
    if (!purchasesReady() || !pkg) {
      // dev.petespostings.com / localhost: no Apple sheet on a test install.
      if (isTestHost()) { unlockForTesting(); onPro?.(); return true; }
      setNote("Pro opens in the App Store version of the app.");
      return false;
    }
    setBusy(true);
    try {
      const ok = await buyPremium(pkg, user?.id);
      if (ok) { capture("app_subscribed", { where, trial_days: trialDays }); await done(); }
      return ok;
    } catch {
      setNote("The purchase didn’t go through. Try again.");
      return false;
    } finally { setBusy(false); }
  }

  async function restore() {
    if (!purchasesReady()) { setNote("Restoring works in the App Store version of the app."); return false; }
    setBusy(true); setNote("");
    const ok = await restorePremium(user?.id).catch(() => false);
    if (ok) { capture("app_restored"); await done(); } else setNote("No Pro subscription found for this Apple ID.");
    setBusy(false);
    return ok;
  }

  const cta = trialDays ? `Try Pro free for ${trialDays} days` : `Get Pro · ${price}/mo`;
  const fine = trialDays
    ? `Free for ${trialDays} days, then ${price}/month, charged to your Apple ID. Cancel anytime in Settings before the trial ends and you won’t be charged.`
    : `${price}/month, charged to your Apple ID. Renews monthly until you cancel in Settings.`;
  return { pkg, trialDays, price, busy, note, buy, restore, cta, fine };
}

const Bolt = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z" /></svg>;
const Clock = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;

// The Pro tab for free users (/recent in the app): how many roles went live in the last 48 hours,
// a few of them with the title held back, what Pro adds, and the button.
export function AppProTab({ recent, onPro }) {
  const p = useAppPurchase(onPro);
  useEffect(() => { capture("paywall_viewed", { where: "app_pro_tab", new_roles: recent.length }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <main className="apro">
      <h1 className="apro-h">
        {recent.length > 0
          ? <><span>{recent.length.toLocaleString()} {recent.length === 1 ? "role" : "roles"}</span> went live in the last 48 hours</>
          : <>Roles from the last 48 hours</>}
      </h1>
      <p className="apro-sub">Free shows them once they&rsquo;re two days old. Pro shows them now.</p>
      {recent.length > 0 && (
        <ul className="apro-list" aria-label="Newest roles, titles locked">
          {recent.slice(0, 3).map((j) => (
            <li key={j.link}>
              <BankLogo bankKey={j.bankKey} bank={j.bank} size={36} />
              <span className="apro-text"><span className="apro-redact" aria-hidden="true" /><small>{j.bank}{j.location ? ` · ${(j.location || "").split(/[;,]/)[0]}` : ""}</small></span>
              <span className="apro-age tnum">{agoText(j)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="apro-perks">
        <div><span className="apro-ic"><Bolt /></span><span><b>A push the second a role posts</b><small>At the firms you picked, while applications are still being read.</small></span></div>
        <div><span className="apro-ic"><Clock /></span><span><b>The 48-hour feed</b><small>Every new role, newest first, the day it goes live.</small></span></div>
      </div>
      <div className="apro-actions">
        <button className="ob-btn" disabled={p.busy} onClick={() => p.buy("pro_tab")}>{p.busy ? "One moment…" : p.cta}</button>
        {p.note && <p className="apro-note" role="status">{p.note}</p>}
        <p className="apro-fine">{p.fine}</p>
        <p className="apro-legal">
          <button type="button" onClick={p.restore} disabled={p.busy}>Restore purchases</button>
          <a href="/terms">Terms</a><a href="/privacy">Privacy</a>
        </p>
      </div>
    </main>
  );
}

// The sheet a locked role (or any Pro-only control) opens. job: the role tapped, if any.
export function AppUpgradeSheet({ job, onClose, onPro, where }) {
  const p = useAppPurchase(() => { onPro?.(); onClose(); });
  useEffect(() => { capture("paywall_viewed", { where: `app_sheet_${where}`, bank: job?.bank || null }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const h = job ? hoursAgo(job) : 0;
  const left = Math.max(1, 48 - h);
  return (
    <div className="acct-wrap" role="dialog" aria-modal="true" aria-label="Get Pro">
      <button className="acct-shade" aria-label="Close" onClick={onClose} />
      <div className="acct apro-sheet">
        <span className="acct-grip" aria-hidden="true" />
        {job ? (
          <>
            <div className="apro-one">
              <BankLogo bankKey={job.bankKey} bank={job.bank} size={36} />
              <span className="apro-text"><span className="apro-redact" aria-hidden="true" /><small>{job.bank}{job.location ? ` · ${(job.location || "").split(/[;,]/)[0]}` : ""}</small></span>
              <span className="apro-age tnum">{agoText(job)}</span>
            </div>
            <h2 className="apro-sheet-h">{job.bank} posted this {h < 24 ? `${h} ${h === 1 ? "hour" : "hours"}` : `${Math.round(h / 24)} days`} ago</h2>
            <p className="apro-sheet-sub">Pro members can apply right now. On free, it unlocks in {left} {left === 1 ? "hour" : "hours"}.</p>
          </>
        ) : (
          <>
            <h2 className="apro-sheet-h">See roles the day they post</h2>
            <p className="apro-sheet-sub">Pro shows you the last 48 hours and sends a push the second a role at your firms goes live.</p>
          </>
        )}
        <button className="ob-btn" disabled={p.busy} onClick={() => p.buy(where)}>{p.busy ? "One moment…" : p.cta}</button>
        <button className="apro-not-now" onClick={onClose}>Not now</button>
        {p.note && <p className="apro-note" role="status">{p.note}</p>}
        <p className="apro-fine">{p.fine}</p>
      </div>
    </div>
  );
}
