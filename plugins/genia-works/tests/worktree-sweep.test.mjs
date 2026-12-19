// WP-1637 work-loop 끝난 이슈 정리(worktree-sweep) 테스트 — 임시 저장소(origin 은 bare)로 워크트리·브랜치·실행 상태 파일을 만들어
// list 가 정리 후보와 상태를 바르게 내는지, remove 가 지울 것만 지우고 남길 때는 이유와 종료 코드를 내는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, symlinkSync, realpathSync, chmodSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'scripts');

// 커밋 신원·전역 설정에 기대지 않게 git 환경을 고정한다.
function env(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.WS_HOME,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    ...extra,
  };
}

function git(cwd, ...args) {
  return gitEnv(cwd, {}, ...args);
}

// 환경을 더해 부르는 git — 작성 시각(GIT_AUTHOR_DATE)을 정해 커밋할 때 쓴다.
function gitEnv(cwd, extra, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: env(extra) });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function sweep(args, extra = {}) {
  return spawnSync(join(scripts, 'worktree-sweep'), args, { encoding: 'utf8', env: env(extra) });
}

/** bg-job <명령> <MAIN> <인자…> — 정리가 보는 백그라운드 작업을 실제로 띄우고 끝낸다. */
function bg(main, cmd, ...args) {
  return spawnSync(join(scripts, 'bg-job'), [cmd, main, ...args], { encoding: 'utf8', env: env() });
}

/** MAIN 과 origin(bare) — origin/main 이 있고, .claude/worktrees/ 와 node_modules/ 는 git 무시다. */
function repo(t, sub = 'main') {
  const root = mkdtempSync(join(tmpdir(), 'gw-sweep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.WS_HOME = join(root, 'home');
  mkdirSync(process.env.WS_HOME);
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const main = join(root, sub);
  mkdirSync(dirname(main), { recursive: true });
  git(root, 'init', '-q', '-b', 'main', main);
  writeFileSync(join(main, '.gitignore'), '.claude/worktrees/\nnode_modules/\n.work-loop/state/\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'push', '-q', 'origin', 'main');
  return main;
}

/** AI 폴더 저장소 — repo(t) 와 같되 MAIN 이 <root>/agent-a/repos/WP 에 있다(start-agent 가 clone 하는 자리, WP-2705). */
function aiRepo(t, name = 'WP', { conf = true } = {}) {
  // 판정·출력이 실제 경로(macOS 의 /var → /private/var 를 푼 것)라 테스트도 실제 경로로 쓴다.
  const main = realpathSync(repo(t, join('agent-a', 'repos', name)));
  // start-agent·Pod entrypoint 가 AI 폴더에 남기는 agent.conf — 사람의 ~/repos/<이름> 과 가르는 표지다.
  if (conf) writeFileSync(join(dirname(dirname(main)), 'agent.conf'), 'x');
  return main;
}

/**
 * MAIN/.claude/worktrees/<name> 워크트리를 origin/main 에서 새 브랜치로 만든다.
 * 이름이 이슈 키 모양이면 work-loop 가 그 이슈를 하며 남기는 notes 파일도 만든다 — list 는 notes 가 있는 이슈 워크트리만 낸다.
 * notes: false 면 사람 세션이 만든 것처럼 notes 없이 둔다.
 */
function addWorktree(main, name, branch, { notes = /^[A-Z][A-Z0-9_]*-\d+$/.test(name) } = {}) {
  git(main, 'worktree', 'add', '-q', `.claude/worktrees/${name}`, '-b', branch, 'origin/main');
  if (notes) put(state(main, 'notes', `${name}.md`));
  return join(main, '.claude', 'worktrees', name);
}

function commit(dir, file, subject) {
  writeFileSync(join(dir, file), subject);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', subject);
}

/** MAIN 에서 origin/main 으로 브랜치 name 을 만들어 커밋 하나를 두고 main 으로 돌아온다(워크트리 없는 브랜치). */
function branchWithCommit(main, name, file, msg) {
  git(main, 'switch', '-q', '-c', name, 'origin/main');
  commit(main, file, msg);
  git(main, 'switch', '-q', 'main');
}

/** 로컬 브랜치 name 이 있으면 true. */
function branchExists(main, name) {
  return spawnSync('git', ['-C', main, 'rev-parse', '-q', '--verify', `refs/heads/${name}`]).status === 0;
}

/** 키 key 의 백그라운드 작업을 폴더 dir 에서 띄우고(sleep 30) 테스트가 끝나면 끈다. */
function startJob(t, main, key, dir) {
  assert.match(bg(main, 'start', key, dir, '--', 'sleep', '30').stdout, /^started \d+/);
  t.after(() => bg(main, 'stop', key));
}

function state(main, ...parts) {
  return join(main, '.work-loop', 'state', ...parts);
}

function put(path, text = 'x') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * 가짜 gh(tests/fake-cli)로 gw-repo pr-list 응답을 정한다 — origin 주소를 GitHub 모양으로 바꾸고(insteadOf 로 실제로는 bare origin 을 쓴다)
 * PATH 앞에 가짜 gh 를 둔다. 돌려준 env 를 sweep·rows 에 넘기고, reply(map) 으로 응답을, calls() 로 불린 인자를 본다.
 */
function fakeGh(main) {
  const root = dirname(main);
  const bin = join(root, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  chmodSync(join(here, 'fake-cli'), 0o755);
  if (!existsSync(join(bin, 'gh'))) symlinkSync(join(here, 'fake-cli'), join(bin, 'gh'));
  const url = 'https://github.com/a/wp.git';
  git(main, 'config', `url.${join(root, 'origin.git')}.insteadOf`, url);
  git(main, 'remote', 'set-url', 'origin', url);
  const log = join(root, 'fake-cli.log');
  const replies = join(root, 'fake-cli.json');
  writeFileSync(log, '');
  writeFileSync(replies, '{}');
  mkdirSync(join(root, 'run'), { recursive: true });
  return {
    env: { PATH: `${bin}:${process.env.PATH}`, FAKE_CLI_LOG: log, FAKE_CLI_REPLIES: replies, GENIA_RUN_DIR: join(root, 'run'), TMPDIR: root },
    reply: (map) => writeFileSync(replies, JSON.stringify(map)),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    clear: () => writeFileSync(log, ''),
  };
}

/** gh pr list 응답 — PR 하나는 {headRefName, state} 만 있으면 된다(gw-repo 가 나머지를 빈 값으로 채운다). */
function prs(...list) {
  return { 'gh pr list': { out: list.map(([headRefName, state], i) => ({ number: i + 1, title: 't', headRefName, state })) } };
}

/** list 출력(프로젝트 키 WP·AI 이름 dev) → 줄마다 [키, 경로 끝 이름, 브랜치, 상태] (경로는 끝 이름만 — 임시 폴더 이름에 기대지 않게). */
function rows(main, extra = {}) {
  const r = sweep(['list', main, 'WP', 'dev'], extra);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter(Boolean).map((l) => {
    const [keys, path, branch, st] = l.split('\t');
    return [keys, path === '-' ? '-' : path.split('/').pop(), branch, st];
  }).sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
}

test('worktree-sweep list: 이슈 워크트리는 키·브랜치·ok, 커밋 안 한 변경은 dirty, 잠긴 것은 locked, 무시 파일만 있으면 ok', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-1', 'fix/wp-1');
  const w2 = addWorktree(main, 'WP-2', 'feat/wp-2');
  writeFileSync(join(w2, 'new.txt'), 'x');
  addWorktree(main, 'WP-3', 'fix/wp-3');
  git(main, 'worktree', 'lock', '.claude/worktrees/WP-3');
  const w4 = addWorktree(main, 'WP-4', 'fix/wp-4');
  put(join(w4, 'node_modules', 'a.js'));
  assert.deepEqual(rows(main), [
    ['WP-1', 'WP-1', 'fix/wp-1', 'ok'],
    ['WP-2', 'WP-2', 'feat/wp-2', 'dirty'],
    ['WP-3', 'WP-3', 'fix/wp-3', 'locked'],
    ['WP-4', 'WP-4', 'fix/wp-4', 'ok'],
  ]);
});

test('worktree-sweep list: 백그라운드 작업이 돌면 running — 이슈 키 모양이 아닌 폴더·-plan 워크트리·다른 프로젝트 키·.claude/worktrees 밖은 내지 않는다', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-5', 'fix/wp-5');
  // bg-job 의 pid 파일 — 시작 시각 없이 "<pid>-" 면 살아 있는지만 본다(이 테스트 프로세스는 살아 있다).
  put(state(main, 'jobs', 'WP-5.pid'), `${process.pid}-\n`);
  // exit 파일이 있으면 끝난 작업이다(pid 가 살아 있어도).
  addWorktree(main, 'WP-6', 'fix/wp-6');
  put(state(main, 'jobs', 'WP-6.pid'), `${process.pid}-\n`);
  put(state(main, 'jobs', 'WP-6.exit'), '0\n');
  addWorktree(main, 'agent-abc', 'agent/abc');
  // 기획 워크트리(<키>-plan)는 정리 대상이 아니다 — 만들던 기획 흐름은 WP-2708 에서 지웠고, 남은 것은 사람이 지운다.
  git(main, 'worktree', 'add', '-q', '--detach', '.claude/worktrees/WP-7-plan', 'origin/main');
  addWorktree(main, 'ZZ-1', 'fix/zz-1');
  addWorktree(main, 'WPX-2', 'fix/wpx-2');
  git(main, 'worktree', 'add', '-q', join(main, '..', 'elsewhere-WP-8'), '-b', 'fix/wp-8', 'origin/main');
  assert.deepEqual(rows(main), [
    ['WP-5', 'WP-5', 'fix/wp-5', 'running'],
    ['WP-6', 'WP-6', 'fix/wp-6', 'ok'],
  ]);
});

test('worktree-sweep list: 기차는 merge 커밋으로 main 에 들어간 내 기차만 폴더 이름을 키로 낸다 — 안 들어간 기차·첫 부모 줄에 있는 기차·다른 AI 의 기차는 내지 않는다', (t) => {
  const main = repo(t);
  // merge 커밋으로 들어간 기차
  const w2 = addWorktree(main, 'integ-dev-2', 'integ/dev-2');
  commit(w2, 'a.txt', 'feat: a (WP-21)');
  git(w2, 'push', '-q', 'origin', 'integ/dev-2');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-21', 'integ/dev-2');
  git(main, 'push', '-q', 'origin', 'main');
  // 빨리 감기로 들어간 기차 — 기차는 merge 커밋으로 들어가므로, 끝이 main 의 첫 부모 줄에 있으면 빈 기차와 가를 수 없어 내지 않는다.
  const w3 = addWorktree(main, 'integ-dev-3', 'integ/dev-3');
  commit(w3, 'c.txt', 'feat: c (WP-23)');
  git(main, 'merge', '-q', '--ff-only', 'integ/dev-3');
  git(main, 'push', '-q', 'origin', 'main');
  // 아직 안 들어간 기차
  const w4 = addWorktree(main, 'integ-dev-4', 'integ/dev-4');
  commit(w4, 'd.txt', 'feat: d (WP-24)');
  git(w4, 'push', '-q', 'origin', 'integ/dev-4');
  // 다른 AI(other, dev-x)의 들어간 기차
  addWorktree(main, 'integ-other-1', 'integ/other-1');
  addWorktree(main, 'integ-dev-x-1', 'integ/dev-x-1');
  assert.deepEqual(rows(main), [
    ['integ-dev-2', 'integ-dev-2', 'integ/dev-2', 'ok'],
  ]);
});

test('worktree-sweep list: 아무것도 쌓지 않은 빈 기차(origin/main 에서 만든 브랜치)는 main 의 조상이어도 들어간 것이 아니다 (WP-1637)', (t) => {
  const main = repo(t);
  // 워크트리가 있는 빈 기차 — main 이 앞서 가도 기차 끝은 main 의 첫 부모 줄에 있다.
  addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  // 워크트리 없이 브랜치와 notes 만 남은 빈 기차
  git(main, 'branch', 'integ/dev-2', 'origin/main');
  put(state(main, 'notes', 'integ-dev-2.md'));
  commit(main, 'm.txt', 'chore: main 이 앞서 간다');
  git(main, 'push', '-q', 'origin', 'main');
  // merge --no-ff 로 들어간 기차는 낸다(끝이 merge 커밋의 둘째 부모).
  const w3 = addWorktree(main, 'integ-dev-3', 'integ/dev-3');
  commit(w3, 'a.txt', 'feat: a (WP-3)');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-3', 'integ/dev-3');
  git(main, 'push', '-q', 'origin', 'main');
  assert.deepEqual(rows(main), [['integ-dev-3', 'integ-dev-3', 'integ/dev-3', 'ok']]);
});

test('worktree-sweep list: notes 파일이 없는 이슈 워크트리는 사람 세션이 만든 것일 수 있어 내지 않는다 (WP-1637)', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  addWorktree(main, 'WP-2', 'fix/wp-2');
  assert.deepEqual(rows(main), [['WP-2', 'WP-2', 'fix/wp-2', 'ok']]);
});

test('worktree-sweep list: 어느 원격에도 없고 origin/main 에 같은 patch 로도 없는 커밋이 있으면 unpushed — dirty 보다 앞이고 running 보다 뒤다', (t) => {
  const main = repo(t);
  const w1 = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(w1, 'a.txt', 'fix: a (WP-1)');
  // push 한 브랜치는 ok
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  commit(w2, 'b.txt', 'fix: b (WP-2)');
  git(w2, 'push', '-q', 'origin', 'fix/wp-2');
  // push 하지 않았지만 같은 patch 가 origin/main 에 들어갔으면(기차 흐름의 feature 브랜치) ok
  const w3 = addWorktree(main, 'WP-3', 'fix/wp-3');
  commit(w3, 'c.txt', 'fix: c (WP-3)');
  git(main, 'cherry-pick', 'fix/wp-3');
  git(main, 'push', '-q', 'origin', 'main');
  // 올리지 않은 커밋 + 커밋 안 한 변경 → unpushed
  const w4 = addWorktree(main, 'WP-4', 'fix/wp-4');
  commit(w4, 'd.txt', 'fix: d (WP-4)');
  writeFileSync(join(w4, 'new.txt'), 'x');
  // 올리지 않은 커밋 + 돌고 있는 작업 → running
  const w5 = addWorktree(main, 'WP-5', 'fix/wp-5');
  commit(w5, 'e.txt', 'fix: e (WP-5)');
  put(state(main, 'jobs', 'WP-5.pid'), `${process.pid}-\n`);
  assert.deepEqual(rows(main), [
    ['WP-1', 'WP-1', 'fix/wp-1', 'unpushed'],
    ['WP-2', 'WP-2', 'fix/wp-2', 'ok'],
    ['WP-3', 'WP-3', 'fix/wp-3', 'ok'],
    ['WP-4', 'WP-4', 'fix/wp-4', 'unpushed'],
    ['WP-5', 'WP-5', 'fix/wp-5', 'running'],
  ]);
});

test('worktree-sweep list: 워크트리 없이 남은 notes 는 notes-only — WP-37 notes 는 WP-377 워크트리와 헷갈리지 않고, 내 기차 notes 는 머지된 기차 것만 낸다', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-377', 'fix/wp-377');
  put(state(main, 'notes', 'WP-37.md'));
  // 아직 안 들어간 기차 — 줄로 내지 않고, 그 notes 도 워크트리가 있으니 notes-only 가 아니다.
  const w = addWorktree(main, 'integ-dev-4', 'integ/dev-4');
  commit(w, 'a.txt', 'feat: a (WP-40)');
  git(w, 'push', '-q', 'origin', 'integ/dev-4');
  // 머지된 기차인데 워크트리만 지워졌다 — 로컬 기차 브랜치만 남은 것(5)·원격 기차 브랜치만 남은 것(6).
  const w5 = addWorktree(main, 'integ-dev-5', 'integ/dev-5');
  commit(w5, 'b.txt', 'feat: b (WP-50)');
  const w6 = addWorktree(main, 'integ-dev-6', 'integ/dev-6');
  commit(w6, 'c.txt', 'feat: c (WP-60)');
  git(w6, 'push', '-q', 'origin', 'integ/dev-6');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-50', 'integ/dev-5');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-60', 'integ/dev-6');
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'worktree', 'remove', w5);
  git(main, 'worktree', 'remove', w6);
  git(main, 'branch', '-D', 'integ/dev-6');
  // 머지 안 된 기차 — 워크트리 없이 로컬 브랜치만 있는 것(7)·브랜치가 아예 없는 것(9)은 확인할 수 없어 남긴다.
  git(main, 'branch', 'integ/dev-7', 'integ/dev-4');
  for (const n of ['integ-dev-4', 'integ-dev-5', 'integ-dev-6', 'integ-dev-7', 'integ-dev-9', 'integ-other-9', 'ZZ-5', 'scratch']) {
    put(state(main, 'notes', `${n}.md`));
  }
  assert.deepEqual(rows(main), [
    ['integ-dev-5', '-', '-', 'notes-only'],
    ['integ-dev-6', '-', '-', 'notes-only'],
    ['WP-37', '-', '-', 'notes-only'],
    ['WP-377', 'WP-377', 'fix/wp-377', 'ok'],
  ]);
});

