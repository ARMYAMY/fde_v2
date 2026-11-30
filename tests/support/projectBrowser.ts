import { expect, type Page } from "@playwright/test";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";

export const fixturePassword = "fixture-browser-password-123";

export async function loginProjectUser(page: Page, username = "fixture-owner") {
  if (new URL(page.url()).hash !== "#/login") {
    await page.goto("/#/login");
  }
  const usernameInput = page.getByPlaceholder("请输入登录用户名");
  await expect(usernameInput).toBeEditable();
  await usernameInput.fill(username);
  await page.getByPlaceholder("输入密码").fill(fixturePassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/#\/login$/);
}

// The fixture API uses the same HttpOnly session cookie as the browser.
export function projectApi(page: Page) {
  return createTRPCProxyClient<AppRouter>({
    links: [
      httpBatchLink({
        url: new URL("/api/trpc", page.url()).href,
        transformer: superjson,
        fetch: async (input, init) => {
          const response = await page.request.fetch(String(input), {
            method: init?.method,
            headers: Object.fromEntries(new Headers(init?.headers)),
            data: typeof init?.body === "string" ? init.body : undefined,
          });
          return new Response(await response.text(), {
            status: response.status(),
            headers: { "Content-Type": "application/json" },
          });
        },
      }),
    ],
  });
}
