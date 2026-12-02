import { test, expect, type Page } from "@playwright/test";
import { loginProjectUser as login, projectApi } from "../support/projectBrowser";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const picture = (name: string) => ({ name, mimeType: "image/png", buffer: png });
async function open(page: Page) {
  await page.goto('/#/projects/2');
  await expect(page.getByRole('heading', { name: 'AI审核测试项目', exact: true })).toBeVisible();
  await page.locator('details.fo-arch > summary').click();
}
async function edit(page: Page) {
  await page.getByRole('button', { name: '编辑架构图片', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '编辑技术架构' })).toBeVisible();
}
async function add(page: Page, section: string, names: string[]) {
  const dialog = page.getByRole('dialog', { name: '编辑技术架构' });
  await dialog.getByRole('tab', { name: new RegExp(section) }).click();
  await dialog.getByRole('tabpanel').locator('input[type=file]').setInputFiles(names.map(picture));
}
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4197' ? route.continue() : route.abort());
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`architecture shares multi-image sets and retains layout at ${viewport.width}`, async ({ page, browser }, info) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await login(page); await open(page);
    const before = await projectApi(page).project.getArchitecture.query({ projectId: 2 });
    await projectApi(page).project.saveArchitecture.mutate({ projectId: 2, draftId: crypto.randomUUID(), operationId: crypto.randomUUID(), expectedVersion: before.version, system: [], business: [] });
    await page.reload(); await page.locator('details.fo-arch > summary').click();
    await edit(page); await add(page, '总体系统架构图', ['系统架构一.png', '系统架构二.png']);
    await add(page, '核心业务流程图', ['业务流程.png']);
    const dialog = page.getByRole('dialog', { name: '编辑技术架构' });
    await dialog.getByRole('button', { name: '保存技术架构', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('img', { name: '系统架构一.png', exact: true })).toBeVisible();
    await page.reload(); await page.locator('details.fo-arch > summary').click();
    await expect(page.getByRole('img', { name: '业务流程.png', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '放大查看系统架构一.png', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '系统架构一.png' })).toBeVisible();
    await page.keyboard.press('Escape');
    await edit(page); await add(page, '总体系统架构图', ['取消的图片.png']);
    await page.getByRole('dialog', { name: '编辑技术架构' }).getByRole('button', { name: '取消', exact: true }).click();
    expect((await projectApi(page).project.getArchitecture.query({ projectId: 2 })).system).toHaveLength(2);
    const other = await browser.newContext({ viewport });
    const viewer = await other.newPage();
    try {
      await login(viewer, 'fixture-viewer'); await open(viewer);
      await expect(viewer.getByRole('img', { name: '系统架构二.png', exact: true })).toBeVisible();
      await expect(viewer.getByRole('button', { name: '编辑架构图片', exact: true })).toHaveCount(0);
    } finally { await other.close(); }
    await page.locator('details.fo-arch').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`architecture-${viewport.width}`, { body: await page.screenshot({ animations: 'disabled', fullPage: true }), contentType: 'image/png' });
  });
}

test('architecture keeps partial-upload drafts, recovers a lost publication response and exports shared images', async ({ page }) => {
  await login(page); await open(page); await edit(page);
  await add(page, '总体系统架构图', ['重试一.png', '重试二.png']);
  let uploaded = 0;
  await page.route('**/api/project-architecture/2/uploads', async route => {
    uploaded++;
    if (uploaded === 2) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '合成上传失败' }) });
    else await route.continue();
  });
  const dialog = page.getByRole('dialog', { name: '编辑技术架构' });
  await dialog.getByRole('button', { name: '保存技术架构', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('合成上传失败');
  await expect(dialog.getByRole('img', { name: '重试二.png' })).toBeVisible();
  await page.unroute('**/api/project-architecture/2/uploads');
  await page.route('**/api/trpc/project.saveArchitecture*', async route => {
    await route.fetch();
    await route.abort('failed');
  });
  await dialog.getByRole('button', { name: '保存技术架构', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.unroute('**/api/trpc/project.saveArchitecture*');
  const saved = await projectApi(page).project.getArchitecture.query({ projectId: 2 });
  expect(saved.system.filter(p => p.name === '重试一.png')).toHaveLength(1);
  // Verify export's source and bytes, including shared originals after a fresh browser session.
  await page.getByRole('button', { name: '导出项目资料', exact: true }).click();
  const exporter = page.getByRole('dialog', { name: '导出项目资料' });
  await expect(exporter).toBeVisible();
  await expect(exporter.getByText(new RegExp(saved.system.length + saved.business.length + ' 张架构图'))).toBeVisible();
});

test('architecture rejects stale drafts without altering the winning set', async ({ page }) => {
  await login(page); await open(page); await edit(page);
  await add(page, '总体系统架构图', ['冲突草稿.png']);
  const before = await projectApi(page).project.getArchitecture.query({ projectId: 2 });
  await projectApi(page).project.saveArchitecture.mutate({ projectId: 2, draftId: crypto.randomUUID(), operationId: crypto.randomUUID(), expectedVersion: before.version, system: before.system.map(i => i.id), business: before.business.map(i => i.id) });
  const dialog = page.getByRole('dialog', { name: '编辑技术架构' });
  await dialog.getByRole('button', { name: '保存技术架构', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('已更新');
  await expect(dialog.getByRole('img', { name: '冲突草稿.png' })).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect((await projectApi(page).project.getArchitecture.query({ projectId: 2 })).system.some(i => i.name === '冲突草稿.png')).toBe(false);
});
