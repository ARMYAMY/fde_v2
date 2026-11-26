import { describe, expect, it } from "vitest";
import { OpenJiuwenBundleNonSecretSchema } from "./openjiuwen";

const base = {
  authBase: "http://auth.test",
  realm: "realm",
  clientId: "client",
  gateway: "http://gateway.test",
  workspaceId: "ws",
  agentShortCode: "agent",
};

describe("openJiuwen bundle non-secret schema", () => {
  it("默认兼容旧 bundle：缺少数组/可空字段时补空值", () => {
    const parsed = OpenJiuwenBundleNonSecretSchema.parse(base);
    expect(parsed.knowledgeBases).toEqual([]);
    expect(parsed.memoryRepositories).toEqual([]);
    expect(parsed.contractShortCode).toBeNull();
    expect(parsed.knowledgeId).toBeNull();
    expect(parsed.routes).toEqual({});
  });

  it("接受 null 数组并归一化为空数组", () => {
    const parsed = OpenJiuwenBundleNonSecretSchema.parse({
      ...base,
      knowledgeBases: null,
      memoryRepositories: null,
      knowledgeId: "kb-old",
      memoryRepositoryId: "repo-old",
    });
    expect(parsed.knowledgeBases).toEqual([]);
    expect(parsed.memoryRepositories).toEqual([]);
    expect(parsed.knowledgeId).toBe("kb-old");
  });

  it("保留多来源数组并限制数量", () => {
    const parsed = OpenJiuwenBundleNonSecretSchema.parse({
      ...base,
      knowledgeBases: [{ id: "kb-a", label: "知识库 A" }, { id: "kb-b", label: "知识库 B" }],
      memoryRepositories: [{ id: "repo-a", label: "记忆库 A" }],
      routes: { quoteAdvice: { targets: [{ kind: "agent", id: "agent-1" }] } },
    });
    expect(parsed.knowledgeBases).toHaveLength(2);
    expect(parsed.memoryRepositories).toHaveLength(1);
    expect(parsed.routes.quoteAdvice.targets).toEqual([{ kind: "agent", id: "agent-1" }]);
    expect(() => OpenJiuwenBundleNonSecretSchema.parse({
      ...base,
      knowledgeBases: Array.from({ length: 21 }, (_, index) => ({ id: `kb-${index}`, label: `知识库 ${index}` })),
    })).toThrow();
  });
});
