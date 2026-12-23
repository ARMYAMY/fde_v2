import type { Locator } from "@playwright/test";

// Risk cards lift on hover. A pointer at the moving edge can alternate hover
// every frame and prevent Playwright's normal screenshot stability check.
export async function riskImageEvidence(component: Locator) {
  await component.page().mouse.move(0, 0);
  return component.screenshot({ animations: "disabled" });
}
