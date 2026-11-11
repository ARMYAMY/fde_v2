import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { withAiActor } from "./services/aiResources";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const createRouter = t.router;

// 公开接口：仅 login / register / ping
export const publicQuery = t.procedure;

// 登录用户接口：token 有效 + status=approved
export const accountQuery = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "请先登录" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const protectedQuery = accountQuery.use(({ ctx, next }) => {
  if (ctx.user.passwordChangeOnly) {
    throw new TRPCError({ code: "FORBIDDEN", message: "请先修改初始或临时密码" });
  }
  return withAiActor(ctx.user.id, () => next());
});

// 管理员接口
export const adminQuery = protectedQuery.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "需要管理员权限" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});
