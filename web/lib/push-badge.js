// The red number on the app icon: new roles pushed since the person last opened the app.
// Only for phones whose app can clear it again (1.0.1+ reports that when it opens), so older
// builds never get a number stuck on their icon.
import { sql } from "@vercel/postgres";

let ready = null;
function ensureTable() {
  ready ||= sql`CREATE TABLE IF NOT EXISTS push_badges (
    user_id TEXT PRIMARY KEY,
    count INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`.catch((err) => { ready = null; throw err; });
  return ready;
}

// Adds n roles to the badge and returns the new number, or null if this person's app can't clear it.
export async function bumpBadge(userId, n) {
  try {
    await ensureTable();
    const { rows } = await sql`UPDATE push_badges SET count = count + ${n}, updated_at = NOW() WHERE user_id = ${userId} RETURNING count`;
    return rows[0]?.count ?? null;
  } catch (err) {
    console.error("badge bump failed:", err?.message || err);
    return null;
  }
}

// The app was opened: back to zero (and this person's app can clear badges).
export async function clearBadge(userId) {
  await ensureTable();
  await sql`INSERT INTO push_badges (user_id, count) VALUES (${userId}, 0)
    ON CONFLICT (user_id) DO UPDATE SET count = 0, updated_at = NOW()`;
}
