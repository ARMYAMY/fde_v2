import { env } from "../lib/env";

export type GitHubSyncEvent = {
  externalId: string;
  eventType: "commit" | "pull_request" | "release" | "tag";
  title: string;
  url: string | null;
  author: string | null;
  sha: string | null;
  occurredAt: Date;
  payload: Record<string, unknown>;
};

type GitHubRepository = {
  full_name: string;
  default_branch: string;
  private: boolean;
  html_url: string;
};

function githubUrl(path: string, query?: Record<string, string>) {
  const base = env.githubApiBaseUrl.replace(/\/$/, "");
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(query ?? {}))
    url.searchParams.set(key, value);
  return url;
}

async function githubGet<T>(
  path: string,
  query?: Record<string, string>
): Promise<T> {
  if (!env.githubReadToken) throw new Error("GitHub只读凭证尚未配置");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(githubUrl(path, query), {
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.githubReadToken}`,
        "User-Agent": "fde-workspace",
        "X-GitHub-Api-Version": env.githubApiVersion,
      },
    });
    if (!response.ok) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      if (response.status === 401) throw new Error("GitHub凭证无效或已过期");
      if (response.status === 403 && remaining === "0")
        throw new Error("GitHub API请求频率已达上限");
      if (response.status === 404)
        throw new Error("GitHub仓库不存在或当前凭证无权访问");
      throw new Error(`GitHub API请求失败（${response.status}）`);
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

function repoPath(owner: string, name: string) {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export async function inspectGitHubRepository(owner: string, name: string) {
  const repository = await githubGet<GitHubRepository>(repoPath(owner, name));
  return {
    fullName: repository.full_name,
    defaultBranch: repository.default_branch,
    private: repository.private,
    url: repository.html_url,
  };
}

export async function collectGitHubEvents(input: {
  owner: string;
  name: string;
  defaultBranch: string;
  since?: Date | null;
}): Promise<GitHubSyncEvent[]> {
  const path = repoPath(input.owner, input.name);
  const since = input.since?.toISOString();
  const [commits, pulls, releases, tags] = await Promise.all([
    githubGet<
      Array<{
        sha: string;
        html_url: string;
        author: { login: string } | null;
        commit: {
          message: string;
          author: { name: string; date: string } | null;
        };
      }>
    >(`${path}/commits`, {
      sha: input.defaultBranch,
      per_page: "100",
      ...(since ? { since } : {}),
    }),
    githubGet<
      Array<{
        number: number;
        title: string;
        html_url: string;
        state: string;
        updated_at: string;
        merged_at: string | null;
        merge_commit_sha: string | null;
        user: { login: string } | null;
        base: { ref: string };
        head: { ref: string };
      }>
    >(`${path}/pulls`, {
      state: "all",
      sort: "updated",
      direction: "desc",
      per_page: "100",
    }),
    githubGet<
      Array<{
        id: number;
        tag_name: string;
        name: string | null;
        html_url: string;
        draft: boolean;
        prerelease: boolean;
        created_at: string;
        published_at: string | null;
        author: { login: string } | null;
        target_commitish: string;
      }>
    >(`${path}/releases`, { per_page: "100" }),
    githubGet<
      Array<{
        name: string;
        zipball_url: string;
        tarball_url: string;
        commit: { sha: string; url: string };
      }>
    >(`${path}/tags`, { per_page: "100" }),
  ]);

  const afterSince = (value: string) =>
    !input.since || new Date(value).getTime() > input.since.getTime();
  const events: GitHubSyncEvent[] = [
    ...commits.map(item => ({
      externalId: `commit:${item.sha}`,
      eventType: "commit" as const,
      title: item.commit.message.split("\n")[0] || item.sha.slice(0, 7),
      url: item.html_url,
      author: item.author?.login ?? item.commit.author?.name ?? null,
      sha: item.sha,
      occurredAt: new Date(item.commit.author?.date ?? Date.now()),
      payload: { message: item.commit.message },
    })),
    ...pulls
      .filter(item => afterSince(item.updated_at))
      .map(item => ({
        externalId: `pull:${item.number}`,
        eventType: "pull_request" as const,
        title: `PR #${item.number} ${item.title}`,
        url: item.html_url,
        author: item.user?.login ?? null,
        sha: item.merge_commit_sha,
        occurredAt: new Date(item.updated_at),
        payload: {
          number: item.number,
          state: item.state,
          mergedAt: item.merged_at,
          base: item.base.ref,
          head: item.head.ref,
        },
      })),
    ...releases
      .filter(item => afterSince(item.published_at ?? item.created_at))
      .map(item => ({
        externalId: `release:${item.id}`,
        eventType: "release" as const,
        title: item.name || item.tag_name,
        url: item.html_url,
        author: item.author?.login ?? null,
        sha: item.target_commitish,
        occurredAt: new Date(item.published_at ?? item.created_at),
        payload: {
          tagName: item.tag_name,
          draft: item.draft,
          prerelease: item.prerelease,
        },
      })),
    ...tags.map(item => ({
      externalId: `tag:${item.name}`,
      eventType: "tag" as const,
      title: item.name,
      url: `https://github.com/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}/releases/tag/${encodeURIComponent(item.name)}`,
      author: null,
      sha: item.commit.sha,
      occurredAt: new Date(),
      payload: {},
    })),
  ];
  return events.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
}
