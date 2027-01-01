import { expect, test, type Locator, type Page } from '@playwright/test';

let consoleErrors: string[] = [];
let pageErrors: string[] = [];

test.beforeEach(({ page }) => {
  consoleErrors = [];
  pageErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Playwright's CDP harness injects a utility script into every child frame, which
      // Chromium intentionally blocks on our strict XSS `<iframe sandbox="" srcDoc>` HTML preview.
      if (
        text.includes("Blocked script execution in 'about:srcdoc'") &&
        text.includes("'allow-scripts'")
      ) {
        return;
      }
      consoleErrors.push(text);
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
});

test.afterEach(() => {
  expect(consoleErrors, `Unexpected console.error: ${consoleErrors.join(' | ')}`).toEqual([]);
  expect(pageErrors, `Unexpected pageerror: ${pageErrors.join(' | ')}`).toEqual([]);
});

async function gotoWorkstation(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('activity-rail')).toBeVisible();
}

async function expectUnclippedInside(child: Locator, container: Locator, label: string) {
  const childBox = await child.boundingBox();
  const containerBox = await container.boundingBox();
  expect(childBox, `${label} boundingBox should exist`).not.toBeNull();
  expect(containerBox, `${label} container boundingBox should exist`).not.toBeNull();
  if (!childBox || !containerBox) return;

  expect(childBox.width, `${label} width`).toBeGreaterThan(20);
  expect(childBox.height, `${label} height`).toBeGreaterThan(20);
  expect(childBox.x, `${label} left border not clipped`).toBeGreaterThanOrEqual(
    containerBox.x - 1,
  );
  expect(
    childBox.x + childBox.width,
    `${label} right border not clipped`,
  ).toBeLessThanOrEqual(containerBox.x + containerBox.width + 1);
  expect(childBox.y, `${label} top border not clipped`).toBeGreaterThanOrEqual(
    containerBox.y - 1,
  );
  expect(
    childBox.y + childBox.height,
    `${label} bottom border not clipped`,
  ).toBeLessThanOrEqual(containerBox.y + containerBox.height + 1);
}

test('1. Default Cobalt Blue theme, CSP zero inline scripts, display preset badge & OnboardingWizard reopen', async ({
  page,
}) => {
  await gotoWorkstation(page);

  // Default theme preset applied before paint via external /boot-theme.js
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset.themePreset ?? null),
    )
    .toBe('cobalt-blue');

  // Strict CSP compliance: zero inline <script> body and external boot-theme.js present
  const scriptAudit = await page.evaluate(() => {
    const scripts = Array.from(document.querySelectorAll('script'));
    const inlineCount = scripts.filter((el) => {
      const src = el.getAttribute('src');
      const body = (el.textContent ?? '').trim();
      return !src || body.length > 0;
    }).length;
    const hasBootTheme = scripts.some((el) =>
      /(?:^|\/)boot-theme\.js(?:\?.*)?$/.test(el.getAttribute('src') ?? ''),
    );
    return { total: scripts.length, inlineCount, hasBootTheme };
  });
  expect(scriptAudit.total).toBeGreaterThanOrEqual(2);
  expect(scriptAudit.inlineCount).toBe(0);
  expect(scriptAudit.hasBootTheme).toBe(true);

  // Navigate to Settings -> 常规与显示
  await page.getByRole('button', { name: '打开设置' }).click();
  await expect(page.getByTestId('settings-layout')).toBeVisible();
  await page.getByRole('button', { name: '常规与显示' }).click();

  // 工程钴蓝 is selected by default and carries the 「默认」 badge
  const cobaltPresetBtn = page.getByRole('button', { name: /工程钴蓝/ });
  await expect(cobaltPresetBtn).toBeVisible();
  await expect(cobaltPresetBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(cobaltPresetBtn).toContainText('默认');

  // Reopen OnboardingWizard cleanly and dismiss via skip button
  const reopenBtn = page.getByTestId('reopen-onboarding-btn');
  await reopenBtn.scrollIntoViewIfNeeded();
  await reopenBtn.click();

  const wizard = page.getByTestId('onboarding-wizard');
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('heading', { name: '欢迎使用 Claw' })).toBeVisible();

  await wizard.getByRole('button', { name: '稍后再配，先逛工作台' }).click();
  await expect(wizard).toBeHidden();
});

