// GET /api/app/widget-token — the signed-in app user's widget key (see lib/widget.js).
import { auth } from "@clerk/nextjs/server";
import { widgetToken } from "@/lib/widget";

export const dynamic = "force-dynamic";

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ token: widgetToken(userId) }, { headers: { "Cache-Control": "no-store" } });
}
