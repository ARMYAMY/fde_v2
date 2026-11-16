export const DEFAULT_TEXT_MODEL = "sensenova-6.8-flash";
export const DEFAULT_TEXT_BASE_URL = "https://token.sensetime.com/api/v1";

// Accept both full OpenAI-compatible bases and existing host-only overrides.
export function textChatEndpoint(baseUrl: string) {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}${base.endsWith("/v1") ? "/chat/completions" : "/v1/chat/completions"}`;
}
