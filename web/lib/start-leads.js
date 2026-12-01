// People who reach the last step of /start, type their email and tap Save, but don't finish
// making an account. Their answers are kept here so one reminder email can bring them back to
// exactly where they stopped (/start?resume=<id>). One row per email address.
import crypto from "crypto";
import { sql } from "@vercel/postgres";

export async function ensureLeadsTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS start_leads (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      phone TEXT,
      sms_consent BOOLEAN DEFAULT FALSE,
      answers JSONB,
      summary TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      reminded_at TIMESTAMPTZ,
      done_at TIMESTAMPTZ,
      unsubscribed_at TIMESTAMPTZ
    )
  `;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS start_leads_email ON start_leads (LOWER(email))`;
}

// Saves (or refreshes) the lead for this email and returns its id. Coming back and saving again
// keeps the same id and the same reminder state, so nobody gets a second reminder.
export async function saveLead({ email, phone, smsConsent, answers, summary }) {
  await ensureLeadsTable();
  const id = crypto.randomBytes(16).toString("hex");
  const { rows } = await sql`
    INSERT INTO start_leads (id, email, phone, sms_consent, answers, summary)
    VALUES (${id}, ${email}, ${phone || null}, ${Boolean(smsConsent)}, ${JSON.stringify(answers || {})}, ${summary || null})
    ON CONFLICT (LOWER(email)) DO UPDATE SET
      phone = EXCLUDED.phone, sms_consent = EXCLUDED.sms_consent, answers = EXCLUDED.answers,
      summary = EXCLUDED.summary, updated_at = NOW()
    RETURNING id`;
  return rows[0]?.id;
}

export async function getLead(id) {
  if (!/^[0-9a-f]{32}$/.test(String(id || ""))) return null;
  await ensureLeadsTable();
  const { rows } = await sql`SELECT * FROM start_leads WHERE id = ${id}`;
  return rows[0] || null;
}
