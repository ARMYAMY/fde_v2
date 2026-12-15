import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

// Run after Playwright's standard JSON reporter. Existing testInfo.attach calls
// stay unchanged; only screenshots move out of the machine-readable result.
export function separateScreenshots(reportFile, evidenceDir, sourceRoot, firstIndex = 0) {
  const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  const screenshots = [];
  function visit(value) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value.attachments)) {
      for (const attachment of value.attachments) {
        const extension = { "image/png": "png", "image/jpeg": "jpg" }[attachment.contentType];
        if (!extension) continue;
        let data;
        if (typeof attachment.body === "string") {
          data = Buffer.from(attachment.body, "base64");
          if (data.toString("base64") !== attachment.body) throw Error("Invalid screenshot encoding");
        } else {
          const filename = fs.realpathSync(attachment.path);
          const relative = path.relative(fs.realpathSync(sourceRoot), filename);
          if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.statSync(filename).isFile())
            throw Error("Screenshot outside isolated test output");
          data = fs.readFileSync(filename);
        }
        const name = `shot-${String(firstIndex + screenshots.length + 1).padStart(4, "0")}.${extension}`;
        fs.mkdirSync(evidenceDir, { recursive: true });
        fs.writeFileSync(path.join(evidenceDir, name), data, { flag: "wx" });
        attachment.path = `screenshots/${name}`;
        delete attachment.body;
        screenshots.push({ path: attachment.path, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
      }
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === "object") visit(child);
    }
  }
  visit(report);
  report.fdeScreenshots = screenshots;
  fs.writeFileSync(reportFile, JSON.stringify(report));
  return screenshots;
}

export default class ScreenshotReporter {
  onBegin(config) { this.outputDir = config.projects[0].outputDir; }
  onExit() {
    const images = separateScreenshots("/scratch/reports/browser-results.json", "/vm-fixture/browser-evidence", this.outputDir);
    console.log(`BROWSER_SCREENSHOTS separated=${images.length}`);
  }
}
