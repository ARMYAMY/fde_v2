import { and, eq } from "drizzle-orm";
import { loginLogs, users } from "@db/schema";
import { getDb } from "../../../api/queries/connection";

export async function findLoginAccount(username: string) {
  const found = await getDb()
    .select()
    .from(users)
    .where(eq(users.username, username))
    .limit(1);
  return found[0];
}

export async function upgradeLoginPasswordHash(
  userId: number,
  previousHash: string,
  passwordHash: string
) {
  // Preserve the conditional update: another request may already have changed it.
  await getDb()
    .update(users)
    .set({ passwordHash })
    .where(and(eq(users.id, userId), eq(users.passwordHash, previousHash)));
}

export async function recordLoginAttempt(input: {
  userId: number | null;
  username: string;
  ip: string;
  success: 0 | 1;
}) {
  await getDb().insert(loginLogs).values(input);
}
