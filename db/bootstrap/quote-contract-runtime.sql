-- Quote/contract runtime structures, preserved from existing migration definitions.
-- Append-only bootstrap step; business migration receipts are registered together.
CREATE TABLE IF NOT EXISTS quote_approval_policy (
          id INTEGER PRIMARY KEY CHECK (id = 1), amount_cents INTEGER CHECK (amount_cents > 0),
          approver_id INTEGER REFERENCES users(id), version INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS quote_approval_assignments (
          quote_id INTEGER NOT NULL, revision_no INTEGER NOT NULL, assignee_id INTEGER NOT NULL REFERENCES users(id),
          submitted_by INTEGER NOT NULL REFERENCES users(id),
          PRIMARY KEY (quote_id, revision_no),
          FOREIGN KEY (quote_id, revision_no) REFERENCES quote_revisions(quote_id, revision_no)
        );
        CREATE INDEX IF NOT EXISTS idx_quote_approval_assignee ON quote_approval_assignments (assignee_id, quote_id, revision_no);
      

      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_write_requests (
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        operation TEXT NOT NULL CHECK(operation IN ('create', 'revise', 'duplicate')),
        request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
        request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(actor_user_id, operation, request_id)
      );
      CREATE TABLE IF NOT EXISTS quote_revision_approvals (
        quote_id INTEGER NOT NULL,
        revision_no INTEGER NOT NULL,
        revision_hash TEXT NOT NULL,
        approved_by INTEGER NOT NULL REFERENCES users(id),
        approved_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(quote_id, revision_no),
        FOREIGN KEY(quote_id, revision_no) REFERENCES quote_revisions(quote_id, revision_no)
      );
      CREATE INDEX IF NOT EXISTS idx_quotes_amount_page ON quotes(total_cents DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_quotes_updated_page ON quotes(COALESCE(updated_at, 0) DESC, id DESC);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261115_quote_write_safety_v1');
    

      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS quote_contracts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_no TEXT NOT NULL UNIQUE,
        quote_id INTEGER NOT NULL,
        quote_no TEXT NOT NULL,
        revision_no INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_group_id INTEGER,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','finalized','signed','void')),
        status_note TEXT,
        content_json TEXT NOT NULL,
        created_by INTEGER NOT NULL,
        updated_by INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quote_contracts_quote ON quote_contracts(quote_id, id);
      CREATE INDEX IF NOT EXISTS idx_quote_contracts_status ON quote_contracts(status, id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261116_quote_contract_v1');
    
CREATE TABLE IF NOT EXISTS quote_contract_signed_snapshots (
      contract_id INTEGER PRIMARY KEY REFERENCES quote_contracts(id),
      document_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261117_contract_signed_snapshot_v1');
CREATE TABLE IF NOT EXISTS quote_contract_finalized_snapshots (
    contract_id INTEGER PRIMARY KEY REFERENCES quote_contracts(id),
    document_json TEXT NOT NULL
  ); INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_contract_finalized_snapshot_v1');

      CREATE TABLE IF NOT EXISTS quote_contract_ai_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_id INTEGER NOT NULL REFERENCES quote_contracts(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        author_name TEXT NOT NULL,
        revision_no INTEGER NOT NULL,
        edit_token TEXT NOT NULL,
        source TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_quote_contract_ai_reviews_contract_user
        ON quote_contract_ai_reviews(contract_id, user_id);
      CREATE INDEX IF NOT EXISTS idx_quote_contract_ai_reviews_contract
        ON quote_contract_ai_reviews(contract_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261120_quote_contract_ai_reviews_v1');
