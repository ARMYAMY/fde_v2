import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/env", () => ({
  env: {
    githubReadToken: "test-read-token",
    githubApiBaseUrl: "https://api.github.test",
    githubApiVersion: "2026-03-10",
  },
}));

import { collectGitHubEvents, inspectGitHubRepository } from "./github";

afterEach(() => vi.unstubAllGlobals());

describe("GitHub read-only integration", () => {
  it("uses server-side bearer auth and returns safe repository metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          full_name: "ARMYAMY/fde_v2",
          default_branch: "main",
          private: true,
          html_url: "https://github.com/ARMYAMY/fde_v2",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(inspectGitHubRepository("ARMYAMY", "fde_v2")).resolves.toEqual(
      {
        fullName: "ARMYAMY/fde_v2",
        defaultBranch: "main",
        private: true,
        url: "https://github.com/ARMYAMY/fde_v2",
      }
    );
    const request = fetchMock.mock.calls[0];
    expect(String(request[0])).toBe(
      "https://api.github.test/repos/ARMYAMY/fde_v2"
    );
    expect(request[1]?.headers).toMatchObject({
      Authorization: "Bearer test-read-token",
      "X-GitHub-Api-Version": "2026-03-10",
    });
  });

  it("normalizes commits, PRs, releases and tags and filters old updates", async () => {
    const since = new Date("2026-10-01T00:00:00Z");
    const fetchMock = vi.fn(async (request: URL) => {
      const url = String(request);
      const body = url.includes("/commits")
        ? [
            {
              sha: "abc123",
              html_url: "https://github.test/commit/abc123",
              author: { login: "amy" },
              commit: {
                message: "feat: delivery\nmore",
                author: { name: "Amy", date: "2026-10-10T00:00:00Z" },
              },
            },
          ]
        : url.includes("/pulls")
          ? [
              {
                number: 18,
                title: "delivery chain",
                html_url: "https://github.test/pull/18",
                state: "closed",
                updated_at: "2026-10-11T00:00:00Z",
                merged_at: "2026-10-11T00:00:00Z",
                merge_commit_sha: "merge18",
                user: { login: "amy" },
                base: { ref: "main" },
                head: { ref: "delivery" },
              },
              {
                number: 1,
                title: "old",
                html_url: "https://github.test/pull/1",
                state: "closed",
                updated_at: "2026-09-01T00:00:00Z",
                merged_at: null,
                merge_commit_sha: null,
                user: null,
                base: { ref: "main" },
                head: { ref: "old" },
              },
            ]
          : url.includes("/releases")
            ? [
                {
                  id: 2,
                  tag_name: "v1.0.0",
                  name: "V1.0",
                  html_url: "https://github.test/releases/v1.0.0",
                  draft: false,
                  prerelease: false,
                  created_at: "2026-10-12T00:00:00Z",
                  published_at: "2026-10-12T00:00:00Z",
                  author: { login: "amy" },
                  target_commitish: "main",
                },
              ]
            : [
                {
                  name: "v1.0.0",
                  zipball_url: "zip",
                  tarball_url: "tar",
                  commit: { sha: "abc123", url: "api" },
                },
              ];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const events = await collectGitHubEvents({
      owner: "ARMYAMY",
      name: "fde_v2",
      defaultBranch: "main",
      since,
    });
    expect(events.map(item => item.externalId).sort()).toEqual([
      "commit:abc123",
      "pull:18",
      "release:2",
      "tag:v1.0.0",
    ]);
    expect(
      events.find(item => item.externalId === "commit:abc123")?.title
    ).toBe("feat: delivery");
    expect(String(fetchMock.mock.calls[0][0])).toContain("since=2026-10-01");
  });

  it("does not expose the token in normalized API errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }))
    );
    await expect(inspectGitHubRepository("owner", "repo")).rejects.toThrow(
      "GitHub凭证无效"
    );
    await expect(inspectGitHubRepository("owner", "repo")).rejects.not.toThrow(
      "test-read-token"
    );
  });
});
