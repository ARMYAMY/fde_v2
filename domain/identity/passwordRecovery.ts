/** Only an authenticated session or administrator may learn the result. */
export function passwordRoute(account: { source: string; githubId: string | null; passwordHash: string }) {
  if (!["local", "github", "keycloak"].includes(account.source)) return "unavailable" as const;
  if (account.source === "keycloak" && account.passwordHash === "!keycloak-mapped:no-local-credential")
    return "activate" as const;
  if (account.passwordHash === "oauth:github") return "github" as const;
  // A linked GitHub profile can also have a real local credential.
  if (account.source === "github" || account.githubId) {
    if (/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(account.passwordHash) ||
        /^[a-f0-9]{64}$/.test(account.passwordHash)) return "local" as const;
    return "github" as const;
  }
  return "local" as const;
}