test('worktree-sweep list·remove: notes 없이 대기 댓글 기록(state/wf-wait/<키>)만 남은 이슈 키도 notes-only 로 내고 remove 가 지운다 (WP-1993)', (t) => {
  const main = repo(t);
  // 대기 이슈는 일하지 않아 워크트리·notes 가 없다 — 기록만 남는다. 워크트리가 있는 키(WP-377)와 남의 프로젝트 키는 내지 않는다.
  put(state(main, 'wf-wait', 'WP-50'), 'waiting\n');
  put(state(main, 'wf-wait', 'ZZ-5'), 'waiting\n');
  addWorktree(main, 'WP-377', 'fix/wp-377');
  put(state(main, 'notes', 'WP-377.md'));
  put(state(main, 'wf-wait', 'WP-377'), 'waiting\n');
  assert.deepEqual(rows(main), [['WP-50', '-', '-', 'notes-only'], ['WP-377', 'WP-377', 'fix/wp-377', 'ok']]);
  const r = sweep(['remove', main, '-', 'WP-50']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(state(main, 'wf-wait', 'WP-50')), false);
});

test('worktree-sweep list·remove: 검토자가 통합 PR 을 받은 이슈 워크트리(브랜치 integ/…)도 폴더 이름(이슈 키)으로 이슈 줄로 낸다 (WP-1637)', (t) => {
  const main = repo(t);
  // 다른 AI(other)의 기차를 검토자가 첫 이슈 키 폴더로 받았다.
  const w = addWorktree(main, 'WP-9', 'integ/other-3');
  commit(w, 'a.txt', 'feat: a (WP-9)');
  git(w, 'push', '-q', 'origin', 'integ/other-3');
  put(state(main, 'sweep', 'WP-9'), '커밋 안 한 변경\n');
  // 그 통합 PR 은 닫혔다(첫 이슈가 취소돼 기차를 접었다) — 열린 PR 목록에 없으니 지금처럼 판정한다(열려 있으면 in-review — WP-1643).
  const gh = fakeGh(main);
  gh.reply(prs());
  assert.deepEqual(rows(main, gh.env), [['WP-9', 'WP-9', 'integ/other-3', 'ok']]);
  const r = sweep(['remove', main, w, 'WP-9'], gh.env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(existsSync(w), false);
  assert.equal(branchExists(main, 'integ/other-3'), false);
  assert.match(git(main, 'ls-remote', 'origin', 'integ/other-3'), /refs\/heads\/integ\/other-3/);
  assert.equal(existsSync(state(main, 'notes', 'WP-9.md')), false);
  assert.equal(existsSync(state(main, 'sweep', 'WP-9')), false);
});

test('worktree-sweep list·remove: 들어가지 않은 통합 PR(브랜치 integ/…)의 이슈 워크트리는 열린 PR 의 머리 브랜치면 in-review, PR 목록을 받지 못하면 pr-unknown 으로 남긴다 (WP-1643)', (t) => {
  const main = repo(t);
  // 검토자가 받은 통합 PR — 첫 이슈(WP-5)만 취소돼도 PR 은 다른 이슈로 아직 리뷰 중일 수 있다.
  const w5 = addWorktree(main, 'WP-5', 'integ/other-9');
  commit(w5, 'a.txt', 'feat: a (WP-5)');
  git(w5, 'push', '-q', 'origin', 'integ/other-9');
  // 이미 main 에 들어간 통합 PR — PR 을 묻지 않고 지금처럼 판정한다.
  const w6 = addWorktree(main, 'WP-6', 'integ/other-8');
  commit(w6, 'b.txt', 'feat: b (WP-6)');
  git(w6, 'push', '-q', 'origin', 'integ/other-8');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-6', 'integ/other-8');
  git(main, 'push', '-q', 'origin', 'main');
  // integ/… 가 아닌 브랜치는 PR 을 묻지 않는다.
  addWorktree(main, 'WP-7', 'fix/wp-7');
  const gh = fakeGh(main);
  // 열린 PR 의 제목·본문에 폴더 키(WP-5)가 없어도(제목 `통합 WP-11·WP-12` 같은) 머리 브랜치로 찾는다.
  // 들어간 integ/other-8 의 PR 이 열려 있다고 해도(묻지 않으니) ok 다.
  gh.reply(prs(['integ/other-9', 'OPEN'], ['integ/other-8', 'OPEN']));
  assert.deepEqual(rows(main, gh.env), [
    ['WP-5', 'WP-5', 'integ/other-9', 'in-review'],
    ['WP-6', 'WP-6', 'integ/other-8', 'ok'],
    ['WP-7', 'WP-7', 'fix/wp-7', 'ok'],
  ]);
  // 열린 PR 목록만 묻는다 — 검색(--search)·닫힌 PR(--state all)은 쓰지 않는다.
  const c = gh.calls();
  assert.equal(c.length, 1, JSON.stringify(c));
  assert.deepEqual(c[0].args.slice(0, 4), ['pr', 'list', '--state', 'open']);
  assert.equal(c[0].args.includes('--search'), false, JSON.stringify(c[0].args));
  const r = sweep(['remove', main, w5, 'WP-5'], gh.env);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  assert.equal(r.stdout, `kept ${w5}: 통합 PR 리뷰 중\n`);
  assert.equal(existsSync(w5), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-5.md')), true);

  // 머리 브랜치가 정확히 같은 PR 만 본다 — 이름이 비슷한 다른 PR 만 열려 있거나 열린 PR 이 없으면 ok.
  gh.reply(prs(['integ/other-90', 'OPEN']));
  assert.deepEqual(rows(main, gh.env)[0], ['WP-5', 'WP-5', 'integ/other-9', 'ok']);
  gh.reply(prs());
  assert.deepEqual(rows(main, gh.env)[0], ['WP-5', 'WP-5', 'integ/other-9', 'ok']);
  // PR 목록을 받지 못하면(로그인 안 됨·CLI 실패) 열렸는지 모른다 — 리뷰 중과 갈라 pr-unknown 으로 남긴다(사람에게 알릴 이유).
  gh.reply({ 'gh pr list': { code: 1, err: 'not logged in' } });
  assert.deepEqual(rows(main, gh.env)[0], ['WP-5', 'WP-5', 'integ/other-9', 'pr-unknown']);
  const f = sweep(['remove', main, w5, 'WP-5'], gh.env);
  assert.equal(f.status, 3, f.stderr + f.stdout);
  assert.equal(f.stdout, `kept ${w5}: 통합 PR 상태를 확인하지 못함\n`);
  assert.equal(existsSync(w5), true);
  // 열린 PR 이 없어 ok 면 지운다.
  gh.reply(prs());
  const d = sweep(['remove', main, w5, 'WP-5'], gh.env);
  assert.equal(d.status, 0, d.stderr + d.stdout);
  assert.equal(existsSync(w5), false);
});

test('worktree-sweep list: 먼저 origin 을 fetch 해 그 뒤의 origin/main 으로 판정하고, fetch 가 실패하면 판정하지 않고 exit 2 (WP-1637)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(w, 'a.txt', 'fix: a (WP-1)');
  // 다른 곳(호스트의 머지)에서 그 커밋이 origin/main 에 들어갔다 — MAIN 의 origin/main 은 아직 모른다.
  const other = join(main, '..', 'other-clone');
  git(join(main, '..'), 'clone', '-q', join(main, '..', 'origin.git'), other);
  git(other, 'fetch', '-q', main, 'fix/wp-1');
  git(other, 'merge', '-q', '--no-ff', '-m', 'merge: WP-1', 'FETCH_HEAD');
  git(other, 'push', '-q', 'origin', 'main');
  assert.deepEqual(rows(main), [['WP-1', 'WP-1', 'fix/wp-1', 'ok']]);

  git(main, 'remote', 'set-url', 'origin', join(main, '..', 'nope.git'));
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /fetch/);
});

