import { z } from "zod";
import { createRouter, publicQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users } from "@db/schema";
import { eq } from "drizzle-orm";

// Simple password hashing using Web Crypto API
async function hashPassword(password: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(password + "ai-fde-salt-2026");
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
}

export const authRouter = createRouter({
  register: publicQuery
    .input(
      z.object({
        username: z.string().min(3).max(50),
        password: z.string().min(4).max(100),
        displayName: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      // Check if user exists
      const existing = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      if (existing.length > 0) {
        throw new Error("用户名已存在");
      }
      const passwordHash = await hashPassword(input.password);
      await db.insert(users).values({
        username: input.username,
        passwordHash,
        displayName: input.displayName || input.username,
      });
      return { success: true };
    }),

  login: publicQuery
    .input(
      z.object({
        username: z.string(),
        password: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const passwordHash = await hashPassword(input.password);
      const found = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      if (found.length === 0 || found[0].passwordHash !== passwordHash) {
        throw new Error("用户名或密码错误");
      }
      // Return user info (in production, use JWT sessions)
      return {
        user: {
          id: found[0].id,
          username: found[0].username,
          displayName: found[0].displayName,
          role: found[0].role,
        },
      };
    }),
});
