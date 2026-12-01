import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { publicQuery } from "../../middleware";
import { loginWithPassword, LoginRejectedError } from "../../application/identity/login";
import { serializeAuthCookie } from "../../services/authCookie";

export const passwordLoginProcedure = publicQuery
  .input(z.object({ username: z.string(), password: z.string() }))
  .mutation(async ({ input, ctx }) => {
    try {
      const result = await loginWithPassword(input, ctx.clientAddress || "");
      // Set the browser session only after the complete login use case succeeds.
      ctx.resHeaders.append("Set-Cookie", serializeAuthCookie(result.token, ctx.req));
      return result;
    } catch (error) {
      if (error instanceof LoginRejectedError) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: error.message });
      }
      throw error;
    }
  });
