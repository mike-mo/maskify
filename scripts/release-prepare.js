'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const BOT = 41898282; // GitHub's github-actions[bot] account.
const SHA = /^[a-f0-9]{40}$/;
const branchFor = version => `release/prepare-v${version}`;

function versionParts(version) {
  assert(typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    'Use canonical MAJOR.MINOR.PATCH, without v, leading zeroes or prerelease suffixes');
  const parts = version.split('.').map(Number);
  assert(parts.every(part => part <= 65535) && parts.some(part => part > 0),
    'Browser version components must be 0..65535 and not all zero');
  assert(parts[0] > 1 || (parts[0] === 1 && parts[1] >= 3), 'Releases must be v1.3.0 or newer');
  return parts;
}

function bumpManifest(text, version) {
  const next = versionParts(version);
  const manifest = JSON.parse(text);
  const previous = versionParts(manifest.version);
  const first = next.findIndex((part, index) => part !== previous[index]);
  assert(first >= 0 && next[first] > previous[first], 'Next version must strictly increase');
  const matches = [...text.matchAll(/"version"\s*:\s*"([^"]*)"/g)];
  assert.equal(matches.length, 1, 'Manifest must have exactly one version field');
  assert.equal(matches[0][1], manifest.version, 'Ambiguous manifest version field');
  const result = text.replace(/("version"\s*:\s*")[^"]*(")/, (_, prefix, suffix) => `${prefix}${version}${suffix}`);
  assert.deepEqual(JSON.parse(result), { ...manifest, version }, 'Only manifest.version may change');
  return result;
}

function github(repo) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo), 'A GitHub owner/repository is required');
  return (endpoint, method = 'GET', body) => {
    const args = ['api', `repos/${repo}${endpoint ? `/${endpoint}` : ''}`, '--method', method];
    if (body !== undefined) args.push('--input', '-');
    try {
      return JSON.parse(execFileSync('gh', args, {
        input: body === undefined ? undefined : JSON.stringify(body),
        encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
      }));
    } catch (error) {
      if (method === 'GET' && /\(HTTP 404\)/.test(error.stderr?.toString())) return null;
      throw error;
    }
  };
}

