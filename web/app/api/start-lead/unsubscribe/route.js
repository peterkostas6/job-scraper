// GET /api/start-lead/unsubscribe?id=...: the opt-out link in the setup reminder email.
import { sql } from "@vercel/postgres";
import { getLead } from "@/lib/start-leads";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const id = new URL(request.url).searchParams.get("id");
  const lead = await getLead(id).catch(() => null);
  if (lead) await sql`UPDATE start_leads SET unsubscribed_at = NOW() WHERE id = ${lead.id}`.catch(() => {});
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribed</title>
<body style="font-family:-apple-system,system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;color:#1e293b">
<h1 style="font-size:22px">You won't get any more emails</h1>
<p>We won't email you about finishing your setup again. <a href="https://petespostings.com">Back to Pete's Postings</a></p></body>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