test('2. Chat tags add/filter & multi-format Export dialog (PNG, Markdown, HTML styled fenced code)', async ({
  page,
}) => {
  await gotoWorkstation(page);

  // Select the seeded demo architecture conversation (contains fenced mermaid block)
  await page.locator('button[title="Claw 2.0 架构评审与画布联动"]').click();

  // Add a custom tag to the active conversation
  const tagsTrigger = page.getByTestId('chat-tags-trigger');
  await expect(tagsTrigger).toBeEnabled();
  await tagsTrigger.click();

  const customTagInput = page.getByRole('textbox', { name: '输入自定义标签' });
  await expect(customTagInput).toBeVisible();
  await customTagInput.fill('E2E回归');
  await customTagInput.press('Enter');
  await page.keyboard.press('Escape');

  // Sidebar tag filter bar appears and filters accurately (expand overflow toggle if present)
  const tagFilterBar = page.getByTestId('sidebar-tag-filter');
  await expect(tagFilterBar).toBeVisible();
  const expandTagsBtn = page.getByTestId('sidebar-tag-filter-toggle');
  if (await expandTagsBtn.isVisible()) {
    await expandTagsBtn.click();
  }

  const customTagChip = tagFilterBar.getByRole('button', { name: /E2E回归/ });
  await expect(customTagChip).toBeVisible();
  await expect(tagsTrigger).toContainText('3');
  await customTagChip.click();
  await expect(customTagChip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('button[title="Claw 2.0 架构评审与画布联动"]')).toBeVisible();
  await expect(page.locator('button[title="排查 FTS5 知识库中文分词召回"]')).toBeHidden();

  // Reset filter back to all conversations
  const allChip = tagFilterBar.getByRole('button', { name: /全部/ });
  await allChip.click();
  await expect(allChip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('button[title="排查 FTS5 知识库中文分词召回"]')).toBeVisible();

  // Open Multi-format Export dialog
  await page.getByTestId('chat-export-trigger').click();
  const dialog = page.getByTestId('export-share-dialog');
  await expect(dialog).toBeVisible();

  // PNG 2x card preview renders successfully
  const pngImg = dialog.getByTestId('export-png-preview');
  await expect(pngImg).toBeVisible();
  const pngMeta = await pngImg.evaluate((el) => {
    const img = el as HTMLImageElement;
    return {
      srcPrefix: img.src.slice(0, 22),
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    };
  });
  expect(pngMeta.srcPrefix).toBe('data:image/png;base64,');
  expect(pngMeta.complete).toBe(true);
  expect(pngMeta.naturalWidth).toBeGreaterThan(200);
  expect(pngMeta.naturalHeight).toBeGreaterThan(200);

  // Markdown preview contains fenced code block from demo conversation
  await dialog.getByTestId('export-tab-markdown').click();
  const mdPreview = dialog.getByTestId('export-markdown-preview');
  await expect(mdPreview).toBeVisible();
  await expect(mdPreview).toContainText('```mermaid');

  // HTML preview renders styled fenced code block container & sandboxed iframe
  await dialog.getByTestId('export-tab-html').click();
  const htmlCodePreview = dialog.getByTestId('export-html-preview');
  await expect(htmlCodePreview).toBeVisible();
  const htmlSource = (await htmlCodePreview.textContent()) ?? '';
  expect(htmlSource.toLowerCase()).not.toContain('<script');
  expect(htmlSource).toContain('.code-frame');
  expect(htmlSource).toContain('<div class="code-frame">');
  expect(htmlSource).toContain('<div class="code-header">');
  expect(htmlSource).toContain('<span class="code-lang">mermaid</span>');
  expect(htmlSource).toContain('<pre><code>');

  await dialog.getByTestId('export-html-mode-web').click();
  const htmlIframe = dialog.getByTestId('export-html-iframe');
  await expect(htmlIframe).toBeVisible();
  await expect(htmlIframe).toHaveAttribute('sandbox', '');
  const srcDoc = (await htmlIframe.getAttribute('srcdoc')) ?? '';
  expect(srcDoc).toContain('<div class="code-frame">');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('3. Media Studio (AI 生图 & AI 生视频) single-row Video composer bar & unclipped card borders', async ({
  page,
}) => {
  await gotoWorkstation(page);

  await page.locator('button[data-nav-view="media"]').click();

  const imageTab = page.getByRole('tab', { name: /AI 生图/ });
  const videoTab = page.getByRole('tab', { name: /AI 生视频/ });
  await expect(imageTab).toHaveAttribute('aria-selected', 'true');

  const viewportRoot = page.locator('body');
  const imageHistoryRail = page.getByRole('complementary', { name: '生图历史列表' });
  await expect(imageHistoryRail).toBeVisible();

  // Verify seeded history cards and active artboard have unclipped borders
  const firstImageCard = imageHistoryRail.locator('article').first();
  await expect(firstImageCard).toBeVisible();
  await expectUnclippedInside(firstImageCard, imageHistoryRail, 'AI 生图 history card #1');

  // Switch to blank draft to verify starter inspiration cards & capsule composer borders
  await page.getByRole('button', { name: '新建创作' }).click();
  await expect(
    page.getByRole('heading', { name: '纯粹视觉画布，专注每一次灵感生成' }),
  ).toBeVisible();

  const imageInspirationCards = page.locator('div.grid.max-w-2xl > button');
  await expect(imageInspirationCards).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) {
    await expectUnclippedInside(
      imageInspirationCards.nth(i),
      viewportRoot,
      `AI 生图 inspiration card #${i + 1}`,
    );
  }

  const composerCard = page
    .locator('div.rounded-2xl.border')
    .filter({ has: page.locator('textarea') })
    .first();
  await expect(composerCard).toBeVisible();
  await expectUnclippedInside(composerCard, viewportRoot, 'AI 生图 capsule composer');

  // Switch to AI 生视频
  await videoTab.click();
  await expect(videoTab).toHaveAttribute('aria-selected', 'true');

  const videoHistoryRail = page.getByRole('complementary', { name: '视频历史列表' });
  await expect(videoHistoryRail).toBeVisible();
  const firstVideoCard = videoHistoryRail.locator('article').first();
  await expect(firstVideoCard).toBeVisible();
  await expectUnclippedInside(firstVideoCard, videoHistoryRail, 'AI 生视频 history card #1');

  // Verify unclipped Video inspiration cards & capsule composer card borders
  await page.getByRole('button', { name: '新建创作' }).click();
  await expect(
    page.getByRole('heading', { name: '电影级分镜画布，执导你的 AI 短片' }),
  ).toBeVisible();

  const videoInspirationCards = page.locator('div.grid.max-w-2xl > button');
  await expect(videoInspirationCards).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) {
    await expectUnclippedInside(
      videoInspirationCards.nth(i),
      viewportRoot,
      `AI 生视频 inspiration card #${i + 1}`,
    );
  }
  await expectUnclippedInside(composerCard, viewportRoot, 'AI 生视频 capsule composer');

  // Assert Video composer bottom bar remains strictly single-row with no wrapping or clipping
  const modelPill = composerCard.getByRole('button', { name: '选择生成模型' });
  const polishBtn = composerCard.getByRole('button', { name: 'AI 润色' });
  const submitBtn = composerCard.getByRole('button', { name: '生成视频' });
  await expect(modelPill).toBeVisible();
  await expect(polishBtn).toBeVisible();
  await expect(submitBtn).toBeVisible();

  const [composerBox, modelBox, polishBox, submitBox] = await Promise.all([
    composerCard.boundingBox(),
    modelPill.boundingBox(),
    polishBtn.boundingBox(),
    submitBtn.boundingBox(),
  ]);
  expect(composerBox).not.toBeNull();
  expect(modelBox).not.toBeNull();
  expect(polishBox).not.toBeNull();
  expect(submitBox).not.toBeNull();

  if (composerBox && modelBox && polishBox && submitBox) {
    const modelCenterY = modelBox.y + modelBox.height / 2;
    const polishCenterY = polishBox.y + polishBox.height / 2;
    const submitCenterY = submitBox.y + submitBox.height / 2;

    // All toolbar items sit on the same horizontal line (single-row bar)
    expect(Math.abs(modelCenterY - polishCenterY)).toBeLessThanOrEqual(8);
    expect(Math.abs(modelCenterY - submitCenterY)).toBeLessThanOrEqual(8);
    // Right actions stay to the right of left pills without wrapping beneath them
    expect(polishBox.x).toBeGreaterThan(modelBox.x + modelBox.width);
    expect(submitBox.x).toBeGreaterThan(polishBox.x + polishBox.width);
    // Submit button never clips past the capsule composer card border
    expect(submitBox.x + submitBox.width).toBeLessThanOrEqual(
      composerBox.x + composerBox.width + 1,
    );
  }
});

