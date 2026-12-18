// POST /api/app/badge — the app (1.0.1+) was opened and cleared its icon badge: reset the count.
import { auth } from "@clerk/nextjs/server";
import { clearBadge } from "@/lib/push-badge";

export const dynamic = "force-dynamic";

export async function POST() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    await clearBadge(userId);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("badge clear failed:", err);
    return Response.json({ error: "Failed" }, { status: 500 });
  }
}