test('worktree-sweep list: 후보(내 워크트리·notes)가 없으면 fetch 하지 않고 아무것도 내지 않는다 (WP-1637)', (t) => {
  const main = repo(t);
  // 후보가 아닌 것만 있다 — notes 없는 이슈 워크트리·다른 프로젝트·다른 AI 의 기차.
  addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  addWorktree(main, 'ZZ-1', 'fix/zz-1');
  addWorktree(main, 'integ-other-1', 'integ/other-1');
  git(main, 'remote', 'set-url', 'origin', join(main, '..', 'nope.git'));
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('worktree-sweep list: 기차 rebase·충돌 풀기로 patch 가 바뀌어도 작성자 시각·메일·제목이 같은 커밋이 origin/main 에 있으면 올라간 것이다 (WP-1637)', (t) => {
  const main = repo(t);
  const f = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(f, 'a.txt', 'fix: a (WP-1)');
  // 기차에 cherry-pick 한 뒤 내용을 바꿔(충돌을 푼 것처럼) amend — 작성자 정보는 그대로다.
  const tw = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  git(tw, 'cherry-pick', 'fix/wp-1');
  writeFileSync(join(tw, 'a.txt'), 'resolved');
  git(tw, 'commit', '-q', '-a', '--amend', '--no-edit');
  // 제목만 같고 작성 시각이 다른 커밋 — 다른 커밋이니 여전히 올리지 않은 것이다.
  const g = addWorktree(main, 'WP-2', 'fix/wp-2');
  writeFileSync(join(g, 'b.txt'), 'b');
  git(g, 'add', 'b.txt');
  gitEnv(g, { GIT_AUTHOR_DATE: '2021-01-01T00:00:00Z' }, 'commit', '-qm', 'fix: b (WP-2)');
  writeFileSync(join(tw, 'b.txt'), 'other');
  git(tw, 'add', 'b.txt');
  gitEnv(tw, { GIT_AUTHOR_DATE: '2022-01-01T00:00:00Z' }, 'commit', '-qm', 'fix: b (WP-2)');
  const h = addWorktree(main, 'WP-3', 'fix/wp-3');
  commit(h, 'c.txt', 'fix: c (WP-3)');
  git(tw, 'cherry-pick', 'fix/wp-3');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-1·WP-2·WP-3', 'integ/dev-1');
  git(main, 'push', '-q', 'origin', 'main');
  // 기차가 들어간 뒤 feature 커밋을 고쳐 amend 했다 — 작성자 정보는 같지만 들어간 사본보다 나중 커밋이라 고친 내용은 올라가지 않았다.
  writeFileSync(join(h, 'c.txt'), 'changed after landing');
  const later = new Date(Date.now() + 3600e3).toISOString();
  gitEnv(h, { GIT_COMMITTER_DATE: later }, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.deepEqual(rows(main), [
    ['integ-dev-1', 'integ-dev-1', 'integ/dev-1', 'ok'],
    ['WP-1', 'WP-1', 'fix/wp-1', 'ok'],
    ['WP-2', 'WP-2', 'fix/wp-2', 'unpushed'],
    ['WP-3', 'WP-3', 'fix/wp-3', 'unpushed'],
  ]);
});

test('worktree-sweep list: 기차 쌓기 트레일러(Stacked-From: <feature SHA>)로 들어간 커밋을 정확히 가린다 — amend 한 커밋은 작성자 정보가 같아도 올리지 않은 것이다 (WP-1643)', (t) => {
  const main = repo(t);
  const tw = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  /** 기차에 옮긴 커밋을 흉내 낸다 — 내용(patch)은 다르게, 작성 시각은 authorDate, 메시지 끝에 트레일러를 단다. */
  const stacked = (file, subject, { authorDate, committerDate, trailer }) => {
    writeFileSync(join(tw, file), `stacked ${subject}`);
    git(tw, 'add', file);
    const extra = { GIT_AUTHOR_DATE: authorDate };
    if (committerDate) extra.GIT_COMMITTER_DATE = committerDate;
    gitEnv(tw, extra, 'commit', '-qm', subject, ...(trailer ? ['-m', `Stacked-From: ${trailer}`] : []));
  };
  const authorDate = (w) => git(w, 'log', '-1', '--format=%aI');
  // (a) 트레일러가 그 커밋 SHA 인 커밋이 main 에 있으면 작성자 정보가 달라도 들어간 것이다.
  const a = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(a, 'a.txt', 'fix: a (WP-1)');
  stacked('a.txt', 'fix: a (WP-1)', { authorDate: '2021-01-01T00:00:00Z', trailer: git(a, 'rev-parse', 'HEAD') });
  // (b) 쌓은 뒤 feature 를 amend 했다 — 작성자 시각·제목이 같고, 들어간 사본(트레일러는 amend 전 SHA)이 더 나중에 커밋됐다.
  const b = addWorktree(main, 'WP-2', 'fix/wp-2');
  commit(b, 'b.txt', 'fix: b (WP-2)');
  const before = git(b, 'rev-parse', 'HEAD');
  writeFileSync(join(b, 'b.txt'), 'amended');
  git(b, 'commit', '-q', '-a', '--amend', '--no-edit');
  const later = new Date(Date.now() + 3600e3).toISOString();
  stacked('b.txt', 'fix: b (WP-2)', { authorDate: authorDate(b), committerDate: later, trailer: before });
  // (c) 트레일러 없는 옛 기차 커밋 — 작성자 정보가 같으면 지금처럼 들어간 것이다.
  const c = addWorktree(main, 'WP-3', 'fix/wp-3');
  commit(c, 'c.txt', 'fix: c (WP-3)');
  stacked('c.txt', 'fix: c (WP-3)', { authorDate: authorDate(c) });
  // (d) 트레일러가 SHA 앞부분만 같으면 그 커밋이 아니다(작성자 정보도 다르다).
  const d = addWorktree(main, 'WP-4', 'fix/wp-4');
  commit(d, 'd.txt', 'fix: d (WP-4)');
  stacked('d.txt', 'fix: d (WP-4)', { authorDate: '2021-01-01T00:00:00Z', trailer: git(d, 'rev-parse', 'HEAD').slice(0, 12) });
  // (e) 커밋 여럿인 feature(C1→C2) — 쌓기는 끝 커밋(C2)만 트레일러로 남기니, C2 와 그 앞 커밋(C1)이 모두 들어간 것이다.
  const e = addWorktree(main, 'WP-5', 'fix/wp-5');
  commit(e, 'e1.txt', 'wip: e 앞 (WP-5)');
  commit(e, 'e2.txt', 'fix: e (WP-5)');
  stacked('e.txt', 'fix: e (WP-5)', { authorDate: authorDate(e), trailer: git(e, 'rev-parse', 'HEAD') });
  // (f) 트레일러 블록이 아닌 본문 줄(뒤에 다른 문단이 이어진다)은 트레일러가 아니다 — 작성자 정보도 다르니 올리지 않은 것이다.
  const f = addWorktree(main, 'WP-6', 'fix/wp-6');
  commit(f, 'f.txt', 'fix: f (WP-6)');
  writeFileSync(join(tw, 'f.txt'), 'quoted');
  git(tw, 'add', 'f.txt');
  gitEnv(tw, { GIT_AUTHOR_DATE: '2021-01-01T00:00:00Z' }, 'commit', '-qm', 'docs: 인용', '-m', `Stacked-From: ${git(f, 'rev-parse', 'HEAD')}`, '-m', '끝 문단');
  // (g) merge 커밋의 트레일러는 보지 않는다(옮긴 커밋은 merge 가 아니다).
  const g = addWorktree(main, 'WP-7', 'fix/wp-7');
  commit(g, 'g.txt', 'fix: g (WP-7)');
  // grep 설정(grep.patternType)이 판정을 바꾸지 않는다 — 메시지 검색(--grep)이 아니라 트레일러를 읽는다.
  git(main, 'config', 'grep.patternType', 'fixed');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-1·WP-2·WP-3·WP-4', '-m', `Stacked-From: ${git(g, 'rev-parse', 'HEAD')}`, 'integ/dev-1');
  git(main, 'push', '-q', 'origin', 'main');
  assert.deepEqual(rows(main), [
    ['integ-dev-1', 'integ-dev-1', 'integ/dev-1', 'ok'],
    ['WP-1', 'WP-1', 'fix/wp-1', 'ok'],
    ['WP-2', 'WP-2', 'fix/wp-2', 'unpushed'],
    ['WP-3', 'WP-3', 'fix/wp-3', 'ok'],
    ['WP-4', 'WP-4', 'fix/wp-4', 'unpushed'],
    ['WP-5', 'WP-5', 'fix/wp-5', 'ok'],
    ['WP-6', 'WP-6', 'fix/wp-6', 'unpushed'],
    ['WP-7', 'WP-7', 'fix/wp-7', 'unpushed'],
  ]);
});

test('worktree-sweep list·remove: 같은 키라도 <키>.dir 가 다른 폴더를 가리키는 작업은 이 워크트리 것이 아니다 — running 으로 보지 않고 결과도 지우지 않는다 (WP-1637)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-10', 'fix/wp-10');
  // 아직 안 들어간 기차 — WP-10 이 첫 이슈라 기차 게이트를 키 WP-10 으로 띄웠다.
  const tw = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  startJob(t, main, 'WP-10', tw);
  assert.deepEqual(rows(main), [['WP-10', 'WP-10', 'fix/wp-10', 'ok']]);
  assert.equal(bg(main, 'stop', 'WP-10').stdout, 'ok\n');

  // 기차 게이트가 끝나 결과를 남겼다 — 기차 쪽이 아직 읽지 않았다.
  put(state(main, 'jobs', 'WP-10.exit'), '0\n');
  put(state(main, 'jobs', 'WP-10.log'), 'gate log');
  put(state(main, 'jobs', 'WP-10.dir'), `${realpathSync(tw)}\n`);
  const r = sweep(['remove', main, w, 'WP-10']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(existsSync(w), false);
  for (const e of ['exit', 'log', 'dir']) assert.equal(existsSync(state(main, 'jobs', `WP-10.${e}`)), true, e);

  // notes-only — <키>.dir 가 있는 폴더를 가리키면 그 작업 결과는 남기고, .dir 가 없는(옛) 작업 파일은 지금처럼 지운다.
  put(state(main, 'notes', 'WP-11.md'));
  put(state(main, 'jobs', 'WP-11.exit'), '0\n');
  put(state(main, 'jobs', 'WP-11.dir'), `${realpathSync(tw)}\n`);
  put(state(main, 'notes', 'WP-12.md'));
  put(state(main, 'jobs', 'WP-12.exit'), '0\n');
  const n = sweep(['remove', main, '-', 'WP-11,WP-12']);
  assert.equal(n.status, 0, n.stderr + n.stdout);
  for (const k of ['WP-11', 'WP-12']) assert.equal(existsSync(state(main, 'notes', `${k}.md`)), false, k);
  assert.equal(existsSync(state(main, 'jobs', 'WP-11.exit')), true);
  assert.equal(existsSync(state(main, 'jobs', 'WP-12.exit')), false);
});

test('worktree-sweep list·remove: 다른 키로 띄운 백그라운드 작업이라도 그 워크트리에서 돌면 running 이고 지우지 않는다 (WP-1637)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  commit(w, 'a.txt', 'feat: a (WP-5)');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-5', 'integ/dev-1');
  git(main, 'push', '-q', 'origin', 'main');
  // 기차 게이트는 첫 이슈 키로 띄운다.
  startJob(t, main, 'WP-5', w);
  assert.deepEqual(rows(main), [['integ-dev-1', 'integ-dev-1', 'integ/dev-1', 'running']]);
  const r = sweep(['remove', main, w, 'integ-dev-1']);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  assert.equal(r.stdout, `kept ${w}: 백그라운드 작업 도는 중\n`);
  assert.equal(existsSync(w), true);
  assert.equal(bg(main, 'status', 'WP-5').stdout, 'running\n');
});

