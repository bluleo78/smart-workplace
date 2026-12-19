// WP-1683 부팅 때 워크트리 정리 테스트 — gw-issue-status(이슈 상태 한 줄 조회)와 agent-sweep(AI 폴더의 모든 저장소에 worktree-sweep 을 돌리고
// 이슈 상태를 서버에 물어 DONE·CANCELED 만 지움)을 가짜 서버(같은 프로세스의 HTTP)와 임시 git 저장소(origin 은 bare)로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync, symlinkSync, chmodSync, readdirSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'scripts');
const KEY = 'ak_FAKE_KODI';

/**
 * 테스트 하나의 격리 환경 — 홈(키 저장소)과 AI 폴더 <root>/agents/kodi. git 은 전역 설정·커밋 신원에 기대지 않게 고정한다.
 * repo(키) 로 <AI 폴더>/repos/<키>(MAIN — origin 은 bare)를 만든다.
 */
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agent-sweep-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  const aiDir = join(root, 'agents', 'kodi');
  mkdirSync(join(aiDir, 'repos'), { recursive: true });
  const env = (extra = {}) => ({
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    ...extra,
  });
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: env() });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const r = spawnSync(join(scripts, 'gw-keys'), ['add', 'kodi'], { input: `${KEY}\n`, encoding: 'utf8', env: env() });
  assert.equal(r.status, 0, r.stderr);

  /** <AI 폴더>/repos/<key> — origin/main 이 있고 .claude/worktrees/·.work-loop/state/ 는 git 무시다. */
  function repo(key) {
    const origin = join(root, `${key}.git`);
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    const main = join(aiDir, 'repos', key);
    git(root, 'init', '-q', '-b', 'main', main);
    writeFileSync(join(main, '.gitignore'), '.claude/worktrees/\n.work-loop/state/\n');
    git(main, 'add', '.');
    git(main, 'commit', '-qm', 'init');
    git(main, 'remote', 'add', 'origin', origin);
    git(main, 'push', '-q', 'origin', 'main');
    return main;
  }

  /** work-loop 가 이슈마다 남기는 notes 파일(정리 후보가 되는 조건). */
  function notes(main, name) {
    mkdirSync(join(main, '.work-loop', 'state', 'notes'), { recursive: true });
    writeFileSync(join(main, '.work-loop', 'state', 'notes', `${name}.md`), 'x');
  }

  /** MAIN/.claude/worktrees/<name> 워크트리를 origin/main 에서 새 브랜치로. 이슈 키 모양이면 notes 도 둔다. */
  function worktree(main, name, branch) {
    git(main, 'worktree', 'add', '-q', `.claude/worktrees/${name}`, '-b', branch, 'origin/main');
    if (/^[A-Z][A-Z0-9_]*-\d+$/.test(name)) notes(main, name);
    return join(main, '.claude', 'worktrees', name);
  }

  return { root, home, aiDir, env, git, repo, notes, worktree };
}

/**
 * 가짜 서버 — GET /api/v1/projects/<키>/issues/<번호> 에 issues['<키>-<번호>'] 가 문자열이면 { summary: { status } } 와 200,
 * 숫자면 그 HTTP 코드로 답한다(없으면 404). 받은 요청(주소·인증 헤더)을 reqs 에 모은다.
 */
