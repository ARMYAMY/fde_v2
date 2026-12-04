import assert from "node:assert/strict";
import test from "node:test";
import { verifyManifest } from "./native-cache.mjs";

const manifest = {nodeVersion:"v24.22.3",modulesAbi:"137",platform:"linux",arch:"x64",
  packageSha256:"a".repeat(64),lockSha256:"b".repeat(64),binarySha256:"c".repeat(64)};

test("matching cached native dependency is accepted", () => {
  verifyManifest({...manifest}, {...manifest});
});
for (const name of Object.keys(manifest)) {
  test(`reject native cache with different ${name}`, () => {
    assert.throws(() => verifyManifest(manifest, {...manifest, [name]:"different"}), /mismatch/);
  });
  test(`reject native cache missing ${name}`, () => {
    const recorded = {...manifest};
    delete recorded[name];
    assert.throws(() => verifyManifest(manifest, recorded), /mismatch/);
  });
}
