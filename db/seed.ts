import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { customerGroups, customers } from "./schema";
import { normalizeCustomerGroupName } from "./customerGroupIdentity";
import * as schema from "./schema";

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";
const client = new Database(DB_PATH);
const db = drizzle(client, { schema });

import yunhanData from "../src/data/customers/demo-manufacturing.json";
import retailDemoData from "../src/data/customers/demo-retail.json";
import guojinData from "../src/data/customers/demo-services.json";
import wanyaoData from "../src/data/customers/demo-events.json";

const customerDataMap: Record<string, { name: string; industry: string; data: unknown }> = {
  "demo-manufacturing": { name: "演示制造企业", industry: "电子元器件 / 工业互联网 / B2B", data: yunhanData },
  "demo-retail": { name: "演示零售企业", industry: "连锁餐饮 / 健康餐饮", data: retailDemoData },
  "demo-services": { name: "演示服务企业", industry: "证券 / 金融服务 / 券商", data: guojinData },
  "demo-events": { name: "演示会展企业", industry: "会展 / 企业数字化 / B2B", data: wanyaoData },
};

function seed() {
  console.log("Seeding customers and customer groups...");

  db.transaction(tx => {
    tx.delete(customers).run();

    for (const [slug, info] of Object.entries(customerDataMap)) {
      // 全新库按 README 初始化后，项目创建依赖 customer_groups 有可选分组；
      // 旧版 seed 只建 customers，导致 customerGroup.list 为空（#50）。
      // 这里为每个示例客户建同名分组并回填 customer_group_id；按规范化名复用，
      // 重复执行 seed 不会新增分组，也不会与 customerGroup.list 的运行时兜底冲突。
      const normalizedName = normalizeCustomerGroupName(info.name);
      let group = tx
        .select({ id: customerGroups.id })
        .from(customerGroups)
        .where(eq(customerGroups.normalizedName, normalizedName))
        .get();
      if (!group) {
        const inserted = tx
          .insert(customerGroups)
          .values({ name: info.name, normalizedName })
          .returning({ id: customerGroups.id })
          .get();
        group = inserted;
        console.log(`  Created customer group: ${info.name}`);
      }

      const summary =
        ((info.data as Record<string, unknown>).customer_summary as string) ||
        "";
      tx.insert(customers)
        .values({
          slug,
          name: info.name,
          industry: info.industry,
          summary,
          data: info.data as Record<string, unknown>,
          source: "builtin",
          customerGroupId: group.id,
        })
        .run();
      console.log(`  Inserted: ${info.name} (group ${group.id})`);
    }
  });

  console.log("Customer seed complete!");
}

seed();
client.close();
