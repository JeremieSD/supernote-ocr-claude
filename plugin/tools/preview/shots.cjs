/**
 * Walks through the plugin in a headless browser, checks that each step
 * shows what it should, and saves pictures of the screens.
 *
 *   node tools/preview/shots.cjs [output folder]      (npm run preview:check)
 *
 * Pictures go to tools/preview/dist/shots unless a folder is given.
 * Needs Playwright with Chromium, which is not a dependency of this project:
 *   npm install --no-save playwright && npx playwright install chromium
 */

const path = require('path');
const fs = require('fs');

const out = path.resolve(process.argv[2] || path.join(__dirname, 'dist', 'shots'));
const scale = Number(process.env.SHOT_SCALE || 2);

async function main() {
  const {chromium} = require('playwright');
  const {servePreview} = await import('./serve.mjs');
  const {server, url} = await servePreview(0);
  fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch();
  const problems = [];
  let page;

  const open = async query => {
    if (page) {
      await page.close();
    }
    // 702 x 936 at 2x is the 1404 x 1872 of a Supernote screen.
    page = await browser.newPage({viewport: {width: 702, height: 936}, deviceScaleFactor: scale});
    page.on('pageerror', error => problems.push('page error: ' + error.message));
    page.on('console', message => {
      const text = message.text();
      if (message.type() === 'error' && text.indexOf('BackHandler is not supported') === -1) {
        problems.push('console error: ' + text.slice(0, 400));
      }
    });
    await page.goto(url + query);
  };
  const shot = async name => {
    await page.waitForTimeout(200);
    await page.screenshot({path: path.join(out, name + '.png')});
  };
  const visible = locator => locator.locator('visible=true').first();
  const tap = label => visible(page.getByRole('button', {name: label, exact: true})).click();
  const tapStart = label => visible(page.getByRole('button', {name: label})).click();
  const pick = label => visible(page.getByRole('radio', {name: label, exact: true})).click();
  const see = async (text, exact = false) => {
    await visible(page.getByText(text, {exact})).waitFor({timeout: 15000});
  };
  const type = async (label, text) => {
    const field = visible(page.getByLabel(label, {exact: true}));
    await field.fill(text);
    await field.blur();
  };
  const demo = code => page.evaluate(code);

  // 1. First start: permission, then setting up the connection.
  await open('?state=fresh&files=ask');
  await see('Allow access to your files');
  await shot('01-permission');
  await tap('Allow file access');
  await see('One step to go');
  await shot('02-first-start');
  await tap('Set up the connection');
  await pick('WebDAV');
  await type('Address of the vault folder', 'http://192.168.1.10:8080/');
  await type('User name', 'me');
  await type('Password', 'demo');
  await tap('Test the connection');
  await see('It works', true);
  await shot('03-connection');
  await tap('< Back');

  // 2. First sync.
  await see('Not synced yet.');
  await tap('Sync now');
  await see('Synced', true);
  await see('7 received');
  await shot('04-sync');
  await tap('Done');
  await see('Last sync today');
  await shot('05-home');

  // 3. Browsing and reading.
  await tap('Browse the vault');
  await see('Projects /');
  await shot('06-vault');
  await tap('Projects /');
  await tap('Garden plan');
  await see('A plan for the raised bed');
  await shot('07-note');
  // Tick a task: it is saved to the note.
  await visible(page.getByRole('checkbox', {name: 'Task'})).click();
  await page.waitForFunction(
    () => window.demo.device.fs.text('/storage/emulated/0/Document/Obsidian/Projects/Garden plan.md').includes('- [x] Buy compost'),
  );
  await tap('Contents');
  await see('Tasks', true);
  await shot('08-contents');
  await tap('Notes');
  await see('The bed is 1.2 m by 2.4 m');
  // A link to a heading in another note.
  await visible(page.getByText('Welcome \u203a This week', {exact: true})).click();
  await see('Measure the raised bed');
  await tap('< Back');
  await tap('< Back');
  await tap('Search');
  await type('Words in the name of a note or file', 'book');
  await see('Book notes', true);
  await shot('09-search');
  await tap('< Back');
  await tap('< Back');
  await tap('< Back');

  // 4. Quick capture from a lasso selection.
  await demo('window.demo.lasso()');
  await see('Quick capture');
  await page.waitForFunction(() => {
    const field = document.querySelector('textarea');
    return field && field.value === 'Seed swap on the 14th';
  });
  await pick('Task');
  await shot('10-capture');
  await tap('Add to the vault');
  await see('Added to Inbox.md');
  await shot('11-captured');
  await tap('Open the note');
  await see('Seed swap on the 14th');
  await tap('< Back');

  // A lassoed question: answered on the page and kept in the vault.
  await demo('window.demo.ask()');
  await page.waitForFunction(() => window.demo.device.assistant.inserted.length === 1);
  await see('Browse the vault');
  // No room on the page: the answer is shown first.
  await demo(`(() => {
    const {selection} = window.demo.device.assistant;
    selection.occupied = [{left: 0, top: 0, right: 1920, bottom: 2560}];
    window.demo.ask();
  })()`);
  await see('There is not enough blank space');
  await shot('22-answer');
  await tap('Put it on the page anyway');
  await page.waitForFunction(() => window.demo.device.assistant.inserted.length === 2);
  await tapStart('Ask Claude');
  await see('Keep each question and answer');
  await shot('23-claude-settings');
  await tap('< Back');

  // 5. Handwriting to Obsidian.
  await tap('Handwriting to Obsidian');
  await see('Export all new and changed (3)');
  await shot('12-notebooks');
  await tapStart('Export "Meeting notes.note"');
  await see('2 pages, 2 with recognised text');
  await shot('13-exported');
  await tap('Open the note');
  await see('Water butt: ask Sam');
  await shot('14-exported-note');
  await tap('< Back');
  await tap('Back to the list');
  await tapStart('Export all new and changed (2)');
  await see('2 of 2 notebooks exported');
  await tap('Sync now');
  await see('Synced', true);
  await see('sent');
  await shot('15-sync-back');
  await tap('Done');

  // 6. A note changed in both places: both versions are kept.
  await demo(`(() => {
    const d = window.demo.device;
    d.remote.put('Daily/2026-12-23.md', '# 2026-12-23\\n\\nEdited on the computer.\\n');
    d.fs.seed('/storage/emulated/0/Document/Obsidian/Daily/2026-12-23.md', '# 2026-12-23\\n\\nEdited on the Supernote.\\n');
  })()`);
  await tap('Sync now');
  await see('Changed on both sides');
  await see('Both versions kept');
  await shot('16-conflict');
  await tap('Done');

  // 7. Many files vanish from the vault: nothing is deleted without asking.
  await demo(`(() => {
    const d = window.demo.device;
    for (const path of d.remote.paths()) {
      if (path !== 'Welcome.md') {
        d.remote.del(path);
      }
    }
  })()`);
  await tap('Sync now');
  await see('deletions were held back');
  await shot('17-held-deletions');
  await tap('Bring those files back');
  await see('Synced', true);
  await tap('Done');

  // 8. Settings, log and help.
  await tap('Settings');
  await see('Where the vault lives');
  await shot('18-settings');
  await tap('Sync options');
  await see('When a note changed on both sides');
  await shot('19-sync-options');
  await tap('< Back');
  await tap('Handwriting export');
  await see('Recognise the handwriting');
  await tap('< Back');
  await tap('Quick capture');
  await see('Captured text goes to');
  await tap('< Back');
  await tap('This device');
  await see('Vault folder on this device');
  await tap('< Back');
  await tap('Maintenance');
  await see('Forget the sync history');
  await tap('Show the log');
  await see('Sync finished');
  await shot('20-log');
  await tap('< Back');
  await tap('< Back');
  await tap('< Back');
  await tap('Help');
  await see('What you can do');
  await shot('21-help');

  await browser.close();
  server.close();
  if (problems.length > 0) {
    throw new Error('The preview reported problems:\n' + problems.join('\n'));
  }
  console.log('Walk-through passed. Pictures are in ' + out);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
