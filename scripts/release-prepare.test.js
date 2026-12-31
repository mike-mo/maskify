'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { versionParts, bumpManifest, prepare, validateMerged, finalize } = require('./release-prepare');

const REPO = 'mike-mo/maskify';
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const MAIN = 'd'.repeat(40);
const TAG_OBJECT = 'e'.repeat(40);
const BOT = { id: 41898282 };
const ORIGINAL = '{\r\n    "name": "Maskify",\r\n    "version" : "1.3.0"\r\n}\r\n';
const NEXT = ORIGINAL.replace('1.3.0', '1.4.0');

function server() {
  const writes = [];
  const state = {
    main: BASE, branch: null, tag: null, releases: [], prs: [],
    files: ['manifest.json'], mode: '100644', extraTree: false,
    manifests: { [BASE]: ORIGINAL, [HEAD]: NEXT, [MERGED]: NEXT, [MAIN]: NEXT },
    commit: { sha: HEAD, author: BOT, committer: BOT, parents: [{ sha: BASE }] },
    mergedParents: [{ sha: BASE }],
    pr: {
      number: 37, user: BOT, state: 'closed', draft: false, merged: true,
      merged_at: '2026-12-29T00:00:00Z', merge_commit_sha: MERGED,
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { ref: 'release/prepare-v1.4.0', sha: HEAD, repo: { full_name: REPO } },
      html_url: `https://github.com/${REPO}/pull/37`,
    },
    reviews: [{ id: 1, user: { id: 464024 }, state: 'APPROVED', author_association: 'OWNER', commit_id: HEAD }],
    ancestry: 'ahead',
  };
  const api = (endpoint, method = 'GET', body) => {
    if (method !== 'GET') {
      writes.push({ endpoint, body });
      if (endpoint === 'git/trees') {
        assert.equal(body.tree[0].content, NEXT);
        assert.equal(body.base_tree, BASE);
        return { sha: HEAD };
      }
      if (endpoint === 'git/commits') {
        assert.deepEqual(body.parents, [BASE]);
        return { sha: HEAD };
      }
      if (endpoint === 'git/refs') {
        if (body.ref.startsWith('refs/heads/')) state.branch = { object: { type: 'commit', sha: body.sha } };
        else state.tag = { object: { type: 'tag', sha: body.sha } };
        return {};
      }
      if (endpoint === 'pulls') {
        state.pr = { ...state.pr, state: 'open', merged: false, merged_at: null };
        state.prs = [state.pr];
        return state.pr;
      }
      if (endpoint === 'git/tags') {
        assert.equal(body.object, MERGED, 'Tag the merged SHA, never head or latest main');
        return { sha: TAG_OBJECT };
      }
      if (endpoint === 'releases/generate-notes') return { body: 'Generated notes' };
      if (endpoint === 'releases') {
        const release = { ...body, html_url: `https://github.com/${REPO}/releases/tag/v1.4.0` };
        state.releases.push(release);
        return release;
      }
      throw new Error(`Unexpected write: ${endpoint}`);
    }
    if (endpoint === '') return { full_name: REPO, default_branch: 'main' };
    if (endpoint === 'git/ref/heads/main') return { object: { sha: state.main } };
    if (endpoint === 'git/ref/heads/release/prepare-v1.4.0') return state.branch;
    if (endpoint === 'git/ref/tags/v1.4.0') return state.tag;
    if (endpoint === `git/tags/${TAG_OBJECT}`) return { object: { type: 'commit', sha: MERGED } };
    if (endpoint.startsWith('releases?')) return state.releases;
    if (endpoint.startsWith('pulls?')) return state.prs;
    if (endpoint === 'pulls/37') return state.pr;
    if (endpoint.startsWith('pulls/37/commits?')) return [state.commit];
    if (endpoint.startsWith('pulls/37/reviews?')) return state.reviews;
    if (endpoint === `commits/${HEAD}`) return state.commit;
    if (endpoint === `commits/${MERGED}`) return { parents: state.mergedParents };
    if (endpoint.startsWith('contents/manifest.json?ref=')) {
      const ref = endpoint.split('=').pop();
      return { type: 'file', encoding: 'base64', content: Buffer.from(state.manifests[ref]).toString('base64') };
    }
    if (endpoint.startsWith('git/commits/')) return { tree: { sha: endpoint.split('/').pop() } };
    if (endpoint.startsWith('git/trees/')) {
      const ref = endpoint.split('/').pop();
      const tree = [
        { path: 'manifest.json', mode: ref === BASE ? '100644' : state.mode, type: 'blob', sha: ref },
        { path: 'icons', mode: '040000', type: 'tree', sha: BASE },
        { path: 'scripts', mode: '040000', type: 'tree', sha: state.extraTree && ref !== BASE ? HEAD : BASE },
      ];
      return { tree };
    }
    if (endpoint === `compare/${MERGED}...${state.main}`) return { status: state.ancestry };
    if (endpoint.startsWith('compare/')) return {
      files: state.files.map(filename => ({ filename, status: 'modified' })),
    };
    throw new Error(`Unexpected read: ${endpoint}`);
  };
  return { api, state, writes };
}

