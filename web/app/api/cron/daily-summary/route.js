// GET /api/cron/daily-summary: once a day (8am New York in winter, 9am in summer). Free accounts
// with iPhone notifications on get one push: how many new roles from the last 24 hours matched
// their preferences, and where most of them are. It opens the Pro tab, where those roles sit with
// their titles locked. Pro accounts get a push for every role instead (lib/notif-send.js), so
// they're skipped. ?dry=1 lists who would get what without sending.
import { clerkClient } from "@clerk/nextjs/server";
import { sql } from "@vercel/postgres";
import { isAnalystOrIntern, isListedRole } from "@/lib/notif-helpers";
import { jobLevel, levelsFromPrefs } from "@/lib/levels";
import { locationMatches } from "@/lib/alert-options";
import { ALL_FIRMS } from "@/lib/firms";
import { sendPush, apnsConfigured } from "@/lib/apns";
import { logNotification } from "@/lib/notif-send";
import { captureServer } from "@/lib/posthog-server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The same matching the instant alerts use (app/api/cron/notify).
function matches(job, prefs, levels, location) {
  if ((prefs.banks || []).length > 0 && !prefs.banks.includes(job.bankKey)) return false;
  if ((prefs.categories || []).length > 0 && !prefs.categories.includes(job.category)) return false;
  if (!levels.includes(jobLevel(job.title))) return false;
  if (!isAnalystOrIntern(job.title) && !(job.postedDate && Date.now() - Date.parse(job.postedDate) < 48 * 3600 * 1000)) return false;
  return locationMatches(job.location, location);
}

function summaryMessage(jobs) {
  const n = jobs.length;
  const byBank = {};
  for (const j of jobs) byBank[j.bank] = (byBank[j.bank] || 0) + 1;
  const [topBank, topN] = Object.entries(byBank).sort((a, b) => b[1] - a[1])[0] || [];
  const roles = n === 1 ? "1 new role" : `${n} new roles`;
  const where = n === 1 ? ` at ${topBank}` : topN > 1 ? `, including ${topN} at ${topBank}` : "";
  return {
    title: "Your daily summary",
    body: `${roles} matched your picks in the last day${where}. Tap to see ${n === 1 ? "it" : "them"}.`,
    threadId: "daily-summary",
  };
}

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const dry = new URL(request.url).searchParams.get("dry") === "1";
  if (!dry && !apnsConfigured()) return Response.json({ skipped: "APNs not configured" });

  const { rows } = await sql`
    SELECT link, title, bank, bank_key, location, category, posted_date
    FROM jobs
    WHERE is_live AND NOT link_dead AND detected_at > NOW() - INTERVAL '24 hours'
  `;
  const jobs = rows
    .filter((r) => isListedRole(r.title) && (!r.bank_key || ALL_FIRMS[r.bank_key]))
    .map((r) => ({ link: r.link, title: r.title, bank: r.bank, bankKey: r.bank_key, location: r.location, category: r.category, postedDate: r.posted_date ? new Date(r.posted_date).toISOString() : null }));

  const clerk = await clerkClient();
  const users = [];
  for (let offset = 0; ; offset += 100) {
    const { data } = await clerk.users.getUserList({ limit: 100, offset });
    users.push(...data);
    if (data.length < 100) break;
  }

  const out = { jobs: jobs.length, free: 0, sent: 0, failed: 0, nothingNew: 0, wouldSend: [] };
  for (const user of users) {
    const prefs = user.unsafeMetadata?.notifications;
    if (user.publicMetadata?.subscribed === true || !prefs?.pushEnabled || !prefs.pushTokens?.length) continue;
    out.free++;
    const levels = levelsFromPrefs(prefs);
    const location = (prefs.location || "").trim().toLowerCase();
    const mine = jobs.filter((j) => matches(j, prefs, levels, location));
    if (!mine.length) { out.nothingNew++; continue; }
    const msg = summaryMessage(mine);
    if (dry) { out.wouldSend.push({ userId: user.id, roles: mine.length, body: msg.body }); continue; }
    try {
      const res = await sendPush(prefs.pushTokens, { ...msg, url: "/recent" });
      if (res.dead.length) {
        const pushTokens = prefs.pushTokens.filter((t) => !res.dead.includes(t));
        await clerk.users.updateUser(user.id, { unsafeMetadata: { ...user.unsafeMetadata, notifications: { ...prefs, pushTokens, pushEnabled: pushTokens.length > 0 } } });
      }
      const ok = res.sent > 0;
      if (ok) out.sent++; else out.failed++;
      await logNotification({ userId: user.id, channel: "push-summary", status: ok ? "sent" : "failed", recipient: `${prefs.pushTokens.length} device(s)`, jobLinks: mine.map((j) => j.link), error: res.errors.join("; ") || null });
      if (ok) await captureServer(user.id, "daily_summary_sent", { roles: mine.length });
    } catch (err) {
      out.failed++;
      console.error(`daily summary ${user.id}:`, err?.message || err);
    }
  }
  console.log(`daily-summary: ${out.sent} sent, ${out.failed} failed, ${out.nothingNew} with nothing new, of ${out.free} free users with notifications on (${jobs.length} new roles)`);
  return Response.json(out);
}
