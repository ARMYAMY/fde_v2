import { expect, test, type Page } from '@playwright/test';
import { loginProjectUser, projectApi } from '../support/projectBrowser';

async function setAnonymous(page: Page, groupId: number, anonymous: boolean) {
  const form = page.getByRole('form', { name: '联系人姓名设置', exact: true });
  const checkbox = form.getByRole('checkbox', { name: '联系人姓名匿名', exact: true });
  await expect(checkbox).toBeVisible();
  if (await checkbox.isChecked() !== anonymous) {
    await checkbox.setChecked(anonymous);
    await form.getByRole('button', { name: '保存姓名设置', exact: true }).click();
  }
  await expect.poll(async () => (await projectApi(page).customerGroup.getContactPrivacy.query({ groupId })).anonymous).toBe(anonymous);
  await expect(checkbox).toBeChecked({ checked: anonymous });
  await expect(form.getByRole('button', { name: '保存姓名设置', exact: true })).toBeDisabled();
}

async function expectContactNames(page: Page, names: string[]) {
  const overview = page.locator('.customer-overview');
  await expect(overview.locator('.customer-overview__person .customer-overview__person-name > strong')).toHaveText(names);
  await expect(overview.locator('.customer-overview__statement .customer-overview__person-name > strong')).toHaveText(names);
}

async function scrollContactsIntoView(page: Page) {
  const contacts = page.locator('.customer-overview__person');
  await expect(contacts).toHaveCount(2);
  await page.locator('.customer-overview__rail .customer-overview__paper')
    .filter({ has: contacts }).scrollIntoViewIfNeeded();
  await expect(contacts.nth(0).locator('.customer-overview__person-name > strong')).toBeInViewport();
  await expect(contacts.nth(1).locator('.customer-overview__person-name > strong')).toBeInViewport();
}

async function expectAnonymous(page: Page) {
  const overview = page.locator('.customer-overview');
  await expectContactNames(page, ['陈**', '赵**']);
  await expect(overview).not.toContainText('陈明远');
  await expect(overview).not.toContainText('子宁');
}

for (const width of [1440, 1024, 390, 375]) {
  test(`customer owner controls contact names for every reader at ${width}px`, async ({ page, browser }, testInfo) => {
    const errors: string[] = [];
    const collectErrors = (surface: Page) => {
      surface.on('pageerror', error => errors.push(error.message));
      surface.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    };
    collectErrors(page);
    const viewport = { width, height: width === 1440 ? 900 : 844 };
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const owner = projectApi(page);
    const name = `合成联系人匿名客户 ${width} ${Date.now()}`;
    const master = await owner.customerGroup.createMaster.mutate({ name, industry: '合成制造业' });
    const groupId = master.id;
    const path = `/#/customers/profile?groupId=${groupId}`;
    const initial = await owner.customerGroup.getContactPrivacy.query({ groupId });
    await page.goto(path);
    await expect(page.getByText('暂无拜访记录')).toBeVisible();
    // Even a zero-visit master can persist an explicit setting; do not assume the default.
    await setAnonymous(page, groupId, !initial.anonymous);
    await page.reload();
    await expect(page.getByRole('checkbox', { name: '联系人姓名匿名', exact: true })).toBeChecked({ checked: !initial.anonymous });

    const originalContacts = [
      { speaker: '陈明远', role: '运营负责人', concerns: ['陈明远负责资料核对'], attitude: '愿意提供样本', evidence: { quote: '陈明远确认流程' } },
      { speaker: '赵**（子宁）', role: '技术负责人', concerns: ['子宁负责接口核对'], attitude: '等待接口样本' },
    ];
    const saved = await owner.customer.createFromPack.mutate({
      name, slug: `contact-privacy-${groupId}`, customerGroupId: groupId,
      summary: '陈明远与子宁已确认试点范围', data: { stakeholders: originalContacts },
    });
    await page.reload();
    await setAnonymous(page, groupId, true);
    await expectAnonymous(page);
    const maskedMaster = JSON.stringify(await owner.customerGroup.getMaster.query({ groupId }));
    const maskedContacts = JSON.stringify(await owner.stakeholder.listByCustomer.query({ customerId: saved.customerId }));
    for (const output of [maskedMaster, maskedContacts]) {
      expect(output).not.toContain('陈明远');
      expect(output).not.toContain('子宁');
      expect(output).not.toContain('赵**（');
    }

    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport });
    try {
      const readerPage = await context.newPage();
      collectErrors(readerPage);
      await loginProjectUser(readerPage, 'fixture-viewer');
      const reader = projectApi(readerPage);
      const request = await reader.accessRequest.submit.mutate({
        objectType: 'customer', objectId: groupId, reason: '查看合成联系人资料',
      });
      expect(request.status).toBe('pending');
      if (request.status !== 'pending') throw Error('Expected a pending customer read request');
      await owner.accessRequest.decide.mutate({ requestId: request.requestId, decision: 'approved', note: '合成客户只读验收' });
      await readerPage.goto(path);
      await expectAnonymous(readerPage);
      await expect(readerPage.getByText('联系人姓名：匿名显示，由主档负责人设置', { exact: true })).toBeVisible();
      await expect(readerPage.getByRole('checkbox', { name: '联系人姓名匿名', exact: true })).toHaveCount(0);
      await expect(readerPage.getByRole('button', { name: '保存姓名设置', exact: true })).toHaveCount(0);

      await setAnonymous(page, groupId, false);
      await expectContactNames(page, ['陈明远', '赵**（子宁）']);
      await readerPage.reload();
      await expectContactNames(readerPage, ['陈明远', '赵**（子宁）']);
      await expect(readerPage.getByText('联系人姓名：完整显示，由主档负责人设置', { exact: true })).toBeVisible();
      const unmasked = await owner.customerGroup.getMaster.query({ groupId });
      expect(unmasked?.visits.find(visit => visit.id === saved.customerId)?.data).toMatchObject({ stakeholders: originalContacts });
      expect((await reader.customerGroup.getMaster.query({ groupId }))?.visits.find(visit => visit.id === saved.customerId)?.data)
        .toMatchObject({ stakeholders: originalContacts });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await scrollContactsIntoView(page);
      await testInfo.attach(`contact-privacy-full-${width}`, { body: await page.screenshot({ type: 'jpeg', quality: 50 }), contentType: 'image/jpeg' });

      await setAnonymous(page, groupId, true);
      await page.reload();
      await readerPage.reload();
      await expectAnonymous(page);
      await expectAnonymous(readerPage);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await readerPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await scrollContactsIntoView(page);
      await testInfo.attach(`contact-privacy-owner-${width}`, { body: await page.screenshot({ type: 'jpeg', quality: 50 }), contentType: 'image/jpeg' });
      await scrollContactsIntoView(readerPage);
      await testInfo.attach(`contact-privacy-reader-${width}`, { body: await readerPage.screenshot({ type: 'jpeg', quality: 50 }), contentType: 'image/jpeg' });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
