// Moving a hidden app-only account (someone who skipped signing up in the iPhone app) into the
// real account they then make or log in to. The app gets a short-lived signed code while still
// signed in to the hidden account (app/api/app/merge-code), signs in to the real one, then hands
// the code back (app/api/app/merge), so only the person holding that phone can move its things.
import crypto from "crypto";

const secret = () => process.env.UNSUBSCRIBE_SECRET || process.env.CRON_SECRET || "";
const sign = (body) => crypto.createHmac("sha256", secret()).update(`merge:${body}`).digest("base64url");
const TTL_MS = 30 * 60 * 1000;

export function mergeCode(userId, now = Date.now()) {
  const body = `${userId}.${now + TTL_MS}`;
  return `${body}.${sign(body)}`;
}

// The hidden account's user id, or null if the code isn't ours or has expired.
export function mergeCodeUserId(code, now = Date.now()) {
  const parts = String(code || "").split(".");
  if (parts.length !== 3) return null;
  const [userId, exp, sig] = parts;
  const a = Buffer.from(sign(`${userId}.${exp}`)), b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!(Number(exp) > now) || !userId.startsWith("user_")) return null;
  return userId;
}