test('worktree-sweep list·remove: 워크트리의 하위 폴더에서 띄운 작업도 그 워크트리의 것이다 — 이웃 워크트리(WP-3 과 WP-30)는 섞지 않는다 (WP-1643)', (t) => {
  const main = repo(t);
  const sub = (w, ...p) => {
    const d = join(w, ...p);
    mkdirSync(d, { recursive: true });
    return d;
  };
  // 같은 키(WP-1) 작업을 하위 폴더에서 띄웠다.
  const w1 = addWorktree(main, 'WP-1', 'fix/wp-1');
  startJob(t, main, 'WP-1', sub(w1, 'apps', 'x'));
  // 다른 키(WP-77 — 기차 게이트처럼) 작업을 하위 폴더에서 띄웠다.
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  startJob(t, main, 'WP-77', sub(w2, 'apps', 'y'));
  // 이웃 WP-30 의 작업은 WP-3 의 것이 아니다(경로 앞부분만 같다).
  addWorktree(main, 'WP-3', 'fix/wp-3');
  const w30 = addWorktree(main, 'WP-30', 'fix/wp-30');
  startJob(t, main, 'WP-88', sub(w30, 'apps'));
  assert.deepEqual(rows(main), [
    ['WP-1', 'WP-1', 'fix/wp-1', 'running'],
    ['WP-2', 'WP-2', 'fix/wp-2', 'running'],
    ['WP-3', 'WP-3', 'fix/wp-3', 'ok'],
    ['WP-30', 'WP-30', 'fix/wp-30', 'running'],
  ]);
  const r = sweep(['remove', main, w1, 'WP-1']);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  assert.equal(r.stdout, `kept ${w1}: 백그라운드 작업 도는 중\n`);
  assert.equal(bg(main, 'status', 'WP-1').stdout, 'running\n');
});

