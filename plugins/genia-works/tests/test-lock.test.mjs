// WP-2414 gw-test-lock — 진짜 flock·perl 로 잡아 상호 배제·재진입·인자 보존·신호 전달을 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, realpathSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lockBin = join(here, '..', 'scripts', 'gw-test-lock');
const hasFlock = spawnSync('sh', ['-c', 'command -v flock']).status === 0;
// 시험이 만든 임시 폴더(AI 폴더·HOME·저장소·워크트리) — 돌릴 때마다 /tmp 에 쌓이지 않게 끝에 지운다(WP-2414 리뷰 후속).
const made = [];
function tmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
// 앞 시험이 남긴 손자 프로세스가 아직 파일을 쓰는 중이면 지우기가 ENOTEMPTY 로 실패할 수 있다 — 다시 시도하고, 그래도 안 되면 넘긴다(정리가 시험을 실패시키지 않게).
after(() => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {
      // 지우지 못한 임시 폴더는 OS 가 정리한다.
    }
  }
});
const tmpHome = tmp('gw-lock-home-');

function newAi() {
  return tmp('gw-lock-ai-');
}
function baseEnv(ai, impl, extra) {
  const env = { PATH: process.env.PATH, HOME: tmpHome, ...extra };
  if (ai) env.GENIA_WORKS_AGENT_DIR = ai;
  if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
  return env;
}
function lockRun(args, env, opts = {}) {
  return spawnSync(lockBin, args, { encoding: 'utf8', env, ...opts });
}
function lockSpawn(args, env, opts = {}) {
  return spawn(lockBin, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}
function sleepMs(ms) {
  spawnSync('sleep', [String(ms / 1000)]);
}
function waitFor(cond, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    sleepMs(50);
  }
  return cond();
}
function pidAlive(pid) {
  return spawnSync('ps', ['-o', 'pid=', '-p', String(pid)]).stdout.toString().trim() !== '';
}
// 잠금을 쥔 프로세스 하나를 띄워 쥘 때까지 기다린다(.start 파일). 끝나면 .end 파일.
function holder(ai, impl, extra, secs) {
  const p = lockSpawn(['sh', '-c', `touch "${ai}/a.start"; sleep ${secs}; touch "${ai}/a.end"`], baseEnv(ai, impl, extra));
  assert.ok(waitFor(() => existsSync(join(ai, 'a.start'))), '잡은 쪽이 시작해야 한다');
  return p;
}
function exited(p) {
  return new Promise((res) => (p.exitCode !== null || p.signalCode ? res() : p.once('exit', res)));
}

for (const impl of ['flock', 'perl']) {
  const opt = impl === 'flock' && !hasFlock ? { skip: 'flock 없음' } : {};

  test(`상호 배제 (${impl})`, opt, async () => {
    const ai = newAi();
    const a = holder(ai, impl, {}, 1.5);
    const b = lockRun(['sh', '-c', `test -e "${ai}/a.end" && echo after || echo overlap`], baseEnv(ai, impl));
    await exited(a);
    assert.match(b.stdout, /after/);
    assert.ok(b.stdout.includes(`[test-lock] 다른 세션이 테스트 게이트 실행 중 — 대기합니다 (락: ${realpathSync(ai)}/.test-gate.lock)`), b.stdout);
    assert.ok(b.stdout.includes('[test-lock] 락 획득 — 게이트 실행'));
  });

  test(`종료 코드·인자 보존 (${impl})`, opt, () => {
    const ai = newAi();
    assert.equal(lockRun(['sh', '-c', 'exit 7'], baseEnv(ai, impl)).status, 7);
    const r = lockRun(['printf', '%s|', 'a b', 'c'], baseEnv(ai, impl));
    assert.ok(r.stdout.includes('a b|c|'), r.stdout);
  });

  test(`재진입 (${impl})`, opt, () => {
    const ai = newAi();
    const r = lockRun(['sh', lockBin, 'sh', lockBin, 'echo', 'inner'], baseEnv(ai, impl), { timeout: 3000 });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /inner/);
    const p = lockRun(['sh', '-c', 'echo $TEST_GATE_LOCK_HELD_PATH'], baseEnv(ai, impl));
    assert.ok(p.stdout.includes(`${realpathSync(ai)}/.test-gate.lock`), p.stdout);
  });

  test(`HELD=1 만 있으면 바로 실행 (${impl})`, opt, async () => {
    const ai = newAi();
    const a = holder(ai, impl, {}, 3);
    const t0 = Date.now();
    const r = lockRun(['echo', 'now'], baseEnv(ai, impl, { TEST_GATE_LOCK_HELD: '1' }), { timeout: 2500 });
    assert.ok(Date.now() - t0 < 1000);
    assert.match(r.stdout, /now/);
    assert.ok(!r.stdout.includes('대기합니다'));
    a.kill();
    await exited(a);
  });

  test(`HELD_PATH 가 다른 경로면 잡는다 (${impl})`, opt, () => {
    const ai = newAi();
    const r = lockRun(['echo', 'x'], baseEnv(ai, impl, { TEST_GATE_LOCK_HELD_PATH: '/nonexistent/other.lock' }));
    assert.ok(r.stdout.includes('락 획득'), r.stdout);
  });

  // 명령이 남긴 백그라운드 프로세스는 잠금을 쥐고 남지 않는다 — 쥐면 다음 게이트·bg-job 이 그 프로세스가 끝날 때까지 기다린다(WP-2414 /code-review).
  test(`명령이 남긴 백그라운드 프로세스는 잠금을 쥐지 않는다 (${impl})`, opt, () => {
    const ai = newAi();
    const first = lockRun(['sh', '-c', `sleep 3 >/dev/null 2>&1 & echo $! > "${ai}/bg.pid"; echo done`], baseEnv(ai, impl));
    assert.equal(first.status, 0, first.stderr);
    const t0 = Date.now();
    const second = lockRun(['echo', 'second'], baseEnv(ai, impl), { timeout: 2500 });
    assert.equal(second.status, 0, second.stderr);
    assert.ok(!second.stdout.includes('대기합니다'), second.stdout);
    assert.ok(Date.now() - t0 < 2000, '남은 sleep 이 끝나길 기다리면 안 된다');
    spawnSync('kill', [readFileSync(join(ai, 'bg.pid'), 'utf8').trim()]);
  });
}

