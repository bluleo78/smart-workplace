// 빌드·태그·매니페스트 오케스트레이션 테스트 (WP-440) — git·docker 는 전부 가짜 exec 로 대체한다(실제 실행 없음).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRelease, findBase, abandonedReleases, findVersionTags, checkAlreadyPublished, validateBaseManifest, imagetoolsCreateArgs, assertNotShallow, nulSplit, marketplaceGitSource, marketplaceRefVersion, defaultExec } from '../lib/build.mjs';
import { REPO, SHA, catalog, deps, NOW, repoOf, fakeDigest, baseManifest, makeExec, buildCalls, createCalls, MARKETPLACE_URL, marketplaceWithRef } from './helpers.mjs';

// runRelease 는 기준(base)과 기준 매니페스트를 호출자가 정해 넘긴다(CLI main 이 한 번에 결정). 테스트는 기본으로 v0.8.0 기준 + 전체 기준 매니페스트를 준다.
const BASE = { baseTag: 'v0.8.0', baseVersion: '0.8.0' };
const NO_BASE = { baseTag: null, baseVersion: null };
const opts = (exec, extra = {}) => ({ repoRoot: REPO, version: '0.9.0', exec, now: NOW, base: BASE, baseManifest: baseManifest(), catalog, deps, dryRun: false, log: () => {}, ...extra });

test('더러운 작업 트리 → throw, docker 호출 없음', () => {
  const exec = makeExec({ dirty: true });
  assert.throws(() => runRelease(opts(exec)), /작업 트리|clean|깨끗/);
  assert.equal(exec.docker().length, 0);
});

test('잘못된 버전(v0.9.0 · 0.9 · 빈 값) → throw, 아무것도 실행하지 않는다', () => {
  for (const version of ['v0.9.0', '0.9', '', undefined]) {
    const exec = makeExec();
    assert.throws(() => runRelease(opts(exec, { version })), /버전/);
    assert.equal(exec.calls.length, 0);
  }
});

test('GIT_SHA 가 40자 hex 가 아니면 빌드 전에 throw', () => {
  const exec = makeExec({ sha: 'abc123' });
  assert.throws(() => runRelease(opts(exec)), /40/);
  assert.equal(exec.docker().length, 0);
});

test('정상: 변경된 앱만 build, 모든 build 가 첫 imagetools create 보다 앞서고 인자가 규칙을 따른다', () => {
  const exec = makeExec({ diff: ['apps/workplace-api/src/A.java', 'db/V1.sql'] });
  const manifest = runRelease(opts(exec));
  const builds = buildCalls(exec);
  assert.deepEqual(builds.map((c) => c.args[c.args.indexOf('-t') + 1]).sort(), [`${repoOf('api')}:sha-${SHA.slice(0, 12)}`, `${repoOf('db')}:sha-${SHA.slice(0, 12)}`].sort());
  const firstCreate = exec.calls.findIndex((c) => c.cmd === 'docker' && c.args[2] === 'create');
  const lastBuild = exec.calls.findLastIndex((c) => c.cmd === 'docker' && c.args[1] === 'build');
  assert.ok(lastBuild < firstCreate, '모든 build 가 create 보다 먼저');
  const api = builds.find((c) => c.args.includes(`${repoOf('api')}:sha-${SHA.slice(0, 12)}`)).args;
  assert.equal(api[api.indexOf('--platform') + 1], 'linux/amd64');
  assert.ok(api.includes('--push'));
  assert.ok(api.includes('APP_VERSION=0.9.0'));
  assert.ok(api.includes(`GIT_SHA=${SHA}`));
  assert.ok(api.includes('org.opencontainers.image.created=2026-10-17T01:02:03Z'));
  assert.equal(api[api.indexOf('-f') + 1], join(REPO, 'apps/workplace-api/Dockerfile'));
  assert.equal(api.at(-1), join(REPO, 'apps/workplace-api'));
  assert.ok(!exec.docker().some((l) => l.includes(':latest')));
  assert.equal(manifest.images.api.action, 'build');
  assert.equal(manifest.images.api.builtVersion, '0.9.0');
  assert.equal(manifest.images.api.builtCommit, SHA);
});

