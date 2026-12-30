'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { startServer } = require('./server');

const ROOT = path.resolve(__dirname, '..');
const EXTENSION = process.env.MASKIFY_EXTENSION_PATH || ROOT;
const ADDRESS = 'carla@team.example';

test('keyboard command forwards the saved masking style and updates the action count', async () => {
  for (const maskingStyle of ['fakeNames', 'redacted']) {
    let command;
    let sent;
    let saved;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), {
      chrome: {
        commands: { onCommand: { addListener: listener => { command = listener; } } },
        tabs: {
          query: async () => [{ id: 42 }],
          sendMessage: async (id, settings) => { sent = { id, ...settings }; },
        },
        storage: { sync: {
          get: async defaults => ({ ...defaults, maskingStyle, maskCount: 3 }),
          set: settings => { saved = settings; },
        } },
      },
    });
    await command('mask-page');
    assert.equal(sent.id, 42);
    assert.equal(sent.maskingStyle, maskingStyle);
    assert.equal(saved.maskCount, 4);
  }
});

function allocationFixture(names, random = 0) {
  const nodes = [];
  let listener;
  const element = () => ({
    style: {},
    appendChild() {},
    animate() {},
  });
  const document = {
    title: '',
    body: element(),
    createElement: element,
    getElementById: () => null,
    querySelectorAll: () => [],
    createTreeWalker() {
      let index = 0;
      return { nextNode: () => nodes[index++] };
    },
  };
  const context = vm.createContext({
    MASKIFY_NAMES_EN: names,
    MASKIFY_NAMES_ES: names,
    navigator: { language: 'en' },
    Math: Object.assign(Object.create(Math), { random: () => random }),
    NodeFilter: { SHOW_TEXT: 4 },
    document,
    setTimeout() {},
    chrome: {
      runtime: {
        onMessage: { addListener(callback) { listener = callback; } },
        getURL: value => value,
      },
      i18n: { getMessage: () => '' },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'data', 'domain-utils.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'content-scripts', 'content.js'), 'utf8'), context);
  return {
    nodes,
    mask(settings = {}) { listener(settings, {}, () => {}); },
    add(count, prefix = 'person') {
      const added = Array.from({ length: count }, (_, index) => ({
        nodeValue: `${prefix}${index}@team.example`,
      }));
      nodes.push(...added);
      return added;
    },
  };
}

for (const addNumber of [false, true]) {
  for (const addLastInitial of [false, true]) {
    for (const showAsterisk of [false, true]) {
      test(`exhausts distinct pools (number=${addNumber}, initial=${addLastInitial}, marker=${showAsterisk})`, () => {
        const fixture = allocationFixture(['alice', 'bob', 'alice']);
        const preferredSize = 2 * (addLastInitial ? 26 : 1) * (addNumber ? 99 : 1);
        const initialSize = addLastInitial ? 0 : 2 * 26 * (addNumber ? 99 : 1);
        const numberedSize = addNumber ? 0 : 2 * 26 * 99;
        const finiteSize = preferredSize + initialSize + numberedSize;
        const originals = fixture.add(finiteSize + 3);
        fixture.nodes.push({ nodeValue: originals[0].nodeValue });
        fixture.mask({ addNumber, addLastInitial, showAsterisk, domain: ' DEMO.TEST ' });
        const values = originals.map(node => node.nodeValue);
        assert.equal(new Set(values).size, values.length, 'Constant randomness must never cause collisions');
        const marker = showAsterisk ? '\\*\\*\\*' : '';
        const preferred = new RegExp(`^(alice|bob)${addLastInitial ? '_[a-z]' : ''}${addNumber ? '[1-9][0-9]?' : ''}${marker}@demo\\.test$`);
        assert(values.slice(0, preferredSize).every(value => preferred.test(value)));
        if (initialSize) {
          const initial = new RegExp(`^(alice|bob)_[a-z]${addNumber ? '[1-9][0-9]?' : ''}${marker}@demo\\.test$`);
          assert(values.slice(preferredSize, preferredSize + initialSize).every(value => initial.test(value)));
        }
        assert(values.slice(finiteSize).every(value => /^alice_a10[0-2]\*\*\*@demo\.test$/.test(value)));
        assert.equal(fixture.nodes.at(-1).nodeValue, values[0], 'Repeated originals must share a mask');
      });
    }
  }
}

test('later activations preserve old masks and reserve their addresses', () => {
  for (const showAsterisk of [false, true]) {
    const fixture = allocationFixture(['alice']);
    const first = fixture.add(2630);
    const settings = { addNumber: false, addLastInitial: false, showAsterisk };
    fixture.mask(settings);
    const before = first.map(node => node.nodeValue);
    const second = fixture.add(2630, 'new');
    fixture.mask(settings);
    assert.deepEqual(first.map(node => node.nodeValue), before);
    assert.equal(new Set([...first, ...second].map(node => node.nodeValue)).size, 5260);
    fixture.mask(settings);
    assert.equal(new Set(fixture.nodes.map(node => node.nodeValue)).size, 5260);
  }
});

test('small and empty pools finish safely, including the last random slot', () => {
  for (const names of [[], ['alice']]) {
    const fixture = allocationFixture(names, 0.999999);
    const nodes = fixture.add(30);
    fixture.mask({ addNumber: false, addLastInitial: false, showAsterisk: false });
    assert.equal(new Set(nodes.map(node => node.nodeValue)).size, nodes.length);
    assert(nodes.every(node => !node.nodeValue.includes('undefined')));
  }
});

test('a generated candidate cannot be mistaken for a different original', () => {
  const fixture = allocationFixture(['alice']);
  fixture.nodes.push(
    { nodeValue: 'first@team.example' },
    { nodeValue: 'alice@example.com' },
    { nodeValue: 'alice_a@example.com' },
    { nodeValue: 'alice1@example.com' },
    { nodeValue: 'alice@example.com' },
  );
  fixture.mask({ addNumber: false, addLastInitial: false, showAsterisk: false });
  const values = fixture.nodes.map(node => node.nodeValue);
  assert.equal(new Set(values.slice(0, 4)).size, 4);
  assert.equal(values[1], values[4]);
  assert(values.every(value => !['alice@example.com', 'alice_a@example.com', 'alice1@example.com'].includes(value)));
});

for (const locale of ['en', 'es']) {
  test(`tab-title masking (${locale})`, { timeout: 180_000 }, async t => {
    const messages = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', locale, 'messages.json'), 'utf8'));
    const server = await startServer(new Map([
      ['/', ['text/html; charset=utf-8', Buffer.from(
        `<!doctype html><html lang="${locale}"><head><title>Maskify test</title><link rel="icon" href="data:,"></head><body></body></html>`
      )]],
      [`/manual?lang=${locale}`, ['text/html; charset=utf-8', path.join(ROOT, 'web', 'testpage.html')]],
      ['/icons/maskify.svg', ['image/svg+xml', path.join(ROOT, 'icons', 'maskify.svg')]],
      ...[16, 32].map(size => [
        `/icons/maskify${size}x${size}.png`, ['image/png', path.join(ROOT, 'icons', `maskify${size}x${size}.png`)],
      ]),
    ]));
    let profile;
    let context;
    t.after(async () => {
      try {
        if (context) await context.close();
      } finally {
        try {
          await server.close();
        } finally {
          if (profile) fs.rmSync(profile, { recursive: true, force: true });
        }
      }
    });
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'maskify-title-test-'));
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      executablePath: process.env.MASKIFY_CHROME_EXECUTABLE || undefined,
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION}`,
        `--load-extension=${EXTENSION}`,
        `--lang=${locale}`,
      ],
      locale,
      env: { ...process.env, LANGUAGE: locale },
    });
    context.setDefaultTimeout(15_000);
    context.setDefaultNavigationTimeout(15_000);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    assert.equal((await worker.evaluate(() => chrome.i18n.getUILanguage())).split('-')[0], locale);

    async function fixture(subtest, title, body = `<p id="address">${ADDRESS}</p>`) {
      const page = await context.newPage();
      subtest.after(() => page.close());
      await page.goto(server.origin);
      await page.evaluate(({ title, body }) => {
        if (title === null) document.querySelector('title').remove();
        else document.title = title;
        document.body.innerHTML = body;
      }, { title, body });
      return page;
    }

    async function mask(page, settings = {}) {
      await page.evaluate(() => document.getElementById('maskify-toast')?.remove());
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
      await popup.waitForFunction(() => document.querySelector('#previewAddress').textContent.length > 0);
      await popup.locator('#maskingStyle').selectOption('fakeNames');
      await popup.locator('#domainInput').fill(settings.domain ?? '');
      await popup.locator('#addNumber').setChecked(settings.addNumber ?? true);
      await popup.locator('#addLastInitial').setChecked(settings.addLastInitial ?? false);
      await popup.locator('#showAsterisk').setChecked(settings.showAsterisk ?? true);
      await popup.locator('#maskingStyle').selectOption(settings.maskingStyle ?? 'fakeNames');
      // The popup sends its command to the active tab, not its own page.
      await page.bringToFront();
      const [toast] = await Promise.all([
        page.waitForSelector('#maskify-toast', { state: 'attached' }),
        // The handler closes its own page; do not wait for a Playwright click to finish afterward.
        popup.locator('#sendmessageid').evaluate(button => button.click()),
      ]);
      const message = await toast.textContent();
      if (!popup.isClosed()) await popup.close();
      return message;
    }

    await t.test('the localized manual test page demonstrates title masking', async subtest => {
      const page = await context.newPage();
      subtest.after(() => page.close());
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${server.origin}/manual?lang=${locale}`);
      assert.equal(await page.locator('h1').textContent(), locale === 'en' ? 'Maskify test page' : 'P\u00e1gina de prueba de Maskify');
      assert.equal(await page.locator('[data-i18n="h2_9"]').count(), 1);
      const before = await page.title();
      assert(before.endsWith('support@acme.com'));
      await mask(page);
      const address = (await page.locator('[data-i18n="scenario1Text"]').textContent())
        .match(/[a-z]+\d+\*\*\*@example\.com/);
      assert(address, 'The first scenario must contain a masked address');
      assert.equal(await page.title(), before.replace('support@acme.com', address[0]));
      assert.deepEqual(errors, []);
    });

    await t.test('shares replacements across the title, page text, links, and fields', async subtest => {
      const page = await fixture(subtest, `Team & status | ${ADDRESS} | ${ADDRESS}`, `
        <h1 id="address">${ADDRESS}</h1>
        <p id="stable">Keep this text.</p>
        <a id="link" href="mailto:${ADDRESS}">${ADDRESS}</a>
        <input id="email" value="${ADDRESS}" placeholder="${ADDRESS}">
        <textarea id="notes">Contact ${ADDRESS}.</textarea>
      `);
      const message = await mask(page);
      const replacement = await page.locator('#address').textContent();
      assert.match(replacement, /^[a-z]+\d+\*\*\*@example\.com$/);
      assert.equal(await page.title(), `Team & status | ${replacement} | ${replacement}`);
      assert.equal(await page.locator('#stable').textContent(), 'Keep this text.');
      assert.equal(await page.locator('#link').textContent(), replacement);
      assert.equal(await page.locator('#link').getAttribute('href'), `mailto:${replacement}`);
      assert.equal(await page.locator('#email').inputValue(), replacement);
      assert.equal(await page.locator('#email').getAttribute('placeholder'), replacement);
      assert.equal(await page.locator('#notes').inputValue(), `Contact ${replacement}.`);
      assert(message.includes(messages.toastSingular.message.replace('$1', '1')));
    });

    await t.test('masks and counts an address that appears only in the title', async subtest => {
      const page = await fixture(subtest, `${ADDRESS} / ${ADDRESS} | Support`, '<p id="stable">No email here.</p>');
      const message = await mask(page);
      assert.match(await page.title(), /^([a-z]+\d+\*\*\*@example\.com) \/ \1 \| Support$/);
      assert.equal(await page.locator('#stable').textContent(), 'No email here.');
      assert(message.includes(messages.toastSingular.message.replace('$1', '1')));
    });

    await t.test('allocates distinct masks beyond the locale name pool and on later activations', async subtest => {
      const originals = Array.from({ length: 80 }, (_, index) => `person${index}@team.example`);
      const page = await fixture(subtest, 'Distinct addresses', originals.map(address => `<p class="person">${address}</p>`).join(''));
      const settings = { addNumber: false, addLastInitial: false, showAsterisk: false };
      const message = await mask(page, settings);
      const first = await page.locator('.person').allTextContents();
      assert.equal(new Set(first).size, 80);
      assert(first.some(value => /_[a-z]@example\.com$/.test(value)), 'The initial tier must be used after names run out');
      assert(message.includes(messages.toastPlural.message.replace('$1', '80')));
      await page.evaluate(() => {
        const node = document.createElement('p');
        node.className = 'person';
        node.textContent = 'new@team.example';
        document.body.appendChild(node);
      });
      await mask(page, settings);
      const second = await page.locator('.person').allTextContents();
      assert.deepEqual(second.slice(0, 80), first);
      assert.equal(new Set(second).size, 81);
    });

    for (const showAsterisk of [true, false]) {
      await t.test(`honors format options and preserves an already-masked title (marker=${showAsterisk})`, async subtest => {
        const page = await fixture(subtest, `Contact ${ADDRESS}`);
        const settings = { domain: 'demo.test', addNumber: false, addLastInitial: true, showAsterisk };
        await mask(page, settings);
        const replacement = await page.locator('#address').textContent();
        assert.match(replacement, showAsterisk ? /^[a-z]+_[a-z]\*\*\*@demo\.test$/ : /^[a-z]+_[a-z]@demo\.test$/);
        const title = `Contact ${replacement}`;
        assert.equal(await page.title(), title);
        await mask(page, settings);
        assert.equal(await page.title(), title);
        assert.equal(await page.locator('#address').textContent(), replacement);
      });
    }

    await t.test('persists format preferences and restores them in a reloaded popup', async subtest => {
      const page = await fixture(subtest, `Contact ${ADDRESS}`);
      await mask(page, { domain: 'demo.test', addNumber: false, addLastInitial: true, showAsterisk: false });
      const saved = await worker.evaluate(() => chrome.storage.sync.get(null));
      assert.equal(saved.domain, 'demo.test');
      assert.equal(saved.addNumber, false);
      assert.equal(saved.addLastInitial, true);
      assert.equal(saved.showAsterisk, false);
      assert(saved.maskCount > 0);
      const popup = await context.newPage();
      subtest.after(() => popup.close());
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
      await popup.reload();
      await popup.waitForFunction(() => document.querySelector('#domainInput').value === 'demo.test');
      assert.equal(await popup.locator('#addNumber').isChecked(), false);
      assert.equal(await popup.locator('#addLastInitial').isChecked(), true);
      assert.equal(await popup.locator('#showAsterisk').isChecked(), false);
      assert.match(await popup.locator('#previewAddress').textContent(), /^[a-z]+_r@demo\.test$/);
    });

    await t.test('redacts every supported location with fixed-length inherited-color bars', async subtest => {
      const bar = '\u2588'.repeat(12);
      const other = 'longer.address@another.example';
      const page = await fixture(subtest, `${ADDRESS} / ${other}`, `
        <p id="address" style="color: rgb(120, 30, 60)">${ADDRESS} / ${other}</p>
        <a id="link" href="mailto:${ADDRESS}">${ADDRESS}</a>
        <input id="email" value="${ADDRESS}" placeholder="${other}">
        <textarea id="notes" placeholder="${other}">Contact ${ADDRESS}.</textarea>
      `);
      const message = await mask(page, {
        maskingStyle: 'redacted', domain: 'demo.test',
        addNumber: false, addLastInitial: true, showAsterisk: false,
      });
      assert.equal(await page.title(), `${bar} / ${bar}`);
      assert.equal(await page.locator('#address').textContent(), `${bar} / ${bar}`);
      assert.equal(await page.locator('#address > *').count(), 0);
      assert.equal(await page.locator('#address').evaluate(node => getComputedStyle(node).color), 'rgb(120, 30, 60)');
      assert.equal(await page.locator('#link').textContent(), bar);
      assert.equal(await page.locator('#link').getAttribute('href'), `mailto:${bar}`);
      assert.equal(await page.locator('#email').inputValue(), bar);
      assert.equal(await page.locator('#email').getAttribute('placeholder'), bar);
      assert.equal(await page.locator('#notes').inputValue(), `Contact ${bar}.`);
      assert.equal(await page.locator('#notes').getAttribute('placeholder'), bar);
      assert(message.includes(messages.toastPlural.message.replace('$1', '2')));
      const saved = await worker.evaluate(() => chrome.storage.sync.get(null));
      assert.equal(saved.maskingStyle, 'redacted');
      assert.equal(saved.domain, 'demo.test');
      assert.equal(saved.addLastInitial, true);
      assert.equal(saved.showAsterisk, false);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
      await popup.waitForFunction(() => document.querySelector('#maskingStyle').value === 'redacted');
      assert.equal(await popup.locator('#previewAddress').textContent(), bar);
      assert.equal(await popup.locator('#styleRedacted').textContent(), messages.styleRedacted.message);
      for (const id of ['domainInput', 'addNumber', 'addLastInitial', 'showAsterisk']) {
        assert(await popup.locator(`#${id}`).isDisabled());
      }
      await popup.locator('#maskingStyle').selectOption('fakeNames');
      assert.equal(await popup.locator('#domainInput').isEnabled(), true);
      assert.match(await popup.locator('#previewAddress').textContent(), /^[a-z]+_r@demo\.test$/);
      await popup.close();
      const repeated = await mask(page, { maskingStyle: 'redacted' });
      assert.equal(await page.title(), `${bar} / ${bar}`);
      assert(repeated.includes(messages.toastNoEmails.message));
    });

    await t.test('does not rewrite non-email, empty, or missing titles', async subtest => {
      for (const title of ['Team & @support - Status', '', null]) {
        const page = await fixture(subtest, title);
        await page.evaluate(() => {
          window.titleMutationCount = 0;
          new MutationObserver(records => { window.titleMutationCount += records.length; })
            .observe(document.head, { subtree: true, childList: true, characterData: true });
        });
        await mask(page);
        assert.match(await page.locator('#address').textContent(), /\*\*\*@example\.com$/);
        assert.equal(await page.title(), title ?? '');
        assert.equal(await page.locator('head title').count(), title === null ? 0 : 1);
        assert.equal(await page.evaluate(() => window.titleMutationCount), 0);
      }
    });
  });
}
