// End-to-end test of the patch builder in a real browser (Playwright): build, save, share, compare, download, and the
// accounts (signed-out notice, sign-up, first sign-in with local patches, sync between devices, sign-out).
// Run: npm install && npx playwright install chromium && node tools/e2e-test.mjs
// Locally you can use the installed Chrome instead of downloading Chromium: PW_CHANNEL=chrome node tools/e2e-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright';

const release = runInNewContext(await readFile(new URL('../site/updates.js', import.meta.url), 'utf8') +
  '\nwindow.SITE_UPDATES', { window: {} });
assert.match(release.version, /^\d+\.\d+(?:\.\d+)?$/);

const port = 18197;
const base = `http://127.0.0.1:${port}`;
const dataDir = await mkdtemp(join(tmpdir(), 'ms60b-e2e-'));
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../deploy/server.mjs', import.meta.url))], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, PBKDF2_ITER: '1000', MAIL_OUTBOX: join(dataDir, 'mail') }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(resolve => server.stdout.once('data', resolve));
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const stop = child => new Promise(resolve => {
  if (child.exitCode !== null) return resolve();
  const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
  child.once('exit', () => { clearTimeout(timer); resolve(); });
  child.kill();
});

let passed = 0;
const errors = [];
const test = async (name, fn) => { await fn(); passed++; console.log(`✓ ${name}`); };
// Each context is a separate "device" with its own storage; service workers are blocked so every load hits the server
// welcome: true leaves the reminder dialog for visitors without an account switched on (it has its own test); by default it is
// ignored, because it would cover every signed-out page
async function device({ welcome = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
  if (!welcome) await context.addInitScript(() => { try { localStorage.setItem('account-welcome', 'ignored'); } catch {} });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  // The site asks its questions in the page; a dialog of the browser (alert, confirm, prompt) is an error
  page.on('dialog', dialog => { errors.push(`browser ${dialog.type()}: ${dialog.message()}`); dialog.dismiss(); });
  await page.goto(`${base}/ms-60b/builder.html`);
  return { context, page };
}
const addEffect = async (page, name) => {
  await page.locator('#chain-list [data-action="open-picker"], #add-effect').first().click();
  await page.fill('#picker-query', name);
  await page.locator('.picker-item', { hasText: name }).first().click();
};
const chain = page => page.locator('#chain-list .chain-item').count();

try {
  const { context, page } = await device();

  await test('build a chain with the picker and reorder it from the keyboard', async () => {
    await addEffect(page, 'DYNAMIC COMPRESSOR');
    await addEffect(page, 'BASS GRAPHIC EQ');
    assert.equal(await chain(page), 2);
    await page.locator('#chain-list .chain-item').first().locator('[data-action="down"]').click();
    assert.match(await page.locator('#chain-list .chain-item').first().innerText(), /BASS GRAPHIC EQ/);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'up', 'focus stays on the moved effect');
  });

  await test('replace an effect with another one in the same slot', async () => {
    const before = await chain(page);
    const first = page.locator('#chain-list .chain-item').first();
    await first.locator('[data-action="replace"]').click();
    assert.match(await page.textContent('#picker-title'), /^Replace /);
    assert.equal(await page.locator('#picker-cats [data-cat=""][aria-pressed="true"]').count(), 0, 'the category of the effect is preselected');
    await page.locator('#picker-cats [data-cat=""]').click();
    await page.fill('#picker-query', 'OPTICAL COMPRESSOR');
    await page.locator('.picker-item', { hasText: 'OPTICAL COMPRESSOR' }).first().click();
    assert.equal(await chain(page), before);
    assert.match(await page.locator('#chain-list .chain-item').first().innerText(), /OPTICAL COMPRESSOR/);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'replace', 'focus stays on the replaced slot');
  });

  await test('save the patch to My patches', async () => {
    await page.fill('#patch-name', 'E2E TEST');
    await page.click('#save-patch');
    assert.equal(await page.locator('#library-count').innerText(), '1');
    assert.match(await page.locator('#library-list').innerText(), /E2E TEST/);
  });

  await test('download a .zptc file that starts with the PTCF header', async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    assert.equal(download.suggestedFilename(), 'E2E_TEST.zptc');
    const bytes = await readFile(await download.path());
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'PTCF');
  });

  await test('a patch link (Tone ideas, Pedal manager, an old share link) opens the same patch on another device', async () => {
    const link = await page.evaluate(() => new URL(PATCHLINK.url(serialize(state)), location.href).href);
    const other = await device();
    await other.page.goto(link);
    await other.page.reload();
    assert.equal(await other.page.inputValue('#patch-name'), 'E2E TEST');
    assert.equal(await chain(other.page), 2);
    assert.match(await other.page.locator('#notices').innerText(), /Opened the shared patch/);
    await other.context.close();
  });

  await test('compare a saved patch with a changed copy', async () => {
    await page.locator('#chain-list .chain-item').first().locator('[data-action="toggle-on"]').uncheck({ force: true });
    await page.click('#save-as-new');
    assert.equal(await page.locator('#library-count').innerText(), '2');
    await page.click('#compare-open');
    await page.selectOption('#compare-a', { index: 1 });
    await page.selectOption('#compare-b', { index: 2 });
    assert.match(await page.locator('#compare-body').innerText(), /State/);
    await page.locator('[data-cmp-copy="a"][data-param="State"]').click();
    assert.match(await page.locator('#compare-body').innerText(), /identical/);
    await page.click('#compare-close');
  });

  await test('the builder asks in the page: unsaved changes, deleting a patch and the DSP limit have their own dialogs', async () => {
    const fresh = await device();
    const p = fresh.page;
    const ask = p.locator('dialog.account-dialog[open]');
    await addEffect(p, 'DYNAMIC COMPRESSOR');
    await p.click('#clear-chain'); // an unsaved chain: asks before it is thrown away
    await ask.waitFor();
    assert.match(await ask.innerText(), /unsaved changes/);
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(await chain(p), 1, 'Keep editing keeps the chain');
    await p.click('#clear-chain');
    await ask.getByRole('button', { name: 'Lose the changes' }).click();
    await p.waitForFunction(() => document.querySelectorAll('#chain-list .chain-item').length === 0);
    await addEffect(p, 'DYNAMIC COMPRESSOR');
    await p.fill('#patch-name', 'ASK ME');
    await p.click('#save-patch');
    await p.locator('[data-lib="delete"]').click();
    await ask.waitFor();
    assert.match(await ask.innerText(), /Delete ASK ME from My patches\?/);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await p.locator('#library-count').innerText(), '1', 'Cancel keeps the patch');
    await p.locator('[data-lib="delete"]').click();
    await ask.getByRole('button', { name: 'Delete', exact: true }).click();
    await p.waitForFunction(() => document.querySelector('#library-count').textContent === '0');
    const over = p.evaluate(() => fitsDsp({ name: 'TEST FX', dsp: 500 })); // an effect that takes the load over 100%
    await ask.waitFor();
    assert.match(await ask.innerText(), /Above 100% the pedal shows PROCESS OVERFLOW/);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await over, false);
    await fresh.context.close();
  });

  await test('the builder Undo button also takes back a deleted or duplicated patch; Redo does it again', async () => {
    const fresh = await device();
    const p = fresh.page;
    const ask = p.locator('dialog.account-dialog[open]');
    const count = n => p.waitForFunction(want => document.querySelector('#library-count').textContent === want, String(n));
    await addEffect(p, 'DYNAMIC COMPRESSOR');
    await p.fill('#patch-name', 'KEEP ME');
    await p.click('#save-patch');
    const id = await p.evaluate(() => state.currentId);
    assert.equal(await p.locator('#undo').innerText(), 'Undo', 'the button says what it is');
    await p.locator('[data-lib="delete"]').click();
    await ask.getByRole('button', { name: 'Delete', exact: true }).click();
    await count(0);
    assert.equal(await p.evaluate(() => state.currentId), null, 'the patch in the editor is not saved any more');
    assert.match(await p.locator('#undo').getAttribute('title'), /^Undo: Deleted “KEEP ME”/);
    await p.locator('.dialogs-toast [data-toast="action"]').click(); // the Undo button of the message
    await count(1);
    assert.equal(await p.evaluate(() => state.currentId), id, 'the editor is tied to the patch again');
    await p.click('#redo');
    await count(0);
    await p.click('#undo'); // the Undo button of the page
    await count(1);
    await p.locator('[data-lib="delete"]').click();
    await ask.getByRole('button', { name: 'Delete', exact: true }).click();
    await count(0);
    await p.keyboard.press('Control+z');
    await count(1);
    await p.locator('[data-lib="duplicate"]').click();
    await count(2);
    await p.click('#undo');
    await count(1);
    assert.equal(await p.locator('#library-list .library-item').count(), 1);
    // The edits of the patch can still be undone after a reload of the tab (sessionStorage), and redone
    const before = await chain(p);
    await addEffect(p, 'BASS GRAPHIC EQ');
    assert.equal(await chain(p), before + 1);
    await p.reload();
    await p.waitForFunction(() => !document.querySelector('#undo').disabled, null, { timeout: 3000 });
    await p.click('#undo');
    await p.waitForFunction(n => document.querySelectorAll('#chain-list .chain-item').length === n, before);
    await p.click('#redo');
    await p.waitForFunction(n => document.querySelectorAll('#chain-list .chain-item').length === n, before + 1);
    await fresh.context.close();
  });

  await test('Patch and Advice containers can be collapsed and stay collapsed after reload', async () => {
    const fresh = await device();
    const p = fresh.page;
    await p.locator('[data-collapse="patch"]').click();
    assert.equal(await p.locator('#patch-panel-body').isHidden(), true);
    assert.equal(await p.locator('[data-collapse="patch"]').getAttribute('aria-label'), 'Expand Patch');
    await p.locator('[data-collapse="advice"]').click();
    assert.equal(await p.locator('#advice-panel-body').isHidden(), true);
    assert.equal(await p.locator('[data-collapse="advice"]').getAttribute('aria-label'), 'Expand Advice');
    await p.reload();
    assert.equal(await p.locator('#patch-panel-body').isHidden(), true);
    assert.equal(await p.locator('#advice-panel-body').isHidden(), true);
    await fresh.context.close();
  });

  const PASSWORD = 'e2e password 123';
  const signIn = async (target, email) => {
    await target.goto(`${base}/login?next=/ms-60b/builder.html`);
    await target.fill('#email', email);
    await target.fill('#password', PASSWORD);
    await target.click('button[type="submit"]');
    await target.waitForURL(/builder\.html/);
    await target.locator('.account-button').waitFor();
  };
  const signOut = async (target, choice) => {
    await target.click('.account-button');
    await target.click('[data-action="signout"]');
    await target.locator('.account-dialog button', { hasText: choice }).click();
    await target.waitForLoadState('load');
    await target.locator('.account-signin').waitFor();
  };

  await test('signed out: a Sign in button and a notice that the patches stay in this browser', async () => {
    await page.reload();
    await page.locator('.account-notice').waitFor();
    assert.match(await page.locator('.account-notice').innerText(), /stored only in this browser/);
    assert.ok(await page.locator('.account-local', { hasText: 'Saved in this browser only' }).isVisible());
    await page.locator('.account-notice button', { hasText: 'Dismiss' }).click();
    assert.equal(await page.locator('.account-notice').count(), 0);
    await page.reload();
    await page.locator('.account-signin').waitFor();
    assert.equal(await page.locator('.account-notice').count(), 0, 'dismissed for this session');
    await page.goto(`${base}/ms-60b/`);
    await page.locator('.account-signin').waitFor();
    assert.equal(await page.locator('.account-notice').count(), 0, 'the Effects page saves nothing: no notice');
  });

  await test('signing up keeps the patches of this browser in the new account', async () => {
    await page.goto(`${base}/ms-60b/builder.html`);
    await page.click('.account-signin');
    await page.click('text=Create an account');
    await page.fill('#email', 'e2e@example.com');
    await page.fill('#password', PASSWORD);
    await page.fill('#password-confirm', PASSWORD); // the sign-up form asks for the password twice (b07476a)
    await page.click('button[type="submit"]');
    await page.waitForURL(/builder\.html/);
    await page.locator('.account-button').waitFor();
    await page.locator('.update-bar', { hasText: 'now kept in your account' }).waitFor();
    assert.equal(await page.locator('.account-local').isVisible(), false);
  });

  await test('beta features are under the account, off by default, and independently persistent', async () => {
    await page.click('.account-button');
    assert.equal(await page.locator('.account-version').innerText(), `v. ${release.version}`);
    assert.equal(await page.locator('[data-beta="audition"]').isChecked(), false);
    assert.equal(await page.locator('[data-beta="live"]').isChecked(), false);
    assert.equal(await page.locator('#audition-mode').isHidden(), true);
    assert.equal(await page.locator('#live-mode').isHidden(), true);
    await page.locator('[data-beta="audition"]').check();
    await page.waitForFunction(() => document.querySelector('#audition-mode')?.hidden === false);
    await page.click('.account-button');
    assert.equal(await page.locator('#audition-title').innerText(), 'Pedal audition beta');
    assert.match(await page.locator('#audition-mode').innerText(), /It works for me[\s\S]*hum/);
    await page.locator('#audition-mode [data-report="feedback"]').click();
    await page.locator('dialog.report-dialog').waitFor();
    assert.equal(await page.locator('#report-title').innerText(), 'Send audition feedback');
    assert.match(await page.locator('[name="message"]').inputValue(), /I tested Pedal audition/);
    await page.locator('dialog.report-dialog [data-close]').first().click();
    assert.equal(await page.locator('#live-mode').isHidden(), true, 'Live mode stays off when audition is enabled');
    await page.click('.account-button');
    await page.locator('[data-beta="live"]').check();
    await page.waitForFunction(() => document.querySelector('#live-mode')?.hidden === false);
    assert.equal(await page.locator('#live-toggle').count(), 0, 'Live mode is controlled by the account beta setting');
    assert.equal(await page.locator('#live-mode .Label--success').innerText(), 'tested');
    await page.reload();
    await page.locator('.account-button').waitFor();
    await page.click('.account-button');
    assert.equal(await page.locator('[data-beta="audition"]').isChecked(), true);
    assert.equal(await page.locator('[data-beta="live"]').isChecked(), true);
    await page.click('.account-button');
    await page.evaluate(() => { const entry = readLibrary()[0]; loadPatch(entry, entry.id); });
    await page.fill('#patch-name', 'E2E LIVE SAVE');
    await page.locator('#live-save').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#live-save').innerText(), 'Save changes to My patches');
    await page.click('#live-save');
    await page.waitForFunction(() => document.querySelector('#save-patch')?.disabled === true);
  });

  await test('another device signs in and gets the same patches', async () => {
    const laptop = await device();
    await signIn(laptop.page, 'e2e@example.com');
    await laptop.page.waitForFunction(() => document.querySelector('#library-count').textContent === '2');
    await laptop.context.close();
  });

  // The reminder for visitors without an account (pages with <body data-account-welcome>)
  const reminder = target => target.locator('.account-welcome[open]');
  const settle = async target => { await target.locator('.account-signin').waitFor(); await target.waitForTimeout(300); };
  await test('signed out: the reminder shows the advantages and the links; Maybe later hides it for this visit, Ignore for good', async () => {
    const { context, page: first } = await device({ welcome: true });
    await reminder(first).waitFor();
    assert.match(await reminder(first).innerText(), /free account[\s\S]*every device/);
    assert.equal(await reminder(first).locator('a[href="/register?next=%2Fms-60b%2Fbuilder.html"]').count(), 1, 'sign-up link back to this page');
    assert.equal(await reminder(first).locator('a[href="/login?next=%2Fms-60b%2Fbuilder.html"]').count(), 1, 'sign-in link back to this page');
    // Esc counts as "Maybe later": not again in this tab, whatever the page...
    await first.keyboard.press('Escape');
    await first.locator('.account-welcome').waitFor({ state: 'detached', timeout: 3000 });
    await first.reload();
    await settle(first);
    assert.equal(await first.locator('.account-welcome').count(), 0, 'not again after a reload');
    await first.goto(`${base}/ms-60b/tones.html`);
    await settle(first);
    assert.equal(await first.locator('.account-welcome').count(), 0, 'not again on another page of the same visit');
    // ...but the next visit (a new tab) asks again
    const second = await context.newPage();
    await second.goto(`${base}/ms-60b/tones.html`);
    await reminder(second).waitFor();
    assert.equal(await reminder(second).locator('a[href="/register?next=%2Fms-60b%2Ftones.html"]').count(), 1);
    await reminder(second).locator('button', { hasText: 'Ignore this message' }).click();
    await second.locator('.account-welcome').waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(await second.evaluate(() => localStorage.getItem('account-welcome')), 'ignored');
    // ignored: no more reminders, in new visits either
    const third = await context.newPage();
    await third.goto(`${base}/ms-60b/`);
    await settle(third);
    assert.equal(await third.locator('.account-welcome').count(), 0, 'ignored for good');
    await context.close();
  });

  await test('the reminder shows on the Effects page, not on the documents, and not when signed in', async () => {
    const visitor = await device({ welcome: true });
    await visitor.page.goto(`${base}/ms-60b/`);
    await reminder(visitor.page).waitFor();
    for (const file of ['ms-60b/guide.html', 'privacy.html', 'ms-60b/resources.html', '']) {
      const tab = await visitor.context.newPage();
      await tab.goto(`${base}/${file}`);
      await settle(tab);
      assert.equal(await tab.locator('.account-welcome').count(), 0, `${file}: no reminder`);
      await tab.close();
    }
    await visitor.context.close();
    const member = await device({ welcome: true });
    await signIn(member.page, 'e2e@example.com');
    await member.page.waitForTimeout(500);
    assert.equal(await member.page.locator('.account-welcome').count(), 0, 'signed in: no reminder');
    await member.context.close();
  });

  await test('first sign-in on a browser with its own patches: Not now keeps them aside, then they can be added', async () => {
    const tablet = await device();
    await addEffect(tablet.page, 'DYNAMIC COMPRESSOR');
    await tablet.page.fill('#patch-name', 'TABLET ONLY');
    await tablet.page.click('#save-patch');
    await tablet.page.goto(`${base}/login?next=/ms-60b/builder.html`);
    await tablet.page.fill('#email', 'e2e@example.com');
    await tablet.page.fill('#password', PASSWORD);
    await tablet.page.click('button[type="submit"]');
    const dialog = tablet.page.locator('.account-dialog');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /This browser has 1 patch that is not in your account/);
    await dialog.locator('button', { hasText: 'Not now' }).click();
    await tablet.page.waitForFunction(() => document.querySelector('#library-count').textContent === '2');
    assert.doesNotMatch(await tablet.page.locator('#library-list').innerText(), /TABLET ONLY/);
    await tablet.page.click('.account-button');
    await tablet.page.click('[data-action="aside"]');
    await tablet.page.waitForFunction(() => document.querySelector('#library-count').textContent === '3');
    // synced: the account menu has no status line any more (it only shows one while syncing or after an error)
    await tablet.page.waitForFunction(() => document.querySelector('.account-dropdown') && !document.querySelector('.account-state'));
    await tablet.context.close();
  });

  await test('sign-out removes the data from this browser by default; it comes back at the next sign-in', async () => {
    await page.goto(`${base}/ms-60b/builder.html`);
    await page.locator('.account-button').waitFor();
    await page.waitForFunction(() => document.querySelector('#library-count').textContent === '3');
    await signOut(page, 'Remove from this browser');
    assert.equal(await page.locator('#library-count').innerText(), '0');
    assert.equal(await page.evaluate(() => localStorage.getItem('ms60b-library')), null);
    await signIn(page, 'e2e@example.com');
    await page.waitForFunction(() => document.querySelector('#library-count').textContent === '3');
  });

  await test('the account page shows the saved patches', async () => {
    await page.goto(`${base}/account`);
    assert.match(await page.locator('body').innerText(), /3 MS-60B\+ patches/);
  });

  await test('a tone idea opens in the builder with its chain', async () => {
    const fresh = await device();
    await fresh.page.goto(`${base}/ms-60b/tones.html`);
    assert.ok(await fresh.page.locator('#tone-styles .tone-card').count() >= 5);
    await fresh.page.locator('#bassist-wolstenholme .btn-primary').click();
    await fresh.page.waitForURL(/builder\.html/);
    assert.equal(await fresh.page.inputValue('#patch-name'), 'FUZZ SYNTH');
    assert.equal(await chain(fresh.page), 2);
    await fresh.context.close();
  });

  await test('the catalog page loads and links to the builder', async () => {
    await page.goto(`${base}/ms-60b/`);
    assert.ok(await page.locator('a[href*="builder"]').count());
  });

  await context.close();
  assert.deepEqual(errors, [], `no errors in the browser console:\n${errors.join('\n')}`);
  passed++;
  console.log('✓ no errors in the browser console');
} finally {
  await stop(server);
  await browser.close();
  await rm(dataDir, { recursive: true, force: true });
}
console.log(`\n${passed} passed`);
