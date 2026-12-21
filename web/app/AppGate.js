"use client";

// The iPhone app's gate: inside the app, anyone without an account (free or Pro) is sent to the
// onboarding, or to Log in if this phone has had an account. Does nothing on the website.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { isAppOnly } from "@/lib/app-user";
import { isApp, isAppPro, appSetsTabs, APP_OPEN_PATHS, APP_WEB_ONLY_PATHS, needsAppUpdate, APP_STORE_URL } from "@/lib/app-access";
import { onPushTap, nativeTabs, requestReview, clearIconBadge } from "@/lib/native";
import AppTour from "./AppTour";

const REVIEW_PENDING = "pp_review_pending";
const REVIEW_ASKED_AT = "pp_review_asked_at";

// Drives the app's native tab bar from the page: shows it on screens that have the site's
// .tabbar (hidden in the app), keeps its selected tab in step, and turns native taps into clicks
// on the matching site tab, so each tab keeps doing exactly what it does on the website.
// Resolves once the page has stopped changing for `quiet` ms (data loaded, list drawn), or after
// `max` ms, so a fade only ever reveals the finished screen, never an empty card mid-load.
function whenSettled(quiet = 180, max = 2500) {
  return new Promise((resolve) => {
    let timer = setTimeout(done, quiet);
    const hard = setTimeout(done, max);
    const mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, quiet); });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    function done() {
      if (document.querySelector(".spinner") && Date.now() - start < max) { timer = setTimeout(done, quiet); return; }
      mo.disconnect(); clearTimeout(timer); clearTimeout(hard); resolve();
    }
    const start = Date.now();
  });
}

const SHEETS = ".alx-wrap, .acct-wrap, .mfs-wrap, .modal-overlay, .cl-modalBackdrop, .app-splash";

// Duolingo-strength buzzes (Pete): a firm one on every button or link, a light tap on switches
// and chips, and the strongest thump on the big coral buttons. Only real taps (not the clicks the
// native tab bar sends, which buzz on their own). strong: app 1.0.1+ makes it a heavy thump;
// older builds ignore it and give their firmest (medium).
function buzz(e) {
  if (!e.isTrusted) return;
  const el = e.target.closest?.('button, a[href], [role="switch"], [role="button"], input[type="checkbox"], input[type="radio"], label');
  if (!el || el.disabled) return;
  // Onboarding answer tiles are choices, but they get a firm tap like Duolingo's answers.
  const chip = el.matches('[role="switch"], [aria-pressed], input[type="checkbox"], input[type="radio"], label') && !el.matches(".ob-tile");
  const big = el.matches(".ob-btn, .alx-save, .tour-next, .nav-upgrade");
  nativeTabs.call("haptic", chip ? { style: "light" } : { style: "medium", strong: big }).catch(() => {});
}

