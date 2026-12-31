'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { unzipSync } = require('fflate');
const {
  readCanonical, validateTag, runtimeFiles, buildAssets, resolveTarget, verifyBundle, uploadAssets,
} = require('./release-assets');
const { selectAssets } = require('./release-screenshots');
const { buildStoreFiles, makeArchive } = require('./store-assets');

const ROOT = path.resolve(__dirname, '..');
const COMMIT = 'a'.repeat(40);
const TAG = `v${JSON.parse(readCanonical(path.join(ROOT, 'manifest.json'))).version}`;
const REPO = 'mike-mo/maskify';

function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maskify-release-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function bundle(t) {
  const directory = temp(t);
  buildAssets(ROOT, directory, TAG, COMMIT);
  return directory;
}

function github({ tag = TAG, commit = COMMIT, annotated = false, prerelease = false, draft = false } = {}) {
  const calls = [];
  const assets = new Map();
  const run = args => {
    calls.push(args);
    if (args[0] === 'release' && args[1] === 'view') {
      assert.deepEqual(args, ['release', 'view', tag, '--repo', REPO, '--json', 'databaseId']);
      return Buffer.from(JSON.stringify({ databaseId: 42 }));
    }
    if (args[0] === 'release') {
      assert.deepEqual(args.slice(0, 3), ['release', 'upload', tag]);
      assert.deepEqual(args.slice(-2), ['--repo', REPO]);
      for (const file of args.slice(3, -2)) {
        assert(!assets.has(path.basename(file)), 'An existing asset must never be uploaded again');
        assets.set(path.basename(file), fs.readFileSync(file));
      }
      return Buffer.from('');
    }
    assert.equal(args[0], 'api');
    const endpoint = args[1].replace(`repos/${REPO}/`, '');
    let result;
    if (endpoint === 'releases/latest') result = { tag_name: tag };
    else if (endpoint === 'releases/42') result = {
      id: 42, tag_name: tag, prerelease, draft,
      assets: [...assets].map(([name], index) => ({ id: index + 1, name, state: 'uploaded' })),
    };
    else if (endpoint === `git/ref/tags/${tag}`) result = {
      object: { type: annotated ? 'tag' : 'commit', sha: annotated ? 'b'.repeat(40) : commit },
    };
    else if (endpoint === `git/tags/${'b'.repeat(40)}`) result = { object: { type: 'commit', sha: commit } };
    else if (/^releases\/assets\/\d+$/.test(endpoint)) {
      assert.deepEqual(args.slice(2), ['-H', 'Accept: application/octet-stream']);
      return [...assets.values()][Number(endpoint.split('/').pop()) - 1];
    } else throw new Error(`Unexpected GitHub request: ${args.join(' ')}`);
    return Buffer.from(JSON.stringify(result));
  };
  return { calls, assets, run, moveTag: next => { commit = next; } };
}

test('modern release tags must be stable, v1.3.0+, and match the manifest exactly', () => {
  validateTag(TAG, TAG.slice(1));
  for (const invalid of ['', 'main', '1.3.0', 'v1.03.0', 'v1.2.0-screenshot-test', 'v1.3.0\n']) {
    assert.throws(() => validateTag(invalid), /stable/);
  }
  assert.throws(() => validateTag('v1.2.0'), /Legacy releases/);
  assert.throws(() => validateTag(TAG, '9.9.9'), /Manifest version/);
});

test('blank tag resolves GitHub stable latest, never the newest-created prerelease', () => {
  const server = github();
  assert.equal(resolveTarget(REPO, '', server.run).tag, TAG);
  assert.equal(server.calls[0][1], `repos/${REPO}/releases/latest`);
  assert(!server.calls.some(args => args.includes('list')));
});

