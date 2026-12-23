import type { Locator } from "@playwright/test";

// Risk cards lift on hover. Keep evidence independent of the pointer left by
// preceding actions, while retaining Playwright's normal stability check.
export async function riskImageEvidence(component: Locator) {
  await component.page().mouse.move(0, 0);
  return component.screenshot({ animations: "disabled" });
}
