// GET /api/cron/start-reminders: runs hourly. Anyone who typed their email on /start's last step
// 3+ hours ago (and within the last 7 days) and still has no account gets ONE email linking back
// to /start?resume=<id>, with their answers filled in. People who have since signed up are marked
// done instead. Vercel runs crons on production only.
import { sql } from "@vercel/postgres";
import { clerkClient } from "@clerk/nextjs/server";
import { Resend } from "resend";
import { ensureLeadsTable } from "@/lib/start-leads";
import { startReminderEmail } from "@/lib/email-templates";
import { sendEmail, BRAND } from "@/lib/email";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  await ensureLeadsTable();
  const { rows } = await sql`
    SELECT id, email, summary FROM start_leads
    WHERE reminded_at IS NULL AND done_at IS NULL AND unsubscribed_at IS NULL
      AND updated_at < NOW() - INTERVAL '3 hours' AND created_at > NOW() - INTERVAL '7 days'
    ORDER BY created_at LIMIT 50`;

  const clerk = await clerkClient();
  const resend = new Resend(process.env.RESEND_API_KEY);
  let sent = 0, done = 0, failed = 0;
  for (const lead of rows) {
    try {
      const users = await clerk.users.getUserList({ emailAddress: [lead.email], limit: 1 });
      if (users.data.length > 0) {
        await sql`UPDATE start_leads SET done_at = NOW() WHERE id = ${lead.id}`;
        done++;
        continue;
      }
      const unsub = `${BRAND.site}/api/start-lead/unsubscribe?id=${lead.id}`;
      const mail = startReminderEmail({ summary: lead.summary, resumeUrl: `${BRAND.site}/start?resume=${lead.id}`, unsubscribeUrl: unsub });
      await sendEmail(resend, {
        to: lead.email,
        ...mail,
        headers: { "List-Unsubscribe": `<${unsub}>` },
        idempotencyKey: `start-reminder-${lead.id}`,
        tags: [{ name: "type", value: "start-reminder" }],
      });
      await sql`UPDATE start_leads SET reminded_at = NOW() WHERE id = ${lead.id}`;
      sent++;
    } catch (err) {
      console.error("start reminder failed:", lead.id, err?.message || err);
      failed++;
    }
  }
  return Response.json({ checked: rows.length, sent, done, failed });
}
