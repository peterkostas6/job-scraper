// POST /api/app/merge { code }: after logging in (or signing up) from a hidden app-only account,
// moves that account's things here, then deletes it:
//   - Pro bought in the app (and the phone's RevenueCat id, so renewals still find it)
//   - saved roles, alerted/viewed/applied marks, firm requests
//   - preferences, when this account has none yet (a brand-new one); otherwise just its iPhones
import { auth, clerkClient } from "@clerk/nextjs/server";
import { sql } from "@vercel/postgres";
import { isAppOnly } from "@/lib/app-user";
import { mergeCodeUserId } from "@/lib/account-merge";
import { ensureJobStatusTable } from "@/lib/job-status";
import { captureServer } from "@/lib/posthog-server";

export const dynamic = "force-dynamic";

const hasPrefs = (n) => Boolean(n && (n.banks || n.levels || n.categories || n.location));

export async function POST(req) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { code } = await req.json().catch(() => ({}));
  const fromId = mergeCodeUserId(code);
  if (!fromId) return Response.json({ error: "That link has expired" }, { status: 400 });
  if (fromId === userId) return Response.json({ merged: false });

  const clerk = await clerkClient();
  const from = await clerk.users.getUser(fromId).catch(() => null);
  if (!from) return Response.json({ merged: false }); // already moved
  if (!isAppOnly(from)) return Response.json({ error: "Not an app-only account" }, { status: 400 });
  const to = await clerk.users.getUser(userId);

  // Saved roles: both lists, no repeats.
  const toSaved = to.unsafeMetadata?.savedJobs || [];
  const seen = new Set(toSaved.map((j) => j?.link));
  const savedJobs = [...toSaved, ...(from.unsafeMetadata?.savedJobs || []).filter((j) => j?.link && !seen.has(j.link))];

  // Preferences: the hidden account's if this one has none; its iPhones either way.
  const fromN = from.unsafeMetadata?.notifications || {};
  const toN = to.unsafeMetadata?.notifications || {};
  const pushTokens = [...new Set([...(fromN.pushTokens || []), ...(toN.pushTokens || [])])].slice(0, 5);
  const notifications = hasPrefs(toN)
    ? { ...toN, pushTokens, pushEnabled: Boolean(toN.pushEnabled || fromN.pushEnabled) && pushTokens.length > 0 }
    : { ...fromN, ...(toN.enabled !== undefined && { enabled: toN.enabled }), pushTokens };

  const pro = from.publicMetadata?.appStoreActive === true;
  const externalId = !to.externalId && from.externalId ? from.externalId : null;

  try {
    await ensureJobStatusTable();
    await sql`INSERT INTO user_job_status (user_id, link, alerted_at, alerted_via, viewed_at, applied_at)
      SELECT ${userId}, link, alerted_at, alerted_via, viewed_at, applied_at FROM user_job_status WHERE user_id = ${fromId}
      ON CONFLICT (user_id, link) DO NOTHING`;
    await sql`DELETE FROM user_job_status WHERE user_id = ${fromId}`;
    await sql`UPDATE company_requests SET user_id = ${userId} WHERE user_id = ${fromId}`.catch(() => {});
  } catch (err) {
    console.error("merge: job status:", err?.message || err);
  }

  // The hidden account goes first: its RevenueCat id (externalId) can only be on one account.
  await clerk.users.deleteUser(fromId);
  await clerk.users.updateUser(userId, {
    ...(externalId && { externalId }),
    unsafeMetadata: { ...to.unsafeMetadata, savedJobs, notifications },
  });
  if (pro) await clerk.users.updateUserMetadata(userId, { publicMetadata: { appStoreActive: true, subscribed: true } });
  await captureServer(userId, "app_account_merged", { from: fromId, pro, saved: savedJobs.length });
  return Response.json({ merged: true, pro });
}
