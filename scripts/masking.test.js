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
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'data', 'redaction.js'), 'utf8'), context);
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
      await page.reload();
      await page.keyboard.press('b');
      assert(await page.locator('.maskify-hl').count() > 0);
      await mask(page, { maskingStyle: 'redacted' });
      const tiles = await page.locator('maskify-redaction').elementHandles();
      assert(tiles.length > 0, 'Redacted mode must create tiles inside the demo highlights');
      const hashes = await page.locator('maskify-redaction').allTextContents();
      assert(hashes.every(text => text === '########'));
      await page.keyboard.press('b');
      assert.equal(await page.locator('.maskify-hl').count(), 0);
      assert.equal(await page.locator('maskify-redaction').count(), tiles.length);
      assert.deepEqual(await page.locator('maskify-redaction').allTextContents(), hashes);
      for (const tile of tiles) assert(await tile.evaluate(node => node.isConnected));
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

    await t.test('redacts rich text with synthetic mosaics and uses ASCII in plain contexts', async subtest => {
      const bar = '########';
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
      assert.equal(await page.locator('#address > maskify-redaction').count(), 2);
      assert((await page.locator('#address').ariaSnapshot()).includes(bar));
      assert.equal(await page.locator('#address').evaluate(node => getComputedStyle(node).color), 'rgb(120, 30, 60)');
      assert.equal(await page.locator('#link').textContent(), bar);
      assert.equal(await page.locator('#link').getAttribute('href'), `mailto:${bar}`);
      assert.equal(await page.locator('#email').inputValue(), bar);
      assert.equal(await page.locator('#email').getAttribute('value'), bar);
      assert.equal(await page.locator('#email').getAttribute('placeholder'), bar);
      assert.equal(await page.locator('#notes').inputValue(), `Contact ${bar}.`);
      assert.equal(await page.locator('#notes').getAttribute('placeholder'), bar);
      assert(message.includes(messages.toastPlural.message.replace('$1', '2')));
      const mosaics = await page.locator('maskify-redaction').evaluateAll(nodes => nodes.map(node => ({
        text: node.textContent,
        width: node.getBoundingClientRect().width,
        height: node.getBoundingClientRect().height,
        hostColor: getComputedStyle(node.parentElement).color,
        cell: Math.max(2, Math.round(parseFloat(getComputedStyle(node.parentElement).fontSize) / 4)),
        background: getComputedStyle(node).backgroundImage,
        attributes: [...node.attributes].map(attribute => attribute.name),
        selected: (() => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          const result = selection.toString();
          selection.removeAllRanges();
          return result;
        })(),
      })));
      assert.equal(mosaics.length, 3);
      for (const mosaic of mosaics) {
        assert.equal(mosaic.text, bar);
        assert.equal(mosaic.selected, bar);
        assert(mosaic.width > 0 && mosaic.width % mosaic.cell === 0);
        assert(mosaic.height > 0 && mosaic.height % mosaic.cell === 0);
        assert.equal(mosaic.background.match(/linear-gradient/g).length, mosaic.height / mosaic.cell);
        assert.deepEqual(mosaic.attributes, ['style']);
      }
      assert.equal(new Set(mosaics.map(mosaic => mosaic.background)).size, mosaics.length);
      const patterns = [];
      for (const tile of await page.locator('maskify-redaction').all()) {
        const png = await tile.screenshot({ scale: 'css' });
        const cell = mosaics[patterns.length].cell;
        patterns.push(await page.evaluate(async ({ base64, cell }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, image.width, image.height).data;
          const cells = [];
          for (let y = 0; y < image.height; y++) {
            for (let x = 0; x < image.width; x++) {
              const offset = (y * image.width + x) * 4;
              if (pixels[offset + 3] !== 255) throw new Error('Screenshot must have an opaque page background');
              const center = Math.floor(cell / 2);
              if (x % cell === center && y % cell === center) {
                const interior = ((y - 1) * image.width + x - 1) * 4;
                for (let channel = 0; channel < 3; channel++) {
                  if (Math.abs(pixels[offset + channel] - pixels[interior + channel]) > 1) {
                    throw new Error('Pixels must form flat font-relative tiles');
                  }
                }
                cells.push([...pixels.slice(offset, offset + 3)]);
              }
            }
          }
          return { cells, columns: Math.ceil((image.width - Math.floor(cell / 2)) / cell) };
        }, { base64: png.toString('base64'), cell }));
      }
      for (const [index, { cells, columns }] of patterns.entries()) {
        const color = mosaics[index].hostColor.match(/\d+/g).map(Number);
        assert(cells.every(pixel => [0, 64 / 255, 128 / 255, 192 / 255, 1].some(alpha =>
          pixel.every((channel, i) => Math.abs(channel - (255 * (1 - alpha) + color[i] * alpha)) <= 1))),
        'Lettering uses the actual text color and quantized coverage, allowing compositor rounding');
        const shades = cells.map(pixel => Math.min(...pixel));
        assert(shades.slice(0, columns).every(shade => shade === 255), 'Space above the glyphs must stay clear');
        assert(shades.filter(shade => shade < 250).length > 20, 'The baseline must have visible strokes');
        assert(shades.filter(shade => shade === 255).length > shades.length * 0.3, 'The background must stay sparse');
        assert(Math.max(...shades) - Math.min(...shades) > 60, 'Lettering needs visible contrast');
        for (const period of [1, 2, 4, 8, 16]) {
          assert(shades.some((shade, index) => index % columns >= period && shade !== shades[index - period]),
            `Pattern must not repeat every ${period} columns`);
        }
      }
      await page.locator('maskify-redaction').first().hover();
      await page.evaluate(() => { document.body.style.padding = '7px'; });
      assert.deepEqual(await page.locator('maskify-redaction').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).backgroundImage)), mosaics.map(mosaic => mosaic.background));
      assert.equal(await page.locator('body').evaluate(node => node.innerHTML.includes('carla@') || node.innerHTML.includes('longer.address@')), false);
      const saved = await worker.evaluate(() => chrome.storage.sync.get(null));
      assert.equal(saved.maskingStyle, 'redacted');
      assert.equal(saved.domain, 'demo.test');
      assert.equal(saved.addLastInitial, true);
      assert.equal(saved.showAsterisk, false);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
      await popup.waitForFunction(() => document.querySelector('#maskingStyle').value === 'redacted');
      assert.equal(await popup.locator('#previewAddress').textContent(), bar);
      assert.equal(await popup.locator('#previewAddress maskify-redaction').count(), 1);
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
      assert.equal(await page.locator('maskify-redaction').count(), 3);
      assert.deepEqual(await page.locator('maskify-redaction').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).backgroundImage)), mosaics.map(mosaic => mosaic.background));
      assert(repeated.includes(messages.toastNoEmails.message));
    });

    await t.test('keeps bounded ink gaps in sentences, line starts and right-aligned cells', async subtest => {
      const fonts = ['normal 400 10px Arial', 'normal 400 32px Arial',
        "normal 400 10px 'Courier New'", "normal 700 48px 'Courier New'",
        'italic 700 10px Georgia', 'italic 700 48px Georgia'];
      const page = await fixture(subtest, 'Inline redaction geometry', fonts.map((font, index) => `
        <section style="font:${font};color:rgb(0,103,175);background:white">
          <p>Contact <span class="gap-tile">${index}@team.example</span><b class="next"> now.</b></p>
          <p><span class="gap-tile">much.longer.${index}@team.example</span><b class="next"> next.</b></p>
          <table style="width:100%;table-layout:fixed"><tr><td style="text-align:right"><span class="gap-tile">right.${index}@team.example</span><b class="next"> end.</b></td></tr></table>
          <table style="width:100%;table-layout:fixed"><tr><td style="text-align:right"><span class="gap-tile">last.${index}@team.example</span></td></tr></table>
        </section>`).join(''));
      await mask(page, { maskingStyle: 'redacted' });
      const tiles = page.locator('.gap-tile maskify-redaction');
      assert.equal(await tiles.count(), fonts.length * 4);
      for (const tile of await tiles.elementHandles()) {
        const geometry = await tile.evaluate(node => {
          const box = node.getBoundingClientRect();
          const host = node.parentElement;
          const next = host.nextElementSibling?.getBoundingClientRect();
          const line = host.parentElement;
          const lineStyle = getComputedStyle(line);
          const style = getComputedStyle(node);
          return { width: box.width, cell: parseFloat(style.backgroundSize.split(',')[0].split(' ')[1]),
            following: next ? next.left - box.right : null,
            alignment: next ? line.tagName === 'P' && line.firstChild === host ? box.left - line.getBoundingClientRect().left : 0
              : line.getBoundingClientRect().right - parseFloat(lineStyle.paddingRight) - box.right,
            text: node.textContent };
        });
        const png = await tile.screenshot({ scale: 'css' });
        const ink = await page.evaluate(async base64 => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, image.width, image.height).data;
          let left = image.width, right = -1;
          for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
            const offset = (y * image.width + x) * 4;
            if (pixels[offset] < 245 || pixels[offset + 1] < 245 || pixels[offset + 2] < 245) {
              left = Math.min(left, x); right = Math.max(right, x);
            }
          }
          return { left, rightGap: image.width - right - 1, visible: right >= left };
        }, png.toString('base64'));
        assert(ink.visible);
        assert(ink.left <= geometry.cell + 1, 'Leading ink gap must be at most one coarse cell');
        assert(ink.rightGap <= geometry.cell + 1, 'Trailing ink gap must be at most one coarse cell');
        if (geometry.following !== null) {
          assert(Math.abs(geometry.following) <= 1, 'Following inline text must start at the tile boundary');
        }
        assert(Math.abs(geometry.alignment) <= 1,
          `Line-start and right-aligned tiles must meet the content edge: ${JSON.stringify(geometry)}`);
        assert.equal(geometry.text, '########');
        assert.equal(geometry.width % geometry.cell, 0);
      }
    });

    await t.test('matches host styling and aligns native hash selection with synthetic pixels', async subtest => {
      const cases = [
        { font: 'normal 400 10px Arial', color: [15, 100, 170, 0.55], background: [245, 230, 202], opacity: 1 },
        { font: 'italic 700 24px Georgia', color: [180, 40, 60, 1], background: [255, 255, 255], opacity: 1 },
        { font: "normal 400 14px 'Courier New'", color: [65, 205, 125, 1], background: [18, 26, 31], opacity: 1 },
        { font: 'italic 900 48px Georgia', color: [60, 120, 16, 0.7], background: [230, 245, 220], opacity: 0.6 },
        { font: 'normal 400 16px Arial', color: [0, 120, 212, 1], background: [255, 255, 255], opacity: 1 },
        { font: 'normal 400 64px Arial', color: [0, 120, 212, 1], background: [255, 255, 255], opacity: 1 },
        { font: 'normal 700 8px Arial', color: [0, 120, 212, 1], background: [255, 255, 255], opacity: 1 },
        { font: 'italic 700 48px Georgia', color: [35, 65, 90, 1], background: [232, 239, 252], opacity: 1 },
        { font: 'normal 400 16px Georgia', color: [35, 65, 90, 1], background: [255, 255, 255], opacity: 1 },
        { font: 'normal 400 10px Georgia', color: [35, 65, 90, 1], background: [255, 255, 255], opacity: 1 },
        { font: "normal 400 10px 'Courier New'", color: [65, 205, 125, 1], background: [18, 26, 31], opacity: 1 },
        { font: "normal 700 48px 'Courier New'", color: [65, 205, 125, 1], background: [18, 26, 31], opacity: 1 },
      ];
      const page = await fixture(subtest, 'Host styling', cases.map((item, index) => `
        <div id="host-${index}" style="font:${item.font};color:rgba(${item.color.join(',')});background:rgb(${item.background.join(',')});opacity:${item.opacity};white-space:nowrap">
          Aa <span class="short">a${index}@team.example</span><i class="baseline" style="display:inline-block;width:2px;height:1px;vertical-align:baseline;background:red"></i>
          <div class="long">much.longer.address${index}@another.example</div>
        </div>`).join(''));
      await mask(page, { maskingStyle: 'redacted' });
      const patterns = [];
      const sizes = [];
      const cells = [];
      for (const [index, item] of cases.entries()) {
        const host = page.locator(`#host-${index}`);
        const tile = host.locator('.short maskify-redaction');
        const state = await host.evaluate(node => {
          const short = node.querySelector('.short maskify-redaction');
          const long = node.querySelector('.long maskify-redaction');
          const style = getComputedStyle(short);
          const parent = getComputedStyle(short.parentElement);
          const box = short.getBoundingClientRect();
          const other = long.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(short);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          const selected = getSelection().toString();
          const selectionBox = range.getBoundingClientRect();
          const carets = Array.from({ length: short.firstChild.length + 1 }, (_, offset) => {
            const caret = document.createRange();
            caret.setStart(short.firstChild, offset);
            caret.collapse(true);
            return caret.getBoundingClientRect().left - box.left;
          });
          const nativeMarker = document.createElement('i');
          nativeMarker.style.cssText = 'all:initial!important;display:inline-block!important;width:0!important;height:0!important;vertical-align:baseline!important';
          short.append(nativeMarker);
          const nativeBaseline = nativeMarker.getBoundingClientRect().bottom;
          nativeMarker.remove();
          const partial = document.createRange();
          partial.setStart(short.firstChild, 4);
          partial.setEnd(short.firstChild, 8);
          const partialBox = partial.getBoundingClientRect();
          getSelection().removeAllRanges();
          return {
            font: [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle],
            parentFont: [parent.fontFamily, parent.fontSize, parent.fontWeight, parent.fontStyle],
            width: box.width, height: box.height, otherWidth: other.width, otherHeight: other.height,
            baseline: box.bottom + parseFloat(style.verticalAlign),
            markerBaseline: node.querySelector('.baseline').getBoundingClientRect().bottom,
            nativeBaseline, carets,
            partial: { text: partial.toString(), left: partialBox.left - box.left, right: partialBox.right - box.left },
            selection: { left: selectionBox.left - box.left, right: selectionBox.right - box.left,
              top: selectionBox.top - box.top, bottom: selectionBox.bottom - box.top },
            background: style.backgroundColor, pattern: style.backgroundImage, selected,
            cell: parseFloat(style.backgroundSize.split(',')[0].split(' ')[1]),
            positions: style.backgroundPosition,
          };
        });
        assert.deepEqual(state.font, state.parentFont);
        assert.equal(state.background, 'rgba(0, 0, 0, 0)');
        assert.equal(state.selected, '########');
        assert(state.otherWidth > 0, 'Each independent decoy must have visible dimensions');
        assert.equal(state.height, state.otherHeight);
        assert(Math.abs(state.baseline - state.markerBaseline) <= 1, 'Decoy baseline must match adjacent text');
        assert(Math.abs(state.nativeBaseline - state.markerBaseline) <= 1, 'Native hashes must share the decoy and surrounding text baseline');
        assert(state.carets.every((caret, index) => index === 0 || caret > state.carets[index - 1]));
        assert(Math.abs(state.carets[0] - state.selection.left) <= 2);
        assert(Math.abs(state.carets.at(-1) - state.selection.right) <= 2);
        assert.equal(state.partial.text, '####');
        assert(Math.abs(state.partial.left - state.carets[4]) <= 2);
        assert(Math.abs(state.partial.right - state.selection.right) <= 2);
        const cell = Math.max(2, Math.round(parseFloat(state.parentFont[1]) / 4));
        assert.equal(state.cell, cell);
        assert(state.width % cell === 0 && state.height % cell === 0);
        assert.equal(state.pattern.match(/linear-gradient/g).length, state.height / cell);
        const positions = state.positions.split(',').map(position => position.trim());
        assert(positions.every((position, row) => position === `0px ${row * cell}px`));
        cells.push(cell);
        patterns.push(state.pattern);
        sizes.push(state.height);
        const png = await tile.screenshot({ scale: 'css' });
        const rendered = await page.evaluate(async ({ base64, item, cell }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, image.width, image.height).data;
          const background = item.background.map(channel => channel * item.opacity + 255 * (1 - item.opacity));
          const cells = [];
          const center = Math.floor(cell / 2);
          let flat = true;
          for (let y = center; y < image.height; y += cell) {
            for (let x = center; x < image.width; x += cell) {
              const offset = (y * image.width + x) * 4;
              if (item.opacity === 1) {
                const adjacent = ((y - 1) * image.width + x - 1) * 4;
                for (let channel = 0; channel < 3; channel++) {
                  if (Math.abs(pixels[offset + channel] - pixels[adjacent + channel]) > 2) flat = false;
                }
              }
              cells.push([...pixels.slice(offset, offset + 3)]);
            }
          }
          const clear = pixel => pixel.every((channel, i) => Math.abs(channel - background[i]) <= 2);
          const valid = pixel => {
            const channel = item.color.findIndex((value, i) =>
              i < 3 && Math.abs(value - item.background[i]) > 50);
            const coverage = (pixel[channel] - background[channel]) /
              ((item.color[channel] - item.background[channel]) * item.color[3] * item.opacity);
            // Composited opacity layers can resample cells at fractional layout coordinates.
            const levels = item.opacity === 1 ? [0, 64 / 255, 128 / 255, 192 / 255, 1]
              : [Math.max(0, Math.min(1, coverage))];
            return levels.some(coverage =>
              pixel.every((channel, i) => {
                const alpha = item.color[3] * coverage;
                const foreground = item.color[i] * alpha + item.background[i] * (1 - alpha);
                return Math.abs(channel - (foreground * item.opacity + 255 * (1 - item.opacity))) <= 2;
              }));
          };
          const columns = Math.ceil((image.width - center) / cell);
          const ink = cells.map((pixel, index) => ({ pixel,
            x: index % columns * cell, y: Math.floor(index / columns) * cell })).filter(({ pixel }) => !clear(pixel));
          return {
            valid: cells.every(valid),
            invalid: cells.filter(pixel => !valid(pixel)).slice(0, 4),
            visible: cells.filter(pixel => !clear(pixel)).length,
            flat,
            ink: { left: Math.min(...ink.map(point => point.x)), right: Math.max(...ink.map(point => point.x)) + cell,
              top: Math.min(...ink.map(point => point.y)), bottom: Math.max(...ink.map(point => point.y)) + cell },
            clearEdges: cells.every((pixel, index) =>
              index < columns || index >= cells.length - columns || index % columns === 0 ||
              index % columns === columns - 1 ? clear(pixel) : true),
          };
        }, { base64: png.toString('base64'), item, cell });
        assert(rendered.valid, `Host ${index}: actual pixels must preserve exact color/alpha: ${JSON.stringify(rendered.invalid)}`);
        assert(rendered.visible > 3, 'Small and large fonts must render visible synthetic strokes');
        assert(rendered.clearEdges, `Host ${index}: padding must prevent clipping on every edge`);
        assert(rendered.flat, `Host ${index}: screenshot pixels must retain coarse font-relative cells`);
        assert(Math.abs(state.selection.left - rendered.ink.left) <= cell,
          `Host ${index}: native selection must begin at the synthetic ink`);
        assert(Math.abs(state.selection.right - rendered.ink.right) <= cell,
          `Host ${index}: native selection must span the synthetic ink`);
        const overlap = Math.min(state.selection.bottom, rendered.ink.bottom) - Math.max(state.selection.top, rendered.ink.top);
        assert(overlap >= (rendered.ink.bottom - rendered.ink.top) * 0.75,
          `Host ${index}: native selection must overlap the decorative glyph band`);
      }
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
      await page.bringToFront();
      await page.locator('#host-7 .short maskify-redaction').evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
      await page.keyboard.press('Control+c');
      assert(await page.evaluate(async () => await navigator.clipboard.readText() === '########'),
        'Native browser copy must produce exactly eight ASCII hashes');
      await page.evaluate(() => getSelection().removeAllRanges());
      assert(sizes[0] < sizes[1] && sizes[1] < sizes[3], 'Geometry must follow font size rather than a fixed tile');
      assert.equal(cells[0], 3);
      assert.equal(cells[4], 4);
      assert.equal(cells[5], 16);
      assert.equal(cells[6], 2);
      assert(Math.abs(sizes[5] / cells[5] - sizes[4] / cells[4]) <= 2,
        'Larger text must not gain fine vertical glyph detail');
      await mask(page, { maskingStyle: 'redacted' });
      assert.deepEqual(await page.locator('.short maskify-redaction').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).backgroundImage)), patterns);
    });

    await t.test('renders fixed-length email-shaped decoys and shows ASCII when canvas access is blocked', async subtest => {
      const page = await fixture(subtest, 'Decoy rendering', `<p>${ADDRESS}</p>`);
      const helper = fs.readFileSync(path.join(ROOT, 'data', 'redaction.js'), 'utf8');
      const results = await page.evaluate(source => {
        const create = new Function(`${source}; return MASKIFY_REDACTION.create;`)();
        const originalRandom = crypto.getRandomValues;
        const sizing = [];
        try {
          for (const [index, address] of ['a@team.example', 'very.long.original.address@another.example',
            'a@team.example'].entries()) {
            crypto.getRandomValues = array => {
              array.fill(index === 2 ? 'abcdefghjkmnpqrstuvwxyz23456789'.indexOf('w') : 0);
              return array;
            };
            const host = document.createElement('p');
            host.style.font = '16px Arial';
            host.textContent = address;
            document.body.append(host);
            host.replaceChildren(create(host));
            const tile = host.firstChild;
            sizing.push({ width: tile.getBoundingClientRect().width,
              pattern: getComputedStyle(tile).backgroundImage, text: tile.textContent });
            host.remove();
          }
        } finally {
          crypto.getRandomValues = originalRandom;
        }
        const originalDraw = CanvasRenderingContext2D.prototype.fillText;
        const originalMeasure = CanvasRenderingContext2D.prototype.measureText;
        const originalRead = CanvasRenderingContext2D.prototype.getImageData;
        const originalContext = HTMLCanvasElement.prototype.getContext;
        const drawn = [];
        const measured = [];
        const fallback = [];
        try {
          CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            drawn.push({ text, font: this.font });
            return originalDraw.call(this, text, ...args);
          };
          CanvasRenderingContext2D.prototype.measureText = function (text) {
            measured.push(text);
            return originalMeasure.call(this, text);
          };
          document.body.append(create(document.body));
          for (const restriction of ['unavailable', 'security']) {
            HTMLCanvasElement.prototype.getContext = restriction === 'unavailable'
              ? () => null : originalContext;
            CanvasRenderingContext2D.prototype.getImageData = function () {
              throw new DOMException('Canvas access blocked', 'SecurityError');
            };
            const tile = create(document.body);
            document.body.append(tile);
            fallback.push({
              text: tile.textContent,
              background: getComputedStyle(tile).backgroundImage,
              color: getComputedStyle(tile).color,
            });
          }
        } finally {
          CanvasRenderingContext2D.prototype.fillText = originalDraw;
          CanvasRenderingContext2D.prototype.measureText = originalMeasure;
          CanvasRenderingContext2D.prototype.getImageData = originalRead;
          HTMLCanvasElement.prototype.getContext = originalContext;
        }
        const host = getComputedStyle(document.body);
        return { drawn, measured, fallback, sizing, font: `${host.fontStyle} ${host.fontWeight} ${host.fontSize} ${host.fontFamily}` };
      }, helper);
      assert.deepEqual(results.sizing[0], results.sizing[1],
        'The same independent decoy must have identical geometry regardless of original address length');
      assert(results.sizing[2].width > results.sizing[0].width,
        'A wider independent decoy must use its own width, not a fixed alphabet-wide reservation');
      assert.equal(results.drawn.length, 2);
      for (const draw of results.drawn) {
        assert.equal(draw.text.length, 12);
        assert.match(draw.text, /^[a-z2-9]{4}@[a-z2-9]{3}\.[a-z2-9]{3}$/);
      }
      assert(results.measured.length > 0);
      assert(results.measured.every(text => text === 'abcdefghjkmnpqrstuvwxyz23456789@.' ||
        text === '########' || results.drawn.some(draw => draw.text === text)),
        'Canvas layout may measure only fixed metrics, ASCII hashes and independently generated decoys');
      const normalizedFont = await page.evaluate(font => {
        const context = document.createElement('canvas').getContext('2d');
        context.font = font;
        return context.font;
      }, results.font);
      for (const draw of results.drawn) assert.equal(draw.font, normalizedFont);
      for (const fallback of results.fallback) {
        assert.equal(fallback.text, '########');
        assert.equal(fallback.background, 'none');
        assert.notEqual(fallback.color, 'rgba(0, 0, 0, 0)');
      }
    });

    await t.test('preserves parent handlers and avoids executable content, editable markup and foreign namespaces', async subtest => {
      const page = await fixture(subtest, 'Masking safety', `
        <style id="host-style">span, maskify-redaction { display: none !important; color: red !important; width: 0 !important; } /* code@team.example */</style>
        <script id="code" type="application/json">{"email":"script@team.example"}</script>
        <p id="mixed">Start <strong id="nested">${ADDRESS}</strong> and second@team.example. End</p>
        <a id="link" href="mailto:${ADDRESS}">${ADDRESS}</a>
        <p id="dark" style="background: #192433; color: rgb(235, 235, 235)">${ADDRESS}</p>
        <div id="editable" contenteditable="true">${ADDRESS}</div>
        <select><option id="option">${ADDRESS}</option></select>
        <svg><text id="svg">${ADDRESS}</text></svg>
      `);
      await page.evaluate(() => {
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "img-src 'none'";
        document.head.append(policy);
        window.clicks = 0;
        document.getElementById('link').addEventListener('click', event => {
          event.preventDefault();
          window.clicks++;
        });
        window.originalNested = document.getElementById('nested');
      });
      await mask(page, { maskingStyle: 'redacted' });
      assert.equal(await page.locator('#mixed').textContent(), 'Start ######## and ########. End');
      assert(await page.evaluate(() => window.originalNested === document.getElementById('nested')));
      await page.locator('#link').click();
      assert.equal(await page.evaluate(() => window.clicks), 1);
      assert.equal(await page.locator('#code').textContent(), '{"email":"script@team.example"}');
      assert((await page.locator('#host-style').textContent()).includes('code@team.example'));
      for (const id of ['editable', 'option', 'svg']) {
        assert.equal(await page.locator(`#${id}`).textContent(), '########');
        assert.equal(await page.locator(`#${id} maskify-redaction`).count(), 0);
      }
      const tile = page.locator('#nested maskify-redaction');
      assert.equal(await tile.evaluate(node => getComputedStyle(node).display), 'inline-block');
      assert.equal(await tile.evaluate(node => getComputedStyle(node).color), 'rgba(0, 0, 0, 0)');
      assert.match(await tile.evaluate(node => getComputedStyle(node).backgroundImage), /^linear-gradient/);
      assert.match(await page.locator('#dark maskify-redaction').evaluate(node =>
        getComputedStyle(node).backgroundImage), /^linear-gradient/);
      assert((await tile.boundingBox()).width > 0);
      await page.emulateMedia({ forcedColors: 'active' });
      await page.evaluate(() => {
        const p = document.createElement('p');
        p.id = 'forced';
        p.textContent = 'new@team.example';
        document.body.append(p);
      });
      await mask(page, { maskingStyle: 'redacted' });
      assert.equal(await page.locator('#forced').textContent(), '########');
      assert.equal(await page.locator('#forced maskify-redaction').evaluate(node => getComputedStyle(node).backgroundImage), 'none');
      assert.notEqual(await page.locator('#forced maskify-redaction').evaluate(node => getComputedStyle(node).color), 'rgba(0, 0, 0, 0)');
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
