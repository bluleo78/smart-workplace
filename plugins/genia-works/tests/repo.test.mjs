// gw-repo 테스트(WP-1276) — 가짜 gh·glab 로 호스트 종류 판정, GitHub 은 지금까지와 같은 gh 명령, GitLab 은 같은 뜻의 REST 호출과
// 공통 JSON 모양을 확인한다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'scripts', 'gw-repo');
let root, bin, repo, log, replies, runDir;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gw-repo-'));
  bin = join(root, 'bin');
  mkdirSync(bin);
  chmodSync(join(here, 'fake-cli'), 0o755);
  for (const n of ['gh', 'glab']) symlinkSync(join(here, 'fake-cli'), join(bin, n));
  repo = join(root, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['init', '-q'], { cwd: repo });
  log = join(root, 'log');
  writeFileSync(log, '');
  replies = join(root, 'replies.json');
  writeFileSync(replies, '{}');
  runDir = join(root, 'run');
  mkdirSync(runDir);
});

function origin(url) {
  spawnSync('git', ['remote', 'add', 'origin', url], { cwd: repo });
}
function reply(map) {
  writeFileSync(replies, JSON.stringify(map));
}
function run(args, { path = `${bin}:${process.env.PATH}`, env = {} } = {}) {
  return spawnSync(script, args, {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: path, HOME: root, GENIA_RUN_DIR: runDir, FAKE_CLI_LOG: log, FAKE_CLI_REPLIES: replies, TMPDIR: root, ...env },
  });
}
function calls() {
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('kind: github 주소는 github, 그 밖의 호스트는 gitlab, git config 가 먼저, Pod 토큰 폴더가 이름 짐작보다 먼저', () => {
  origin('git@github.com:a/wp.git');
  assert.equal(run(['kind']).stdout.trim(), 'github');
  spawnSync('git', ['remote', 'set-url', 'origin', 'https://gitlab.iacloud.kr/t/ttp.git'], { cwd: repo });
  assert.equal(run(['kind']).stdout.trim(), 'gitlab');
  // 이름에 github 가 없는 GitHub Enterprise — Pod 이면 토큰 폴더가 알려 준다.
  spawnSync('git', ['remote', 'set-url', 'origin', 'https://code.example.com/a/b'], { cwd: repo });
  mkdirSync(join(runDir, 'repo-tokens', 'github'), { recursive: true });
  writeFileSync(join(runDir, 'repo-tokens', 'github', 'code.example.com'), 't');
  assert.equal(run(['kind']).stdout.trim(), 'github');
  spawnSync('git', ['config', 'genia-works.repoKind', 'gitlab'], { cwd: repo });
  assert.equal(run(['kind']).stdout.trim(), 'gitlab');
});

test('origin 이 없거나 이상한 주소면 종료 2', () => {
  assert.equal(run(['kind']).status, 2);
  origin('https://github.com/a/b;rm -rf');
  assert.equal(run(['kind']).status, 2);
});

test('GitHub pr-list: 지금까지의 gh 명령 그대로, 검사·충돌·리뷰를 공통 모양으로', () => {
  origin('https://github.com/a/wp.git');
  reply({
    'gh pr list': {
      out: [
        {
          number: 12, title: 'WP-1 x', body: '개발: ai', url: 'https://github.com/a/wp/pull/12', headRefName: 'WP-1', headRefOid: 'abc',
          state: 'OPEN', mergeable: 'CONFLICTING', reviewDecision: '', mergeCommit: null,
          statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }],
        },
        {
          number: 13, title: 'WP-2 y', body: '', url: 'u', headRefName: 'WP-2', headRefOid: 'def', state: 'OPEN', mergeable: 'MERGEABLE',
          reviewDecision: 'CHANGES_REQUESTED', mergeCommit: null,
          statusCheckRollup: [{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }, { __typename: 'StatusContext', state: 'SUCCESS' }],
        },
        { number: 14, title: 'z', body: '', url: 'u', headRefName: 'b', headRefOid: 'g', state: 'OPEN', mergeable: 'UNKNOWN', reviewDecision: 'APPROVED', mergeCommit: null, statusCheckRollup: [] },
      ],
    },
  });
  const r = run(['pr-list']);
  assert.equal(r.status, 0, r.stderr);
  const prs = JSON.parse(r.stdout);
  assert.deepEqual(prs.map((p) => [p.number, p.mergeable, p.checks, p.reviewDecision]), [
    [12, 'CONFLICTING', 'FAIL', null],
    [13, 'MERGEABLE', 'PENDING', 'CHANGES_REQUESTED'],
    [14, 'UNKNOWN', 'NONE', 'APPROVED'],
  ]);
  assert.equal(prs[0].body, '개발: ai');
  const [c] = calls();
  assert.equal(c.name, 'gh');
  assert.deepEqual(c.args.slice(0, 4), ['pr', 'list', '--state', 'open']);
});

test('GitHub pr-list --all --search: 이슈 키를 제목·본문에서 찾는다', () => {
  origin('https://github.com/a/wp.git');
  reply({ 'gh pr list': { out: [] } });
  assert.equal(run(['pr-list', '--all', '--search', 'WP-7']).stdout.trim(), '[]');
  const [c] = calls();
  assert.deepEqual(c.args.slice(0, 6), ['pr', 'list', '--state', 'all', '--search', 'WP-7 in:title,body']);
});

