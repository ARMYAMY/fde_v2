import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { hashPassword } from "../../api/services/passwords";

// No mocked context, account service, JWT, database, or business API.
// Requests go through Hono + tRPC HTTP serialization + createContext.
// This in-process HTTP-adapter test is not a TCP or browser E2E test.
const app=createApp(), db=getDb(), sqlite=getSqliteClient();
const password="test-fixture-password-123";
function api(token?:string) {
  return createTRPCProxyClient<AppRouter>({links:[httpBatchLink({
    url:"http://fixture.invalid/api/trpc",transformer:superjson,
    headers:token?{Authorization:`Bearer ${token}`}:{},
    fetch:async (input,init)=>app.fetch(new Request(String(input),init)),
  })]});
}
function addUser(username:string,role="user",status="approved") {
  return db.insert(schema.users).values({username,role,status,passwordHash:hashPassword(password)}).returning().get();
}
async function login(username:string) { return (await api().auth.login.mutate({username,password})).token; }

beforeAll(async()=>{
  // The runner must provide a new, owned database for this invocation.
  if(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing to reuse a populated test database");
  const empty=await generateSQLiteDrizzleJson({});
  const current=await generateSQLiteDrizzleJson(schema);
  for(const sql of await generateSQLiteMigration(empty,current))sqlite.exec(sql);
},30_000);
beforeEach(()=>sqlite.exec("SAVEPOINT auth_http"));
afterEach(()=>sqlite.exec("ROLLBACK TO auth_http; RELEASE auth_http"));
afterAll(()=>sqlite.close());

describe("real HTTP identity and token lifecycle",()=>{
  it("keeps public ping readable but rejects missing and malformed tokens",async()=>{
    expect((await api().ping.query()).ok).toBe(true);
    await expect(api().auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    await expect(api("not-a-token").auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
  });
  it.each(["pending","rejected","disabled"])("blocks login for %s accounts",async(status)=>{
    addUser("blocked-account","user",status);
    await expect(login("blocked-account")).rejects.toThrow();
    expect(db.select().from(schema.loginLogs).get()?.success).toBe(0);
  });
  it("revokes a disabled user's token permanently across re-enable",async()=>{
    addUser("admin","admin");const user=addUser("member");
    const admin=api(await login("admin")), old=await login("member");
    expect((await api(old).auth.me.query()).user.id).toBe(user.id);
    await admin.userAdmin.disable.mutate({id:user.id});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    await admin.userAdmin.enable.mutate({id:user.id});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    expect((await api(await login("member")).auth.me.query()).user.id).toBe(user.id);
    expect(db.select().from(schema.users).where(eq(schema.users.id,user.id)).get()?.tokenVersion).toBe(2);
  });
  it("revokes old sessions after role changes, admin reset, and own password change",async()=>{
    addUser("admin","admin");const user=addUser("member");
    const admin=api(await login("admin"));let old=await login("member");
    await admin.userAdmin.setRole.mutate({id:user.id,role:"admin"});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    old=await login("member");
    await admin.userAdmin.resetPassword.mutate({id:user.id,newPassword:"reset-fixture-password"});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    const changed=await api().auth.login.mutate({username:"member",password:"reset-fixture-password"});
    await api(changed.token).auth.changePassword.mutate({oldPassword:"reset-fixture-password",newPassword:"changed-fixture-password"});
    await expect(api(changed.token).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
  });
  it("refuses admin-only operations from an approved ordinary member",async()=>{
    const user=addUser("member");const member=api(await login("member"));
    await expect(member.userAdmin.disable.mutate({id:user.id})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    expect(db.select().from(schema.users).where(eq(schema.users.id,user.id)).get()?.status).toBe("approved");
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
  });
  it("prevents the only admin from disabling or demoting itself without adding an audit",async()=>{
    const user=addUser("admin","admin");const admin=api(await login("admin"));
    await expect(admin.userAdmin.disable.mutate({id:user.id})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    await expect(admin.userAdmin.setRole.mutate({id:user.id,role:"user"})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    expect(db.select().from(schema.users).get()).toMatchObject({status:"approved",role:"admin",tokenVersion:0});
    expect(sqlite.pragma("quick_check",{simple:true})).toBe("ok");
    expect(sqlite.pragma("foreign_key_check")).toHaveLength(0);
  });
  it("keeps upload unauthenticated checks and unknown API routes on their real HTTP boundaries",async()=>{
    expect((await app.request("/api/project-files/upload",{method:"POST"})).status).toBe(401);
    const missing=await app.request("/api/does-not-exist",{headers:{accept:"text/html"}});
    expect(missing.status).toBe(404);expect(missing.headers.get("content-type")).toContain("application/json");
  });
});