test('worktree-sweep remove -: notes 만 남은 이슈·기차의 로컬 브랜치도 지운다 — 올리지 않은 커밋이 있으면 아무것도 지우지 않고, 다른 워크트리에 체크아웃된 브랜치는 건드리지 않는다 (WP-1643)', (t) => {
  const main = repo(t);
  // WP-6: 들어간 브랜치(fix/wp-6)·다시 시작한 브랜치(fix/wp-6-2)는 지우고, WP-60 의 브랜치(fix/wp-60)는 남긴다.
  branchWithCommit(main, 'fix/wp-6', 'a.txt', 'fix: a (WP-6)');
  git(main, 'cherry-pick', 'fix/wp-6');
  git(main, 'push', '-q', 'origin', 'main');
  git(main, 'branch', 'fix/wp-6-2', 'origin/main');
  branchWithCommit(main, 'fix/wp-60', 'b.txt', 'fix: b (WP-60)');
  put(state(main, 'notes', 'WP-6.md'));
  put(state(main, 'jobs', 'WP-6.exit'), '0\n');
  const r = sweep(['remove', main, '-', 'WP-6']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.stdout, 'removed - WP-6\n');
  assert.equal(branchExists(main, 'fix/wp-6'), false);
  assert.equal(branchExists(main, 'fix/wp-6-2'), false);
  assert.equal(branchExists(main, 'fix/wp-60'), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-6.md')), false);
  assert.equal(existsSync(state(main, 'jobs', 'WP-6.exit')), false);

  // WP-7: 올리지 않은 커밋이 있는 브랜치가 하나라도 있으면 notes·작업 파일·다른 브랜치도 지우지 않고 exit 3.
  git(main, 'branch', 'fix/wp-7', 'origin/main');
  branchWithCommit(main, 'feat/wp-7-2', 'c.txt', 'fix: c (WP-7)');
  put(state(main, 'notes', 'WP-7.md'));
  put(state(main, 'jobs', 'WP-7.exit'), '0\n');
  const k = sweep(['remove', main, '-', 'WP-7']);
  assert.equal(k.status, 3, k.stderr + k.stdout);
  assert.equal(k.stdout, 'kept - WP-7: 올리지 않은 커밋 1개(feat/wp-7-2)\n');
  assert.equal(branchExists(main, 'fix/wp-7'), true);
  assert.equal(branchExists(main, 'feat/wp-7-2'), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-7.md')), true);
  assert.equal(existsSync(state(main, 'jobs', 'WP-7.exit')), true);

  // WP-8: .claude/worktrees 밖 다른 워크트리에 체크아웃된 브랜치는 올리지 않은 커밋이 있어도 보지도 지우지도 않는다.
  const other = join(main, '..', 'elsewhere-8');
  git(main, 'worktree', 'add', '-q', other, '-b', 'fix/wp-8', 'origin/main');
  commit(other, 'd.txt', 'fix: d (WP-8)');
  put(state(main, 'notes', 'WP-8.md'));
  const o = sweep(['remove', main, '-', 'WP-8']);
  assert.equal(o.status, 0, o.stderr + o.stdout);
  assert.equal(o.stdout, 'removed - WP-8\n');
  assert.equal(branchExists(main, 'fix/wp-8'), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-8.md')), false);

  // 들어간 기차의 notes-only(integ-dev-2) — 로컬 기차 브랜치 integ/dev-2 를 지운다.
  branchWithCommit(main, 'integ/dev-2', 'e.txt', 'feat: e (WP-20)');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-20', 'integ/dev-2');
  git(main, 'push', '-q', 'origin', 'main');
  put(state(main, 'notes', 'integ-dev-2.md'));
  // WP-7 notes 는 위에서 남겼다.
  assert.deepEqual(rows(main), [['integ-dev-2', '-', '-', 'notes-only'], ['WP-7', '-', '-', 'notes-only']]);
  const g = sweep(['remove', main, '-', 'integ-dev-2']);
  assert.equal(g.status, 0, g.stderr + g.stdout);
  assert.equal(branchExists(main, 'integ/dev-2'), false);
  assert.equal(existsSync(state(main, 'notes', 'integ-dev-2.md')), false);

  // 들어가지 않은 기차의 notes-only — list 뒤에 바뀌었거나 직접 불러도 remove 가 다시 보고 아무것도 지우지 않는다.
  // push 한(올리지 않은 커밋이 없는) 기차 integ/dev-3 과 브랜치가 아예 없는 integ-dev-4(확인할 수 없음).
  branchWithCommit(main, 'integ/dev-3', 'h.txt', 'feat: h (WP-30)');
  git(main, 'push', '-q', 'origin', 'integ/dev-3');
  for (const n of ['integ-dev-3', 'integ-dev-4']) {
    put(state(main, 'notes', `${n}.md`));
    put(state(main, 'jobs', `${n}.exit`), '0\n');
    const u = sweep(['remove', main, '-', n]);
    assert.equal(u.status, 3, u.stderr + u.stdout);
    assert.equal(u.stdout, `kept - ${n}: 기차가 아직 main 에 들어가지 않았다\n`);
    assert.equal(existsSync(state(main, 'notes', `${n}.md`)), true, n);
    assert.equal(existsSync(state(main, 'jobs', `${n}.exit`)), true, n);
  }
  assert.equal(branchExists(main, 'integ/dev-3'), true);
});

test('worktree-sweep remove -: 그 키의 워크트리가 생겼으면 notes 를 지우지 않고 exit 3 (WP-1637)', (t) => {
  const main = repo(t);
  put(state(main, 'notes', 'WP-5.md'));
  assert.deepEqual(rows(main), [['WP-5', '-', '-', 'notes-only']]);
  // list 와 remove 사이에 같은 이슈를 다시 시작했다.
  const w = addWorktree(main, 'WP-5', 'fix/wp-5');
  const r = sweep(['remove', main, '-', 'WP-5']);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  // 경로는 git 이 적은 모양(실제 경로일 수 있다)이라 끝 이름만 맞춘다.
  assert.match(r.stdout, /^kept - WP-5: 워크트리가 있다\(\/.+\/\.claude\/worktrees\/WP-5\)\n$/);
  assert.equal(existsSync(state(main, 'notes', 'WP-5.md')), true);
  assert.equal(existsSync(w), true);
});

test('worktree-sweep remove: 워크트리·로컬 브랜치·notes·evidence·jobs·seen·sweep(정리 보류 기록) 을 지우고 원격 브랜치와 다른 이슈 것은 남긴다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(w, 'a.txt', 'fix: a (WP-1)');
  git(w, 'push', '-q', 'origin', 'fix/wp-1');
  put(join(w, 'node_modules', 'a.js'));
  for (const k of ['WP-1', 'WP-11']) {
    put(state(main, 'notes', `${k}.md`));
    put(state(main, 'evidence', k, 'shot.png'));
    put(state(main, 'jobs', `${k}.exit`), '0\n');
    put(state(main, 'seen', k));
    put(state(main, 'sweep', k), '올리지 않은 커밋\n');
    put(state(main, 'wf-wait', k), '2026-11-25T00:00:00Z\n');
  }
  // 이 세션이 그 워크트리 안에 있어도(부른 곳이 워크트리) 지운다.
  const r = spawnSync(join(scripts, 'worktree-sweep'), ['remove', main, w, 'WP-1'], { cwd: w, encoding: 'utf8', env: env() });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `removed ${w}\n`);
  assert.equal(existsSync(w), false);
  assert.equal(branchExists(main, 'fix/wp-1'), false);
  assert.match(git(main, 'ls-remote', 'origin', 'fix/wp-1'), /refs\/heads\/fix\/wp-1/);
  for (const p of [['notes', 'WP-1.md'], ['evidence', 'WP-1'], ['jobs', 'WP-1.exit'], ['seen', 'WP-1'], ['sweep', 'WP-1'], ['wf-wait', 'WP-1']]) {
    assert.equal(existsSync(state(main, ...p)), false, p.join('/'));
  }
  for (const p of [['notes', 'WP-11.md'], ['evidence', 'WP-11'], ['jobs', 'WP-11.exit'], ['seen', 'WP-11'], ['sweep', 'WP-11'], ['wf-wait', 'WP-11']]) {
    assert.equal(existsSync(state(main, ...p)), true, p.join('/'));
  }
});

test('worktree-sweep remove: 커밋 안 한 변경·잠김이면 지우지 않고 kept <경로>: <이유> 로 exit 3', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-2', 'fix/wp-2');
  writeFileSync(join(w, 'new.txt'), 'x');
  // 끝난 작업 파일 — 남길 때는 백그라운드 작업 파일도 건드리지 않는다(검사가 bg-job 보다 먼저).
  put(state(main, 'jobs', 'WP-2.exit'), '0\n');
  const r = sweep(['remove', main, w, 'WP-2']);
  assert.equal(r.status, 3);
  assert.equal(r.stdout, `kept ${w}: 커밋 안 한 변경 1개\n`);
  assert.equal(existsSync(join(w, 'new.txt')), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-2.md')), true);
  assert.equal(existsSync(state(main, 'jobs', 'WP-2.exit')), true);

  const w3 = addWorktree(main, 'WP-3', 'fix/wp-3');
  git(main, 'worktree', 'lock', '.claude/worktrees/WP-3');
  put(state(main, 'jobs', 'WP-3.exit'), '0\n');
  const l = sweep(['remove', main, w3, 'WP-3']);
  assert.equal(l.status, 3);
  assert.match(l.stdout, /^kept .+: .+/);
  assert.equal(existsSync(w3), true);
  assert.equal(existsSync(state(main, 'jobs', 'WP-3.exit')), true);
});

test('worktree-sweep remove: 올리지 않은 커밋이 있으면 워크트리·브랜치를 지우지 않고 exit 3, 같은 patch 가 origin/main 에 들어간 feature 브랜치는 지운다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  commit(w, 'a.txt', 'fix: a (WP-1)');
  commit(w, 'b.txt', 'fix: b (WP-1)');
  put(state(main, 'jobs', 'WP-1.exit'), '0\n');
  const r = sweep(['remove', main, w, 'WP-1']);
  assert.equal(r.status, 3);
  assert.equal(r.stdout, `kept ${w}: 올리지 않은 커밋 2개\n`);
  assert.equal(existsSync(w), true);
  assert.equal(git(main, 'rev-parse', '--verify', 'refs/heads/fix/wp-1').length > 0, true);
  assert.equal(existsSync(state(main, 'notes', 'WP-1.md')), true);
  assert.equal(existsSync(state(main, 'jobs', 'WP-1.exit')), true);

  // 기차 흐름 — feature 커밋을 기차에 cherry-pick 하고 기차를 merge 로 들여보냈다(feature·기차 브랜치 모두 원격에 없다).
  const f = addWorktree(main, 'WP-2', 'fix/wp-2');
  commit(f, 'c.txt', 'fix: c (WP-2)');
  const tw = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  git(tw, 'cherry-pick', 'fix/wp-2');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-2', 'integ/dev-1');
  git(main, 'push', '-q', 'origin', 'main');
  const g = sweep(['remove', main, f, 'WP-2']);
  assert.equal(g.status, 0, g.stderr + g.stdout);
  assert.equal(existsSync(f), false);
  const i = sweep(['remove', main, tw, 'integ-dev-1']);
  assert.equal(i.status, 0, i.stderr + i.stdout);
  assert.equal(existsSync(tw), false);
});

test('worktree-sweep remove: 백그라운드 작업이 돌고 있으면 끝내지 않고 지우지도 않고 exit 3 — 끝난 작업은 파일을 지우고 워크트리를 지운다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-5', 'fix/wp-5');
  // 기차는 첫 키로 작업을 띄우므로 키 중 하나라도 돌면 남긴다.
  startJob(t, main, 'WP-5', w);
  const r = sweep(['remove', main, w, 'WP-4,WP-5']);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  assert.equal(r.stdout, `kept ${w}: 백그라운드 작업 도는 중\n`);
  assert.equal(existsSync(w), true);
  assert.equal(bg(main, 'status', 'WP-5').stdout, 'running\n');

  assert.equal(bg(main, 'stop', 'WP-5').status, 0);
  put(state(main, 'jobs', 'WP-5.exit'), '1\n');
  put(state(main, 'jobs', 'WP-5.log'), 'log');
  const d = sweep(['remove', main, w, 'WP-5']);
  assert.equal(d.status, 0, d.stderr + d.stdout);
  assert.equal(existsSync(w), false);
  for (const e of ['exit', 'log', 'pid']) assert.equal(existsSync(state(main, 'jobs', `WP-5.${e}`)), false, e);
});

