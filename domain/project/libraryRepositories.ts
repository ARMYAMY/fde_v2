export function repositoryAddress(value: string): string | null {
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!value.split("/")[2] || url.username || url.password || !url.hostname || value.split("/")[2].includes("@")) return null;
    if (containsRepositorySecret(decodeURIComponent(url.pathname))) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function containsRepositorySecret(value: string) {
  return /-----BEGIN [^\n]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{8,}|(?:password|passwd|token|secret|密码|令牌)\s*[:=]\s*\S+/i.test(value);
}

type RepositoryIdentity = { id: string | null; name: string; url: string };

export function hasRepositoryConflict(active: readonly RepositoryIdentity[], record: RepositoryIdentity) {
  const name = record.name.trim().toLowerCase();
  return active.some(other => other.id !== record.id && (other.name.trim().toLowerCase() === name || other.url === record.url));
}