test('web 의 catalog buildArgs(VITE_MCP_URL 빈 값)가 --build-arg 로 전달된다', () => {
  const exec = makeExec({ diff: ['apps/workplace-web/src/x.ts'] });
  runRelease(opts(exec));
  const web = buildCalls(exec).find((c) => c.args.some((a) => a.startsWith(repoOf('web'))));
  assert.ok(web.args.includes('VITE_MCP_URL='));
  assert.equal(web.args[web.args.indexOf('-f') + 1], join(REPO, 'apps/workplace-web/Dockerfile'));
  assert.equal(web.args.at(-1), join(REPO, '.'));
});

test('두 번째 빌드가 실패하면 imagetools create 는 한 번도 호출되지 않고 throw', () => {
  const exec = makeExec({ diff: ['apps/workplace-api/a', 'db/b'], failBuildAt: 2 });
  assert.throws(() => runRelease(opts(exec)), /빌드 실패/);
  assert.equal(buildCalls(exec).length, 2);
  assert.equal(createCalls(exec).length, 0);
});

test('carry 앱: create 소스가 <repo>@<기준 digest>, 매니페스트는 기준의 builtVersion·builtCommit 을 승계', () => {
  const base = baseManifest();
  const exec = makeExec({ diff: ['apps/workplace-api/a'] });
  const manifest = runRelease(opts(exec, { baseManifest: base }));
  const create = createCalls(exec).find((c) => c.args.includes(`${repoOf('mcp')}:0.9.0`));
  assert.equal(create.args.at(-1), `${repoOf('mcp')}@${base.images.mcp.digest}`);
  assert.equal(manifest.images.mcp.action, 'carry');
  assert.equal(manifest.images.mcp.digest, base.images.mcp.digest);
  assert.equal(manifest.images.mcp.builtVersion, '0.8.0');
  assert.equal(manifest.images.mcp.builtCommit, '1'.repeat(40));
  // 카탈로그의 앱 모두 :0.9.0 태그가 만들어진다.
  assert.equal(createCalls(exec).length, catalog.images.length);
});

test('기준 매니페스트의 승계 digest 가 깨져 있으면 create·build 호출 0회, 앱 id 를 담아 throw', () => {
  for (const bad of [{}, { digest: 'sha256:abc' }]) {
    const base = baseManifest();
    base.images.mcp = bad;
    const exec = makeExec({ diff: ['apps/workplace-api/a'] });
    assert.throws(() => runRelease(opts(exec, { baseManifest: base })), /mcp/);
    assert.equal(createCalls(exec).length, 0);
    assert.equal(buildCalls(exec).length, 0);
  }
});

test('매니페스트 메타: schemaVersion·version·commit·baseVersion·createdAt(밀리초 없는 UTC)', () => {
  const exec = makeExec({ diff: [] });
  const manifest = runRelease(opts(exec));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.version, '0.9.0');
  assert.equal(manifest.commit, SHA);
  assert.equal(manifest.baseVersion, '0.8.0');
  assert.equal(manifest.createdAt, '2026-10-17T01:02:03Z');
  assert.deepEqual(Object.keys(manifest.images), catalog.images.map((i) => i.id));
  assert.equal(buildCalls(exec).length, 0);
  assert.equal(manifest.images.api.repository, repoOf('api'));
});