test('worktree-sweep remove: 들어간 기차 워크트리는 기차 이름 하나로 워크트리·로컬 기차 브랜치·기차 notes 를 지우고 실린 이슈 notes 는 남긴다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'integ-dev-1', 'integ/dev-1');
  commit(w, 'a.txt', 'feat: a (WP-12)');
  git(w, 'push', '-q', 'origin', 'integ/dev-1');
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge: 통합 WP-12', 'integ/dev-1');
  git(main, 'push', '-q', 'origin', 'main');
  for (const n of ['WP-12', 'integ-dev-1', 'integ-dev-2']) put(state(main, 'notes', `${n}.md`));
  const r = sweep(['remove', main, w, 'integ-dev-1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(w), false);
  assert.equal(branchExists(main, 'integ/dev-1'), false);
  assert.match(git(main, 'ls-remote', 'origin', 'integ/dev-1'), /refs\/heads\/integ\/dev-1/);
  assert.equal(existsSync(state(main, 'notes', 'integ-dev-1.md')), false);
  for (const n of ['WP-12', 'integ-dev-2']) assert.equal(existsSync(state(main, 'notes', `${n}.md`)), true, n);
});

test('worktree-sweep remove: 손으로 지운 워크트리 폴더도 등록을 지우고 브랜치를 지운다 — notes-only(-)는 notes 만 지운다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-7', 'fix/wp-7');
  rmSync(w, { recursive: true, force: true });
  // 같이 손으로 지운 다른 워크트리의 등록은 남긴다(전역 git worktree prune 을 하지 않는다).
  const w70 = addWorktree(main, 'WP-70', 'fix/wp-70');
  rmSync(w70, { recursive: true, force: true });
  assert.deepEqual(rows(main), [['WP-7', 'WP-7', 'fix/wp-7', 'ok'], ['WP-70', 'WP-70', 'fix/wp-70', 'ok']]);
  const r = sweep(['remove', main, w, 'WP-7']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(git(main, 'worktree', 'list', '--porcelain'), /WP-7\n/);
  assert.match(git(main, 'worktree', 'list', '--porcelain'), /WP-70/);
  assert.equal(branchExists(main, 'fix/wp-7'), false);

  put(state(main, 'notes', 'WP-8.md'));
  put(state(main, 'notes', 'WP-80.md'));
  const n = sweep(['remove', main, '-', 'WP-8']);
  assert.equal(n.status, 0, n.stderr);
  assert.equal(n.stdout, 'removed - WP-8\n');
  assert.equal(existsSync(state(main, 'notes', 'WP-8.md')), false);
  assert.equal(existsSync(state(main, 'notes', 'WP-80.md')), true);
});

test('worktree-sweep remove: 다른 워크트리에서 체크아웃된 브랜치는 지우지 못해도 경고만 하고 워크트리는 지운다', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-9', 'fix/wp-9');
  // 같은 브랜치를 다른 워크트리에서도 쓰는 경우(--force 로 두 번 체크아웃)
  git(main, 'worktree', 'add', '-q', '-f', join(main, '..', 'other'), 'fix/wp-9');
  const r = sweep(['remove', main, w, 'WP-9']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(w), false);
  assert.match(r.stderr, /fix\/wp-9/);
  assert.equal(readFileSync(join(main, '..', 'other', '.gitignore'), 'utf8').length > 0, true);
});

test('worktree-sweep: 사용법 오류·등록 안 된 경로·이상한 키·.claude/worktrees 밖 경로면 exit 2', (t) => {
  const main = repo(t);
  assert.equal(sweep([]).status, 2);
  assert.equal(sweep(['list']).status, 2);
  assert.equal(sweep(['list', main]).status, 2);
  assert.equal(sweep(['list', join(main, 'nope'), 'WP', 'dev']).status, 2);
  assert.equal(sweep(['list', main, 'W/P', 'dev']).status, 2);
  assert.equal(sweep(['list', main, 'WP', 'a/b']).status, 2);
  assert.equal(sweep(['list', main, 'WP', 'me']).status, 2);
  assert.equal(sweep(['prune', main]).status, 2);
  assert.equal(sweep(['remove', main, join(main, '.claude', 'worktrees', 'WP-1'), 'WP-1']).status, 2);
  const w = addWorktree(main, 'WP-2', 'fix/wp-2');
  // 끝 이름만 같은 다른 곳의 경로는 받지 않는다.
  const other = join(main, '..', 'other', '.claude', 'worktrees', 'WP-2');
  mkdirSync(other, { recursive: true });
  assert.equal(sweep(['remove', main, other, 'WP-2']).status, 2);
  assert.equal(sweep(['remove', main, join(main, '..', 'gone', '.claude', 'worktrees', 'WP-2'), 'WP-2']).status, 2);
  assert.equal(sweep(['remove', main, '.claude/worktrees/WP-2', 'WP-2']).status, 2, '부른 곳 기준 상대 경로 — 여기는 MAIN 이 아니다');
  assert.equal(sweep(['remove', main, w, '../x']).status, 2);
  assert.equal(sweep(['remove', main, w, '']).status, 2);
  assert.equal(sweep(['remove', main, w]).status, 2);
  assert.equal(existsSync(w), true);
});

test('worktree-sweep remove: 부른 곳 기준 상대 경로·끝 /·..·심볼릭 링크로 적어도 정규화해 등록된 경로와 같으면 지운다', (t) => {
  const main = repo(t);
  const w1 = addWorktree(main, 'WP-1', 'fix/wp-1');
  const a = spawnSync(join(scripts, 'worktree-sweep'), ['remove', main, '.claude/worktrees/WP-1/', 'WP-1'], { cwd: main, encoding: 'utf8', env: env() });
  assert.equal(a.status, 0, a.stderr + a.stdout);
  assert.equal(existsSync(w1), false);
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  const b = sweep(['remove', main, join(main, '.claude', 'worktrees', '..', 'worktrees', 'WP-2'), 'WP-2']);
  assert.equal(b.status, 0, b.stderr + b.stdout);
  assert.equal(existsSync(w2), false);
  // MAIN 을 가리키는 심볼릭 링크로 적은 경로, 폴더를 손으로 지운 경우도 같다.
  const w3 = addWorktree(main, 'WP-3', 'fix/wp-3');
  const link = join(main, '..', 'link');
  symlinkSync(main, link);
  rmSync(w3, { recursive: true, force: true });
  const c = sweep(['remove', main, join(link, '.claude', 'worktrees', 'WP-3'), 'WP-3']);
  assert.equal(c.status, 0, c.stderr + c.stdout);
  assert.doesNotMatch(git(main, 'worktree', 'list', '--porcelain'), /WP-3/);
});

/** 프로세스 pid 의 세션 키 "<pid>-<시작 시각>" — gw-lib 의 gw_proc_key 와 같은 모양(UTC·C 로캘, 공백·콜론은 _)이다. */
function procKey(pid) {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, TZ: 'UTC0', LC_ALL: 'C' } });
  assert.equal(r.status, 0, r.stderr);
  return `${pid}-${r.stdout.trim().replace(/[ :]+/g, '_')}`;
}

/** 저장소 잠금(state/sweep.lock) 폴더를 주인 키 owner 로 미리 만들어 쥔다. */
function holdSweepLock(main, owner) {
  put(state(main, 'sweep.lock', 'owner'), `${owner}\n`);
}

test('worktree-sweep remove: 살아 있는 주인이 쥔 저장소 잠금을 못 잡으면 아무것도 지우지 않고 kept <경로>: 다른 정리가 도는 중 exit 3 (WP-2398)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  // 시험 프로세스 자신이 주인 — 살아 있어 넘겨받을 수 없다.
  holdSweepLock(main, procKey(process.pid));
  const r = sweep(['remove', main, w, 'WP-1'], { GW_SWEEP_LOCK_TRIES: '2' });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout, `kept ${w}: 다른 정리가 도는 중\n`);
  assert.equal(existsSync(w), true);
  assert.equal(branchExists(main, 'fix/wp-1'), true);
  assert.equal(existsSync(state(main, 'notes', 'WP-1.md')), true);
  // 못 잡은 쪽은 남의 잠금을 지우지 않는다.
  assert.equal(existsSync(state(main, 'sweep.lock', 'owner')), true);
});

test('worktree-sweep remove -: notes-only 대상도 같은 잠금 문구로 남기고 notes 를 지우지 않는다 (WP-2398)', (t) => {
  const main = repo(t);
  put(state(main, 'notes', 'WP-8.md'));
  holdSweepLock(main, procKey(process.pid));
  const r = sweep(['remove', main, '-', 'WP-8,WP-9'], { GW_SWEEP_LOCK_TRIES: '2' });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout, 'kept - WP-8,WP-9: 다른 정리가 도는 중\n');
  assert.equal(existsSync(state(main, 'notes', 'WP-8.md')), true);
});

test('worktree-sweep remove: GW_SWEEP_LOCK_TRIES 가 숫자가 아니거나 비어도 기본값처럼 동작한다 — 잠금이 비어 있으면 잡음 없이 removed (WP-2398)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  const r = sweep(['remove', main, w, 'WP-1'], { GW_SWEEP_LOCK_TRIES: 'abc' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `removed ${w}\n`);
  assert.equal(r.stderr, '');
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  const e = sweep(['remove', main, w2, 'WP-2'], { GW_SWEEP_LOCK_TRIES: '' });
  assert.equal(e.status, 0, e.stderr);
  assert.equal(e.stdout, `removed ${w2}\n`);
  assert.equal(e.stderr, '');
});