test('인자 없으면 exit 2', () => {
  const r = lockRun([], baseEnv(newAi(), 'perl'));
  assert.equal(r.status, 2);
});

test('TERM 전달 (perl)', async () => {
  const ai = newAi();
  const p = lockSpawn(['sh', '-c', `echo $$ > "${ai}/child.pid"; exec sleep 30`], baseEnv(ai, 'perl'));
  assert.ok(waitFor(() => existsSync(join(ai, 'child.pid')) && readFileSync(join(ai, 'child.pid'), 'utf8').trim() !== ''));
  const childPid = readFileSync(join(ai, 'child.pid'), 'utf8').trim();
  p.kill('SIGTERM');
  await exited(p);
  assert.ok(waitFor(() => !pidAlive(childPid), 5000), '자식 명령이 끝나야 한다');
  assert.ok(p.exitCode === 143 || p.signalCode, `exit=${p.exitCode} sig=${p.signalCode}`);
});

// WP-2414 — 물려받은 HUP 무시(nohup 등)를 자식 명령이 이어받아야 한다. DEFAULT 로 되돌리면 HUP 한 번에 명령이 죽는다.
test('물려받은 HUP 무시를 자식이 지킨다 (perl)', async () => {
  const ai = newAi();
  const script = `trap "" HUP; exec "${lockBin}" sh -c 'echo $$ > "${ai}/child.pid"; exec sleep 30'`;
  const p = spawn('sh', ['-c', script], { env: baseEnv(ai, 'perl'), stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    assert.ok(waitFor(() => existsSync(join(ai, 'child.pid')) && readFileSync(join(ai, 'child.pid'), 'utf8').trim() !== ''));
    const childPid = readFileSync(join(ai, 'child.pid'), 'utf8').trim();
    process.kill(Number(childPid), 'SIGHUP');
    sleepMs(500);
    assert.equal(pidAlive(childPid), true, 'HUP 무시를 물려받은 자식이 HUP 에 죽었다');
    process.kill(Number(childPid), 'SIGKILL');
    await exited(p);
  } finally {
    p.kill('SIGKILL');
  }
});

test('GENIA_WORKS_AGENT_DIR 없고 git 밖이면 $HOME/.genia-works-test-gate.lock', async () => {
  const home = tmp('gw-lock-h2-');
  const cwd = tmp('gw-lock-nogit-');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: dirname(cwd) };
  const a = lockSpawn(['sh', '-c', `touch "${cwd}/a.start"; sleep 1.5`], env, { cwd });
  assert.ok(waitFor(() => existsSync(join(cwd, 'a.start'))));
  const r = lockRun(['echo', 'x'], env, { cwd });
  await exited(a);
  assert.ok(r.stdout.includes(`(락: ${realpathSync(home)}/.genia-works-test-gate.lock)`) || r.stdout.includes(`(락: ${home}/.genia-works-test-gate.lock)`), r.stdout);
});