test('GitHub pr-create·review·merge: gh 명령과 인자(머지는 --merge --match-head-commit)', () => {
  origin('https://github.com/a/wp.git');
  const body = join(root, 'body.md');
  writeFileSync(body, '개발: ai\n');
  reply({ 'gh pr create': { out: 'https://github.com/a/wp/pull/31\n' } });
  assert.deepEqual(JSON.parse(run(['pr-create', '--head', 'WP-1', '--title', 'WP-1 제목', '--body-file', body]).stdout), {
    number: 31,
    url: 'https://github.com/a/wp/pull/31',
  });
  assert.equal(run(['pr-review', '31', '--approve']).status, 0);
  assert.equal(run(['pr-review', '31', '--request-changes', '--body-file', body]).status, 0);
  assert.equal(run(['pr-merge', '31', '--sha', 'abc', '--subject', 'merge: WP-1 제목']).status, 0);
  assert.deepEqual(
    calls().map((c) => c.args),
    [
      ['pr', 'create', '--base', 'main', '--head', 'WP-1', '--title', 'WP-1 제목', '--body-file', body],
      ['pr', 'review', '31', '--approve'],
      ['pr', 'review', '31', '--request-changes', '--body-file', body],
      ['pr', 'merge', '31', '--merge', '--match-head-commit', 'abc', '--subject', 'merge: WP-1 제목'],
    ],
  );
});

test('pr-merge: 리뷰한 HEAD 없이는 머지하지 않는다(사용법 오류)', () => {
  origin('https://github.com/a/wp.git');
  assert.equal(run(['pr-merge', '31', '--subject', 'x']).status, 2);
  assert.equal(calls().length, 0);
});

const mr = (over = {}) => ({
  iid: 5, title: 'TTP-1 x', description: '개발: ai', web_url: 'https://gitlab.iacloud.kr/t/ttp/-/merge_requests/5', source_branch: 'TTP-1', sha: 'abc',
  state: 'opened', has_conflicts: false, detailed_merge_status: 'mergeable', head_pipeline: { status: 'failed' }, merge_commit_sha: null, ...over,
});

test('GitLab pr-view: MR·승인·리뷰어를 공통 모양으로, 경로는 %2F, 통계 끔', () => {
  origin('https://gitlab.iacloud.kr/t/sub/ttp.git');
  reply({
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fsub%2Fttp/merge_requests/5/approvals': { out: { approved_by: [] } },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fsub%2Fttp/merge_requests/5/reviewers': { out: [{ state: 'requested_changes' }] },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fsub%2Fttp/merge_requests/5': { out: mr({ has_conflicts: true }) },
  });
  const r = run(['pr-view', '5']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    number: 5, title: 'TTP-1 x', body: '개발: ai', url: 'https://gitlab.iacloud.kr/t/ttp/-/merge_requests/5', headRefName: 'TTP-1', headRefOid: 'abc',
    state: 'OPEN', mergeable: 'CONFLICTING', checks: 'FAIL', reviewDecision: 'CHANGES_REQUESTED', mergeCommit: null,
  });
  for (const c of calls()) {
    assert.equal(c.name, 'glab');
    assert.equal(c.telemetry, 'false');
    assert.equal(c.checkUpdate, 'false');
  }
});

test('GitLab pr-list: 열린 MR 만 단건으로 다시 보고, 머지된 것은 목록 값으로', () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  reply({
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests?': {
      out: [mr(), mr({ iid: 6, state: 'merged', merge_commit_sha: 'm1', head_pipeline: undefined })],
    },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/5/approvals': { out: { approved_by: [{ user: { username: 'lead' } }] } },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/5/reviewers': { out: [] },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/5': { out: mr({ head_pipeline: { status: 'running' } }) },
  });
  const r = run(['pr-list', '--all', '--search', 'TTP-1']);
  assert.equal(r.status, 0, r.stderr);
  const prs = JSON.parse(r.stdout);
  assert.deepEqual(prs.map((p) => [p.number, p.state, p.checks, p.reviewDecision, p.mergeCommit]), [
    [5, 'OPEN', 'PENDING', 'APPROVED', null],
    [6, 'MERGED', 'NONE', null, 'm1'],
  ]);
  assert.match(calls()[0].args[3], /state=all&per_page=100&search=TTP-1&in=title,description$/);
  assert.equal(calls().filter((c) => c.args[3].includes('/6')).length, 0);
});

// 열린 MR n건 + 단건 응답을 꾸린다(WP-2374 병렬 조회 시험용).
function openMrs(n, extra = {}) {
  const base = 'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests';
  const map = { [base + '?']: { out: Array.from({ length: n }, (_, i) => mr({ iid: i + 1 })) } };
  for (let i = 1; i <= n; i++) {
    map[`${base}/${i}/approvals`] = { out: { approved_by: [] } };
    map[`${base}/${i}/reviewers`] = { out: [] };
    map[`${base}/${i}`] = { out: mr({ iid: i }) };
  }
  return { ...map, ...extra };
}

