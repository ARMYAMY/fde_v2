import "dotenv/config";
import { getDb } from "../api/queries/connection";
import { customers } from "./schema";

async function main() {
  const db = getDb();
  const allCustomers = await db.select().from(customers);

  const exportData: Record<string, unknown> = {};
  for (const c of allCustomers) {
    exportData[c.slug] = c.data;
  }

  console.log(JSON.stringify(exportData, null, 2));
}

main().catch(console.error);