// WP-2414 리뷰 후속 2 회귀: AI 폴더 없이 git 밖이고 $HOME 이 아직 없는 환경(컨테이너·CI)에서도 잠금 폴더를 만들고 잡는다.
for (const impl of [null, 'perl']) {
  const opt = impl === null && !hasFlock ? { skip: 'flock 없음' } : {};
  test(`AI 폴더 없고 git 밖에 $HOME 이 없어도 잡고 실행한다 (${impl ?? 'flock'})`, opt, () => {
    const home = join(tmp('gw-lock-h3-'), 'not-yet');
    const cwd = tmp('gw-lock-nogit2-');
    // WP-2426 머지: 없는 HOME 은 건너뛰고 TMPDIR 에 사용자 id 가 든 이름으로 잡는다 — 「HOME 이 없어도 잡고 실행」은 그대로 본다.
    const tmpd = realpathSync(tmp('gw-lock-h3t-'));
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmpd, GIT_CEILING_DIRECTORIES: dirname(cwd) };
    if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
    const r = lockRun(['echo', '없는HOME실행'], env, { cwd });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes('없는HOME실행'), r.stdout);
    assert.ok(existsSync(join(tmpd, `.genia-works-test-gate-${process.getuid()}.lock`)));
  });
}

// ---- WP-2414 교차: 저장소의 run-locked.sh 와 플러그인 gw-test-lock 이 같은 락을 쓰며 서로 재진입한다 ----
const repoRoot = join(here, '..', '..', '..');
const runLocked = join(repoRoot, 'scripts', 'husky', 'run-locked.sh');
// run-locked.sh(test-lock.sh)는 flock(1) 이 있어야 돈다 — 없는 macOS 기본 환경에서는 건너뛴다.
const flockOpt = hasFlock ? {} : { skip: 'flock 없음' };
const gitEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

// 임시 git 저장소(main 체크아웃)와 그 워크트리를 만든다 — 커밋이 하나 있어야 워크트리를 더할 수 있다.
function makeRepos() {
  const main = realpathSync(tmp('gw-lock-repo-'));
  const env = { PATH: process.env.PATH, HOME: tmpHome, ...gitEnv };
  const git = (args, cwd) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  git(['init', '-q', '-b', 'main'], main);
  git(['commit', '-q', '--allow-empty', '-m', 'init'], main);
  const wt = join(main, '..', `${main.split('/').pop()}-wt`);
  git(['worktree', 'add', '-q', wt, '-b', 'wt'], main);
  made.push(wt);
  return { main, wt: realpathSync(wt) };
}
const repos = makeRepos();

for (const [cwdName, cwd] of [['main 체크아웃', repos.main], ['워크트리', repos.wt]]) {
  for (const withAi of [true, false]) {
    const label = `${cwdName}, AGENT_DIR ${withAi ? '있음' : '없음'}`;
    const env = () => baseEnv(withAi ? newAi() : null, null, gitEnv);

    test(`교차 재진입: gw-test-lock 바깥 → run-locked 안쪽 (${label})`, () => {
      const r = lockRun(['sh', runLocked, 'echo', 'inner'], env(), { cwd, timeout: 5000 });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /inner/);
    });

    test(`교차 재진입: run-locked 바깥 → gw-test-lock 안쪽 (${label})`, flockOpt, () => {
      const r = spawnSync('sh', [runLocked, lockBin, 'echo', 'inner'], { encoding: 'utf8', env: env(), cwd, timeout: 5000 });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /inner/);
    });
  }
}

// AGENT_DIR 가 있으면 두 스크립트가 같은 파일을 잡아 서로 막는다 — 한쪽이 쥔 동안 다른 쪽은 기다려 겹치지 않는다.
const holdCmd = (ai) => `touch "${ai}/a.start"; sleep 1.5; touch "${ai}/a.end"`;
const probeCmd = (ai) => `test -e "${ai}/a.end" && echo after || echo overlap`;

