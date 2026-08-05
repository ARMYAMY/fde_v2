import sqlite3
import os

db_path = "/root/fde-app/fde_training.db"
db = sqlite3.connect(db_path)

print("Starting schema migration...")

# Get existing columns
existing_cols = [r[1] for r in db.execute("PRAGMA table_info(customers)").fetchall()]
print(f"Existing customer columns: {existing_cols}")

# Add missing columns to customers
migrations = [
    ("customers", "visit_number", "INTEGER"),
    ("customers", "visit_purpose", "TEXT"),
    ("customers", "stage_id", "INTEGER"),
]

for table, col, col_type in migrations:
    try:
        db.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}")
        print(f"  Added {table}.{col} ({col_type})")
    except Exception as e:
        if "duplicate column" in str(e).lower() or "already exists" in str(e).lower():
            print(f"  Skip {table}.{col} (already exists)")
        else:
            print(f"  ERR {table}.{col}: {e}")

# Create missing tables
new_tables = {
    "stages": """CREATE TABLE IF NOT EXISTS stages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#3b82f6',
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "customer_stage_history": """CREATE TABLE IF NOT EXISTS customer_stage_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        stage_id INTEGER,
        stage_name TEXT,
        note TEXT,
        changed_by_name TEXT,
        created_at INTEGER DEFAULT (unixepoch())
    )""",
    "fde_staff": """CREATE TABLE IF NOT EXISTS fde_staff (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        role TEXT DEFAULT 'FDE',
        avatar_url TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "fde_staff_projects": """CREATE TABLE IF NOT EXISTS fde_staff_projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        staff_id INTEGER NOT NULL,
        role TEXT,
        status TEXT DEFAULT '进行中',
        start_date TEXT,
        end_date TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "weekly_progress": """CREATE TABLE IF NOT EXISTS weekly_progress (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        week_start TEXT NOT NULL,
        customer_dynamic TEXT,
        our_action TEXT,
        next_plan TEXT,
        created_by INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "milestones": """CREATE TABLE IF NOT EXISTS milestones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        type TEXT NOT NULL DEFAULT 'milestone',
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'upcoming',
        note TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "weekly_reports": """CREATE TABLE IF NOT EXISTS weekly_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        week_start TEXT NOT NULL,
        title TEXT,
        content TEXT,
        raw_content TEXT,
        aggregated_data TEXT,
        status TEXT DEFAULT 'draft',
        created_by INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
    "generate_tasks": """CREATE TABLE IF NOT EXISTS generate_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        input_type TEXT DEFAULT 'recording',
        result_data TEXT,
        error_message TEXT,
        created_by INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
    )""",
}

for table_name, create_sql in new_tables.items():
    try:
        db.execute(create_sql)
        print(f"  Created table {table_name}")
    except Exception as e:
        print(f"  ERR {table_name}: {e}")

db.commit()

# Verify
tabs = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
print(f"\nFinal: {len(tabs)} tables")

# Check data
for t in ['customers', 'talk_tracks', 'risk_items', 'stages', 'fde_staff']:
    cnt = db.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
    print(f"  {t}: {cnt} rows")

db.close()
print("\nMigration complete!")