test('GitLab pr-list: 열린 MR 7건을 동시에 조회한다 — 목록 순서 그대로, 순차(6.3초)보다 충분히 빠르다', () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  reply(openMrs(7));
  const t0 = Date.now();
  const r = run(['pr-list'], { env: { FAKE_CLI_DELAY: '300' } });
  const ms = Date.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).map((p) => p.number), [1, 2, 3, 4, 5, 6, 7]);
  assert.ok(ms < 5000, `병렬이면 5초 안이어야 한다(순차면 약 6.3초): ${ms}ms`);
});

test('GitLab pr-list: 한 MR 의 단건 조회가 실패하면 비0 로 끝난다', () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  // 열쇠는 가장 긴 것이 이기므로 「…/3」 은 단건에만, 승인·리뷰어(…/3/…)는 각자의 열쇠에 맞는다.
  reply(openMrs(7, { 'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/3': { code: 1, err: 'glab: 500' } }));
  const r = run(['pr-list']);
  assert.notEqual(r.status, 0);
});

// 비동기(spawn) 시험용 환경 — run() 과 같은 기본값에 덧붙인다.
function childEnv(extra) {
  return { PATH: `${bin}:${process.env.PATH}`, HOME: root, GENIA_RUN_DIR: runDir, FAKE_CLI_LOG: log, FAKE_CLI_REPLIES: replies, TMPDIR: root, ...extra };
}
// root 아래에 gw-repo 가 만든 임시 폴더(gw-repo.XXXXXX)가 남았는지.
function leftoverTmp() {
  return readdirSync(root).filter((n) => n.startsWith('gw-repo.'));
}
// 가짜 CLI 가 적어 둔 pid 중 아직 살아 있는 것.
function alivePids(file) {
  const pids = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number);
  return pids.filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

test('GitLab pr-list: 한 MR 단건이 즉시 실패해도 같은 묶음의 나머지가 끝난 뒤 나간다 — 임시 폴더·가짜 glab 이 남지 않는다', async () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  const pidsFile = join(root, 'fake-pids');
  writeFileSync(pidsFile, '');
  // 묶음의 첫 번째(1번) 단건만 즉시 실패(delay 0), 나머지는 환경의 지연(1.5초)대로 느리다.
  reply(openMrs(7, {
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/1': { code: 1, err: 'glab: 500', delay: 0 },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/1/approvals': { out: {}, delay: 0 },
    'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/1/reviewers': { out: [], delay: 0 },
  }));
  // spawnSync 는 남은 자식이 stdout 을 잡고 있으면 그 자식이 끝날 때까지 기다려 일찍 나간 것을 못 본다 — 'exit' 시점에 바로 확인한다.
  const child = spawn(script, ['pr-list'], { cwd: repo, env: childEnv({ FAKE_CLI_DELAY: '1500', FAKE_CLI_PIDS: pidsFile }), stdio: 'ignore' });
  const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c)));
  assert.notEqual(code, 0);
  assert.deepEqual(alivePids(pidsFile), []);
  assert.deepEqual(leftoverTmp(), []);
});

test('TERM 을 받으면 백그라운드 조회(glab)를 모두 죽이고 임시 폴더를 지운 뒤 143 으로 끝난다', async () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  const pidsFile = join(root, 'fake-pids');
  writeFileSync(pidsFile, '');
  reply(openMrs(3));
  const child = spawn(script, ['pr-list'], { cwd: repo, env: childEnv({ FAKE_CLI_DELAY: '30000', FAKE_CLI_PIDS: pidsFile }), stdio: 'ignore' });
  const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  // 가짜 glab 이 뜰 때까지 기다린다.
  for (let i = 0; i < 50 && readFileSync(pidsFile, 'utf8').trim() === ''; i++) await new Promise((res) => setTimeout(res, 100));
  assert.notEqual(readFileSync(pidsFile, 'utf8').trim(), '', '가짜 glab 이 떠야 한다');
  const t0 = Date.now();
  child.kill('SIGTERM');
  const { code } = await done;
  assert.equal(code, 143);
  assert.ok(Date.now() - t0 < 5000, 'TERM 뒤 곧 끝나야 한다');
  await new Promise((res) => setTimeout(res, 300));
  assert.deepEqual(alivePids(pidsFile), []);
  assert.deepEqual(leftoverTmp(), []);
});

