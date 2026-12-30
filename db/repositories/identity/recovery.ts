import { getSqliteClient } from "../../../api/queries/connection";

type Account = {
  id: number; username: string; passwordHash: string; source: string; githubId: string | null;
  version: number; digest: string | null;
};

export function recoveryAvailable() {
  return !!getSqliteClient().prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_recovery_codes'"
  ).get();
}

const columns = `SELECT u.id, u.username, u.password_hash AS passwordHash, u.source,
  u.github_id AS githubId, u.token_version AS version, r.code_digest AS digest
  FROM users u LEFT JOIN account_recovery_codes r
    ON r.user_id = u.id AND r.credential_version = u.token_version
  WHERE u.status = 'approved' AND u.must_change_password = 0`;

export function recoveryAccount(id: number) {
  return getSqliteClient().prepare(columns + " AND u.id = ?").get(id) as Account | undefined;
}

export function matchRecovery(username: string, digest: string) {
  return getSqliteClient().prepare(columns + " AND u.username = ? AND r.code_digest = ?")
    .get(username, digest) as Account | undefined;
}

type RecoveryChange = { kind: "issue"; digest: string } | { kind: "revoke" } | { kind: "use"; hash: string };

export function commitRecovery(before: Account, change: RecoveryChange) {
  const db = getSqliteClient();
  return db.transaction(() => {
    // Re-read under the write lock after the asynchronous credential checks.
    const current = recoveryAccount(before.id);
    if (!current || current.version !== before.version || current.digest !== before.digest ||
        current.passwordHash !== before.passwordHash || current.username !== before.username ||
        current.source !== before.source || current.githubId !== before.githubId) return false;
    if (change.kind === "issue") {
      db.prepare(`INSERT INTO account_recovery_codes(user_id,credential_version,code_digest)
        VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET credential_version=excluded.credential_version,
        code_digest=excluded.code_digest, created_at=unixepoch()`).run(before.id, before.version, change.digest);
    } else {
      if (!before.digest) return false;
      const removed = db.prepare(`DELETE FROM account_recovery_codes
        WHERE user_id=? AND credential_version=? AND code_digest=?`).run(before.id, before.version, before.digest);
      if (removed.changes !== 1) return false;
      if (change.kind === "use") {
        const written = db.prepare(`UPDATE users SET password_hash=?, token_version=token_version+1
          WHERE id=? AND token_version=? AND status='approved' AND must_change_password=0`)
          .run(change.hash, before.id, before.version);
        if (written.changes !== 1) throw new Error("Recovery update failed");
      }
    }
    db.prepare(`INSERT INTO audit_logs(actor_user_id,entity_type,entity_id,action,source,created_at)
      VALUES (?, 'user', ?, ?, 'human', unixepoch())`)
      .run(before.id, before.id, "account.recovery_" + change.kind);
    return true;
  }).immediate();
}
