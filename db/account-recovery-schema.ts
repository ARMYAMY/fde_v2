export const accountRecoverySchema = `CREATE TABLE account_recovery_codes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  credential_version INTEGER NOT NULL CHECK(credential_version >= 0),
  code_digest TEXT NOT NULL CHECK(length(code_digest) = 64),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
`;