// 목록 조회는 즉시, 단건(묶음 단계)만 30초 걸리게 해 두고 가짜 glab 이 묶음 단계에서 뜬 것을 본 뒤 신호를 보낸다 — 묶음 중간의 서브셸·손자 glab 이 고아로 남지 않아야 한다.
for (const [sig, expected] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test(`묶음 조회 중 ${sig} 를 받으면 서브셸·glab 을 모두 죽이고 임시 폴더를 지운 뒤 ${expected} 로 끝난다`, async () => {
    origin('git@gitlab.iacloud.kr:t/ttp.git');
    const pidsFile = join(root, 'fake-pids');
    writeFileSync(pidsFile, '');
    reply(openMrs(3, { 'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests?': { out: Array.from({ length: 3 }, (_, i) => mr({ iid: i + 1 })), delay: 0 } }));
    const child = spawn(script, ['pr-list'], { cwd: repo, env: childEnv({ FAKE_CLI_DELAY: '30000', FAKE_CLI_PIDS: pidsFile }), stdio: 'ignore' });
    const done = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    // 묶음 단계의 가짜 glab 이 둘 이상 뜰 때까지 기한(5초) 안에서 기다린다 — 바쁜 러너에서 node 가짜 glab 이 늦게 떠도 흔들리지 않게(고정 대기 금지).
    const pidCount = () => readFileSync(pidsFile, 'utf8').trim().split('\n').filter(Boolean).length;
    for (let i = 0; i < 50 && pidCount() < 2; i++) await new Promise((res) => setTimeout(res, 100));
    assert.ok(pidCount() > 1, '묶음 단계의 가짜 glab 이 떠 있어야 한다');
    child.kill(sig);
    assert.equal(await done, expected);
    await new Promise((res) => setTimeout(res, 300));
    assert.deepEqual(alivePids(pidsFile), []);
    assert.deepEqual(leftoverTmp(), []);
  });
}

// 정리 트랩의 경합을 결정적으로 만든다(WP-2380) — Pod 처럼 토큰 파일을 읽는 $(cat …) 의 fork·exec 가 길어 서브셸이 stopping 확인을 통과하고도 glab 을 못 띄운 사이에 신호가 오는 경우.
// 가짜 ps 는 진짜 ps 를 돌린 뒤 0.5초 자서 정리의 표 스냅샷이 낡게 하고, 가짜 cat 은 두 번째 호출부터(묶음 단계의 glab_api) 표시 파일을 남기고 0.3초 잔다.
// 표시 파일이 생기면 그때 신호를 보낸다. 옛 정리(표 한 번·중간 서브셸까지 TERM)는 이때 뜬 glab 을 못 죽여 가짜 glab 이 남는다.
for (const [sig, expected] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test(`토큰 파일을 읽는 사이 ${sig} 가 와도 이어서 뜨는 glab 까지 모두 죽이고 임시 폴더를 지운 뒤 ${expected} 로 끝난다`, async () => {
    origin('git@gitlab.iacloud.kr:t/ttp.git');
    mkdirSync(join(runDir, 'repo-tokens', 'gitlab'), { recursive: true });
    writeFileSync(join(runDir, 'repo-tokens', 'gitlab', 'gitlab.iacloud.kr'), 'tok');
    const catMark = join(root, 'cat-mark');
    writeFileSync(join(bin, 'ps'), '#!/bin/sh\n/bin/ps "$@"\nsleep 0.5\n');
    writeFileSync(join(bin, 'cat'), '#!/bin/sh\nif [ -e "$CATMARK.first" ]; then\n  : > "$CATMARK"\n  sleep 0.3\nelse\n  : > "$CATMARK.first"\nfi\nexec /bin/cat "$@"\n');
    chmodSync(join(bin, 'ps'), 0o755);
    chmodSync(join(bin, 'cat'), 0o755);
    const pidsFile = join(root, 'fake-pids');
    writeFileSync(pidsFile, '');
    reply(openMrs(6, { 'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests?': { out: Array.from({ length: 6 }, (_, i) => mr({ iid: i + 1 })), delay: 0 } }));
    const child = spawn(script, ['pr-list'], { cwd: repo, env: childEnv({ FAKE_CLI_DELAY: '30000', FAKE_CLI_PIDS: pidsFile, CATMARK: catMark }), stdio: 'ignore' });
    const done = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    // 가짜 cat 의 표시 파일이 생길 때까지 기한(10초) 안에서 짧게 폴링한다.
    for (let i = 0; i < 1000 && !existsSync(catMark); i++) await new Promise((res) => setTimeout(res, 10));
    assert.ok(existsSync(catMark), '가짜 cat 이 표시 파일을 남겨야 한다');
    child.kill(sig);
    assert.equal(await done, expected);
    // 끝난 뒤 늦게 뜨는 가짜 glab 이 있을 수 있어 기한(3초) 안에서 모두 사라질 때까지 폴링한다.
    for (let i = 0; i < 30 && alivePids(pidsFile).length > 0; i++) await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(alivePids(pidsFile), []);
    assert.deepEqual(leftoverTmp(), []);
  });
}