test('worktree-sweep remove: 주인이 죽은 잠금은 넘겨받아 지우고, 끝난 뒤 sweep.lock 폴더를 남기지 않는다 (WP-2398)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  // 없는 pid(pid_max 보다 큰 값)가 주인 — 죽은 주인의 잠금이다.
  holdSweepLock(main, '4194999-Mon_Jan__1_00_00_00_2001');
  const r = sweep(['remove', main, w, 'WP-1'], { GW_SWEEP_LOCK_TRIES: '2' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `removed ${w}\n`);
  assert.equal(existsSync(w), false);
  assert.equal(existsSync(state(main, 'sweep.lock')), false);
  // 남길 때(exit 3)도 자기가 잡은 잠금은 풀어 둔다 — 로컬 브랜치에 올리지 않은 커밋이 있는 notes-only.
  branchWithCommit(main, 'fix/wp-5', 'a.txt', 'fix: a (WP-5)');
  put(state(main, 'notes', 'WP-5.md'));
  const k = sweep(['remove', main, '-', 'WP-5']);
  assert.equal(k.status, 3, k.stderr);
  assert.equal(existsSync(state(main, 'sweep.lock')), false);
});

/**
 * 'worktree remove' 로 부르면 fakeAction 을 한 번 하고 실제 git 으로 넘기는 가짜 git 을 만들어, sweep() 의 env 에 더할 PATH 를 돌려준다
 * — 정리가 잠금 안에서 워크트리를 지우는 순간(trap 이 이미 걸린 뒤)에 owner 를 바꾸거나 지우는 데 쓴다.
 */
function fakeGitPath(t, fakeAction) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-fakegit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const p = join(dir, 'git');
  writeFileSync(p, `#!/bin/sh\ncase " $* " in *" worktree remove "*) ${fakeAction} ;; esac\nexec "${real}" "$@"\n`);
  chmodSync(p, 0o755);
  return `${dir}:${process.env.PATH}`;
}

test('worktree-sweep remove: 정리 도중 잠금이 다른 주인에게 넘어갔으면 끝날 때 그 새 주인의 sweep.lock 을 지우지 않는다 (WP-2712)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  const owner = state(main, 'sweep.lock', 'owner');
  const fakePath = fakeGitPath(t, `printf 'other-owner-key\\n' > "${owner}"`);
  // 임시 파일(_ws_mlf)이 어디에 남는지 보려고 TMPDIR 을 비어 있는 폴더로 고정한다.
  const tmp = mkdtempSync(join(tmpdir(), 'gw-sweeptmp-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const r = sweep(['remove', main, w, 'WP-1'], { PATH: fakePath, TMPDIR: tmp });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `removed ${w}\n`);
  // 새 주인의 잠금은 그대로 남는다.
  assert.equal(readFileSync(state(main, 'sweep.lock', 'owner'), 'utf8'), 'other-owner-key\n');
  // 임시 파일(mktemp 이름 tmp.*)은 owner 와 상관없이 지운다 — 다른 도구가 TMPDIR 에 남긴 파일은 보지 않는다.
  assert.deepEqual(readdirSync(tmp).filter((n) => n.startsWith('tmp.')), []);
});

test('worktree-sweep remove: 내가 잡은 sweep.lock 은 끝날 때 풀리고, owner 파일이 없으면 오류 없이 끝나되 잠금 폴더는 남긴다 (WP-2712)', (t) => {
  const main = repo(t);
  const w = addWorktree(main, 'WP-1', 'fix/wp-1');
  const r = sweep(['remove', main, w, 'WP-1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(state(main, 'sweep.lock')), false);
  // 정리 도중 owner 파일이 사라져도 오류 없이 끝나고, 내 것인지 확인할 수 없으니 엄격 일치라 잠금 폴더는 지우지 않는다.
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  const e = sweep(['remove', main, w2, 'WP-2'], { PATH: fakeGitPath(t, `rm -f "${state(main, 'sweep.lock', 'owner')}"`) });
  assert.equal(e.status, 0, e.stderr);
  assert.equal(e.stdout, `removed ${w2}\n`);
  assert.equal(existsSync(state(main, 'sweep.lock')), true);
});

test('worktree-sweep remove: 같은 저장소에 remove 둘을 동시에 띄우면 잠금이 풀릴 때까지 기다렸다 차례로 모두 removed 로 끝난다 (WP-2398)', async (t) => {
  const main = repo(t);
  const w1 = addWorktree(main, 'WP-1', 'fix/wp-1');
  const w2 = addWorktree(main, 'WP-2', 'fix/wp-2');
  // 잠금을 시험이 먼저 쥔다 — 살아 있는 주인(sleep)이 끝나면 풀린 것으로 본다.
  const sleeper = spawn('sleep', ['60']);
  t.after(() => sleeper.kill());
  await new Promise((ok) => sleeper.once('spawn', ok));
  holdSweepLock(main, procKey(sleeper.pid));
  const run = (w, key) => new Promise((ok) => {
    const p = spawn(join(scripts, 'worktree-sweep'), ['remove', main, w, key], { env: env({ GW_SWEEP_LOCK_TRIES: '200' }) });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => ok({ code, out, err }));
  });
  let done = 0;
  const runs = [run(w1, 'WP-1'), run(w2, 'WP-2')].map((p) => p.then((r) => { done += 1; return r; }));
  // 잠금이 쥐어져 있는 동안은 둘 다 기다린다.
  await new Promise((ok) => setTimeout(ok, 700));
  assert.equal(done, 0);
  assert.equal(existsSync(w1) && existsSync(w2), true);
  sleeper.kill();
  const [a, b] = await Promise.all(runs);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);
  assert.equal(a.out, `removed ${w1}\n`);
  assert.equal(b.out, `removed ${w2}\n`);
  assert.equal(existsSync(w1) || existsSync(w2), false);
  assert.equal(existsSync(state(main, 'sweep.lock')), false);
});

test('worktree-sweep list: 저장소 잠금을 쓰지 않는다 — 다른 정리가 잠금을 쥐고 있어도 후보를 낸다 (WP-2398)', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-1', 'fix/wp-1');
  holdSweepLock(main, procKey(process.pid));
  assert.deepEqual(rows(main), [['WP-1', 'WP-1', 'fix/wp-1', 'ok']]);
  assert.equal(existsSync(state(main, 'sweep.lock', 'owner')), true);
});

test('worktree-sweep list: AI 폴더 저장소에서는 notes 없는 이슈 워크트리도 낸다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const wt = addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.split('\n').includes(`WP-1\t${wt}\tfix/wp-1\tok`), r.stdout);
});

test('worktree-sweep list: AI 폴더 저장소에서 <이슈 키>-<영문 접미사> 워크트리는 그 이슈 키로 낸다 — 숫자 접미사·다른 프로젝트 키는 내지 않는다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const plan = addWorktree(main, 'WP-2034-plan', 'plan/wp-2034');
  const before = addWorktree(main, 'WP-7-before', 'x/wp-7-before');
  addWorktree(main, 'WP-8-2', 'x/wp-8-2');
  addWorktree(main, 'EIS-1-plan', 'x/eis-1-plan');
  put(state(main, 'notes', 'WP-2034.md'));
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean).sort(), [
    `WP-2034\t${plan}\tplan/wp-2034\tok`,
    `WP-7\t${before}\tx/wp-7-before\tok`,
  ]);
});

test('worktree-sweep list: AI 폴더 밖 MAIN 은 notes 없는 이슈 워크트리·접미사 워크트리를 내지 않는다 (WP-2705)', (t) => {
  const main = repo(t);
  addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  addWorktree(main, 'WP-2034-plan', 'plan/wp-2034');
  addWorktree(main, 'WP-7-before', 'x/wp-7-before');
  assert.deepEqual(rows(main), []);
});

test('worktree-sweep list: 심볼릭 링크로 부른 AI 폴더 저장소도 실제 경로로 판정한다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  const link = join(dirname(dirname(dirname(main))), 'link-main');
  symlinkSync(main, link);
  const r = sweep(['list', link, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^WP-1\t.*\tfix\/wp-1\tok$/m);
});

test('worktree-sweep remove: 접미사 워크트리를 지울 때 <키> 워크트리가 있으면 그 키의 notes·seen 은 남기고, 없으면 지운다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  addWorktree(main, 'WP-5', 'fix/wp-5');
  const plan5 = addWorktree(main, 'WP-5-plan', 'plan/wp-5');
  put(state(main, 'seen', 'WP-5'));
  put(state(main, 'evidence', 'WP-5', 'shot.png'));
  put(state(main, 'wf-wait', 'WP-5'));
  put(state(main, 'jobs', 'WP-5.log'));
  put(state(main, 'jobs', 'WP-5.exit'), '0');
  const r = sweep(['remove', main, plan5, 'WP-5']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^removed /);
  assert.ok(!existsSync(plan5));
  assert.ok(existsSync(state(main, 'notes', 'WP-5.md')));
  assert.ok(existsSync(state(main, 'seen', 'WP-5')));
  assert.ok(existsSync(state(main, 'evidence', 'WP-5', 'shot.png')));
  assert.ok(existsSync(state(main, 'wf-wait', 'WP-5')));
  assert.ok(existsSync(state(main, 'jobs', 'WP-5.log')));
  assert.ok(existsSync(state(main, 'jobs', 'WP-5.exit')));

  const plan6 = addWorktree(main, 'WP-6-plan', 'plan/wp-6');
  put(state(main, 'notes', 'WP-6.md'));
  const r2 = sweep(['remove', main, plan6, 'WP-6']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(!existsSync(state(main, 'notes', 'WP-6.md')));
});

/** 끝난 bg-job 기록(<키>.dir·exit·log)을 남긴다 — dir 은 작업 폴더의 실제 경로. */
function finishedJob(main, key, dir) {
  put(state(main, 'jobs', `${key}.dir`), realpathSync(dir));
  put(state(main, 'jobs', `${key}.exit`), '0');
  put(state(main, 'jobs', `${key}.log`));
}

test('worktree-sweep remove: 접미사 워크트리를 지울 때 <키> 워크트리가 있어도 그 접미사 워크트리에서 돈 끝난 bg-job 은 지우고, <키> 워크트리의 작업은 남긴다 (WP-2705 리뷰 후속)', (t) => {
  const main = aiRepo(t);
  const wt5 = addWorktree(main, 'WP-5', 'fix/wp-5');
  const plan5 = addWorktree(main, 'WP-5-plan', 'plan/wp-5');
  finishedJob(main, 'WP-5', plan5);
  const r = sweep(['remove', main, plan5, 'WP-5']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!existsSync(state(main, 'jobs', 'WP-5.dir')));
  assert.ok(!existsSync(state(main, 'jobs', 'WP-5.exit')));
  assert.ok(existsSync(state(main, 'notes', 'WP-5.md')));

  const plan5b = addWorktree(main, 'WP-5-before', 'before/wp-5');
  finishedJob(main, 'WP-5', wt5);
  const r2 = sweep(['remove', main, plan5b, 'WP-5']);
  assert.equal(r2.status, 0, r2.stderr + r2.stdout);
  assert.ok(existsSync(state(main, 'jobs', 'WP-5.dir')));
  assert.ok(existsSync(state(main, 'jobs', 'WP-5.exit')));
});