test('4. Settings smoke: RRZ custom provider zero-hang & keyless share, Voice STT/TTS, Proxy modes, Cloud Sync E2EE guard, Diagnostics & Dark Mode', async ({
  context,
  page,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoWorkstation(page);

  await page.getByRole('button', { name: '打开设置' }).click();
  await expect(page.getByTestId('settings-layout')).toBeVisible();

  // 4a. Custom provider (RRZ): create, switch away & back with zero hang, trigger keyless share toast
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByLabel('服务商名称')).toBeVisible();
  await page.getByLabel('服务商名称').fill('RRZ');
  await page.getByLabel('API 地址 (Base URL)').fill('https://relay.rrz.example/v1');
  await page.locator('#add-provider-api-key').fill('sk-rrz-secret-do-not-leak-999');
  await page.locator('#add-provider-models').fill('gpt-4o, claude-sonnet-4-6');
  await page.getByRole('button', { name: '创建并配置' }).click();

  await expect(page.getByRole('heading', { name: 'RRZ' })).toBeVisible();

  // Switch away to Anthropic and immediately back to RRZ to verify zero re-render hang
  await page.getByRole('button', { name: /Anthropic/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Anthropic' })).toBeVisible();

  const openStartMs = Date.now();
  await page.getByRole('button', { name: /RRZ/ }).click();
  await expect(page.getByRole('heading', { name: 'RRZ' })).toBeVisible();
  expect(Date.now() - openStartMs).toBeLessThan(3_000);

  // Keyless share template toast + clipboard check
  await page.getByRole('button', { name: '分享模板' }).click();
  const shareToast = page.getByTestId('provider-share-toast');
  await expect(shareToast).toBeVisible();
  await expect(shareToast).toContainText('无 Key 分享码');

  const copiedShareCode = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedShareCode.startsWith('claw-provider://v1/')).toBe(true);
  expect(copiedShareCode).not.toContain('sk-rrz-secret-do-not-leak-999');

  // 4b. 默认模型: Voice STT / TTS toggle
  await page.getByRole('button', { name: '默认模型' }).click();
  const voiceSection = page.getByTestId('voice-settings-section');
  await voiceSection.scrollIntoViewIfNeeded();
  await expect(voiceSection).toBeVisible();

  const sttInput = voiceSection.locator('#voice-stt-model-input');
  await expect(sttInput).toBeVisible();
  const systemTtsBtn = voiceSection.getByRole('button', { name: /系统免费语音/ });
  const apiTtsBtn = voiceSection.getByRole('button', { name: /AI 高清语音/ });

  await apiTtsBtn.click();
  await expect(apiTtsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(voiceSection.locator('#voice-tts-model-input')).toBeVisible();
  await expect(voiceSection.locator('#voice-tts-speed-slider')).toBeVisible();

  await systemTtsBtn.click();
  await expect(systemTtsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(voiceSection.locator('#voice-tts-model-input')).toBeHidden();

  // 4c. 常规与显示: Global Proxy modes
  await page.getByRole('button', { name: '常规与显示' }).click();
  const proxyCard = page.getByTestId('network-proxy-card');
  await proxyCard.scrollIntoViewIfNeeded();
  await expect(proxyCard).toBeVisible();

  const customProxyBtn = proxyCard.getByRole('button', { name: '自定义代理' });
  const directProxyBtn = proxyCard.getByRole('button', { name: '直连不走代理' });
  const systemProxyBtn = proxyCard.getByRole('button', { name: '跟随系统代理' });

  await customProxyBtn.click();
  await expect(customProxyBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(proxyCard.locator('#network-proxy-url')).toBeVisible();
  await expect(proxyCard.locator('#network-no-proxy')).toBeVisible();

  await directProxyBtn.click();
  await expect(directProxyBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(proxyCard.locator('#network-proxy-url')).toBeHidden();

  await systemProxyBtn.click();
  await expect(systemProxyBtn).toHaveAttribute('aria-pressed', 'true');

  // 4d. 数据与备份: Cloud Sync WebDAV / S3 & AES-256-GCM API Key guard
  await page.getByRole('button', { name: '数据与备份' }).click();
  const cloudSyncCard = page.getByTestId('cloud-sync-card');
  await cloudSyncCard.scrollIntoViewIfNeeded();
  await expect(cloudSyncCard).toBeVisible();

  const webdavTab = cloudSyncCard.getByRole('tab', { name: /WebDAV/ });
  const s3Tab = cloudSyncCard.getByRole('tab', { name: /S3 兼容/ });
  await expect(webdavTab).toHaveAttribute('aria-selected', 'true');
  await expect(cloudSyncCard.locator('#cloud-sync-bucket')).toBeHidden();

  await s3Tab.click();
  await expect(s3Tab).toHaveAttribute('aria-selected', 'true');
  await expect(cloudSyncCard.locator('#cloud-sync-bucket')).toBeVisible();
  await expect(cloudSyncCard.locator('#cloud-sync-region')).toBeVisible();

  await webdavTab.click();
  await expect(webdavTab).toHaveAttribute('aria-selected', 'true');

  const encryptSwitch = cloudSyncCard.locator('#cloud-sync-encrypt-switch');
  const includeKeysSwitch = cloudSyncCard.locator('#cloud-sync-include-keys-switch');
  const apiKeyGuardHint = cloudSyncCard.getByTestId('cloud-sync-apikeys-guard-hint');
  const passphraseInput = cloudSyncCard.locator('#cloud-sync-passphrase');

  // Without passphrase, API Key sync is strictly guarded & disabled
  await expect(includeKeysSwitch).toBeDisabled();
  await expect(apiKeyGuardHint).toBeVisible();
  await expect(apiKeyGuardHint).toContainText('AES-256-GCM');

  // Entering >= 6-char passphrase unlocks API Key sync under AES-256-GCM
  await passphraseInput.fill('claw-e2e-pass-2026');
  await expect(includeKeysSwitch).toBeEnabled();
  await expect(apiKeyGuardHint).toBeHidden();

  // Disabling AES-256-GCM re-engages the API Key guard immediately
  await encryptSwitch.click();
  await expect(includeKeysSwitch).toBeDisabled();
  await expect(apiKeyGuardHint).toBeVisible();

  // 4e. 关于与更新: Diagnostics card
  await page.getByRole('button', { name: '关于与更新' }).click();
  const diagnosticsCard = page.getByTestId('diagnostics-card');
  await expect(diagnosticsCard).toBeVisible();
  await expect(
    diagnosticsCard.getByRole('button', { name: '导出脱敏诊断包' }),
  ).toBeVisible();
  await expect(
    diagnosticsCard.getByRole('button', { name: '打开日志目录' }),
  ).toBeVisible();

  // 4f. Dark Mode toggle via ActivityRail
  const toDarkBtn = page.getByRole('button', { name: '切换到深色主题' });
  await expect(toDarkBtn).toBeVisible();
  await toDarkBtn.click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains('dark')),
    )
    .toBe(true);

  const toLightBtn = page.getByRole('button', { name: '切换到浅色主题' });
  await expect(toLightBtn).toBeVisible();
  await toLightBtn.click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains('light')),
    )
    .toBe(true);
});

test('5. Claw v3.0 smoke: AGI Missions DAG/Swarm/Evolution, Long-Video Director & Settings Browser Agent', async ({
  page,
}) => {
  await gotoWorkstation(page);

  // 5a. AGI Missions Workstation: create from template, verify DAG & Swarm views + EvolutionDrawer
  await page.locator('button[data-nav-view="missions"]').click();
  await expect(page.getByText('30 秒品牌宣传长视频')).toBeVisible();
  await page.getByRole('button', { name: /30 秒品牌宣传长视频/ }).click();

  const dagTab = page.getByRole('tab', { name: /DAG/ });
  const swarmTab = page.getByRole('tab', { name: /Swarm/ });
  await expect(dagTab).toBeVisible();
  await expect(swarmTab).toBeVisible();

  await swarmTab.click();
  await expect(page.getByText('主控架构师').first()).toBeVisible();
  await expect(page.getByText('视觉导演').first()).toBeVisible();

  // 5b. Long-Video Director Studio inside Media Studio
  await page.locator('button[data-nav-view="media"]').click();
  await page.getByRole('button', { name: '长视频导演' }).click();
  await expect(page.getByText('长视频导演台').first()).toBeVisible();

  // 5c. Settings -> Tools: Browser Agent config + 27 builtin tools copy consistency
  await page.locator('button[data-nav-view="settings"]').click();
  await page.getByRole('button', { name: '内置工具与安全' }).click();
  await expect(page.getByText('设置默认审批策略与 27 项内置自主工具开关')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Browser Agent/ })).toBeVisible();
  await expect(page.getByTestId('os-computer-use-settings')).toBeVisible();
});