async function fakeServer(issues, projects, withRepo = projects) {
  const reqs = [];
  const projReqs = [];
  const server = createServer((req, res) => {
    // 소속 목록(WP-2706 리뷰 후속) — GET /projects 의 viewerRole 있는 프로젝트. projects 가 배열이면 그 키들이 멤버(200),
    // 숫자면 그 코드, 없으면 404. 멤버가 아닌 프로젝트(viewerRole null)도 하나 섞어 거르는지 본다. reqs 에는 넣지 않는다.
    if (req.url.startsWith('/api/v1/projects?')) {
      projReqs.push({ url: req.url, auth: req.headers.authorization });
      const pc = Array.isArray(projects) ? 200 : (projects ?? 404);
      res.writeHead(pc, { 'Content-Type': 'application/json' });
      res.end(pc === 200
        ? JSON.stringify({
          content: [...projects.map((k) => ({ key: k, viewerRole: 'MEMBER' })), { key: 'ADMINONLY', viewerRole: null }],
          page: 0, size: 100, totalElements: projects.length + 1, totalPages: 1,
        })
        : `{"status":${pc}}`);
      return;
    }
    // 맡는 프로젝트(저장소 연결이 있는 것만) — withRepo 의 키들. agent-sweep 은 이제 이것으로 떠난 저장소를 가리지 않는다.
    if (req.url === '/api/v1/agent-runtime/me/projects') {
      projReqs.push({ url: req.url, auth: req.headers.authorization });
      const pc = Array.isArray(withRepo) ? 200 : (withRepo ?? 404);
      res.writeHead(pc, { 'Content-Type': 'application/json' });
      res.end(pc === 200
        ? JSON.stringify(withRepo.map((k) => ({ projectKey: k, repositoryUrl: 'x', repositoryBranch: '' })))
        : `{"status":${pc}}`);
      return;
    }
    reqs.push({ url: req.url, auth: req.headers.authorization });
    const m = req.url.match(/^\/api\/v1\/projects\/([^/]+)\/issues\/(\d+)$/);
    const v = m ? issues[`${m[1]}-${m[2]}`] : undefined;
    const code = typeof v === 'string' ? 200 : (v ?? 404);
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(code === 200 ? JSON.stringify({ summary: { key: `${m[1]}-${m[2]}`, status: v }, body: '' }) : `{"status":${code}}`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, reqs, projReqs, close: () => server.close() };
}

/** 닫힌 포트 — 서버에 닿지 못하는 경우. */
const DOWN = 'http://127.0.0.1:9/api/v1';

/** 스크립트를 비동기로 띄운다 — 같은 프로세스의 가짜 서버가 답해야 하므로 spawnSync 로는 기다릴 수 없다. */
function runAsync(f, cmd, args, extra = {}) {
  const p = spawn(join(scripts, cmd), args, { env: f.env(extra), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  p.stdout.on('data', (d) => (stdout += d));
  p.stderr.on('data', (d) => (stderr += d));
  return new Promise((r) => {
    // 띄우지 못하면(스크립트가 없음·실행 권한 없음) close 가 오지 않을 수 있어 error 로도 끝낸다.
    p.on('error', (e) => r({ status: -1, stdout, stderr: String(e) }));
    p.on('close', (status) => r({ status, stdout, stderr }));
  });
}

/** agent-sweep 출력 → 줄마다 [프로젝트 키, 나머지] (경로는 임시 폴더 이름에 기대지 않게 끝 이름만). */
function lines(out) {
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [k, rest] = l.split('\t');
      return [k, rest.replace(/\/\S*\/([^/\s:]+)(?=:|$)/, '$1')];
    })
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
}

const branchExists = (main, name) => spawnSync('git', ['-C', main, 'rev-parse', '-q', '--verify', `refs/heads/${name}`]).status === 0;

// ---------------------------------------------------------------- gw-issue-status

test('gw-issue-status: 이슈 상태 범주를 한 줄로 내고, 키는 어디에도 내지 않는다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const srv = await fakeServer({ 'WP-1': 'DONE' });
  try {
    const r = await runAsync(f, 'gw-issue-status', ['kodi', 'WP-1'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'DONE\n');
    assert.deepEqual(srv.reqs, [{ url: '/api/v1/projects/WP/issues/1', auth: `Bearer ${KEY}` }]);
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(KEY));
  } finally {
    srv.close();
  }
});

test('gw-issue-status: 401 은 4, 403 은 6, 404 는 8, 500·닿지 못함은 5, 이슈 키 형식이 아니면 2, 키가 없으면 1 (WP-1683)', async (t) => {
  const f = fixture(t);
  const srv = await fakeServer({ 'WP-1': 401, 'WP-2': 403, 'WP-3': 404, 'WP-4': 500 });
  try {
    for (const [key, code] of [['WP-1', 4], ['WP-2', 6], ['WP-3', 8], ['WP-4', 5]]) {
      const r = await runAsync(f, 'gw-issue-status', ['kodi', key], { GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, code, `${key}: ${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
      assert.match(r.stderr, /^gw-issue-status: /);
      assert.doesNotMatch(r.stderr, new RegExp(KEY));
    }
  } finally {
    srv.close();
  }
  const down = await runAsync(f, 'gw-issue-status', ['kodi', 'WP-1'], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(down.status, 5);
  assert.match(down.stderr, /서버에 닿지 못했습니다/);
  assert.equal((await runAsync(f, 'gw-issue-status', ['kodi', 'WP1'], { GENIA_WORKS_API_URL: DOWN })).status, 2);
  assert.equal((await runAsync(f, 'gw-issue-status', ['kodi'], { GENIA_WORKS_API_URL: DOWN })).status, 2);
  assert.equal((await runAsync(f, 'gw-issue-status', ['nobody', 'WP-1'], { GENIA_WORKS_API_URL: DOWN })).status, 1);
});

// ---------------------------------------------------------------- agent-sweep

/** repos/WP 에 WP-1(DONE)·WP-2(IN_PROGRESS)·WP-3(CANCELED, 워크트리 없이 notes 만)·WP-4(DONE 이지만 커밋 안 한 변경). */
function standardWp(f) {
  const main = f.repo('WP');
  f.worktree(main, 'WP-1', 'fix/wp-1');
  f.worktree(main, 'WP-2', 'fix/wp-2');
  f.notes(main, 'WP-3');
  const w4 = f.worktree(main, 'WP-4', 'fix/wp-4');
  writeFileSync(join(w4, 'new.txt'), 'x');
  return main;
}
const WP_STATES = { 'WP-1': 'DONE', 'WP-2': 'IN_PROGRESS', 'WP-3': 'CANCELED', 'WP-4': 'DONE' };

test('agent-sweep: DONE·CANCELED 인 이슈의 워크트리·notes 만 지우고 진행 중인 것은 남긴다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const main = standardWp(f);
  const srv = await fakeServer(WP_STATES);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['WP', 'kept WP-2: IN_PROGRESS'],
      ['WP', 'kept WP-4: dirty'],
      ['WP', 'removed - WP-3'],
      ['WP', 'removed WP-1'],
    ]);
    assert.equal(existsSync(join(main, '.claude', 'worktrees', 'WP-1')), false);
    assert.equal(branchExists(main, 'fix/wp-1'), false);
    assert.equal(existsSync(join(main, '.work-loop', 'state', 'notes', 'WP-3.md')), false);
    assert.equal(existsSync(join(main, '.claude', 'worktrees', 'WP-2')), true);
    assert.equal(existsSync(join(main, '.claude', 'worktrees', 'WP-4')), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: DONE 이어도 커밋 안 한 변경이 있는 워크트리는 서버에 묻지도 지우지도 않는다 (WP-1683)', async (t) => {
  const f = fixture(t);
  standardWp(f);
  const srv = await fakeServer(WP_STATES);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^WP\tkept WP-4: dirty$/m);
    const asked = srv.reqs.map((q) => q.url).sort();
    assert.deepEqual(asked, ['/api/v1/projects/WP/issues/1', '/api/v1/projects/WP/issues/2', '/api/v1/projects/WP/issues/3']);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 칸이 없는 프로젝트(repos 의 다른 저장소)의 끝난 이슈도 지운다 (WP-1683)', async (t) => {
  const f = fixture(t);
  f.repo('WP');
  const ops = f.repo('OPS');
  f.worktree(ops, 'OPS-7', 'fix/ops-7');
  const srv = await fakeServer({ 'OPS-7': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OPS', 'removed OPS-7']]);
    assert.equal(existsSync(join(ops, '.claude', 'worktrees', 'OPS-7')), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 더는 소속이 아닌 프로젝트(이슈 조회 403·404)의 워크트리는 남긴다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  f.worktree(old, 'OLD-1', 'fix/old-1');
  f.worktree(old, 'OLD-2', 'fix/old-2');
  const srv = await fakeServer({ 'OLD-1': 403, 'OLD-2': 404 });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['OLD', 'kept OLD-1: 상태 확인 실패(6)'],
      ['OLD', 'kept OLD-2: 상태 확인 실패(8)'],
    ]);
    assert.equal(existsSync(join(old, '.claude', 'worktrees', 'OLD-1')), true);
    assert.equal(existsSync(join(old, '.claude', 'worktrees', 'OLD-2')), true);
  } finally {
    srv.close();
  }
});

// WP-2398 --skip-active — 칸(work-loop)이 쥔 저장소는 감독 회차의 정리가 건드리지 않는다. 「칸이 도는가」는 loop-lock status 가 가르므로
// loop-lock 시험과 같이 가짜 ps 표(fake-ps)와 GW_PRUNE_PS_ONLY 로 살아 있는 실행기를 흉내 낸다.
const ACTIVE_KEY = '300-Wed_Oct_14_09_00_00_2026';

/** 가짜 ps 폴더를 PATH 앞에 둔 env 조각 — 표에는 살아 있는 실행기(pid 300) 한 줄만 있다. */
function fakePs(f) {
  const bin = join(f.root, 'bin');
  mkdirSync(bin);
  symlinkSync(join(here, 'fake-ps'), join(bin, 'ps'));
  const table = join(f.root, 'ps-table');
  writeFileSync(table, '300|1|Wed Oct 14 09:00:00 2026|node /opt/homebrew/bin/claude\n');
  return { PATH: `${bin}:${process.env.PATH}`, FAKE_PS_TABLE: table, GW_PRUNE_PS_ONLY: '1' };
}

/** MAIN 의 loop.lock 에 쥔 세션의 키를 쓴다. */
function holdLoopLock(main, key) {
  mkdirSync(join(main, '.work-loop', 'state'), { recursive: true });
  writeFileSync(join(main, '.work-loop', 'state', 'loop.lock'), key + '\n');
}

test('agent-sweep --skip-active: 살아 있는 칸이 쥔 저장소는 list 도 부르지 않고 건너뜀 한 줄만 낸다 (WP-2398)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  f.worktree(wp, 'WP-1', 'fix/wp-1');
  const ops = f.repo('OPS');
  f.worktree(ops, 'OPS-7', 'fix/ops-7');
  holdLoopLock(wp, ACTIVE_KEY);
  const srv = await fakeServer({ 'WP-1': 'DONE', 'OPS-7': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    // WP 는 칸이 돌아 건너뛰고, 칸이 없는 OPS 는 지금처럼 지운다.
    assert.deepEqual(lines(r.stdout), [
      ['OPS', 'removed OPS-7'],
      ['WP', 'skip 칸이 도는 저장소 — 건너뜀'],
    ]);
    assert.equal(existsSync(join(wp, '.claude', 'worktrees', 'WP-1')), true);
    assert.equal(branchExists(wp, 'fix/wp-1'), true);
    assert.deepEqual(srv.reqs.map((q) => q.url), ['/api/v1/projects/OPS/issues/7']); // WP 의 이슈는 묻지도 않았다
  } finally {
    srv.close();
  }
});

test('agent-sweep --skip-active: 잠금 확인(loop-lock status)이 실패하는 저장소는 칸이 쥐었는지 몰라 건너뛴다 (WP-3038 리뷰 후속)', async (t) => {
  const f = fixture(t);
  const ops = f.repo('OPS');
  f.worktree(ops, 'OPS-7', 'fix/ops-7');
  // 다른 저장소의 연결된 워크트리(.git 이 파일) — 저장소로는 세지만 main 폴더가 아니어서 loop-lock status 가 MAIN 거절로 exit 2.
  const src = mkdtempSync(join(tmpdir(), 'sweep-src-'));
  t.after(() => rmSync(src, { recursive: true, force: true }));
  spawnSync('git', ['-C', src, 'init', '-q']);
  spawnSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'i']);
  const plain = join(f.aiDir, 'repos', 'ZZ');
  spawnSync('git', ['-C', src, 'worktree', 'add', '-q', '--detach', plain]);
  writeFileSync(join(plain, 'keep.txt'), 'x');
  const srv = await fakeServer({ 'OPS-7': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['OPS', 'removed OPS-7'],
      ['ZZ', 'skip 잠금 확인 실패(2) — 건너뜀'],
    ]);
    assert.equal(existsSync(join(plain, 'keep.txt')), true); // 떠난 저장소 판정·폴더 지우기까지 가지 않았다
  } finally {
    srv.close();
  }
});

test('agent-sweep --skip-active: 칸이 없는(잠금 없음·죽은 pid) 저장소는 지금처럼 지운다 (WP-2398)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  f.worktree(wp, 'WP-1', 'fix/wp-1');
  const ops = f.repo('OPS');
  f.worktree(ops, 'OPS-7', 'fix/ops-7');
  holdLoopLock(ops, '999-Wed_Oct_14_09_00_00_2026'); // 죽은 pid — 넘겨받을 수 있는 잠금
  const srv = await fakeServer({ 'WP-1': 'DONE', 'OPS-7': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['OPS', 'removed OPS-7'],
      ['WP', 'removed WP-1'],
    ]);
    assert.equal(existsSync(join(wp, '.claude', 'worktrees', 'WP-1')), false);
    assert.equal(existsSync(join(ops, '.claude', 'worktrees', 'OPS-7')), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 옵션 없이는 칸이 쥔 저장소도 지금처럼 지운다 — 부팅 정리 그대로 (WP-2398)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  f.worktree(wp, 'WP-1', 'fix/wp-1');
  holdLoopLock(wp, ACTIVE_KEY);
  const srv = await fakeServer({ 'WP-1': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['WP', 'removed WP-1']]);
    assert.equal(existsSync(join(wp, '.claude', 'worktrees', 'WP-1')), false);
  } finally {
    srv.close();
  }
});

/** 프로세스 pid 의 세션 키 "<pid>-<시작 시각>" — gw-lib 의 gw_proc_key 와 같은 모양(UTC·C 로캘, 공백·콜론은 _)이다. */
function procKey(pid) {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, TZ: 'UTC0', LC_ALL: 'C' } });
  assert.equal(r.status, 0, r.stderr);
  return `${pid}-${r.stdout.trim().replace(/[ :]+/g, '_')}`;
}

test('agent-sweep: 한 저장소에서 remove 가 잠금 때문에 남기면 그 저장소의 나머지 이슈는 잠금을 다시 기다리지 않고 같은 줄로 남긴다 (WP-2398)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  const w1 = f.worktree(wp, 'WP-1', 'fix/wp-1');
  const w2 = f.worktree(wp, 'WP-2', 'fix/wp-2');
  // 저장소 잠금(state/sweep.lock)을 살아 있는 주인(sleep)이 쥔다 — worktree-sweep remove 는 기다리다 못 잡고 남긴다.
  const sleeper = spawn('sleep', ['60']);
  t.after(() => sleeper.kill());
  await new Promise((ok) => sleeper.once('spawn', ok));
  mkdirSync(join(wp, '.work-loop', 'state', 'sweep.lock'), { recursive: true });
  writeFileSync(join(wp, '.work-loop', 'state', 'sweep.lock', 'owner'), procKey(sleeper.pid) + '\n');
  const srv = await fakeServer({ 'WP-1': 'DONE', 'WP-2': 'DONE' });
  try {
    // 기다림 한 번은 25 × 0.1초(2.5초 이상) — remove 를 둘 다 불렀다면 5초가 넘는다.
    const t0 = Date.now();
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, GW_SWEEP_LOCK_TRIES: '40' });
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['WP', 'kept WP-1: 다른 정리가 도는 중'], // 경로는 lines() 가 마지막 폴더 이름으로 줄인다
      ['WP', 'kept WP-2: 다른 정리가 도는 중'],
    ]);
    assert.equal(existsSync(w1), true);
    assert.equal(existsSync(w2), true);
    assert.ok(elapsed >= 3800 && elapsed < 7000, `잠금 기다림은 한 번만 — ${elapsed}ms`);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 알 수 없는 옵션·인자 수 오류는 사용법 + exit 2 (WP-2398)', async (t) => {
  const f = fixture(t);
  for (const args of [['--bogus', f.aiDir], ['--skip-active'], ['--skip-active', f.aiDir, 'x'], [f.aiDir, '--skip-active']]) {
    const r = await runAsync(f, 'agent-sweep', args, { GENIA_WORKS_API_URL: DOWN });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /사용법: agent-sweep/);
    assert.equal(r.stdout, '');
  }
});

test('agent-sweep: 서버에 닿지 못하면 아무것도 지우지 않고, 첫 실패 뒤로는 묻지 않는다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const main = standardWp(f);
  const ops = f.repo('OPS');
  f.worktree(ops, 'OPS-7', 'fix/ops-7');
  const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    ['OPS', 'kept OPS-7: 서버에 닿지 못함'],
    ['WP', 'kept WP-1: 서버에 닿지 못함'],
    ['WP', 'kept WP-2: 서버에 닿지 못함'],
    ['WP', 'kept WP-3: 서버에 닿지 못함'],
    ['WP', 'kept WP-4: dirty'],
  ]);
  // 실패는 처음 한 번만 표준 오류로 알린다(그 뒤로는 묻지 않는다).
  assert.equal((r.stderr.match(/gw-issue-status: 서버에 닿지 못했습니다/g) ?? []).length, 1, r.stderr);
  assert.equal(existsSync(join(main, '.claude', 'worktrees', 'WP-1')), true);
  assert.equal(existsSync(join(main, '.work-loop', 'state', 'notes', 'WP-3.md')), true);
  assert.equal(existsSync(join(ops, '.claude', 'worktrees', 'OPS-7')), true);
});

test('agent-sweep: main 에 들어간 기차 워크트리는 서버에 묻지 않고 지운다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const main = f.repo('WP');
  const w = f.worktree(main, 'integ-kodi-1', 'integ/kodi-1');
  writeFileSync(join(w, 'a.txt'), 'a');
  f.git(w, 'add', 'a.txt');
  f.git(w, 'commit', '-qm', 'feat: a (WP-9)');
  f.git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-9', 'integ/kodi-1');
  f.git(main, 'push', '-q', 'origin', 'main');
  const srv = await fakeServer({});
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['WP', 'removed integ-kodi-1']]);
    assert.equal(existsSync(w), false);
    assert.deepEqual(srv.reqs, []);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 키 형식이 아닌 폴더·git 이 아닌 폴더는 건너뛰고, AI 폴더가 아니면 사용법 오류 (WP-1683)', async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.aiDir, 'repos', 'bad name'));
  mkdirSync(join(f.aiDir, 'repos', 'NOGIT'));
  writeFileSync(join(f.aiDir, 'repos', 'FILE'), 'x');
  const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal((await runAsync(f, 'agent-sweep', [], {})).status, 2);
  assert.equal((await runAsync(f, 'agent-sweep', [join(f.root, 'none')], {})).status, 2);
  // repos 가 없는 AI 폴더는 할 일이 없을 뿐이다.
  mkdirSync(join(f.root, 'agents', 'empty'));
  const e = await runAsync(f, 'agent-sweep', [join(f.root, 'agents', 'empty')], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(e.status, 0, e.stderr);
  assert.equal(e.stdout, '');
});

test('agent-sweep: 저장소를 받지 못하면(fetch 실패) 그 저장소는 건너뛰었다고 한 줄 남긴다 (WP-1683)', async (t) => {
  const f = fixture(t);
  const main = standardWp(f);
  f.git(main, 'remote', 'set-url', 'origin', join(f.root, 'gone.git'));
  const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'WP\tskip fetch-failed\n');
});

// ---------------------------------------------------------------- WP-2706 떠난 저장소

test('agent-sweep: 소속 목록에 없는 저장소(떠난 저장소)는 이슈 상태를 묻지 않고 ok·notes-only 를 지운다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  const old = f.repo('OLD');
  f.worktree(wp, 'WP-1', 'feat/wp-1');
  f.worktree(old, 'OLD-1', 'feat/old-1');
  f.worktree(old, 'OLD-2', 'feat/old-2');
  const w3 = f.worktree(old, 'OLD-3', 'feat/old-3');
  writeFileSync(join(w3, 'dirty.txt'), 'x');
  const srv = await fakeServer({ 'WP-1': 'DONE', 'OLD-1': 403, 'OLD-2': 404 }, ['WP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    // OLD-3 이 남았으니 폴더도 남는다 — 폴더 지우기는 아래 별도 테스트가 본다.
    assert.deepEqual(lines(r.stdout), [
      ['OLD', 'kept OLD-3: dirty'],
      ['OLD', 'kept repo: 남긴 후보 1개'],
      ['OLD', 'removed OLD-1'],
      ['OLD', 'removed OLD-2'],
      ['WP', 'removed WP-1'],
    ]);
    assert.deepEqual(srv.reqs.map((q) => q.url), ['/api/v1/projects/WP/issues/1']);
    // AI 키 확인(맡는 프로젝트)과 소속 목록을 시작에 한 번씩만 묻는다.
    assert.deepEqual(srv.projReqs.map((q) => q.url), ['/api/v1/agent-runtime/me/projects', '/api/v1/projects?page=0&size=100']);
    assert.equal(existsSync(join(old, '.claude', 'worktrees', 'OLD-1')), false);
    assert.equal(existsSync(join(old, '.claude', 'worktrees', 'OLD-2')), false);
    assert.equal(existsSync(w3), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 저장소 연결만 끊긴(소속은 그대로인) 프로젝트는 떠난 저장소로 보지 않고 이슈 상태대로 하며 폴더를 지우지 않는다 (WP-2706 리뷰 후속)', async (t) => {
  const f = fixture(t);
  const cut = f.repo('CUT');
  const w1 = f.worktree(cut, 'CUT-1', 'feat/cut-1');
  const w2 = f.worktree(cut, 'CUT-2', 'feat/cut-2');
  // CUT 은 멤버지만 맡는 프로젝트(연결 저장소 있음) 목록에는 없다.
  const srv = await fakeServer({ 'CUT-1': 'DONE', 'CUT-2': 'IN_PROGRESS' }, ['CUT', 'OTHER'], ['OTHER']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['CUT', 'kept CUT-2: IN_PROGRESS'],
      ['CUT', 'removed CUT-1'],
    ]);
    assert.deepEqual(srv.reqs.map((q) => q.url), ['/api/v1/projects/CUT/issues/1', '/api/v1/projects/CUT/issues/2']);
    assert.equal(existsSync(w1), false);
    assert.equal(existsSync(w2), true);
    assert.equal(existsSync(cut), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: AI 키가 아니면(맡는 프로젝트 조회 403) 그 키의 소속으로 떠난 저장소를 가리지 않는다 (WP-2706 리뷰 후속)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const w1 = f.worktree(old, 'OLD-1', 'feat/old-1');
  // GET /projects 는 사람 키로도 되지만(소속 WP 만), /agent-runtime/me/projects 는 403.
  const srv = await fakeServer({ 'OLD-1': 403 }, ['WP'], 403);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept OLD-1: 상태 확인 실패(6)']]);
    assert.match(r.stderr, /AI 키 확인/);
    assert.equal(existsSync(w1), true);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 소속 목록이 비어 있으면(종료 0) 서버 착오일 수 있어 떠난 저장소로 보지 않고 지금처럼 남긴다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  f.worktree(old, 'OLD-1', 'feat/old-1');
  const srv = await fakeServer({ 'OLD-1': 403 }, []);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept OLD-1: 상태 확인 실패(6)']]);
    assert.match(r.stderr, /소속 프로젝트 목록이 비어/);
    assert.equal(existsSync(join(old, '.claude', 'worktrees', 'OLD-1')), true);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 소속 목록 조회가 실패하면(옛 서버 404·서버 불통) 지금처럼 403·404 이슈를 남긴다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const w1 = f.worktree(old, 'OLD-1', 'feat/old-1');
  const w2 = f.worktree(old, 'OLD-2', 'feat/old-2');
  const srv = await fakeServer({ 'OLD-1': 403, 'OLD-2': 404 });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [
      ['OLD', 'kept OLD-1: 상태 확인 실패(6)'],
      ['OLD', 'kept OLD-2: 상태 확인 실패(8)'],
    ]);
    assert.equal(existsSync(w1), true);
    assert.equal(existsSync(w2), true);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
  const d = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: DOWN });
  assert.equal(d.status, 0, d.stderr);
  assert.deepEqual(lines(d.stdout), [
    ['OLD', 'kept OLD-1: 서버에 닿지 못함'],
    ['OLD', 'kept OLD-2: 서버에 닿지 못함'],
  ]);
  assert.equal(existsSync(w1), true);
  assert.equal(existsSync(w2), true);
  assert.equal(existsSync(old), true);
});

test('agent-sweep: 소속된 저장소의 403·404 이슈는 지금처럼 남긴다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const w1 = f.worktree(old, 'OLD-1', 'feat/old-1');
  const srv = await fakeServer({ 'OLD-1': 403 }, ['OLD']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept OLD-1: 상태 확인 실패(6)']]);
    assert.equal(existsSync(w1), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep --skip-active: 떠난 저장소라도 칸이 쥐고 있으면 건너뜀 한 줄만 낸다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const w1 = f.worktree(old, 'OLD-1', 'feat/old-1');
  holdLoopLock(old, ACTIVE_KEY);
  const srv = await fakeServer({ 'OLD-1': 403 }, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'skip 칸이 도는 저장소 — 건너뜀']]);
    assert.equal(existsSync(w1), true);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

// 떠난 저장소의 repos/<키> 폴더 — 정리 뒤 아무것도 남지 않았을 때만 지운다.
test('agent-sweep: 떠난 저장소가 다 비면 repos/<키> 폴더를 지우고 removed repo 를 낸다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  f.worktree(old, 'OLD-1', 'feat/old-1');
  // 원격에도 있는 로컬 브랜치는 「올리지 않은 커밋」이 아니다.
  f.git(old, 'branch', 'keep/pushed');
  f.git(old, 'push', '-q', 'origin', 'keep/pushed');
  const srv = await fakeServer({ 'OLD-1': 403 }, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'removed OLD-1'], ['OLD', 'removed repo']]);
    assert.equal(existsSync(old), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 떠난 저장소에 남은 것이 있으면 폴더를 두고 kept repo 이유를 낸다 (WP-2706)', async (t) => {
  const f = fixture(t);
  // OLDA: 정리 못 하는(dirty) 워크트리가 남음.
  const a = f.repo('OLDA');
  writeFileSync(join(f.worktree(a, 'OLDA-1', 'feat/a-1'), 'dirty.txt'), 'x');
  // OLDB: MAIN 에 추적 안 된(무시 안 됨) 새 파일.
  const b = f.repo('OLDB');
  writeFileSync(join(b, 'new.txt'), 'x');
  // OLDC: 원격에 없는 로컬 브랜치 커밋.
  const c = f.repo('OLDC');
  f.git(c, 'checkout', '-q', '-b', 'local/only');
  writeFileSync(join(c, 'c.txt'), 'x');
  f.git(c, 'add', 'c.txt');
  f.git(c, 'commit', '-qm', 'local');
  f.git(c, 'checkout', '-q', 'main');
  // OLDD: stash 하나(이 임시 저장소 안에서만 만든다).
  const d = f.repo('OLDD');
  writeFileSync(join(d, '.gitignore'), 'changed\n');
  f.git(d, 'add', '.gitignore');
  f.git(d, 'stash', 'push', '-q', '-m', 'wp2706');
  // OLDE: 살아 있는 칸(loop.lock) — 옵션 없이 실행.
  const e = f.repo('OLDE');
  holdLoopLock(e, ACTIVE_KEY);
  // OLDF: 후보가 아닌 워크트리(사람이 .claude/worktrees 밖에 만든 것)가 남음.
  const g = f.repo('OLDF');
  f.git(g, 'worktree', 'add', '-q', join(f.root, 'human-wt'), '-b', 'human/x', 'origin/main');
  const srv = await fakeServer({ 'OLDA-1': 403 }, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    const repoLines = lines(r.stdout).filter(([, rest]) => rest.includes('repo'));
    assert.deepEqual(repoLines, [
      ['OLDA', 'kept repo: 남긴 후보 1개'],
      ['OLDB', 'kept repo: 커밋 안 한 변경'],
      ['OLDC', 'kept repo: 올리지 않은 커밋'],
      ['OLDD', 'kept repo: stash 있음'],
      ['OLDE', 'kept repo: 칸이 도는 중'],
      ['OLDF', 'kept repo: 워크트리 1개 남음'],
    ]);
    for (const m of [a, b, c, d, e, g]) assert.equal(existsSync(m), true);
    // 칸이 도는 OLDE 는 띄우기 잠금을 잡았다가 풀고 남긴다(잡은 채 두지 않는다).
    assert.equal(existsSync(join(f.aiDir, 'state', 'launch-OLDE.lock')), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 떠난 저장소의 list 가 실패하면 폴더를 지우지 않는다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  f.worktree(old, 'OLD-1', 'feat/old-1');
  f.git(old, 'remote', 'set-url', 'origin', join(f.root, 'gone.git'));
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept repo: list 실패'], ['OLD', 'skip fetch-failed']]);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 떠난 저장소의 원격을 다시 받지 못하면(후보가 없어 list 는 성공) 폴더를 지우지 않는다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  // 후보 워크트리가 없으면 list 는 fetch 하지 않아 성공한다 — 지우기 전 fetch --prune 이 실패해야 한다.
  f.git(old, 'remote', 'set-url', 'origin', join(f.root, 'gone.git'));
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept repo: 원격 확인 실패']]);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 떠난 저장소에 notes-only 줄이 남으면(지우기가 kept 를 냄) 폴더를 지우지 않는다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  // notes 만 있고 워크트리는 없는데, 같은 이슈의 로컬 브랜치에 올리지 않은 커밋이 있다 — remove 가 kept 로 남긴다.
  f.notes(old, 'OLD-1');
  f.git(old, 'checkout', '-q', '-b', 'feat/old-1');
  writeFileSync(join(old, 'x.txt'), 'x');
  f.git(old, 'add', 'x.txt');
  f.git(old, 'commit', '-qm', 'local');
  f.git(old, 'checkout', '-q', 'main');
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    const l = lines(r.stdout);
    assert.ok(l.some(([, rest]) => rest.startsWith('kept ') && rest.includes('OLD-1')), r.stdout);
    assert.ok(l.some(([, rest]) => rest === 'kept repo: 남긴 후보 1개'), r.stdout);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

/** 이 테스트 프로세스가 쥔 것처럼 띄우기 잠금(agent-project 와 같은 경로·형식)을 만든다. */
function holdLaunchLock(f, key) {
  const lock = join(f.aiDir, 'state', `launch-${key}.lock`);
  mkdirSync(lock, { recursive: true });
  // gw_lstart 와 같은 모양 — UTC·C 로캘의 시작 시각에서 공백·콜론을 _ 로 바꾼다.
  const ls = spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC0', LC_ALL: 'C' } })
    .stdout.trim().replace(/[ :]+/g, '_');
  writeFileSync(join(lock, 'owner'), `${process.pid}-${ls}\n`);
  return lock;
}

test('agent-sweep: 칸을 띄우는 중(launch 잠금이 잡힘)이면 떠난 저장소 폴더를 지우지 않는다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const lock = holdLaunchLock(f, 'OLD');
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept repo: 칸을 띄우는 중']]);
    assert.equal(existsSync(old), true);
    // 남의 잠금은 건드리지 않는다.
    assert.equal(existsSync(lock), true);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 그 키의 tmux 칸이 떠 있으면(loop.lock 을 잡기 전) 떠난 저장소 폴더를 지우지 않고 띄우기 잠금은 푼다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  // 가짜 tmux — list-panes 에 그 키의 칸 하나를 낸다.
  const fakeTmux = join(f.aiDir, 'fake-tmux');
  writeFileSync(fakeTmux, '#!/bin/sh\ncase "$1" in list-panes) echo OLD ;; esac\nexit 0\n');
  chmodSync(fakeTmux, 0o755);
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, GW_TMUX: fakeTmux });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept repo: 칸이 도는 중']]);
    assert.equal(existsSync(old), true);
    assert.equal(existsSync(join(f.aiDir, 'state', 'launch-OLD.lock')), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: 지우고 나면 띄우기 잠금을 풀고, 남은 .<키>.trash.* 폴더는 시작에 치운다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  const leftover = join(f.aiDir, 'repos', '.GONE.trash.123');
  mkdirSync(join(leftover, 'sub'), { recursive: true });
  writeFileSync(join(leftover, 'sub', 'f'), 'x');
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'removed repo']]);
    assert.equal(existsSync(old), false);
    assert.equal(existsSync(leftover), false);
    // 옮겨 지운 쓰레기 폴더(mktemp -d 로 만든 .OLD.trash.*)도 남지 않는다.
    assert.deepEqual(readdirSync(join(f.aiDir, 'repos')).filter((n) => n.startsWith('.OLD.trash.')), []);
    assert.equal(existsSync(join(f.aiDir, 'state', 'launch-OLD.lock')), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep: MAIN 이 분리된 HEAD 에 올리지 않은 커밋을 두면 지우지 않는다 (WP-2706)', async (t) => {
  const f = fixture(t);
  const old = f.repo('OLD');
  f.git(old, 'checkout', '-q', '--detach');
  writeFileSync(join(old, 'd.txt'), 'x');
  f.git(old, 'add', 'd.txt');
  f.git(old, 'commit', '-qm', 'detached');
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['OLD', 'kept repo: 올리지 않은 커밋']]);
    assert.equal(existsSync(old), true);
  } finally {
    srv.close();
  }
});

// WP-2707 — agent-sweep 이 list 전에 저장소의 .git/info/exclude 에 로컬 설계 폴더 두 줄을 넣어, 그 폴더의 새 파일은 dirty 로 세지 않는다.
test('agent-sweep 은 저장소의 info/exclude 에 두 줄을 넣고 새 설계 파일만 있는 끝난 이슈 워크트리를 지운다 (WP-2707)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  const wt = f.worktree(wp, 'WP-1', 'fix/wp-1');
  mkdirSync(join(wt, 'docs', 'superpowers', 'plans'), { recursive: true });
  writeFileSync(join(wt, 'docs', 'superpowers', 'plans', 'x.md'), 'plan');
  mkdirSync(join(wt, '.superpowers', 'sdd'), { recursive: true });
  writeFileSync(join(wt, '.superpowers', 'sdd', 'p.md'), 'p');
  const srv = await fakeServer({ 'WP-1': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['WP', 'removed WP-1']]);
    assert.equal(existsSync(wt), false);
    const ex = readFileSync(join(wp, '.git', 'info', 'exclude'), 'utf8').split('\n');
    assert.equal(ex.filter((l) => l === 'docs/superpowers/').length, 1);
    assert.equal(ex.filter((l) => l === '.superpowers/').length, 1);
  } finally {
    srv.close();
  }
});

test('agent-sweep 은 이미 추적된 설계 파일을 고친 워크트리를 dirty 로 남긴다 (WP-2707)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  mkdirSync(join(wp, 'docs', 'superpowers'), { recursive: true });
  writeFileSync(join(wp, 'docs', 'superpowers', 'spec.md'), 'v1');
  f.git(wp, 'add', '-f', 'docs/superpowers/spec.md');
  f.git(wp, 'commit', '-qm', 'spec');
  f.git(wp, 'push', '-q', 'origin', 'main');
  const wt = f.worktree(wp, 'WP-1', 'fix/wp-1');
  writeFileSync(join(wt, 'docs', 'superpowers', 'spec.md'), 'v2');
  const srv = await fakeServer({ 'WP-1': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(wt), true);
    assert.match(r.stdout, /dirty/);
  } finally {
    srv.close();
  }
});

test('agent-sweep --skip-active 는 칸이 도는 저장소의 exclude 를 건드리지 않는다 (WP-2707)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  f.worktree(wp, 'WP-1', 'fix/wp-1');
  holdLoopLock(wp, ACTIVE_KEY);
  const srv = await fakeServer({ 'WP-1': 'DONE' });
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout), [['WP', 'skip 칸이 도는 저장소 — 건너뜀']]);
    const exPath = join(wp, '.git', 'info', 'exclude');
    const ex = existsSync(exPath) ? readFileSync(exPath, 'utf8') : '';
    assert.equal(ex.includes('docs/superpowers/'), false);
    assert.equal(ex.includes('.superpowers/'), false);
  } finally {
    srv.close();
  }
});

test('agent-sweep 은 exclude 에 두 줄이 이미 있는 떠난 저장소라도 MAIN 의 무시된 설계 파일이 있으면 폴더를 남긴다 (WP-2707 리뷰)', async (t) => {
  const f = fixture(t);
  // agent-project repo·sync 를 거친 저장소처럼 exclude 에 두 줄을 미리 넣는다.
  const withLines = (m) => {
    mkdirSync(join(m, '.git', 'info'), { recursive: true });
    writeFileSync(join(m, '.git', 'info', 'exclude'), 'docs/superpowers/\n.superpowers/\n');
  };
  const a = f.repo('OLDA');
  withLines(a);
  mkdirSync(join(a, 'docs', 'superpowers', 'plans'), { recursive: true });
  writeFileSync(join(a, 'docs', 'superpowers', 'plans', 'p.md'), 'plan');
  // OLDB: 하위 폴더의 .superpowers/ — exclude 의 `.superpowers/` 는 어느 깊이든 무시한다.
  const b = f.repo('OLDB');
  withLines(b);
  mkdirSync(join(b, 'apps', 'web', '.superpowers', 'sdd'), { recursive: true });
  writeFileSync(join(b, 'apps', 'web', '.superpowers', 'sdd', 'progress.md'), 'ledger');
  const c = f.repo('OLDC');
  withLines(c);
  const srv = await fakeServer({}, ['KEEP']);
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout).filter(([, rest]) => rest.includes('repo')), [
      ['OLDA', 'kept repo: 커밋 안 한 변경'],
      ['OLDB', 'kept repo: 커밋 안 한 변경'],
      ['OLDC', 'removed repo'],
    ]);
    assert.equal(existsSync(join(a, 'docs', 'superpowers', 'plans', 'p.md')), true);
    assert.equal(existsSync(join(b, 'apps', 'web', '.superpowers', 'sdd', 'progress.md')), true);
    assert.equal(existsSync(c), false);
  } finally {
    srv.close();
  }
});

/** 힙 덤프 파일 하나 — 경로(저장소 기준)에 두고 mtime 을 hoursAgo 시간 전으로 맞춘다(WP-3080). */
function dump(main, rel, hoursAgo) {
  const p = join(main, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, 'hprof');
  const when = new Date(Date.now() - hoursAgo * 3600 * 1000);
  utimesSync(p, when, when);
  return p;
}

test('오래된 힙 덤프는 덤프 자리에서 지우고 새 덤프·저장소 자료는 남긴다 (WP-3080)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  const old1 = dump(wp, '.work-loop/state/jobs/old.hprof', 25);
  const old2 = dump(wp, '.claude/worktrees/x/apps/workplace-api/build/heapdumps/old2.hprof', 25);
  const fresh = dump(wp, '.work-loop/state/jobs/new.hprof', 0);
  const mod = dump(wp, 'node_modules/pkg/old3.hprof', 25);
  const pid = dump(wp, 'apps/workplace-api/java_pid42.hprof', 25);
  const fixtureDump = dump(wp, 'src/test/resources/sample.hprof', 25);
  const srv = await fakeServer({});
  try {
    const r = await runAsync(f, 'agent-sweep', [f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(old1), false);
    assert.equal(existsSync(old2), false);
    assert.equal(existsSync(fresh), true);
    assert.equal(existsSync(mod), true);
    assert.equal(existsSync(pid), false);
    assert.equal(existsSync(fixtureDump), true);
    assert.match(r.stdout, /^WP\tremoved heapdump apps\/workplace-api\/java_pid42\.hprof$/m);
    assert.match(r.stdout, /^WP\tremoved heapdump \.work-loop\/state\/jobs\/old\.hprof$/m);
    assert.match(r.stdout, /^WP\tremoved heapdump \.claude\/worktrees\/x\/apps\/workplace-api\/build\/heapdumps\/old2\.hprof$/m);
  } finally {
    srv.close();
  }
});

test('칸이 도는 저장소(--skip-active)도 오래된 힙 덤프는 지운다 (WP-3080)', async (t) => {
  const f = fixture(t);
  const wp = f.repo('WP');
  holdLoopLock(wp, ACTIVE_KEY);
  const old = dump(wp, '.work-loop/state/jobs/old.hprof', 25);
  const srv = await fakeServer({});
  try {
    const r = await runAsync(f, 'agent-sweep', ['--skip-active', f.aiDir], { GENIA_WORKS_API_URL: srv.url, ...fakePs(f) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(old), false);
    assert.match(r.stdout, /^WP\tskip 칸이 도는 저장소 — 건너뜀$/m);
    assert.match(r.stdout, /^WP\tremoved heapdump \.work-loop\/state\/jobs\/old\.hprof$/m);
  } finally {
    srv.close();
  }
});
