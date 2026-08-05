import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { customers } from "./schema";
import * as schema from "./schema";

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";
const client = new Database(DB_PATH);
const db = drizzle(client, { schema });

import yunhanData from "../src/data/customers/yunhan-xincheng.json";
import wagasData from "../src/data/customers/wagas.json";
import guojinData from "../src/data/customers/guojin-zhengquan.json";
import wanyaoData from "../src/data/customers/wanyao-qilong.json";

const customerDataMap: Record<string, { name: string; industry: string; data: unknown }> = {
  "yunhan-xincheng": { name: "云汉芯城", industry: "电子元器件 / 工业互联网 / B2B", data: yunhanData },
  "wagas": { name: "Wagas", industry: "连锁餐饮 / 健康餐饮", data: wagasData },
  "guojin-zhengquan": { name: "国金证券", industry: "证券 / 金融服务 / 券商", data: guojinData },
  "wanyao-qilong": { name: "万耀企龙", industry: "会展 / 企业数字化 / B2B", data: wanyaoData },
};

function seed() {
  console.log("Seeding customers...");

  db.delete(customers).run();

  for (const [slug, info] of Object.entries(customerDataMap)) {
    const summary = (info.data as Record<string, unknown>).customer_summary as string || "";
    db.insert(customers).values({
      slug,
      name: info.name,
      industry: info.industry,
      summary,
      data: info.data as Record<string, unknown>,
      source: "builtin",
    }).run();
    console.log(`  Inserted: ${info.name}`);
  }

  console.log("Customer seed complete!");
}

seed();
client.close();