test('explicit tags resolve their exact lightweight or annotated commit without latest lookup', () => {
  for (const annotated of [false, true]) {
    const server = github({ annotated });
    assert.equal(resolveTarget(REPO, TAG, server.run).commit, COMMIT);
    assert(!server.calls.some(args => args[1].endsWith('/latest')));
  }
  assert.throws(() => resolveTarget(REPO, TAG, github({ prerelease: true }).run), /not a prerelease/);
});

test('an explicitly selected draft resolves by release ID rather than the published-only tag endpoint', () => {
  const server = github({ draft: true });
  const target = resolveTarget(REPO, TAG, server.run);
  assert.equal(target.commit, COMMIT);
  assert.equal(target.release.draft, true);
  assert(server.calls.some(args => args[1] === `repos/${REPO}/releases/42`));
  assert(!server.calls.some(args => args[1].includes('/releases/tags/')));
});

test('packaging uses the selective runtime allowlist including the background worker and every runtime byte', t => {
  const directory = bundle(t);
  const archive = unzipSync(fs.readFileSync(path.join(directory, 'maskify.zip')));
  assert.deepEqual(Object.keys(archive), runtimeFiles());
  assert(archive['background.js']);
  assert(archive['popup/popup.html']);
  for (const [file, bytes] of Object.entries(archive)) {
    assert(Buffer.from(bytes).equals(readCanonical(path.join(ROOT, ...file.split('/')))), file);
    assert(!/^(scripts|screenshots|store-assets|design)\//.test(file), `Development asset leaked into runtime: ${file}`);
    assert(!/maskify(?:64x64|300x300)\.png$/.test(file), `Non-runtime icon in extension: ${file}`);
  }
});

test('release listing packs are built from canonical sources and approved screenshots remain exact', t => {
  const directory = bundle(t);
  for (const store of ['edge', 'chrome', 'firefox']) {
    const name = `maskify-${store}-assets.zip`;
    assert(fs.readFileSync(path.join(directory, name)).equals(makeArchive(buildStoreFiles(ROOT, store))));
  }
  assert(fs.readFileSync(path.join(directory, 'maskify300x300.png'))
    .equals(fs.readFileSync(path.join(ROOT, 'icons', 'maskify300x300.png'))));
  const selected = selectAssets(ROOT);
  const archive = unzipSync(fs.readFileSync(path.join(directory, 'screenshots.zip')));
  assert.deepEqual(Object.keys(archive), selected.files);
  for (const file of selected.files) {
    assert(Buffer.from(archive[file]).equals(fs.readFileSync(path.join(ROOT, ...file.split('/')))));
  }
  for (const image of selected.english) {
    assert(fs.readFileSync(path.join(directory, image.asset)).equals(fs.readFileSync(path.join(ROOT, ...image.path.split('/')))));
  }
});

test('all release bytes are deterministic and cannot be mixed with stale output', t => {
  const first = bundle(t);
  const second = bundle(t);
  for (const name of fs.readdirSync(first)) {
    assert(fs.readFileSync(path.join(first, name)).equals(fs.readFileSync(path.join(second, name))), name);
  }
  assert.throws(() => buildAssets(ROOT, first, TAG, COMMIT), /output must be empty/);
  assert.throws(() => buildAssets(ROOT, temp(t), 'v9.9.9', COMMIT), /Manifest version/);
  assert.throws(() => buildAssets(ROOT, temp(t), TAG, 'main'), /exact source commit/);
});

test('bundle verification rejects tampered bytes or a different source commit', t => {
  const directory = bundle(t);
  assert.equal(verifyBundle(directory, TAG, COMMIT).size, 14);
  assert.throws(() => verifyBundle(directory, TAG, 'c'.repeat(40)), /commit differs/);
  fs.appendFileSync(path.join(directory, 'maskify.zip'), 'tampered');
  assert.throws(() => verifyBundle(directory, TAG, COMMIT), /size mismatch/);
});

test('upload fills partial releases, verifies the saved bytes, and retries without reuploading', t => {
  const directory = bundle(t);
  const server = github();
  server.assets.set('maskify.zip', fs.readFileSync(path.join(directory, 'maskify.zip')));
  uploadAssets(REPO, TAG, COMMIT, directory, server.run);
  assert.equal(server.assets.size, 14);
  assert.equal(server.calls.filter(args => args[1] === 'upload').length, 1);
  uploadAssets(REPO, TAG, COMMIT, directory, server.run);
  assert.equal(server.calls.filter(args => args[1] === 'upload').length, 1);
  assert(!server.calls.flat().includes('--clobber'));
});

test('bundle verifier retains the previous three-frame attachment inventory and rejects mixed sets', t => {
  const directory = bundle(t);
  const provenancePath = path.join(directory, 'release-provenance.json');
  const provenance = JSON.parse(fs.readFileSync(provenancePath));
  fs.unlinkSync(path.join(directory, 'en-02-styles.png'));
  for (const [current, previous] of [
    ['en-03-coverage.png', 'en-02-coverage.png'],
    ['en-04-controls.png', 'en-03-controls.png'],
  ]) {
    fs.renameSync(path.join(directory, current), path.join(directory, previous));
    provenance.files.find(file => file.name === current).name = previous;
  }
  provenance.files = provenance.files.filter(file => file.name !== 'en-02-styles.png');
  fs.writeFileSync(provenancePath, JSON.stringify(provenance, null, 2) + '\n');
  const names = [...provenance.files.map(file => file.name), 'release-provenance.json'];
  fs.writeFileSync(path.join(directory, 'SHA256SUMS'), names.map(name =>
    `${createHash('sha256').update(fs.readFileSync(path.join(directory, name))).digest('hex')}  ${name}\n`).join(''));
  assert.equal(verifyBundle(directory, TAG, COMMIT).size, 13);
  provenance.files.push({ name: 'en-02-styles.png' });
  fs.writeFileSync(provenancePath, JSON.stringify(provenance));
  assert.throws(() => verifyBundle(directory, TAG, COMMIT), /Incomplete release inventory/);
});

test('conflicting historical assets and moved tags fail before any upload', t => {
  const directory = bundle(t);
  const server = github();
  server.assets.set('en-04-controls.png', Buffer.from('different approved image'));
  assert.throws(() => uploadAssets(REPO, TAG, COMMIT, directory, server.run), /refusing to overwrite/);
  assert(!server.calls.some(args => args[1] === 'upload'));
  const moved = github({ commit: 'c'.repeat(40) });
  assert.throws(() => uploadAssets(REPO, TAG, COMMIT, directory, moved.run), /tag moved/);
  assert(!moved.calls.some(args => args[1] === 'upload'));
});

test('a concurrent external tag move is detected after upload and never reported as success', t => {
  const directory = bundle(t);
  const server = github();
  const run = args => {
    const result = server.run(args);
    if (args[1] === 'upload') server.moveTag('c'.repeat(40));
    return result;
  };
  assert.throws(() => uploadAssets(REPO, TAG, COMMIT, directory, run), /tag moved during upload/);
  assert.equal(JSON.parse(server.assets.get('release-provenance.json')).commit, COMMIT);
});

test('publisher setup is shared from trusted tooling without changing historical release bootstrapping', () => {
  const action = fs.readFileSync(path.join(ROOT, '.github', 'actions', 'setup-publisher', 'action.yml'), 'utf8');
  assert.match(action, /using: composite/);
  assert.match(action, /uses: actions\/setup-node@v6/);
  assert.match(action, /node-version: '24'/);
  assert.match(action, /package-manager-cache: false/);
  assert.match(action, /shell: bash/);
  assert.match(action, /run: npm --prefix tooling\/scripts ci --ignore-scripts/);
  assert.doesNotMatch(action, /secrets\.|actions\/checkout|npm --prefix source|node source\//);
  for (const file of ['firefox-publish.yml', 'edge-publish.yml']) {
    const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    for (const job of workflow.split(/\n  (?:plan|apply):\r?\n/).slice(1)) {
      assert.match(job, /ref: \$\{\{ github\.sha \}\}\r?\n          path: tooling/);
      assert.match(job, /ref: \$\{\{ needs\.resolve\.outputs\.commit \}\}\r?\n          path: source/);
      assert.equal((job.match(/uses: \.\/tooling\/\.github\/actions\/setup-publisher/g) || []).length, 1);
      assert(job.indexOf('path: tooling') < job.indexOf('uses: ./tooling/.github/actions/setup-publisher'));
      assert.doesNotMatch(job, /uses: actions\/setup-node|npm --prefix tooling\/scripts ci/);
    }
  }
  for (const file of ['ci.yml', 'publish.yml']) {
    const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    assert.doesNotMatch(workflow, /uses: \.\/.*actions\//,
      'Historical exact-tag checkouts may not contain local actions');
  }
});

test('only one workflow handles published releases, with reused checks and no store submission or recapture', () => {
  const workflow = name => fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8');
  const publish = workflow('publish.yml');
  assert(!fs.existsSync(path.join(ROOT, '.github', 'workflows', 'screenshots.yml')), 'Duplicate release entry point retired');
  const ci = workflow('ci.yml');
  assert.match(publish, /name: 'GitHub release: Attach packages'/);
  assert.match(ci, /name: 'Check: Test and build packages'/);
  assert.match(ci, /name: \$\{\{ inputs\.artifact_prefix \}\}store-listings/);
  assert.match(ci, /path: dist\/store-assets\//);
  assert.equal((ci.match(/if: hashFiles\('store-artwork\/approved\.json'\) != ''/g) || []).length, 2);
  for (const step of [
    'uses: browser-actions/setup-firefox@v1',
    'name: Test unsigned package in Firefox',
    'name: Validate Firefox package with Mozilla tooling',
  ]) {
    assert(ci.replace(/\r\n/g, '\n').includes(`${step}\n        if: hashFiles('scripts/manifest.firefox.json', 'manifest.firefox.json') != ''`),
      `${step}: historical release refs without Firefox packaging must skip Firefox-specific steps`);
  }
  const [defaults, resolve, verify, upload] = publish.split(/\n  (?:resolve|verify|upload):\r?\n/);
  assert.match(defaults, /\npermissions:\r?\n  contents: read\r?\n/);
  for (const job of [resolve, upload]) {
    assert.match(job, /\n    permissions:\r?\n      contents: write\r?\n/);
  }
  assert.doesNotMatch(verify, /permissions:/);
  assert.equal((publish.match(/contents: write/g) || []).length, 2);
  assert.match(ci, /\npermissions:\r?\n  contents: read\r?\n/);
  assert.doesNotMatch(ci, /contents: write/);
  for (const source of [publish, ci]) {
    assert.equal((source.match(/uses: actions\/checkout@/g) || []).length,
      (source.match(/persist-credentials: false/g) || []).length);
  }
  assert.match(ci, /pull_request:/);
  assert.match(ci, /\n  push:/);
  assert.match(ci, /workflow_call:/);
  assert.match(ci, /npm --prefix scripts test/);
  assert.match(ci, /npx playwright install chromium --with-deps/);
  assert.match(ci, /release-assets\.js build/);
  assert.match(publish, /types: \[published\]/);
  assert.match(publish, /uses: \.\/\.github\/workflows\/ci\.yml/);
  assert.match(publish, /needs: \[resolve, verify\]/);
  assert.match(publish, /ref: \$\{\{ needs\.resolve\.outputs\.commit \}\}/);
  assert.match(publish, /group: maskify-release-artifacts/);
  for (const source of [publish, ci]) {
    assert.doesNotMatch(source, /PlasmoHQ|BPP_KEYS|--clobber|node screenshot\.js|npm run screenshot|stores:capture|--capture/);
  }
});
