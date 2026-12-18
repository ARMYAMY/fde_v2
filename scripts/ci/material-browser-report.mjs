import fs from "node:fs";
import { separateScreenshots } from "./browser-report.mjs";

// Both inputs are standard Playwright JSON from independent fixture processes.
// Keep their actual suites/errors and add counts; screenshot names remain unique.
export function appendMaterialBrowserReport(mainFile, materialFile, evidenceDir, materialRoot) {
  const main = JSON.parse(fs.readFileSync(mainFile, "utf8"));
  separateScreenshots(materialFile, evidenceDir, materialRoot, main.fdeScreenshots.length);
  const material = JSON.parse(fs.readFileSync(materialFile, "utf8"));
  for (const name of ["expected", "unexpected", "skipped", "flaky", "duration"])
    main.stats[name] += material.stats[name];
  main.suites.push(...material.suites);
  main.errors = [...(main.errors ?? []), ...(material.errors ?? [])];
  main.fdeScreenshots.push(...material.fdeScreenshots);
  main.fdeMaterialRun = { stats: material.stats, purpose: "real bootstrap/API/queue/SQLite, synthetic provider" };
  fs.writeFileSync(mainFile, JSON.stringify(main));
}