test('stable browser versions reject noncanonical, backward and out-of-range input', () => {
  for (const version of ['', 'v1.4.0', '01.4.0', '1.4', '1.4.0-beta', '1.4.0\n', '65536.0.0', '1.65536.0', '0.0.0', '1.2.9']) {
    assert.throws(() => versionParts(version), undefined, version);
  }
  versionParts('65535.65535.65535');
  for (const version of ['1.3.0', '1.2.0']) assert.throws(() => bumpManifest(ORIGINAL, version));
  assert.equal(bumpManifest(ORIGINAL, '1.4.0'), NEXT);
  assert.equal(bumpManifest(ORIGINAL, '2.0.0'), ORIGINAL.replace('1.3.0', '2.0.0'));
  assert.throws(() => bumpManifest('{"version":"1.3.0","version":"1.3.0"}', '1.4.0'), /exactly one/);
});

test('preparation creates only a manifest tree entry and safely resumes identical bot state', () => {
  const { api, state, writes } = server();
  const target = prepare(api, REPO, '1.4.0', BASE);
  assert.equal(target.pr, 37);
  assert.equal(target.commit, HEAD);
  assert.deepEqual(writes.map(write => write.endpoint), ['git/trees', 'git/commits', 'git/refs', 'pulls']);
  assert.equal(writes[0].body.tree.length, 1);
  writes.length = 0;
  assert.deepEqual(prepare(api, REPO, '1.4.0', BASE), target);
  assert.equal(writes.length, 0);
  state.prs = [];
  prepare(api, REPO, '1.4.0', BASE);
  assert.deepEqual(writes.map(write => write.endpoint), ['pulls'], 'Resume a failed PR creation without updating the branch');
});

test('preparation conflicts never write or force-push', () => {
  const scenarios = [
    state => { state.main = MAIN; },
    state => { state.tag = { object: { type: 'commit', sha: HEAD } }; },
    state => { state.releases = [{ tag_name: 'v1.4.0' }]; },
    state => { state.branch = { object: { sha: HEAD } }; state.commit.author = { id: 123 }; },
    state => { state.branch = { object: { sha: HEAD } }; state.files.push('icons/image.png'); },
    state => { state.prs = [state.pr]; },
    state => { state.branch = { object: { sha: HEAD } }; state.extraTree = true; },
  ];
  for (const mutate of scenarios) {
    const { api, state, writes } = server();
    mutate(state);
    assert.throws(() => prepare(api, REPO, '1.4.0', BASE));
    assert.equal(writes.length, 0);
  }
});

test('authoritative PR validation freezes actual merge SHA even as main advances', () => {
  for (const parents of [[{ sha: BASE }], [{ sha: BASE }, { sha: HEAD }]]) {
    const { api, state, writes } = server();
    state.main = MAIN;
    state.mergedParents = parents;
    assert.equal(validateMerged(api, REPO, 37).commit, MERGED);
    assert.equal(writes.length, 0);
  }
});

