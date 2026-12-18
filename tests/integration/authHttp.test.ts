import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { and, eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { accessRequestSchema } from "@db/access-request-schema";
import { REQUIREMENT_STAGES } from "@contracts/requirementStage";
import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken, verifyAccessToken } from "../../api/services/authToken";
import { hashPasswordSync } from "../../api/services/passwords";
import { createHash, randomUUID } from "node:crypto";
import { clearAccountFailures, recordPasswordFailure } from "../../api/services/passwordAttempts";

// No mocked context, account service, JWT, database, or business API.
// Requests go through Hono + tRPC HTTP serialization + createContext.
// This in-process HTTP-adapter test is not a TCP or browser E2E test.
const app=createApp(), db=getDb(), sqlite=getSqliteClient();
const password="test-fixture-password-123";
function api(token?:string, observeResponse?:(response:Response)=>void) {
  return createTRPCProxyClient<AppRouter>({links:[httpBatchLink({
    url:"http://fixture.invalid/api/trpc",transformer:superjson,
    headers:token?{Authorization:`Bearer ${token}`}:{},
    fetch:async (input,init)=>{
      const response=await app.fetch(new Request(String(input),init));
      observeResponse?.(response);
      return response;
    },
  })]});
}
function addUser(username:string,role="user",status="approved") {
  return db.insert(schema.users).values({username,role,status,passwordHash:hashPasswordSync(password)}).returning().get();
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
  it("restricts a fresh default-password session while an existing session can finish work", async () => {
    const user = addUser("试用管理员", "admin");
    const other = addUser("另一成员");
    const otherToken = await login(other.username);
    db.update(schema.users).set({ passwordHash: hashPasswordSync("1234") }).where(eq(schema.users.id, user.id)).run();
    const old = await issueAccessToken(user.id, user.tokenVersion);
    const limited = await api().auth.login.mutate({ username: user.username, password: "1234" });
    expect(limited.user.passwordChangeOnly).toBe(true);
    expect(await verifyAccessToken(limited.token)).toBeNull();
    expect(await verifyAccessToken(limited.token.slice(4))).toBeNull();
    expect(await api(old).userAdmin.pendingCount.query()).toBeDefined();
    await expect(api(limited.token).userAdmin.pendingCount.query()).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(api(limited.token).customer.list.query()).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    for (const [method, url] of [["GET", "/api/project-files/1/download"], ["POST", "/api/project-files/upload"]]) {
      expect((await app.request(url, { method, headers: { Authorization: `Bearer ${limited.token}` } })).status).toBe(401);
    }
    const newPassword = " 一个可以包含空格和汉字的较长测试口令 2026! ";
    const change = (oldPassword: string, next: string) => api(limited.token).auth.changePassword.mutate({ oldPassword, newPassword: next });
    await expect(change("输错了", newPassword)).rejects.toThrow("原密码错误");
    await expect(change("1234", "P@ssw0rd123")).rejects.toThrow("太容易猜到");
    await change("1234", newPassword);
    await expect(api(old).auth.me.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(api(limited.token).auth.me.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(api().auth.login.mutate({ username: user.username, password: "1234" })).rejects.toThrow();
    const fresh = await api().auth.login.mutate({ username: user.username, password: newPassword });
    expect(fresh.user.passwordChangeOnly).toBe(false);
    await expect(api(fresh.token).auth.changePassword.mutate({oldPassword: newPassword, newPassword})).rejects.toThrow("新密码不能与原密码相同");
    expect((await api(otherToken).auth.me.query()).user.id).toBe(other.id);
  });
  it("requires a flagged account to change a non-default password before using project APIs",async()=>{
    const user=addUser("forced-password-change");
    db.update(schema.users).set({mustChangePassword:true}).where(eq(schema.users.id,user.id)).run();
    const limited=await api().auth.login.mutate({username:user.username,password});
    expect(limited.user.passwordChangeOnly).toBe(true);
    expect(await verifyAccessToken(limited.token)).toBeNull();
    expect(await verifyAccessToken(limited.token,true)).toMatchObject({userId:user.id,tokenVersion:user.tokenVersion,passwordChangeOnly:true});
    expect((await api(limited.token).auth.me.query()).user).toMatchObject({id:user.id,passwordChangeOnly:true});
    await expect(api(limited.token).project.list.query({})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    await expect(api(limited.token).project.getOverview.query({projectId:999999})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});

    const newPassword="ChangedForcedFixture2026!";
    await expect(api(limited.token).auth.changePassword.mutate({oldPassword:password,newPassword})).resolves.toMatchObject({success:true});
    expect(db.select().from(schema.users).where(eq(schema.users.id,user.id)).get()).toMatchObject({mustChangePassword:false,tokenVersion:user.tokenVersion+1});
    await expect(api(limited.token).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    const fresh=await api().auth.login.mutate({username:user.username,password:newPassword});
    expect(fresh.user.passwordChangeOnly).toBe(false);
    expect((await api(fresh.token).project.list.query({})).items).toEqual([]);
  });
  it.each(["林", "林".repeat(51)])("rejects out-of-range registration names", async username => {
    await expect(api().auth.register.mutate({ username, password }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  });

  it("registers a two-character name once and allows login after approval", async () => {
    const username = "林舟";
    const register = () => api().auth.register.mutate({ username, password });
    await expect(register()).resolves.toMatchObject({ success: true });
    // 防枚举：重复注册同名账号返回与首次相同的成功文案，不再抛“用户名已存在”。
    await expect(register()).resolves.toMatchObject({ success: true, message: expect.stringContaining("注册申请已提交") });
    await expect(login(username)).rejects.toThrow("待管理员审批");

    addUser("fixture-admin", "admin");
    const admin = api(await login("fixture-admin"));
    const pending = await admin.userAdmin.pendingList.query();
    const account = pending.find(row => row.username === username);
    if (!account) throw Error("Expected the new account in the approval list");
    await admin.userAdmin.approve.mutate({ id: account.id });
    expect((await api(await login(username)).auth.me.query()).user.id).toBe(account.id);
  });

  it.each([
    ["approve","pending","approved"],["approve","approved",null],["approve","rejected","approved"],["approve","disabled",null],
    ["reject","pending","rejected"],["reject","approved",null],["reject","rejected",null],["reject","disabled",null],
    ["disable","pending",null],["disable","approved","disabled"],["disable","rejected",null],["disable","disabled",null],
    ["enable","pending",null],["enable","approved",null],["enable","rejected",null],["enable","disabled","approved"],
  ] as const)("applies %s to %s only when the business matrix allows it",async(action,status,next)=>{
    addUser("matrix-admin","admin");const target=addUser("matrix-target","user",status);
    const admin=api(await login("matrix-admin"));
    const request=admin.userAdmin[action].mutate({id:target.id});
    if(next)await expect(request).resolves.toMatchObject({success:true,status:next});
    else await expect(request).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    expect(db.select().from(schema.users).where(eq(schema.users.id,target.id)).get()).toMatchObject({status:next ?? status,tokenVersion:next?1:0});
    const audits=db.select().from(schema.auditLogs).all();
    expect(audits).toHaveLength(next?1:0);
    expect(JSON.stringify(audits)).not.toContain(target.passwordHash);
  });
  it("returns not found for a nonexistent account without writing an audit",async()=>{
    addUser("missing-target-admin","admin");
    await expect(api(await login("missing-target-admin")).userAdmin.disable.mutate({id:999999})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
  });
  it("keeps public ping readable but rejects missing and malformed tokens",async()=>{
    expect((await api().ping.query()).ok).toBe(true);
    await expect(api().auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    await expect(api("not-a-token").auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
  });
  it.each([
    ["pending","账号待管理员审批，暂时无法登录"],
    ["rejected","注册申请已被拒绝，请联系管理员"],
    ["disabled","账号已被禁用，请联系管理员"],
    ["unexpected-status","账号当前不可登录，请联系管理员"],
  ])("blocks login for %s accounts before upgrading a legacy hash",async(status,message)=>{
    const legacyHash=createHash("sha256").update(password+"ai-fde-salt-2026").digest("hex");
    const user=db.insert(schema.users).values({username:"blocked-account",status,passwordHash:legacyHash}).returning().get();
    const responses:Response[]=[];
    await expect(api(undefined,response=>responses.push(response)).auth.login.mutate({username:user.username,password}))
      .rejects.toMatchObject({message,data:{code:"UNAUTHORIZED"}});
    expect(responses).toHaveLength(1);
    expect(responses[0].headers.get("set-cookie")).toBeNull();
    expect(db.select().from(schema.loginLogs).get()).toMatchObject({userId:user.id,username:user.username,success:0});
    expect(db.select().from(schema.users).where(eq(schema.users.id,user.id)).get()?.passwordHash).toBe(legacyHash);
  });
  it.each([false,true])("keeps bad credentials generic and cookie-free (account exists: %s)",async(exists)=>{
    // A pending account must not reveal its status before password verification.
    const user=exists?addUser("bad-credentials","user","pending"):undefined;
    const responses:Response[]=[];
    try {
      await expect(api(undefined,response=>responses.push(response)).auth.login.mutate({username:"bad-credentials",password:"wrong-fixture-password"}))
        .rejects.toMatchObject({message:"用户名或密码错误",data:{code:"UNAUTHORIZED"}});
      expect(responses).toHaveLength(1);
      expect(responses[0].headers.get("set-cookie")).toBeNull();
      const logs=db.select().from(schema.loginLogs).all();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({userId:user?.id ?? null,username:"bad-credentials",success:0});
      expect(JSON.stringify(logs)).not.toContain("wrong-fixture-password");
      if(user)expect(db.select().from(schema.users).get()?.passwordHash).toBe(user.passwordHash);
    } finally {
      if(user)clearAccountFailures(user.id);
    }
  });
  it("upgrades a valid legacy hash and returns the existing login payload and browser cookie",async()=>{
    const legacyHash=createHash("sha256").update(password+"ai-fde-salt-2026").digest("hex");
    const user=db.insert(schema.users).values({username:"legacy-login",passwordHash:legacyHash,status:"approved",displayName:"Legacy fixture",realName:"Synthetic member",source:"local",role:"user",tokenVersion:3}).returning().get();
    const responses:Response[]=[];
    const signedIn=await api(undefined,response=>responses.push(response)).auth.login.mutate({username:user.username,password});
    expect(signedIn.user).toEqual({id:user.id,username:user.username,displayName:user.displayName,realName:user.realName,source:user.source,role:user.role,passwordChangeOnly:false});
    expect(Object.keys(signedIn).sort()).toEqual(["token","user"]);
    expect(await verifyAccessToken(signedIn.token)).toMatchObject({userId:user.id,tokenVersion:3});
    expect(responses).toHaveLength(1);
    const cookie=responses[0].headers.get("set-cookie");
    expect(cookie).toContain(`ai_fde_token=${encodeURIComponent(signedIn.token)}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const upgraded=db.select().from(schema.users).get()!;
    expect(upgraded.passwordHash).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(upgraded.tokenVersion).toBe(user.tokenVersion);
    expect(db.select().from(schema.loginLogs).get()).toMatchObject({userId:user.id,username:user.username,success:1});
    const logs=JSON.stringify(db.select().from(schema.loginLogs).all());
    expect(logs).not.toContain(password);
    expect(logs).not.toContain(legacyHash);
    expect(logs).not.toContain(upgraded.passwordHash);
    // A second valid login uses scrypt without replacing the stored hash again.
    expect((await api().auth.login.mutate({username:user.username,password})).user).toEqual(signedIn.user);
    expect(db.select().from(schema.users).get()?.passwordHash).toBe(upgraded.passwordHash);
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(2);
  });
  it("keeps the attempt-limit error and emits neither a cookie nor another login log",async()=>{
    const user=addUser("limited-login");
    // Seed only the existing limiter state; password login still crosses real HTTP.
    for(let attempt=0;attempt<8;attempt++)recordPasswordFailure(user.id,"");
    const responses:Response[]=[];
    try {
      await expect(api(undefined,response=>responses.push(response)).auth.login.mutate({username:user.username,password}))
        .rejects.toMatchObject({data:{code:"TOO_MANY_REQUESTS"}});
      expect(responses).toHaveLength(1);
      expect(responses[0].headers.get("set-cookie")).toBeNull();
      expect(db.select().from(schema.loginLogs).all()).toHaveLength(0);
      expect(db.select().from(schema.users).get()?.passwordHash).toBe(user.passwordHash);
    } finally {
      clearAccountFailures(user.id);
    }
  });
  it("clears account failures after a successful password login",async()=>{
    const user=addUser("clear-login-failures");
    try {
      for(let round=0;round<2;round++) {
        for(let attempt=0;attempt<7;attempt++)recordPasswordFailure(user.id,"");
        expect((await api().auth.login.mutate({username:user.username,password})).user.id).toBe(user.id);
      }
      expect(db.select().from(schema.loginLogs).all()).toHaveLength(2);
    } finally {
      clearAccountFailures(user.id);
    }
  });
  it("keeps invalid login input at the HTTP boundary without logs or cookies",async()=>{
    const responses:Response[]=[];
    await expect(api(undefined,response=>responses.push(response)).auth.login.mutate({username:"invalid-login",password:123} as never))
      .rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    expect(responses).toHaveLength(1);
    expect(responses[0].headers.get("set-cookie")).toBeNull();
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(0);
  });
  it("sets no cookie when success logging fails, preserving the existing earlier hash upgrade",async()=>{
    const legacyHash=createHash("sha256").update(password+"ai-fde-salt-2026").digest("hex");
    const user=db.insert(schema.users).values({username:"log-failure-login",passwordHash:legacyHash,status:"approved"}).returning().get();
    sqlite.exec("CREATE TRIGGER fixture_login_log_failure BEFORE INSERT ON login_logs BEGIN SELECT RAISE(ABORT, 'fixture login log failure'); END");
    const responses:Response[]=[];
    await expect(api(undefined,response=>responses.push(response)).auth.login.mutate({username:user.username,password}))
      .rejects.toMatchObject({data:{code:"INTERNAL_SERVER_ERROR"}});
    expect(responses).toHaveLength(1);
    expect(responses[0].headers.get("set-cookie")).toBeNull();
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(0);
    expect(db.select().from(schema.users).get()).toMatchObject({tokenVersion:user.tokenVersion,passwordHash:expect.stringMatching(/^scrypt:/)});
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
    await admin.userAdmin.setRole.mutate({id:user.id,role:"user"});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    old=await login("member");
    await admin.userAdmin.resetPassword.mutate({id:user.id,newPassword:"ResetFixture2026!"});
    await expect(api(old).auth.me.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    const changed=await api().auth.login.mutate({username:"member",password:"ResetFixture2026!"});
    expect(changed.user.passwordChangeOnly).toBe(true);
    await api(changed.token).auth.changePassword.mutate({oldPassword:"ResetFixture2026!",newPassword:"ChangedFixture2026!"});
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

function projectFixture() {
  const admin=addUser("project-admin","admin");
  const owner=addUser("project-owner"), member=addUser("project-member"), viewer=addUser("team-viewer");
  const group=db.insert(schema.customerGroups).values({name:"Synthetic customer",normalizedName:"synthetic-customer"}).returning().get();
  const project=db.insert(schema.projects).values({code:"FIXTURE-001",name:"Synthetic project",customerGroupId:group.id,ownerUserId:owner.id}).returning().get();
  for(const user of [owner,member])db.insert(schema.projectMembers).values({projectId:project.id,userId:user.id,role:user.id===owner.id?"owner":"developer",createdBy:admin.id}).run();
  const source=db.insert(schema.sourceDocuments).values({
    projectId:project.id,customerGroupId:group.id,sourceType:"meeting",title:"Public fixture title",summary:"Public fixture summary",
    contentText:"Private fixture body",externalUrl:"https://fixture.invalid/private",storageKey:"fixture-protected-key",originalFileName:"private-fixture.pdf",
    occurredAt:new Date("2026-11-01T00:00:00Z"),createdBy:member.id,
  }).returning().get();
  const input={projectId:project.id,title:"New fixture text",sourceType:"meeting" as const,contentText:"Synthetic new body",occurredAt:new Date("2026-11-02T00:00:00Z"),expectedProjectVersion:0};
  return {admin,owner,member,viewer,project,source,input};
}

it("keeps the approved project read-only after re-login and uses the transferred owner at decision time", async () => {
  sqlite.exec(accessRequestSchema);
  const f = projectFixture();
  const projectId = f.project.id;
  db.update(schema.projects).set({ accessLevel: "restricted" }).where(eq(schema.projects.id, projectId)).run();
  const applicant = api(await login(f.viewer.username));
  const old = api(await login(f.owner.username));
  const next = api(await login(f.member.username));
  const request = await applicant.accessRequest.submit.mutate({
    objectType: "project", objectId: projectId, code: f.project.code, reason: "合成交接",
  });
  if (request.status !== "pending") throw Error("missing pending application");
  const decision = { requestId: request.requestId, decision: "approved" as const };
  await old.project.transferOwner.mutate({ projectId, ownerUserId: f.member.id, expectedVersion: 0 });
  await expect(old.accessRequest.decide.mutate(decision)).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  await expect(applicant.project.get.query({ projectId })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  await next.accessRequest.decide.mutate(decision);
  const fresh = api(await login(f.viewer.username));
  const detail = await fresh.project.get.query({ projectId });
  expect(detail.abilities).toMatchObject({ canEdit: false, canManage: false });
  await expect(fresh.project.update.mutate({ projectId, expectedVersion: detail.project.version, name: "越权" }))
    .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  await expect(fresh.customerGroup.getMaster.query({ groupId: f.project.customerGroupId }))
    .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
});

describe("project catalog persistence through real HTTP", () => {
  it("transfers to a non-member atomically and updates management and membership", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username));
    const next = api(await login(f.viewer.username));
    const member = api(await login(f.member.username));
    const input = { projectId: f.project.id, ownerUserId: f.viewer.id, expectedVersion: 0 };
    await expect(member.project.transferOwner.mutate(input))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await owner.project.transferOwner.mutate(input);
    const detail = await next.project.get.query({ projectId: f.project.id });
    expect(detail.project.ownerUserId).toBe(f.viewer.id);
    expect(detail.abilities).toMatchObject({ canManage: true, canEdit: true });
    expect(detail.members.find(m => m.userId === f.owner.id)?.role).toBe("fde");
    expect(detail.members.find(m => m.userId === f.member.id)?.role).toBe("developer");
    expect(detail.members.find(m => m.userId === f.viewer.id)?.role).toBe("fde");
    expect((await owner.project.get.query({ projectId: f.project.id })).abilities.canManage).toBe(false);
    expect((await next.project.list.query({ ownerUserId: f.viewer.id })).items.map(p => p.id))
      .toContain(f.project.id);
    await expect(owner.project.transferOwner.mutate({ ...input, ownerUserId: f.owner.id, expectedVersion: 1 }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });

  it("keeps all writes rolled back on failure, rejects invalid users and stale versions", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username));
    const disabled = addUser("disabled-next-owner", "user", "disabled");
    const input = { projectId: f.project.id, ownerUserId: f.viewer.id, expectedVersion: 0 };
    await expect(owner.project.transferOwner.mutate({ ...input, ownerUserId: disabled.id }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(owner.project.transferOwner.mutate({ ...input, expectedVersion: 99 }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    sqlite.exec(`CREATE TEMP TRIGGER fail_catalog_event BEFORE INSERT ON domain_outbox
      WHEN NEW.event_type = 'project.owner_changed' BEGIN SELECT RAISE(ABORT, 'outbox failed'); END`);
    await expect(owner.project.transferOwner.mutate(input)).rejects.toThrow();
    expect(db.select().from(schema.projects).where(eq(schema.projects.id, f.project.id)).get())
      .toMatchObject({ ownerUserId: f.owner.id, version: 0 });
    expect(db.select().from(schema.projectMembers).all().map(m => [m.userId, m.role]))
      .toEqual([[f.owner.id, "owner"], [f.member.id, "developer"]]);
    expect(db.select().from(schema.projectStateHistory).all()).toHaveLength(0);
    expect(db.select().from(schema.auditLogs).all().filter(a => a.action === "project.owner_changed")).toHaveLength(0);
  });

  it("recovers the committed owner after a lost response without repeating the change", async () => {
    const f = projectFixture();
    const adminToken = await login(f.admin.username);
    const lost = api(adminToken, () => { throw Error("synthetic response lost"); });
    const admin = api(adminToken);
    const input = { projectId: f.project.id, ownerUserId: f.viewer.id, expectedVersion: 0 };
    await expect(lost.project.transferOwner.mutate(input)).rejects.toThrow();
    expect((await admin.project.get.query({ projectId: f.project.id })).project)
      .toMatchObject({ ownerUserId: f.viewer.id, version: 1 });
    await expect(admin.project.transferOwner.mutate(input))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(db.select().from(schema.projectStateHistory).all().filter(h => h.changeType === "owner_changed"))
      .toHaveLength(1);
  });

  it("promotes an existing observer when ownership is transferred", async () => {
    const f = projectFixture();
    db.insert(schema.projectMembers).values({
      projectId: f.project.id,
      userId: f.viewer.id,
      role: "observer",
      canViewConfidential: 0,
      createdBy: f.owner.id,
    }).run();
    db.update(schema.projects).set({ accessLevel: "confidential" })
      .where(eq(schema.projects.id, f.project.id)).run();
    const owner = api(await login(f.owner.username));
    const viewer = api(await login(f.viewer.username));
    await expect(viewer.project.transferOwner.mutate({
      projectId: f.project.id, ownerUserId: f.viewer.id, expectedVersion: 0,
    })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await owner.project.transferOwner.mutate({
      projectId: f.project.id, ownerUserId: f.viewer.id, expectedVersion: 0,
    });
    const detail = await viewer.project.get.query({ projectId: f.project.id });
    expect(detail.abilities).toMatchObject({ canManage: true, canEdit: true });
    expect(detail.members.find(m => m.userId === f.viewer.id))
      .toMatchObject({ role: "fde", canViewConfidential: 1 });
    const former = await owner.project.get.query({ projectId: f.project.id });
    expect(former.abilities).toMatchObject({ canManage: false, canEdit: true });
    expect(former.members.find(m => m.userId === f.owner.id))
      .toMatchObject({ role: "fde", canViewConfidential: 1 });
  });

  it("persists blocked separately from pause and validates project stages", async () => {
    const f = projectFixture();
    db.update(schema.projects).set({ businessType: "project" })
      .where(eq(schema.projects.id, f.project.id)).run();
    const projectStage = db.insert(schema.stages).values({ name: "程序开发", stageType: "project" }).returning().get();
    const opportunityStage = db.insert(schema.stages).values({ name: "商机阶段", stageType: "opportunity" }).returning().get();
    const owner = api(await login(f.owner.username));
    const member = api(await login(f.member.username));
    const stage = { projectId: f.project.id, expectedVersion: 0, stageId: projectStage.id, reason: "测试阶段" };
    await expect(owner.project.changeStage.mutate({ ...stage, stageId: opportunityStage.id }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await owner.project.changeStage.mutate(stage);
    await expect(member.project.changeBlocked.mutate({ projectId: f.project.id, blocked: true, expectedVersion: 1, reason: "测试" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await owner.project.changeBlocked.mutate({ projectId: f.project.id, blocked: true, expectedVersion: 1, reason: "测试" });
    expect((await member.project.get.query({ projectId: f.project.id })).project)
      .toMatchObject({ stageId: projectStage.id, status: "active", isBlocked: 1 });
    await expect(owner.project.changeBlocked.mutate({ projectId: f.project.id, blocked: false, expectedVersion: 1, reason: "测试" }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    await owner.project.changeBlocked.mutate({ projectId: f.project.id, blocked: false, expectedVersion: 2, reason: "解除" });
    expect((await member.project.get.query({ projectId: f.project.id })).project)
      .toMatchObject({ status: "active", isBlocked: 0 });
    await owner.project.changeBlocked.mutate({ projectId: f.project.id, blocked: true, expectedVersion: 3, reason: "再次受阻" });
    await owner.project.changeStatus.mutate({ projectId: f.project.id, status: "on_hold", expectedVersion: 4, reason: "暂停" });
    expect((await member.project.getOverview.query({ projectId: f.project.id })).project)
      .toMatchObject({ status: "on_hold", isBlocked: 0 });
    await expect(owner.project.changeBlocked.mutate({ projectId: f.project.id, blocked: true, expectedVersion: 5, reason: "测试" }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  });
});

describe("project read application compatibility through real HTTP", () => {
  it.each(["internal", "restricted", "confidential"] as const)(
    "keeps %s list/detail visibility, response fields and capabilities consistent",
    async accessLevel => {
      const f = projectFixture();
      const observer = addUser("read-observer");
      db.update(schema.projects).set({ accessLevel }).where(eq(schema.projects.id, f.project.id)).run();
      db.insert(schema.projectMembers).values({
        projectId: f.project.id, userId: observer.id, role: "observer",
        canViewConfidential: 1, createdBy: f.admin.id,
      }).run();
      const businessState = () => ({
        projects: db.select().from(schema.projects).all(),
        members: db.select().from(schema.projectMembers).all(),
        sources: db.select().from(schema.sourceDocuments).all(),
        history: db.select().from(schema.projectStateHistory).all(),
        actionItems: db.select().from(schema.actionItems).all(),
        planItems: db.select().from(schema.projectPlanItems).all(),
        milestones: db.select().from(schema.milestones).all(),
        weeklyProgress: db.select().from(schema.weeklyProgress).all(),
        aiCandidates: db.select().from(schema.projectAiCandidates).all(),
        risks: db.select().from(schema.projectRisks).all(),
        audit: db.select().from(schema.auditLogs).all(),
        events: db.select().from(schema.projectEvents).all(),
        outbox: db.select().from(schema.domainOutbox).all(),
      });
      const before = businessState();

      for (const user of [f.admin, f.owner, f.member, observer, f.viewer]) {
        const client = api(await login(user.username));
        const privileged = user.id === f.admin.id || user.id === f.owner.id;
        const readable = privileged || user.id === observer.id ||
          (user.id === f.member.id && accessLevel !== "confidential") ||
          (user.id === f.viewer.id && accessLevel === "internal");
        const listed = await client.project.list.query({ search: f.project.name });
        expect(listed.items.some(item => item.id === f.project.id)).toBe(readable);

        if (!readable) {
          for (const read of [client.project.get, client.project.getOverview]) {
            await expect(read.query({ projectId: f.project.id })).rejects.toMatchObject({
              data: { code: "NOT_FOUND" }, message: "项目不存在或无权访问",
            });
          }
          continue;
        }

        const detail = await client.project.get.query({ projectId: f.project.id });
        expect(Object.keys(detail).sort()).toEqual([
          "abilities", "customerName", "history", "members", "ownerName", "project", "stageColor", "stageName",
        ]);
        expect(detail).toMatchObject({
          project: { id: f.project.id, accessLevel, version: 0 },
          customerName: "Synthetic customer", ownerName: f.owner.username,
          stageName: null, stageColor: null, history: [],
          abilities: {
            canEdit: privileged || user.id === f.member.id,
            canManage: privileged,
          },
        });
        expect(detail.members.map(member => member.userId)).toEqual([f.owner.id, f.member.id, observer.id]);
        const overview = await client.project.getOverview.query({ projectId: f.project.id });
        expect(overview).toMatchObject({
          ...detail,
          counts: {
            actionItems: { total: 0, open: 0 },
            projectTasks: { total: 0, open: 0, inProgress: 0, blocked: 0, unassigned: 0 },
            milestones: { total: 0, upcoming: 0 }, weeklyProgress: 0,
            pendingAiCandidates: 0, openRisks: 0,
          },
        });
      }

      // Authentication may write login logs; project reads must not write business records.
      expect(businessState()).toEqual(before);
    }
  );

  it("scopes nonempty overview counts, history and members to the authorized project", async () => {
    const f = projectFixture();
    const foreignGroup = db.insert(schema.customerGroups).values({
      name: "Foreign overview customer", normalizedName: "foreign-overview-customer",
    }).returning().get();
    const foreignProject = db.insert(schema.projects).values({
      code: "OVERVIEW-FOREIGN", name: "Foreign overview project",
      customerGroupId: foreignGroup.id, ownerUserId: f.admin.id, accessLevel: "restricted",
    }).returning().get();
    const extraMember = addUser("foreign-overview-observer");
    for (const [user, role] of [[f.admin, "owner"], [f.viewer, "developer"], [extraMember, "observer"]] as const) {
      db.insert(schema.projectMembers).values({
        projectId: foreignProject.id, userId: user.id, role, createdBy: f.admin.id,
      }).run();
    }
    const foreignSource = db.insert(schema.sourceDocuments).values({
      projectId: foreignProject.id, customerGroupId: foreignGroup.id,
      sourceType: "meeting", title: "Foreign source", contentText: "Foreign fixture evidence",
      occurredAt: new Date("2026-11-03T00:00:00Z"), createdBy: f.admin.id,
    }).returning().get();
    const seedOverview = (
      project: typeof schema.projects.$inferSelect,
      sourceId: number,
      label: string,
      states: {
        actions: string[]; plans: string[]; milestones: string[];
        progress: number; candidates: string[]; risks: string[]; histories: number;
      },
    ) => {
      const visit = db.insert(schema.customers).values({
        slug: `overview-${project.id}`, name: `${label} visit`,
        data: {}, customerGroupId: project.customerGroupId,
      }).returning().get();
      for (const [i, status] of states.actions.entries()) db.insert(schema.actionItems).values({
        projectId: project.id, customerGroupId: project.customerGroupId, sourceVisitId: visit.id,
        fingerprint: `${label}-action-${i}`, content: `${label} action ${i}`, owner: "us", status,
      }).run();
      for (const [i, status] of states.plans.entries()) db.insert(schema.projectPlanItems).values({
        projectId: project.id, itemType: "task", code: `${label}-task-${i}`, title: `${label} task ${i}`,
        status, ownerUserId: status === "in_progress" ? project.ownerUserId : null,
        createdBy: project.ownerUserId,
      }).run();
      for (const [i, status] of states.milestones.entries()) db.insert(schema.milestones).values({
        projectId: project.id, customerGroupId: project.customerGroupId, customerId: visit.id,
        title: `${label} milestone ${i}`, date: "2026-11-30", status,
      }).run();
      for (let i = 0; i < states.progress; i++) db.insert(schema.weeklyProgress).values({
        projectId: project.id, customerId: visit.id, weekStart: "2026-11-23", ourAction: `${label} progress ${i}`,
      }).run();
      const run = db.insert(schema.projectAiRuns).values({
        projectId: project.id, sourceScopeJson: [sourceId], model: "offline-fixture",
        promptVersion: "overview-v1", inputHash: `${label}-input`, createdBy: project.ownerUserId,
      }).returning().get();
      for (const [i, status] of states.candidates.entries()) db.insert(schema.projectAiCandidates).values({
        projectId: project.id, aiRunId: run.id, candidateType: "requirement",
        payloadJson: { title: `${label} candidate ${i}` }, sourceDocumentId: sourceId,
        evidenceQuote: `${label} fixture evidence`, evidenceLocatorJson: {}, dedupeKey: `${label}-candidate-${i}`, status,
      }).run();
      for (const [i, status] of states.risks.entries()) db.insert(schema.projectRisks).values({
        projectId: project.id, code: `${label}-risk-${i}`, description: `${label} risk ${i}`,
        status, createdBy: project.ownerUserId,
      }).run();
      const historyIds: number[] = [];
      for (let i = 0; i < states.histories; i++) historyIds.push(db.insert(schema.projectStateHistory).values({
        projectId: project.id, changeType: "updated", reason: `${label}-history-${i}`,
        changedBy: project.ownerUserId,
      }).returning().get().id);
      return historyIds.reverse();
    };
    const ownHistory = seedOverview(f.project, f.source.id, "own", {
      actions: ["open", "in_progress", "done"], plans: ["in_progress", "blocked", "done"],
      milestones: ["upcoming", "done"], progress: 1,
      candidates: ["pending", "accepted"], risks: ["open", "closed"], histories: 1,
    });
    const foreignHistory = seedOverview(foreignProject, foreignSource.id, "foreign", {
      actions: ["open", "open", "open", "in_progress", "done"],
      plans: ["not_started", "not_started", "blocked", "blocked", "done"],
      milestones: ["upcoming", "upcoming", "upcoming", "done"], progress: 2,
      candidates: ["pending", "pending", "pending", "rejected"],
      risks: ["open", "open", "in_progress", "closed"], histories: 2,
    });
    const member = api(await login(f.member.username));
    const own = await member.project.getOverview.query({ projectId: f.project.id });
    expect(own.customerName).toBe("Synthetic customer");
    expect(own.ownerName).toBe(f.owner.username);
    expect(own.members.map(row => row.userId)).toEqual([f.owner.id, f.member.id]);
    expect(own.history.map(row => row.id)).toEqual(ownHistory);
    expect(own.history.every(row => row.projectId === f.project.id)).toBe(true);
    expect(own.counts).toEqual({
      actionItems: { total: 3, open: 2 },
      projectTasks: { total: 3, open: 2, inProgress: 1, blocked: 1, unassigned: 1 },
      milestones: { total: 2, upcoming: 1 }, weeklyProgress: 1, pendingAiCandidates: 1, openRisks: 1,
    });
    const foreign = await api(await login(f.admin.username)).project.getOverview.query({ projectId: foreignProject.id });
    expect(foreign.customerName).toBe("Foreign overview customer");
    expect(foreign.ownerName).toBe(f.admin.username);
    expect(foreign.members.map(row => row.userId)).toEqual([f.admin.id, f.viewer.id, extraMember.id]);
    expect(foreign.history.map(row => row.id)).toEqual(foreignHistory);
    expect(foreign.history.every(row => row.projectId === foreignProject.id)).toBe(true);
    expect(foreign.counts).toEqual({
      actionItems: { total: 5, open: 4 },
      projectTasks: { total: 5, open: 4, inProgress: 0, blocked: 2, unassigned: 4 },
      milestones: { total: 4, upcoming: 3 }, weeklyProgress: 2, pendingAiCandidates: 3, openRisks: 3,
    });
    await expect(member.project.getOverview.query({ projectId: foreignProject.id }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" }, message: "项目不存在或无权访问" });
  });

  it("keeps project filters and cursor pagination while excluding unrelated matches", async () => {
    const f = projectFixture();
    const addProject = (code: string, extra: Partial<typeof schema.projects.$inferInsert> = {}) =>
      db.insert(schema.projects).values({
        code, name: `Read fixture ${code}`, customerGroupId: f.project.customerGroupId,
        ownerUserId: f.owner.id, businessType: "project", status: "active", ...extra,
      }).returning().get();
    const first = addProject("READ-A"), second = addProject("READ-B");
    addProject("READ-HOLD", { status: "on_hold" });
    addProject("READ-OPPORTUNITY", { businessType: "opportunity" });
    addProject("READ-OTHER-OWNER", { ownerUserId: f.admin.id });
    const client = api(await login(f.owner.username));
    const input = {
      search: "Read fixture", businessType: "project" as const,
      status: "active" as const, ownerUserId: f.owner.id, limit: 1,
    };
    const page1 = await client.project.list.query(input);
    expect(page1.items.map(item => item.id)).toEqual([second.id]);
    expect(page1.nextCursor).toBe(second.id);
    const page2 = await client.project.list.query({ ...input, cursor: page1.nextCursor });
    expect(page2.items.map(item => item.id)).toEqual([first.id]);
    expect(page2.nextCursor).toBeUndefined();
  });

  it("preserves unauthenticated, invalid-id and missing-project error boundaries", async () => {
    const f = projectFixture();
    await expect(api().project.list.query({})).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(api().project.availableMembers.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    for (const read of [api().project.get, api().project.getOverview]) {
      await expect(read.query({ projectId: f.project.id })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    }
    const client = api(await login(f.viewer.username));
    for (const read of [client.project.get, client.project.getOverview]) {
      for (const projectId of [0, -1, 1.5]) {
        await expect(read.query({ projectId })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
      }
      await expect(read.query({ projectId: f.project.id + 9999 })).rejects.toMatchObject({
        data: { code: "NOT_FOUND" }, message: "项目不存在或无权访问",
      });
    }
  });
});

describe("manual requirement title advisories through real HTTP", () => {
  it("matches the whole project with trim-only equality and preserves create/update results", async () => {
    const f = projectFixture();
    const member = api(await login(f.member.username));
    const projectId = f.project.id;
    const foreign = db.insert(schema.projects).values({
      code: "FOREIGN", name: "Other project", ownerUserId: f.admin.id,
      customerGroupId: f.project.customerGroupId, accessLevel: "restricted",
    }).returning().get();
    // Include stored titles from before the manual editor trimmed its input.
    db.insert(schema.requirements).values([
      { projectId, code: "REQ-010", title: "\tAPI 导入　", createdBy: f.member.id },
      { projectId, code: "REQ-011", title: "API 导入", createdBy: f.member.id },
      { projectId, code: "REQ-012", title: "api 导入", createdBy: f.member.id },
      { projectId, code: "REQ-013", title: "API  导入", createdBy: f.member.id },
      { projectId: foreign.id, code: "REQ-099", title: "API 导入", createdBy: f.admin.id },
      { projectId: foreign.id, code: "REQ-100", title: "其他项目独有", createdBy: f.admin.id },
    ]).run();

    const created = await member.requirement.create.mutate({
      projectId, title: "　API 导入 ", expectedProjectVersion: 0,
    });
    expect(created).toMatchObject({
      code: "REQ-014", title: "API 导入", version: 0, duplicateCodes: ["REQ-010", "REQ-011"],
    });
    const rename = { requirementId: created.id, expectedVersion: 0, expectedProjectVersion: 1 };
    const unique = await member.requirement.update.mutate({ ...rename, title: "其他项目独有" });
    expect(unique).toMatchObject({ id: created.id, version: 1, duplicateCodes: [] });
    expect(await member.requirement.duplicateTitleCodes.query({
      projectId, title: unique.title, excludeRequirementId: unique.id,
    })).toEqual([]);
    await expect(member.requirement.update.mutate({ ...rename, expectedProjectVersion: 2, title: "旧版本" }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    const again = await member.requirement.update.mutate({
      requirementId: unique.id, expectedVersion: 1, expectedProjectVersion: 2, title: " API 导入 ",
    });
    expect(again).toMatchObject({ version: 2, duplicateCodes: ["REQ-010", "REQ-011"] });
    expect((await member.project.get.query({ projectId })).project.version).toBe(3);
    await expect(member.requirement.duplicateTitleCodes.query({ projectId: foreign.id, title: "API 导入" }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  });

  it("reports another member's committed code after a stale add without writing again", async () => {
    const f = projectFixture();
    const member = api(await login(f.member.username));
    const owner = api(await login(f.owner.username));
    const input = { projectId: f.project.id, title: "新需求", expectedProjectVersion: 0 };
    const first = await owner.requirement.create.mutate(input);
    expect(first.duplicateCodes).toEqual([]);
    await expect(member.requirement.create.mutate(input))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(await member.requirement.duplicateTitleCodes.query({
      projectId: input.projectId, title: input.title,
    })).toEqual([first.code]);
    expect(await member.requirement.list.query({ projectId: input.projectId })).toHaveLength(1);
    expect((await owner.project.get.query({ projectId: input.projectId })).project.version).toBe(1);
  });
});

describe("real HTTP project data boundaries",()=>{
  it("allows admin, owner and member raw access while ordinary team members only receive summaries",async()=>{
    const f=projectFixture();
    for(const user of [f.admin,f.owner,f.member]) {
      const result=await api(await login(user.username)).projectMemory.listSources.query({projectId:f.project.id});
      expect(result.canReadRaw).toBe(true);
      expect(result.items[0].contentText).toBe("Private fixture body");
    }
    const viewer=api(await login(f.viewer.username));
    const result=await viewer.projectMemory.listSources.query({projectId:f.project.id});
    expect(result.canReadRaw).toBe(false);
    expect(result.items[0]).toMatchObject({title:"Public fixture title",summary:"Public fixture summary",contentText:null,externalUrl:null,storageKey:null,originalFileName:null});
    expect(JSON.stringify(result)).not.toContain("Private fixture body");
    expect(JSON.stringify(result)).not.toContain("fixture-protected-key");
  });
  it("denies unrelated users private-project data and protected downloads",async()=>{
    const f=projectFixture();const token=await login(f.viewer.username);
    const response=await app.request(`/api/project-files/${f.source.id}/download`,{headers:{Authorization:`Bearer ${token}`}});
    expect(response.status).toBe(403);
    db.update(schema.projects).set({accessLevel:"restricted"}).where(eq(schema.projects.id,f.project.id)).run();
    await expect(api(token).projectMemory.listSources.query({projectId:f.project.id})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    const foreign=db.insert(schema.projects).values({code:"FIXTURE-002",name:"Unrelated private project",customerGroupId:f.project.customerGroupId,ownerUserId:f.admin.id,accessLevel:"restricted"}).returning().get();
    await expect(api(await login(f.member.username)).projectMemory.listSources.query({projectId:foreign.id})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
  });
  it("denies ordinary team writes without creating business, audit or outbox records",async()=>{
    const f=projectFixture();
    await expect(api(await login(f.viewer.username)).projectMemory.createTextSource.mutate(f.input)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    expect(db.select().from(schema.projectEvents).all()).toHaveLength(0);
    expect(db.select().from(schema.domainOutbox).all()).toHaveLength(0);
    expect(db.select().from(schema.projects).get()).toMatchObject({version:0,memoryRevision:0});
  });
  it("commits member writes with audit/event/outbox/revision and rejects a stale retry without partial writes",async()=>{
    const f=projectFixture();const member=api(await login(f.member.username));
    const created=await member.projectMemory.createTextSource.mutate(f.input);
    expect(created.projectId).toBe(f.project.id);
    await expect(member.projectMemory.createTextSource.mutate({...f.input,title:"Stale retry"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(2);
    expect(db.select().from(schema.auditLogs).get()).toMatchObject({actorUserId:f.member.id,entityId:created.id,action:"source.created"});
    expect(db.select().from(schema.projectEvents).all()).toHaveLength(1);
    expect(db.select().from(schema.domainOutbox).all()).toHaveLength(1);
    expect(db.select().from(schema.projects).get()).toMatchObject({version:1,memoryRevision:1});
  });
  it("rolls back the entire write if the durable outbox cannot be saved",async()=>{
    const f=projectFixture();
    // Fault injection in the owned fixture database, not in the application.
    sqlite.exec("CREATE TRIGGER fixture_outbox_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'fixture outbox failure'); END");
    await expect(api(await login(f.member.username)).projectMemory.createTextSource.mutate(f.input)).rejects.toMatchObject({data:{code:"INTERNAL_SERVER_ERROR"}});
    expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(1);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    expect(db.select().from(schema.projectEvents).all()).toHaveLength(0);
    expect(db.select().from(schema.domainOutbox).all()).toHaveLength(0);
    expect(db.select().from(schema.projects).get()).toMatchObject({version:0,memoryRevision:0});
    expect(sqlite.pragma("quick_check",{simple:true})).toBe("ok");
    expect(sqlite.pragma("foreign_key_check")).toHaveLength(0);
  });
  it("does not expose browser task-result writes through the removed legacy route",async()=>{
    const user=addUser("fixture-browser");
    const response=await app.request("/api/trpc/generateTask.updateProgress",{
      method:"POST",headers:{Authorization:`Bearer ${await login(user.username)}`,"content-type":"application/json"},
      body:JSON.stringify({json:{id:1,status:"done",resultJson:{forged:true},rawResponse:"forged fixture"}}),
    });
    expect(response.status).toBe(404);
  });
  it.each(["owner","admin"] as const)("allows only a project %s or admin to confirm a requirement",async(role)=>{
    const f=projectFixture();
    const requirement=db.insert(schema.requirements).values({projectId:f.project.id,code:"REQ-FIXTURE-001",title:"Synthetic review",createdBy:f.member.id}).returning().get();
    const input={requirementId:requirement.id,expectedVersion:0,expectedProjectVersion:0,confirmationNote:"Synthetic human confirmation"};
    for(const user of [f.member,f.viewer])
      await expect(api(await login(user.username)).requirement.confirm.mutate(input)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    expect(db.select().from(schema.requirements).get()?.status).toBe("proposed");
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    const actor=f[role];
    await api(await login(actor.username)).requirement.confirm.mutate(input);
    expect(db.select().from(schema.requirements).get()).toMatchObject({status:"confirmed",version:1,confirmedBy:actor.id});
    expect(db.select().from(schema.projects).get()).toMatchObject({version:1,memoryRevision:1});
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
    expect(db.select().from(schema.projectEvents).all()).toHaveLength(1);
    expect(db.select().from(schema.domainOutbox).all()).toHaveLength(1);
  });
});

function projectWriteState() {
  return {
    projects: db.select().from(schema.projects).all(),
    members: db.select().from(schema.projectMembers).all(),
    sources: db.select().from(schema.sourceDocuments).all(),
    audits: db.select().from(schema.auditLogs).all(),
    history: db.select().from(schema.projectStateHistory).all(),
    events: db.select().from(schema.projectEvents).all(),
    outbox: db.select().from(schema.domainOutbox).all(),
    jobs: db.select().from(schema.backgroundJobs).all(),
  };
}

describe("manual requirements through real HTTP (#321)", () => {
  it.each(["admin", "owner", "member"] as const)(
    "lets %s submit, edit and create two linked tasks without additional confirmation",
    async role => {
      const f = projectFixture();
      const projectId = f.project.id;
      const actor = f[role];
      const writer = api(await login(actor.username));
      const reader = api(await login(f.viewer.username));
      const input = { projectId, expectedProjectVersion: 0, title: "手动录入" };
      const created = await writer.requirement.create.mutate(input);
      expect(created).toMatchObject({
        status: "confirmed", createdBy: actor.id, confirmedBy: actor.id,
        confirmationNote: null, confirmedAt: expect.any(Date), version: 0,
      });
      expect(created.confirmedAt).toEqual(created.createdAt);
      expect(db.select().from(schema.evidenceLinks).all()).toHaveLength(0);
      expect(db.select().from(schema.projectEvents).get()).toMatchObject({
        createdBy: actor.id, targetId: created.id, actionType: "requirement.created",
        metadataJson: { origin: "manual", status: "confirmed" }, occurredAt: created.createdAt,
      });
      expect(db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "requirement.created")).get())
        .toMatchObject({ actorUserId: actor.id, source: "human",
          afterJson: { status: "confirmed", origin: "manual", confirmedBy: actor.id } });
      await expect(writer.requirement.create.mutate(input))
        .rejects.toMatchObject({ data: { code: "CONFLICT" } });

      const requirementId = created.id;
      const edit = { requirementId, expectedVersion: 0, expectedProjectVersion: 1 };
      await writer.requirement.update.mutate({ ...edit, title: "已改名" });
      await writer.requirement.update.mutate({
        requirementId, expectedVersion: 1, expectedProjectVersion: 2, stage: "软件测试",
      });
      const history = await reader.requirement.history.query({ requirementId });
      expect(history).toMatchObject([
        { revision: 2, changedBy: actor.id, createdAt: expect.any(Date), changeReason: "",
          beforeJson: { stage: "产品定位" }, afterJson: { stage: "软件测试" } },
        { revision: 1, changedBy: actor.id, createdAt: expect.any(Date), changeReason: "",
          beforeJson: { title: "手动录入" }, afterJson: { title: "已改名" } },
      ]);
      const taskIds: number[] = [];
      for (const expectedProjectVersion of [3, 4]) {
        const request = { projectId, expectedProjectVersion, operationId: randomUUID(),
          tasks: [{ title: "新任务", requirementIds: [requirementId] }] };
        const [task] = await writer.projectPlan.createTasks.mutate(request);
        taskIds.push(task.id);
        expect(await writer.projectPlan.createTasks.mutate(request)).toMatchObject([{ id: task.id }]);
      }
      expect(new Set(taskIds).size).toBe(2);
      expect(await reader.requirement.list.query({ projectId })).toMatchObject([
        { id: requirementId, isManual: true, title: "已改名", stage: "软件测试", taskCount: 2 },
      ]);
      const plan = await reader.projectPlan.list.query({ projectId });
      expect(plan.unassignedTasks.map(task => task.id).sort()).toEqual(taskIds.sort());
      for (const task of plan.unassignedTasks) {
        expect(task.requirements).toMatchObject([{ id: requirementId }]);
        expect(task.title).toBe("新任务");
      }
      expect((await reader.project.get.query({ projectId })).project.version).toBe(5);
    }
  );

  it("does not widen mixed edits, observer or revoked access, even with forged source data", async () => {
    const f = projectFixture();
    const projectId = f.project.id;
    const owner = api(await login(f.owner.username));
    const editor = api(await login(f.member.username));
    const observer = api(await login(f.viewer.username));
    db.insert(schema.projectMembers).values({
      projectId, userId: f.viewer.id, role: "observer", createdBy: f.owner.id,
    }).run();
    const input = { projectId, expectedProjectVersion: 0, title: "仅手动" };
    await expect(observer.requirement.create.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const req = await editor.requirement.create.mutate(input);
    const edit = { requirementId: req.id, title: "尝试改名", expectedVersion: 0, expectedProjectVersion: 1 };
    const before = projectWriteState();
    await expect(observer.requirement.update.mutate(edit)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(observer.projectPlan.createTasks.mutate({
      projectId, expectedProjectVersion: 1, tasks: [{ title: "新任务", requirementIds: [req.id] }],
    })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const mixed = { ...edit, priority: "high" as const, isManual: true };
    await expect(editor.requirement.update.mutate({ ...mixed, changeReason: "无权变更优先级" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(owner.requirement.update.mutate(mixed)).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(projectWriteState()).toEqual(before);

    // Old manual creations lack metadata but have the same trusted event identity.
    db.update(schema.projectEvents).set({ metadataJson: null }).run();
    expect(await editor.requirement.list.query({ projectId })).toMatchObject([{ isManual: true }]);
    db.update(schema.projectEvents).set({ actionType: "candidate.accepted" }).run();
    const forged = { ...edit, isManual: true, origin: "manual" };
    await expect(editor.requirement.update.mutate(forged)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    db.update(schema.projects).set({ accessLevel: "restricted" }).where(eq(schema.projects.id, projectId)).run();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, f.member.id)).run();
    await expect(editor.requirement.create.mutate({ ...input, expectedProjectVersion: 1 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(editor.requirement.update.mutate(edit)).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    expect(db.select().from(schema.requirements).all()).toMatchObject([{ title: input.title, version: 0 }]);
  });

  it("rolls back the confirmed row, event, audit and version on outbox failure", async () => {
    const f = projectFixture();
    const writer = api(await login(f.member.username));
    const before = projectWriteState();
    sqlite.exec("CREATE TRIGGER fail_manual BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'manual rollback'); END");
    await expect(writer.requirement.create.mutate({
      projectId: f.project.id, expectedProjectVersion: 0, title: "回滚验收",
    })).rejects.toThrow();
    expect(projectWriteState()).toEqual(before);
    expect(db.select().from(schema.requirements).all()).toHaveLength(0);
  });
});

describe("shared requirement stages through real HTTP", () => {
  it("defaults new requirements and shares all seven stages without changing other fields or records", async () => {
    const f = projectFixture();
    const projectId = f.project.id;
    const projectStage = db.insert(schema.stages).values({ name: "程序开发", stageType: "project" }).returning().get();
    db.update(schema.projects).set({ stageId: projectStage.id }).where(eq(schema.projects.id, projectId)).run();
    const writer = api(await login(f.member.username));
    const reader = api(await login(f.owner.username));
    const first = await writer.requirement.create.mutate({ projectId, title: "第一条", priority: "high", expectedProjectVersion: 0 });
    const second = await writer.requirement.create.mutate({ projectId, title: "第二条", expectedProjectVersion: 1 });
    expect(first.stage).toBe("产品定位");
    expect(second).toMatchObject({ stage: "产品定位", priority: "medium" });

    let expectedVersion = first.version;
    let expectedProjectVersion = 2;
    for (const stage of [...REQUIREMENT_STAGES.slice(1), REQUIREMENT_STAGES[0]]) {
      const updated = await writer.requirement.update.mutate({
        requirementId: first.id, expectedVersion, expectedProjectVersion, stage,
      });
      expect(updated).toMatchObject({ stage, priority: "high", version: expectedVersion + 1 });
      const rows = await reader.requirement.list.query({ projectId });
      expect(rows.find(row => row.id === first.id)).toMatchObject({ stage, title: "第一条" });
      expect(rows.find(row => row.id === second.id)).toMatchObject({ stage: "产品定位", version: second.version });
      expectedVersion = updated.version;
      expectedProjectVersion++;
    }
    expect((await reader.project.get.query({ projectId })).project.stageId).toBe(projectStage.id);
  });

  it("keeps the saved stage on invalid, read-only, stale or reasonless writes and audits a confirmed change", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username));
    const member = api(await login(f.member.username));
    const viewer = api(await login(f.viewer.username));
    // Legacy draft with no trusted manual creation event: retain the original
    // confirmation, reason and revision checks even after manual creation changes.
    const requirement = db.insert(schema.requirements).values({
      projectId: f.project.id, code: "REQ-001", title: "阶段待确认", createdBy: f.member.id,
    }).returning().get();
    db.update(schema.projects).set({ version: 1 }).where(eq(schema.projects.id, f.project.id)).run();
    const input = {
      requirementId: requirement.id, expectedVersion: 0, expectedProjectVersion: 1, stage: "部署上线" as const,
    };
    await expect(viewer.requirement.update.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    // @ts-expect-error An untyped HTTP caller may submit an unknown phase.
    await expect(member.requirement.update.mutate({ ...input, stage: "unknown" })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await member.requirement.update.mutate(input);
    await expect(owner.requirement.update.mutate({ ...input, expectedProjectVersion: 2, stage: "软件测试" }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    const rename = await member.requirement.update.mutate({
      requirementId: requirement.id, expectedVersion: 1, expectedProjectVersion: 2, title: "已命名",
    });
    expect(rename.stage).toBe("部署上线");
    await owner.requirement.confirm.mutate({
      requirementId: requirement.id, expectedVersion: 2, expectedProjectVersion: 3, confirmationNote: "范围已确认",
    });
    const change = { ...input, expectedVersion: 3, expectedProjectVersion: 4, stage: "持续迭代" as const };
    await expect(member.requirement.update.mutate({ ...change, changeReason: "越权" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(owner.requirement.update.mutate(change)).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(await viewer.requirement.get.query({ requirementId: requirement.id }))
      .toMatchObject({ stage: "部署上线", version: 3 });
    const reason = "转入持续维护";
    await owner.requirement.update.mutate({ ...change, changeReason: reason });
    const snapshots = { beforeJson: { stage: "部署上线" }, afterJson: { stage: "持续迭代" } };
    expect(db.select().from(schema.requirementRevisions).all()).toMatchObject([
      { ...snapshots, changeReason: reason, changedBy: f.owner.id },
    ]);
    expect(db.select().from(schema.auditLogs).all()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actorUserId: f.owner.id, entityId: requirement.id, action: "requirement.updated",
        beforeJson: expect.objectContaining(snapshots.beforeJson), afterJson: expect.objectContaining(snapshots.afterJson),
      }),
    ]));
    expect((await viewer.requirement.get.query({ requirementId: requirement.id })).stage).toBe("持续迭代");

    const before = projectWriteState();
    sqlite.exec("CREATE TRIGGER requirement_stage_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'stage rollback'); END");
    await expect(owner.requirement.update.mutate({
      ...change, expectedVersion: 4, expectedProjectVersion: 5, stage: "需求分析", changeReason: "故障回滚",
    })).rejects.toThrow();
    expect(projectWriteState()).toEqual(before);
    expect(db.select().from(schema.requirementRevisions).all()).toHaveLength(1);
    expect(await viewer.requirement.get.query({ requirementId: requirement.id }))
      .toMatchObject({ stage: "持续迭代", version: 4 });
  });
});

describe("project update application compatibility through real HTTP",()=>{
  it("updates every ordinary field once while retaining the historical response metadata",async()=>{
    const f=projectFixture();
    db.update(schema.projects).set({memoryRevision:4,summaryStatus:"ready",updatedAt:new Date("2026-01-01T00:00:00Z")}).where(eq(schema.projects.id,f.project.id)).run();
    const before=db.select().from(schema.projects).where(eq(schema.projects.id,f.project.id)).get()!;
    const changes={
      name:"Updated fixture project",background:"Updated background",objective:null,scope:"Explicit scope",currentSituation:null,
      riskLevel:"high" as const,startAt:new Date("2026-11-01T00:00:00Z"),dueAt:null,
    };
    const client=api(await login(f.member.username));
    const input={projectId:f.project.id,expectedVersion:before.version,...changes};
    const saved=await client.project.update.mutate(input);
    // The existing response advances version only; refreshed memory metadata is a DB concern.
    expect(saved).toEqual({...before,...changes,version:before.version+1});
    const stored=db.select().from(schema.projects).where(eq(schema.projects.id,f.project.id)).get()!;
    expect(stored).toMatchObject({...changes,version:before.version+1,memoryRevision:before.memoryRevision+1,summaryStatus:"stale"});
    expect(stored.updatedAt!.getTime()).toBeGreaterThan(before.updatedAt!.getTime());
    const after=projectWriteState();
    expect(after.audits).toHaveLength(1);
    expect(after.audits[0]).toMatchObject({actorUserId:f.member.id,entityType:"project",entityId:f.project.id,action:"project.updated",source:"human"});
    expect(after.audits[0].beforeJson).toEqual(JSON.parse(JSON.stringify(before)));
    expect(after.audits[0].afterJson).toEqual(JSON.parse(JSON.stringify(saved)));
    expect(after.outbox).toHaveLength(1);
    expect(after.outbox[0]).toMatchObject({eventType:"project.updated",aggregateId:f.project.id,aggregateVersion:before.version+1,payloadJson:{projectId:f.project.id,changedFields:Object.keys(changes)}});
    expect(after.history).toHaveLength(0);
    expect(after.events).toHaveLength(0);
    expect(after.jobs).toHaveLength(0);
    await expect(client.project.update.mutate({...input,name:"Stale overwrite"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(projectWriteState()).toEqual(after);
  });

  it("keeps a committed update unique when the adapter loses its success response before an old-version retry",async()=>{
    const f=projectFixture(),token=await login(f.owner.username);
    const input={projectId:f.project.id,expectedVersion:f.project.version,name:"Committed before response loss",accessLevel:"restricted" as const};
    let observedStatus:number|undefined,discardedResponses=0;
    // The real handler commits first. Only this client's returned adapter response is lost.
    // This is not a TCP failure or browser recovery test.
    const lossyClient=api(token,response=>{
      observedStatus=response.status;
      discardedResponses++;
      throw new Error("Synthetic adapter response loss after commit");
    });
    await expect(lossyClient.project.update.mutate(input)).rejects.toThrow("Synthetic adapter response loss after commit");
    expect(observedStatus).toBe(200);
    expect(discardedResponses).toBe(1);
    const committed=projectWriteState();
    expect(committed.projects[0]).toMatchObject({id:f.project.id,name:input.name,accessLevel:input.accessLevel,version:f.project.version+1,memoryRevision:f.project.memoryRevision+1,summaryStatus:"stale"});
    expect(committed.audits).toHaveLength(1);
    expect(committed.audits[0]).toMatchObject({actorUserId:f.owner.id,entityId:f.project.id,action:"project.updated"});
    expect(committed.history).toHaveLength(1);
    expect(committed.history[0]).toMatchObject({projectId:f.project.id,changeType:"access_level_changed",changedBy:f.owner.id,afterJson:{accessLevel:input.accessLevel}});
    expect(committed.events).toHaveLength(1);
    expect(committed.events[0]).toMatchObject({projectId:f.project.id,actionType:"project.access_level_changed",uniqueKey:`project_state_history:${committed.history[0].id}`});
    expect(committed.outbox).toHaveLength(1);
    expect(committed.outbox[0]).toMatchObject({aggregateId:f.project.id,aggregateVersion:f.project.version+1,payloadJson:{projectId:f.project.id,changedFields:["name","accessLevel"]}});
    await expect(api(token).project.update.mutate(input)).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(projectWriteState()).toEqual(committed);
  });

  it.each(["owner","admin"] as const)("records an access-level update and all transaction side records for %s",async(role)=>{
    const f=projectFixture(),actor=f[role];
    const saved=await api(await login(actor.username)).project.update.mutate({projectId:f.project.id,expectedVersion:f.project.version,accessLevel:"confidential"});
    expect(saved).toEqual({...f.project,accessLevel:"confidential",version:f.project.version+1});
    const state=projectWriteState();
    expect(state.projects[0]).toMatchObject({accessLevel:"confidential",version:f.project.version+1,memoryRevision:f.project.memoryRevision+1,summaryStatus:"stale"});
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0]).toMatchObject({actorUserId:actor.id,entityId:f.project.id,action:"project.updated"});
    expect(state.history).toHaveLength(1);
    expect(state.history[0]).toMatchObject({projectId:f.project.id,changeType:"access_level_changed",changedBy:actor.id,beforeJson:{accessLevel:"internal"},afterJson:{accessLevel:"confidential"}});
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({projectId:f.project.id,createdBy:actor.id,actionType:"project.access_level_changed",uniqueKey:`project_state_history:${state.history[0].id}`});
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0]).toMatchObject({aggregateId:f.project.id,aggregateVersion:f.project.version+1,payloadJson:{projectId:f.project.id,changedFields:["accessLevel"]}});
  });

  it.each([undefined,"internal"] as const)("keeps empty updates write-free even for a stale version (access level: %s)",async(accessLevel)=>{
    const f=projectFixture();
    db.update(schema.projects).set({version:2}).where(eq(schema.projects.id,f.project.id)).run();
    const before=projectWriteState(),client=api(await login(f.member.username));
    for(const expectedVersion of [0,2]) {
      const result=await client.project.update.mutate({projectId:f.project.id,expectedVersion,...(accessLevel===undefined?{}:{accessLevel})});
      expect(result).toEqual(before.projects[0]);
      expect(projectWriteState()).toEqual(before);
    }
  });

  it("rolls back fields, revision, audit and access history when the outbox write fails",async()=>{
    const f=projectFixture(),client=api(await login(f.owner.username));
    const before=projectWriteState();
    // The fault belongs to the private fixture DB; every application statement stays real.
    sqlite.exec("CREATE TRIGGER fixture_project_update_outbox_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'fixture project update outbox failure'); END");
    await expect(client.project.update.mutate({projectId:f.project.id,expectedVersion:f.project.version,name:"Must roll back",accessLevel:"restricted"}))
      .rejects.toMatchObject({data:{code:"INTERNAL_SERVER_ERROR"}});
    expect(projectWriteState()).toEqual(before);
    expect(sqlite.pragma("quick_check",{simple:true})).toBe("ok");
    expect(sqlite.pragma("foreign_key_check")).toHaveLength(0);
  });

  it.each(["internal","restricted","confidential"] as const)("preserves the update permission matrix for %s projects",async(accessLevel)=>{
    const f=projectFixture(),observer=addUser("update-observer");
    db.update(schema.projects).set({accessLevel}).where(eq(schema.projects.id,f.project.id)).run();
    db.update(schema.projectMembers).set({canViewConfidential:1}).where(eq(schema.projectMembers.projectId,f.project.id)).run();
    db.insert(schema.projectMembers).values({projectId:f.project.id,userId:observer.id,role:"observer",canViewConfidential:1,createdBy:f.admin.id}).run();
    const clients={
      owner:api(await login(f.owner.username)),admin:api(await login(f.admin.username)),member:api(await login(f.member.username)),
      observer:api(await login(observer.username)),viewer:api(await login(f.viewer.username)),
    };
    for(const role of ["observer","viewer"] as const) {
      const before=projectWriteState();
      const code=role==="viewer" && accessLevel!=="internal"?"NOT_FOUND":"FORBIDDEN";
      // Authorization is required even for a no-op; it cannot bypass the resource boundary.
      for(const changes of [{},{name:"Unauthorized update"}]) {
        await expect(clients[role].project.update.mutate({projectId:f.project.id,expectedVersion:0,...changes})).rejects.toMatchObject({data:{code}});
        expect(projectWriteState()).toEqual(before);
      }
    }
    let version=f.project.version;
    for(const role of ["owner","admin","member"] as const) {
      const saved=await clients[role].project.update.mutate({projectId:f.project.id,expectedVersion:version,name:`Updated by ${role}`});
      expect(saved).toMatchObject({name:`Updated by ${role}`,version:++version});
    }
    const state=projectWriteState();
    expect(state.audits).toHaveLength(3);
    expect(state.outbox).toHaveLength(3);
    expect(state.history).toHaveLength(0);
    expect(state.events).toHaveLength(0);
    expect(state.projects[0]).toMatchObject({version,memoryRevision:3,accessLevel,name:"Updated by member"});
  });

  it("hides confidential projects from zero-grant members and observers for updates and no-ops",async()=>{
    const f=projectFixture(),observer=addUser("update-confidential-zero-grant");
    db.update(schema.projects).set({accessLevel:"confidential"}).where(eq(schema.projects.id,f.project.id)).run();
    db.update(schema.projectMembers).set({canViewConfidential:0}).where(eq(schema.projectMembers.projectId,f.project.id)).run();
    db.insert(schema.projectMembers).values({projectId:f.project.id,userId:observer.id,role:"observer",canViewConfidential:0,createdBy:f.admin.id}).run();
    const before=projectWriteState();
    for(const user of [f.member,observer]) {
      const client=api(await login(user.username));
      for(const changes of [{},{name:"Hidden project overwrite"}]) {
        await expect(client.project.update.mutate({projectId:f.project.id,expectedVersion:0,...changes}))
          .rejects.toMatchObject({data:{code:"NOT_FOUND"}});
        expect(projectWriteState()).toEqual(before);
      }
    }
  });

  it("keeps member access-level escalation and cross-project writes rejected without partial changes",async()=>{
    const f=projectFixture(),client=api(await login(f.member.username));
    const foreign=db.insert(schema.projects).values({code:"FIXTURE-FOREIGN",name:"Foreign restricted project",customerGroupId:f.project.customerGroupId,ownerUserId:f.viewer.id,accessLevel:"restricted"}).returning().get();
    const before=projectWriteState();
    await expect(client.project.update.mutate({projectId:f.project.id,expectedVersion:0,background:"Must not leak through",accessLevel:"restricted"}))
      .rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    for(const projectId of [foreign.id,999999])await expect(client.project.update.mutate({projectId,expectedVersion:0,name:"Cross-project overwrite"}))
      .rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    await expect(api().project.update.mutate({projectId:f.project.id,expectedVersion:0,name:"Unauthenticated overwrite"})).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
    await expect(client.project.update.mutate({projectId:f.project.id,expectedVersion:-1,name:"Invalid version"})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    expect(projectWriteState()).toEqual(before);
  });
});

it("allows legacy member saves while protecting visibility and concurrent edits", async () => {
  const owner = addUser("settings-owner");
  const member = addUser("settings-member");
  const group = db.insert(schema.customerGroups).values({name:"设置测试",normalizedName:"settings-test"}).returning().get();
  const ownerApi = api(await login(owner.username));
  const memberApi = api(await login(member.username));
  const project = await ownerApi.project.create.mutate({
    name: "设置测试项目", customerGroupId: group.id, ownerUserId: owner.id, businessType: "project",
  });
  db.insert(schema.projectMembers).values({projectId: project.id, userId: member.id, role:"fde", createdBy:owner.id}).run();
  const original = { projectId: project.id, expectedVersion: project.version };
  const saved = await memberApi.project.update.mutate({...original, background:"第一次修订", accessLevel:"internal"});
  expect(saved.version).toBe(project.version + 1);
  await expect(memberApi.project.update.mutate({...original, background:"过期覆盖"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
  const current = {projectId:project.id, expectedVersion:saved.version};
  await expect(memberApi.project.update.mutate({...current, background:"未授权修改", accessLevel:"restricted"})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
  expect((await ownerApi.project.get.query({projectId:project.id})).project).toMatchObject({
    background:"第一次修订", accessLevel:"internal", version:saved.version,
  });
  expect(await ownerApi.project.update.mutate({...current, accessLevel:"restricted"})).toMatchObject({accessLevel:"restricted"});
});


describe("shared project overview fields", () => {
  const fields = ["background", "objective", "scope", "acceptance"] as const;
  it.each(fields)("saves only %s, rejects over-limit input and preserves legacy long text", async field => {
    const f = projectFixture();
    const original = { background: "背".repeat(800), objective: "旧目标", scope: "旧范围", acceptance: "旧标准" };
    db.update(schema.projects).set(original).where(eq(schema.projects.id, f.project.id)).run();
    const writer = api(await login(f.member.username));
    const reader = api(await login(f.owner.username));
    const value = "𠮷".repeat(498) + "\n文";
    await writer.project.update.mutate({ projectId: f.project.id, expectedVersion: 0, [field]: value });
    expect((await reader.project.getOverview.query({projectId:f.project.id})).project)
      .toMatchObject({...original, [field]:value, version:1});
    const state = projectWriteState();
    await expect(writer.project.update.mutate({projectId:f.project.id,expectedVersion:1,[field]:value+" "}))
      .rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    await expect(writer.project.update.mutate({projectId:f.project.id,expectedVersion:0,[field]:"stale"}))
      .rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(projectWriteState()).toEqual(state);
    await writer.project.update.mutate({projectId:f.project.id,expectedVersion:1,[field]:null});
    expect((await reader.project.get.query({projectId:f.project.id})).project[field]).toBeNull();
  });

  it("rejects read-only writes and rolls back acceptance with its audit and outbox", async () => {
    const f = projectFixture();
    const viewer = api(await login(f.viewer.username));
    expect((await viewer.project.getOverview.query({projectId:f.project.id})).project.acceptance).toBeNull();
    await expect(viewer.project.update.mutate({projectId:f.project.id,expectedVersion:0,acceptance:"forbidden"}))
      .rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    const writer = api(await login(f.owner.username));
    const before = projectWriteState();
    sqlite.exec("CREATE TRIGGER acceptance_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'acceptance rollback'); END");
    await expect(writer.project.update.mutate({projectId:f.project.id,expectedVersion:0,acceptance:"must roll back"})).rejects.toThrow();
    expect(projectWriteState()).toEqual(before);
  });
});


describe("shared project key items through real HTTP", () => {
  const state = () => ({...projectWriteState(), keyItems:db.select().from(schema.projectKeyItems).all()});
  it("shares per-item edits, stable order and tombstoned deletion between independent accounts",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username)), b=api(await login(f.member.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"First"};
    const first=await a.project.createKeyItem.mutate(input);
    const second=await b.project.createKeyItem.mutate({...input,key:randomUUID(),text:"Second"});
    expect(await b.project.listKeyItems.query({projectId:f.project.id})).toEqual([first,second]);
    const edit={...input,text:"Member edit",expectedVersion:0,operationId:randomUUID()};
    const edited=await b.project.updateKeyItem.mutate(edit);
    await expect(a.project.updateKeyItem.mutate({...edit,text:"stale",operationId:randomUUID()})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    // Another item can still use its own v0 although project metadata has advanced.
    const editedSecond=await a.project.updateKeyItem.mutate({...edit,key:second.key,text:"Other item",operationId:randomUUID()});
    expect(await a.project.listKeyItems.query({projectId:f.project.id})).toEqual([edited,editedSecond]);
    const deleted=await a.project.deleteKeyItem.mutate({...input,expectedVersion:1,operationId:randomUUID()});
    expect(deleted.deletedAt).toBeInstanceOf(Date);
    expect(await b.project.listKeyItems.query({projectId:f.project.id})).toEqual([editedSecond]);
    await expect(b.project.updateKeyItem.mutate({...edit,expectedVersion:2,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect((await a.project.createKeyItem.mutate(input)).deletedAt).toBeInstanceOf(Date);
    expect(db.select().from(schema.projectKeyItems).all()).toHaveLength(2);
    expect((await a.project.get.query({projectId:f.project.id})).project).toMatchObject({version:5,memoryRevision:5});
  });
  it("validates 200 Unicode codepoints including whitespace before trimming, and isolates writes",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"𠮷".repeat(200)};
    await a.project.createKeyItem.mutate(input);
    await expect(a.project.createKeyItem.mutate({...input,key:randomUUID(),text:input.text+" "})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    await expect(a.project.updateKeyItem.mutate({...input,text:input.text+"\n",expectedVersion:0,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"BAD_REQUEST"}});
    const item=await a.project.updateKeyItem.mutate({...input,text:" 保留 ",expectedVersion:0,operationId:randomUUID()});
    expect(item.text).toBe("保留");
    expect((await a.project.listKeyItems.query({projectId:f.project.id}))).toHaveLength(1);
    const other=db.insert(schema.projects).values({code:"KEY-OTHER",name:"Other",customerGroupId:f.project.customerGroupId,ownerUserId:f.owner.id}).returning().get();
    expect(await a.project.getKeyItem.query({projectId:other.id,key:input.key})).toBeNull();
    await expect(a.project.updateKeyItem.mutate({...input,projectId:other.id,expectedVersion:0,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    await expect(a.project.deleteKeyItem.mutate({...input,projectId:other.id,expectedVersion:0,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    expect(await a.project.listKeyItems.query({projectId:other.id})).toEqual([]);
  });
  it("checks read and edit permissions on every operation including retries",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username)), viewer=api(await login(f.viewer.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"Permission protected"};
    await a.project.createKeyItem.mutate(input);
    expect(await viewer.project.listKeyItems.query({projectId:f.project.id})).toHaveLength(1);
    const writes={...input,expectedVersion:0,operationId:randomUUID()};
    await expect(viewer.project.createKeyItem.mutate({...input,key:randomUUID()})).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    await expect(viewer.project.updateKeyItem.mutate(writes)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    await expect(viewer.project.deleteKeyItem.mutate(writes)).rejects.toMatchObject({data:{code:"FORBIDDEN"}});
    db.update(schema.projects).set({accessLevel:"confidential"}).where(eq(schema.projects.id,f.project.id)).run();
    await expect(viewer.project.listKeyItems.query({projectId:f.project.id})).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    await expect(viewer.project.getKeyItem.query(input)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    await expect(viewer.project.createKeyItem.mutate(input)).rejects.toMatchObject({data:{code:"NOT_FOUND"}});
    await expect(api().project.listKeyItems.query({projectId:f.project.id})).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
  });
  it("rejects key reuse with another payload or creator and resolves simultaneous creation once",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username)), b=api(await login(f.member.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"Unique create"};
    const [one,two]=await Promise.all([a.project.createKeyItem.mutate(input),a.project.createKeyItem.mutate(input)]);
    expect(one).toEqual(two);
    const before=state();
    await expect(a.project.createKeyItem.mutate({...input,text:"Another payload"})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    await expect(b.project.createKeyItem.mutate(input)).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(state()).toEqual(before);
  });
  it("recovers all three lost responses by identity and operation without repeating side effects",async()=>{
    const f=projectFixture(), token=await login(f.owner.username), a=api(token);
    const lost=api(token,()=>{throw Error("synthetic response lost after commit");});
    const input={projectId:f.project.id,key:randomUUID(),text:"Response recovery"};
    await expect(lost.project.createKeyItem.mutate(input)).rejects.toThrow();
    expect(await a.project.getKeyItem.query(input)).toMatchObject({key:input.key,version:0});
    let before=state();await a.project.createKeyItem.mutate(input);expect(state()).toEqual(before);
    const update={...input,text:"Edited",expectedVersion:0,operationId:randomUUID()};
    await expect(lost.project.updateKeyItem.mutate(update)).rejects.toThrow();
    expect(await a.project.getKeyItem.query(input)).toMatchObject({text:"Edited",lastOperation:update.operationId,version:1});
    before=state();await a.project.updateKeyItem.mutate(update);expect(state()).toEqual(before);
    const remove={...input,expectedVersion:1,operationId:randomUUID()};
    await expect(lost.project.deleteKeyItem.mutate(remove)).rejects.toThrow();
    expect((await a.project.getKeyItem.query(input))?.deletedAt).toBeInstanceOf(Date);
    before=state();await a.project.deleteKeyItem.mutate(remove);expect(state()).toEqual(before);
    expect(await a.project.listKeyItems.query({projectId:f.project.id})).toEqual([]);
  });
  for(const action of ["create","update","delete"] as const) it("rolls back item, project revision, audit and event on "+action+" failure",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"Rollback"};
    if(action!=="create") await a.project.createKeyItem.mutate(input);
    const before=state();
    sqlite.exec("CREATE TEMP TRIGGER key_items_outbox_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT,'key item transaction failure'); END");
    try {
      const writes={...input,text:"Changed",expectedVersion:0,operationId:randomUUID()};
      await expect(action==="create" ? a.project.createKeyItem.mutate(input) : action==="update" ? a.project.updateKeyItem.mutate(writes) : a.project.deleteKeyItem.mutate(writes)).rejects.toThrow();
      expect(state()).toEqual(before);
    } finally { sqlite.exec("DROP TRIGGER key_items_outbox_failure"); }
  });
  it("rejects delete after another edit and accepts exactly one same-version writer",async()=>{
    const f=projectFixture(), a=api(await login(f.owner.username)), b=api(await login(f.member.username));
    const input={projectId:f.project.id,key:randomUUID(),text:"Race"};await a.project.createKeyItem.mutate(input);
    const writes={...input,expectedVersion:0,operationId:randomUUID()};
    const results=await Promise.allSettled([a.project.updateKeyItem.mutate({...writes,text:"A"}),b.project.updateKeyItem.mutate({...writes,operationId:randomUUID(),text:"B"})]);
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    await expect(a.project.deleteKeyItem.mutate({...writes,operationId:randomUUID()})).rejects.toMatchObject({data:{code:"CONFLICT"}});
    expect(await a.project.listKeyItems.query({projectId:f.project.id})).toHaveLength(1);
  });
});

describe("project technology stack through HTTP", () => {
  const row = (item: string) => ({
    id: randomUUID(), item, selection: "", version: "", purpose: "",
  });
  const state = () => ({
    ...projectWriteState(),
    stacks: db.select().from(schema.projectTechStacks).all(),
    receipts: db.select().from(schema.projectTechStackOperations).all(),
    stackAudits: db.select().from(schema.auditLogs)
      .where(eq(schema.auditLogs.entityType, "project_tech_stack")).all(),
  });

  it("shares the ordered table, atomically replaces rows, and scopes access by project", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username)).project;
    const viewer = api(await login(f.viewer.username)).project;
    const member = api(await login(f.member.username)).project;
    const projectId = f.project.id;
    const framework = { ...row("后端"), selection: "FastAPI", version: "1", purpose: "接口" };
    const storage = row("资料库");
    const input = { projectId, expectedVersion: 0, operationId: randomUUID(), rows: [framework, row(" "), storage] };
    expect(await viewer.getTechStack.query({ projectId })).toEqual({ version: 0, rows: [] });
    const first = { version: 1, rows: [framework, storage] };
    expect(await owner.saveTechStack.mutate(input)).toEqual(first);
    expect(await viewer.getTechStack.query({ projectId })).toEqual(first);
    await expect(viewer.saveTechStack.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

    const replacement = [{ ...storage, selection: "SQLite" }, row("前端")];
    const second = { version: 2, rows: replacement };
    expect(await member.saveTechStack.mutate({
      projectId, expectedVersion: 1, operationId: randomUUID(), rows: replacement,
    })).toEqual(second);
    expect(await owner.getTechStack.query({ projectId })).toEqual(second);
    const other = db.insert(schema.projects).values({
      customerGroupId: f.project.customerGroupId, code: "STACK-PRIVATE", name: "Private",
      ownerUserId: f.viewer.id, accessLevel: "restricted",
    }).returning().get();
    await expect(owner.getTechStack.query({ projectId: other.id })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(owner.saveTechStack.mutate({ ...input, projectId: other.id })).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(api().project.getTechStack.query({ projectId })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    expect(await owner.saveTechStack.mutate({
      projectId, expectedVersion: 2, operationId: randomUUID(), rows: [],
    })).toEqual({ version: 3, rows: [] });
  });

  it("rejects the whole write when any row is invalid and preserves previously saved blanked rows", async () => {
    const f = projectFixture();
    const apiProject = api(await login(f.owner.username)).project;
    const valid = row("𠀀".repeat(200));
    const input = { projectId: f.project.id, expectedVersion: 0, operationId: randomUUID(), rows: [valid] };
    const initial = await apiProject.saveTechStack.mutate(input);
    for (const invalid of [
      [row("new"), { ...row(""), purpose: "缺少技术项" }],
      [row("new"), { ...row("valid"), selection: valid.item + "a" }],
      [{ ...valid, item: " " }],
      [valid, valid],
      Array.from({ length: 101 }, () => row("too many")),
    ]) {
      await expect(apiProject.saveTechStack.mutate({
        ...input, expectedVersion: initial.version, operationId: randomUUID(), rows: invalid,
      })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    }
    expect(await apiProject.getTechStack.query({ projectId: f.project.id })).toEqual(initial);
    expect(state().receipts).toHaveLength(1);
  });

  it("recovers a lost response by actor, project, operation and payload even after another save", async () => {
    const f = projectFixture();
    const token = await login(f.member.username);
    const author = api(token).project;
    const otherEditor = api(await login(f.owner.username)).project;
    const lost = api(token, () => { throw Error("synthetic response lost after commit"); }).project;
    const input = { projectId: f.project.id, expectedVersion: 0, operationId: randomUUID(), rows: [row("框架")] };
    await expect(lost.saveTechStack.mutate(input)).rejects.toThrow();
    expect(await otherEditor.getTechStack.query({ projectId: f.project.id })).toEqual({ version: 1, rows: input.rows });
    await expect(otherEditor.saveTechStack.mutate(input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    const newest = await otherEditor.saveTechStack.mutate({
      ...input, operationId: randomUUID(), expectedVersion: 1, rows: [row("数据库")],
    });
    const committed = state();
    expect(await author.saveTechStack.mutate(input)).toEqual(newest);
    await expect(author.saveTechStack.mutate({ ...input, rows: [row("other")] }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    await expect(author.saveTechStack.mutate({ ...input, expectedVersion: 2 }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(state()).toEqual(committed);
    db.update(schema.projectMembers).set({ leftAt: new Date() })
      .where(and(eq(schema.projectMembers.projectId, f.project.id), eq(schema.projectMembers.userId, f.member.id))).run();
    const revoked = state();
    await expect(author.saveTechStack.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(state()).toEqual(revoked);
  });

  it("accepts just one writer from a shared version", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username)).project;
    const member = api(await login(f.member.username)).project;
    const base = { projectId: f.project.id, expectedVersion: 0 };
    const results = await Promise.allSettled([
      owner.saveTechStack.mutate({ ...base, operationId: randomUUID(), rows: [row("A")] }),
      member.saveTechStack.mutate({ ...base, operationId: randomUUID(), rows: [row("B")] }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { data: { code: "CONFLICT" } } });
    expect((await owner.getTechStack.query({ projectId: f.project.id })).version).toBe(1);
    expect(state().receipts).toHaveLength(1);
    expect(state().stackAudits).toHaveLength(1);
  });

  it("rolls back the table, receipt, project revision and audit together if outbox insertion fails", async () => {
    const f = projectFixture();
    const owner = api(await login(f.owner.username)).project;
    const input = { projectId: f.project.id, expectedVersion: 0, operationId: randomUUID(), rows: [row("saved")] };
    await owner.saveTechStack.mutate(input);
    const next = { ...input, expectedVersion: 1, operationId: randomUUID(), rows: [row("new"), row("replacement")] };
    const before = state();
    sqlite.exec("CREATE TEMP TRIGGER stack_outbox_failure BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT,'stack rollback'); END");
    try {
      await expect(owner.saveTechStack.mutate(next)).rejects.toThrow();
      expect(state()).toEqual(before);
    } finally {
      sqlite.exec("DROP TRIGGER stack_outbox_failure");
    }
    expect(await owner.saveTechStack.mutate(next)).toEqual({ version: 2, rows: next.rows });
  });
});