// TERM 을 무시하는 glab 이 있어도 정리가 막히지 않는다(WP-2380) — 40바퀴가 지나면 KILL 로 마무리하고 wait 가 곧 끝나야 한다.
// 가짜 glab 은 목록 뒤 단건 조회에서 TERM 을 무시한 채 20초 잔다 — KILL 마무리가 없으면 gw-repo 가 그 20초가 끝날 때까지 나가지 못한다.
test('TERM 을 무시하는 glab 이 있어도 기한 안에 143 으로 끝나고 잔존·임시 폴더가 없다', async () => {
  origin('git@gitlab.iacloud.kr:t/ttp.git');
  const pidsFile = join(root, 'fake-pids');
  writeFileSync(pidsFile, '');
  rmSync(join(bin, 'glab'));
  writeFileSync(
    join(bin, 'glab'),
    `#!/bin/sh
echo $$ >> "$FAKE_CLI_PIDS"
case "$*" in
  *merge_requests\\?*)
    printf '['
    i=1
    while [ $i -le 6 ]; do
      [ $i -gt 1 ] && printf ','
      printf '{"iid":%d,"state":"opened"}' $i
      i=$((i + 1))
    done
    printf ']'
    ;;
  *)
    trap '' TERM
    exec sleep 20
    ;;
esac
`,
  );
  chmodSync(join(bin, 'glab'), 0o755);
  const child = spawn(script, ['pr-list'], { cwd: repo, env: childEnv({ FAKE_CLI_PIDS: pidsFile }), stdio: 'ignore' });
  const done = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  // 묶음 단계의 가짜 glab 이 여럿 뜰 때까지 기한(5초) 안에서 기다린다.
  const pidCount = () => readFileSync(pidsFile, 'utf8').trim().split('\n').filter(Boolean).length;
  for (let i = 0; i < 100 && pidCount() < 4; i++) await new Promise((res) => setTimeout(res, 50));
  assert.ok(pidCount() >= 4, '묶음 단계의 가짜 glab 이 떠 있어야 한다');
  const t0 = Date.now();
  child.kill('SIGTERM');
  assert.equal(await done, 143);
  assert.ok(Date.now() - t0 < 15000, `TERM 을 무시하는 자손이 있어도 15초 안에 끝나야 한다: ${Date.now() - t0}ms`);
  for (let i = 0; i < 30 && alivePids(pidsFile).length > 0; i++) await new Promise((res) => setTimeout(res, 100));
  assert.deepEqual(alivePids(pidsFile), []);
  assert.deepEqual(leftoverTmp(), []);
});

test('GitLab pr-list --search: 이슈 키 아닌 값은 거절(쿼리 문자열에 그대로 붙이므로)', () => {
  origin('https://gitlab.iacloud.kr/t/ttp');
  assert.equal(run(['pr-list', '--search', 'a&b=c']).status, 2);
});

test('GitLab pr-create·review·merge: REST 호출과 본문(임시 파일은 남지 않는다)', () => {
  origin('https://gitlab.iacloud.kr/t/ttp.git');
  const body = join(root, 'body.md');
  writeFileSync(body, '개발: ai\n"따옴표"\n');
  reply({ 'glab api --hostname gitlab.iacloud.kr -X POST projects/t%2Fttp/merge_requests --input': { out: mr({ iid: 9, web_url: 'w9' }) } });
  assert.deepEqual(JSON.parse(run(['pr-create', '--head', 'TTP-1', '--title', 'TTP-1 제목', '--body-file', body]).stdout), { number: 9, url: 'w9' });
  assert.equal(run(['pr-review', '9', '--approve', '--sha', 'abc']).status, 0);
  assert.equal(run(['pr-review', '9', '--request-changes', '--body-file', body]).status, 0);
  assert.equal(run(['pr-merge', '9', '--sha', 'abc', '--subject', 'merge: TTP-1 제목']).status, 0);
  const cs = calls();
  assert.deepEqual(JSON.parse(cs[0].input), {
    source_branch: 'TTP-1', target_branch: 'main', title: 'TTP-1 제목', description: '개발: ai\n"따옴표"\n', remove_source_branch: false,
  });
  assert.deepEqual(cs[1].args.slice(3), ['-X', 'POST', 'projects/t%2Fttp/merge_requests/9/approve', '-f', 'sha=abc']);
  assert.equal(cs[2].args[5], 'projects/t%2Fttp/merge_requests/9/notes');
  assert.deepEqual(JSON.parse(cs[2].input), { body: '개발: ai\n"따옴표"\n' });
  assert.equal(cs[3].args[5], 'projects/t%2Fttp/merge_requests/9/unapprove');
  assert.deepEqual(cs[4].args.slice(3, 6), ['-X', 'PUT', 'projects/t%2Fttp/merge_requests/9/merge']);
  assert.deepEqual(JSON.parse(cs[4].input), { sha: 'abc', merge_commit_message: 'merge: TTP-1 제목', squash: false, should_remove_source_branch: false });
  assert.equal(spawnSync('sh', ['-c', `ls ${root} | grep -c gw-repo`], { encoding: 'utf8' }).stdout.trim(), '0');
});

test('GitLab: Pod 의 토큰 파일은 glab 을 부를 때 GITLAB_TOKEN 으로만 넘기고 인자에 넣지 않는다', () => {
  origin('https://gitlab.iacloud.kr/t/ttp.git');
  mkdirSync(join(runDir, 'repo-tokens', 'gitlab'), { recursive: true });
  writeFileSync(join(runDir, 'repo-tokens', 'gitlab', 'gitlab.iacloud.kr'), 'glpat-secret');
  reply({ 'glab api --hostname gitlab.iacloud.kr projects/t%2Fttp/merge_requests/5': { out: mr() } });
  run(['pr-view', '5']);
  for (const c of calls()) {
    assert.equal(c.token, 'glpat-secret');
    // GITLAB_HOST 가 없으면 새 glab 은 기본 호스트가 아닌 곳에 토큰을 보내지 않는다(EIS-763·766·767).
    assert.equal(c.glHost, 'gitlab.iacloud.kr');
    assert.ok(!c.args.join(' ').includes('glpat-secret'));
  }
  // 토큰 파일이 있으면 로그인 확인은 통과(glab auth 를 부르지 않는다).
  assert.equal(run(['auth-check']).status, 0);
});

