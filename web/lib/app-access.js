// The iPhone app (ios-app/) has a hard paywall: only paying accounts get past onboarding.
// A Premium subscription bought on the website counts too. The website itself never uses this.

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

// Nobody uses the app without an account: signed out always means locked, test unlock included.
export function hasAppAccess(user) {
  if (!user) return false;
  if (user.publicMetadata?.subscribed === true) return true;
  if (!isTestHost()) return false;
  try { return localStorage.getItem(TEST_KEY) === "1"; } catch { return false; }
}

// Pages a locked app user may still open: the onboarding itself and the policies it links to.
export const APP_OPEN_PATHS = ["/onboarding", "/terms", "/privacy"];

// Website-only pages (landing pages, the website sign-up and text-alert setup, pricing): the app
// sends paying users to their jobs instead. Alerts in the app are push notifications, set in the
// Alerts tab.
export const APP_WEB_ONLY_PATHS = ["/", "/start", "/alerts", "/edge", "/welcome", "/pricing", "/about"];
