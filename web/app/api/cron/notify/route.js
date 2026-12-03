// GET /api/cron/notify — polls all bank APIs every 5 mins, detects new jobs, and notifies matching users immediately.
// Failed sends land in notification_queue for the 15-minute retry sweep (send-notifications).
// Uses Postgres jobs table as the dedup source of truth (no Redis dependency).
// Sends an owner summary email to pete@petespostings.com after every run.
import { clerkClient } from "@clerk/nextjs/server";
import { sql } from "@vercel/postgres";
import { Resend } from "resend";
import { isAnalystOrIntern, isListedRole, isJobLinkDead, checkJobLinkAndDate } from "@/lib/notif-helpers";
import { jobLevel, levelsFromPrefs, LEVEL_LABEL } from "@/lib/levels";
import { locationMatches } from "@/lib/alert-options";
import { sendUserNotification, smsConfig } from "@/lib/notif-send";
import { layout, sendEmail, BRAND } from "@/lib/email";
import { BANKS, BANK_NAMES } from "@/lib/banks";
import { ALL_FIRMS, registryBatch } from "@/lib/firms";
import { contactEmail } from "@/lib/app-user";
import { trialFor } from "@/lib/alert-trial-days";

export const dynamic = "force-dynamic";
// The Postgres driver talks to Neon over HTTP. In production Next.js can serve a repeated,
// identical query from its data cache, which made the dedupe SELECT return a stale link set
// and every run re-detect the same jobs. Opt every fetch in these routes out of the cache.
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 300;

const OWNER_EMAIL = "pete@petespostings.com";

async function dbIdentity() {
  try {
    const host = (() => { try { return new URL(process.env.POSTGRES_URL || "").host; } catch { return "unknown"; } })();
    const { rows } = await sql`SELECT current_database() AS db, (SELECT count(*)::int FROM jobs) AS jobs, (SELECT count(*)::int FROM notification_queue) AS queued, (SELECT max(detected_at) FROM jobs) AS last_detected`;
    return { host, ...rows[0] };
  } catch (e) { return { error: e.message }; }
}

function formatTimestamp(d) {
  return d.toUTCString();
}

