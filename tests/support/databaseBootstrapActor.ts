import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { assertTestEnvironment } from "./environment";

// Validate the original CI run before selecting this actor's additional private fixture.
const safe = assertTestEnvironment(process.env, process.cwd());
const filename = process.env.FDE_BOOTSTRAP_FIXTURE_PATH || "";
const relative = path.relative(path.join(safe.root, "database-bootstrap"), filename);
if (!path.isAbsolute(filename) || relative.startsWith("..") || path.isAbsolute(relative) ||
    !/^[0-9a-f-]{36}[\\/]fixture\.sqlite$/.test(relative) ||
    fs.lstatSync(path.dirname(filename)).isSymbolicLink() || fs.lstatSync(filename).isSymbolicLink())
  throw Error("Invalid bootstrap fixture");
process.env.DATABASE_PATH = filename;
process.env.FEATURE_PROJECT_SPACE = "true";
globalThis.fetch = async () => { throw Error("External fetch disabled in bootstrap actor"); };

const [{ createApp }, { createTRPCProxyClient, httpBatchLink }, { default: superjson }, { getSqliteClient }] =
  await Promise.all([
    import("../../api/app"), import("@trpc/client"), import("superjson"), import("../../api/queries/connection"),
  ]);
const app = createApp();
function api(token?: string) {
  return createTRPCProxyClient<import("../../api/router").AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })] });
}
const username = "bootstrap-admin";
const password = process.env.FDE_BOOTSTRAP_FIXTURE_PASSWORD || "";
delete process.env.FDE_BOOTSTRAP_FIXTURE_PASSWORD;
const changedPassword = "Changed-Bootstrap-Fixture2026!";
try {
  const limited = await api().auth.login.mutate({ username, password });
  assert.equal(limited.user.passwordChangeOnly, true);
  await assert.rejects(api(limited.token).project.list.query({}),
    error => (error as { data?: { code?: string } }).data?.code === "FORBIDDEN");
  await api(limited.token).auth.changePassword.mutate({ oldPassword: password, newPassword: changedPassword });
  await assert.rejects(api(limited.token).auth.me.query(),
    error => (error as { data?: { code?: string } }).data?.code === "UNAUTHORIZED");
  await assert.rejects(api().auth.login.mutate({ username, password }));
  const logged = await api().auth.login.mutate({ username, password: changedPassword });
  assert.equal(logged.user.passwordChangeOnly, false);
  const client = api(logged.token);
  assert.equal((await client.project.list.query({})).items.length, 0);
  const group = await client.customerGroup.create.mutate({ name: "Synthetic bootstrap customer" });
  const created = await client.project.create.mutate({ customerGroupId: group.id,
    name: "Synthetic bootstrap project", businessType: "project", ownerUserId: logged.user.id });
  const updated = await client.project.update.mutate({ projectId: created.id,
    expectedVersion: created.version, acceptance: "Synthetic acceptance criteria" });
  await client.project.changeBlocked.mutate({ projectId: created.id, expectedVersion: updated.version,
    blocked: true, reason: "Synthetic catalog validation" });
  const overview = await client.project.getOverview.query({ projectId: created.id });
  assert.equal(overview.project.acceptance, "Synthetic acceptance criteria");
  assert.equal(overview.project.isBlocked, 1);
  assert.equal(overview.abilities.canEdit, true);
  assert.equal(overview.abilities.canManage, true);
  assert.equal((await client.project.list.query({})).items.length, 1);
  console.log("FDE_BOOTSTRAP_HTTP " + JSON.stringify({ login: true, forcedPasswordChange: true,
    revokedOldSession: true, customerCreated: true, projectCreated: true,
    acceptance: true, blockedFlag: true, overview: true }));
} finally { getSqliteClient().close(); }
