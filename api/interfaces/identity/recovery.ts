import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedQuery, publicQuery } from "../../middleware";
import { manageRecovery, recoveryStatus, recoverLocalPassword } from "../../application/identity/recovery";
import { newPasswordSchema } from "../../services/newPassword";

async function safe<T>(headers: Headers, run: () => T | Promise<T>) {
  headers.set("Cache-Control", "private, no-store");
  try { return await run(); }
  catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "操作未完成，请稍后重试或联系管理员" });
  }
}

export const recoveryProcedures = {
  recoveryStatus: protectedQuery.query(({ ctx }) => safe(ctx.resHeaders, () => recoveryStatus(ctx.user.id))),
  manageRecovery: protectedQuery.input(z.strictObject({
    password: z.string().min(1).max(1024), action: z.enum(["issue", "revoke"]),
  })).mutation(({ ctx, input }) => safe(ctx.resHeaders, () =>
    manageRecovery(ctx.user.id, ctx.clientAddress || "", input.password, input.action))),
  recoverPassword: publicQuery.input(z.strictObject({
    username: z.string().trim().min(1).max(50), code: z.string().min(1).max(128), newPassword: newPasswordSchema,
  })).mutation(({ ctx, input }) => safe(ctx.resHeaders, () => recoverLocalPassword(ctx.clientAddress || "", input))),
};