test('GitLab 머지 거절(HEAD 가 다름 등)은 glab 의 실패를 그대로 돌려준다', () => {
  origin('https://gitlab.iacloud.kr/t/ttp.git');
  reply({ 'glab api --hostname gitlab.iacloud.kr -X PUT': { code: 1, err: 'glab: 409 SHA does not match HEAD of source branch' } });
  const r = run(['pr-merge', '5', '--sha', 'old', '--subject', 's']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SHA does not match/);
});

test('auth-check: CLI 가 없으면 3, 로그인 안 됐으면 4', () => {
  origin('https://github.com/a/wp.git');
  reply({ 'gh auth status': { code: 1 } });
  const r = run(['auth-check']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /gh auth login --hostname github.com/);
  // 쓰는 계정만 본다 — 쓰지 않는 계정의 만료 토큰 때문에 멈추지 않게(--active).
  assert.ok(calls().some((c) => c.args.join(' ') === 'auth status --active --hostname github.com'), JSON.stringify(calls().map((c) => c.args)));
  // gh 없는 PATH — jq·git 은 진짜가 있어야 하므로 그 둘만 링크한 폴더를 쓴다.
  const only = join(root, 'only');
  mkdirSync(only);
  for (const n of ['jq', 'git', 'sh', 'cat', 'tr', 'sed', 'mktemp', 'rm']) {
    const p = spawnSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).stdout.trim();
    if (p && !existsSync(join(only, n))) symlinkSync(p, join(only, n));
  }
  const r2 = run(['auth-check'], { path: only });
  assert.equal(r2.status, 3);
  assert.match(r2.stderr, /gh 가 없습니다/);
});

test('auth-check: 옛 gh 가 --active 를 모르면(unknown flag) --active 없이 한 번 더 본다', () => {
  origin('https://github.com/a/wp.git');
  reply({ 'gh auth status --active': { code: 1, err: 'unknown flag: --active' } });
  assert.equal(run(['auth-check']).status, 0);
  assert.ok(calls().some((c) => c.args.join(' ') === 'auth status --hostname github.com'), JSON.stringify(calls().map((c) => c.args)));
  // 옛 방식도 로그인이 안 돼 있으면 4.
  reply({ 'gh auth status --active': { code: 1, err: 'unknown flag: --active' }, 'gh auth status --hostname': { code: 1 } });
  assert.equal(run(['auth-check']).status, 4);
  // unknown flag 가 아닌 실패(진짜 로그인 안 됨)는 다시 보지 않는다.
  writeFileSync(log, '');
  reply({ 'gh auth status': { code: 1, err: 'You are not logged into any GitHub hosts' } });
  assert.equal(run(['auth-check']).status, 4);
  assert.equal(calls().filter((c) => c.args[0] === 'auth').length, 1);
});

test('리뷰 수정: 경로 대문자 허용, gh 실패는 실패로, 번호가 이상하면 아무것도 부르지 않는다', () => {
  origin('https://github.com/MyOrg/Repo.git');
  assert.equal(run(['kind']).stdout.trim(), 'github');
  reply({ 'gh pr list': { code: 1, err: 'HTTP 401: Bad credentials' }, 'gh pr view': { code: 1, err: 'no pull requests found' } });
  const r = run(['pr-list', '--all', '--search', 'WP-12']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Bad credentials/);
  assert.notEqual(run(['pr-view', '3']).status, 0);
  const before = calls().length;
  assert.equal(run(['pr-review', '#12', '--approve']).status, 2);
  assert.equal(run(['pr-merge', '', '--sha', 'a', '--subject', 's']).status, 2);
  assert.equal(calls().length, before);
});

test('리뷰 수정: GitLab need_rebase 는 충돌로, auth-check 는 토큰이 통하는지(GET user) 본다', () => {
  origin('https://gitlab.iacloud.kr/Team/TTP.git');
  reply({
    'glab api --hostname gitlab.iacloud.kr projects/Team%2FTTP/merge_requests/5/': { out: {} },
    'glab api --hostname gitlab.iacloud.kr projects/Team%2FTTP/merge_requests/5': { out: mr({ detailed_merge_status: 'need_rebase', has_conflicts: false }) },
    'glab api --hostname gitlab.iacloud.kr user': { code: 1, err: 'glab: 401 Unauthorized' },
  });
  assert.equal(JSON.parse(run(['pr-view', '5']).stdout).mergeable, 'CONFLICTING');
  const a = run(['auth-check']);
  assert.equal(a.status, 4);
  assert.match(a.stderr, /토큰이 통하지 않습니다/);
});

// WP-2143 deploy 스킬이 낼 커밋의 이미지 빌드 잡을 확인한다 — 두 호스트 같은 모양 {status, url}.
const SHA40 = 'f705a78781a832ceb150ed037adbf093085122ca';