function buildOwnerSummaryHtml({ runAt, allJobs, newJobs, skippedBrokenLinks, bankStats, queued, notifiedUsers }) {
  // New jobs table
  let newJobsSection = "";
  if (newJobs.length === 0) {
    newJobsSection = `
      <tr>
        <td colspan="4" style="padding:20px;text-align:center;color:#94a3b8;font-size:14px;background:#f8fafc;border-radius:6px;">
          No new jobs found this run
        </td>
      </tr>`;
  } else {
    newJobsSection = newJobs.map((job) => {
      const level = jobLevel(job.title);
      const type = LEVEL_LABEL[level];
      const typeColor = level === "intern" ? "#d97706" : "#2563eb";
      return `
        <tr>
          <td style="padding:8px 12px 8px 0;font-size:13px;border-bottom:1px solid #f1f5f9;">
            <a href="${job.link}" style="color:#1e293b;text-decoration:none;font-weight:500;">${job.title}</a>
          </td>
          <td style="padding:8px 12px;font-size:12px;color:#475569;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${job.bank}</td>
          <td style="padding:8px 12px;font-size:12px;color:#64748b;border-bottom:1px solid #f1f5f9;">${job.location || "—"}</td>
          <td style="padding:8px 0;font-size:11px;font-weight:700;color:${typeColor};border-bottom:1px solid #f1f5f9;white-space:nowrap;">${type.toUpperCase()}</td>
        </tr>`;
    }).join("");
  }

  // Bank breakdown table
  const bankRows = Object.entries(bankStats).map(([bankKey, stats]) => {
    const name = ALL_FIRMS[bankKey]?.name || bankKey;
    const statusHtml = stats.error
      ? `<span style="color:#ef4444;">&#10007; Error: ${stats.error}</span>`
      : `<span style="color:#16a34a;">&#10003; ${stats.total} fetched &nbsp;&#183;&nbsp; ${stats.kept} entry-level</span>`;
    return `
      <tr>
        <td style="padding:7px 12px 7px 0;font-size:13px;border-bottom:1px solid #f1f5f9;color:#334155;">${name}</td>
        <td style="padding:7px 0;font-size:12px;border-bottom:1px solid #f1f5f9;">${statusHtml}</td>
      </tr>`;
  }).join("");

  const errorCount = Object.values(bankStats).filter((s) => s.error).length;

  return layout({
    title: `Cron summary · ${newJobs.length} new · ${formatTimestamp(runAt)}`,
    heading: newJobs.length > 0 ? `${newJobs.length} new ${newJobs.length === 1 ? "job" : "jobs"} detected` : `${errorCount} bank ${errorCount === 1 ? "error" : "errors"}`,
    intro: `Run at ${formatTimestamp(runAt)}. ${notifiedUsers} ${notifiedUsers === 1 ? "user" : "users"} notified, ${queued} queued for retry.`,
    body: `
    <!-- Stats row -->
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;background:#fff;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:24px;">
      <tr>
        <td style="padding:20px 24px;text-align:center;border-right:1px solid #e2e8f0;">
          <div style="font-size:32px;font-weight:800;color:#1e293b;">${allJobs.length}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Total jobs live</div>
        </td>
        <td style="padding:20px 24px;text-align:center;border-right:1px solid #e2e8f0;">
          <div style="font-size:32px;font-weight:800;color:${newJobs.length > 0 ? "#16a34a" : "#94a3b8"};">${newJobs.length}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">New this run</div>
        </td>
        <td style="padding:20px 24px;text-align:center;border-right:1px solid #e2e8f0;">
          <div style="font-size:32px;font-weight:800;color:#1e293b;">${queued}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Notifications queued</div>
        </td>
        <td style="padding:20px 24px;text-align:center;border-right:1px solid #e2e8f0;">
          <div style="font-size:32px;font-weight:800;color:${errorCount > 0 ? "#ef4444" : "#94a3b8"};">${errorCount}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Bank errors</div>
        </td>
        <td style="padding:20px 24px;text-align:center;">
          <div style="font-size:32px;font-weight:800;color:${skippedBrokenLinks > 0 ? "#f59e0b" : "#94a3b8"};">${skippedBrokenLinks}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Broken links skipped</div>
        </td>
      </tr>
    </table>

    <!-- New jobs -->
    <h2 style="font-size:14px;font-weight:700;color:#1e293b;margin:0 0 12px;text-transform:uppercase;letter-spacing:0.05em;">
      New Jobs Detected (${newJobs.length})
    </h2>
    <table style="width:100%;border-collapse:collapse;margin-bottom:28px;">
      <tr>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 12px 8px 0;font-weight:600;">TITLE</th>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 12px 8px;font-weight:600;">BANK</th>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 12px 8px;font-weight:600;">LOCATION</th>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 0 8px;font-weight:600;">TYPE</th>
      </tr>
      ${newJobsSection}
    </table>

    <!-- Bank breakdown -->
    <h2 style="font-size:14px;font-weight:700;color:#1e293b;margin:0 0 12px;text-transform:uppercase;letter-spacing:0.05em;">
      Bank Breakdown
    </h2>
    <table style="width:100%;border-collapse:collapse;margin-bottom:32px;">
      <tr>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 0 8px;font-weight:600;">BANK</th>
        <th style="text-align:left;font-size:11px;color:#94a3b8;padding:0 0 8px;font-weight:600;">STATUS</th>
      </tr>
      ${bankRows}
    </table>

    <p style="font-size:11px;color:#cbd5e1;margin:0;">
      Pete's Postings owner alert — sent when a run finds new jobs or a bank error
    </p>
`,
    footer: {},
  });
}

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const runAt = new Date();
  // ?dryRun=1 runs the full pipeline but writes nothing and sends nothing.
  // ?simulateNew=N (dry run only) treats the N most recent stored jobs as new so matching can be exercised.
  const url = new URL(request.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const simulateNew = dryRun ? Math.min(parseInt(url.searchParams.get("simulateNew") || "0", 10) || 0, 25) : 0;

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://petespostings.com";

    // 1. Fetch jobs from all banks in parallel, plus this run's batch of registry firms
    //    (lib/firms.js rotates through them, so each is checked about once an hour).
    const bankEntries = [
      ...Object.entries(BANKS).map(([k, b]) => [k, b.endpoint]),
      ...registryBatch().map((k) => [k, `/api/firm/${k}`]),
    ];
    const rawResults = await Promise.allSettled(
      bankEntries.map(async ([bankKey, endpoint]) => {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          headers: { "User-Agent": "PetesPostings-Cron/1.0" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        return { bankKey, jobs: data.jobs || [] };
      })
    );

    // Collect all current entry-level jobs + per-bank stats
    const allJobs = [];
    const bankStats = {};
    const succeededBankKeys = [];
    for (let i = 0; i < rawResults.length; i++) {
      const bankKey = bankEntries[i][0];
      const result = rawResults[i];
      if (result.status === "fulfilled") {
        succeededBankKeys.push(bankKey);
        const { jobs } = result.value;
        let kept = 0;
        for (const job of jobs) {
          // Every experience level of finance role is kept; alerts filter by level below.
          if (!isListedRole(job.title)) continue;
          allJobs.push({ ...job, bank: ALL_FIRMS[bankKey]?.name || BANK_NAMES[bankKey], bankKey });
          kept++;
        }
        bankStats[bankKey] = { total: jobs.length, kept, error: null };
      } else {
        bankStats[bankKey] = { total: 0, kept: 0, error: result.reason.message };
      }
    }

    // 2. Find new jobs by checking Postgres — any link not in the jobs table is new
    const newJobs = [];
    const firstRunBanks = new Set();
    if (allJobs.length > 0) {
      const currentLinks = allJobs.map((j) => j.link);
      const { rows: existingRows } = await sql`
        SELECT link FROM jobs WHERE link = ANY(${currentLinks})
      `;
      const existingLinks = new Set(existingRows.map((r) => r.link));
      // A bank with no job seen in the last 3 days is new (or back after a long outage, like
      // UBS): its whole current list would look "new". Store those jobs quietly instead of
      // alerting on them; alerts start from the next run.
      const { rows: knownBankRows } = await sql`
        SELECT DISTINCT bank_key FROM jobs
        WHERE bank_key = ANY(${succeededBankKeys}) AND last_seen_at > NOW() - INTERVAL '3 days'
      `;
      const knownBanks = new Set(knownBankRows.map((r) => r.bank_key));
      for (const key of succeededBankKeys) if (!knownBanks.has(key) && bankStats[key].kept > 0) firstRunBanks.add(key);
      for (const job of allJobs) {
        if (!existingLinks.has(job.link) && !firstRunBanks.has(job.bankKey)) newJobs.push(job);
      }
      if (simulateNew > 0 && newJobs.length === 0) {
        const { rows: recent } = await sql`SELECT link FROM jobs WHERE is_live = true ORDER BY detected_at DESC LIMIT ${simulateNew}`;
        const recentLinks = new Set(recent.map((r) => r.link));
        for (const job of allJobs) if (recentLinks.has(job.link)) newJobs.push(job);
      }
    }

    // 2b. Verify new job links — drop any that are already dead (broken/closed on bank site).
    // Runs in parallel with an 8-second timeout per link. Only drops jobs with a definitive
    // dead signal (404/410, or a "no longer available" page) — everything else gets benefit of the doubt.
    // Jobs whose scraper couldn't supply a postedDate (e.g. Citi's list API has none) get it
    // recovered here from the same fetch, via checkJobLinkAndDate — so every job that makes it
    // into the jobs table has a real posted date to fall back on, not just detected_at.
    const verifiedNewJobs = [];
    const deadNewLinks = new Set();
    const recoveredDates = new Map();
    if (newJobs.length > 0) {
      await Promise.all(
        newJobs.map(async (job) => {
          if (job.postedDate) {
            if (await isJobLinkDead(job.link)) {
              deadNewLinks.add(job.link);
            } else {
              verifiedNewJobs.push(job);
            }
          } else {
            const { dead, postedDate } = await checkJobLinkAndDate(job.link);
            if (dead) {
              deadNewLinks.add(job.link);
            } else {
              if (postedDate) recoveredDates.set(job.link, postedDate);
              verifiedNewJobs.push({ ...job, postedDate });
            }
          }
        })
      );
    }
    const skippedBrokenLinks = deadNewLinks.size;

    // 3. Upsert every current job in one statement. New rows get detected_at = now; rows we
    //    already had refresh their title, location and last_seen_at. A new job whose link
    //    failed the check above is stored with link_dead = true so it is never shown and
    //    never re-checked on every run. The site reads this table, so it must stay current.
    const detectedAt = new Date();
    // First-run jobs with no posted date were listed before we started watching the bank, so
    // date them a month back; otherwise they would all fill the Recent tab as "posted today".
    const seedDetectedAt = new Date(detectedAt.getTime() - 30 * 24 * 60 * 60 * 1000);
    const uniqueJobs = [...new Map(allJobs.map((j) => [j.link, j])).values()];
    if (!dryRun && uniqueJobs.length > 0) {
      await sql`
        INSERT INTO jobs (link, title, bank, bank_key, location, category, posted_date, detected_at, is_live, link_dead, last_seen_at)
        SELECT u.link, u.title, u.bank, u.bank_key, u.location, u.category, u.posted_date, u.detected_at, true, u.link_dead, ${detectedAt}
        FROM unnest(
          ${uniqueJobs.map((j) => j.link)}::text[],
          ${uniqueJobs.map((j) => j.title)}::text[],
          ${uniqueJobs.map((j) => j.bank)}::text[],
          ${uniqueJobs.map((j) => j.bankKey || "")}::text[],
          ${uniqueJobs.map((j) => j.location || "")}::text[],
          ${uniqueJobs.map((j) => j.category || "")}::text[],
          ${uniqueJobs.map((j) => { const d = j.postedDate || recoveredDates.get(j.link); return d ? new Date(d).toISOString() : null; })}::timestamptz[],
          ${uniqueJobs.map((j) => deadNewLinks.has(j.link))}::boolean[],
          ${uniqueJobs.map((j) => (firstRunBanks.has(j.bankKey) && !j.postedDate ? seedDetectedAt : detectedAt).toISOString())}::timestamptz[]
        ) AS u(link, title, bank, bank_key, location, category, posted_date, link_dead, detected_at)
        ON CONFLICT (link) DO UPDATE SET
          title = EXCLUDED.title,
          location = EXCLUDED.location,
          category = EXCLUDED.category,
          posted_date = COALESCE(EXCLUDED.posted_date, jobs.posted_date),
          is_live = true,
          -- UBS jobs were wrongly marked dead by the phrase check (see UBS_HOST_RE); un-hide them.
          link_dead = CASE WHEN jobs.link LIKE 'https://jobs.ubs.com/%' THEN false ELSE jobs.link_dead END,
          last_seen_at = EXCLUDED.last_seen_at
      `;
    }

    // 3b. Anything a successfully fetched bank no longer lists is not live. One statement,
    //     so readers never see a moment where every job at a bank is off. Scoped to
    //     succeededBankKeys: a bank whose API call failed keeps its rows untouched.
    const allCurrentLinks = uniqueJobs.map((j) => j.link);
    if (!dryRun && succeededBankKeys.length > 0) {
      await sql`
        UPDATE jobs SET is_live = false
        WHERE is_live AND bank_key = ANY(${succeededBankKeys}) AND NOT (link = ANY(${allCurrentLinks}::text[]))
      `;
    }

    // 3c. Re-check a slice of live links each run, oldest check first. A posting can vanish
    //     from the bank's page while its search results still list it; this catches those.
    //     15 per run covers every live job every few hours.
    let recheckedLinks = 0;
    let recheckedDead = 0;
    if (!dryRun) {
      const { rows: toCheck } = await sql`
        SELECT link FROM jobs WHERE is_live AND NOT link_dead
        ORDER BY last_checked_at ASC NULLS FIRST LIMIT 15
      `;
      const checked = await Promise.all(toCheck.map(async (r) => ({ link: r.link, dead: await isJobLinkDead(r.link) })));
      const deadLinks = checked.filter((c) => c.dead).map((c) => c.link);
      if (checked.length > 0) {
        await sql`
          UPDATE jobs SET last_checked_at = NOW(), link_dead = (link = ANY(${deadLinks}::text[]))
          WHERE link = ANY(${checked.map((c) => c.link)})
        `;
      }
      recheckedLinks = checked.length;
      recheckedDead = deadLinks.length;
    }

    // 3d. Per-bank health for the QC view (/api/admin/bank-status).
    if (!dryRun) {
      for (const [bankKey, stat] of Object.entries(bankStats)) {
        await sql`
          INSERT INTO bank_status (bank_key, last_run_at, last_success_at, last_error, live_count)
          VALUES (${bankKey}, NOW(), ${stat.error ? null : detectedAt}, ${stat.error}, ${stat.kept})
          ON CONFLICT (bank_key) DO UPDATE SET
            last_run_at = NOW(),
            last_success_at = COALESCE(EXCLUDED.last_success_at, bank_status.last_success_at),
            last_error = EXCLUDED.last_error,
            live_count = CASE WHEN EXCLUDED.last_error IS NULL THEN EXCLUDED.live_count ELSE bank_status.live_count END
        `;
      }
    }

    // 4. Notify users right away (one email + one SMS per user per run). Alerts are free for
    //    every account; alert links lock after the 3-day trial (lib/alert-trial.js).
    //    Anything that fails to send is queued for the retry sweep.
    let queued = 0;
    let notifiedUsers = 0;
    let emailsSent = 0;
    let smsSent = 0;
    const wouldNotify = [];
    let eligibleUsers = 0;

    if (verifiedNewJobs.length > 0) {
      const sms = smsConfig();
      const client = await clerkClient();
      let allUsers = [];
      let offset = 0;
      while (true) {
        const userList = await client.users.getUserList({ limit: 100, offset });
        allUsers.push(...userList.data);
        if (userList.data.length < 100) break;
        offset += 100;
      }

      const notifyUsers = allUsers.filter(
        (u) =>
          // Any channel counts: a texts-only or app-only (push) user has email off.
          (u.unsafeMetadata?.notifications?.enabled === true || u.unsafeMetadata?.notifications?.smsEnabled === true || u.unsafeMetadata?.notifications?.pushEnabled === true)
      );

      eligibleUsers = notifyUsers.length;
      for (const user of notifyUsers) {
        const prefs = user.unsafeMetadata.notifications;
        const prefBanks = prefs.banks || [];
        const prefCategories = prefs.categories || [];
        const prefLevels = levelsFromPrefs(prefs);
        const prefLocation = (prefs.location || "").trim().toLowerCase();

        const matchingJobs = verifiedNewJobs.filter((job) => {
          if (prefBanks.length > 0 && !prefBanks.includes(job.bankKey)) return false;
          if (prefCategories.length > 0 && !prefCategories.includes(job.category)) return false;
          if (!prefLevels.includes(jobLevel(job.title))) return false;
          // Roles the cron used to skip (no "analyst"/"intern" in the title) can show up as
          // "new" the first time they're kept. Only text those if the bank posted them in the
          // last 48 hours, so turning on levels doesn't send a burst of old roles.
          if (!isAnalystOrIntern(job.title) && !(job.postedDate && Date.now() - new Date(job.postedDate).getTime() < 48 * 3600 * 1000)) return false;
          if (!locationMatches(job.location, prefLocation)) return false;
          return true;
        });

        if (matchingJobs.length === 0) continue;

        if (dryRun) {
          wouldNotify.push({ userId: user.id, jobs: matchingJobs.length, sms: !!(sms && prefs.smsEnabled && prefs.phoneNumber) });
          continue;
        }

        const sent = await sendUserNotification({
          resend,
          sms,
          userId: user.id,
          email: contactEmail(user),
          firstName: user.firstName || "",
          prefs,
          jobs: matchingJobs,
          isFree: user.publicMetadata?.subscribed !== true,
          createdAt: user.createdAt,
        });
        if (sent.emailSent) emailsSent++;
        if (sent.smsSent) smsSent++;
        if (sent.emailSent || sent.smsSent) notifiedUsers++;

        if (sent.failed) {
          for (const job of matchingJobs) {
            await sql`
              INSERT INTO notification_queue (user_id, job_link, job_title, job_bank, job_location, job_category)
              VALUES (${user.id}, ${job.link}, ${job.title}, ${job.bank}, ${job.location || ""}, ${job.category || ""})
            `;
            queued++;
          }
        }
      }

      // How many free accounts past their trial, with texts on, have had their one last text
      // (lib/notif-send.js buildFinalSmsText). Read with: vercel logs --query "final-texts".
      try {
        const textable = allUsers.filter((u) => {
          const n = u.unsafeMetadata?.notifications;
          return u.publicMetadata?.subscribed !== true && n?.smsEnabled && n?.phoneNumber && trialFor(u.createdAt).over;
        });
        const { rows } = await sql`SELECT DISTINCT recipient FROM notification_log WHERE channel = 'sms-final-upsell'`;
        const got = new Set(rows.map((r) => r.recipient));
        const sentTo = textable.filter((u) => got.has(u.unsafeMetadata.notifications.phoneNumber)).length;
        console.log(`final-texts: ${sentTo} of ${textable.length} trial-ended free users with texts on have had their last text (${textable.length - sentTo} still waiting for a matching role)`);
      } catch (err) {
        console.error("final-texts count failed:", err?.message || err);
      }
    }

    // 5. Owner summary — only when the run found new jobs. Bank errors are listed inside
    //    that email rather than triggering one of their own, so a flaky bank at a
    //    5-minute cadence cannot produce an email every 5 minutes.
    const bankErrors = Object.values(bankStats).filter((b) => b.error).length;
    if (!dryRun && verifiedNewJobs.length > 0) try {
      await sendEmail(resend, {
        from: BRAND.fromAlerts,
        to: OWNER_EMAIL,
        subject:
          newJobs.length > 0
            ? `[Cron] ${newJobs.length} new ${newJobs.length === 1 ? "job" : "jobs"} · ${emailsSent} email, ${smsSent} SMS sent${bankErrors ? ` · ${bankErrors} bank ${bankErrors === 1 ? "error" : "errors"}` : ""} — ${formatTimestamp(runAt)}`
            : `[Cron] No new jobs — ${formatTimestamp(runAt)}`,
        html: buildOwnerSummaryHtml({ runAt, allJobs, newJobs: verifiedNewJobs, skippedBrokenLinks, bankStats, queued, notifiedUsers }),
      });
    } catch (emailErr) {
      // Non-fatal — log but don't fail the cron
      console.error("Owner summary email failed:", emailErr.message);
    }

    return Response.json({
      message: dryRun ? "Dry run — nothing written or sent" : "Done",
      dryRun,
      simulateNew,
      bankStats,
      eligibleUsers,
      wouldNotify,
      sampleNewLinks: verifiedNewJobs.slice(0, 8).map((j) => j.link),
      db: dryRun ? await dbIdentity() : undefined,
      totalJobs: allJobs.length,
      newJobs: verifiedNewJobs.length,
      firstRunBanks: [...firstRunBanks],
      skippedBrokenLinks,
      recheckedLinks,
      recheckedDead,
      notifiedUsers,
      emailsSent,
      smsSent,
      queuedForRetry: queued,
    });
  } catch (err) {
    console.error("Cron notify error:", err);
    // Try to notify Pete of the failure
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      await sendEmail(resend, {
        from: BRAND.fromAlerts,
        to: OWNER_EMAIL,
        subject: `[Cron ERROR] ${formatTimestamp(runAt)}`,
        html: `<div style="font-family:sans-serif;padding:32px;max-width:600px;">
          <h2 style="color:#ef4444;margin:0 0 16px;">Cron Job Failed</h2>
          <p style="color:#334155;"><strong>Run time:</strong> ${formatTimestamp(runAt)}</p>
          <p style="color:#334155;"><strong>Error:</strong> ${err.message}</p>
          <pre style="background:#f1f5f9;padding:16px;border-radius:8px;font-size:12px;color:#475569;overflow:auto;">${err.stack || ""}</pre>
        </div>`,
      });
    } catch {}
    return Response.json({ error: "Cron failed", details: err.message }, { status: 500 });
  }
}