function list(api, endpoint) {
  const results = [];
  for (let page = 1; ; page++) {
    const batch = api(`${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    assert(Array.isArray(batch), `Cannot list ${endpoint}`);
    results.push(...batch);
    if (batch.length < 100) return results;
  }
}

function metadata(api, repo) {
  const data = api('');
  assert.equal(data.full_name, repo, 'Repository identity differs');
  assert.equal(data.default_branch, 'main', 'This workflow requires the main default branch');
  return data;
}

function manifestAt(api, ref) {
  assert(SHA.test(ref), 'An exact source SHA is required');
  const file = api(`contents/manifest.json?ref=${ref}`);
  assert(file?.type === 'file' && file.encoding === 'base64', 'Cannot read canonical manifest');
  return Buffer.from(file.content, 'base64').toString('utf8');
}

function assertVersionDiff(api, before, after, version) {
  assert(SHA.test(before) && SHA.test(after), 'Invalid comparison SHA');
  const comparison = api(`compare/${before}...${after}`);
  assert(comparison && !comparison.files?.some(file => file.status !== 'modified'),
    'Unexpected added, removed or renamed release source');
  assert.deepEqual(comparison.files?.map(file => file.filename), ['manifest.json'],
    'Release preparation must change only manifest.json');
  assert.equal(manifestAt(api, after), bumpManifest(manifestAt(api, before), version),
    'Release preparation must preserve every byte except manifest.version');
  const tree = ref => {
    const commit = api(`git/commits/${ref}`);
    return api(`git/trees/${commit.tree.sha}`).tree;
  };
  const originalTree = tree(before);
  const nextTree = tree(after);
  const originalManifest = originalTree.find(entry => entry.path === 'manifest.json');
  const nextManifest = nextTree.find(entry => entry.path === 'manifest.json');
  assert(originalManifest?.mode === '100644' && nextManifest?.mode === '100644'
    && originalManifest.type === 'blob' && nextManifest.type === 'blob', 'Unexpected manifest file mode');
  assert.deepEqual(nextTree.filter(entry => entry.path !== 'manifest.json'),
    originalTree.filter(entry => entry.path !== 'manifest.json'), 'Unexpected source tree change');
}

function preparation(api, repo, pr, version) {
  assert.equal(pr.user?.id, BOT, 'Preparation PR must be created by GitHub Actions');
  assert.equal(pr.base?.repo?.full_name, repo, 'Unexpected base repository');
  assert.equal(pr.head?.repo?.full_name, repo, 'Fork preparation PRs are not accepted');
  assert.equal(pr.base.ref, 'main', 'Preparation PR must target main');
  assert.equal(pr.head.ref, branchFor(version), 'Unexpected preparation branch');
  const commits = list(api, `pulls/${pr.number}/commits`);
  assert.equal(commits.length, 1, 'Preparation PR must contain one deterministic commit');
  const commit = commits[0];
  assert.equal(commit.sha, pr.head.sha, 'Preparation head changed');
  assert.equal(commit.author?.id, BOT, 'Preparation commit must be authored by GitHub Actions');
  assert.equal(commit.committer?.id, BOT, 'Preparation commit must be committed by GitHub Actions');
  assert.equal(commit.parents?.length, 1, 'Preparation commit must have one parent');
  assertVersionDiff(api, commit.parents[0].sha, pr.head.sha, version);
  return commit;
}

function prepare(api, repo, version, checkedSha) {
  versionParts(version);
  metadata(api, repo);
  const base = api('git/ref/heads/main')?.object.sha;
  assert.equal(base, checkedSha, 'Main advanced after source checks; rerun Prepare release');
  const original = manifestAt(api, base);
  const content = bumpManifest(original, version);
  const tag = `v${version}`;
  assert(!api(`git/ref/tags/${tag}`), 'Tag already exists; use PR-keyed finalization recovery');
  assert(!list(api, 'releases').some(release => release.tag_name === tag), 'Release already exists');
  const branch = branchFor(version);
  const prs = list(api, `pulls?state=all&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}`);
  assert(prs.length <= 1, 'Multiple preparation PRs exist; inspect manually');
  const ref = api(`git/ref/heads/${branch}`);
  if (prs.length) {
    const pr = api(`pulls/${prs[0].number}`);
    assert(pr.state === 'open' && !pr.merged && !pr.draft, 'Existing PR is not an open preparation; use recovery');
    const commit = preparation(api, repo, pr, version);
    assert.equal(commit.parents[0].sha, base, 'Existing preparation is based on different source');
    assert.equal(ref?.object.sha, pr.head.sha, 'Preparation branch differs from PR head');
    return { version, tag, commit: pr.head.sha, pr: pr.number, url: pr.html_url };
  }
  let head;
  if (ref) {
    // A failed PR creation may leave the exact bot commit. Never update or force-push a ref.
    const commit = api(`commits/${ref.object.sha}`);
    assert.equal(commit?.author?.id, BOT, 'Existing branch is not a bot preparation');
    assert.equal(commit.committer?.id, BOT, 'Existing branch is not a bot preparation');
    assert.equal(commit.parents?.length, 1, 'Existing branch has unexpected history');
    assert.equal(commit.parents[0].sha, base, 'Existing branch has different source');
    head = commit.sha;
    assertVersionDiff(api, base, head, version);
  } else {
    const baseCommit = api(`git/commits/${base}`);
    const tree = api('git/trees', 'POST', {
      base_tree: baseCommit.tree.sha,
      tree: [{ path: 'manifest.json', mode: '100644', type: 'blob', content }],
    });
    head = api('git/commits', 'POST', {
      message: `Prepare Maskify v${version}`, tree: tree.sha, parents: [base],
    }).sha;
    assert(SHA.test(head), 'GitHub returned an invalid preparation commit');
    api('git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: head });
  }
  const pr = api('pulls', 'POST', {
    title: `Prepare Maskify v${version}`, head: branch, base: 'main',
    body: `Version-only release preparation from \`${base}\`.\n\n`
      + 'Only manifest.version changes. Approved artwork and copy are unchanged; no capture or store submission runs.\n\n'
      + 'Review this diff, approve workflow runs if GitHub requests it, then approve and merge normally. '
      + 'Finalization checks the exact merged commit, creates an immutable tag and draft, and attaches verified packages. '
      + 'The owner must explicitly publish the draft afterward.\n\nRelates to #37',
  });
  return { version, tag, commit: head, pr: pr.number, url: pr.html_url };
}

function approved(api, pr) {
  const reviews = list(api, `pulls/${pr.number}/reviews`);
  const latest = new Map();
  for (const review of reviews.sort((a, b) => a.id - b.id)) {
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) latest.set(review.user.id, review);
  }
  assert(![...latest.values()].some(review => review.state === 'CHANGES_REQUESTED'),
    'Unresolved changes-requested review; owner must resolve it');
  assert([...latest.values()].some(review => review.state === 'APPROVED'
    && review.author_association === 'OWNER' && review.commit_id === pr.head.sha),
  'Owner approval of the exact preparation head is required; no automatic approval is performed');
}