test('ci-job GitLab: 최근 파이프라인부터 그 이름의 잡을 찾고, 재시도면 가장 최근 잡, 상태를 공통 값으로', () => {
  origin('https://gitlab.iacloud.kr/demo/factory-board.git');
  mkdirSync(join(runDir, 'repo-tokens', 'gitlab'), { recursive: true });
  writeFileSync(join(runDir, 'repo-tokens', 'gitlab', 'gitlab.iacloud.kr'), 'tok');
  reply({
    [`glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines?sha=${SHA40}`]: { out: [{ id: 10 }, { id: 12 }] },
    // 최근(12) 파이프라인에는 그 잡이 없다 — 10 에서 찾는다.
    'glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines/12/jobs': { out: [{ id: 5, name: 'test', status: 'success' }] },
    'glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines/10/jobs': {
      out: [
        { id: 3, name: 'build-image', status: 'failed', web_url: 'u3' },
        { id: 4, name: 'build-image', status: 'success', web_url: 'u4' },
      ],
    },
  });
  const r = run(['ci-job', SHA40, 'build-image']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { status: 'PASS', url: 'u4' });
  const c = calls();
  assert.equal(c[0].args.at(-1), `projects/demo%2Ffactory-board/pipelines?sha=${SHA40}&per_page=20`);
  assert.equal(c[1].args.at(-1), 'projects/demo%2Ffactory-board/pipelines/12/jobs?per_page=100&include_retried=true');
  assert.ok(c.every((x) => x.token === 'tok' && x.telemetry === 'false'));

  reply({
    [`glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines?sha=${SHA40}`]: { out: [{ id: 10 }] },
    'glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines/10/jobs': { out: [{ id: 3, name: 'build-image', status: 'manual', web_url: 'u' }] },
  });
  assert.equal(JSON.parse(run(['ci-job', SHA40, 'build-image']).stdout).status, 'PENDING');
  reply({ [`glab api --hostname gitlab.iacloud.kr projects/demo%2Ffactory-board/pipelines?sha=${SHA40}`]: { out: [] } });
  assert.deepEqual(JSON.parse(run(['ci-job', SHA40, 'build-image']).stdout), { status: 'NONE', url: null });
});

test('ci-job GitHub: check-runs 에서 그 이름의 가장 최근 실행', () => {
  origin('https://github.com/a/wp.git');
  reply({
    [`gh api repos/a/wp/commits/${SHA40}/check-runs`]: {
      out: {
        check_runs: [
          { name: 'build', status: 'completed', conclusion: 'failure', started_at: '2026-11-26T01:00:00Z', html_url: 'old' },
          { name: 'build', status: 'in_progress', conclusion: null, started_at: '2026-11-26T02:00:00Z', html_url: 'new' },
          { name: 'lint', status: 'completed', conclusion: 'success', started_at: '2026-11-26T03:00:00Z', html_url: 'l' },
        ],
      },
    },
  });
  assert.deepEqual(JSON.parse(run(['ci-job', SHA40, 'build']).stdout), { status: 'PENDING', url: 'new' });
  assert.deepEqual(JSON.parse(run(['ci-job', SHA40, 'deploy']).stdout), { status: 'NONE', url: null });
});

test('ci-job: 40자 SHA 가 아니거나 잡 이름이 이상하면 아무것도 부르지 않고 종료 2', () => {
  origin('https://gitlab.iacloud.kr/demo/factory-board.git');
  assert.equal(run(['ci-job', 'f705a787', 'build-image']).status, 2);
  assert.equal(run(['ci-job', SHA40, 'a;rm -rf']).status, 2);
  assert.equal(run(['ci-job', SHA40]).status, 2);
  assert.deepEqual(calls(), []);
});

// Pod 의 GitHub 토큰 파일을 gh 호출에만 환경변수로 넘긴다(WP-2167) — gh 로그인 기록이 없어도 PR 흐름이 돈다.
function ghToken(host, value) {
  mkdirSync(join(runDir, 'repo-tokens', 'github'), { recursive: true });
  writeFileSync(join(runDir, 'repo-tokens', 'github', host), value);
}

test('GitHub Pod 토큰 파일이 있으면 gh 호출마다 GH_TOKEN 으로 넘기고 인자에는 두지 않는다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-podsecret\n');
  reply({ 'gh pr view': { out: { number: 5, title: 't', body: '', url: 'u', headRefName: 'h', headRefOid: 'o', state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [], reviewDecision: '', mergeCommit: null } } });
  assert.equal(run(['pr-view', '5']).status, 0);
  assert.equal(run(['auth-check']).status, 0);
  const c = calls();
  assert.ok(c.length >= 2);
  for (const x of c) {
    assert.equal(x.ghToken, 'ghp-podsecret');
    assert.equal(x.ghEnterpriseToken, null);
    assert.equal(x.ghHost, null); // github.com 호출에는 GH_HOST 를 넣지 않는다
    assert.ok(!JSON.stringify(x.args).includes('ghp-podsecret'));
  }
});