function NativeTabBridge() {
  useEffect(() => {
    if (!isApp()) return;
    const html = document.documentElement;
    let ready = false, off = () => {}, raf = 0;
    const last = { vis: null, idx: null, spec: null };
    const sync = () => {
      if (!ready) return;
      const bar = document.querySelector(".tabbar");
      // Like any iPhone app, the tab bar steps aside while a sheet is up (it would cover the
      // sheet's buttons): alerts, account, filters, pop-ups, and Clerk's sign-in/profile.
      const vis = Boolean(bar) && !document.querySelector(SHEETS);
      if (vis !== last.vis) {
        last.vis = vis;
        // Tapping a sheet's tab (Preferences, Settings) lights it up on the bar; once the sheet
        // closes, light the page's own tab (Jobs or Saved) again.
        last.idx = null;
        nativeTabs.call("setVisible", { visible: vis }).then((r) => { if (vis && r?.height) html.style.setProperty("--tabbar-h", `${r.height}px`); }).catch(() => {});
      }
      // 1.0.2+: the page's tabs (their data-nt/ni/nis/accent attributes) become the native tabs.
      if (bar && appSetsTabs()) {
        const items = [...bar.children].map((t) => ({ title: t.dataset.nt || "", icon: t.dataset.ni || "circle", selectedIcon: t.dataset.nis || t.dataset.ni || "circle", accent: t.dataset.accent === "1" }));
        const spec = JSON.stringify(items);
        if (spec !== last.spec) { last.spec = spec; last.idx = null; nativeTabs.call("setTabs", { items }).catch(() => {}); }
      }
      if (!vis || html.classList.contains("tour-on")) return;
      const idx = [...bar.children].findIndex((t) => t.classList.contains("is-on"));
      if (idx !== last.idx) { last.idx = idx; nativeTabs.call("select", { index: idx }).catch(() => {}); }
    };
    nativeTabs.call("select", { index: -1 }).then(() => {
      ready = true;
      html.classList.add("native-tabs");
      off = nativeTabs.onTap((i) => {
        const tab = document.querySelectorAll(".tabbar > *")[i];
        if (!tab) return;
        // Jobs and Saved switch the page: fade it out, switch, fade the new one in.
        // Alerts, Request and Settings open sheets (data-sheet), which slide up on their own.
        if (tab.hasAttribute("data-sheet") || tab.classList.contains("is-on")) { tab.click(); return; }
        html.classList.remove("tab-in");
        html.classList.add("tab-out");
        setTimeout(() => {
          tab.click();
          window.scrollTo(0, 0);
          // Fade back in only once the new page has finished drawing.
          whenSettled().then(() => {
            html.classList.remove("tab-out");
            html.classList.add("tab-in");
            setTimeout(() => html.classList.remove("tab-in"), 400);
          });
        }, 160);
      });
      document.addEventListener("click", buzz, true);
      sync();
    }).catch(() => {});
    const mo = new MutationObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(sync); });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    return () => { off(); mo.disconnect(); cancelAnimationFrame(raf); document.removeEventListener("click", buzz, true); };
  }, []);
  return null;
}

// The app's launch screen: Pete hopping on navy for at least ~1.5 s and until nothing is still
// loading (max 7 s), then the whole screen fades in. It shows again on the way out of sign-in /
// onboarding into the app (AppGate remounts it), so Jobs never appears half-loaded. Rendered for everyone but only visible in
// the app (CSS keys on .in-app, set before first paint); the website removes it on mount.
function AppSplash() {
  const [phase, setPhase] = useState("on"); // on -> out (fading) -> done
  useEffect(() => {
    if (!isApp()) { setPhase("done"); return; }
    const start = Date.now();
    const t = setInterval(() => {
      const waited = Date.now() - start;
      const busy = document.querySelector(".spinner, .ob-loading");
      if ((waited > 1500 && !busy) || waited > 7000) {
        clearInterval(t);
        whenSettled(200, 2000).then(() => {
          setPhase("out");
          setTimeout(() => setPhase("done"), 600);
        });
      }
    }, 100);
    return () => clearInterval(t);
  }, []);
  if (phase === "done") return null;
  return <div className={`app-splash${phase === "out" ? " is-out" : ""}`} aria-hidden="true"><span className="pete-hop" /></div>;
}