/** 임시 저장소 폴더에 마켓플레이스 파일(marketplace: 문자열 또는 null)과 plugin.json(pluginJson: 문자열 또는 null)을 둔다. */
function pluginRepo({ marketplace = null, pluginJson = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-plugin-'));
  if (marketplace !== null) {
    mkdirSync(join(root, 'apps/workplace-web/public/claude'), { recursive: true });
    writeFileSync(join(root, 'apps/workplace-web/public/claude/marketplace.json'), marketplace);
  }
  if (pluginJson !== null) {
    mkdirSync(join(root, 'plugins/genia-works/.claude-plugin'), { recursive: true });
    writeFileSync(join(root, 'plugins/genia-works/.claude-plugin/plugin.json'), pluginJson);
  }
  return root;
}

test('매니페스트 pluginVersion: 그 커밋의 마켓플레이스 ref(genia-works--v<버전>)의 버전을 담는다 (WP-1707)', () => {
  const ref = JSON.parse(readFileSync(join(REPO, 'apps/workplace-web/public/claude/marketplace.json'), 'utf8')).plugins.find((p) => p.name === 'genia-works').source.ref;
  const manifest = runRelease(opts(makeExec({ diff: [] })));
  assert.equal(manifest.pluginVersion, ref.replace(/^genia-works--v/, ''));
});

test('매니페스트 pluginVersion: plugin.json 이 앞서 있어도 사용자가 설치하는 ref 의 버전을 쓴다 (WP-1707)', () => {
  const logs = [];
  const root = pluginRepo({ marketplace: marketplaceWithRef('genia-works--v0.1.52'), pluginJson: '{ "version": "0.1.53" }' });
  const manifest = runRelease(opts(makeExec({ diff: [] }), { repoRoot: root, log: (m) => logs.push(m) }));
  assert.equal(manifest.pluginVersion, '0.1.52');
  assert.equal(logs.some((m) => /경고/.test(m)), false);
});

for (const [name, marketplace] of [
  ['마켓플레이스 파일이 없으면', null],
  ['ref 가 genia-works--v 모양이 아니면', marketplaceWithRef('main')],
  ['ref 의 버전이 점으로 나눈 숫자가 아니면', marketplaceWithRef('genia-works--v1..2')],
  ['JSON 이 깨졌으면', '{ not json'],
]) {
  test(`매니페스트 pluginVersion: ${name} 경고하고 plugin.json 의 version 으로 물러선다 (WP-1707)`, () => {
    const logs = [];
    const root = pluginRepo({ marketplace, pluginJson: '{ "version": "0.1.53" }' });
    const manifest = runRelease(opts(makeExec({ diff: [] }), { repoRoot: root, log: (m) => logs.push(m) }));
    assert.equal(manifest.pluginVersion, '0.1.53');
    assert.ok(logs.some((m) => /marketplace\.json/.test(m) && /plugin\.json/.test(m)));
  });
}

test('매니페스트 pluginVersion: ref·plugin.json 둘 다 못 읽거나 형식이 아니면 빼고 경고만 한다 (WP-1707)', () => {
  const logs = [];
  const missing = runRelease(opts(makeExec({ diff: [] }), { repoRoot: pluginRepo(), log: (m) => logs.push(m) }));
  assert.equal('pluginVersion' in missing, false);
  assert.ok(logs.some((m) => /매니페스트에 넣지 않는다/.test(m)));
  const bad = pluginRepo({ marketplace: marketplaceWithRef('main'), pluginJson: '{ "version": "latest" }' });
  assert.equal('pluginVersion' in runRelease(opts(makeExec({ diff: [] }), { repoRoot: bad, log: () => {} })), false);
});

test('marketplaceRefVersion: 내용에서 genia-works ref 버전만 뽑는다 (WP-2138)', () => {
  assert.equal(marketplaceRefVersion(marketplaceWithRef('genia-works--v0.1.78')), '0.1.78');
  assert.equal(marketplaceRefVersion(marketplaceWithRef('main')), null);
  assert.equal(marketplaceRefVersion('{ not json'), null);
});

test('marketplaceGitSource: ref 버전과 사람들이 설치하는 source.url 을 함께 뽑는다 (WP-2138)', () => {
  assert.deepEqual(marketplaceGitSource(marketplaceWithRef('genia-works--v0.1.78')), { version: '0.1.78', url: MARKETPLACE_URL });
  // url 이 빠진 파일에서는 버전만 읽히고 url 은 null — 게이트가 멈추는지 여기서 고정한다.
  assert.deepEqual(marketplaceGitSource(marketplaceWithRef('genia-works--v0.1.78', null)), { version: '0.1.78', url: null });
  assert.deepEqual(marketplaceGitSource('{ not json'), { version: null, url: null });
});

test('자기 자신의 태그(v0.9.0)는 기준에서 제외되고, git diff 는 <기준>..HEAD', () => {
  const exec = makeExec({ merged: ['v0.7.0', 'v0.8.0', 'v0.9.0'], diff: [] });
  const manifest = runRelease(opts(exec));
  assert.equal(manifest.baseVersion, '0.8.0');
  assert.ok(exec.calls.some((c) => c.cmd === 'git' && c.args.join(' ') === '-c core.quotePath=false diff --name-only -z --no-renames v0.8.0..HEAD'));
});

test('inspect digest 가 기대값과 다르면 throw', () => {
  const exec = makeExec({ diff: [], inspectOverride: { [`${repoOf('api')}:0.9.0`]: fakeDigest('다른 것') } });
  assert.throws(() => runRelease(opts(exec)), /digest/);
});

test('findBase: 조상 태그 없음 + 저장소에 다른 v* 태그 있음 → throw(GIT_DEPTH 언급), allowNoBase 면 기준 없음', () => {
  const mk = () => makeExec({ merged: [], allTags: ['v0.8.0'] });
  assert.throws(() => findBase({ exec: mk(), repoRoot: REPO, version: '0.9.0' }), /GIT_DEPTH/);
  assert.deepEqual(findBase({ exec: mk(), repoRoot: REPO, version: '0.9.0', allowNoBase: true }), NO_BASE);
});

test('findBase: 자기 태그(v0.9.0)만 있는 첫 릴리스 → allowNoBase 없이는 throw(자기 태그도 센다, 시드된 릴리스 위 재빌드 방지)', () => {
  const mk = () => makeExec({ merged: ['v0.9.0'], allTags: ['v0.9.0'] });
  assert.throws(() => findBase({ exec: mk(), repoRoot: REPO, version: '0.9.0' }), /--allow-no-base/);
  assert.deepEqual(findBase({ exec: mk(), repoRoot: REPO, version: '0.9.0', allowNoBase: true }), NO_BASE);
});

test('findBase: 얕은 clone 이면 throw(GIT_DEPTH 언급), docker 호출 없음', () => {
  const exec = makeExec({ shallow: true });
  assert.throws(() => findBase({ exec, repoRoot: REPO, version: '0.9.0' }), /GIT_DEPTH/);
  assert.equal(exec.docker().length, 0);
});

test('findBase: 얕은 clone 오류는 「기준 태그」를 판정할 수 없다고 밝힌다', () => {
  assert.throws(() => findBase({ exec: makeExec({ shallow: true }), repoRoot: REPO, version: '0.9.0' }), /^Error: 얕은 clone 에서는 기준 태그를 판정할 수 없다\. 전체 이력을 받아라 \(CI: GIT_DEPTH: 0, 로컬: git fetch --unshallow --tags\)$/);
});

test('assertNotShallow: 얕으면 what 을 담아 throw, 아니면 조용히 지나간다(git 질의 한 번)', () => {
  const shallow = makeExec({ shallow: true });
  assert.throws(() => assertNotShallow(shallow, REPO, '비교 범위'), /얕은 clone 에서는 비교 범위를 판정할 수 없다.*GIT_DEPTH: 0/);
  const full = makeExec({ shallow: false });
  assert.doesNotThrow(() => assertNotShallow(full, REPO, '비교 범위'));
  assert.deepEqual(full.calls.map((c) => [c.cmd, c.args, c.opts]), [['git', ['rev-parse', '--is-shallow-repository'], { cwd: REPO }]]);
});

test('nulSplit: NUL 구분 출력을 목록으로 — 끝의 NUL·빈 항목은 버리고 공백·한글 경로는 그대로 둔다', () => {
  assert.deepEqual(nulSplit('a b.txt\0앱/한글.ts\0 trailing \0'), ['a b.txt', '앱/한글.ts', ' trailing ']);
  assert.deepEqual(nulSplit(''), []);
});

test('기준 태그가 없으면(NO_BASE) 기준 매니페스트가 주어져도 전부 build(no-base), 기준 버전은 null', () => {
  const exec = makeExec();
  const manifest = runRelease(opts(exec, { base: NO_BASE }));
  assert.equal(buildCalls(exec).length, catalog.images.length);
  assert.equal(manifest.baseVersion, null);
  assert.deepEqual(manifest.images.api.reasons, ['no-base']);
  assert.ok(!exec.calls.some((c) => c.args.includes('diff')), '비교할 기준이 없으니 git diff 도 하지 않는다');
});

test('기준 매니페스트가 null 이면(호출자가 허용한 경우) 기준 태그가 있어도 전부 build(no-base), 기준 버전은 null', () => {
  const exec = makeExec();
  const manifest = runRelease(opts(exec, { baseManifest: null }));
  assert.equal(buildCalls(exec).length, catalog.images.length);
  assert.equal(manifest.baseVersion, null);
  assert.deepEqual(manifest.images.api.reasons, ['no-base']);
});

test('base 를 주지 않으면 아무것도 실행하지 않고 throw — 기준은 호출자가 정해 넘겨야 한다', () => {
  const exec = makeExec();
  assert.throws(() => runRelease(opts(exec, { base: undefined })), /base/);
  assert.equal(exec.calls.length, 0);
});

test('catalog·deps 를 생략하면 저장소에서 읽어 같은 결과를 낸다', () => {
  const exec = makeExec({ diff: ['apps/workplace-api/a'] });
  const manifest = runRelease(opts(exec, { catalog: undefined, deps: undefined }));
  assert.equal(manifest.images.api.action, 'build');
  assert.equal(manifest.images.mcp.action, 'carry');
});

test('findBase: 조상 태그에서 기준 태그를 고른다', () => {
  assert.deepEqual(findBase({ exec: makeExec({ merged: ['v0.7.0', 'v0.10.0'] }), repoRoot: REPO, version: '0.11.0' }), { baseTag: 'v0.10.0', baseVersion: '0.10.0' });
  assert.deepEqual(findBase({ exec: makeExec({ merged: [], allTags: [] }), repoRoot: REPO, version: '0.1.0' }), { baseTag: null, baseVersion: null });
});

test('dry-run: docker 는 실행하지 않고 명령만 출력하며 가짜 digest 로 끝까지 진행, git 은 실제로 호출', () => {
  const exec = makeExec({ diff: ['apps/workplace-api/a'] });
  const logs = [];
  const manifest = runRelease(opts(exec, { dryRun: true, log: (l) => logs.push(l) }));
  assert.equal(exec.docker().length, 0, '실제 docker 호출 없음');
  assert.ok(exec.calls.some((c) => c.cmd === 'git' && c.args.includes('diff')), 'git 은 실제 호출');
  assert.ok(logs.some((l) => l.startsWith('[dry-run] docker buildx build')));
  assert.ok(logs.some((l) => l.startsWith('[dry-run] docker buildx imagetools create')));
  assert.equal(manifest.images.api.digest, `sha256:${'0'.repeat(64)}`);
  assert.equal(manifest.images.mcp.action, 'carry');
});

// ── 최종 리뷰 수정 (WP-440) ─────────────────────────────────────────────

test('모든 imagetools create(빌드 앱·승계 앱 모두)에 --prefer-index=false 가 있다 — 단일 매니페스트 digest 보존', () => {
  const exec = makeExec({ diff: ['apps/workplace-api/a'] });
  runRelease(opts(exec));
  const creates = createCalls(exec);
  assert.equal(creates.length, catalog.images.length);
  for (const c of creates) assert.ok(c.args.includes('--prefer-index=false'), c.args.join(' '));
  assert.deepEqual(imagetoolsCreateArgs('t:1', 'r@sha256:x'), ['buildx', 'imagetools', 'create', '--prefer-index=false', '-t', 't:1', 'r@sha256:x']);
});

test('릴리스 태그가 없으면(실제 git 처럼 rev-parse 실패) docker 호출 없이 throw', () => {
  const exec = makeExec({ tagCommits: { 'v0.9.0': null } });
  assert.throws(() => runRelease(opts(exec)), /태그 v0\.9\.0/);
  assert.equal(exec.docker().length, 0);
});

test('릴리스 태그가 HEAD 가 아닌 다른 커밋을 가리키면 throw', () => {
  const exec = makeExec({ tagCommits: { 'v0.9.0': '2'.repeat(40) } });
  assert.throws(() => runRelease(opts(exec)), /HEAD/);
  assert.equal(exec.docker().length, 0);
});

test('dry-run 은 릴리스 태그가 없어도 통과한다(태그 확인 건너뜀)', () => {
  const exec = makeExec({ tagCommits: { 'v0.9.0': null } });
  assert.doesNotThrow(() => runRelease(opts(exec, { dryRun: true })));
  assert.ok(!exec.calls.some((c) => c.args.join(' ') === 'rev-parse v0.9.0^{commit}'));
});

test('비ASCII(한글) 경로도 -z + core.quotePath=false 로 그대로 받아 변경으로 잡는다', () => {
  const exec = makeExec({ diff: ['releases/0.9.0-한글.md', 'docs/x.md'] });
  const manifest = runRelease(opts(exec));
  assert.equal(manifest.images.web.action, 'build');
  assert.deepEqual(manifest.images.web.reasons, ['path:releases/']);
  assert.equal(manifest.images.api.action, 'carry');
  // 인용을 끄지 않았다면 fake 가 따옴표를 붙여 돌려주므로 위 단언이 실패한다 — 인자도 직접 확인한다.
  const diff = exec.calls.find((c) => c.args.includes('diff')).args;
  assert.deepEqual(diff.slice(0, 5), ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z']);
});

test('빌드한 앱·승계한 앱 모두 매니페스트에 buildArgs 를 기록한다(카탈로그 값, 없으면 {})', () => {
  const exec = makeExec({ diff: ['apps/workplace-web/src/x.ts'] });
  const manifest = runRelease(opts(exec));
  assert.deepEqual(manifest.images.web.buildArgs, { VITE_MCP_URL: '' });
  assert.equal(manifest.images.web.action, 'build');
  assert.deepEqual(manifest.images.api.buildArgs, {});
  assert.equal(manifest.images.api.action, 'carry');
});

test('helm: false 카탈로그 앱은 빌드·승계 모두 매니페스트에 helm: false 를 남긴다(반영 대상에서 빼는 근거)', () => {
  const exec = makeExec({ diff: ['apps/workplace-agent-runner/src/x.ts'] });
  const manifest = runRelease(opts(exec));
  assert.equal(manifest.images['agent-runner'].action, 'build');
  assert.equal(manifest.images['agent-runner'].helm, false);
  assert.equal(manifest.images['agent-claude-code'].action, 'carry');
  assert.equal(manifest.images['agent-claude-code'].helm, false);
  assert.equal('helm' in manifest.images.api, false);
  // 작업 공간 표시도 빌드·승계와 상관없이 카탈로그를 따른다 — runner 는 작업 공간이 아니다.
  assert.equal(manifest.images['agent-claude-code'].workspace, true);
  assert.equal('workspace' in manifest.images['agent-runner'], false);
});

test('optional 카탈로그 앱은 빌드·승계 모두 지금 카탈로그를 따라 매니페스트에 optional: true 를 남긴다 (WP-3443)', () => {
  // 기준 매니페스트에는 표시가 없어도(표시를 두기 전 릴리스) 승계 앱이 지금 카탈로그를 따른다.
  const old = baseManifest();
  delete old.images.stt.optional;
  old.images.api.optional = true;
  for (const [diff, action] of [[['apps/workplace-stt/app/main.py'], 'build'], [['apps/workplace-web/src/x.ts'], 'carry']]) {
    const manifest = runRelease(opts(makeExec({ diff }), { baseManifest: old }));
    assert.equal(manifest.images.stt.action, action);
    assert.equal(manifest.images.stt.optional, true);
    assert.equal('optional' in manifest.images.api, false);
  }
});

test('checkAlreadyPublished: 게시 없음 → 통과, 게시됨 → --force 없으면 throw, --force 면 경고만, dry-run 도 경고만', () => {
  const warns = [];
  const warn = (m) => warns.push(m);
  checkAlreadyPublished({ existing: null, version: '0.9.0', warn });
  assert.equal(warns.length, 0);

  assert.throws(() => checkAlreadyPublished({ existing: baseManifest(), version: '0.9.0', warn }), /--force/);
  assert.equal(warns.length, 0);

  checkAlreadyPublished({ existing: baseManifest(), version: '0.9.0', force: true, warn });
  assert.equal(warns.length, 1);
  assert.match(warns[0], /--force/);

  checkAlreadyPublished({ existing: baseManifest(), version: '0.9.0', dryRun: true, warn });
  assert.equal(warns.length, 2);
  assert.match(warns[1], /이미 게시/);
});

test('checkAlreadyPublished: action 으로 빌드/시드 문구를 고른다(--force 경고·중단 메시지), 레지스트리 태그만 남은 경우도 같은 규칙', () => {
  const warns = [];
  const warn = (m) => warns.push(m);
  checkAlreadyPublished({ existing: baseManifest(), version: '0.8.0', force: true, action: '시드', warn });
  assert.match(warns[0], /다시 시드한다.*원본 digest/);
  assert.throws(() => checkAlreadyPublished({ existing: baseManifest(), version: '0.8.0', action: '시드', warn }), /다시 시드하면 :0\.8\.0 태그가 다른 이미지로 옮겨 갈 수 있다.*--force/);
  assert.throws(() => checkAlreadyPublished({ existing: baseManifest(), version: '0.8.0', warn }), /다시 빌드하면 :0\.8\.0 태그가 다른 이미지로 옮겨 간다.*--force/);
  assert.throws(() => checkAlreadyPublished({ existing: null, taggedIds: ['api'], version: '0.9.0', warn }), /:0\.9\.0 태그가 이미 있는 앱이 있다\(api\)/);
});

test('validateBaseManifest: 올바른 매니페스트는 통과하고 schemaVersion·version·images·commit 불일치는 각각 throw', () => {
  const run = (patch, tagCommits) => validateBaseManifest({
    manifest: { ...baseManifest(), ...patch }, baseVersion: '0.8.0', exec: makeExec({ tagCommits }), repoRoot: REPO, source: '테스트',
  });
  assert.doesNotThrow(() => run({}));
  assert.throws(() => run({ schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => run({ version: '0.7.0' }), /version/);
  assert.throws(() => run({ images: [] }), /images/);
  assert.throws(() => run({ images: null }), /images/);
  assert.throws(() => run({ commit: '2'.repeat(40) }), /commit/);
  assert.throws(() => run({}, { 'v0.8.0': '3'.repeat(40) }), /commit/);
  assert.throws(() => run({}, { 'v0.8.0': null }));
  assert.throws(() => validateBaseManifest({ manifest: null, baseVersion: '0.8.0', exec: makeExec(), repoRoot: REPO }), /객체/);
});

// ── 코드 리뷰 수정 (WP-440) ─────────────────────────────────────────────

test('findVersionTags: 한 번도 push 된 적 없는 저장소(repository does not exist)는 태그 없음으로 보고, 그 밖의 실패는 그대로 던진다', () => {
  const failing = (message) => (cmd, args) => {
    if (cmd === 'docker' && args[1] === 'imagetools' && args[2] === 'inspect') {
      // converter 는 첫 릴리스라 저장소 자체가 없다 — 나머지 앱은 태그가 있다.
      if (args[3].startsWith(repoOf('converter'))) throw new Error(message);
      return { stdout: JSON.stringify({ digest: fakeDigest(args[3]) }) };
    }
    throw new Error(`예상 못한 호출: ${cmd}`);
  };
  const found = findVersionTags({ exec: failing('ERROR: docker.io/iacloudops/genia-works-converter:0.9.0: repository does not exist'), repoRoot: REPO, catalog, version: '0.9.0' });
  assert.ok(!found.includes('converter'));
  assert.equal(found.length, catalog.images.length - 1);

  assert.throws(() => findVersionTags({ exec: failing('unauthorized: authentication required'), repoRoot: REPO, catalog, version: '0.9.0' }), /unauthorized/);
});

test('findBase: v2-prototype·v0.9.0-rc1 같은 비릴리스 태그는 "다른 태그가 있다" 판정에 세지 않는다(--allow-no-base 불필요)', () => {
  const exec = makeExec({ merged: [], allTags: ['v2-prototype', 'v0.9.0-rc1', 'v1'] });
  assert.deepEqual(findBase({ exec, repoRoot: REPO, version: '0.9.0' }), { baseTag: null, baseVersion: null });
  // 릴리스 형식 태그(vX.Y.Z)가 섞여 있으면 여전히 막는다.
  const exec2 = makeExec({ merged: [], allTags: ['v2-prototype', 'v0.8.0'] });
  assert.throws(() => findBase({ exec: exec2, repoRoot: REPO, version: '0.9.0' }), /--allow-no-base/);
});

test('validateBaseManifest: images.<id> 의 repository·digest 가 없거나 틀리면 id 를 담아 throw', () => {
  const run = (mutate) => {
    const manifest = baseManifest();
    mutate(manifest.images);
    return validateBaseManifest({ manifest, baseVersion: '0.8.0', exec: makeExec(), repoRoot: REPO, source: '테스트' });
  };
  assert.throws(() => run((i) => { delete i.mcp.repository; }), /mcp.*repository/);
  assert.throws(() => run((i) => { i.mcp.repository = ''; }), /mcp.*repository/);
  assert.throws(() => run((i) => { i.mcp.repository = 7; }), /mcp.*repository/);
  assert.throws(() => run((i) => { delete i.web.digest; }), /web.*digest/);
  assert.throws(() => run((i) => { i.web.digest = 'sha256:abc'; }), /web.*digest/);
  assert.throws(() => run((i) => { i.db = null; }), /db/);
  assert.throws(() => run((i) => { i.db = 'x'; }), /db/);
});

test('runRelease: 기준은 호출자가 준 것을 그대로 쓴다(git 태그·얕은 clone 질의 0회), diff 는 <기준 태그>..HEAD', () => {
  // 태그가 하나도 없다고 답하는 exec 라도 주어진 base 로 비교한다 — runRelease 가 기준을 다시 정하면 결과가 달라진다.
  const exec = makeExec({ merged: [], allTags: [], diff: ['apps/workplace-api/a'] });
  const manifest = runRelease(opts(exec));
  assert.equal(manifest.baseVersion, '0.8.0');
  assert.equal(manifest.images.api.action, 'build');
  assert.equal(manifest.images.mcp.action, 'carry');
  assert.ok(!exec.calls.some((c) => c.cmd === 'git' && (c.args[0] === 'tag' || c.args.includes('--is-shallow-repository'))), 'git tag·얕은 clone 질의 없음');
  assert.ok(exec.calls.some((c) => c.cmd === 'git' && c.args.join(' ') === '-c core.quotePath=false diff --name-only -z --no-renames v0.8.0..HEAD'));
});

test('승계한 앱의 매니페스트 buildArgs 는 기준 항목의 것을 복사한다(기준에 없으면 필드를 적지 않는다), 빌드한 앱은 카탈로그 값', () => {
  const base = baseManifest();
  delete base.images.mcp.buildArgs;
  base.images.collab.buildArgs = { };
  const exec = makeExec({ diff: ['apps/workplace-web/src/x.ts'] });
  const manifest = runRelease(opts(exec, { baseManifest: base }));
  assert.equal(manifest.images.mcp.action, 'carry');
  assert.ok(!('buildArgs' in manifest.images.mcp));
  assert.equal(manifest.images.collab.action, 'carry');
  assert.deepEqual(manifest.images.collab.buildArgs, {});
  assert.notStrictEqual(manifest.images.collab.buildArgs, base.images.collab.buildArgs, '참조를 공유하지 않고 복사한다');
  assert.equal(manifest.images.web.action, 'build');
  assert.deepEqual(manifest.images.web.buildArgs, { VITE_MCP_URL: '' });
});

// ── 버린 릴리스(WP-454): 빌드가 실패한 태그는 abandoned-releases.json 에 적어 기준에서 뺀다 ──

test('findBase: 버린 릴리스(v0.9.1)는 건너뛰고 그 아래 가장 높은 태그를 기준으로 한다', () => {
  const exec = makeExec({ merged: ['v0.8.0', 'v0.9.0', 'v0.9.1'], abandoned: { '0.9.1': '빌드 실패' } });
  assert.deepEqual(findBase({ exec, repoRoot: REPO, version: '0.9.2' }), { baseTag: 'v0.9.0', baseVersion: '0.9.0' });
});

test('findBase: 목록 파일이 없는 ref 는 버린 릴리스가 없는 것으로 본다', () => {
  const exec = makeExec({ merged: ['v0.8.0', 'v0.9.0', 'v0.9.1'] });
  assert.deepEqual(findBase({ exec, repoRoot: REPO, version: '0.9.2' }), { baseTag: 'v0.9.1', baseVersion: '0.9.1' });
});

test('abandonedReleases: 형식이 틀리면(버전이 아닌 키) throw', () => {
  const exec = makeExec({ abandoned: { 'v0.9.1': 'x' } });
  assert.throws(() => abandonedReleases({ exec, repoRoot: REPO }), /형식이 틀렸다/);
});

test('abandonedReleases: 파일 있는지 보는 git 오류는 삼키지 않고, 깨진 JSON·문자열 아닌 사유는 형식 오류', () => {
  const failing = () => { throw new Error('git ls-tree 실패 (종료 코드 128)\nfatal: not a git repository'); };
  assert.throws(() => abandonedReleases({ exec: failing, repoRoot: REPO }), /not a git repository/);
  const raw = (stdout) => (cmd, args) => ({ stdout: args[0] === 'ls-tree' ? 'deploy/release/abandoned-releases.json\n' : stdout });
  assert.throws(() => abandonedReleases({ exec: raw('{ "versions": { "0.9.1": "x", } }'), repoRoot: REPO }), /형식이 틀렸다/);
  assert.throws(() => abandonedReleases({ exec: raw('{ "versions": { "0.9.1": {} } }'), repoRoot: REPO }), /형식이 틀렸다/);
});

test('defaultExec: timeout 안에 끝나지 않는 명령은 끊고 무엇이 멈췄는지 말한다 (WP-2138 리뷰 후속 ①)', () => {
  assert.throws(() => defaultExec(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeout: 100 }),
    (e) => /100ms 안에 끝나지 않아 중단했다/.test(e.message) && e.message.includes('-e'));
  // timeout 을 안 주면 그대로 기다린다(기존 호출은 바꾸지 않는다).
  assert.equal(defaultExec(process.execPath, ['-e', 'process.stdout.write("ok")']).stdout, 'ok');
});
