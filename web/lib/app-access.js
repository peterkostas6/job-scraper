// The iPhone app (ios-app/) is free to use with an account (a hidden one made on the phone if
// they skip signing up). Pro, bought in the app or on the website, unlocks the last 48 hours and
// instant push alerts. The website itself never uses this.

// The iPhone app's App Store listing (live since 2026-12-17).
export const APP_STORE_ID = "6838888333";
export const APP_STORE_URL = `https://apps.apple.com/us/app/petes-postings/id${APP_STORE_ID}`;

// Force update: app versions older than this get a full-screen "Update Pete's Postings" page.
// null = off. Only set it once that version is live on the App Store (people must be able to get it).
export const MIN_APP_VERSION = "1.0.1";

// The app's version from its user agent ("PetesPostingsApp/1.0.1"); builds before 1.0.1 all say "1.0".
export function appVersion() {
  const m = typeof navigator !== "undefined" && navigator.userAgent.match(/PetesPostingsApp\/([\d.]+)/);
  return m ? m[1] : null;
}
const olderThan = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); }
  return false;
};
export const needsAppUpdate = () => Boolean(MIN_APP_VERSION && appVersion() && olderThan(appVersion(), MIN_APP_VERSION));

// App 1.0.2+ lets the page set the native tab bar's tabs (NativeTabs setTabs), which the Pro / New
// tab needs. Older builds keep their fixed tabs: Jobs, My Preferences, Saved, Request, Settings.
export const appSetsTabs = () => Boolean(appVersion() && !olderThan(appVersion(), "1.0.2"));

export const isApp = () => typeof navigator !== "undefined" && /PetesPostingsApp/.test(navigator.userAgent);

// Until Apple in-app purchase is connected, Subscribe on the dev site and localhost unlocks the
// app on this phone only, so the flow can be tested end to end. Never on petespostings.com.
export const isTestHost = () => {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "dev.petespostings.com" || h.endsWith(".vercel.app");
};
const TEST_KEY = "pp_test_premium";
export const unlockForTesting = () => { try { localStorage.setItem(TEST_KEY, "1"); } catch {} };

// Pro in the app: a paid account (App Store or website), or the dev-only test unlock.
export function isAppPro(user) {
  if (!user) return false;
  if (user.publicMetadata?.subscribed === true) return true;
  if (!isTestHost()) return false;
  try { return localStorage.getItem(TEST_KEY) === "1"; } catch { return false; }
}

// Pages someone without an account may open in the app: the onboarding and the policies it links to.
export const APP_OPEN_PATHS = ["/onboarding", "/terms", "/privacy"];

// Website-only pages (landing pages, the website sign-up and text-alert setup, pricing): the app
// sends paying users to their jobs instead. Alerts in the app are push notifications, set in the
// Alerts tab.
export const APP_WEB_ONLY_PATHS = ["/", "/start", "/alerts", "/edge", "/welcome", "/pricing", "/about"];