test('6. Claw v4.0 smoke: ImBridgeView, EcosystemHubView, JarvisOverlay, Missions Worktree/Eval, Director NLE & Knowledge GraphRAG', async ({
  page,
}) => {
  await gotoWorkstation(page);

  // 6a. Pillar 2: 7x24 Event Triggers & IM Remote Bridge
  await page.locator('button[data-nav-view="im-bridge"]').click();
  await expect(page.getByTestId('im-bridge-view')).toBeVisible();
  await page.getByTestId('tab-im-triggers').click();
  await expect(page.getByTestId('tab-im-triggers')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-im-approvals').click();
  await expect(page.getByTestId('tab-im-approvals')).toHaveAttribute('aria-selected', 'true');

  // 6b. Pillar 3: Remote MCP 2025, GitHub Marketplace Security Diff & Local Daemon/CLI
  await page.locator('button[data-nav-view="ecosystem"]').click();
  await expect(page.getByTestId('ecosystem-hub-view')).toBeVisible();
  await expect(page.getByTestId('mcp-preset-preset_github')).toBeVisible();
  await page.getByTestId('tab-eco-market').click();
  await expect(page.getByTestId('tab-eco-market')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-eco-daemon').click();
  await expect(page.getByTestId('daemon-status-card')).toBeVisible();

  // 6c. Pillar 1: Jarvis Live Screen & Dual-Mode Voice Overlay + Emergency Kill-Switch
  await page.getByTestId('rail-jarvis-toggle').click();
  const jarvisOverlay = page.getByTestId('jarvis-overlay');
  await expect(jarvisOverlay).toBeVisible();
  await expect(jarvisOverlay.getByTestId('jarvis-policy-table')).toBeVisible();
  await jarvisOverlay.getByTestId('jarvis-kill-switch-btn').click();
  await expect(jarvisOverlay.getByTestId('jarvis-kill-switch-banner')).toBeVisible();
  await jarvisOverlay.getByTestId('jarvis-kill-switch-btn').click();
  await page.keyboard.press('Escape');
  await expect(jarvisOverlay).toBeHidden();

  // 6d. Pillar 5: Missions Worktree Sandbox & Time-Travel Eval Replay Lab
  await page.locator('button[data-nav-view="missions"]').click();
  await page.getByRole('button', { name: /全栈功能开发/ }).click();
  await page.getByTestId('tab-worktree').click();
  await expect(page.getByTestId('worktree-diff-panel')).toBeVisible();
  await page.getByTestId('tab-eval').click();
  await expect(page.getByTestId('eval-replay-lab')).toBeVisible();

  // 6e. Pillar 4: StoryboardDirector Multi-Track NLE tab
  await page.locator('button[data-nav-view="media"]').click();
  await page.getByRole('button', { name: '长视频导演' }).click();
  await page.getByRole('tab', { name: /多轨剪辑 NLE/ }).click();
  await expect(page.getByTestId('nle-timeline-editor')).toBeVisible();

  // 6f. Pillar 5: KnowledgeView GraphRAG tab
  await page.locator('button[data-nav-view="knowledge"]').click();
  await page.getByRole('tab', { name: /知识图谱 \(GraphRAG\)/ }).click();
  await expect(page.getByTestId('knowledge-graph-pane')).toBeVisible();
});
