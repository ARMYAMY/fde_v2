import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { generateBootstrapBaseline } from "../../db/bootstrap/generate";

it("keeps the reviewed SQL baseline synchronized with its declared schema inputs", async () => {
  const generated = await generateBootstrapBaseline(process.cwd());
  const filename = path.resolve("db/bootstrap/baseline.sql");
  const committed = fs.existsSync(filename) ? fs.readFileSync(filename, "utf8") : "";
  if (committed !== generated.sql) {
    // Synthetic DDL only. Bounded transport makes the CI-generated candidate reviewable.
    const bytes = Buffer.from(generated.sql);
    if (bytes.length > 256_000) throw Error("Baseline generation output exceeds review bound");
    console.log("FDE_BOOTSTRAP_SQL " + bytes.toString("base64"));
    console.log("FDE_BOOTSTRAP_INPUT " + JSON.stringify({
      source: generated.source, schemaSha256: generated.schemaSha256,
      sqlSha256: generated.sqlSha256, tables: generated.tables,
    }));
  }
  expect(committed, "Generate the SQL in isolated CI, review it, then commit the baseline").toBe(generated.sql);
}, 30_000);
