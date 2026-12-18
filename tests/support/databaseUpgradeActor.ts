import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import assert from "node:assert/strict";
import { assertTestEnvironment } from "./environment";
import { readBootstrapBundle, upgradeDatabase } from "../../db/bootstrap/initialize";

const safe = assertTestEnvironment(process.env, process.cwd());
const filename = process.env.FDE_UPGRADE_FIXTURE || "";
const relative = path.relative(path.join(safe.root, "database-upgrade"), filename);
if (!path.isAbsolute(filename) || !/^[0-9a-f-]{36}[\\/]fixture\.sqlite$/.test(relative) ||
    fs.realpathSync(filename) !== filename) throw Error("Invalid upgrade fixture");
const bundle = readBootstrapBundle(path.resolve("db/bootstrap"));
const phase = process.env.FDE_UPGRADE_PHASE;
let stage = "source-upgrade";
async function business() {
  stage = "business-import";
  process.env.DATABASE_PATH = filename;
  globalThis.fetch = async () => { throw Error("External fetch disabled in upgrade actor"); };
  const [{ createApp }, { createTRPCProxyClient, httpBatchLink }, { default: superjson }, { getSqliteClient }] = await Promise.all([
    import("../../api/app"), import("@trpc/client"), import("superjson"), import("../../api/queries/connection"),
  ]);
  const app = createApp();
  const api = (token?: string) => createTRPCProxyClient<import("../../api/router").AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })] });
  const changed = "Synthetic-Upgrade-Changed2026!";
  stage = "business-auth";
  if (phase === "business" || phase === "materials-create") {
    const first = await api().auth.login.mutate({ username: "upgrade-admin", password: "Synthetic-Upgrade-2026!" });
    await api(first.token).auth.changePassword.mutate({ oldPassword: "Synthetic-Upgrade-2026!", newPassword: changed });
  }
  const logged = await api().auth.login.mutate({ username: "upgrade-admin", password: changed });
  const client = api(logged.token), sqlite = getSqliteClient();
  if (phase === "materials-create" || phase === "materials-readback") {
    stage = "materials-registration";
    if (phase === "materials-create") {
      const master = await client.customerGroup.createMaster.mutate({ name: "Synthetic material master", industry: "Synthetic retained industry" });
      const input = { submissionId: "29a1ee29-a264-4c7d-9888-e5724104f0d6", customerGroupId: master.id,
        content: "Synthetic material after an eleven-step database upgrade", participants: "Synthetic attendee" };
      const saved = await client.customer.saveVisitMaterials.mutate(input);
      assert.deepEqual(await client.customer.saveVisitMaterials.mutate(input), saved);
    }
    stage = "materials-readback";
    const directory = await client.customerGroup.directory.query();
    const group = directory.find(item => item.name === "Synthetic material master");
    assert.ok(group);
    const master = await client.customerGroup.getMaster.query({ groupId: group.id });
    assert.ok(master);
    assert.equal(master.industry, "Synthetic retained industry");
    assert.equal(master.visits.length, 1);
    assert.equal(master.visits[0].visitAt, null);
    assert.equal(master.visits[0].source, "visit_materials_pending");
    const material = await client.customer.getVisitMaterials.query({ visitId: master.visits[0].id });
    assert.ok(material);
    assert.equal(material.version, 1);
    assert.equal(material.content, "Synthetic material after an eleven-step database upgrade");
    assert.equal(sqlite.prepare("SELECT COUNT(*) FROM analysis_tasks").pluck().get(), 0);
    process.send?.("business-passed");
    sqlite.close();
    return;
  }
  if (phase === "business") {
    // A second synthetic admin is a real database identity, not a mocked policy.
    sqlite.exec(`INSERT INTO users(username,password_hash,role,status,source,must_change_password)
      SELECT 'upgrade-owner',password_hash,'admin','approved','local',0 FROM users WHERE username='upgrade-admin'`);
    const ownerLogged = await api().auth.login.mutate({ username: "upgrade-owner", password: changed });
    const owner = api(ownerLogged.token);
    stage = "quote-create";
    const created = await owner.quote.create.mutate({ title: "Synthetic upgrade quote", customerName: "Synthetic upgrade customer",
      config: { mode: "project", phases: [{ key: "delivery", name: "Synthetic delivery", lines: [{ roleKey: "developer", days: 2 }] }],
        expenses: [], taxMode: "exclusive", manualDiscountPercent: 0 }, requestId: "upgrade-business-quote" });
    const quoteId = created.quote.id, expectedRevisionNo = created.quote.currentRevisionNo;
    stage = "quote-approval";
    await owner.quote.changeStatus.mutate({ quoteId, expectedRevisionNo, status: "pending_approval" });
    await client.quote.changeStatus.mutate({ quoteId, expectedRevisionNo, status: "approved" });
    await owner.quote.changeStatus.mutate({ quoteId, expectedRevisionNo, status: "sent" });
    stage = "contract-create";
    const { contractId } = await owner.quoteContract.createFromQuote.mutate({ quoteId });
    let doc = await owner.quoteContract.get.query({ contractId });
    const { saveContractAiReview } = await import("../../api/services/quoteContractReviewStore");
    stage = "review-persist";
    saveContractAiReview({ contractId, actor: ownerLogged.user, revisionNo: doc.revisionNo, editToken: doc.editToken,
      result: { source: "ai-model", sections: { conclusion: "Synthetic review", mustFix: [], missing: [], nextSteps: [], annotations: [] }, agentLatencyMs: null } });
    assert.equal((await owner.quoteContract.reviewFeed.query({ contractId })).reviewers.length, 1);
    stage = "contract-finalize";
    await owner.quoteContract.changeStatus.mutate({ contractId, editToken: doc.editToken, status: "finalized" });
    doc = await owner.quoteContract.get.query({ contractId });
    stage = "contract-sign";
    await owner.quoteContract.changeStatus.mutate({ contractId, editToken: doc.editToken, status: "signed" });
  }
  stage = "business-readback";
  const listed = await client.quoteContract.list.query({});
  assert.equal(listed.items.length, 1);
  const contractId = listed.items[0].id;
  assert.equal((await client.quoteContract.get.query({ contractId })).status, "signed");
  assert.equal((await client.quoteContract.reviewFeed.query({ contractId })).reviewers.length, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM quote_revision_approvals").pluck().get(), 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM quote_contract_signed_snapshots").pluck().get(), 1);
  process.send?.("business-passed");
  sqlite.close();
}
if (phase === "interrupt") {
  // Inject a process crash after the real upgrader executes DDL on its target,
  // before the receipt/commit. Reference in-memory databases are untouched.
  const original = Database.prototype.exec;
  Database.prototype.exec = function (sql: string) {
    const result = original.call(this, sql);
    if (this.name === filename && sql.includes("CREATE TABLE IF NOT EXISTS quote_contracts")) {
      process.send?.("ddl-before-commit");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
    return result;
  };
}
try {
  if (phase === "business" || phase === "readback" || phase === "materials-create" || phase === "materials-readback") await business();
  else {
    const result = upgradeDatabase(filename, bundle);
    process.send?.(result.status);
  }
} catch {
  process.send?.({ failedStage: stage });
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