function validateMerged(api, repo, number) {
  assert(/^[1-9]\d*$/.test(String(number)), 'Use the preparation PR number, not an arbitrary SHA');
  metadata(api, repo);
  const pr = api(`pulls/${number}`);
  assert(pr?.state === 'closed' && pr.merged && pr.merged_at, 'Preparation PR must be merged');
  assert(SHA.test(pr.merge_commit_sha), 'PR has no exact merged commit');
  const version = JSON.parse(manifestAt(api, pr.head.sha)).version;
  preparation(api, repo, pr, version);
  approved(api, pr);
  const merged = api(`commits/${pr.merge_commit_sha}`);
  assert(merged.parents?.length === 1 || merged.parents?.length === 2, 'Unexpected merge history');
  if (merged.parents.length === 2) assert.equal(merged.parents[1].sha, pr.head.sha, 'Unexpected merge parent');
  assertVersionDiff(api, merged.parents[0].sha, pr.merge_commit_sha, version);
  const main = api('git/ref/heads/main')?.object.sha;
  assert(SHA.test(main), 'Cannot resolve main');
  const ancestry = api(`compare/${pr.merge_commit_sha}...${main}`);
  assert(['ahead', 'identical'].includes(ancestry?.status), 'Merged release commit is not on main');
  return { version, tag: `v${version}`, commit: pr.merge_commit_sha, pr: pr.number, url: pr.html_url };
}

function finalize(api, repo, number, checkedSha) {
  const target = validateMerged(api, repo, number);
  assert.equal(target.commit, checkedSha, 'Merged commit differs from the verified commit');
  let object = api(`git/ref/tags/${target.tag}`)?.object;
  if (object) {
    for (let depth = 0; object.type === 'tag' && depth < 8; depth++) object = api(`git/tags/${object.sha}`).object;
    assert.equal(object.type, 'commit', 'Existing tag does not resolve to a commit');
    assert.equal(object.sha, target.commit, 'Existing tag conflicts; never move it');
  }
  const releases = list(api, 'releases').filter(release => release.tag_name === target.tag);
  assert(releases.length <= 1, 'Multiple releases exist for the tag');
  const marker = `<!-- maskify-preparation:${repo}#${target.pr}:${target.commit} -->`;
  if (releases.length) {
    const release = releases[0];
    assert(object, 'Existing release has no immutable tag');
    assert(release.draft && !release.prerelease && release.body?.includes(marker),
      'Existing release is not the matching preparation draft; inspect manually');
    return { ...target, release: release.html_url };
  }
  if (!object) {
    const tag = api('git/tags', 'POST', {
      tag: target.tag, message: `Maskify ${target.tag}\n${marker}`,
      object: target.commit, type: 'commit',
    });
    api('git/refs', 'POST', { ref: `refs/tags/${target.tag}`, sha: tag.sha });
  }
  const notes = api('releases/generate-notes', 'POST', {
    tag_name: target.tag, target_commitish: target.commit,
  });
  const release = api('releases', 'POST', {
    tag_name: target.tag, target_commitish: target.commit, name: `Maskify ${target.tag}`,
    body: `${notes.body}\n\n${marker}`, draft: true, prerelease: false,
  });
  return { ...target, release: release.html_url };
}

function output(target) {
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT,
      Object.entries(target).map(([key, value]) => `${key}=${value}\n`).join(''));
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `## Maskify ${target.tag}\n\nPreparation: [#${target.pr}](${target.url})\n\n`
      + `Exact commit: \`${target.commit}\`\n\n`
      + (target.release ? `Draft: [inspect release](${target.release}). Draft creation is not asset attachment or publication.\n\n`
        : 'Review the PR and approve its workflow runs if requested. Approve the exact head and merge normally.\n\n')
      + `Recovery: run **Finalize release** on main with preparation PR **${target.pr}**. `
      + 'Never move a conflicting tag or overwrite release assets.\n');
  }
}

if (require.main === module) {
  try {
    const [command] = process.argv.slice(2);
    const repo = process.env.GITHUB_REPOSITORY;
    const api = github(repo);
    assert.equal(process.env.GITHUB_REF, 'refs/heads/main', 'Run release orchestration on main');
    let target;
    if (command === 'prepare') target = prepare(api, repo, process.env.NEXT_VERSION, process.env.CHECKED_SHA);
    else if (command === 'validate') target = validateMerged(api, repo, process.env.PREPARATION_PR);
    else if (command === 'finalize') target = finalize(api, repo, process.env.PREPARATION_PR, process.env.CHECKED_SHA);
    else throw new Error('Use prepare, validate or finalize');
    output(target);
  } catch (error) {
    console.error(error.message);
    if (error.stderr) console.error(error.stderr.toString());
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '## Release orchestration stopped\n\nInspect the failed step log. Fix source/check/approval failures and rerun. '
      + 'For a merged PR, run **Finalize release** on main with its preparation PR number. '
      + 'Inspect conflicts manually; never move tags or replace historical assets. No automatic publication occurs.\n');
    process.exitCode = 1;
  }
}

module.exports = { versionParts, bumpManifest, prepare, validateMerged, finalize, approved };