export default function AppGate() {
  const pathname = usePathname();
  // Leaving onboarding (signed in, paid) for the app: run the loading screen again, before paint.
  const [splashRun, setSplashRun] = useState(0);
  const prevPath = useRef(pathname);
  useLayoutEffect(() => {
    if (isApp() && prevPath.current?.startsWith("/onboarding") && !pathname.startsWith("/onboarding")) setSplashRun((n) => n + 1);
    prevPath.current = pathname;
  }, [pathname]);
  const { isLoaded, user } = useUser();

  useEffect(() => {
    if (!isLoaded || !isApp()) return;
    if (APP_OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return;
    // Local design preview only (localhost + a flag set by hand): look at app screens signed out.
    try { if (window.location.hostname === "localhost" && localStorage.getItem("pp_dev_preview") === "1") return; } catch {}
    // Remember this phone has had an account, so signing out (or a lapsed session) lands on the
    // sign-in screen rather than the new-user welcome.
    if (user) { try { localStorage.setItem("pp_had_account", "1"); } catch {} }
    let hadAccount = false;
    try { hadAccount = localStorage.getItem("pp_had_account") === "1"; } catch {}
    if (!user) window.location.replace(hadAccount ? "/onboarding?step=login" : "/onboarding");
    // Pro always has a real account (Pete): someone paying on a hidden app-only account (they
    // subscribed before accounts were asked for, or restored a purchase) saves it to one first.
    else if (isAppOnly(user) && user.publicMetadata?.subscribed === true) window.location.replace("/onboarding?step=login&from=pro");
    else if (APP_WEB_ONLY_PATHS.includes(pathname)) window.location.replace("/jobs");
  }, [isLoaded, user, pathname]);

  // Home and Lock Screen widgets: give them this account's widget key (or clear it on sign-out).
  // Widgets show the newest roles, so they're Pro only.
  // App builds before 1.0.1 have no widgets, so the native call just fails quietly there.
  useEffect(() => {
    if (!isLoaded) return;
    if (!user || !isAppPro(user)) { nativeTabs.call("setWidgetToken", { token: "" }).catch(() => {}); return; }
    fetch("/api/app/widget-token").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d?.token) nativeTabs.call("setWidgetToken", { token: d.token, base: window.location.origin }).catch(() => {});
    }).catch(() => {});
  }, [isLoaded, user?.id, user?.publicMetadata?.subscribed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opening the app clears the red number on its icon, here and on the server's count. Builds
  // without clearBadge reject, so the server never starts badging them.
  useEffect(() => {
    if (!isLoaded || !user) return;
    const clear = () => {
      if (document.visibilityState !== "visible") return;
      clearIconBadge().then(() => fetch("/api/app/badge", { method: "POST" })).catch(() => {});
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, [isLoaded, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tapping a job notification opens that role, and marks that we should ask for a rating.
  useEffect(() => onPushTap((url) => {
    try { localStorage.setItem(REVIEW_PENDING, "1"); } catch {}
    window.location.href = url;
  }), []);

  // Rating prompt: after someone opens a role from a notification. The role usually opens in
  // Safari, so ask once they're back in the app and have been here a few seconds. Our own cap
  // (one ask per 60 days) sits on top of Apple's (3 a year).
  useEffect(() => {
    let timer;
    const tryAsk = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      let pending = false, last = 0;
      try { pending = localStorage.getItem(REVIEW_PENDING) === "1"; last = Number(localStorage.getItem(REVIEW_ASKED_AT)) || 0; } catch {}
      if (!pending) return;
      timer = setTimeout(() => {
        if (document.visibilityState !== "visible") return;
        try { localStorage.removeItem(REVIEW_PENDING); } catch {}
        if (Date.now() - last < 60 * 86400000) return;
        try { localStorage.setItem(REVIEW_ASKED_AT, String(Date.now())); } catch {}
        requestReview();
      }, 3000);
    };
    tryAsk();
    document.addEventListener("visibilitychange", tryAsk);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", tryAsk); };
  }, []);

  // Too old an app version (MIN_APP_VERSION in lib/app-access.js): nothing but the update page.
  const [mustUpdate, setMustUpdate] = useState(false);
  useEffect(() => setMustUpdate(needsAppUpdate()), []);
  if (mustUpdate) return (
    <div className="app-update" role="dialog" aria-modal="true" aria-labelledby="app-update-h">
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true"><rect x="8" y="12.5" width="48" height="9" rx="3" fill="#FF6B5B" /><rect x="8" y="27.5" width="38" height="9" rx="3" fill="#F4EDE0" /><rect x="8" y="42.5" width="26" height="9" rx="3" fill="#F4EDE0" opacity=".4" /></svg>
      <h1 id="app-update-h">Time to update</h1>
      <p>This version of Pete&rsquo;s Postings is out of date. Update to keep getting alerts the second roles post.</p>
      <a className="app-update-btn" href={APP_STORE_URL}>Update on the App Store</a>
    </div>
  );

  // The first-time tour (flag set at the end of onboarding) runs on the jobs screen.
  return (
    <>
      <AppSplash key={splashRun} />
      <NativeTabBridge />
      {isLoaded && pathname === "/jobs" && <AppTour />}
    </>
  );
}
