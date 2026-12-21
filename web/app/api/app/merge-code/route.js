// POST /api/app/merge-code: the iPhone app, signed in to a hidden app-only account, asks for the
// code that moves that account's things to the account it's about to log in to (lib/account-merge.js).
import { auth, clerkClient } from "@clerk/nextjs/server";
import { isAppOnly } from "@/lib/app-user";
import { mergeCode } from "@/lib/account-merge";

export const dynamic = "force-dynamic";

export async function POST() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const clerk = await clerkClient();
  const user = await clerk.users.getUser(userId);
  if (!isAppOnly(user)) return Response.json({ error: "This account already has a login" }, { status: 400 });
  return Response.json({ code: mergeCode(userId) });
}
