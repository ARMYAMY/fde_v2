import Database from "better-sqlite3";

const filename = process.env.DATABASE_PATH;
if (!filename) throw new Error("DATABASE_PATH must identify the existing FDE database");
const db = new Database(filename, { fileMustExist: true });
try {
  db.transaction(() => {
    const columns = db.pragma("table_info(users)") as { name: string }[];
    if (!columns.some(column => column.name === "token_version"))
      throw new Error("Expected an existing FDE accounts table");
    if (!columns.some(column => column.name === "must_change_password"))
      db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
  }).immediate();
} finally {
  db.close();
}