test('worktree-sweep remove: 임시 워크트리는 remove 도 24시간·원격에 없는 커밋을 다시 보고 아니면 거절한다 (WP-2705 리뷰 후속)', (t) => {
  const main = aiRepo(t);
  const fresh = addDetached(main, 'mainfix');
  const r = sweep(['remove', main, fresh, 'mainfix']);
  assert.equal(r.status, 3, r.stdout);
  assert.match(r.stdout, /24시간/);
  assert.ok(existsSync(fresh));

  const local = addDetached(main, 'tmpwork');
  commit(local, 'a.txt', 'local only');
  age(local);
  const r2 = sweep(['remove', main, local, 'tmpwork']);
  assert.equal(r2.status, 3, r2.stdout);
  assert.match(r2.stdout, /원격에 없는 커밋/);
  assert.ok(existsSync(local));

  // 커밋한 뒤 HEAD 를 원격 커밋으로 옮겨도 그 커밋은 reflog 에만 남아 있다 — list 도 내지 않고 remove 도 거절한다.
  const moved = addDetached(main, 'tmpmoved');
  commit(moved, 'b.txt', 'reflog only');
  git(moved, 'checkout', '-q', '--detach', 'origin/main');
  age(moved);
  const l = sweep(['list', main, 'WP', 'dev']);
  assert.equal(l.status, 0, l.stderr);
  assert.ok(!l.stdout.includes('tmpmoved'), l.stdout);
  const r3 = sweep(['remove', main, moved, 'tmpmoved']);
  assert.equal(r3.status, 3, r3.stdout);
  assert.match(r3.stdout, /원격에 없는 커밋/);
  assert.ok(existsSync(moved));
});

test('worktree-sweep remove: 키를 여럿 주면 자기 워크트리가 있는 키의 상태만 남기고 나머지 키는 지운다 (WP-2705 리뷰 후속)', (t) => {
  const main = aiRepo(t);
  addWorktree(main, 'WP-7', 'fix/wp-7');
  const plan = addWorktree(main, 'WP-7-plan', 'plan/wp-7');
  put(state(main, 'notes', 'WP-8.md'));
  put(state(main, 'seen', 'WP-8'));
  const r = sweep(['remove', main, plan, 'WP-7,WP-8']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(existsSync(state(main, 'notes', 'WP-7.md')));
  assert.ok(!existsSync(state(main, 'notes', 'WP-8.md')));
  assert.ok(!existsSync(state(main, 'seen', 'WP-8')));
});

/** MAIN/.claude/worktrees/<name> 에 origin/main 을 detached 로 체크아웃한다(브랜치·notes 없는 임시 워크트리). */
function addDetached(main, name) {
  git(main, 'worktree', 'add', '-q', '--detach', `.claude/worktrees/${name}`, 'origin/main');
  return join(main, '.claude', 'worktrees', name);
}

/** 폴더와 그 워크트리의 git index 를 2일 전으로 돌린다 — 24시간 넘게 안 바뀐 것처럼. */
function age(path) {
  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  let idx = git(path, 'rev-parse', '--git-path', 'index').trim();
  if (!idx.startsWith('/')) idx = join(path, idx);
  utimesSync(idx, old, old);
  utimesSync(path, old, old);
}

test('worktree-sweep list·remove: AI 폴더 저장소에서 오래되고 깨끗하고 원격에 있는 키 없는 detached 워크트리는 폴더 이름으로 ok 를 내고 remove 가 지운다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const wt = addDetached(main, 'mainfix');
  age(wt);
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.split('\n').includes(`mainfix\t${wt}\t-\tok`), r.stdout);
  const rm = sweep(['remove', main, wt, 'mainfix']);
  assert.equal(rm.status, 0, rm.stderr + rm.stdout);
  assert.equal(rm.stdout.trim(), `removed ${wt}`);
  assert.ok(!existsSync(wt));
});

test('worktree-sweep list: 키 없는 detached 워크트리라도 24시간 안 됐거나 index 가 새것이거나 커밋 안 한 변경·원격에 없는 커밋이 있거나 브랜치가 걸렸으면 내지 않는다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  addDetached(main, 'fresh');
  const idxNew = addDetached(main, 'idxnew');
  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  utimesSync(idxNew, old, old);
  const dirty = addDetached(main, 'dirty');
  writeFileSync(join(dirty, 'x.txt'), 'x');
  age(dirty);
  const unpushed = addDetached(main, 'unpushed');
  commit(unpushed, 'u.txt', 'u');
  age(unpushed);
  const branched = addWorktree(main, 'tmpx', 'tmpx', { notes: false });
  age(branched);
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('worktree-sweep list: 이슈 키로 시작하는 이름(WP-5-before-fix)·remove 가 받지 않는 이름(tmp+review)의 detached 워크트리는 임시로 내지 않는다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  age(addDetached(main, 'WP-5-before-fix'));
  age(addDetached(main, 'EIS-1-plan-v'));
  age(addDetached(main, 'tmp+review'));
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});

test('worktree-sweep list·remove: green 은 오래되고 깨끗해도 내지 않고 remove 도 kept 로 exit 3 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const wt = addDetached(main, 'green');
  age(wt);
  const r = sweep(['list', main, 'WP', 'dev']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  const rm = sweep(['remove', main, wt, 'green']);
  assert.equal(rm.status, 3, rm.stderr);
  assert.equal(rm.stdout.trim(), `kept ${wt}: green 워크트리는 지우지 않는다`);
  assert.ok(existsSync(wt));
});

test('worktree-sweep remove: green 은 끝 /·/. 로 불러도 등록된 워크트리로 맞춰 거절한다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const wt = addDetached(main, 'green');
  age(wt);
  for (const arg of [`${wt}/`, `${wt}/.`, `${wt}//`]) {
    const rm = sweep(['remove', main, arg, 'green']);
    assert.equal(rm.status, 3, `${arg}: ${rm.stderr}`);
    assert.equal(rm.stdout.trim(), `kept ${arg}: green 워크트리는 지우지 않는다`);
    assert.ok(existsSync(wt), arg);
  }
});

test('worktree-sweep remove: green 은 심볼릭 링크 경로로 불러도 거절한다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  const wt = addDetached(main, 'green');
  age(wt);
  const link = join(dirname(dirname(dirname(main))), 'alias-wt');
  symlinkSync(wt, link);
  const rm = sweep(['remove', main, link, 'green']);
  assert.equal(rm.status, 3, rm.stderr);
  assert.equal(rm.stdout.trim(), `kept ${link}: green 워크트리는 지우지 않는다`);
  assert.ok(existsSync(wt));
});

test('worktree-sweep list: agent.conf 없는 <폴더>/repos/<키> 는 AI 폴더 저장소로 보지 않는다 (WP-2705)', (t) => {
  const main = aiRepo(t, 'WP', { conf: false });
  addWorktree(main, 'WP-1', 'fix/wp-1', { notes: false });
  addWorktree(main, 'WP-2-plan', 'plan/wp-2');
  age(addDetached(main, 'mainfix'));
  assert.deepEqual(rows(main), []);
});

test('worktree-sweep list: 저장소 폴더 이름이 프로젝트 키와 같을 때만 AI 폴더 저장소다 (WP-2705)', (t) => {
  const wd = aiRepo(t, 'WD');
  const wt = addWorktree(wd, 'WD-1', 'fix/wd-1', { notes: false });
  const ok = sweep(['list', wd, 'WD', 'dev']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.split('\n').includes(`WD-1\t${wt}\tfix/wd-1\tok`), ok.stdout);

  const other = aiRepo(t, 'other');
  addWorktree(other, 'WP-1', 'fix/wp-1', { notes: false });
  const no = sweep(['list', other, 'WP', 'dev']);
  assert.equal(no.status, 0, no.stderr);
  assert.equal(no.stdout, '');
});

test('worktree-sweep remove: 접미사 워크트리의 정리 보류 기록(state/sweep/<폴더 이름>)은 지우고 <키> 의 것은 남긴다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  addWorktree(main, 'WP-5', 'fix/wp-5');
  const plan5 = addWorktree(main, 'WP-5-plan', 'plan/wp-5');
  put(state(main, 'sweep', 'WP-5-plan'));
  put(state(main, 'sweep', 'WP-5'));
  const r = sweep(['remove', main, plan5, 'WP-5']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(state(main, 'sweep', 'WP-5-plan')));
  assert.ok(existsSync(state(main, 'sweep', 'WP-5')));
});

test('worktree-sweep list: AI 폴더 저장소에서 다른 프로젝트 이슈 키 모양 이름의 detached 워크트리는 임시로 내지 않는다 (WP-2705)', (t) => {
  const main = aiRepo(t);
  age(addDetached(main, 'EIS-1-plan'));
  age(addDetached(main, 'EIS-1'));
  assert.deepEqual(rows(main), []);
});

test('worktree-sweep list: AI 폴더 밖 MAIN 은 키 없는 detached 워크트리를 내지 않는다 (WP-2705)', (t) => {
  const main = repo(t);
  age(addDetached(main, 'mainfix'));
  assert.deepEqual(rows(main), []);
});

test('worktree-sweep list: 상대 경로·워크트리 MAIN 이면 exit 2 (WP-3038)', (tt) => {
  const main = repo(tt);
  const r1 = sweep(['list', 'MAIN', 'WP', 'ai-a']);
  assert.equal(r1.status, 2);
  assert.equal(r1.stdout, '');
  assert.match(r1.stderr, /MAIN 이 저장소의 main 폴더 절대 경로가 아닙니다/);
  const wtree = join(main, '.claude', 'worktrees', 'WP-9');
  git(main, 'worktree', 'add', '-q', '-b', 'wp-9', wtree, 'main');
  const r2 = sweep(['list', wtree, 'WP', 'ai-a']);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /main 폴더가 아님/);
});
