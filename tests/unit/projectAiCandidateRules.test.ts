import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { candidateDedupeMaterial } from "../../domain/project-ai/candidateRules";
import { candidateDedupeKey } from "../../api/services/projectMemoryAi";
import { candidateGoldens } from "../support/projectAiCandidateGoldens";

describe("persisted project AI candidate keys", () => {
  it.each(candidateGoldens)("$name keeps the stored SHA-256 key", ({ projectId, candidate, material, hash }) => {
    expect(candidateDedupeMaterial(projectId, candidate)).toBe(material);
    expect(createHash("sha256").update(material, "utf8").digest("hex")).toBe(hash);
    expect(candidateDedupeKey(projectId, candidate)).toBe(hash);
  });

  it("keeps the project ID significant", () => {
    const { projectId, candidate, hash } = candidateGoldens[0];
    expect(candidateDedupeKey(projectId + 1, candidate)).not.toBe(hash);
  });

  it("ignores object insertion order but retains the order of array elements", () => {
    const row = candidateGoldens.find(({ candidate }) => candidate.type === "decision");
    if (!row || row.candidate.type !== "decision") throw new Error("decision fixture missing");
    const option = { title: "甲", pros: null, cons: null, rejectionReason: null };
    const other = { ...option, title: "乙" };
    const reversedKeys = { rejectionReason: null, cons: null, pros: null, title: "甲" };
    const decision = row.candidate;
    const key = (options: typeof option[]) =>
      candidateDedupeKey(row.projectId, { ...decision, options });
    expect(key([reversedKeys, other])).toBe(key([option, other]));
    expect(key([other, option])).not.toBe(key([option, other]));
  });
});
