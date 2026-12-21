import type { IssuableScope } from "../../contracts/agentScopes";

// Hash the complete PAT including the scope tag. Legacy servers reject
// the dotted format even when rolling back this release.
const grants = {
  q: ["quote"],
  r: ["project:read"],
  qr: ["quote", "project:read"],
} as const;

export function agentTokenTag(scopes: readonly IssuableScope[]) {
  for (const [tag, grant] of Object.entries(grants)) {
    if (grant.length === scopes.length && grant.every(scope => scopes.includes(scope)))
      return "fde_pat_v2." + tag + ".";
  }
  return null;
}

export function tokenScopes(value: string, displayOnly = false): IssuableScope[] {
  const pattern = displayOnly
    ? /^fde_pat_(?:v2\.(q|r|qr)\.)?[A-Za-z0-9_-]{8}…$/
    : /^fde_pat_(?:v2\.(q|r|qr)\.)?[A-Za-z0-9_-]{43}$/;
  const match = pattern.exec(value);
  if (!match) return [];
  const tag = (match[1] ?? "q") as keyof typeof grants;
  return [...grants[tag]];
}
