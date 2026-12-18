// GET /api/app/widget?t=<key> — what the iPhone widgets show: the newest live roles matching
// this user's alert preferences (last 30 days), and how many matched in the last 24 hours.
// Premium only, like the app; anyone else gets { locked: true }.
import { sql } from "@vercel/postgres";
import { clerkClient } from "@clerk/nextjs/server";
import { widgetUserId } from "@/lib/widget";
import { matchesAlertPrefs } from "@/lib/alert-options";
import { isListedRole } from "@/lib/notif-helpers";
import { decodeEntities } from "@/lib/text";
import { ALL_FIRMS } from "@/lib/firms";
import { hasBankLogo } from "@/lib/bank-logo";

export const dynamic = "force-dynamic";

const MAX_ROLES = 10;
const DAY = 86400000;

export async function GET(request) {
  const url = new URL(request.url);
  const userId = widgetUserId(url.searchParams.get("t"));
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const headers = { "Cache-Control": "no-store" };
  try {
    const clerk = await clerkClient();
    const user = await clerk.users.getUser(userId);
    if (user.publicMetadata?.subscribed !== true) return Response.json({ locked: true }, { headers });

    const n = user.unsafeMetadata?.notifications || {};
    const prefs = { ...n, banks: n.banks || [], categories: n.categories || [], location: (n.location || "").trim() };

    const { rows } = await sql`
      SELECT link, title, bank, bank_key, location, category,
        EXTRACT(EPOCH FROM detected_at)::bigint * 1000 AS detected_at_ms
      FROM jobs
      WHERE is_live AND NOT link_dead AND detected_at > NOW() - INTERVAL '30 days'
      ORDER BY detected_at DESC
    `;
    const now = Date.now();
    const matches = rows
      .filter((r) => isListedRole(r.title) && (!r.bank_key || ALL_FIRMS[r.bank_key]))
      .map((r) => ({ link: r.link, title: decodeEntities(r.title), bank: r.bank, bankKey: r.bank_key, location: r.location, category: r.category, detectedAt: Number(r.detected_at_ms) }))
      .filter((job) => matchesAlertPrefs(job, prefs));

    const roles = matches.slice(0, MAX_ROLES).map((job) => ({
      title: job.title,
      bank: ALL_FIRMS[job.bankKey]?.shortName || job.bank,
      location: (job.location || "").split(";")[0].replace(/,\s*United States( of America)?/i, "").trim(),
      detectedAt: job.detectedAt,
      logo: hasBankLogo(job.bankKey) ? `${url.origin}/banks/${job.bankKey}.png` : null,
      // Opened inside the app; /go counts the click, then the bank's page opens in Safari.
      path: `/go?u=${encodeURIComponent(job.link)}`,
    }));
    return Response.json({ newToday: matches.filter((j) => now - j.detectedAt < DAY).length, roles }, { headers });
  } catch (err) {
    console.error("widget feed error:", err);
    return Response.json({ error: "Unavailable" }, { status: 500, headers });
  }
}
