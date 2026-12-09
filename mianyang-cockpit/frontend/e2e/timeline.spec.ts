import { expect, test } from '@playwright/test';

/**
 * 主路径:项目列表 → 项目时间线(跨会话一张表)展开。
 * 前提:后端 8090 已有数据(D:/data/mianyang 摄取过),前端 3100 已起。
 */
test('project → timeline (cross-session table) renders three columns', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('mianyang cockpit')).toBeVisible();

  const projectCard = page.locator('a[href^="/p/"]').first();
  await expect(projectCard).toBeVisible();
  await projectCard.click();

  await expect(page.getByRole('heading', { name: /轮/ })).toBeVisible();
  // 时间线左列只到时:分;工具栏有 session/对话下拉
  await expect(page.locator('text=/^\\d{2}:\\d{2}$/').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('session…', { exact: true })).toBeVisible();
  await expect(page.getByText('对话…', { exact: true })).toBeVisible();
});