test('unapproved, stale, forged and unexpectedly changed preparations fail closed', () => {
  const scenarios = [
    state => { state.pr.merged = false; },
    state => { state.pr.user = { id: 1 }; },
    state => { state.pr.head.repo.full_name = 'other/maskify'; },
    state => { state.pr.base.ref = 'other'; },
    state => { state.commit.committer = { id: 1 }; },
    state => { state.reviews = []; },
    state => { state.reviews[0].commit_id = BASE; },
    state => { state.reviews[0].author_association = 'COLLABORATOR'; },
    state => { state.reviews.push({ ...state.reviews[0], id: 2, state: 'DISMISSED' }); },
    state => { state.reviews.push({ id: 2, user: { id: 2 }, state: 'CHANGES_REQUESTED' }); },
    state => { state.files.push('screenshots/new.png'); },
    state => { state.manifests[MERGED] = NEXT.replace('Maskify', 'Other'); },
    state => { state.manifests[HEAD] = NEXT.replace('    ', '  '); },
    state => { state.mode = '100755'; },
    state => { state.extraTree = true; },
    state => { state.ancestry = 'diverged'; },
    state => { state.mergedParents = [{ sha: BASE }, { sha: MAIN }]; },
  ];
  for (const mutate of scenarios) {
    const { api, state, writes } = server();
    mutate(state);
    assert.throws(() => validateMerged(api, REPO, 37));
    assert.equal(writes.length, 0);
  }
});

test('finalization creates annotated exact-merge tag and draft, never publishes, and resumes gaps', () => {
  const { api, state, writes } = server();
  state.main = MAIN;
  const target = finalize(api, REPO, 37, MERGED);
  assert.equal(target.commit, MERGED);
  assert.equal(state.releases[0].draft, true);
  assert.equal(state.releases[0].target_commitish, MERGED);
  assert.deepEqual(writes.map(write => write.endpoint), ['git/tags', 'git/refs', 'releases/generate-notes', 'releases']);
  writes.length = 0;
  assert.deepEqual(finalize(api, REPO, 37, MERGED), target);
  assert.equal(writes.length, 0);
  state.releases = [];
  finalize(api, REPO, 37, MERGED);
  assert.deepEqual(writes.map(write => write.endpoint), ['releases/generate-notes', 'releases']);
});

test('finalization rejects wrong verified SHA, moved tag and unrelated or published release without writes', () => {
  for (const mutate of [
    state => { state.tag = { object: { type: 'commit', sha: HEAD } }; },
    state => { state.releases = [{ tag_name: 'v1.4.0', draft: true, body: 'unrelated' }]; },
    state => {
      state.tag = { object: { type: 'commit', sha: MERGED } };
      state.releases = [{ tag_name: 'v1.4.0', draft: false, body: `<!-- maskify-preparation:${REPO}#37:${MERGED} -->` }];
    },
  ]) {
    const { api, state, writes } = server();
    mutate(state);
    assert.throws(() => finalize(api, REPO, 37, MERGED));
    assert.equal(writes.length, 0);
  }
  const { api, writes } = server();
  assert.throws(() => finalize(api, REPO, 37, HEAD), /verified commit/);
  assert.equal(writes.length, 0);
});

test('workflows explicitly reuse packaging and isolate write jobs from candidate dependencies', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');
  const finalizeWorkflow = read('finalize-release.yml');
  assert(finalizeWorkflow.includes('uses: ./.github/workflows/publish.yml'));
  assert(finalizeWorkflow.includes('artifact_prefix: preparation-'), 'Two CI calls must use separate immutable artifacts');
  assert(finalizeWorkflow.includes('expected_commit: ${{ needs.validate.outputs.commit }}'),
    'Attachment must stay bound to the approved merged commit even if a tag is moved before resolution');
  const publish = read('publish.yml');
  assert(publish.includes('workflow_call:'));
  assert(publish.includes('process.env.RESOLVED_COMMIT, process.env.EXPECTED_COMMIT'));
  assert(!publish.split('  upload:\n')[1].includes('ref: ${{ needs.resolve.outputs.commit }}'),
    'Upload must execute trusted tooling, not candidate scripts');
  for (const workflow of [read('prepare-release.yml').split('  prepare:\n')[1], finalizeWorkflow.split('  draft:\n')[1]]) {
    assert(!workflow.includes('npm '));
    assert(workflow.includes('ref: ${{ github.workflow_sha }}'));
    assert(workflow.includes('persist-credentials: false'));
  }
});
