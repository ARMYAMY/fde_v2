import sqlite3
db = sqlite3.connect("/root/fde-app/fde_training.db")

now = db.execute("SELECT strftime('%s', 'now')").fetchone()[0]

stages = [
    ("需求确认", "#3b82f6", 1),
    ("方案汇报", "#6366f1", 2),
    ("POC验证", "#f59e0b", 3),
    ("商务谈判", "#10b981", 4),
    ("已签约", "#8b5cf6", 5),
    ("售后维护", "#6b7280", 6),
]
for s in stages:
    db.execute(
        "INSERT OR IGNORE INTO stages (name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (s[0], s[1], s[2], now, now)
    )

staff = [
    ("张明", "FDE"),
    ("李娜", "FDE"),
    ("王强", "FDE Senior"),
    ("赵丽", "FDE"),
    ("刘伟", "FDE Lead"),
    ("陈静", "FDE"),
    ("周涛", "FDE"),
]
for s in staff:
    db.execute(
        "INSERT OR IGNORE INTO fde_staff (name, role, created_at, updated_at) VALUES (?, ?, ?, ?)",
        (s[0], s[1], now, now)
    )

db.commit()
print(f"stages: {db.execute('SELECT count(*) FROM stages').fetchone()[0]} rows")
print(f"fde_staff: {db.execute('SELECT count(*) FROM fde_staff').fetchone()[0]} rows")
print(f"customers: {db.execute('SELECT count(*) FROM customers').fetchone()[0]} rows")
db.close()
print("Seed done!")
