import type { Locator } from "@playwright/test";

// Risk cards lift on hover. Keep evidence independent of the pointer left by
// preceding actions, while retaining Playwright's normal stability check.
export async function riskImageEvidence(component: Locator) {
  await component.page().mouse.move(0, 0);
  return component.screenshot({ animations: "disabled" });
}

export async function probeRiskImageEvidence(component: Locator) {
  const monitor = await component.evaluateHandle(element => {
    const card = element.closest("article")!;
    const frames: Array<{ y: number; height: number; cardY: number; transform: string; hovered: boolean; scrollY: number }> = [];
    let frame = 0;
    let samples = 0;
    const tick = () => {
      const rect = element.getBoundingClientRect();
      const next = { y: rect.y, height: rect.height, cardY: card.getBoundingClientRect().y,
        transform: getComputedStyle(card).transform, hovered: card.matches(":hover"), scrollY };
      samples++;
      if (frames.length < 160 && JSON.stringify(next) !== JSON.stringify(frames.at(-1))) frames.push(next);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return { stop() { cancelAnimationFrame(frame); return { frames, samples, connected: element.isConnected }; } };
  });
  let error: string | null = null;
  try { await component.screenshot({ animations: "disabled", timeout: 1_500 }); }
  catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
  try { return { error, ...await monitor.evaluate(value => value.stop()) }; }
  finally { await monitor.dispose(); }
}
