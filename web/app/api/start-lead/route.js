// POST /api/start-lead: a signed-out visitor typed their email on /start's last step and tapped
// Save. Kept so one reminder can bring them back if they don't finish making the account.
// GET /api/start-lead?id=...: the answers behind a reminder link, to pick up where they stopped.
import { auth } from "@clerk/nextjs/server";
import { saveLead, getLead } from "@/lib/start-leads";

export const dynamic = "force-dynamic";

const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

export async function POST(request) {
  const { userId } = await auth();
  if (userId) return Response.json({ skipped: true }); // already has an account
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  if (!validEmail(email)) return Response.json({ error: "Enter a valid email." }, { status: 400 });
  const phone = String(body.phone || "").replace(/\D/g, "").slice(-10);
  const answers = body.answers && typeof body.answers === "object" ? body.answers : {};
  if (JSON.stringify(answers).length > 5000) return Response.json({ error: "Too much." }, { status: 400 });
  try {
    const id = await saveLead({ email, phone, smsConsent: body.smsConsent === true, answers, summary: String(body.summary || "").slice(0, 300) });
    return Response.json({ id });
  } catch (err) {
    console.error("start lead save failed:", err?.message || err);
    return Response.json({ error: "save failed" }, { status: 500 });
  }
}

export async function GET(request) {
  const id = new URL(request.url).searchParams.get("id");
  const lead = await getLead(id).catch(() => null);
  if (!lead || lead.unsubscribed_at) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ email: lead.email, phone: lead.phone || "", smsConsent: lead.sms_consent, answers: lead.answers || {} });
}
