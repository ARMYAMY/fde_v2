import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyRelease } from "./policy.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = verifyRelease(root, {
  commit: process.env.FDE_EXPECT_COMMIT,
  sourceTree: process.env.FDE_EXPECT_TREE,
  runtimeNodeVersion: process.versions.node,
});
console.log(JSON.stringify({ verified: true, channel: manifest.channel, commit: manifest.commit, sourceTree: manifest.sourceTree }));