test('GitHub Enterprise 호스트는 GH_ENTERPRISE_TOKEN 으로', () => {
  origin('https://code.example.com/a/b.git');
  ghToken('code.example.com', 'ghe-secret');
  assert.equal(run(['auth-check']).status, 0);
  const c = calls();
  assert.ok(c.length >= 1);
  for (const x of c) {
    assert.equal(x.ghEnterpriseToken, 'ghe-secret');
    assert.equal(x.ghToken, null);
    assert.equal(x.ghHost, 'code.example.com'); // 로그인 기록 없이 gh 가 그 호스트를 알게
  }
});

test('GitHub Enterprise Cloud(*.ghe.com)는 GH_TOKEN 과 GH_HOST 로', () => {
  origin('https://acme.ghe.com/a/b.git');
  ghToken('acme.ghe.com', 'ghec-secret');
  assert.equal(run(['auth-check']).status, 0);
  const c = calls();
  assert.ok(c.length >= 1);
  for (const x of c) {
    assert.equal(x.ghToken, 'ghec-secret');
    assert.equal(x.ghEnterpriseToken, null);
    assert.equal(x.ghHost, 'acme.ghe.com');
  }
});

test('gh 통과: GitHub 은 Pod 토큰으로 gh 를 그대로 부르고, GitLab 은 2', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-podsecret');
  const r = run(['gh', 'run', 'list', '--branch', 'main', '--workflow', 'CI', '--limit', '5']);
  assert.equal(r.status, 0, r.stderr);
  const c = calls();
  assert.deepEqual(c.at(-1).args, ['run', 'list', '--branch', 'main', '--workflow', 'CI', '--limit', '5']);
  assert.equal(c.at(-1).ghToken, 'ghp-podsecret');
  assert.equal(run(['gh']).status, 2);
  spawnSync('git', ['remote', 'set-url', 'origin', 'https://gitlab.iacloud.kr/t/ttp.git'], { cwd: repo });
  const g = run(['gh', 'run', 'list']);
  assert.equal(g.status, 2);
  assert.match(g.stderr, /GitHub 저장소만/);
});

test('auth-check: Pod 토큰이 있는데 실패하면 토큰 거절로 안내한다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-revoked');
  reply({ 'gh auth status': { code: 1, err: '  - The token in GH_TOKEN is invalid.\n  - Error: non-200 OK status code: 401 Unauthorized body: "Bad credentials"' } });
  const r = run(['auth-check']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /Pod 의 GitHub 토큰\(github.com\)이 거절됐습니다/);
  assert.match(r.stderr, /git-auth\.log/);
});

test('auth-check: 옛 gh(--active 없음)에서 Pod 토큰이 거절되면 다시 본 호출의 401 로 거절 안내', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-revoked');
  reply({ 'gh auth status --active': { code: 1, err: 'unknown flag: --active' }, 'gh auth status --hostname': { code: 1, err: '  - Error: non-200 OK status code: 401 Unauthorized body: "Bad credentials"' } });
  const r = run(['auth-check']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /거절됐습니다/);
});

test('auth-check: 오류에 숫자 401 이 섞인 연결 실패는 거절로 보지 않는다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-ok');
  reply({ 'gh auth status': { code: 1, err: '  - Error: Post "https://api.github.com/graphql": dial tcp 10.140.1.5:4401: connection refused' } });
  const r = run(['auth-check']);
  assert.equal(r.status, 4);
  assert.doesNotMatch(r.stderr, /거절됐습니다/);
});

test('auth-check: Pod 토큰이 있어도 연결 실패는 거절로 안내하지 않고 gh 의 Error 줄을 보인다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-ok');
  // gh 2.106.0 은 연결 실패도 「token … is invalid」로 적는다 — Error 줄로 가른다.
  reply({ 'gh auth status': { code: 1, err: '  X Failed to log in to github.com using token (GH_TOKEN)\n  - The token in GH_TOKEN is invalid.\n  - Error: Post "https://api.github.com/graphql": dial tcp: connection refused' } });
  const r = run(['auth-check']);
  assert.equal(r.status, 4);
  assert.doesNotMatch(r.stderr, /거절됐습니다/);
  assert.match(r.stderr, /확인하지 못했습니다/);
  assert.match(r.stderr, /Error: Post "https:\/\/api\.github\.com\/graphql": dial tcp: connection refused/);
});

test('토큰 파일 끝의 CR·줄바꿈·공백은 빼고 넘긴다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-crlf \r\n');
  assert.equal(run(['auth-check']).status, 0);
  for (const x of calls()) assert.equal(x.ghToken, 'ghp-crlf');
});

test('빈 토큰 파일이면 토큰을 넘기지 않는다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', '');
  assert.equal(run(['auth-check']).status, 0);
  for (const x of calls()) {
    assert.equal(x.ghToken, null);
    assert.equal(x.ghEnterpriseToken, null);
  }
});

test('세션에 GH_TOKEN 이 있어도 Pod 토큰 파일 값이 쓰인다', () => {
  origin('https://github.com/a/wp.git');
  ghToken('github.com', 'ghp-pod');
  assert.equal(run(['auth-check'], { env: { GH_TOKEN: 'old' } }).status, 0);
  for (const x of calls()) assert.equal(x.ghToken, 'ghp-pod');
});
