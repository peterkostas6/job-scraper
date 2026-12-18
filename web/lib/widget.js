// iPhone widgets (ios-app/ios/App/PetesWidget) can't use the app's sign-in, so the app hands them
// a signed key: "<userId>.<signature>". It only unlocks that user's widget feed (/api/app/widget).
import crypto from "crypto";

const secret = () => process.env.UNSUBSCRIBE_SECRET || process.env.CRON_SECRET || "";
const sign = (userId) => crypto.createHmac("sha256", secret()).update(`widget:${userId}`).digest("base64url");

export const widgetToken = (userId) => `${userId}.${sign(userId)}`;

// The user id the key belongs to, or null if it isn't one we signed.
export function widgetUserId(token) {
  const i = String(token || "").lastIndexOf(".");
  if (i < 1) return null;
  const userId = token.slice(0, i);
  const a = Buffer.from(sign(userId)), b = Buffer.from(token.slice(i + 1));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? userId : null;
}