test('AGENT_DIR 있으면 run-locked 와 서로 막는다 (run-locked 가 먼저)', flockOpt, async () => {
  const ai = newAi();
  const a = spawn('sh', [runLocked, 'sh', '-c', holdCmd(ai)], { env: baseEnv(ai, null), cwd: repos.main, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(waitFor(() => existsSync(join(ai, 'a.start'))), '잡은 쪽이 시작해야 한다');
  const b = lockRun(['sh', '-c', probeCmd(ai)], baseEnv(ai, null), { cwd: repos.main });
  await exited(a);
  assert.match(b.stdout, /after/, b.stdout);
});

test('AGENT_DIR 있으면 run-locked 와 서로 막는다 (gw-test-lock 이 먼저)', flockOpt, async () => {
  const ai = newAi();
  const a = lockSpawn(['sh', '-c', holdCmd(ai)], baseEnv(ai, null), { cwd: repos.main });
  assert.ok(waitFor(() => existsSync(join(ai, 'a.start'))), '잡은 쪽이 시작해야 한다');
  const b = spawnSync('sh', [runLocked, 'sh', '-c', probeCmd(ai)], { encoding: 'utf8', env: baseEnv(ai, null), cwd: repos.main });
  await exited(a);
  assert.match(b.stdout, /after/, b.stdout);
});

// WP-2414 리뷰 후속 회귀: 아직 없는 AI 폴더를 날 철자(끝 /·링크 낀 임시 경로)로 줘도 안쪽 호출이 자기 락을 기다리지 않는다.
for (const impl of [null, 'perl']) {
  const opt = impl === null ? (hasFlock ? {} : { skip: 'flock 없음' }) : {};
  test(`없는 AI 폴더를 끝 / 로 줘도 안에서 다시 부르면 멈추지 않는다 (${impl ?? 'flock'})`, opt, () => {
    const ai = `${join(tmp('gw-lock-new-'), 'ai')}/`;
    const r = spawnSync(lockBin, [lockBin, 'echo', '안쪽실행'], { env: baseEnv(ai, impl), encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 0, `status=${r.status} signal=${r.signal} out=${r.stdout} err=${r.stderr}`);
    assert.ok(r.stdout.includes('안쪽실행'), r.stdout);
    assert.ok(!r.stdout.includes('대기합니다'), r.stdout);
  });
}

// ---- WP-2426 git 밖·AI 폴더 없음 폴백: HOME 이 비었거나 없는·쓸 수 없는 폴더면 TMPDIR(없으면 /tmp)에 사용자 id 가 든 이름으로 잡고 test-lock.sh 와 같은 파일을 쓴다 ----
const repoLockSh = join(here, '..', '..', '..', 'scripts', 'husky', 'test-lock.sh');
const UID_N = process.getuid();
const LOCK_NAME = '.genia-works-test-gate.lock'; // HOME 에 놓일 때의 이름
const TMP_LOCK_NAME = `.genia-works-test-gate-${UID_N}.lock`; // TMPDIR·/tmp(공용 폴더)에 놓일 때는 사용자 id 가 들어간다

// git 밖 cwd 를 만든다 — mkdtemp 폴더 아래이고 GIT_CEILING_DIRECTORIES 로 위쪽 저장소 탐색을 막아, 이 테스트가 저장소 안에서 돌아도 git 이 실패한다.
function nonGitEnv(extra) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'gw-lock-nogit2-')));
  const env = { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dirname(cwd), ...extra };
  return { cwd, env };
}
// 저장소의 test-lock.sh 를 같은 환경·cwd 에서 source 해 낸 TEST_GATE_LOCK 을 돌려준다.
function repoLockPath(env, cwd) {
  const r = spawnSync('sh', ['-c', '. "$1"; echo "$TEST_GATE_LOCK"', 'sh', repoLockSh], { encoding: 'utf8', env, cwd });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

for (const impl of ['flock', 'perl']) {
  const opt = impl === 'flock' && !hasFlock ? { skip: 'flock 없음' } : {};

  test(`git 밖·AI 폴더 없음·HOME 이 비면 TMPDIR 에 락을 잡고 명령이 돈다 (${impl})`, opt, () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'gw-lock-tmpdir-')));
    const { cwd, env } = nonGitEnv({ HOME: '', TMPDIR: tmp });
    if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
    const r = lockRun(['sh', '-c', 'echo ok'], env, { cwd, timeout: 5000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /ok/);
    assert.ok(existsSync(join(tmp, TMP_LOCK_NAME)), 'TMPDIR 아래에 락 파일이 생겨야 한다');
    assert.ok(!existsSync(join(cwd, LOCK_NAME)) && !existsSync(join(cwd, TMP_LOCK_NAME)) && !existsSync('/' + LOCK_NAME) && !existsSync('/' + TMP_LOCK_NAME), 'cwd·루트에 락이 놓이면 안 된다');
  });

  test(`git 밖·AI 폴더 없음·HOME 이 없는 폴더여도 TMPDIR 에 잡는다 (${impl})`, opt, () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'gw-lock-tmpdir-')));
    const { cwd, env } = nonGitEnv({ HOME: join(tmp, 'no-such-home'), TMPDIR: tmp });
    if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
    const r = lockRun(['sh', '-c', 'echo ok'], env, { cwd, timeout: 5000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /ok/);
    assert.ok(existsSync(join(tmp, TMP_LOCK_NAME)), 'TMPDIR 아래에 락 파일이 생겨야 한다');
  });

  // 쓸 수 없는 HOME(읽기 전용 폴더)은 건너뛰고 TMPDIR 로 간다 — HOME=/ 처럼 못 쓰는 HOME 이 "//.genia…" 로 새지 않게. root 는 쓸 수 있어 건너뛴다.
  test(`git 밖·AI 폴더 없음·HOME 을 쓸 수 없으면 TMPDIR 에 잡는다 (${impl})`, impl === 'flock' && !hasFlock ? { skip: 'flock 없음' } : UID_N === 0 ? { skip: 'root 는 읽기 전용 폴더에도 쓸 수 있다' } : {}, (t) => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'gw-lock-tmpdir-')));
    const roHome = join(tmp, 'ro-home');
    mkdirSync(roHome);
    chmodSync(roHome, 0o555);
    t.after(() => chmodSync(roHome, 0o755));
    const { cwd, env } = nonGitEnv({ HOME: roHome, TMPDIR: tmp });
    if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
    const expected = repoLockPath(env, cwd);
    assert.equal(expected, join(tmp, TMP_LOCK_NAME), '두 스크립트 모두 TMPDIR 로 가야 한다');
    const r = lockRun(['sh', '-c', 'echo "$TEST_GATE_LOCK_HELD_PATH"'], env, { cwd, timeout: 5000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.includes(expected), `gw=${r.stdout} repo=${expected}`);
    assert.ok(existsSync(expected) && !existsSync(join(roHome, LOCK_NAME)), 'TMPDIR 에 락이 생기고 HOME 에는 없어야 한다');
  });

  // 교차 — test-lock.sh 가 낸 경로와 gw-test-lock 이 실제로 만든 락 파일이 같아야 둘이 서로를 직렬화한다.
  for (const kind of ['HOME 정상', 'HOME 비어 있음', 'HOME 없는 폴더', 'HOME·TMPDIR 모두 없는 폴더']) {
    test(`교차: git 밖 폴백 경로가 test-lock.sh 와 같다 — ${kind} (${impl})`, opt, (t) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gw-lock-x-')));
      const home = join(dir, 'home');
      const tmp = join(dir, 'tmp');
      mkdirSync(home, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      const envs = {
        'HOME 정상': { HOME: home, TMPDIR: tmp },
        'HOME 비어 있음': { HOME: '', TMPDIR: tmp },
        'HOME 없는 폴더': { HOME: join(dir, 'nope'), TMPDIR: tmp },
        'HOME·TMPDIR 모두 없는 폴더': { HOME: join(dir, 'nope'), TMPDIR: join(dir, 'nope2') },
      };
      const { cwd, env } = nonGitEnv(envs[kind]);
      if (impl === 'perl') env.GW_TEST_LOCK_IMPL = 'perl';
      const expected = repoLockPath(env, cwd);
      // HOME 이 쓸 수 있으면 HOME 의 이름, 아니면 TMPDIR·/tmp 의 사용자 id 이름이다.
      const name = kind === 'HOME 정상' ? LOCK_NAME : TMP_LOCK_NAME;
      assert.ok(expected.endsWith('/' + name), expected);
      // 마지막 경우는 실제 /tmp 에 락 파일이 생긴다 — 이 테스트 전에 없던 파일이면 끝나고 지운다.
      const realTmpLock = join('/tmp', TMP_LOCK_NAME);
      const existedBefore = existsSync(realTmpLock);
      t.after(() => { if (!existedBefore && kind === 'HOME·TMPDIR 모두 없는 폴더') rmSync(realTmpLock, { force: true }); });
      const r = lockRun(['sh', '-c', 'echo "$TEST_GATE_LOCK_HELD_PATH"'], env, { cwd, timeout: 5000 });
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      // 락 안 명령이 보는 TEST_GATE_LOCK_HELD_PATH 가 gw-test-lock 이 잡은 경로다.
      assert.ok(r.stdout.includes(expected), `gw=${r.stdout} repo=${expected}`);
      assert.ok(existsSync(expected), 'gw-test-lock 이 그 경로에 락 파일을 만들어야 한다');
    });
  }
}
