// genia-works 플러그인 sh 스크립트 테스트 — 가짜 HOME·가짜 ps 로 키 저장소·세션 선택·세션 키를 검증한다.
import { after, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, statSync, existsSync, readdirSync, chmodSync, symlinkSync, utimesSync, lutimesSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'scripts');
let home, bin, table;

// 프로세스 표: 500(이 스크립트를 부른 셸) → 400(claude) → 1
function setTable(rows) {
  writeFileSync(table, rows.map((r) => r.join('|')).join('\n') + '\n');
}

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'gw-test-'));
  home = join(root, 'home');
  mkdirSync(home);
  bin = join(root, 'bin');
  mkdirSync(bin);
  // ps 만 가짜로 바꾸고 나머지 명령은 진짜를 쓴다.
  symlinkSync(join(here, 'fake-ps'), join(bin, 'ps'));
  chmodSync(join(here, 'fake-ps'), 0o755);
  table = join(root, 'ps-table');
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh /x/scripts/gw-headers'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', 'claude --plugin-dir x'],
  ]);
});

function run(cmd, args = [], { input, env = {} } = {}) {
  return spawnSync(join(scripts, cmd), args, {
    input,
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_START_PID: '500', ...env },
  });
}

test('gw-session-key: 가장 가까운 claude 조상의 pid-시작시각', () => {
  const r = run('gw-session-key');
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '400-Thu_Oct_15_06_00_00_2026');
});

test('gw-session-key: npm 설치(node …/bin/claude)도 claude 로 본다', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh gw-headers'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', 'node /opt/homebrew/bin/claude'],
  ]);
  assert.equal(run('gw-session-key').stdout.trim(), '400-Thu_Oct_15_06_00_00_2026');
});

test('gw-session-key: 절대 경로 실행(/…/claude --resume …)도 claude 로 본다', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh gw-headers'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', '/Users/x/.local/bin/claude --resume abc'],
  ]);
  assert.equal(run('gw-session-key').stdout.trim(), '400-Thu_Oct_15_06_00_00_2026');
});

// WP-1292 — Claude Code 밖의 실행기(genia·codex·opencode·antigravity) 아래에서도 그 세션을 「이 세션」으로 잡는다.
for (const [name, args] of [
  ['genia(실행 스크립트가 exec 한 ~/.genia/app/genia)', '/Users/x/.genia/app/genia --approve /gw-loop WP'],
  ['codex(네이티브)', 'codex --dangerously-bypass-approvals-and-sandbox'],
  ['codex(npm — node …/bin/codex.js)', 'node /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js exec'],
  // WP-1410 — OpenCode 구동기가 띄운 opencode run(네이티브 설치 ~/.opencode/bin/opencode·npm opencode-ai 의 node …/bin/opencode).
  ['opencode(네이티브)', '/Users/x/.opencode/bin/opencode run --format json -s ses_1'],
  ['opencode(npm — node …/bin/opencode)', 'node /usr/local/lib/node_modules/opencode-ai/bin/opencode run --format json'],
  // WP-2913 — Antigravity 구동기가 띄운 agy(실행 파일 이름은 antigravity 와 agy 둘 다 쓰인다).
  ['antigravity(네이티브)', 'antigravity --output-format stream-json -p x'],
  ['agy(링크)', 'agy --output-format stream-json -p x'],
  ['agy(절대 경로)', '/usr/local/bin/agy --output-format stream-json -p x'],
]) {
  test(`gw-session-key: ${name} 도 이 세션으로 본다`, () => {
    setTable([
      ['500', '450', 'Thu Oct 15 06:40:01 2026', 'sh gw-headers'],
      ['450', '400', 'Thu Oct 15 06:39:00 2026', '/bin/bash -c x'],
      ['400', '1', 'Thu Oct 15 06:00:00 2026', args],
    ]);
    assert.equal(run('gw-session-key').stdout.trim(), '400-Thu_Oct_15_06_00_00_2026');
  });
}

test('gw-session-key: 이름만 비슷한 프로그램(geniax·codexify)은 세션으로 보지 않는다', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh gw-headers'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', '/usr/bin/geniax codexify'],
  ]);
  assert.equal(run('gw-session-key').status, 1);
});

test('gw-session-key: claude 조상이 없으면 실패', () => {
  setTable([['500', '1', 'Thu Oct 15 06:40:01 2026', 'sh gw-headers']]);
  assert.equal(run('gw-session-key').status, 1);
});

test('gw-keys add/has/list/remove: 폴더 700·파일 600, list 는 키 값을 내지 않는다', () => {
  assert.equal(run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_ABC123\n' }).status, 0);
  const dir = join(home, '.genia-works', 'keys');
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'ai-dev')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(dir, 'ai-dev'), 'utf8'), 'ak_FAKE_ABC123\n');
  assert.equal(run('gw-keys', ['has', 'ai-dev']).status, 0);
  const list = run('gw-keys', ['list']).stdout;
  assert.match(list, /^ai-dev\t\d\d-\d\d$/m);
  assert.doesNotMatch(list, /ak_/);
  assert.equal(run('gw-keys', ['remove', 'ai-dev']).status, 0);
  assert.equal(run('gw-keys', ['has', 'ai-dev']).status, 1);
});

test('gw-keys add: 이름·키 형식 검사, 임시 파일이 남지 않는다', () => {
  assert.equal(run('gw-keys', ['add', '../evil'], { input: 'ak_FAKE_A\n' }).status, 2);
  assert.equal(run('gw-keys', ['add', '..'], { input: 'ak_FAKE_A\n' }).status, 2);
  assert.equal(run('gw-keys', ['add', 'me'], { input: 'ak_FAKE_A\n' }).status, 2);
  assert.equal(run('gw-keys', ['add', 'ai dev'], { input: 'ak_FAKE_A\n' }).status, 2);
  assert.equal(run('gw-keys', ['add', 'ai-dev'], { input: 'swp_FAKE_ME\n' }).status, 3);
  assert.equal(run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE "x"\n' }).status, 3);
  assert.equal(run('gw-keys', ['add', 'ai-dev'], { input: '\n' }).status, 3);
  const dir = join(home, '.genia-works', 'keys');
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
});

test('gw-session select/show/clear: 키가 있는 이름만, me 는 언제나', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_ABC123\n' });
  assert.equal(run('gw-session', ['select', 'nobody']).status, 4);
  // 내용이 깨진 키 파일은 헤더 스크립트가 거부하므로 고를 수도 없다(같은 기준 gw_key_ok).
  writeFileSync(join(home, '.genia-works', 'keys', 'broken'), 'ak_FAKE "x"\n');
  assert.equal(run('gw-session', ['select', 'broken']).status, 4);
  assert.equal(run('gw-session', ['select', 'ai-dev']).status, 0);
  assert.equal(run('gw-session', ['show']).stdout.trim(), 'ai-dev');
  const f = join(home, '.genia-works', 'sessions', '400-Thu_Oct_15_06_00_00_2026');
  assert.equal(readFileSync(f, 'utf8').trim(), 'ai-dev');
  assert.equal(run('gw-session', ['select', 'me']).status, 0);
  assert.equal(run('gw-session', ['show']).stdout.trim(), 'me');
  assert.equal(run('gw-session', ['clear']).status, 0);
  assert.equal(existsSync(f), false);
  assert.equal(run('gw-session', ['show']).stdout.trim(), '');
});

test('성공한 add/select 뒤에도 .tmp.* 임시 파일이 남지 않는다', () => {
  assert.equal(run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_ABC123\n' }).status, 0);
  assert.equal(run('gw-session', ['select', 'ai-dev']).status, 0);
  for (const d of ['keys', 'sessions']) {
    const files = readdirSync(join(home, '.genia-works', d));
    assert.equal(files.some((n) => n.startsWith('.tmp.')), false, d);
    assert.equal(files.length, 1, d);
  }
});

test('gw_prune_sessions: 시작 시각이 다른 세션 파일은 지우고 같은 것은 둔다', () => {
  const dir = join(home, '.genia-works', 'sessions');
  mkdirSync(dir, { recursive: true });
  const good = join(dir, '400-Thu_Oct_15_06_00_00_2026');
  const reused = join(dir, '400x-Thu_Oct_15_06_00_00_2026');
  const stale = join(dir, '400-Wed_Oct_14_01_00_00_2026');
  const dead = join(dir, '999-Thu_Oct_15_06_00_00_2026');
  for (const f of [good, stale, dead]) writeFileSync(f, 'me\n');
  writeFileSync(reused, 'me\n');
  const r = spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_prune_sessions', 'sh', scripts], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_PRUNE_PS_ONLY: '1' },
  });
  assert.equal(r.status, 0);
  assert.equal(existsSync(good), true);
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(dead), false);
  assert.equal(existsSync(reused), false);
});

// 정리만 따로 돌린다 — kill 검사는 건너뛰고(GW_PRUNE_PS_ONLY) 가짜 ps 표만 본다.
function prune() {
  return spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_prune_sessions', 'sh', scripts], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_PRUNE_PS_ONLY: '1' },
  });
}

test('gw_prune_sessions: ps 가 시작 시각을 일시적으로 못 읽어도 살아 있는 세션 파일은 지우지 않는다', () => {
  const dir = join(home, '.genia-works', 'sessions');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, '400-Thu_Oct_15_06_00_00_2026');
  writeFileSync(f, 'ai-dev\n');
  // pid 400 은 표에 있지만(살아 있음) lstart 칸이 비어 있다 — ps 일시 실패 모사
  setTable([['400', '1', '', 'claude --plugin-dir x']]);
  assert.equal(prune().status, 0);
  assert.equal(existsSync(f), true);
});

test('gw_prune_sessions: 끝난 프로세스(pid 없음)의 파일은 지우고 pid 재사용(시작 시각 다름)도 지운다', () => {
  const dir = join(home, '.genia-works', 'sessions');
  mkdirSync(dir, { recursive: true });
  const dead = join(dir, '777-Thu_Oct_15_06_00_00_2026');
  const reused = join(dir, '400-Wed_Oct_14_01_00_00_2026');
  const live = join(dir, '401-Thu_Oct_15_06_00_00_2026');
  for (const f of [dead, reused, live]) writeFileSync(f, 'ai-dev\n');
  setTable([
    ['400', '1', 'Thu Oct 15 06:00:00 2026', 'claude'],
    ['401', '1', 'Thu Oct 15 06:00:00 2026', 'claude'],
  ]);
  assert.equal(prune().status, 0);
  assert.equal(existsSync(dead), false);
  assert.equal(existsSync(reused), false);
  assert.equal(existsSync(live), true);
});

test('gw-headers: 선택 없음·GENIA_WORKS_AS 없음 → {} (고정 헤더 사용)', () => {
  const r = run('gw-headers');
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '{}');
});

test('gw-headers: GENIA_WORKS_AS 로 고른 AI 키', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_ABC123\n' });
  const r = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'ai-dev' } });
  assert.deepEqual(JSON.parse(r.stdout), { Authorization: 'Bearer ak_FAKE_ABC123' });
});

test('gw-headers: 세션 선택이 GENIA_WORKS_AS 보다 먼저, me 선택은 {}', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  run('gw-keys', ['add', 'ai-rev'], { input: 'ak_FAKE_REV\n' });
  run('gw-session', ['select', 'ai-rev']);
  const a = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'ai-dev' } });
  assert.deepEqual(JSON.parse(a.stdout), { Authorization: 'Bearer ak_FAKE_REV' });
  run('gw-session', ['select', 'me']);
  const b = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'ai-dev' } });
  assert.equal(b.stdout.trim(), '{}');
});

// 판정 3: 헤더 스크립트가 실패하면 Claude Code 가 고정 헤더(내 토큰)로 조용히 접속하므로,
// 키 없는 이름은 실패(exit 1) 대신 무효 토큰을 내서 접속 자체를 거부시킨다.
test('gw-headers: 키 없는 이름·이상한 이름은 무효 토큰을 내고 다른 파일을 읽지 않는다', () => {
  writeFileSync(join(home, 'secret'), 'ak_FAKE_SHOULD_NOT_READ\n');
  for (const as of ['nobody', '../secret', '../../home/secret', 'a b']) {
    const r = run('gw-headers', [], { env: { GENIA_WORKS_AS: as } });
    assert.equal(r.stdout.includes('SHOULD_NOT_READ'), false, as);
    assert.equal(r.status, 0, as);
    assert.equal(JSON.parse(r.stdout).Authorization, 'Bearer invalid', as);
    assert.match(r.stderr, /키가 없습니다/, as);
  }
});

test('gw-headers: pid 재사용(시작 시각 다름) 세션 선택은 무시하고 지운다', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const dir = join(home, '.genia-works', 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '400-Wed_Oct_14_01_00_00_2026'), 'ai-dev\n'); // 같은 pid, 옛 시작 시각
  writeFileSync(join(dir, '999-Thu_Oct_15_01_00_00_2026'), 'ai-dev\n'); // 없는 pid
  const r = run('gw-headers');
  assert.equal(r.stdout.trim(), '{}');
  assert.deepEqual(readdirSync(dir), []);
});

test('gw-headers: 빈 키·따옴표/공백/역슬래시 든 키 파일은 없는 키와 같이 Bearer invalid', () => {
  const dir = join(home, '.genia-works', 'keys');
  mkdirSync(dir, { recursive: true });
  const bad = { empty: '', blank: '   \n', quote: 'ak_FA"KE\n', space: 'ak_FA KE\n', slash: 'ak_FA\\KE\n' };
  for (const [n, content] of Object.entries(bad)) {
    writeFileSync(join(dir, n), content);
    const r = run('gw-headers', [], { env: { GENIA_WORKS_AS: n } });
    assert.equal(r.status, 0, n);
    assert.equal(JSON.parse(r.stdout).Authorization, 'Bearer invalid', n);
  }
});

test('gw-headers: GENIA_WORKS_AS=me → {}', () => {
  const r = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'me' } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '{}');
});

test('gw-keys add: 따옴표 든 키는 exit 3', () => {
  const r = run('gw-keys', ['add', 'ai-x'], { input: 'ak_FA"KE\n' });
  assert.equal(r.status, 3);
  assert.equal(existsSync(join(home, '.genia-works', 'keys', 'ai-x')), false);
});

// 최종 리뷰 1: 세션 키가 지역 시간대에 좌우되면 세션 도중 TZ/DST 가 바뀔 때 신원이 조용히 뒤집힌다 — 진짜 ps 로 확인한다.
test('gw_proc_key: 진짜 ps 로 TZ 가 달라도 같은 키', (t) => {
  const probe = spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' });
  if (probe.status !== 0 || !probe.stdout.trim()) return t.skip('ps -o lstart= 를 쓸 수 없는 환경');
  const keyUnder = (tz) =>
    spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_proc_key "$2"', 'sh', scripts, String(process.pid)], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, TZ: tz },
    });
  const a = keyUnder('Asia/Seoul');
  const b = keyUnder('America/New_York');
  assert.equal(a.status, 0);
  assert.equal(a.stdout.trim(), b.stdout.trim());
  assert.match(a.stdout.trim(), new RegExp(`^${process.pid}-`));
});

// 최종 리뷰 2: logout = select me — GENIA_WORKS_AS 로 띄운 세션에서도 내 토큰({})으로 간다. clear 면 GENIA_WORKS_AS 로 되돌아간다.
test('gw-headers: GENIA_WORKS_AS 세션에서 select me 하면 {} 이고 clear 하면 AS 키로 돌아간다', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const env = { GENIA_WORKS_AS: 'ai-dev' };
  assert.equal(run('gw-session', ['select', 'me'], { env }).status, 0);
  assert.equal(run('gw-headers', [], { env }).stdout.trim(), '{}');
  run('gw-session', ['clear'], { env });
  assert.deepEqual(JSON.parse(run('gw-headers', [], { env }).stdout), { Authorization: 'Bearer ak_FAKE_DEV' });
});

// 최종 리뷰 10: has 도 헤더 스크립트와 같은 내용 검사를 한다.
test('gw-keys has: 빈 파일·따옴표/공백/역슬래시 든 파일은 없는 키와 같다', () => {
  const dir = join(home, '.genia-works', 'keys');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'good'), 'ak_FAKE_OK\n');
  assert.equal(run('gw-keys', ['has', 'good']).status, 0);
  const bad = { empty: '', blank: '   \n', quote: 'ak_FA"KE\n', space: 'ak_FA KE\n', slash: 'ak_FA\\KE\n' };
  for (const [n, content] of Object.entries(bad)) {
    writeFileSync(join(dir, n), content);
    assert.notEqual(run('gw-keys', ['has', n]).status, 0, n);
  }
});

// WP-376 work-loop 잠금(loop-lock) — 가짜 ps 표의 400 이 이 세션의 claude 다. kill 검사는 건너뛴다(GW_PRUNE_PS_ONLY).
function lock(cmd, main) {
  return run('loop-lock', [cmd, main], { env: { GW_PRUNE_PS_ONLY: '1' } });
}
function lockMain(line) {
  const main = gitMain('gw-main-');
  const f = join(main, '.work-loop', 'state', 'loop.lock');
  if (line !== undefined) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, line + '\n');
  }
  return { main, f, read: () => readFileSync(f, 'utf8').trim() };
}
const MY_KEY = '400-Thu_Oct_15_06_00_00_2026';

test('loop-lock acquire: 잠금이 없으면 내 claude 의 pid-시작시각으로 쓰고 ok, 다시 불러도 ok', () => {
  const { main, read } = lockMain();
  const r = lock('acquire', main);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'ok');
  assert.equal(read(), MY_KEY);
  assert.equal(lock('acquire', main).stdout.trim(), 'ok');
  assert.equal(read(), MY_KEY);
});

test('loop-lock acquire: genia 세션 아래에서도 그 세션의 pid-시작시각으로 잡는다(WP-1292)', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', '/Users/x/.genia/app/genia --approve /gw-loop WP'],
  ]);
  const { main, read } = lockMain();
  assert.equal(lock('acquire', main).stdout.trim(), 'ok');
  assert.equal(read(), MY_KEY);
});

test('loop-lock acquire: agy(Antigravity) 세션 아래에서도 그 세션의 pid-시작시각으로 잡는다(WP-2913)', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', '/usr/local/bin/agy --output-format stream-json -p x'],
  ]);
  const { main, read } = lockMain();
  assert.equal(lock('acquire', main).stdout.trim(), 'ok');
  assert.equal(read(), MY_KEY);
});

test('loop-lock acquire: 다른 살아 있는 claude 가 시작 시각도 맞게 쥐고 있으면 held <pid> 로 exit 1, 파일은 그대로', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', 'claude --plugin-dir x'],
    ['300', '1', 'Wed Oct 14 09:00:00 2026', 'node /opt/homebrew/bin/claude'],
  ]);
  const { main, read } = lockMain('300-Wed_Oct_14_09_00_00_2026');
  const r = lock('acquire', main);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), 'held 300');
  assert.equal(read(), '300-Wed_Oct_14_09_00_00_2026');
});

test('loop-lock acquire: 죽은 pid·시작 시각이 다른 pid(재사용)·claude 아닌 pid·예전 모양 줄은 넘겨받는다', () => {
  setTable([
    ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
    ['400', '1', 'Thu Oct 15 06:00:00 2026', 'claude --plugin-dir x'],
    ['300', '1', 'Thu Oct 15 05:00:00 2026', 'claude'],
    ['301', '1', 'Wed Oct 14 09:00:00 2026', 'vim notes.md'],
  ]);
  for (const line of [
    '999-Wed_Oct_14_09_00_00_2026', // 죽음
    '300-Wed_Oct_14_09_00_00_2026', // 살아 있는 claude 지만 시작 시각이 다름
    '301-Wed_Oct_14_09_00_00_2026', // 시작 시각은 맞지만 claude 가 아님
    '300 2026-10-14T09:00:00Z', // 예전 「<pid> <ISO 시각>」 줄
  ]) {
    const { main, read } = lockMain(line);
    const r = lock('acquire', main);
    assert.equal(r.status, 0, line);
    assert.equal(r.stdout.trim(), 'ok', line);
    assert.equal(read(), MY_KEY, line);
  }
});

test('loop-lock release: 내 잠금만 지우고 남의 잠금은 둔다', () => {
  const mine = lockMain(MY_KEY);
  assert.equal(lock('release', mine.main).status, 0);
  assert.equal(existsSync(mine.f), false);
  const other = lockMain('300-Wed_Oct_14_09_00_00_2026');
  assert.equal(lock('release', other.main).status, 0);
  assert.equal(other.read(), '300-Wed_Oct_14_09_00_00_2026');
});

test('loop-lock: 인자가 모자라거나 모르는 명령이면 exit 2', () => {
  assert.equal(run('loop-lock', ['acquire']).status, 2);
  assert.equal(run('loop-lock', ['steal', '/x']).status, 2);
});

// WP-2398 loop-lock status — 살아 있는 work-loop 가 쥔 저장소인지 본다(넘겨받기 판정과 같은 함수 gw_lock_holder_alive).
const OTHER_KEY = '300-Wed_Oct_14_09_00_00_2026';
const statusTable = [
  ['500', '400', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
  ['400', '1', 'Thu Oct 15 06:00:00 2026', 'claude --plugin-dir x'],
  ['300', '1', 'Wed Oct 14 09:00:00 2026', 'node /opt/homebrew/bin/claude'],
];

test('loop-lock status: 잠금 파일이 없으면 free, exit 0', () => {
  setTable(statusTable);
  const r = lock('status', lockMain().main);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'free');
});

test('loop-lock status: 살아 있는 실행기가 시작 시각도 맞게 쥐고 있으면 held <pid>, 파일은 그대로', () => {
  setTable(statusTable);
  const { main, read } = lockMain(OTHER_KEY);
  const r = lock('status', main);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'held 300');
  assert.equal(read(), OTHER_KEY);
});

test('loop-lock status: 죽은 pid·pid 재사용(시작 시각 다름)·실행기 아닌 pid·빈 파일·예전 모양 줄은 free 이고 파일을 쓰지 않는다', () => {
  setTable([...statusTable, ['301', '1', 'Wed Oct 14 09:00:00 2026', 'vim notes.md']]);
  for (const line of [
    '999-Wed_Oct_14_09_00_00_2026', // 죽음
    '300-Tue_Oct_13_09_00_00_2026', // 살아 있는 실행기지만 시작 시각이 다름(pid 재사용)
    '301-Wed_Oct_14_09_00_00_2026', // 시작 시각은 맞지만 실행기가 아님
    '', // 빈 파일
    '300 2026-10-14T09:00:00Z', // 예전 「<pid> <ISO 시각>」 줄
  ]) {
    const { main, read } = lockMain(line);
    const r = lock('status', main);
    assert.equal(r.status, 0, line);
    assert.equal(r.stdout.trim(), 'free', line);
    assert.equal(read(), line, line); // status 는 읽기 전용
  }
});

test('loop-lock status: 내 세션(실행기 조상)을 못 찾는 호출에서도 같은 결과를 낸다', () => {
  // 500 의 조상에 실행기가 없다 — acquire 는 내 키를 못 만들어 exit 2 지만 status 는 내 키가 필요 없다.
  setTable([
    ['500', '1', 'Thu Oct 15 06:40:01 2026', 'sh loop-lock'],
    ['300', '1', 'Wed Oct 14 09:00:00 2026', 'claude'],
  ]);
  assert.equal(lock('status', lockMain(OTHER_KEY).main).stdout.trim(), 'held 300');
  assert.equal(lock('status', lockMain().main).stdout.trim(), 'free');
  assert.equal(lock('status', lockMain('999-Wed_Oct_14_09_00_00_2026').main).stdout.trim(), 'free');
});

test('loop-lock status: 인자가 모자라면 exit 2', () => {
  assert.equal(run('loop-lock', ['status']).status, 2);
});

// bg-job 시험들이 만든 임시 폴더(AI 폴더·MAIN·작업 폴더·shim) — 돌릴 때마다 /tmp 에 쌓이지 않게 끝에 지운다(WP-2414 리뷰 후속).
// 남은 손자 프로세스가 아직 쓰는 중이면 지우기가 실패할 수 있어 다시 시도하고, 그래도 안 되면 넘긴다(정리가 시험을 실패시키지 않게).
const jobMade = [];
function jobTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  jobMade.push(dir);
  return dir;
}
/** MAIN 용 git 저장소 폴더 — loop-lock·bg-job 은 MAIN 이 git 저장소여야 받는다(WP-3038). 끝에 jobMade 정리 목록에서 지운다. */
function gitMain(prefix) {
  const dir = jobTmp(prefix);
  git('init', '-q', dir);
  return dir;
}
after(() => {
  for (const dir of jobMade) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {
      // 지우지 못한 임시 폴더는 OS 가 정리한다.
    }
  }
});
// WP-994 work-loop 백그라운드 작업(bg-job) — 진짜 ps 로 띄운 프로세스를 본다(가짜 ps 표를 쓰지 않는다).
function job(args) {
  return spawnSync(join(scripts, 'bg-job'), args, { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
}
// pid 가 살아 있는지 / 그 번호의 프로세스 그룹이 남아 있는지 — 진짜 ps 로 본다.
function pidAlive(pid) {
  return spawnSync('ps', ['-o', 'pid=', '-p', pid]).stdout.toString().trim() !== '';
}
// 그 pid 의 시작 시각(없으면 '') — 정리 때 재사용된 남의 pid 를 가른다.
function lstart(pid) {
  return spawnSync('ps', ['-o', 'lstart=', '-p', pid]).stdout.toString().trim();
}
function groupAlive(pid) {
  return spawnSync('ps', ['-axo', 'pgid=']).stdout.toString().split('\n').some((g) => g.trim() === pid);
}
// WP-1965 — setsid·perl 을 0.5초 늦게 진짜 것으로 exec 하는 shim 폴더와 그것을 PATH 앞에 둔 env — start 와 setsid 사이의 틈을 벌린다.
function slowSetsidShim() {
  const shim = jobTmp('gw-shim-');
  for (const name of ['setsid', 'perl']) {
    const real = spawnSync('sh', ['-c', `command -v ${name}`]).stdout.toString().trim();
    if (!real) continue;
    writeFileSync(join(shim, name), `#!/bin/sh\nsleep 0.5\nexec ${real} "$@"\n`);
    chmodSync(join(shim, name), 0o755);
  }
  return { shim, env: { ...process.env, PATH: `${shim}:${process.env.PATH}` } };
}
// 끝날 때까지(running 이 아닐 때까지) 기다린 상태 — 짧은 명령만 띄우므로 몇 초면 끝난다. runJob 은 bg-job 을 부르는 함수(사본 bg-job 이면 그것).
function waitDone(main, key, runJob = job) {
  for (let i = 0; i < 100; i++) {
    const s = runJob(['status', main, key]).stdout.trim();
    if (s !== 'running') return s;
    spawnSync('sleep', ['0.1']);
  }
  return 'running';
}

test('bg-job start/status: 작업 폴더에서 명령을 돌려 로그를 남기고, 끝나면 passed·failed <코드>', () => {
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  assert.equal(job(['status', main, 'WP-1']).stdout.trim(), 'none');
  const r = job(['start', main, 'WP-1', work, '--', 'sh', '-c', 'pwd; echo done']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^started \d+$/m);
  assert.equal(waitDone(main, 'WP-1'), 'passed');
  const log = readFileSync(join(main, '.work-loop', 'state', 'jobs', 'WP-1.log'), 'utf8');
  assert.match(log, /done/);
  assert.ok(log.includes(work.split('/').pop()), '작업 폴더에서 돌아야 한다');

  job(['start', main, 'WP-1', work, '--', 'sh', '-c', 'exit 3']);
  assert.equal(waitDone(main, 'WP-1'), 'failed 3');
});

// WP-1637 — 기차 게이트는 첫 이슈 키로 띄워, 워크트리 정리(worktree-sweep)가 키가 아니라 작업 폴더로도 도는 작업을 찾아야 한다.
test('bg-job start: 작업 폴더의 실제 경로를 <키>.dir 에 남기고, clear·stop 이 그 파일도 지운다 (WP-1637)', () => {
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  const dir = join(main, '.work-loop', 'state', 'jobs', 'WP-6.dir');
  job(['start', main, 'WP-6', work, '--', 'true']);
  assert.equal(readFileSync(dir, 'utf8'), `${realpathSync(work)}\n`);
  assert.equal(waitDone(main, 'WP-6'), 'passed');
  assert.equal(job(['clear', main, 'WP-6']).stdout.trim(), 'ok');
  assert.equal(existsSync(dir), false);
  job(['start', main, 'WP-6', work, '--', 'sleep', '5']);
  assert.equal(existsSync(dir), true);
  assert.equal(job(['stop', main, 'WP-6']).stdout.trim(), 'ok');
  assert.equal(existsSync(dir), false);
});

test('bg-job start: 돌고 있으면 새로 띄우지 않고 running 으로 exit 1, clear 도 거절하고, stop 은 자식까지 그룹째 끝낸다', () => {
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  job(['start', main, 'WP-2', work, '--', 'sleep', '5']);
  assert.equal(job(['status', main, 'WP-2']).stdout.trim(), 'running');
  const again = job(['start', main, 'WP-2', work, '--', 'true']);
  assert.equal(again.status, 1);
  assert.equal(again.stdout.trim(), 'running');
  assert.equal(job(['clear', main, 'WP-2']).status, 1);
  // 띄운 셸이 새 프로세스 그룹의 대표다 — stop 이 그룹째 끝내 자식(sleep)도 남지 않는다.
  const pid = readFileSync(join(main, '.work-loop', 'state', 'jobs', 'WP-2.pid'), 'utf8').split('-')[0];
  const group = () => spawnSync('ps', ['-axo', 'pgid=']).stdout.toString().split('\n').filter((g) => g.trim() === pid).length;
  assert.ok(group() >= 2, '띄운 셸과 자식이 같은 새 그룹에 있어야 한다');
  assert.equal(job(['stop', main, 'WP-2']).stdout.trim(), 'ok');
  for (let i = 0; i < 50 && group() > 0; i++) spawnSync('sleep', ['0.1']);
  assert.equal(group(), 0);
  assert.equal(job(['status', main, 'WP-2']).stdout.trim(), 'none');
});

/** dash 경로(없으면 빈 문자열). /bin/sh 는 macOS 에서 bash 라, dash 동작(BASH_SOURCE 없음·kill 인자 해석)이 필요한 테스트는 이름으로 부른다. */
const DASH = spawnSync('sh', ['-c', 'command -v dash']).stdout.toString().trim();
/** dash 가 필요한 테스트의 옵션 — 없는 컴퓨터에서는 실패가 아니라 까닭과 함께 건너뛴다. */
const DASH_ONLY = { skip: !DASH && 'dash 가 없다' };

// WP-1207 — dash(우분투 /bin/sh)의 kill 은 `kill -TERM -- <음수>`·`kill -TERM -<pgid>` 같은 꼴을 「Illegal number」로 거절해, stop 이 아무것도
// 끝내지 못하고 「ok」만 냈다. 위 테스트는 /bin/sh 가 dash 인 곳에서만 이 회귀를 잡는다(macOS 는 bash 라 통과) — 어디서나 잡히게 꼴도 고정한다.
test('bg-job stop: 어느 sh 에서나 받는 `kill -s <신호> -- <그룹>` 꼴로만 신호를 보낸다 (WP-1207)', () => {
  const text = readFileSync(join(scripts, 'bg-job'), 'utf8');
  const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  // 신호는 bj_signal 한 곳에서 그룹(음수)·pid 로 보낸다(WP-1965).
  assert.ok(code.includes('kill -s "$1" -- "-$2"'));
  // `kill -s …` 가 아닌 `kill -<신호>` 꼴로 음수(그룹)를 넘기면 dash 가 거절한다.
  assert.ok(!/kill -(?!s\b)[A-Za-z0-9]+\s+(--\s+)?"?-/.test(code), 'dash 가 거절하는 `kill -<신호> [--] -<그룹>` 꼴이 남아 있다');
});

test('bg-job stop: dash 로 불러도 그룹이 실제로 끝난 뒤에 ok 를 낸다 (WP-1207)', DASH_ONLY, () => {
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  let pid = '';
  try {
    const started = spawnSync(DASH, [join(scripts, 'bg-job'), 'start', main, 'WP-3', work, '--', 'sleep', '30']);
    assert.match(started.stdout.toString(), /^started \d+/);
    pid = readFileSync(join(main, '.work-loop', 'state', 'jobs', 'WP-3.pid'), 'utf8').split('-')[0];
    assert.ok(groupAlive(pid), '띄운 그룹이 돌고 있어야 한다');
    const r = spawnSync(DASH, [join(scripts, 'bg-job'), 'stop', main, 'WP-3']);
    assert.equal(r.stdout.toString().trim(), 'ok', r.stderr.toString());
    // stop 이 끝날 때까지 기다리므로 ok 를 낸 때 이미 그룹이 없다.
    assert.equal(groupAlive(pid), false, 'dash 로 부른 stop 이 그룹을 끝내지 않고 ok 를 냈다');
  } finally {
    if (pid) try { process.kill(-Number(pid), 'SIGKILL'); } catch {}
    rmSync(main, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

// WP-1965 — start 가 자식이 setsid 를 마치기 전에 started 를 내면, 곧바로 부른 stop 이 아직 없는 그룹에 신호를 보내고 ok 를 내며 작업이 계속 돌았다.
// setsid·perl 을 0.5초 늦추는 shim 으로 그 틈을 벌려, start 가 새 세션이 선 뒤에야 돌아오고 stop 의 ok 가 작업이 끝났다는 뜻인지 본다.
test('bg-job stop: setsid 가 늦어도 start 직후 stop 의 ok 는 작업이 끝났다는 뜻이다 (WP-1965)', () => {
  const { shim, env } = slowSetsidShim();
  const dash = spawnSync('sh', ['-c', 'command -v dash']).stdout.toString().trim();
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  const pids = [];
  try {
    // 기본 sh 와(있으면) dash 로 같은 순서를 한 번씩 — 키만 다르게.
    const runs = [[join(scripts, 'bg-job'), [], 'WP-7']];
    if (dash) runs.push([dash, [join(scripts, 'bg-job')], 'WP-8']);
    for (const [bin0, args, key] of runs) {
      const started = spawnSync(bin0, [...args, 'start', main, key, work, '--', 'sleep', '30'], { env, encoding: 'utf8' });
      assert.match(started.stdout, /^started \d+$/m, started.stderr);
      const pid = readFileSync(join(main, '.work-loop', 'state', 'jobs', `${key}.pid`), 'utf8').split('-')[0];
      pids.push([pid, lstart(pid)]);
      const r = spawnSync(bin0, [...args, 'stop', main, key], { env, encoding: 'utf8' });
      assert.equal(r.stdout.trim(), 'ok', r.stderr);
      assert.equal(pidAlive(pid), false, 'stop 이 ok 를 냈는데 작업이 살아 있다');
      assert.equal(groupAlive(pid), false, 'stop 이 ok 를 냈는데 그룹이 남아 있다');
      assert.equal(spawnSync(bin0, [...args, 'status', main, key], { env, encoding: 'utf8' }).stdout.trim(), 'none');
    }
    // 대기는 setsid 가 늦을 때만 길어진다 — 평소(shim 없음) start 는 느려지지 않는다.
    const t0 = Date.now();
    const quick = spawnSync(join(scripts, 'bg-job'), ['start', main, 'WP-9', work, '--', 'true'], { encoding: 'utf8' });
    assert.match(quick.stdout, /^started (\d+)$/m, quick.stderr);
    const quickPid = quick.stdout.match(/^started (\d+)$/m)[1];
    pids.push([quickPid, lstart(quickPid)]);
    assert.ok(Date.now() - t0 < 3000, `start 가 너무 오래 걸렸다: ${Date.now() - t0}ms`);
  } finally {
    // 정리용 SIGKILL 은 그 pid 가 띄운 그 작업일 때만(시작 시각이 띄운 직후 읽은 것과 같을 때) — 재사용된 남의 pid·그룹을 죽이지 않는다.
    // 그룹이 남았으면 그룹째, 회귀로 그룹 없이(setsid 전) pid 만 남았으면 pid 로.
    for (const [pid, started] of pids) {
      // 끝난 pid 는 lstart 가 '' 라 같지 않다.
      if (!started || lstart(pid) !== started) continue;
      try { process.kill(groupAlive(pid) ? -Number(pid) : Number(pid), 'SIGKILL'); } catch {}
    }
    rmSync(shim, { recursive: true, force: true });
    rmSync(main, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

// WP-1965 — start 가 setsid 를 기다리는 동안(최대 5초) status 가 none 이 되면 worktree-sweep 이 작업 없음으로 보고 워크트리를 지우거나 같은 키로 중복 start 할 수 있다.
// setsid 를 0.5초 늦추는 shim 아래 start 를 띄워 두고, start 가 끝나기 전(대기 중) pid 파일이 생긴 시점에 status 가 running 인지 본다.
// 고정 시각(예: 0.3초)에 보면 느린 CI 에서 start 가 pid 파일을 쓰기 전에 봐 흔들리므로 pid 파일이 생기기를 기다린다.
test('bg-job start: setsid 를 기다리는 동안에도 status 는 running 이다 (WP-1965)', async () => {
  const { shim, env } = slowSetsidShim();
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  let out = '';
  const child = spawn(join(scripts, 'bg-job'), ['start', main, 'WP-6', work, '--', 'sleep', '30'], { env });
  child.stdout.on('data', (c) => { out += c; });
  const done = new Promise((res) => child.on('close', res));
  try {
    const pidFile = join(main, '.work-loop', 'state', 'jobs', 'WP-6.pid');
    let closed = false;
    done.then(() => { closed = true; });
    for (let i = 0; i < 100 && !existsSync(pidFile) && !closed; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(closed, false, 'start 가 대기 없이 끝났다 — shim 지연이 적용되지 않았다');
    const status = spawnSync(join(scripts, 'bg-job'), ['status', main, 'WP-6'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(status, 'running', 'start 대기 중 status 가 running 이 아니다');
    await done;
    assert.match(out, /^started \d+$/m);
  } finally {
    await done;
    spawnSync(join(scripts, 'bg-job'), ['stop', main, 'WP-6']);
    rmSync(shim, { recursive: true, force: true });
    rmSync(main, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

// WP-1965 리뷰 후속 — 시작 시각 없이 "<pid>-" 로 남은 pid 파일이면 그 pid 가 재사용된 남의 프로세스일 수 있다. stop 은 그 pid 에 직접 신호를
// 보내지 않아야 한다(그룹 신호만). 이 테스트와 같은 그룹의 sleep 을 남의 프로세스로 두면 그룹 신호는 닿지 않으니, 살아남고 stop 은 끝내지 못했다(exit 2)고 한다.
test('bg-job stop: 시작 시각 없는 pid 파일의 pid 에는 직접 신호를 보내지 않는다 (WP-1965)', async () => {
  const main = gitMain('gw-main-');
  const dir = join(main, '.work-loop', 'state', 'jobs');
  mkdirSync(dir, { recursive: true });
  const other = spawn('sleep', ['30']);
  // 신호를 받아 끝나도 node 가 거두기 전엔 좀비로 ps 에 남으므로, 살아 있는지는 exit 이벤트로 본다.
  let exited = false;
  other.on('exit', () => { exited = true; });
  try {
    writeFileSync(join(dir, 'WP-11.pid'), `${other.pid}-\n`);
    const r = job(['stop', main, 'WP-11']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(exited, false, '키 없는 pid 파일의 pid(남의 프로세스일 수 있음)에 신호를 보냈다');
  } finally {
    other.kill('SIGKILL');
    rmSync(main, { recursive: true, force: true });
  }
});

test('bg-job status: exit 파일 없이 프로세스가 사라졌거나 pid 가 재사용됐으면 lost, clear 뒤에는 none', () => {
  const main = gitMain('gw-main-');
  const dir = join(main, '.work-loop', 'state', 'jobs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'WP-3.pid'), '999999-Thu_Oct_15_06_00_00_2026\n');
  assert.equal(job(['status', main, 'WP-3']).stdout.trim(), 'lost');
  // 살아 있는 pid(이 테스트 프로세스)라도 시작 시각이 다르면 재사용으로 본다.
  writeFileSync(join(dir, 'WP-3.pid'), `${process.pid}-Thu_Oct_15_06_00_00_2026\n`);
  assert.equal(job(['status', main, 'WP-3']).stdout.trim(), 'lost');
  // 띄울 때 시작 시각을 못 읽어 "<pid>-" 로 남았으면 살아 있는지만 본다.
  writeFileSync(join(dir, 'WP-3.pid'), `${process.pid}-\n`);
  assert.equal(job(['status', main, 'WP-3']).stdout.trim(), 'running');
  writeFileSync(join(dir, 'WP-3.pid'), '999999-\n');
  assert.equal(job(['status', main, 'WP-3']).stdout.trim(), 'lost');
  assert.equal(job(['clear', main, 'WP-3']).stdout.trim(), 'ok');
  assert.equal(job(['status', main, 'WP-3']).stdout.trim(), 'none');
});

test('bg-job: 이상한 이슈 키·없는 작업 폴더·-- 빠짐·모르는 명령이면 exit 2', () => {
  const main = gitMain('gw-main-');
  assert.equal(job(['status', main, '../x']).status, 2);
  assert.equal(job(['start', main, 'WP-4', join(main, 'nope'), '--', 'true']).status, 2);
  assert.equal(job(['start', main, 'WP-4', main, 'true']).status, 2);
  assert.equal(job(['kill', main, 'WP-4']).status, 2);
});

// WP-2414 — bg-job 의 명령은 gw-test-lock 아래서 돈다. env 는 PATH·HOME 에 AI 폴더(잠금 범위)만 더한다.
function jobEnv(ai) {
  return { PATH: process.env.PATH, HOME: home, GENIA_WORKS_AGENT_DIR: ai };
}
function jobIn(ai, args) {
  return spawnSync(join(scripts, 'bg-job'), args, { encoding: 'utf8', env: jobEnv(ai) });
}
function sleepSync(ms) {
  spawnSync('sleep', [String(ms / 1000)]);
}
function pollUntil(cond, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    sleepSync(50);
  }
  return cond();
}
function readOr(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

test('bg-job start: 같은 AI 폴더의 두 작업은 겹치지 않는다 (WP-2414)', () => {
  const ai = jobTmp('gw-ai-');
  const main1 = gitMain('gw-main-');
  const main2 = gitMain('gw-main-');
  const work1 = jobTmp('gw-work-');
  const work2 = jobTmp('gw-work-');
  try {
    // 첫 작업을 3초 자게 해 아래 running 단언이 시간에 민감하지 않게 한다.
    const a = jobIn(ai, ['start', main1, 'WP-21', work1, '--', 'sh', '-c', `touch "${ai}/a.start"; sleep 3; touch "${ai}/a.end"`]);
    assert.match(a.stdout, /^started \d+$/m, a.stderr);
    assert.ok(pollUntil(() => existsSync(join(ai, 'a.start'))), '첫 작업이 잠금을 잡고 시작해야 한다');
    const b = jobIn(ai, ['start', main2, 'WP-22', work2, '--', 'sh', '-c', `test -e "${ai}/a.end" && echo after || echo overlap`]);
    assert.match(b.stdout, /^started \d+$/m, b.stderr);
    // 둘째는 첫 작업이 끝나기 전엔 잠금을 기다리며 running 이다.
    assert.equal(jobIn(ai, ['status', main2, 'WP-22']).stdout.trim(), 'running');
    assert.ok(pollUntil(() => jobIn(ai, ['status', main2, 'WP-22']).stdout.trim() !== 'running'), '둘째가 끝나야 한다');
    const log = readOr(join(main2, '.work-loop', 'state', 'jobs', 'WP-22.log'));
    assert.match(log, /after/);
    assert.doesNotMatch(log, /overlap/);
    assert.match(log, /대기합니다/);
    assert.match(log, /락 획득/);
    assert.equal(jobIn(ai, ['status', main2, 'WP-22']).stdout.trim(), 'passed');
    assert.ok(pollUntil(() => jobIn(ai, ['status', main1, 'WP-21']).stdout.trim() !== 'running'));
    assert.equal(jobIn(ai, ['status', main1, 'WP-21']).stdout.trim(), 'passed');
  } finally {
    jobIn(ai, ['stop', main1, 'WP-21']);
    jobIn(ai, ['stop', main2, 'WP-22']);
  }
});

test('bg-job stop: 잠금을 기다리는 작업도 끝내고 잠금을 쥔 쪽은 그대로 (WP-2414)', async () => {
  const ai = jobTmp('gw-ai-');
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  // 바깥에서 gw-test-lock 으로 잠금을 쥔다 — 획득 줄을 볼 때까지 기다린다.
  const holder = spawn(join(scripts, 'gw-test-lock'), ['sleep', '20'], { env: jobEnv(ai), stdio: ['ignore', 'pipe', 'pipe'] });
  let held = '';
  holder.stdout.on('data', (c) => { held += c; });
  try {
    // 표준 출력 이벤트는 이벤트 루프가 돌아야 들어오므로 여기만 비동기로 기다린다.
    for (let i = 0; i < 200 && !/락 획득/.test(held); i++) await new Promise((res) => setTimeout(res, 50));
    assert.match(held, /락 획득/, '바깥이 잠금을 쥐어야 한다');
    const s = jobIn(ai, ['start', main, 'WP-23', work, '--', 'sh', '-c', `touch "${work}/ran"`]);
    // 출력 형식이 어긋나면 TypeError 로 원인이 가려지지 않게 한 번 잡아 단언한다.
    const started = s.stdout.match(/^started (\d+)$/m);
    assert.ok(started, s.stdout + s.stderr);
    const pid = started[1];
    const logFile = join(main, '.work-loop', 'state', 'jobs', 'WP-23.log');
    assert.ok(pollUntil(() => /대기합니다/.test(readOr(logFile))), '대기 줄이 로그에 생겨야 한다');
    assert.equal(jobIn(ai, ['status', main, 'WP-23']).stdout.trim(), 'running');
    // stop 은 그룹이 끝난 뒤에야 ok 를 내므로 따로 기다리지 않는다.
    assert.equal(jobIn(ai, ['stop', main, 'WP-23']).stdout.trim(), 'ok');
    assert.equal(existsSync(join(work, 'ran')), false, '끝낸 작업의 명령이 돌았다');
    assert.equal(pidAlive(holder.pid), true, '잠금을 쥔 쪽이 살아 있어야 한다');
    assert.equal(groupAlive(pid), false, '대기하던 그룹이 남아 있다');
  } finally {
    holder.kill('SIGKILL');
  }
});

// WP-2414 — 잠금 안에서 부른 start 도 재진입 표시를 물려주지 않는다: 작업은 스스로 잠금을 잡아야 한다.
test('bg-job start: 재진입 표시가 env 에 있어도 작업은 잠금을 잡는다 (WP-2414)', () => {
  const ai = jobTmp('gw-ai-');
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  const lockPath = join(realpathSync(ai), '.test-gate.lock');
  const env = { ...jobEnv(ai), TEST_GATE_LOCK_HELD: '1', TEST_GATE_LOCK_HELD_PATH: lockPath };
  try {
    const s = spawnSync(join(scripts, 'bg-job'), ['start', main, 'WP-24', work, '--', 'true'], { encoding: 'utf8', env });
    assert.match(s.stdout, /started (\d+)/, s.stderr);
    const logFile = join(main, '.work-loop', 'state', 'jobs', 'WP-24.log');
    assert.ok(pollUntil(() => /락 획득/.test(readOr(logFile))), '작업이 잠금을 잡아야 한다: ' + readOr(logFile));
  } finally {
    jobIn(ai, ['stop', main, 'WP-24']);
  }
});

// WP-2693 — work-loop 이 IDLE 을 보내 세션 하트비트 파일이 지워져도, bg-job 이 도는 동안은 그 이슈로 하트비트가 이어져야 서버가 AI 를 응답 없음으로 보지 않는다.
// scripts 폴더를 임시 폴더로 복사하고 그 안의 gw-heartbeat 를 「받은 키를 HB_LOG 에 적는」 가짜로 바꿔, 사본의 bg-job 으로 곁 루프를 본다.
function hbJob({ fakeHb = '#!/bin/sh\necho "$1" >> "$HB_LOG"\n' } = {}) {
  const copy = jobTmp('gw-hbscripts-');
  cpSync(scripts, copy, { recursive: true });
  writeFileSync(join(copy, 'gw-heartbeat'), fakeHb);
  chmodSync(join(copy, 'gw-heartbeat'), 0o755);
  const hbLog = join(jobTmp('gw-hblog-'), 'hb.log');
  const env = { PATH: process.env.PATH, HOME: home, HB_LOG: hbLog, GW_BG_HEARTBEAT_SEC: '1' };
  const run = (args) => spawnSync(join(copy, 'bg-job'), args, { encoding: 'utf8', env });
  return { run, hbLog, copy, env };
}
function hbLines(hbLog) {
  return existsSync(hbLog) ? readFileSync(hbLog, 'utf8').split('\n').filter(Boolean) : [];
}
// 끝난/멈춘 작업의 pid 파일에서 pid(= 프로세스 그룹 번호)를 읽는다.
function jobPid(main, key) {
  return readFileSync(join(main, '.work-loop', 'state', 'jobs', key + '.pid'), 'utf8').trim().split('-')[0];
}

test('bg-job start: 이슈 키 작업이 도는 동안 GW_BG_HEARTBEAT_SEC 마다 gw-heartbeat <키> 를 부른다 (WP-2693)', () => {
  const { run, hbLog } = hbJob();
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  assert.match(run(['start', main, 'WP-1', work, '--', 'sleep', '5']).stdout, /^started \d+$/m);
  assert.equal(waitDone(main, 'WP-1', run), 'passed');
  const lines = hbLines(hbLog);
  // 첫 호출은 곧바로(약 1초 안), 이후 1초마다 — 5초 작업이면 넉넉히 3번 이상이 기대되나 느린 CI 를 위해 2번 이상만 본다.
  assert.ok(lines.length >= 2, '하트비트가 두 번 이상: ' + lines.length);
  assert.ok(lines.every((l) => l === 'WP-1'), lines.join(','));
});

test('bg-job start: 이슈 키가 아닌 작업(green)은 하트비트를 보내지 않는다 (WP-2693)', () => {
  const { run, hbLog } = hbJob();
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  run(['start', main, 'green', work, '--', 'sleep', '3']);
  assert.equal(waitDone(main, 'green', run), 'passed');
  assert.deepEqual(hbLines(hbLog), []);
});

// WP-2693 리뷰 후속 — 곁 루프가 gw-heartbeat(느린 서버를 흉내 낸 긴 sleep — curl 에 해당)를 돌리는 중에 작업이 끝나도, 그 자손이 그룹에 남지 않는다.
test('bg-job: 하트비트 호출이 도는 중에 작업이 끝나도 곁 루프의 자손이 남지 않는다 (WP-2693 리뷰 후속)', () => {
  const { run } = hbJob({ fakeHb: '#!/bin/sh\nsleep 30\n' });
  const work = jobTmp('gw-work-');
  // 정상 종료 경로만 곁 루프의 TERM trap 을 본다(stop 은 그룹째 끝낸다): 첫 하트비트(sleep 30)가 도는 중에 작업(1초)이 끝나면 곧 그룹이 빈다.
  const mainA = gitMain('gw-main-');
  run(['start', mainA, 'WP-6', work, '--', 'sleep', '1']);
  assert.equal(waitDone(mainA, 'WP-6', run), 'passed');
  assert.ok(pollUntil(() => !groupAlive(jobPid(mainA, 'WP-6')), 3000), '정상 종료 뒤 하트비트 자손이 남았다');
});

test('bg-job: 작업이 끝나거나 stop 하면 곁 루프가 남지 않는다 (WP-2693)', () => {
  const { run, hbLog } = hbJob();
  const work = jobTmp('gw-work-');
  // (a) 정상 종료 — 끝난 뒤 1초 안에 그룹에 프로세스가 없다(진행 중이던 sleep 도 남기지 않는다).
  const mainA = gitMain('gw-main-');
  run(['start', mainA, 'WP-2', work, '--', 'sleep', '2']);
  assert.equal(waitDone(mainA, 'WP-2', run), 'passed');
  spawnSync('sleep', ['1']);
  assert.equal(groupAlive(jobPid(mainA, 'WP-2')), false, '정상 종료 뒤 곁 루프가 남았다');
  // (b) stop — ok 뒤 그룹에 프로세스가 없다. stop 이 pid 파일을 지우므로 start 출력에서 pid 를 읽는다.
  const mainB = gitMain('gw-main-');
  const started = run(['start', mainB, 'WP-3', work, '--', 'sleep', '30']).stdout.match(/started (\d+)/);
  assert.ok(started);
  spawnSync('sleep', ['1.5']);
  assert.equal(run(['stop', mainB, 'WP-3']).stdout.trim(), 'ok');
  assert.equal(groupAlive(started[1]), false, 'stop 뒤 곁 루프가 남았다');
  // (c) 실패·즉시 종료 — 첫 하트비트가 곧바로 나가도 작업 결과는 그대로다.
  const mainC = gitMain('gw-main-');
  run(['start', mainC, 'WP-4', work, '--', 'sh', '-c', 'exit 3']);
  assert.equal(waitDone(mainC, 'WP-4', run), 'failed 3');
  run(['start', mainC, 'WP-5', work, '--', 'true']);
  assert.equal(waitDone(mainC, 'WP-5', run), 'passed');
  assert.ok(hbLines(hbLog).every((l) => l.startsWith('WP-')), '하트비트 줄은 이슈 키만');
});

// WP-2693 — 곁 루프는 떨어진 프로세스라 세션 신원을 거슬러 찾지 못한다: start 가 세션 안에서 정한 이름을 곁 루프에 넘겨야 한다.
test('bg-job start: 세션이 고른 신원을 곁 루프의 gw-heartbeat 가 쓴다 (WP-2693)', () => {
  const { run, hbLog, copy } = hbJob({ fakeHb: '#!/bin/sh\necho "$1 ${GENIA_WORKS_AS:-}" >> "$HB_LOG"\n' });
  // gw-session-key 는 처음 부를 때만 키를 낸다 — start 안(세션)에서만 풀리고, 떨어진 곁 루프에서는 풀리지 않는 상황.
  const marker = join(copy, 'sk-called');
  writeFileSync(join(copy, 'gw-session-key'), `#!/bin/sh\n[ -f "${marker}" ] && exit 1\n: > "${marker}"\necho fixed-key\n`);
  chmodSync(join(copy, 'gw-session-key'), 0o755);
  const sessions = join(home, '.genia-works', 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'fixed-key'), 'ai-x\n');
  const main = gitMain('gw-main-');
  const work = jobTmp('gw-work-');
  try {
    assert.match(run(['start', main, 'WP-1', work, '--', 'sleep', '3']).stdout, /^started \d+$/m);
    assert.equal(waitDone(main, 'WP-1', run), 'passed');
    const lines = hbLines(hbLog);
    assert.ok(lines.length >= 1, '하트비트가 한 번 이상');
    assert.ok(lines.every((l) => l === 'WP-1 ai-x'), lines.join(','));
  } finally {
    rmSync(join(sessions, 'fixed-key'), { force: true });
  }
});

// WP-2693 — 하트비트 실패 줄은 작업 로그가 아니라 <키>.hb 에 남고, clear·stop 이 지운다.
test('bg-job: 하트비트 실패 줄은 .hb 에 남고 작업 로그에 섞이지 않으며 clear·stop 이 지운다 (WP-2693)', () => {
  const { run } = hbJob({ fakeHb: '#!/bin/sh\necho "hb-fail" >&2\n' });
  const work = jobTmp('gw-work-');
  const mainA = gitMain('gw-main-');
  const jobs = join(mainA, '.work-loop', 'state', 'jobs');
  run(['start', mainA, 'WP-6', work, '--', 'sleep', '2']);
  assert.equal(waitDone(mainA, 'WP-6', run), 'passed');
  assert.match(readOr(join(jobs, 'WP-6.hb')), /hb-fail/);
  assert.doesNotMatch(readOr(join(jobs, 'WP-6.log')), /hb-fail/);
  assert.equal(run(['clear', mainA, 'WP-6']).stdout.trim(), 'ok');
  assert.equal(existsSync(join(jobs, 'WP-6.hb')), false, 'clear 가 .hb 를 지워야 한다');
  run(['start', mainA, 'WP-7', work, '--', 'sleep', '30']);
  spawnSync('sleep', ['1.5']);
  assert.ok(existsSync(join(jobs, 'WP-7.hb')));
  assert.equal(run(['stop', mainA, 'WP-7']).stdout.trim(), 'ok');
  assert.equal(existsSync(join(jobs, 'WP-7.hb')), false, 'stop 이 .hb 를 지워야 한다');
});

// ---------------------------------------------------------------- gw-events (WP-720)

/**
 * 가짜 알림 서버 — /events 는 events 를 SSE 로 내고 연결을 열어 둔다(endFirst 면 첫 연결은 events 를 낸 뒤 끊고, 다음 연결은 빈 채로 연다).
 * /notifications/unread-count 는 status 를 낸다. 받은 인증 헤더를 모은다.
 */
async function fakeEventServer({ events = [], status = 200, endFirst = false } = {}) {
  let streams = 0;
  const auths = [];
  const server = createServer((req, res) => {
    auths.push(req.headers.authorization);
    if (status !== 200) {
      res.writeHead(status);
      res.end();
      return;
    }
    if (req.url.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':connected\n\n');
      streams += 1;
      if (endFirst && streams > 1) return; // 다시 붙은 연결은 빈 채로 열어 둔다.
      for (const [name, data] of events) res.write(`event:${name}\ndata:${JSON.stringify(data)}\n\n`);
      if (endFirst) res.end();
      return; // 연결을 열어 둔다(서버 ping 없이 — 합친 줄은 이 테스트 동안 나오지 않는다).
    }
    res.writeHead(200);
    res.end('{"count":0}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // 열린 SSE 연결까지 끊어야 close 가 끝난다.
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, auths, close };
}

/**
 * gw-events 를 띄워 waitMs 동안의 표준 출력을 모은다(끝나면 종료 코드도). 시간이 지나면 SIGTERM 으로 끝내고 자식(curl)이 남지 않았는지도 본다.
 * inPs 면 가짜 ps 표에 자기 행(gw-events)을 먼저 쓰고 exec 로 띄운다 — 같은 pid 라 스크립트가 자기 키(pid-시작 시각)를 읽을 수 있다.
 */
async function runEvents(args, env, waitMs, { inPs = false } = {}) {
  const register = 'printf "%s|400|Thu Oct 15 06:41:00 2026|sh /x/scripts/gw-events\\n" $$ >> "$FAKE_PS_TABLE"; exec "$0" "$@"';
  const [cmd, argv] = inPs ? ['sh', ['-c', register, join(scripts, 'gw-events'), ...args]] : [join(scripts, 'gw-events'), args];
  const p = spawn(cmd, argv, {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_START_PID: '500', ...env },
  });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const exited = new Promise((r) => p.on('exit', (code) => r(code)));
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), waitMs))]);
  if (code === null) {
    p.kill('SIGTERM');
    await exited;
  }
  const orphans = spawnSync('pgrep', ['-P', String(p.pid)], { encoding: 'utf8' }).stdout.trim();
  return { out, code, orphans };
}

test('gw-events: AI 키 신원이 아니면 한 줄 알리고 끝난다', async () => {
  const r = await runEvents(['WP'], {}, 3000);
  assert.equal(r.code, 1);
  assert.match(r.out, /^gw-events: AI 키 신원이 아니어서/);
});

test('gw-events: 맡은 프로젝트의 알림만 wake 줄로, 몰아친 알림은 합친다 — 키는 출력하지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventServer({
    events: [
      ['notify.created', { type: 'ASSIGNED', issueId: 1, issueKey: 'HR-3', projectKey: 'HR' }],
      ['chat.message.created', { projectKey: 'WP', body: 'x' }],
      ['notify.created', { type: 'REMINDER' }],
      ['notify.created', { type: 'ISSUE_CHAT_MENTION', issueId: 2, issueKey: 'WP-12', projectKey: 'WP' }],
      ['notify.created', { type: 'COMMENTED', issueId: 2, issueKey: 'WP-12', projectKey: 'WP' }],
    ],
  });
  try {
    const r = await runEvents(['WP,QA'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url }, 2500);
    assert.equal(r.out, 'wake WP-12 ISSUE_CHAT_MENTION\n');
    assert.equal(r.orphans, '');
    assert.equal(srv.auths[0], 'Bearer ak_FAKE_DEV');
    assert.ok(!r.out.includes('ak_FAKE_DEV'));
  } finally {
    srv.close();
  }
});

test('gw-events: 인증이 거부되면 한 줄 알리고 끝난다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventServer({ status: 401 });
  try {
    const r = await runEvents(['WP'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url }, 5000);
    assert.equal(r.code, 1);
    assert.match(r.out, /^gw-events: 인증 실패\(HTTP 401\)/);
  } finally {
    srv.close();
  }
});

test('gw-events: 연결이 끊기면 미뤄 둔 줄을 내고, 다시 붙으면 reconnect 줄을 낸다 — 소문자 프로젝트 키도 맞춘다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventServer({
    endFirst: true,
    events: [
      ['notify.created', { type: 'ISSUE_CHAT_MENTION', issueId: 2, issueKey: 'WP-12', projectKey: 'WP' }],
      ['notify.created', { type: 'COMMENTED', issueId: 2, issueKey: 'WP-12', projectKey: 'WP' }],
    ],
  });
  try {
    // 끊긴 뒤 5초 쉬고 다시 붙는다.
    const r = await runEvents(['wp'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url }, 8000);
    assert.equal(r.out, 'wake WP-12 ISSUE_CHAT_MENTION\nwake WP-12 COMMENTED\nwake - reconnect\n');
    assert.equal(r.orphans, '');
  } finally {
    srv.close();
  }
});

test('gw-events: 한 세션에 하나만 — 이미 돌고 있으면 아무 줄 없이 끝난다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventServer();
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url };
  try {
    const first = runEvents(['WP'], env, 3000, { inPs: true });
    await new Promise((r) => setTimeout(r, 800));
    const second = await runEvents(['WP'], env, 2000);
    assert.equal(second.code, 0);
    assert.equal(second.out, '');
    assert.equal((await first).code, null); // 첫 것은 끝까지 돌다가 테스트가 끝냈다.
  } finally {
    srv.close();
  }
});

// ---------------------------------------------------------------- start-agent 도우미 (WP-1011·WP-1046)

/** 가짜 프로젝트 목록 서버 — status 와 body 를 내고, 받은 인증 헤더·주소를 모은다. */
async function fakeProjectServer({ status = 200, body = '{"content":[],"page":0,"size":100,"totalElements":0,"totalPages":0}', pages } = {}) {
  const reqs = [];
  const server = createServer((req, res) => {
    reqs.push({ url: req.url, auth: req.headers.authorization });
    // pages 가 있으면 page 쿼리에 맞는 항목(객체 → JSON)을, 없거나 범위 밖이면 body 를 낸다. 항목이 숫자면 그 상태 코드로 답한다.
    const pg = Number(new URL(req.url, 'http://x').searchParams.get('page'));
    const entry = pages?.[pg];
    const st = typeof entry === 'number' ? entry : status;
    res.writeHead(st, { 'Content-Type': 'application/json' });
    res.end(st === 200 ? (entry && typeof entry === 'object' ? JSON.stringify(entry) : body) : '{"status":' + st + '}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, reqs, close: () => server.close() };
}

/** 스크립트를 비동기로 띄운다 — 같은 프로세스의 가짜 서버가 답해야 하므로 spawnSync 로는 기다릴 수 없다. */
function runAsync(cmd, args, env = {}) {
  const p = spawn(join(scripts, cmd), args, {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, ...env },
  });
  let stdout = '';
  let stderr = '';
  p.stdout.on('data', (d) => (stdout += d));
  p.stderr.on('data', (d) => (stderr += d));
  return new Promise((r) => p.on('close', (status) => r({ status, stdout, stderr })));
}

const agentProjects = (args, env) => runAsync('gw-agent-projects', args, env);

test('gw-agent-projects: 등록한 AI 키로 프로젝트 목록 한 페이지(100개씩)를 그대로 내고, 키는 어디에도 내지 않는다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const body = '{"content":[{"key":"WP","viewerRole":"MEMBER","repositoryUrl":"https://github.com/x/y.git"}],"page":1,"size":100,"totalElements":101,"totalPages":2}';
  const srv = await fakeProjectServer({ body });
  try {
    const r = await agentProjects(['kodi', '1'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, body + '\n');
    assert.deepEqual(srv.reqs, [{ url: '/api/v1/projects?page=1&size=100', auth: 'Bearer ak_FAKE_KODI' }]);
    assert.doesNotMatch(r.stdout + r.stderr, /ak_FAKE_KODI/);
  } finally {
    srv.close();
  }
});

test('gw-agent-projects: 키 거절(401)은 4, 권한 없음(403)은 6, 서버 오류는 5 — 한 줄만 알린다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const cases = [
    [401, 4, /kodi 키가 거절됐습니다\(HTTP 401\)/],
    [403, 6, /kodi 에게 프로젝트를 볼 권한이 없습니다\(HTTP 403\)/],
    [500, 5, /읽지 못했습니다\(HTTP 500/],
  ];
  for (const [status, code, msg] of cases) {
    const srv = await fakeProjectServer({ status });
    try {
      const r = await agentProjects(['kodi'], { GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, code);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, msg);
      assert.equal(srv.reqs[0].url, '/api/v1/projects?page=0&size=100');
    } finally {
      srv.close();
    }
  }
});

test('gw-agent-projects: 서버에 닿지 못하면 5 — 주소 끝의 / 는 떼고 부른다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const down = await agentProjects(['kodi'], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(down.status, 5);
  assert.match(down.stderr, /서버에 닿지 못했습니다\(http:\/\/127\.0\.0\.1:9\/api\/v1\)/);
  const srv = await fakeProjectServer();
  try {
    assert.equal((await agentProjects(['kodi'], { GENIA_WORKS_API_URL: srv.url + '//' })).status, 0);
    assert.equal(srv.reqs[0].url, '/api/v1/projects?page=0&size=100');
  } finally {
    srv.close();
  }
});

test('gw-agent-projects: 키 파일이 깨졌으면 「없음」과 나눠 알린다', async () => {
  const dir = join(home, '.genia-works', 'keys');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'kodi'), 'not a key\n');
  const r = await agentProjects(['kodi'], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /kodi 키 파일이 키 형식이 아닙니다/);
});

test('gw-agent-projects: 키가 없거나 인자가 잘못되면 서버에 묻지 않고 끝난다', async () => {
  const noKey = await agentProjects(['kodi'], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /kodi 키가 이 컴퓨터에 없습니다/);
  assert.equal((await agentProjects([])).status, 2);
  assert.equal((await agentProjects(['kodi', '-1'])).status, 2);
  assert.equal((await agentProjects(['../x'])).status, 1);
});

// WP-1265·1275 — 「이 AI 가 맡을 프로젝트」는 서버(GET /agent-runtime/me/projects)가 고르고 --assigned 가 줄로 바꾼다.
// start-agent 스킬과 작업 공간 엔트리포인트·알림 감시가 이것을 부른다.
const hasJq = spawnSync('jq', ['--version']).status === 0;
const jqTest = (name, fn) => test(name, { skip: !hasJq && 'jq 없음' }, fn);
const ASSIGNED_URL = '/api/v1/agent-runtime/me/projects';

jqTest('gw-agent-projects --assigned: 서버가 고른 목록을 한 번에 받아 「키<탭>주소<탭>브랜치」로 낸다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const body = JSON.stringify([
    { projectKey: 'WD', name: 'WD', repositoryUrl: 'https://g/wd.git', repositoryBranch: 'develop' },
    { projectKey: 'WP', name: 'WP', repositoryUrl: 'https://g/wp.git', repositoryBranch: null },
    { projectKey: 'a/../b', name: 'x', repositoryUrl: 'https://g/c.git' }, // 서버가 걸러도 폴더·칸 이름이 될 수 없는 키는 한 번 더 버린다
    { projectKey: 'EM', name: 'x', repositoryUrl: '' },
    { projectKey: 'ZZ_9-x', name: 'x', repositoryUrl: 'https://g/zz.git' },
  ]);
  const srv = await fakeProjectServer({ body });
  try {
    const r = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'WD\thttps://g/wd.git\tdevelop\nWP\thttps://g/wp.git\t\nZZ_9-x\thttps://g/zz.git\t\n');
    // 프로젝트 목록을 쪽마다 받지 않고 한 번만 부른다
    assert.deepEqual(srv.reqs, [{ url: ASSIGNED_URL, auth: 'Bearer ak_FAKE_KODI' }]);
    assert.doesNotMatch(r.stdout + r.stderr, /ak_FAKE_KODI/);
  } finally {
    srv.close();
  }
});

jqTest('gw-agent-projects --assigned: 맡을 프로젝트가 없으면 빈 출력으로 0', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const srv = await fakeProjectServer({ body: '[]' });
  try {
    const r = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  } finally {
    srv.close();
  }
});

jqTest('gw-agent-projects --assigned: 401 은 4, AI 키가 아니면(403) 6, 옛 서버(404)·서버 오류·JSON 아님은 5', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  for (const [status, code, msg] of [
    [401, 4, /거절됐습니다\(HTTP 401\)/],
    [403, 6, /AI 의 키인지 확인하세요/],
    [404, 5, /Works 를 새 버전으로 올리세요/],
    [500, 5, /읽지 못했습니다\(HTTP 500/],
  ]) {
    const srv = await fakeProjectServer({ status });
    try {
      const r = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, code);
      assert.match(r.stderr, msg);
      assert.equal(r.stdout, '');
    } finally {
      srv.close();
    }
  }
  const down = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(down.status, 5);
  for (const body of ['not json', '{"content":[]}']) {
    const bad = await fakeProjectServer({ body });
    try {
      const r = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: bad.url });
      assert.equal(r.status, 5);
      assert.match(r.stderr, /JSON 으로 읽지 못했습니다/);
    } finally {
      bad.close();
    }
  }
});

// WP-2706 리뷰 후속 — 소속 목록(실제 멤버, 저장소 연결과 상관없음)은 GET /projects 를 끝 페이지까지 읽어 viewerRole 이 있는 키만 낸다.
jqTest('gw-agent-projects --member: 끝 페이지까지 읽어 viewerRole 이 있는 프로젝트 키만 한 줄씩 낸다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const pages = [
    { content: [{ key: 'WD', viewerRole: 'OWNER' }, { key: 'ADM', viewerRole: null }, { key: 'a/../b', viewerRole: 'MEMBER' }], page: 0, size: 100, totalElements: 4, totalPages: 2 },
    { content: [{ key: 'WP', viewerRole: 'MEMBER' }], page: 1, size: 100, totalElements: 4, totalPages: 2 },
  ];
  const srv = await fakeProjectServer({ pages });
  try {
    const r = await agentProjects(['--member', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'WD\nWP\n');
    assert.deepEqual(srv.reqs.map((q) => q.url), ['/api/v1/projects?page=0&size=100', '/api/v1/projects?page=1&size=100']);
    assert.doesNotMatch(r.stdout + r.stderr, /ak_FAKE_KODI/);
  } finally {
    srv.close();
  }
});

jqTest('gw-agent-projects --member: 중간 페이지를 못 읽으면 일부만 내지 않고 실패로 끝낸다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const pages = [
    { content: [{ key: 'WD', viewerRole: 'OWNER' }], page: 0, size: 100, totalElements: 2, totalPages: 2 },
    500,
  ];
  const srv = await fakeProjectServer({ pages });
  try {
    const r = await agentProjects(['--member', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 5);
    assert.equal(r.stdout, '');
  } finally {
    srv.close();
  }
});

jqTest('gw-agent-projects --member: 읽는 사이 프로젝트가 앞 페이지로 옮겨 겹치고 하나를 놓치면 실패로 끝낸다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  // 전체 3개인데 WD 가 두 페이지에 다 나오고 WP 를 놓쳤다 — 서로 다른 키 2개 ≠ totalElements 3.
  const pages = [
    { content: [{ key: 'WD', viewerRole: 'OWNER' }, { key: 'OPS', viewerRole: 'MEMBER' }], page: 0, size: 2, totalElements: 3, totalPages: 2 },
    { content: [{ key: 'WD', viewerRole: 'OWNER' }], page: 1, size: 2, totalElements: 3, totalPages: 2 },
  ];
  const srv = await fakeProjectServer({ pages });
  try {
    const r = await agentProjects(['--member', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 5);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /다 읽지 못했습니다/);
  } finally {
    srv.close();
  }
});

jqTest('gw-agent-projects --member: 페이지 정보(totalPages·totalElements)가 없으면 첫 페이지만으로 끝내지 않고 실패한다', async () => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const srv = await fakeProjectServer({ body: JSON.stringify({ content: [{ key: 'WD', viewerRole: 'OWNER' }], page: 0 }) });
  try {
    const r = await agentProjects(['--member', 'kodi'], { GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 5);
    assert.equal(r.stdout, '');
  } finally {
    srv.close();
  }
});

test('gw-agent-projects --assigned: 키 없음·깨진 키는 1, 인자가 잘못되면 2', async () => {
  const noKey = await agentProjects(['--assigned', 'kodi'], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /kodi 키가 이 컴퓨터에 없습니다/);
  assert.equal((await agentProjects(['--assigned'])).status, 2);
  assert.equal((await agentProjects(['--assigned', 'kodi', '1'])).status, 2);
  assert.equal((await agentProjects(['--assigned', '../x'])).status, 1);
});

// ---------------------------------------------------------------- agent-window — 진짜 tmux 로 (WP-1053)
// 칸 나누기·죽은 칸·다시 띄우기는 tmux 의 실제 동작이라 가짜로는 지킬 수 없다(WP-1046 의 결함이 가짜 tmux 로만 보다 빠졌다).
// 테스트마다 이름이 다른 격리 서버(-L)를 설정 파일 없이(-f /dev/null) 띄워 사람의 tmux 와 섞이지 않게 하고, 끝나면 서버째 끈다.
const hasTmux = spawnSync('tmux', ['-V']).status === 0;
const tmuxTest = (name, fn) => test(name, { skip: !hasTmux && 'tmux 없음' }, fn);
let tmuxSeq = 0;

/** 격리 tmux 서버 — wrapper 는 GW_TMUX 로 넘길 실행 파일, tmux(...) 는 같은 서버에 명령을 보낸다. */
function tmuxServer(t) {
  const wrapper = join(home, 'tmux');
  writeFileSync(wrapper, `#!/bin/sh\nexec tmux -L gwtest-${process.pid}-${++tmuxSeq} -f /dev/null "$@"\n`);
  chmodSync(wrapper, 0o755);
  const tmux = (...args) => spawnSync(wrapper, args, { encoding: 'utf8' }).stdout.trim();
  t.after(() => tmux('kill-server'));
  return { wrapper, tmux };
}

/** 세션의 칸을 「창 이름 · 칸 id · 죽음 여부 · 키 · pid」 객체로 읽는다. */
function panes(tmux, session) {
  return tmux('list-panes', '-s', '-t', `=${session}`, '-F', '#W|#{pane_id}|#{pane_dead}|#{@gw_key}|#{pane_pid}')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [win, id, dead, key, pid] = l.split('|');
      return { win, id, dead: dead === '1', key, pid };
    });
}

const until = async (cond) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 30));
  assert.ok(cond());
};

function agentWindow(wrapper, args) {
  return run('agent-window', args, { env: { GW_TMUX: wrapper } });
}

tmuxTest('agent-window: 세션이 없으면 work 창 하나로 만들고, 다음 프로젝트는 같은 창에 칸으로 나눈다 — 명령 인자는 공백·한글도 그대로', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const out = join(home, 'args');
  const record = ['sh', '-c', 'pwd > "$0"; printf "%s\\n" "$@" >> "$0"; exec sleep 60', out, '/loop /genia-works:work-loop WP --queue "AI 개발팀"'];
  const r = agentWindow(wrapper, ['kodi', 'WP', home, ...record]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'started kodi\n');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('AI'));
  assert.equal(readFileSync(out, 'utf8'), `${home}\n/loop /genia-works:work-loop WP --queue "AI 개발팀"\n`);

  assert.equal(agentWindow(wrapper, ['kodi', 'HR', home, 'sleep', '60']).stdout, 'started kodi\n');
  assert.deepEqual(panes(tmux, 'kodi').map((p) => [p.win, p.key]), [['work', 'WP'], ['work', 'HR']]);
  // 붙은 사람이 클릭으로 칸을 고르고, 칸 위에 키가 보이고, 끝난 칸이 남게.
  assert.equal(tmux('show-options', '-v', '-t', '=kodi:', 'mouse'), 'on');
  assert.equal(tmux('show-options', '-wv', '-t', '=kodi:=work', 'remain-on-exit'), 'on');
  assert.equal(tmux('show-options', '-wv', '-t', '=kodi:=work', 'pane-border-status'), 'top');
  assert.match(tmux('show-options', '-wv', '-t', '=kodi:=work', 'pane-border-format'), /@gw_key/);
});

tmuxTest('agent-window: 돌던 칸은 exists 로 두고, 끝난 칸(죽은 칸)은 그 자리에서 다시 띄워 revived', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']);
  agentWindow(wrapper, ['kodi', 'HR', home, 'true']);
  await until(() => panes(tmux, 'kodi').find((p) => p.key === 'HR')?.dead);
  const before = panes(tmux, 'kodi');

  assert.equal(agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']).stdout, 'exists kodi\n');
  assert.equal(agentWindow(wrapper, ['kodi', 'HR', home, 'sleep', '60']).stdout, 'revived kodi\n');
  const after = panes(tmux, 'kodi');
  assert.deepEqual(after.map((p) => [p.id, p.key, p.dead]), before.map((p) => [p.id, p.key, false]));
  assert.equal(after[0].pid, before[0].pid); // 돌던 칸은 건드리지 않았다.
});

tmuxTest('agent-window --restart: 돌던 칸도 그 자리에서 다시 띄우고 키 표시는 남는다, 없던 칸은 started', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']);
  const [before] = panes(tmux, 'kodi');
  assert.equal(agentWindow(wrapper, ['--restart', 'kodi', 'WP', home, 'sleep', '61']).stdout, 'restarted kodi\n');
  const [after] = panes(tmux, 'kodi');
  assert.equal(after.id, before.id);
  assert.equal(after.key, 'WP');
  assert.notEqual(after.pid, before.pid);
  assert.equal(agentWindow(wrapper, ['--restart', 'kodi', 'OPS', home, 'sleep', '60']).stdout, 'started kodi\n');
});

tmuxTest('agent-window: 예전 구성(프로젝트마다 창 + home)은 legacy 로 두고, --restart 때 칸으로 옮기며 그 옛 창만 닫는다 — home 은 둔다', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  tmux('new-session', '-d', '-s', 'kodi', '-n', 'home', 'sleep', '60');
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'WP', 'sleep', '60');
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'HR', 'sleep', '60');

  assert.equal(agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']).stdout, 'legacy kodi\n');
  assert.equal(tmux('list-windows', '-t', '=kodi', '-F', '#W'), 'home\nWP\nHR');

  assert.equal(agentWindow(wrapper, ['--restart', 'kodi', 'WP', home, 'sleep', '60']).stdout, 'started kodi\n');
  // 옮기다 멈췄으면(HR 이 아직 옛 창) 그냥 부르기는 HR 칸을 더 띄우지 않는다 — 같은 clone 에 work-loop 가 둘이 되지 않게.
  assert.equal(agentWindow(wrapper, ['kodi', 'HR', home, 'sleep', '60']).stdout, 'legacy kodi\n');
  assert.equal(agentWindow(wrapper, ['--restart', 'kodi', 'HR', home, 'sleep', '60']).stdout, 'started kodi\n');
  // home 창은 사람이 그 안에서 start-agent 를 돌리고 있을 수 있어 닫지 않는다.
  assert.equal(tmux('list-windows', '-t', '=kodi', '-F', '#W #{window_active}'), 'home 0\nwork 1');
  assert.deepEqual(panes(tmux, 'kodi').filter((p) => p.win === 'work').map((p) => p.key), ['WP', 'HR']);
  assert.equal(tmux('show-options', '-v', '-t', '=kodi:', 'mouse'), 'on');
  // 옮긴 뒤 남은 옛 창(연결이 지워진 프로젝트)은 home 이 없으니 새 프로젝트 더하기를 막지 않는다.
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'OLD', 'sleep', '60');
  assert.equal(agentWindow(wrapper, ['kodi', 'OPS', home, 'sleep', '60']).stdout, 'started kodi\n');
});

tmuxTest('agent-window: 곧바로 끝나는 명령(claude 실행 실패 등)도 칸이 남아 다음 부르기가 revived 로 다시 띄운다', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  assert.equal(agentWindow(wrapper, ['kodi', 'WP', home, 'false']).stdout, 'started kodi\n');
  await until(() => panes(tmux, 'kodi')[0]?.dead);
  assert.equal(panes(tmux, 'kodi')[0].key, 'WP');
  assert.equal(agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']).stdout, 'revived kodi\n');
  assert.equal(panes(tmux, 'kodi')[0].dead, false);
});

tmuxTest('agent-window: 붙은 화면이 작아 더 나눌 자리가 없으면 그 프로젝트만 따로 창을 띄우고, 다시 부르면 그 칸을 찾는다', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']);
  tmux('resize-window', '-t', '=kodi:=work', '-x', '12', '-y', '4');
  for (const k of ['HR', 'OPS']) assert.equal(agentWindow(wrapper, ['kodi', k, home, 'sleep', '60']).stdout, 'started kodi\n');
  assert.deepEqual(panes(tmux, 'kodi').map((p) => [p.win, p.key]), [['work', 'WP'], ['work', 'HR'], ['OPS', 'OPS']]);
  assert.equal(agentWindow(wrapper, ['kodi', 'OPS', home, 'sleep', '60']).stdout, 'exists kodi\n');
});

tmuxTest('agent-window --keys: 칸마다 프로젝트 키, 키 없는 칸(예전 구성의 창·home)은 창 이름 — 세션이 없으면 3', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const keys = (name) => run('agent-window', ['--keys', name], { env: { GW_TMUX: wrapper } });
  assert.equal(keys('dev.kodi').status, 3);
  tmux('new-session', '-d', '-s', 'dev_kodi', '-n', 'home', 'sleep', '60');
  tmux('new-window', '-d', '-t', '=dev_kodi:', '-n', 'OLD', 'sleep', '60');
  agentWindow(wrapper, ['--restart', 'dev.kodi', 'WP', home, 'sleep', '60']);
  assert.equal(keys('dev.kodi').stdout, 'home\nOLD\nWP\n');
});

tmuxTest('agent-window: 같은 세션을 여럿이 동시에 불러도 차례로 해 같은 프로젝트 칸은 하나만 생긴다', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']);
  const outs = await Promise.all(Array.from({ length: 4 }, () => runAsync('agent-window', ['kodi', 'HR', home, 'sleep', '60'], { GW_TMUX: wrapper })));
  assert.deepEqual(outs.map((o) => o.stdout).sort(), ['exists kodi\n', 'exists kodi\n', 'exists kodi\n', 'started kodi\n']);
  assert.deepEqual(panes(tmux, 'kodi').map((p) => p.key), ['WP', 'HR']);
});

tmuxTest('agent-window: 신원 이름의 . 은 tmux 처럼 _ 로 바꿔 — 다시 불러도 같은 세션의 칸을 찾아 exists', (t) => {
  const { wrapper } = tmuxServer(t);
  assert.equal(agentWindow(wrapper, ['dev.kodi', 'WP', home, 'sleep', '60']).stdout, 'started dev_kodi\n');
  assert.equal(agentWindow(wrapper, ['dev.kodi', 'WP', home, 'sleep', '60']).stdout, 'exists dev_kodi\n');
});

test('agent-window: tmux 가 없으면 no-tmux 로 3', () => {
  const r = run('agent-window', ['kodi', 'WP', '/x', 'claude'], { env: { GW_TMUX: '/nonexistent/tmux' } });
  assert.equal(r.status, 3);
  assert.equal(r.stdout, 'no-tmux\n');
});

// ---------------------------------------------------------------- agent-home — AI 폴더 설정·새 프로젝트 확인 (WP-1053)

function aiDir() {
  const d = join(home, 'agents', 'kodi');
  mkdirSync(d, { recursive: true });
  return d;
}

test('agent-home: queue 는 더는 get/set 하지 못하고(2), unset queue 는 queue 줄만 지운다(WP-2708)', () => {
  const d = aiDir();
  const conf = join(d, 'agent.conf');
  // 이름 목록에서 빠졌다 — 읽기·쓰기는 모르는 이름이다.
  assert.equal(run('agent-home', [d, 'get', 'queue']).status, 2);
  assert.equal(run('agent-home', [d, 'set', 'queue', 'x']).status, 2);
  // agent.conf 가 없으면 아무것도 하지 않고 0 — 파일을 만들지도 않는다.
  const none = run('agent-home', [d, 'unset', 'queue']);
  assert.deepEqual([none.status, none.stdout], [0, '']);
  assert.equal(existsSync(conf), false);
  // queue 줄만 지우고 다른 줄(cli=codex)은 남긴다.
  writeFileSync(conf, 'cli=codex\nqueue=AI 개발팀\n');
  const r = run('agent-home', [d, 'unset', 'queue']);
  assert.deepEqual([r.status, r.stdout], [0, '']);
  assert.equal(readFileSync(conf, 'utf8'), 'cli=codex\n');
  assert.deepEqual(readdirSync(d).filter((f) => f.includes('.tmp.')), []);
  // queue 줄이 없으면 파일을 건드리지 않는다(내용 그대로).
  assert.equal(run('agent-home', [d, 'unset', 'queue']).status, 0);
  assert.equal(readFileSync(conf, 'utf8'), 'cli=codex\n');
  // queue 줄만 있던 conf 는 빈 파일이 된다(빈 줄 하나가 남지 않는다).
  writeFileSync(conf, 'queue=AI 개발팀\n');
  assert.equal(run('agent-home', [d, 'unset', 'queue']).status, 0);
  assert.equal(readFileSync(conf, 'utf8'), '');
  writeFileSync(conf, 'cli=codex\n');
  // unset 은 queue 만 허용한다 — 다른 이름·이름 없음은 2, 잘못된 AI 폴더도 2.
  assert.equal(run('agent-home', [d, 'unset', 'cli']).status, 2);
  assert.equal(run('agent-home', [d, 'unset']).status, 2);
  assert.equal(readFileSync(conf, 'utf8'), 'cli=codex\n');
  assert.equal(run('agent-home', [join(home, 'nope'), 'unset', 'queue']).status, 2);
});

test('agent-home get/set cli: 저장한 적 없으면 claude, 띄울 수 있는 실행기(claude·genia·codex·opencode·antigravity)만 저장한다(WP-1292·1410·2913)', () => {
  const d = aiDir();
  assert.equal(run('agent-home', [d, 'get', 'cli']).stdout, 'claude\n');
  assert.equal(run('agent-home', [d, 'set', 'cli', 'antigravity']).status, 0);
  assert.equal(run('agent-home', [d, 'get', 'cli']).stdout, 'antigravity\n');
  assert.equal(run('agent-home', [d, 'set', 'cli', 'opencode']).status, 0);
  assert.equal(run('agent-home', [d, 'get', 'cli']).stdout, 'opencode\n');
  assert.equal(run('agent-home', [d, 'set', 'cli', 'genia']).status, 0);
  assert.equal(run('agent-home', [d, 'get', 'cli']).stdout, 'genia\n');
  assert.equal(run('agent-home', [d, 'set', 'cli', 'gemini']).status, 2);
  assert.equal(run('agent-home', [d, 'get', 'cli']).stdout, 'genia\n');
});

test('agent-home: 모르는 이름·줄바꿈·큰따옴표 든 값·없는 폴더·모르는 명령은 2', () => {
  const d = aiDir();
  assert.equal(run('agent-home', [d, 'get', 'operator']).status, 2);
  assert.equal(run('agent-home', [d, 'set', 'cli', 'a\nb']).status, 2);
  assert.equal(run('agent-home', [d, 'set', 'cli', 'AI "개발"']).status, 2);
  assert.equal(run('agent-home', [join(home, 'nope'), 'get', 'cli']).status, 2);
  mkdirSync(join(home, 'a b'));
  assert.equal(run('agent-home', [join(home, 'a b'), 'get', 'cli']).status, 2); // AI 이름이 될 수 없는 폴더 이름
  assert.equal(run('agent-home', [d, 'wipe']).status, 2);
});

test('agent-home due: 5분 구간마다 처음 하나만 0 — 칸 여럿이 함께 깨어나도 하나만 확인하고, 지난 구간 표시는 지운다', async () => {
  const d = aiDir();
  // AI 폴더가 비었으면(start-agent 로 띄운 칸이 아님) 조용히 1.
  const outside = run('agent-home', ['', 'due']);
  assert.deepEqual([outside.status, outside.stderr], [1, '']);
  mkdirSync(join(d, 'state', 'checked-1'), { recursive: true }); // 지난 구간
  const results = await Promise.all(Array.from({ length: 6 }, () => runAsync('agent-home', [d, 'due'])));
  assert.deepEqual(results.map((r) => r.status).sort(), [0, 1, 1, 1, 1, 1]);
  assert.equal(run('agent-home', [d, 'due']).status, 1);
  assert.deepEqual(readdirSync(join(d, 'state')).filter((f) => f.startsWith('checked-')), [`checked-${Math.floor(Date.now() / 1000 / 300)}`]);
});

tmuxTest('agent-home missing: 받은 키 중 칸이 없는 키만 낸다 — 예전 구성의 프로젝트 창도 칸으로 본다', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  const missing = (...keys) => run('agent-home', [d, 'missing', ...keys], { env: { GW_TMUX: wrapper } });
  assert.equal(missing('WP').status, 3); // AI 의 tmux 세션이 없다.
  tmux('new-session', '-d', '-s', 'kodi', '-n', 'home', 'sleep', '60');
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'OPS', 'sleep', '60');
  agentWindow(wrapper, ['--restart', 'kodi', 'WP', home, 'sleep', '60']);
  assert.equal(missing('WP', 'HR', 'OPS').stdout, 'HR\n');
  assert.equal(missing('WP', 'HR', 'OPS').stdout, 'HR\n'); // 띄울 때까지 매번 낸다.
  agentWindow(wrapper, ['kodi', 'HR', home, 'sleep', '60']);
  assert.equal(missing('WP', 'HR', 'OPS').stdout, '');
  // 키로 쓸 수 없는 값은 매번 내지 않고 건너뛴다.
  assert.equal(missing('WP', 'a b').stdout, '');
});

// ---------------------------------------------------------------- agent-project — 저장소 준비·칸 띄우기 (WP-1053)

const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** 원격 저장소(bare) — main 에 guide.md(추적 파일), dev 브랜치가 있다. 주소(경로)를 돌려준다. */
function remoteRepo(name = 'remote.git') {
  const src = join(home, `${name}-src`);
  git('init', '-q', src);
  writeFileSync(join(src, 'guide.md'), '# 안내\n');
  git('-C', src, 'add', '.');
  git('-C', src, 'commit', '-qm', 'init');
  git('-C', src, 'branch', 'dev');
  const bare = join(home, name);
  git('clone', '-q', '--bare', src, bare);
  return bare;
}

test('agent-project repo: 없으면 clone(기본 브랜치로), 있으면 fetch — 바뀐 것 없는 clone 만 새 기본 브랜치로 옮긴다', () => {
  const d = aiDir();
  const url = remoteRepo();
  const repo = (...a) => run('agent-project', ['repo', d, 'WP', url, ...a]);
  const first = repo('dev');
  assert.deepEqual([first.status, first.stdout], [0, 'cloned\n']);
  assert.equal(git('-C', join(d, 'repos', 'WP'), 'branch', '--show-current'), 'dev');
  assert.equal(repo('dev').stdout, 'fetched\n');
  assert.equal(repo('main').stdout, 'fetched\nbranch-switched main\n');
  writeFileSync(join(d, 'repos', 'WP', 'wip.txt'), 'x');
  assert.equal(repo('dev').stdout, 'fetched\nbranch-kept dev\n');
});

// ---- gw_git_exclude — 로컬 설계 폴더를 info/exclude 에 넣는다 (WP-2707)

const DESIGN_LINES = ['docs/superpowers/', '.superpowers/'];
const excludeLines = (repo) => readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n');
const count = (lines, l) => lines.filter((x) => x === l).length;
const gitExclude = (repo) => spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_git_exclude "$2"', 'sh', scripts, repo], { encoding: 'utf8' });

test('agent-project repo 는 clone 한 저장소의 info/exclude 에 로컬 설계 폴더 두 줄을 넣는다 (WP-2707)', () => {
  const d = aiDir();
  const url = remoteRepo();
  const r = run('agent-project', ['repo', d, 'WP', url]);
  assert.deepEqual([r.status, r.stdout], [0, 'cloned\n']);
  const lines = excludeLines(join(d, 'repos', 'WP'));
  for (const l of DESIGN_LINES) assert.equal(count(lines, l), 1, l);
});

test('agent-project repo·sync 를 거듭 불러도 두 줄은 한 번씩만 있다 (WP-2707)', () => {
  const d = aiDir();
  const url = remoteRepo();
  run('agent-project', ['repo', d, 'WP', url]);
  run('agent-project', ['repo', d, 'WP', url]);
  const s = run('agent-project', ['sync', d, 'WP']);
  assert.deepEqual([s.status, s.stdout], [0, '']);
  const lines = excludeLines(join(d, 'repos', 'WP'));
  for (const l of DESIGN_LINES) assert.equal(count(lines, l), 1, l);
});

test('agent-project sync 는 이미 clone 된 저장소에도 줄을 넣는다 (WP-2707)', () => {
  const d = aiDir();
  const url = remoteRepo();
  run('agent-project', ['repo', d, 'WP', url]);
  const folder = join(d, 'repos', 'WP');
  writeFileSync(join(folder, '.git', 'info', 'exclude'), '# git ls-files --others --exclude-from=.git/info/exclude\n');
  assert.equal(run('agent-project', ['sync', d, 'WP']).stdout, '');
  const lines = excludeLines(folder);
  for (const l of DESIGN_LINES) assert.equal(count(lines, l), 1, l);
});

test('gw_git_exclude 는 끝 줄바꿈 없는 파일·없는 info 폴더·비슷한 줄을 다룬다 (WP-2707)', () => {
  const repo = join(home, 'ge-repo');
  git('init', '-q', repo);
  const file = join(repo, '.git', 'info', 'exclude');
  // (a) 끝 줄바꿈 없는 파일 — 새 줄이 앞 줄에 붙지 않는다.
  writeFileSync(file, 'foo');
  const a = gitExclude(repo);
  assert.deepEqual([a.status, a.stdout], [0, '']);
  assert.deepEqual(excludeLines(repo).filter(Boolean), ['foo', ...DESIGN_LINES]);
  // (b) info 폴더가 없어도 만든다.
  rmSync(join(repo, '.git', 'info'), { recursive: true });
  assert.equal(gitExclude(repo).status, 0);
  assert.deepEqual(excludeLines(repo).filter(Boolean), DESIGN_LINES);
  // (c) 비슷하지만 다른 줄만 있으면 정확한 줄을 더한다.
  writeFileSync(file, 'docs/superpowers\n/docs/superpowers/\n');
  assert.equal(gitExclude(repo).status, 0);
  const lines = excludeLines(repo);
  assert.equal(count(lines, 'docs/superpowers/'), 1);
  assert.equal(count(lines, 'docs/superpowers'), 1);
  assert.equal(count(lines, '/docs/superpowers/'), 1);
  assert.equal(count(lines, '.superpowers/'), 1);
});

test('gw_git_exclude 는 저장소가 아니면 1 을 내고 stdout 이 비어 있다 (WP-2707)', () => {
  const dir = join(home, 'ge-plain');
  mkdirSync(dir, { recursive: true });
  const r = gitExclude(dir);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
});

test('gw_git_exclude 는 저장소 안의 하위 폴더면 위쪽 저장소의 exclude 를 고치지 않고 1 을 낸다 (WP-2707)', () => {
  const repo = join(home, 'ge-parent');
  git('init', '-q', repo);
  const sub = join(repo, 'sub');
  mkdirSync(sub, { recursive: true });
  const file = join(repo, '.git', 'info', 'exclude');
  const before = readFileSync(file, 'utf8');
  const r = gitExclude(sub);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('gw_git_exclude 는 쓰지 못하면 1 을 내고 stdout 이 비며 stderr 는 정확히 한 줄이다 (WP-2707)', (t) => {
  if (process.getuid && process.getuid() === 0) return t.skip('root 는 읽기 전용 파일에도 쓴다');
  const repo = join(home, 'ge-ro');
  git('init', '-q', repo);
  const file = join(repo, '.git', 'info', 'exclude');
  writeFileSync(file, '# 비어 있음\n');
  chmodSync(file, 0o444);
  t.after(() => chmodSync(file, 0o644));
  const r = gitExclude(repo);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.split('\n').filter((l) => l.trim() !== '').length, 1, r.stderr);
});

test('agent-project repo·sync: 작업 폴더를 origin 의 같은 브랜치로 앞당기고, 바뀐 파일이 있거나 갈라졌으면 그대로 둔다 (WP-1566)', () => {
  const d = aiDir();
  const url = remoteRepo();
  const folder = join(d, 'repos', 'WP');
  const src = join(home, 'remote.git-src');
  const sync = () => run('agent-project', ['sync', d, 'WP']);
  // 원격 main 에 새 커밋을 올린다 — 추적 파일(guide.md)이 바뀐 것처럼.
  const pushRemote = (text) => {
    writeFileSync(join(src, 'guide.md'), text);
    git('-C', src, 'commit', '-qam', text);
    git('-C', src, 'push', '-q', url, 'main');
  };
  assert.equal(sync().status, 2, '받은 저장소가 없으면 2');
  run('agent-project', ['repo', d, 'WP', url]);
  const fresh = sync();
  assert.deepEqual([fresh.status, fresh.stdout], [0, ''], '뒤처지지 않았으면 아무것도 내지 않는다');

  pushRemote('# 안내\n- username: `planner`\n');
  assert.equal(run('agent-project', ['repo', d, 'WP', url]).stdout, 'fetched\nfast-forwarded main\n');
  assert.match(readFileSync(join(folder, 'guide.md'), 'utf8'), /planner/);

  pushRemote('# 안내 2\n');
  assert.equal(sync().stdout, 'fast-forwarded main\n');
  assert.equal(sync().stdout, '', '앞당긴 뒤에는 할 일이 없다');
  assert.equal(readFileSync(join(folder, 'guide.md'), 'utf8'), '# 안내 2\n');

  // 추적 파일이 바뀌었으면 앞당기지 않고 바뀐 것도 건드리지 않는다. 추적하지 않는 파일은 막지 않는다.
  pushRemote('# 안내 3\n');
  writeFileSync(join(folder, 'guide.md'), 'local edit\n');
  assert.equal(sync().stdout, 'ff-kept main\n');
  assert.equal(readFileSync(join(folder, 'guide.md'), 'utf8'), 'local edit\n');
  git('-C', folder, 'checkout', '-q', '--', '.');
  writeFileSync(join(folder, 'untracked.txt'), 'x');
  assert.equal(sync().stdout, 'fast-forwarded main\n');

  // 갈라졌으면(로컬에만 있는 커밋) 그대로 둔다 — reset 하지 않는다.
  pushRemote('# 안내 4\n');
  writeFileSync(join(folder, 'local.txt'), 'y');
  git('-C', folder, 'add', 'local.txt');
  git('-C', folder, 'commit', '-qm', 'local');
  const head = git('-C', folder, 'rev-parse', 'HEAD');
  assert.equal(sync().stdout, 'ff-kept main\n');
  assert.equal(git('-C', folder, 'rev-parse', 'HEAD'), head);

  // 브랜치가 아니면(detached) 손대지 않는다.
  git('-C', folder, 'checkout', '-q', '--detach', 'origin/main~1');
  assert.equal(sync().stdout, '');
});

test('agent-project repo: 폴더 주소가 설정과 다르면 건드리지 않고 url-changed(5), clone 실패는 clone-failed(4), 안내 파일(옛 project.md)이 없어도 알리지 않는다 (WP-2708)', () => {
  const d = aiDir();
  const url = remoteRepo();
  run('agent-project', ['repo', d, 'WP', url]);
  const other = remoteRepo('other.git');
  const changed = run('agent-project', ['repo', d, 'WP', other]);
  assert.deepEqual([changed.status, changed.stdout], [5, 'url-changed\n']);
  const failed = run('agent-project', ['repo', d, 'HR', join(home, 'nope.git')]);
  assert.deepEqual([failed.status, failed.stdout], [4, 'clone-failed\n']);
  assert.equal(existsSync(join(d, 'repos', 'HR')), false);
  const src = join(home, 'remote.git-src');
  git('-C', src, 'rm', '-q', 'guide.md');
  git('-C', src, 'commit', '-qm', 'no guide');
  const bare = join(home, 'plain.git');
  git('clone', '-q', '--bare', src, bare);
  assert.equal(run('agent-project', ['repo', d, 'OPS', bare]).stdout, 'cloned\n');
  assert.equal(run('agent-project', ['repo', d, 'WP', '']).status, 2);
  assert.equal(run('agent-project', ['repo', d, '../x', url]).status, 2);
  // AI 이름이 될 수 없는 폴더(me 는 「내 토큰」 예약어)는 받지 않는다.
  mkdirSync(join(home, 'agents', 'me'));
  assert.equal(run('agent-project', ['repo', join(home, 'agents', 'me'), 'WP', url]).status, 2);
  // 같은 키를 살아 있는 다른 쪽이 잡고 있으면 busy(6) — 잡은 쪽이 끝났으면(또는 주인을 적기 전에 죽은 지 1분이 넘었으면) 넘겨받는다.
  const lock = join(d, 'state', 'launch-WP.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), `${process.pid}\n`);
  const busy = run('agent-project', ['repo', d, 'WP', url]);
  assert.deepEqual([busy.status, busy.stdout], [6, 'busy\n']);
  writeFileSync(join(lock, 'owner'), '999999\n');
  assert.equal(run('agent-project', ['repo', d, 'WP', url]).stdout, 'fetched\n');
  mkdirSync(lock);
  assert.equal(run('agent-project', ['repo', d, 'WP', url]).status, 6); // 주인을 아직 적지 않은 잠금
  const old = Date.now() / 1000 - 2 * 60;
  utimesSync(lock, old, old);
  assert.equal(run('agent-project', ['repo', d, 'WP', url]).stdout, 'fetched\n');
  assert.equal(existsSync(lock), false);
  // 반쯤 받다 끊긴 clone 은 임시 폴더에만 남는다 — 제자리 폴더가 생기지 않는다.
  assert.deepEqual(readdirSync(join(d, 'repos')).filter((f) => f.includes('.clone.')), []);
});

tmuxTest('agent-project add: 새 프로젝트를 clone 해 칸으로 띄우고, 실패는 이유를 기록해 1시간 동안 다시 하지 않으며, 띄우면 기록을 지운다', (t) => {
  const { wrapper } = tmuxServer(t);
  const d = aiDir();
  const url = remoteRepo();
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 60\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const add = (...a) => run('agent-project', ['add', d, ...a], { env: { GW_TMUX: wrapper } });

  const bad = add('HR', join(home, 'nope.git'));
  assert.deepEqual([bad.status, bad.stdout], [1, 'clone-failed\n']);
  assert.equal(run('agent-project', ['failures', d]).stdout, 'HR clone-failed\n');
  const backoff = add('HR', url);
  assert.deepEqual([backoff.status, backoff.stdout], [7, 'backoff\n']);

  const ok = add('WP', url);
  assert.deepEqual([ok.status, ok.stdout], [0, 'cloned\nstarted kodi\n']);
  assert.equal(add('WP', url).stdout, 'fetched\nexists kodi\n');
  // 1시간이 지나면 다시 해 보고, 띄우면 그 키의 실패 기록을 지운다.
  const old = Date.now() / 1000 - 61 * 60;
  utimesSync(join(d, 'state', 'launch-failed-HR'), old, old);
  assert.equal(add('HR', url).stdout, 'cloned\nstarted kodi\n');
  assert.equal(run('agent-project', ['failures', d]).stdout, '');
  assert.equal(readdirSync(join(d, 'state')).filter((f) => f.endsWith('.lock')).length, 0);
});

test('agent-project locate: 처음 홈은 new 로 확인받아 --set 으로 기억하고, 다른 폴더에서 불러도 그 홈을 쓴다 — 그 AI 폴더가 사라지면 다시 new', () => {
  mkdirSync(join(home, 'agents'), { recursive: true });
  mkdirSync(join(home, 'elsewhere'));
  // 경로는 실제 경로로 낸다(macOS 의 /var → /private/var).
  const first = realpathSync(join(home, 'agents'));
  const other = realpathSync(join(home, 'elsewhere'));
  const locate = (cur, ...a) => run('agent-project', ['locate', 'kodi', cur, ...a], { env: { GW_TMUX: '/nonexistent/tmux' } });
  // 기억도 칸도 없으면 확인을 받는다 — 재부팅 뒤 엉뚱한 폴더에서 부른 경우를 걸러 내려는 것.
  assert.equal(locate(first).stdout, `new ${first}\n`);
  assert.equal(locate(first, '--set').stdout, `here ${first}\n`);
  mkdirSync(join(first, 'kodi'));
  assert.equal(locate(first).stdout, `here ${first}\n`);
  assert.equal(locate(other).stdout, `elsewhere ${first}\n`);
  // 그 AI 폴더가 지금 폴더 아래 있으면(기억이 없어도) 그 폴더다.
  rmSync(join(first, 'kodi'), { recursive: true });
  assert.equal(locate(other).stdout, `new ${other}\n`);
  mkdirSync(join(other, 'kodi'));
  assert.equal(locate(other).stdout, `here ${other}\n`);
  assert.equal(locate(first).stdout, `elsewhere ${other}\n`);
  assert.equal(run('agent-project', ['locate', 'me', other]).status, 2);
  assert.equal(run('agent-project', ['locate', 'kodi', join(home, 'nope')]).status, 2);
});

tmuxTest('agent-project locate: 기억이 없으면(0.1.22 이하로 띄움) 돌고 있는 칸의 폴더에서 홈을 찾고, 여러 홈이면 ambiguous 로 고르게 한다', (t) => {
  const { wrapper } = tmuxServer(t);
  const first = join(home, 'agents');
  const worktree = join(first, 'kodi', 'repos', 'WP', '.claude', 'worktrees', 'WP-1');
  mkdirSync(worktree, { recursive: true });
  agentWindow(wrapper, ['kodi', 'WP', worktree, 'sleep', '60']);
  const locate = () => run('agent-project', ['locate', 'kodi', home], { env: { GW_TMUX: wrapper } });
  assert.equal(locate().stdout, `elsewhere ${realpathSync(first)}\n`);

  // 홈이 바뀌던 결함으로 두 홈에서 칸이 돌면 짐작하지 않는다.
  rmSync(join(home, '.genia-works', 'agents'), { recursive: true });
  const second = join(home, 'x.y');
  mkdirSync(join(second, 'kodi', 'repos', 'HR'), { recursive: true });
  agentWindow(wrapper, ['kodi', 'HR', join(second, 'kodi', 'repos', 'HR'), 'sleep', '60']);
  const r = locate();
  assert.equal(r.status, 3);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['ambiguous', ...[realpathSync(first), realpathSync(second)].sort()]);
});

tmuxTest('agent-project start: 그 AI 신원·AI 폴더·자동 압축 40%·저장한 대기열 라벨·이 셸의 setup-token 으로 work-loop 를 칸에 띄운다', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
  // 옛 버전이 저장한 대기열 라벨 — start 는 이것을 싣지 않고 지운다(WP-2708).
  writeFileSync(join(d, 'agent.conf'), 'queue=AI 개발팀\n');
  // claude 대신 받은 환경·인자를 적는 가짜 — PATH 앞에 둔다.
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\n{ pwd; env | grep -E "^(GENIA_WORKS_|CLAUDE_)" | sort; printf "%s\\n" "$@"; } > "$HOME/claude-args"\nexec sleep 60\n');
  chmodSync(join(bin, 'claude'), 0o755);
  // 셸에 CLAUDE_CODE_OAUTH_TOKEN 이 있으면(Pod — Secret 에서 받는다) 칸에도 그 토큰이 간다(WP-1334). tmux 서버는 이 호출이 처음 띄운다 — 서버 환경으로 새면
  // 사람의 다른 tmux 창과 토큰 없이 다시 띄운 칸에도 토큰이 남으므로, 아래에서 서버 환경·칸 명령에 원문이 없는지도 본다.
  const r = run('agent-project', ['start', d, 'WP'], {
    env: { GW_TMUX: wrapper, GENIA_WORKS_API_URL: 'http://127.0.0.1:6160/api/v1', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-test' },
  });
  assert.deepEqual([r.status, r.stdout], [0, 'started kodi\n']);
  const out = join(home, 'claude-args');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/loop'));
  assert.equal(readFileSync(out, 'utf8'), [
    join(realpathSync(d), 'repos', 'WP'),
    'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=40',
    'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-test',
    `GENIA_WORKS_AGENT_DIR=${realpathSync(d)}`,
    'GENIA_WORKS_API_URL=http://127.0.0.1:6160/api/v1',
    'GENIA_WORKS_AS=kodi',
    'GENIA_WORKS_PANE_WAKES=1',
    'GENIA_WORKS_PROJECT=WP',
    'GENIA_WORKS_UNATTENDED=1',
    'GENIA_WORKS_WAKE_MODE=pane',
    '--permission-mode',
    'bypassPermissions',
    '/loop /genia-works:work-loop WP',
    '',
  ].join('\n'));
  assert.ok(!readFileSync(join(d, 'agent.conf'), 'utf8').includes('queue='));
  // 토큰은 홈 아래 권한 600 파일로만 건넨다 — tmux 서버 환경·칸 시작 명령에는 원문이 없다.
  const tokfile = join(home, '.genia-works', 'agents', 'kodi', 'claude-token');
  assert.equal(readFileSync(tokfile, 'utf8'), 'sk-ant-oat01-test\n');
  assert.equal(statSync(tokfile).mode & 0o777, 0o600);
  assert.ok(!tmux('show-environment', '-g').includes('sk-ant-oat01-test'));
  assert.ok(!tmux('list-panes', '-a', '-F', '#{pane_start_command}').includes('sk-ant-oat01-test'));
  // 알림 감시 창(events)은 따로 있다 — 프로젝트 칸만 센다.
  assert.deepEqual(panes(tmux, 'kodi').filter((p) => p.win !== 'events').map((p) => p.key), ['WP']);
  assert.equal(run('agent-project', ['login', d]).stdout, 'setup-token\n');
  // 토큰 없는 셸의 --restart 가 아닌 start(알림 감시 창의 add·상태만 보는 start)는 기억한 토큰을 지우지 않는다 —
  // 그 AI 의 새 칸도 기억한 토큰으로 뜬다.
  assert.equal(run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'exists kodi\n');
  mkdirSync(join(d, 'repos', 'HR'), { recursive: true });
  rmSync(out);
  assert.equal(run('agent-project', ['start', d, 'HR'], { env: { GW_TMUX: wrapper } }).stdout, 'started kodi\n');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/loop'));
  assert.ok(readFileSync(out, 'utf8').includes('CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-test\n'));
  assert.equal(readFileSync(tokfile, 'utf8'), 'sk-ant-oat01-test\n');
  // 토큰 없는 셸의 --restart 도 기억한 토큰을 지우지 않는다 — 사람의 홈 claude 안에서는 늘 토큰 없이 불리므로(claude 가 넘기지 않는다)
  // 지우면 패널로 넣은 토큰이 사라진다. 지우는 것은 gw-claude-token clear(패널의 「이 컴퓨터 로그인」)뿐이다.
  rmSync(out);
  assert.equal(run('agent-project', ['start', '--restart', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'restarted kodi\n');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/loop'));
  assert.ok(readFileSync(out, 'utf8').includes('CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-test\n'));
  assert.equal(run('gw-claude-token', ['clear', 'kodi']).status, 0);
  assert.equal(run('agent-project', ['login', d]).stdout, 'local\n');
  rmSync(out);
  assert.equal(run('agent-project', ['start', '--restart', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'restarted kodi\n');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/loop'));
  assert.ok(!readFileSync(out, 'utf8').includes('CLAUDE_CODE_OAUTH_TOKEN'));
  // 패널(gw-claude-token set)로 넣은 토큰을 토큰 없는 셸의 --restart 가 칸에 넣는다.
  assert.equal(run('gw-claude-token', ['set', 'kodi'], { input: 'sk-ant-oat01-panelPPPPPPPPPPPPPPPPPP\n' }).status, 0);
  rmSync(out);
  assert.equal(run('agent-project', ['start', '--restart', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'restarted kodi\n');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/loop'));
  assert.ok(readFileSync(out, 'utf8').includes('CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-panelPPPPPPPPPPPPPPPPPP\n'));
  assert.equal(run('agent-project', ['start', d, 'QA'], { env: { GW_TMUX: wrapper } }).status, 2); // 저장소 폴더가 없다
});

tmuxTest('agent-project start: claude 칸은 띄우기 전에 그 저장소 폴더를 ~/.claude.json 신뢰로 적고 다른 값은 둔다 — 적지 못해도 칸은 뜬다 (WP-2483)', async (t) => {
  const { wrapper } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
  mkdirSync(join(d, 'repos', 'HR'), { recursive: true });
  // 칸의 claude 는 가짜 — 오래 떠 있기만 한다.
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 60\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const cj = join(home, '.claude.json');
  writeFileSync(cj, JSON.stringify({ userID: 'u1' }));
  const env = { GW_TMUX: wrapper };
  const r = run('agent-project', ['start', d, 'WP'], { env });
  assert.deepEqual([r.status, r.stdout], [0, 'started kodi\n']);
  const j = JSON.parse(readFileSync(cj, 'utf8'));
  assert.equal(j.projects[join(d, 'repos', 'WP')].hasTrustDialogAccepted, true);
  assert.equal(j.userID, 'u1');
  // 파일이 깨져 적지 못해도 칸은 뜨고 stderr 에 경고만 남는다.
  writeFileSync(cj, '{oops');
  const r2 = run('agent-project', ['start', d, 'HR'], { env });
  assert.equal(r2.status, 0);
  assert.equal(r2.stdout.trim().split('\n').pop(), 'started kodi');
  assert.match(r2.stderr, /저장소 폴더 신뢰를 적지 못했습니다/);
  // 못 적은 이유는 state/trust-failed-<키> 에도 남는다 — 엔트리포인트 감독이 보고 다시 적는다(WP-2483 리뷰 후속).
  const mark = join(d, 'state', 'trust-failed-HR');
  assert.match(readFileSync(mark, 'utf8'), /JSON 객체가 아니다/);
  // 신뢰는 적었는데 다시 띄우기가 실패하면(tmux 오류) 표지는 남는다 — 감독이 다음 회차에 또 다시 띄우게(WP-2483 리뷰 수정).
  writeFileSync(cj, JSON.stringify({ userID: 'u1' }));
  const broken = join(d, 'broken-tmux');
  writeFileSync(broken, '#!/bin/sh\nexit 1\n');
  chmodSync(broken, 0o755);
  const rf = run('agent-project', ['start', '--restart', d, 'HR'], { env: { GW_TMUX: broken } });
  assert.doesNotMatch(rf.stdout, /^(started|exists|revived|restarted)/m, rf.stdout);
  assert.equal(JSON.parse(readFileSync(cj, 'utf8')).projects[join(d, 'repos', 'HR')].hasTrustDialogAccepted, true);
  assert.ok(existsSync(mark), '띄우기가 실패하면 표지가 남아야 한다');
  // 이미 떠 있던 칸(exists)은 표지를 건드리지 않는다 — 신뢰 창에 멈춘 칸의 표지를 지우면 감독이 놓치고,
  // 일하던 칸에 표지를 새로 남기면 감독이 그 칸을 다시 띄운다(WP-2483 리뷰 수정).
  const re = run('agent-project', ['start', d, 'HR'], { env });
  assert.equal(re.stdout.trim().split('\n').pop(), 'exists kodi');
  assert.ok(existsSync(mark), 'exists 는 남은 표지를 지우지 않는다');
  writeFileSync(cj, '{oops');
  const markWP = join(d, 'state', 'trust-failed-WP');
  const rw = run('agent-project', ['start', d, 'WP'], { env });
  assert.equal(rw.stdout.trim().split('\n').pop(), 'exists kodi');
  assert.ok(!existsSync(markWP), 'exists 는 표지를 새로 남기지 않는다');
  writeFileSync(cj, JSON.stringify({ userID: 'u1', projects: { [join(d, 'repos', 'HR')]: { hasTrustDialogAccepted: true } } }));
  // 다시 띄우기가 성공하면 그때 표지를 지운다.
  const r3 = run('agent-project', ['start', '--restart', d, 'HR'], { env });
  assert.equal(r3.status, 0);
  assert.ok(!existsSync(mark));
  assert.equal(JSON.parse(readFileSync(cj, 'utf8')).projects[join(d, 'repos', 'HR')].hasTrustDialogAccepted, true);
});

test('gw-claude-token: set 은 setup-token 모양만 권한 600 으로 적고, status·clear 는 원문을 내지 않는다 (WP-1337)', () => {
  const tokfile = join(home, '.genia-works', 'agents', 'kodi', 'claude-token');
  assert.equal(run('gw-claude-token', ['status', 'kodi']).stdout, 'local\n');
  for (const bad of ['ak_' + 'x'.repeat(40), 'sk-ant-api03-abc', 'sk-ant-oat01-a b', 'sk-ant-oat01-short', '']) {
    const r = run('gw-claude-token', ['set', 'kodi'], { input: bad + '\n' });
    assert.equal(r.status, 3, bad);
    if (bad) assert.ok(!r.stderr.includes(bad), bad);
  }
  assert.ok(!existsSync(tokfile));
  const ok = run('gw-claude-token', ['set', 'kodi'], { input: 'sk-ant-oat01-Ab_9-zAAAAAAAAAAAAAAAA\n' });
  assert.deepEqual([ok.status, ok.stdout, ok.stderr], [0, '', '']);
  assert.equal(readFileSync(tokfile, 'utf8'), 'sk-ant-oat01-Ab_9-zAAAAAAAAAAAAAAAA\n');
  assert.equal(statSync(tokfile).mode & 0o777, 0o600);
  assert.equal(run('gw-claude-token', ['status', 'kodi']).stdout, 'setup-token\n');
  assert.equal(run('gw-claude-token', ['clear', 'kodi']).status, 0);
  assert.ok(!existsSync(tokfile));
  assert.equal(run('gw-claude-token', ['set', '../x'], { input: 'sk-ant-oat01-a\n' }).status, 2);
});

test('agent-project cli: 저장한 실행기를 읽기만 하고 홈을 기억하지 않으며, 모르거나 목록 밖이면 claude (WP-1337)', () => {
  const d = aiDir();
  const homeDir = join(d, '..');
  assert.equal(run('agent-project', ['cli', 'kodi', homeDir]).stdout, 'claude\n');
  run('agent-home', [d, 'set', 'cli', 'genia']);
  assert.equal(run('agent-project', ['cli', 'kodi', homeDir]).stdout, 'genia\n');
  assert.equal(run('agent-project', ['cli', 'kodi', '/nonexistent']).stdout, 'claude\n');
  writeFileSync(join(d, 'agent.conf'), 'cli=claud\n');
  assert.equal(run('agent-project', ['cli', 'kodi', homeDir]).stdout, 'claude\n');
  assert.ok(!existsSync(join(home, '.genia-works', 'agents', 'kodi', 'home'))); // locate 와 달리 홈을 기억하지 않는다
  assert.equal(run('agent-project', ['cli', 'nobody', homeDir]).stdout, 'claude\n');
});

test('gw-claude-run: 토큰 파일이 있으면 그 setup-token 으로(API 키는 비움), 없으면 물려받은 토큰도 지워 로컬 로그인으로 띄운다 (WP-1334)', () => {
  const tokfile = join(home, 'claude-token-test');
  const show = ['sh', '-c', 'echo "oauth=${CLAUDE_CODE_OAUTH_TOKEN-unset} api=${ANTHROPIC_API_KEY-unset} auth=${ANTHROPIC_AUTH_TOKEN-unset}"'];
  writeFileSync(tokfile, 'sk-ant-oat01-file');
  const withFile = run('gw-claude-run', [tokfile, ...show], { env: { ANTHROPIC_API_KEY: 'sk-ant-api', ANTHROPIC_AUTH_TOKEN: 'x' } });
  assert.equal(withFile.stdout, 'oauth=sk-ant-oat01-file api=unset auth=unset\n');
  rmSync(tokfile);
  // tmux 서버가 토큰 있는 셸에서 떠 물려준 값이어도 파일이 없으면 쓰지 않는다. API 키는 사람이 둔 대로 둔다.
  const noFile = run('gw-claude-run', [tokfile, ...show], {
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'stale', ANTHROPIC_API_KEY: 'sk-ant-api' },
  });
  assert.equal(noFile.stdout, 'oauth=unset api=sk-ant-api auth=unset\n');
});

// genia --help 가 보여 주는 권한 옵션 도움말 변형별 기대값(WP-1807). stderr 로 찍는 genia 와 쉼표·대괄호 표기도 같은 판단을 받는다.
const helpCases = [
  { name: '아는', help: '  --permission-mode <value>  Permission mode\\n', toStderr: false, knows: true },
  { name: '아는(stderr·쉼표)', help: '  --permission-mode, -m <mode>\\n', toStderr: true, knows: true },
  { name: '비슷한 이름만', help: '  --permission-mode-file <path>\\n', toStderr: false, knows: false },
  { name: '모르는', help: '  --approve  Trust the project\\n', toStderr: false, knows: false },
];
for (const hc of helpCases) {
  tmuxTest(`agent-project start: 실행기가 genia 면 genia 인증서·「깨우기는 실행기가」 표시와 함께 /gw-loop 를 띄운다(WP-1292) — 권한 옵션 ${hc.name} genia(WP-1807)`, async (t) => {
    const { wrapper } = tmuxServer(t);
    const d = aiDir();
    mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
    writeFileSync(join(d, 'agent.conf'), 'queue=AI 개발팀\n');
    run('agent-home', [d, 'set', 'cli', 'genia']);
    const crt = join(home, 'genia-root.crt');
    writeFileSync(crt, 'x');
    // genia 대신 받은 환경·인자를 적는 가짜 — PATH 앞에 둔다. 이 셸의 NODE_EXTRA_CA_CERTS 가 다른 값이어도 genia 인증서로 바뀌어야 한다.
    // --help 에는 권한 옵션 도움말(hc.help)을 찍는다(toStderr 면 stderr 로) — 칸 명령은 이 도움말로 옵션 유무를 판단한다(WP-1807).
    const helpRedirect = hc.toStderr ? ' >&2' : '';
    writeFileSync(join(bin, 'genia'), `#!/bin/sh\ncase "$1" in --help) printf '${hc.help}'${helpRedirect}; exit 0 ;; esac\n{ env | grep -E "^(GENIA_WORKS_RUNNER|GENIA_WORKS_WAKE|NODE_EXTRA|CLAUDE_AUTOCOMPACT)" | sort; printf "%s\\n" "$@"; } > "$HOME/genia-args"\nexec sleep 60\n`);
    chmodSync(join(bin, 'genia'), 0o755);
    const r = run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper, GENIA_CA_CERT: crt, NODE_EXTRA_CA_CERTS: '/elsewhere.pem' } });
    assert.deepEqual([r.status, r.stdout], [0, 'started kodi\n']);
    const out = join(home, 'genia-args');
    await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('/gw-loop'));
    assert.equal(readFileSync(out, 'utf8'), [
      'GENIA_WORKS_RUNNER_WAKES=1',
      'GENIA_WORKS_WAKE_MODE=runner',
      `NODE_EXTRA_CA_CERTS=${crt}`,
      ...(hc.knows ? ['--permission-mode', 'bypassPermissions'] : []),
      '--approve',
      '-e',
      join(scripts, '..'),
      '/gw-loop WP',
      '',
    ].join('\n'));
    assert.ok(!readFileSync(join(d, 'agent.conf'), 'utf8').includes('queue='));
  });
}

tmuxTest('agent-project start: 실행기가 opencode 면 「깨우기는 실행기가」 표시와 함께 구동기 gw-opencode-loop 를 띄운다(WP-1410)', async (t) => {
  const { wrapper } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
  writeFileSync(join(d, 'agent.conf'), 'queue=AI 개발팀\n');
  run('agent-home', [d, 'set', 'cli', 'opencode']);
  // 구동기 대신 받은 환경·인자를 적는 가짜 — 칸 명령이 부르는 node 를 PATH 앞의 가짜로 바꾼다(구동기 스크립트가 exec node <driver.mjs> 한다).
  writeFileSync(join(bin, 'node'), '#!/bin/sh\n{ env | grep -E "^(GENIA_WORKS_RUNNER|GENIA_WORKS_WAKE|GENIA_WORKS_AS|CLAUDE_AUTOCOMPACT)" | sort; printf "%s\\n" "$@"; } > "$HOME/opencode-args"\nexec sleep 60\n');
  chmodSync(join(bin, 'node'), 0o755);
  const r = run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper } });
  assert.deepEqual([r.status, r.stdout], [0, 'started kodi\n']);
  const out = join(home, 'opencode-args');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('driver.mjs'));
  assert.equal(readFileSync(out, 'utf8'), [
    'GENIA_WORKS_AS=kodi',
    'GENIA_WORKS_RUNNER_WAKES=1',
    'GENIA_WORKS_WAKE_MODE=runner',
    scripts + '/../opencode/driver.mjs', // 구동기 스크립트가 자기 폴더 기준 경로로 부른다
    'WP',
    '',
  ].join('\n'));
  assert.ok(!readFileSync(join(d, 'agent.conf'), 'utf8').includes('queue='));
});

tmuxTest('agent-project start: 실행기가 antigravity 면 「깨우기는 실행기가」 표시와 함께 구동기 gw-antigravity-loop 를 띄운다(WP-2913)', async (t) => {
  const { wrapper } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
  run('agent-home', [d, 'set', 'cli', 'antigravity']);
  // 구동기 대신 받은 환경·인자를 적는 가짜 — 구동기 스크립트가 exec node <driver.mjs> 하므로 PATH 앞의 가짜 node 가 받는다.
  writeFileSync(join(bin, 'node'), '#!/bin/sh\n{ env | grep -E "^(GENIA_WORKS_RUNNER|GENIA_WORKS_WAKE|GENIA_WORKS_AS)" | sort; printf "%s\\n" "$@"; } > "$HOME/antigravity-args"\nexec sleep 60\n');
  chmodSync(join(bin, 'node'), 0o755);
  const r = run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper } });
  assert.deepEqual([r.status, r.stdout], [0, 'started kodi\n']);
  const out = join(home, 'antigravity-args');
  await until(() => existsSync(out) && readFileSync(out, 'utf8').includes('driver.mjs'));
  assert.equal(readFileSync(out, 'utf8'), [
    'GENIA_WORKS_AS=kodi',
    'GENIA_WORKS_RUNNER_WAKES=1',
    'GENIA_WORKS_WAKE_MODE=runner',
    scripts + '/../antigravity/driver.mjs',
    'WP',
    '',
  ].join('\n'));
});

// ---------------------------------------------------------------- gw-plugin-version (WP-1053)

const installedVersion = () => JSON.parse(readFileSync(join(here, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;
const marketplace = (v) => `{"plugins":[{"name":"genia-works","source":{"ref":"genia-works--v${v}"}}]}`;

test('gw-plugin-version: Claude 가 받은 마켓플레이스 주소에서 최신을 읽어, 더 높을 때만 update', async () => {
  const installed = installedVersion();
  const srv = await fakeProjectServer({ body: marketplace('9.8.7') });
  try {
    // 마켓플레이스는 웹이 내는 정적 파일 — API 주소(GENIA_WORKS_API_URL)가 아니라 Claude 가 받은 주소를 쓴다.
    mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
    const origin = srv.url.replace('/api/v1', '');
    writeFileSync(join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({
      other: { source: { source: 'url', url: 'http://127.0.0.1:9/other.json' }, installLocation: '/x' },
      'genia-works': { source: { source: 'url', url: `${origin}/web/claude/marketplace.json` }, installLocation: '/y' },
    }, null, 2));
    const r = await runAsync('gw-plugin-version', [], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
    assert.equal(r.stdout, `${installed} 9.8.7 update\n`);
    assert.deepEqual(srv.reqs.map((q) => q.url), ['/web/claude/marketplace.json']);
  } finally {
    srv.close();
  }
});

test('gw-plugin-version: 마켓플레이스 기록이 없으면 API 주소의 호스트에서 읽고, 설치된 것이 같거나 더 높으면 ok, 닿지 못하면 ? unknown', async () => {
  const installed = installedVersion();
  for (const [latest, verdict] of [[installed, 'ok'], ['0.0.9', 'ok'], ['0.1.101', 'update']]) {
    const srv = await fakeProjectServer({ body: marketplace(latest) });
    try {
      const r = await runAsync('gw-plugin-version', [], { GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.stdout, `${installed} ${latest} ${verdict}\n`);
      assert.deepEqual(srv.reqs.map((q) => q.url), ['/claude/marketplace.json']);
    } finally {
      srv.close();
    }
  }
  const down = await runAsync('gw-plugin-version', [], { GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(down.stdout, `${installed} ? unknown\n`);
});

// ---------------------------------------------------------------- gw-status·워크스페이스 헤더 (WP-1250)

test('gw-headers: GENIA_WORKS_TENANT 가 있으면 X-On-Behalf-Of-Tenant 를 함께 낸다 — 숫자가 아니면 빼고, 내 토큰({})에는 붙이지 않는다', () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_ABC123\n' });
  const r = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_TENANT: '7' } });
  assert.deepEqual(JSON.parse(r.stdout), { Authorization: 'Bearer ak_FAKE_ABC123', 'X-On-Behalf-Of-Tenant': '7' });
  const bad = run('gw-headers', [], { env: { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_TENANT: '7"x' } });
  assert.deepEqual(JSON.parse(bad.stdout), { Authorization: 'Bearer ak_FAKE_ABC123' });
  assert.equal(run('gw-headers', [], { env: { GENIA_WORKS_TENANT: '7' } }).stdout.trim(), '{}');
});

/** 가짜 상태 보고 서버 — status 와 body 를 내고, 받은 요청(메서드·주소·헤더·본문)을 모은다. */
async function fakeStatusServer({ status = 200, body = '{"desired":"RUN"}' } = {}) {
  const reqs = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      reqs.push({ method: req.method, url: req.url, headers: req.headers, body: data });
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, reqs, close: () => server.close() };
}

/** 상태 보고 본문 — Pod 시작 시각(/proc)은 실행 환경 값이라 형식만 확인하고 비교에서 뺀다(WP-1913 리뷰 반려 ①). */
function statusBody(raw) {
  const body = JSON.parse(raw);
  if (body.podStartedAt !== undefined) assert.match(body.podStartedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  delete body.podStartedAt;
  return body;
}

/**
 * 컨테이너 PID 1 의 실제 시작 시각(epoch) — 스크립트와 **다른 코드**로 계산해 값을 견준다(원 동그라미 검사 방지).
 * `now - uptime + starttime/CLK_TCK`. /proc 을 못 읽으면 null(테스트를 건너뛴다).
 */
function pid1StartEpoch() {
  let stat, up;
  try {
    stat = readFileSync('/proc/1/stat', 'utf8');
    up = readFileSync('/proc/uptime', 'utf8');
  } catch {
    return null;
  }
  const hz = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout.trim());
  // comm 에는 공백·괄호가 들어갈 수 있어 마지막 ')' 뒤부터 필드를 센다 — starttime 은 그 뒤 20번째.
  const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  const ticks = Number(fields[19]);
  const uptime = Math.floor(Number(up.split(/\s+/)[0]));
  if (!Number.isFinite(hz) || hz <= 0 || !Number.isFinite(ticks) || !Number.isFinite(uptime)) return null;
  return Math.floor(Date.now() / 1000) - uptime + Math.floor(ticks / hz);
}

test('gw-status: GENIA_AGENT_GENERATION 이 없으면(Works 가 띄운 AI 아님) 서버에 묻지 않고 RUN', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
  try {
    const r = await runAsync('gw-status', ['IDLE'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'RUN\n');
    assert.equal(srv.reqs.length, 0);
  } finally {
    srv.close();
  }
});

test('gw-status: 서버가 HOLD(새 작업 받지 않음, WP-1514)를 주면 HOLD 를 내고 종료 0', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"HOLD"}' });
  try {
    const r = await runAsync('gw-status', ['IDLE'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '3' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'HOLD\n');
  } finally {
    srv.close();
  }
});

test('gw-status: 보고에 Pod 시작 시각을 싣는다 — /proc/1 mtime 이 아니라 PID 1 시작 기준 (WP-1913 리뷰 반려 ①)', async (t) => {
  const expected = pid1StartEpoch();
  if (expected == null) return t.skip('/proc/1 을 읽지 못하는 환경');
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  try {
    const r = await runAsync('gw-status', ['IDLE'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' });
    assert.equal(r.status, 0);
    const body = JSON.parse(srv.reqs[0].body);
    assert.match(body.podStartedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // 계산이 달라도 5초 안에 맞아야 한다 — dentry mtime 을 쓰면 여기서 수 시간 차이로 깨진다.
    assert.ok(Math.abs(Date.parse(body.podStartedAt) - expected * 1000) <= 5000, `podStartedAt=${body.podStartedAt} expected≈${new Date(expected * 1000).toISOString()}`);
    // /proc/1 mtime 은 inode 생성(경로 조회) 시각이라 쓰지 않는다 — 실제 시작과 다르면 이 값이다.
    const dentry = Number(spawnSync('stat', ['-c', '%Y', '/proc/1'], { encoding: 'utf8' }).stdout.trim());
    if (Number.isFinite(dentry) && Math.abs(dentry - expected) > 5) assert.notEqual(Date.parse(body.podStartedAt), dentry * 1000);
  } finally {
    srv.close();
  }
});

/** 가짜 /proc — 1/stat(starttime 20번째 필드)과 uptime. startAgoSec 가 음수면 시작이 미래인 것으로 흉내 낸다(WP-1958). */
function fakeProc({ startAgoSec, uptimeSec = 100000 }) {
  const hz = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout.trim());
  const dir = mkdtempSync(join(tmpdir(), 'gw-proc-'));
  mkdirSync(join(dir, '1'));
  const ticks = (uptimeSec - startAgoSec) * hz;
  writeFileSync(join(dir, '1', 'stat'), `1 (a b) S ${'0 '.repeat(18)}${ticks} 0 0\n`);
  writeFileSync(join(dir, 'uptime'), `${uptimeSec}.50 1.00\n`);
  return dir;
}

test('gw-status 는 계산한 Pod 시작 시각이 지금보다 뒤면 싣지 않는다 (WP-1958)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' };
  try {
    // 과거 시작은 싣는다(가짜 /proc 이 읽힌다는 증거), 미래 시작(uptime < starttime/Hz)은 싣지 않는다 — 어느 쪽도 RUN·종료 0.
    const past = await runAsync('gw-status', ['IDLE'], { ...env, GW_PROC_DIR: fakeProc({ startAgoSec: 600 }) });
    assert.deepEqual([past.status, past.stdout], [0, 'RUN\n']);
    assert.ok(Math.abs(Date.parse(JSON.parse(srv.reqs[0].body).podStartedAt) - (Date.now() - 600000)) <= 5000);
    const future = await runAsync('gw-status', ['IDLE'], { ...env, GW_PROC_DIR: fakeProc({ startAgoSec: -3600 }) });
    assert.deepEqual([future.status, future.stdout], [0, 'RUN\n']);
    assert.equal('podStartedAt' in JSON.parse(srv.reqs[1].body), false);
  } finally {
    srv.close();
  }
});

test('gw-boot 도 계산한 Pod 시작 시각이 지금보다 뒤면 싣지 않는다 (WP-1958)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '', status: 204 });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' };
  try {
    const past = await runAsync('gw-boot', ['ok'], { ...env, GW_PROC_DIR: fakeProc({ startAgoSec: 600 }) });
    assert.equal(past.status, 0);
    assert.ok(Math.abs(Date.parse(JSON.parse(srv.reqs[0].body).podStartedAt) - (Date.now() - 600000)) <= 5000);
    const future = await runAsync('gw-boot', ['blocked', '막힘'], { ...env, GW_PROC_DIR: fakeProc({ startAgoSec: -3600 }) });
    assert.equal(future.status, 0);
    assert.equal('podStartedAt' in JSON.parse(srv.reqs[1].body), false);
  } finally {
    srv.close();
  }
});

test('gw-status: GENIA_AGENT_POD_UID 가 있으면 본문에 podUid 를 싣고, 없으면 싣지 않는다 (WP-1968)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' };
  try {
    // 정체가 있으면 — 서버가 관찰 정체와 견려 지금 Pod 의 보고인지 가른다(시계가 아니라 정체로, WP-1968).
    const withUid = await runAsync('gw-status', ['IDLE'], { ...env, GENIA_AGENT_POD_UID: 'uid-1' });
    assert.deepEqual([withUid.status, withUid.stdout], [0, 'RUN\n']);
    assert.equal(JSON.parse(srv.reqs[0].body).podUid, 'uid-1');

    // 없으면 필드 자체를 뺀다 — 빈 문자열은 다른 값이라 정체를 모르는 옛 이미지와의 호환을 깬다.
    const without = await runAsync('gw-status', ['IDLE'], env);
    assert.deepEqual([without.status, without.stdout], [0, 'RUN\n']);
    assert.equal('podUid' in JSON.parse(srv.reqs[1].body), false);
  } finally {
    srv.close();
  }
});

test('gw-status: GENIA_WORKS_PROJECT 가 있으면 대문자 slot 을 싣고, 형식이 아니면 빼고 보고한다 (WP-1409)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' };
  try {
    const ok = await runAsync('gw-status', ['WORKING', 'WP-3'], { ...env, GENIA_WORKS_PROJECT: 'wp' });
    assert.equal(ok.stdout, 'DRAIN\n');
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, issueKey: 'WP-3', slot: 'WP' });

    // 형식이 아니면 slot 없이 보고하고 서버 응답을 그대로 낸다(RUN 대체 아님).
    const bad = await runAsync('gw-status', ['WORKING', 'WP-3'], { ...env, GENIA_WORKS_PROJECT: 'W P' });
    assert.equal(bad.stdout, 'DRAIN\n');
    assert.deepEqual(statusBody(srv.reqs[1].body), { state: 'WORKING', generation: 7, issueKey: 'WP-3' });

    // 32자를 넘으면 서버 @Pattern 이 400 을 내므로 slot 을 빼고 보고한다 — 33자는 빼고, 32자는 싣는다.
    const long = await runAsync('gw-status', ['WORKING', 'WP-3'], { ...env, GENIA_WORKS_PROJECT: 'a'.repeat(33) });
    assert.equal(long.stdout, 'DRAIN\n');
    assert.deepEqual(statusBody(srv.reqs[2].body), { state: 'WORKING', generation: 7, issueKey: 'WP-3' });
    const max = await runAsync('gw-status', ['WORKING', 'WP-3'], { ...env, GENIA_WORKS_PROJECT: 'a'.repeat(32) });
    assert.equal(max.stdout, 'DRAIN\n');
    assert.equal(JSON.parse(srv.reqs[3].body).slot, 'A'.repeat(32));
  } finally {
    srv.close();
  }
});

test('gw-status: generation 이 있으면 AI 키·워크스페이스 헤더로 PUT 하고 받은 동작을 낸다 — 키는 내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GENIA_WORKS_TENANT: '3' };
  try {
    const r = await runAsync('gw-status', ['WORKING', 'WD-12'], env);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'DRAIN\n');
    assert.doesNotMatch(r.stdout + r.stderr, /ak_FAKE_DEV/);
    const [q] = srv.reqs;
    assert.equal(q.method, 'PUT');
    assert.equal(q.url, '/api/v1/agent-runtime/me/status');
    assert.equal(q.headers.authorization, 'Bearer ak_FAKE_DEV');
    assert.equal(q.headers['x-on-behalf-of-tenant'], '3');
    assert.deepEqual(statusBody(q.body), { state: 'WORKING', generation: 7, issueKey: 'WD-12' });

    // 쉬는 중 — 빈 이슈 키는 빼고 다음 확인 시각을 싣는다. 워크스페이스가 없으면 헤더도 없다.
    const idle = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...env, GENIA_WORKS_TENANT: '' });
    assert.equal(idle.stdout, 'DRAIN\n');
    assert.deepEqual(statusBody(srv.reqs[1].body), { state: 'IDLE', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
    assert.equal(srv.reqs[1].headers['x-on-behalf-of-tenant'], undefined);
  } finally {
    srv.close();
  }
});

test('gw-status: 보고가 실패해도(서버 오류·닿지 못함·이상한 응답·잘못된 인자·키 없음) RUN 을 내고 종료 0', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_AGENT_GENERATION: '7' };
  for (const [status, body] of [[500, '{}'], [200, '{"desired":"EXPLODE"}'], [401, '{}']]) {
    const srv = await fakeStatusServer({ status, body });
    try {
      const r = await runAsync('gw-status', ['IDLE'], { ...env, GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, 0);
      assert.equal(r.stdout, 'RUN\n');
      assert.match(r.stderr, /^gw-status: /);
    } finally {
      srv.close();
    }
  }
  const down = await runAsync('gw-status', ['IDLE'], { ...env, GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.deepEqual([down.status, down.stdout], [0, 'RUN\n']);
  for (const args of [['SLEEPING'], ['WORKING', 'WD 1'], ['IDLE', '', 'tomorrow"']]) {
    const r = await runAsync('gw-status', args, { ...env, GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
  }
  const noKey = await runAsync('gw-status', ['IDLE'], { GENIA_AGENT_GENERATION: '7', GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.deepEqual([noKey.status, noKey.stdout], [0, 'RUN\n']);
});

// ---------------------------------------------------------------- gw-status: 풀테스트 running 동안 IDLE 을 WORKING 으로 (WP-2412)

/** 풀테스트 작업 시나리오용 임시 MAIN — bg-job 은 진짜 ps 로 본다(가짜 ps 표는 작업 프로세스를 모른다). */
function fullTestMain() {
  const main = gitMain('gw-main-');
  mkdirSync(join(main, '.work-loop', 'state', 'jobs'), { recursive: true });
  return main;
}

test('gw-status: 풀테스트(bg-job green)가 running 이면 IDLE 을 WORKING(이슈 키 없이, 다음 확인 시각은 유지)으로 보고한다 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, PATH: process.env.PATH };
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], env);
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
    assert.match(r.stderr, /풀테스트가 도는 중/);
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: 바꿔 보낸 WORKING 에 서버가 DRAIN·RESTART 로 답하면 HOLD 로 바꿔 낸다 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    for (const desired of ['DRAIN', 'RESTART']) {
      const srv = await fakeStatusServer({ body: `{"desired":"${desired}"}` });
      try {
        const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, PATH: process.env.PATH };
        const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], env);
        assert.deepEqual([r.status, r.stdout], [0, 'HOLD\n']);
        assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
        assert.match(r.stderr, new RegExp(desired));
      } finally {
        srv.close();
      }
    }
    // 바꾸지 않은 IDLE(풀테스트 없음)에는 서버의 DRAIN 이 그대로 나간다.
    const srv2 = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
    try {
      const none = fullTestMain();
      const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv2.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: none, PATH: process.env.PATH };
      const r = await runAsync('gw-status', ['IDLE'], env);
      assert.equal(r.stdout, 'DRAIN\n');
    } finally {
      srv2.close();
    }
  } finally {
    job(['stop', main, 'green']);
  }
});

test('gw-status: 풀테스트가 상한(GW_STATUS_FULLTEST_MAX_MIN, 기본 180분)을 넘게 running 이면 바꾸지 않고 IDLE 그대로 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, PATH: process.env.PATH };
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    const pid = join(main, '.work-loop', 'state', 'jobs', 'green.pid');
    // 시작 시각을 4시간 전으로 돌린다 — 프로세스는 살아 있어 status 는 running.
    const old = new Date(Date.now() - 4 * 3600 * 1000);
    utimesSync(pid, old, old);
    assert.equal(job(['status', main, 'green']).stdout.trim(), 'running');
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], env);
    assert.equal(r.stdout, 'RUN\n');
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'IDLE', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
    assert.match(r.stderr, /넘게 running/);
    // 상한을 늘리면(5시간) 다시 WORKING 으로 바꾼다.
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...env, GW_STATUS_FULLTEST_MAX_MIN: '300' });
    assert.equal(statusBody(srv.reqs[1].body).state, 'WORKING');
    // 0 은 상한으로 쓰지 않는다 — find -mmin +0 이 늘 맞아 바꾸기가 꺼지는 것을 막는다(기본 180분으로 돌림). 10분 전 시작이면 WORKING.
    const recent = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(pid, recent, recent);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...env, GW_STATUS_FULLTEST_MAX_MIN: '0' });
    assert.equal(statusBody(srv.reqs.at(-1).body).state, 'WORKING');
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: 풀테스트가 없거나 끝났거나 lost 면 IDLE 그대로 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const next = '2026-11-01T12:00:00+09:00';
  const idle = { state: 'IDLE', generation: 7, nextCheckAt: next };
  const mk = (main) => ({ GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, PATH: process.env.PATH });
  try {
    // none — 작업 파일 없음
    const none = fullTestMain();
    await runAsync('gw-status', ['IDLE', '', next], mk(none));
    assert.deepEqual(statusBody(srv.reqs[0].body), idle);

    // passed — 끝날 때까지 기다린다
    const done = fullTestMain();
    assert.equal(job(['start', done, 'green', done, '--', 'true']).status, 0);
    // 바쁜 CI 에서도 흔들리지 않게 넉넉히(최대 60초) 기다린다.
    for (let i = 0; i < 600 && job(['status', done, 'green']).stdout.trim() === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(job(['status', done, 'green']).stdout.trim(), 'passed');
    await runAsync('gw-status', ['IDLE', '', next], mk(done));
    assert.deepEqual(statusBody(srv.reqs[1].body), idle);

    // lost — 없는 pid 키만 있고 exit 없음
    const lost = fullTestMain();
    writeFileSync(join(lost, '.work-loop', 'state', 'jobs', 'green.pid'), '999999-Thu_Oct_15_06_00_00_2026\n');
    assert.equal(job(['status', lost, 'green']).stdout.trim(), 'lost');
    await runAsync('gw-status', ['IDLE', '', next], mk(lost));
    assert.deepEqual(statusBody(srv.reqs[2].body), idle);
  } finally {
    srv.close();
  }
});

test('gw-status: MAIN 을 못 구하면(git 아님·GW_STATUS_MAIN 없음) IDLE 그대로, WORKING·BLOCKED 호출은 바뀌지 않는다 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  const base = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', PATH: process.env.PATH };
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    // GW_STATUS_MAIN 없음 + git 저장소가 아닌 폴더에서 실행 — MAIN 을 못 구해 IDLE 유지
    const nogit = mkdtempSync(join(tmpdir(), 'gw-nogit-'));
    const p = spawn(join(scripts, 'gw-status'), ['IDLE'], { cwd: nogit, env: { ...base, HOME: home, GIT_CEILING_DIRECTORIES: tmpdir() } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    await new Promise((r) => p.on('close', r));
    assert.equal(out, 'RUN\n');
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'IDLE', generation: 7 });

    // WORKING·BLOCKED 는 running 풀테스트가 있어도 그대로
    await runAsync('gw-status', ['WORKING', 'WD-12'], { ...base, GW_STATUS_MAIN: main });
    assert.deepEqual(statusBody(srv.reqs[1].body), { state: 'WORKING', generation: 7, issueKey: 'WD-12' });
    await runAsync('gw-status', ['BLOCKED'], { ...base, GW_STATUS_MAIN: main });
    assert.deepEqual(statusBody(srv.reqs[2].body), { state: 'BLOCKED', generation: 7 });
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

/** 감시 창·드라이버 시나리오(WP-2412 최종 리뷰) — cwd 가 git 저장소가 아니고 GW_STATUS_MAIN 도 없는 AI 폴더(<AI 폴더>/repos/<키>)를 만든다. */
function aiFolderMain(key) {
  const ai = mkdtempSync(join(tmpdir(), 'gw-ai-'));
  const main = join(ai, 'repos', key);
  mkdirSync(main, { recursive: true });
  git('init', '-q', main); // MAIN 은 git 저장소여야 bg-job 이 받는다(WP-3038)
  mkdirSync(join(main, '.work-loop', 'state', 'jobs'), { recursive: true });
  return { ai, main };
}
const noGitStatus = async (srv, ai, key) => {
  const nogit = mkdtempSync(join(tmpdir(), 'gw-nogit-'));
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GENIA_WORKS_AGENT_DIR: ai, GENIA_WORKS_PROJECT: key, PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: tmpdir() };
  const p = spawn(join(scripts, 'gw-status'), ['IDLE'], { cwd: nogit, env });
  let out = '';
  p.stdout.on('data', (x) => (out += x));
  await new Promise((r) => p.on('close', r));
  return out;
};

test('gw-status: cwd 가 저장소가 아니고 GW_STATUS_MAIN 도 없어도 AI 폴더의 repos/<키> 에서 running 풀테스트를 보면 WORKING (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const { ai, main } = aiFolderMain('WP');
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    assert.equal(await noGitStatus(srv, ai, 'WP'), 'RUN\n');
    assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: AI 폴더의 repos/<키> 가 main 폴더가 아니면 cwd 의 git 으로 다시 구하지 않고 IDLE 그대로 (WP-3038 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const ai = mkdtempSync(join(tmpdir(), 'gw-ai-'));
  mkdirSync(join(ai, 'repos', 'WP'), { recursive: true }); // git 저장소가 아니다
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GENIA_WORKS_AGENT_DIR: ai, GENIA_WORKS_PROJECT: 'WP', PATH: process.env.PATH, HOME: home };
    const p = spawn(join(scripts, 'gw-status'), ['IDLE'], { cwd: main, env });
    let out = '';
    p.stdout.on('data', (x) => (out += x));
    await new Promise((r) => p.on('close', r));
    assert.equal(out, 'RUN\n');
    // cwd(다른 저장소)의 풀테스트를 AI 폴더 칸의 것으로 잘못 보지 않는다 — 칸의 cwd 는 repos/<키> 자체라 git 이 AI 폴더 저장소를 낼 수 있다.
    assert.equal(statusBody(srv.reqs[0].body).state, 'IDLE');
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: --separate-git-dir 클론의 main 폴더에서도 git 으로 MAIN 을 구해 풀테스트를 본다 (WP-3038 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'gw-sep-')));
  const gdir = realpathSync(mkdtempSync(join(tmpdir(), 'gw-sepg-')));
  git('init', '-q', '--separate-git-dir', join(gdir, 'g'), work);
  mkdirSync(join(work, '.work-loop', 'state', 'jobs'), { recursive: true });
  try {
    assert.equal(job(['start', work, 'green', work, '--', 'sleep', '30']).status, 0);
    const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', PATH: process.env.PATH, HOME: home };
    const p = spawn(join(scripts, 'gw-status'), ['IDLE'], { cwd: work, env });
    let out = '';
    p.stdout.on('data', (x) => (out += x));
    await new Promise((r) => p.on('close', r));
    assert.equal(out, 'RUN\n');
    assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
  } finally {
    job(['stop', work, 'green']);
    srv.close();
  }
});

test('gw-status: bg-job 이 MAIN 을 거절(exit 2)하면 삼키지 않고 표준 오류에 한 줄 알린 뒤 IDLE 그대로 (WP-3038 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const notMain = mkdtempSync(join(tmpdir(), 'gw-notmain-')); // git 저장소가 아니라 bg-job 이 거절한다
  mkdirSync(join(notMain, '.work-loop', 'state', 'jobs'), { recursive: true });
  writeFileSync(join(notMain, '.work-loop', 'state', 'jobs', 'green.pid'), String(process.pid));
  try {
    const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: notMain, PATH: process.env.PATH };
    const r = await runAsync('gw-status', ['IDLE'], env);
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.equal(statusBody(srv.reqs[0].body).state, 'IDLE');
    assert.match(r.stderr, /bg-job status 가 exit 2\(MAIN 거절 등\)로 끝나 백그라운드 작업 green/);
  } finally {
    srv.close();
  }
});

test('gw-status: cwd 가 저장소가 아니고 repos/<키> 에 풀테스트가 없거나 폴더가 없으면 IDLE 그대로 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const { ai } = aiFolderMain('WP');
  try {
    assert.equal(await noGitStatus(srv, ai, 'WP'), 'RUN\n');
    assert.equal(statusBody(srv.reqs[0].body).state, 'IDLE');
    assert.equal(await noGitStatus(srv, ai, 'ZZ'), 'RUN\n'); // repos/ZZ 없음
    assert.equal(statusBody(srv.reqs[1].body).state, 'IDLE');
  } finally {
    srv.close();
  }
});

tmuxTest('sweep: 판정 none 의 IDLE 보고도 AI 폴더의 running 풀테스트를 보고 WORKING 으로 나간다 (WP-2412)', async (t) => {
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const main = join(d, 'repos', 'WP');
  mkdirSync(join(main, '.work-loop', 'state', 'jobs'), { recursive: true });
  git('init', '-q', main); // MAIN 은 git 저장소여야 bg-job 이 받는다(WP-3038)
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  // 진짜 gw-status 로 넘기는 얇은 훅 — judge 가 넘기는 환경 그대로 cwd 는 저장소가 아닌 곳이다.
  const hook = join(d, 'real-status');
  writeFileSync(hook, `#!/bin/sh\ncd '${tmpdir()}' || exit 1\nexec '${join(scripts, 'gw-status')}' "$@"\n`, { mode: 0o755 });
  const env = { ...sweepEnv(wrapper), ...f.env, GW_STATUS: hook, GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GIT_CEILING_DIRECTORIES: tmpdir(), PATH: process.env.PATH };
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() + 1000}\n`);
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    await runAsync('agent-events', ['sweep', d], env); // 지문을 잡는 첫 회차
    writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
    await runAsync('agent-events', ['sweep', d], env);
    await untilSlow(() => srv.reqs.length > 0);
    assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
    assert.equal(wp.typed(), '');
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: 풀테스트 running 으로 바꿔 보고해도 하트비트 상태 파일은 지워진다 (WP-2412)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    // 세션 조상(가짜 표의 500·400·1)은 가짜 ps 가, 작업 프로세스는 진짜 ps 가 답하게 가르는 ps 를 PATH 맨 앞에 둔다.
    const realPs = spawnSync('sh', ['-c', 'command -v ps'], { encoding: 'utf8' }).stdout.trim();
    const mixed = mkdtempSync(join(tmpdir(), 'gw-mixps-'));
    writeFileSync(join(mixed, 'ps'), `#!/bin/sh\ncase " $* " in *" -p 500 "* | *" -p 400 "* | *" -p 1 "*) exec "${join(bin, 'ps')}" "$@" ;; esac\nexec "${realPs}" "$@"\n`, { mode: 0o755 });
    const env = { PATH: `${mixed}:${bin}:${process.env.PATH}`, FAKE_PS_TABLE: table, GW_START_PID: '500' };
    spawnSync(join(scripts, 'gw-status'), ['WORKING', 'WP-1'], { env: { ...env, HOME: home } });
    assert.equal(existsSync(hbFile()), true);
    const r = await runAsync('gw-status', ['IDLE'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, ...env });
    assert.equal(r.stdout, 'RUN\n');
    assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
    assert.equal(existsSync(hbFile()), false);
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

// ---------------------------------------------------------------- gw-status: 이슈 키 bg-job 이 running 인 동안에도 IDLE 을 WORKING 으로 (WP-2715)
// 풀테스트(green)만이 아니라 running 인 모든 bg-job(이슈 키 이름 작업 포함)을 본다 — 세션은 쉬는 중으로 보여도 그 작업이 일을 하는 중이다.

/** 이슈 작업 시나리오용 환경 — 키 등록은 시험마다 한다. */
function issueJobEnv(srv, main) {
  return { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main, PATH: process.env.PATH };
}

/**
 * 하트비트 호출을 「바로 성공하고 성공 기록(GW_HEARTBEAT_OK_FILE = `<키>.hb.ok`)만 쓰는」 가짜로 바꾼 scripts 사본 — 이슈 키 작업의 곁 루프가 `<키>.hb` 를 비운 채로 만들고 성공 기록을 남겨, 진짜 gw-heartbeat 의 실패 출력이 뒤늦게 끼어드는 경쟁 없이 .hb 상태를 시험이 정한다.
 * 곁 루프 간격은 3600초로 크게 준다 — 곁 루프는 매 호출마다 `2>"$hbf"` 로 .hb 를 다시 만들어 비우므로(bg-job), 간격이 짧으면 시험이 .hb 를 쓰거나 지운 뒤 gw-status 가 읽기 전에 루프가 지나가 내용이 지워지거나 되살아난다.
 * 첫 호출만 곧바로 나가고 그 뒤로는 작업이 끝날 때까지 .hb 를 다시 만지지 않는다.
 */
let issueJobCopy = null;
function startIssueJob(main, key, ...cmd) {
  if (!issueJobCopy) issueJobCopy = hbJob({ fakeHb: '#!/bin/sh\n[ -z "$GW_HEARTBEAT_OK_FILE" ] || : > "$GW_HEARTBEAT_OK_FILE"\nexit 0\n' });
  // 사본(scripts 복사)만 캐시하고 환경은 부를 때마다 지금 home 으로 만든다 — 캐시한 env 는 첫 시험의 HOME 을 계속 쓴다.
  const env = { ...issueJobCopy.env, HOME: home, GW_BG_HEARTBEAT_SEC: '3600' };
  const r = spawnSync(join(issueJobCopy.copy, 'bg-job'), ['start', main, key, main, '--', ...(cmd.length ? cmd : ['sleep', '30'])], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  // 곁 루프의 첫 호출이 .hb 를 만들고 성공 기록(.hb.ok)을 남길 때까지(이슈 키 작업의 보통 상태) 기다린다.
  assert.ok(pollUntil(() => existsSync(hbOkPath(main, key))), '.hb.ok 가 만들어져야 한다');
}
function hbPath(main, key) {
  return join(main, '.work-loop', 'state', 'jobs', key + '.hb');
}
// 하트비트 성공 기록(gw-heartbeat 가 응답 200·204 일 때만 쓴다).
function hbOkPath(main, key) {
  return hbPath(main, key) + '.ok';
}

test('gw-status: 이슈 키 bg-job 이 running 이면 IDLE 을 WORKING + 그 이슈 키로 보고한다 (WP-2715)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    startIssueJob(main, 'WP-9');
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, issueKey: 'WP-9', nextCheckAt: '2026-11-01T12:00:00+09:00' });
    assert.match(r.stderr, /WP-9/);
  } finally {
    job(['stop', main, 'WP-9']);
    srv.close();
  }
});

test('gw-status: 이슈 작업은 하트비트가 실제로 나갈 때(<키>.hb.ok 가 최근이고 <키>.hb 가 비어 있음)만 이슈 키를 싣고, 아니면 키 없는 WORKING (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  const keyed = { state: 'WORKING', generation: 7, issueKey: 'WP-9', nextCheckAt: '2026-11-01T12:00:00+09:00' };
  const keyless = { state: 'WORKING', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' };
  try {
    startIssueJob(main, 'WP-9');
    // 비어 있음 — 가장 최근 하트비트가 성공했다: 키를 싣는다.
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[0].body), keyed);
    // 내용 있음 — 가장 최근 하트비트가 실패했다: 키 없는 WORKING(RESTART 방지만 유지).
    writeFileSync(hbPath(main, 'WP-9'), 'gw-heartbeat: HTTP 500\n');
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[1].body), keyless);
    // 없음 — 하트비트가 아직 안 나갔거나 보내지 않는 작업: 키 없는 WORKING.
    rmSync(hbPath(main, 'WP-9'));
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[2].body), keyless);
    // 다시 비어 있음 + 성공 기록 있음 — 키를 싣는다.
    const ok = hbOkPath(main, 'WP-9');
    writeFileSync(hbPath(main, 'WP-9'), '');
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[3].body), keyed);
    // .hb 는 비었어도 성공 기록이 없음 — 하트비트를 보내지 않고 0 으로 끝난 경우(신원 없음)와 같다: 키 없는 WORKING.
    rmSync(ok);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[4].body), keyless);
    // 성공 기록이 낡음(기본 30분) — 곁 루프만 죽은 채 작업이 살아 있는 경우: 키 없는 WORKING. 기준을 늘리면(GW_STATUS_HB_FRESH_MIN) 키를 싣는다.
    writeFileSync(ok, '');
    const old = new Date(Date.now() - 31 * 60 * 1000);
    utimesSync(ok, old, old);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[5].body), keyless);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...issueJobEnv(srv, main), GW_STATUS_HB_FRESH_MIN: '60' });
    assert.deepEqual(statusBody(srv.reqs[6].body), keyed);
  } finally {
    job(['stop', main, 'WP-9']);
    srv.close();
  }
});

test('gw-status: find 가 성공 기록(.hb.ok)을 읽지 못하면 「최근 아님」으로 보아 키 없는 WORKING — 실패가 죽은 작업을 가리지 않는다 (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  // .hb.ok 를 찾을 때만 실패하는 가짜 find — 나머지 호출(bg-job 등)은 진짜 find 로 넘긴다.
  const realFind = spawnSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).stdout.trim();
  const fakeDir = mkdtempSync(join(tmpdir(), 'gw-fakefind-'));
  writeFileSync(join(fakeDir, 'find'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in *.hb.ok) exit 1 ;; esac\ndone\nexec ${realFind} "$@"\n`);
  chmodSync(join(fakeDir, 'find'), 0o755);
  try {
    startIssueJob(main, 'WP-9');
    // 성공 기록은 방금 만들어져 최근이고 .hb 도 비어 있다 — 진짜 find 면 키를 싣는다(대조).
    const env = issueJobEnv(srv, main);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], env);
    assert.equal(statusBody(srv.reqs[0].body).issueKey, 'WP-9');
    // 같은 상태에서 find 만 실패하게 하면 키 없는 WORKING.
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...env, PATH: `${fakeDir}:${env.PATH}` });
    assert.deepEqual(statusBody(srv.reqs[1].body), { state: 'WORKING', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
  } finally {
    job(['stop', main, 'WP-9']);
    srv.close();
    rmSync(fakeDir, { recursive: true, force: true });
  }
});

test('gw-status: 바꿔 보낸 보고에 서버가 DRAIN·RESTART 로 답하면 이슈 작업도 green 도 HOLD 로 바꿔 낸다 (WP-2715 최종 리뷰)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const issueMain = fullTestMain();
  const greenMain = fullTestMain();
  try {
    startIssueJob(issueMain, 'WP-9');
    assert.equal(job(['start', greenMain, 'green', greenMain, '--', 'sleep', '30']).status, 0);
    for (const desired of ['DRAIN', 'RESTART']) {
      const srv = await fakeStatusServer({ body: `{"desired":"${desired}"}` });
      try {
        // 이슈 작업 — DRAIN 을 그대로 내면 work-loop 이 다음 확인을 안 잡고 끝나 AI 가 멈춘 채 남으므로 HOLD 로 바꿔 낸다. 키는 그대로 실린다.
        const ri = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, issueMain));
        assert.deepEqual([ri.status, ri.stdout], [0, 'HOLD\n']);
        assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
        assert.equal(statusBody(srv.reqs[0].body).issueKey, 'WP-9');
        assert.match(ri.stderr, new RegExp(`WP-9.*${desired}.*HOLD`));
        // 풀테스트 — 같다(WP-2412).
        const rg = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, greenMain));
        assert.deepEqual([rg.status, rg.stdout], [0, 'HOLD\n']);
      } finally {
        srv.close();
      }
    }
  } finally {
    job(['stop', issueMain, 'WP-9']);
    job(['stop', greenMain, 'green']);
  }
});

test('gw-status: 이슈 작업과 green 이 함께 running 이면 이슈 키를 싣는다 (WP-2715)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    startIssueJob(main, 'WP-9');
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.equal(r.stdout, 'RUN\n');
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, issueKey: 'WP-9', nextCheckAt: '2026-11-01T12:00:00+09:00' });
  } finally {
    job(['stop', main, 'green']);
    job(['stop', main, 'WP-9']);
    srv.close();
  }
});

test('gw-status: 이슈 작업은 4시간(잠금 대기 포함)이면 WORKING, 상한(기본 480분)을 넘게 running 이면 IDLE 그대로·상한 안의 다른 작업이 있으면 그 작업으로, 건너뛴 작업은 알린다 (WP-2715)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  const next = '2026-11-01T12:00:00+09:00';
  const pid = join(main, '.work-loop', 'state', 'jobs', 'WP-8.pid');
  try {
    startIssueJob(main, 'WP-8');
    // 앞선 풀테스트·push 게이트 뒤의 잠금 대기가 길어 pid 파일이 4시간 됐어도 이슈 작업의 상한(8시간) 안이다.
    const four = new Date(Date.now() - 4 * 3600 * 1000);
    utimesSync(pid, four, four);
    await runAsync('gw-status', ['IDLE', '', next], issueJobEnv(srv, main));
    assert.equal(statusBody(srv.reqs[0].body).state, 'WORKING');
    // 시작 시각을 9시간 전으로 돌린다 — 프로세스는 살아 있어 status 는 running.
    const old = new Date(Date.now() - 9 * 3600 * 1000);
    utimesSync(pid, old, old);
    assert.equal(job(['status', main, 'WP-8']).stdout.trim(), 'running');
    const r = await runAsync('gw-status', ['IDLE', '', next], issueJobEnv(srv, main));
    assert.equal(r.stdout, 'RUN\n');
    assert.deepEqual(statusBody(srv.reqs[1].body), { state: 'IDLE', generation: 7, nextCheckAt: next });
    assert.match(r.stderr, /WP-8.*넘게 running/);
    // 상한 안의 다른 이슈 작업이 있으면 그 작업의 이슈 키로 보고한다(오래된 WP-8 은 건너뛰고 WP-9 로 가되, 건너뛴 WP-8 은 표준 오류에 이름으로 알린다).
    startIssueJob(main, 'WP-9');
    const r2 = await runAsync('gw-status', ['IDLE', '', next], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[2].body), { state: 'WORKING', generation: 7, issueKey: 'WP-9', nextCheckAt: next });
    assert.match(r2.stderr, /WP-8.*넘게 running/);
  } finally {
    job(['stop', main, 'WP-8']);
    job(['stop', main, 'WP-9']);
    srv.close();
  }
});

test('gw-status: DRAIN 답은 키 없는 이슈 작업 단독·키 없는 이슈 작업+green·키 있는 이슈 작업+green 모두 HOLD 로 나가고 키 실림만 다르다 (WP-2715 최종 리뷰)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
  const alone = fullTestMain();
  const withGreen = fullTestMain();
  const keyedGreen = fullTestMain();
  try {
    // (a) 키 없는 이슈 작업 단독(.hb 없음) — 키 없는 WORKING, 답은 HOLD.
    startIssueJob(alone, 'WP-9');
    rmSync(hbPath(alone, 'WP-9'));
    const ra = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, alone));
    assert.equal(ra.stdout, 'HOLD\n');
    assert.equal(statusBody(srv.reqs[0].body).issueKey, undefined);
    // (b) 키 없는 이슈 작업 + green — 키 없는 WORKING, 답은 HOLD.
    startIssueJob(withGreen, 'WP-9');
    rmSync(hbPath(withGreen, 'WP-9'));
    assert.equal(job(['start', withGreen, 'green', withGreen, '--', 'sleep', '30']).status, 0);
    const rb = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, withGreen));
    assert.equal(rb.stdout, 'HOLD\n');
    assert.equal(statusBody(srv.reqs[1].body).issueKey, undefined);
    // (c) 키 있는 이슈 작업(.hb 비어 있음) + green — 키 쪽이 골라져 키가 실리고, 답은 HOLD.
    startIssueJob(keyedGreen, 'WP-9');
    assert.equal(job(['start', keyedGreen, 'green', keyedGreen, '--', 'sleep', '30']).status, 0);
    const rc = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, keyedGreen));
    assert.equal(rc.stdout, 'HOLD\n');
    assert.equal(statusBody(srv.reqs[2].body).issueKey, 'WP-9');
  } finally {
    job(['stop', alone, 'WP-9']);
    job(['stop', withGreen, 'WP-9']);
    job(['stop', withGreen, 'green']);
    job(['stop', keyedGreen, 'WP-9']);
    job(['stop', keyedGreen, 'green']);
    srv.close();
  }
});

test('gw-status: GW_STATUS_FULLTEST_MAX_MIN 이 green 상한으로 계속 듣고 GW_STATUS_JOB_MAX_MIN 이 우선한다 (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    // 2시간 전 시작 — 기본 상한(180분) 안이다.
    const two = new Date(Date.now() - 2 * 3600 * 1000);
    utimesSync(join(main, '.work-loop', 'state', 'jobs', 'green.pid'), two, two);
    const states = [];
    for (const extra of [{}, { GW_STATUS_FULLTEST_MAX_MIN: '60' }, { GW_STATUS_JOB_MAX_MIN: '60' }, { GW_STATUS_FULLTEST_MAX_MIN: '60', GW_STATUS_JOB_MAX_MIN: '300' }, { GW_STATUS_FULLTEST_MAX_MIN: '300', GW_STATUS_JOB_MAX_MIN: '60' }, { GW_STATUS_FULLTEST_MAX_MIN: '60', GW_STATUS_JOB_MAX_MIN: 'abc' }]) {
      await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], { ...issueJobEnv(srv, main), ...extra });
      states.push(statusBody(srv.reqs.at(-1).body).state);
    }
    // 기본 → WORKING / 옛 이름 60 → IDLE / 새 이름 60 → IDLE / 새 이름 300 이 옛 이름 60 을 이긴다 → WORKING / 새 이름 60 이 옛 이름 300 을 이긴다 → IDLE
    // / 새 이름이 잘못된 값(abc)이면 옛 이름 60 으로 → IDLE
    assert.deepEqual(states, ['WORKING', 'IDLE', 'IDLE', 'WORKING', 'IDLE', 'IDLE']);
  } finally {
    job(['stop', main, 'green']);
    srv.close();
  }
});

test('gw-status: 신원 없이 띄운 이슈 작업(gw-heartbeat 가 아무것도 안 보내고 0 으로 끝남)은 .hb 가 비어 있어도 키 없는 WORKING (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  // 진짜 bg-job·gw-heartbeat — 키 저장소가 빈 HOME 에 신원 이름도 없어 곁 루프의 gw-heartbeat 는 보내지 않고 조용히 끝난다.
  const env = { PATH: process.env.PATH, HOME: jobTmp('gw-nohome-'), GW_BG_HEARTBEAT_SEC: '3600' };
  try {
    const r = spawnSync(join(scripts, 'bg-job'), ['start', main, 'WP-9', main, '--', 'sleep', '30'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(pollUntil(() => existsSync(hbPath(main, 'WP-9'))), '.hb 가 만들어져야 한다');
    // 첫 호출이 끝나 성공 기록이 안 생겼음을 확인할 만큼 기다린다.
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(readFileSync(hbPath(main, 'WP-9'), 'utf8'), '');
    assert.equal(existsSync(hbOkPath(main, 'WP-9')), false);
    await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
  } finally {
    spawnSync(join(scripts, 'bg-job'), ['stop', main, 'WP-9'], { encoding: 'utf8', env });
    srv.close();
  }
});

test('gw-status: 키 있는 이슈 작업을 고른 뒤에도 뒤쪽의 상한 넘은 작업은 알린다 (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    // 목록은 WP-8 → WP-9 순 — 키를 실을 WP-8 을 먼저 고르고, 뒤의 WP-9(9시간 전 시작)도 훑어 알린다.
    startIssueJob(main, 'WP-8');
    startIssueJob(main, 'WP-9');
    const old = new Date(Date.now() - 9 * 3600 * 1000);
    utimesSync(join(main, '.work-loop', 'state', 'jobs', 'WP-9.pid'), old, old);
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.equal(statusBody(srv.reqs[0].body).issueKey, 'WP-8');
    assert.match(r.stderr, /WP-9.*넘게 running/);
  } finally {
    job(['stop', main, 'WP-8']);
    job(['stop', main, 'WP-9']);
    srv.close();
  }
});

test('gw-status: 이슈 키 형식이 아닌 이름의 running 작업은 키 없이 WORKING (WP-2715)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const main = fullTestMain();
  try {
    assert.equal(job(['start', main, 'probe-1', main, '--', 'sleep', '30']).status, 0);
    const r = await runAsync('gw-status', ['IDLE', '', '2026-11-01T12:00:00+09:00'], issueJobEnv(srv, main));
    assert.equal(r.stdout, 'RUN\n');
    assert.deepEqual(statusBody(srv.reqs[0].body), { state: 'WORKING', generation: 7, nextCheckAt: '2026-11-01T12:00:00+09:00' });
    assert.match(r.stderr, /probe-1/);
  } finally {
    job(['stop', main, 'probe-1']);
    srv.close();
  }
});

test('gw-status: 이슈 작업이 끝났거나 lost 면 IDLE 그대로 (WP-2715)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  const next = '2026-11-01T12:00:00+09:00';
  const idle = { state: 'IDLE', generation: 7, nextCheckAt: next };
  try {
    // 끝난 작업 — 끝날 때까지 기다린다
    const done = fullTestMain();
    assert.equal(job(['start', done, 'WP-9', done, '--', 'true']).status, 0);
    assert.equal(waitDone(done, 'WP-9'), 'passed');
    await runAsync('gw-status', ['IDLE', '', next], issueJobEnv(srv, done));
    assert.deepEqual(statusBody(srv.reqs[0].body), idle);

    // lost — 없는 pid 키만 있고 exit 없음
    const lost = fullTestMain();
    writeFileSync(join(lost, '.work-loop', 'state', 'jobs', 'WP-9.pid'), '999999-Thu_Oct_15_06_00_00_2026\n');
    assert.equal(job(['status', lost, 'WP-9']).stdout.trim(), 'lost');
    await runAsync('gw-status', ['IDLE', '', next], issueJobEnv(srv, lost));
    assert.deepEqual(statusBody(srv.reqs[1].body), idle);
  } finally {
    srv.close();
  }
});

// ---------------------------------------------------------------- 플러그인 버전 헤더 (WP-1707)

/** 이 플러그인의 버전 — 서버가 「업데이트 필요」를 판정할 값(plugin.json 의 version). */
const pluginVersion = JSON.parse(readFileSync(join(here, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;

test('gw_curl_auth: AI 키 요청에 X-Genia-Plugin-Version(plugin.json 의 version)을 싣는다 (WP-1707)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ body: '{"desired":"RUN"}' });
  try {
    const r = await runAsync('gw-status', ['IDLE'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' });
    assert.equal(r.stdout, 'RUN\n');
    assert.match(pluginVersion, /^[0-9]+(\.[0-9]+)*$/);
    assert.equal(srv.reqs[0].headers['x-genia-plugin-version'], pluginVersion);
  } finally {
    srv.close();
  }
});

/** 스크립트 폴더만 임시 플러그인 폴더로 복사하고 plugin.json 을 manifest 내용으로 둔다(null 이면 두지 않는다) — 버전을 못 읽는 경우를 만든다. */
function copiedPlugin(manifest) {
  const root = mkdtempSync(join(tmpdir(), 'gw-plugin-'));
  cpSync(scripts, join(root, 'scripts'), { recursive: true });
  if (manifest !== null) {
    mkdirSync(join(root, '.claude-plugin'));
    writeFileSync(join(root, '.claude-plugin', 'plugin.json'), manifest);
  }
  return join(root, 'scripts');
}

for (const [name, manifest] of [
  ['plugin.json 이 없으면', null],
  ['version 이 없으면', '{ "name": "genia-works" }\n'],
  ['version 이 점·숫자가 아니면(주입 시도)', '{ "version": "0.1.53\\"\\nheader = X: y" }\n'],
  ['version 이 32자를 넘으면', `{ "version": "${'1.'.repeat(20)}1" }\n`],
  // 점·숫자만이어도 점으로 나눈 숫자 모양이 아니면 서버(API·릴리스 검사)가 버리므로 보내지 않는다.
  ['version 이 「1..2」면', '{ "version": "1..2" }\n'],
  ['version 이 「.1」이면', '{ "version": ".1" }\n'],
  ['version 이 「1.」이면', '{ "version": "1." }\n'],
]) {
  test(`gw_curl_auth: ${name} 버전 헤더만 빼고 요청은 그대로 보낸다 (WP-1707)`, async () => {
    run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
    const dir = copiedPlugin(manifest);
    const srv = await fakeStatusServer({ body: '{"desired":"DRAIN"}' });
    try {
      const p = spawn(join(dir, 'gw-status'), ['IDLE'], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' },
      });
      let stdout = '';
      p.stdout.on('data', (d) => (stdout += d));
      await new Promise((r) => p.on('close', r));
      assert.equal(stdout, 'DRAIN\n');
      assert.equal(srv.reqs.length, 1);
      assert.equal(srv.reqs[0].headers.authorization, 'Bearer ak_FAKE_DEV');
      assert.equal(srv.reqs[0].headers['x-genia-plugin-version'], undefined);
      assert.equal(srv.reqs[0].headers.x, undefined);
    } finally {
      srv.close();
    }
  });
}

/** 플러그인 밖에서 gw-lib.sh 를 source 하고 gw_plugin_version 을 부른다 — $0 은 넘긴 셸(dash 경로·bash·sh)이라 그 폴더에 gw-lib.sh 가 없다. */
function sourcedPluginVersion(shell, env = {}) {
  const outside = mkdtempSync(join(tmpdir(), 'gw-outside-'));
  return spawnSync(shell, ['-c', '. "$1" && cd / && gw_plugin_version', shell, join(scripts, 'gw-lib.sh')], {
    cwd: outside,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
}

test('gw_plugin_version: 플러그인 밖에서 dash 로 source 해도 GW_SCRIPTS 로 gw-lib.sh 자신의 plugin.json 을 읽는다 (WP-1707)', DASH_ONLY, () => {
  // 작업 공간 lib.sh·lib-codex.sh 처럼 GW_SCRIPTS 를 정하고 source 하는 경우. BASH_SOURCE 가 없는 셸(dash)을 명시해야 한다 — sh 는 macOS 에서 bash 다.
  const r = sourcedPluginVersion(DASH, { GW_SCRIPTS: scripts });
  assert.deepEqual([r.status, r.stdout], [0, `${pluginVersion}\n`]);
});

test('gw_plugin_version: sh 로 source 해도 GW_SCRIPTS 를 주면 plugin.json 을 읽는다 (WP-1962)', () => {
  // 작업 공간은 sh 로 부른다 — sh 가 무엇이든(dash·bash 의 POSIX 모드·ash) 같은 답이어야 한다. dash 없는 컴퓨터에서도 돈다.
  const r = sourcedPluginVersion('sh', { GW_SCRIPTS: scripts });
  assert.deepEqual([r.status, r.stdout], [0, `${pluginVersion}\n`]);
});

test('gw_plugin_version: bash 로 source 하면 GW_SCRIPTS 없이도 BASH_SOURCE 로 찾는다 (WP-1707)', () => {
  const r = sourcedPluginVersion('bash');
  assert.deepEqual([r.status, r.stdout], [0, `${pluginVersion}\n`]);
});

test('gw_plugin_version: dash 로 source 하고 위치를 알 길이 없으면 아무것도 내지 않는다(헤더 없음) (WP-1707)', DASH_ONLY, () => {
  const r = sourcedPluginVersion(DASH);
  assert.deepEqual([r.status, r.stdout], [1, '']);
});

// ---------------------------------------------------------------- gw-models — 로그인 계정 모델 목록 보고 (WP-1297)

/** 표준 입력(input)을 넣고 비동기로 돌린다 — runAsync 는 표준 입력이 없어 모델 목록을 읽는 gw-models 용으로 따로 둔다. */
function runAsyncWithInput(cmd, args, input, env = {}) {
  const p = spawn(join(scripts, cmd), args, { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, ...env } });
  let stdout = '';
  let stderr = '';
  p.stdout.on('data', (d) => (stdout += d));
  p.stderr.on('data', (d) => (stderr += d));
  p.stdin.end(input);
  return new Promise((r) => p.on('close', (status) => r({ status, stdout, stderr })));
}

const MODELS_BODY = '{"models":[{"id":"gpt-6-luna","label":"GPT-6-Luna","efforts":["low","medium","high"]}]}';

test('gw-models: GENIA_AGENT_GENERATION 이 없으면(Works 가 띄운 AI 아님) 서버에 보내지 않고 조용히 끝난다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  try {
    const r = await runAsyncWithInput('gw-models', [], MODELS_BODY, { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    assert.equal(srv.reqs.length, 0);
  } finally {
    srv.close();
  }
});

test('gw-models: generation 이 있으면 AI 키·워크스페이스 헤더로 표준 입력 본문에 loginVersion 을 덧붙여 PUT 한다 — 키는 내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GENIA_LOGIN_VERSION: '42', GENIA_WORKS_TENANT: '3' };
  try {
    const r = await runAsyncWithInput('gw-models', [], MODELS_BODY + '\n', env);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    const [q] = srv.reqs;
    assert.equal(q.method, 'PUT');
    assert.equal(q.url, '/api/v1/agent-runtime/me/models');
    assert.equal(q.headers.authorization, 'Bearer ak_FAKE_DEV');
    assert.equal(q.headers['x-on-behalf-of-tenant'], '3');
    assert.equal(q.headers['content-type'], 'application/json');
    // 표준 입력의 {models} 에 Pod 의 로그인 version(연결 id)을 숫자로 덧붙인다 — 입력이 이미 loginVersion 을 가져도 Pod 의 값으로 덮는다.
    assert.deepEqual(JSON.parse(q.body), { ...JSON.parse(MODELS_BODY), loginVersion: 42 });
    const over = await runAsyncWithInput('gw-models', [], '{"loginVersion":1,"models":[]}', env);
    assert.equal(over.status, 0);
    assert.deepEqual(JSON.parse(srv.reqs[1].body), { loginVersion: 42, models: [] });
  } finally {
    srv.close();
  }
});

test('gw-models: GENIA_LOGIN_VERSION 이 없으면(로그인 없음) 서버에 보내지 않고 조용히 끝난다 — 숫자가 아니면 경고하고 보내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7' };
  try {
    const none = await runAsyncWithInput('gw-models', [], MODELS_BODY, env);
    assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', '']);
    const empty = await runAsyncWithInput('gw-models', [], MODELS_BODY, { ...env, GENIA_LOGIN_VERSION: '' });
    assert.deepEqual([empty.status, empty.stdout, empty.stderr], [0, '', '']);
    const bad = await runAsyncWithInput('gw-models', [], MODELS_BODY, { ...env, GENIA_LOGIN_VERSION: '4x"' });
    assert.equal(bad.status, 0);
    assert.match(bad.stderr, /^gw-models: GENIA_LOGIN_VERSION/);
    assert.equal(srv.reqs.length, 0);
  } finally {
    srv.close();
  }
});

test('gw-models: 보고가 실패해도(서버 오류·400·닿지 못함·JSON 아님·키 없음) 경고 한 줄만 내고 종료 0 — 키는 내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_AGENT_GENERATION: '7', GENIA_LOGIN_VERSION: '42' };
  for (const status of [500, 400, 401]) {
    const srv = await fakeStatusServer({ status, body: '{}' });
    try {
      const r = await runAsyncWithInput('gw-models', [], MODELS_BODY, { ...env, GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^gw-models: .*HTTP \d+/);
      assert.equal(r.stderr.trim().split('\n').length, 1);
      assert.doesNotMatch(r.stderr, /ak_FAKE_DEV/);
    } finally {
      srv.close();
    }
  }
  const down = 'http://127.0.0.1:9/api/v1';
  const unreachable = await runAsyncWithInput('gw-models', [], MODELS_BODY, { ...env, GENIA_WORKS_API_URL: down });
  assert.deepEqual([unreachable.status, unreachable.stdout], [0, '']);
  assert.match(unreachable.stderr, /^gw-models: /);
  // curl -d 는 '@' 로 시작하면 파일을 읽는다 — JSON 객체가 아닌 입력은 보내지 않는다.
  for (const bad of ['', 'not json', '@/etc/passwd', '["x"]', '{"models":[' + '"가나다",'.repeat(20000) + ']}']) {
    const srv = await fakeStatusServer({ status: 204, body: '' });
    try {
      const r = await runAsyncWithInput('gw-models', [], bad, { ...env, GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, 0);
      assert.match(r.stderr, /^gw-models: /);
      assert.equal(srv.reqs.length, 0);
    } finally {
      srv.close();
    }
  }
  const noKey = await runAsyncWithInput('gw-models', [], MODELS_BODY, { GENIA_AGENT_GENERATION: '7', GENIA_LOGIN_VERSION: '42', GENIA_WORKS_API_URL: down });
  assert.deepEqual([noKey.status, noKey.stdout], [0, '']);
  assert.match(noKey.stderr, /^gw-models: AI 키 신원이 아니어서/);
});

test('gw-models: generation 은 있는지만 본다(서버에 보내지 않는다) — 숫자가 아니어도 보고하고, JSON 문서가 둘 이상인 입력은 보내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: 'x', GENIA_LOGIN_VERSION: '42' };
  try {
    const ok = await runAsyncWithInput('gw-models', [], MODELS_BODY, env);
    assert.deepEqual([ok.status, ok.stdout, ok.stderr], [0, '', '']);
    assert.equal(srv.reqs.length, 1);
    assert.equal(JSON.parse(srv.reqs[0].body).loginVersion, 42);
    // 이어 붙인 JSON 문서(여러 줄 본문이 되는 입력)·빈 객체 둘은 거절한다.
    for (const multi of [MODELS_BODY + MODELS_BODY, MODELS_BODY + '\n' + MODELS_BODY + '\n', '{}{}']) {
      const r = await runAsyncWithInput('gw-models', [], multi, env);
      assert.equal(r.status, 0);
      assert.match(r.stderr, /^gw-models: /);
    }
    assert.equal(srv.reqs.length, 1);
  } finally {
    srv.close();
  }
});

// ---------------------------------------------------------------- gw-usage — Gemini 사용량 보고 (WP-3042)

const USAGE_BODY = '{"fiveHour":{"usedPercent":12.5,"resetsAt":"2026-12-19T09:00:00Z"},"weekly":{"usedPercent":40}}';

test('gw-usage: GENIA_AGENT_GENERATION 이 없으면 서버에 보내지 않고 조용히 끝난다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  try {
    const r = await runAsyncWithInput('gw-usage', [], USAGE_BODY, { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    assert.equal(srv.reqs.length, 0);
  } finally {
    srv.close();
  }
});

test('gw-usage: 정상이면 표준 입력 본문에 loginVersion 을 덧붙여 PUT 한다 — 키는 내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GENIA_LOGIN_VERSION: '42', GENIA_WORKS_TENANT: '3' };
  try {
    const r = await runAsyncWithInput('gw-usage', [], USAGE_BODY + '\n', env);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    const [q] = srv.reqs;
    assert.equal(q.method, 'PUT');
    assert.equal(q.url, '/api/v1/agent-runtime/me/usage');
    assert.equal(q.headers.authorization, 'Bearer ak_FAKE_DEV');
    assert.equal(q.headers['x-on-behalf-of-tenant'], '3');
    assert.deepEqual(JSON.parse(q.body), { ...JSON.parse(USAGE_BODY), loginVersion: 42 });
    assert.doesNotMatch(r.stdout + r.stderr, /ak_FAKE_DEV/);
  } finally {
    srv.close();
  }
});

test('gw-usage: 서버가 실패하면 경고 한 줄만 내고 종료 0 — 입력이 비었거나 객체가 아니면 보내지 않는다', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_AGENT_GENERATION: '7', GENIA_LOGIN_VERSION: '42' };
  const fail = await fakeStatusServer({ status: 500, body: '{}' });
  try {
    const r = await runAsyncWithInput('gw-usage', [], USAGE_BODY, { ...env, GENIA_WORKS_API_URL: fail.url });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^gw-usage: 사용량 보고 실패\(HTTP 500\)/);
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.doesNotMatch(r.stderr, /ak_FAKE_DEV/);
  } finally {
    fail.close();
  }
  for (const bad of ['', 'not json', '["x"]', '{}{}']) {
    const srv = await fakeStatusServer({ status: 204, body: '' });
    try {
      const r = await runAsyncWithInput('gw-usage', [], bad, { ...env, GENIA_WORKS_API_URL: srv.url });
      assert.equal(r.status, 0);
      assert.match(r.stderr, /^gw-usage: /);
      assert.equal(r.stderr.trim().split('\n').length, 1);
      assert.equal(srv.reqs.length, 0);
    } finally {
      srv.close();
    }
  }
});

// ---------------------------------------------------------------- 상시 알림 감시 — agent-events·gw-events --all/--lock (WP-1252)
// 「연결됨」은 AI 의 알림 SSE 가 지금 열려 있는지로 정해진다 — AI 마다 tmux 창(events) 하나가 SSE 를 들고 wake 줄을
// <AI 폴더>/state/events.log 에 쓰고, work-loop 칸의 Monitor 는 agent-events tail 로 그 파일만 따라간다.

/**
 * 연결마다 다른 알림을 내는 가짜 알림 서버 — rounds[i] 는 i 번째 연결에서 낼 알림 목록이고 그 뒤 연결을 끊는다.
 * rounds 를 다 쓴 뒤의 연결은 빈 채로 열어 둔다. /notifications/unread-count 는 200.
 */
async function fakeEventRounds(rounds) {
  let streams = 0;
  const server = createServer((req, res) => {
    if (req.url.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':connected\n\n');
      const round = rounds[streams++];
      if (!round) return;
      for (const [name, data] of round) res.write(`event:${name}\ndata:${JSON.stringify(data)}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200);
    res.end('{"count":0}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, close };
}

const mention = (issueKey, type = 'ISSUE_CHAT_MENTION') => ['notify.created', { type, issueId: 1, issueKey, projectKey: issueKey.split('-')[0] }];

test('gwEvents_all_emitsEveryProject', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventRounds([[mention('HR-3', 'ASSIGNED'), ['notify.created', { type: 'REMINDER' }], mention('WP-12')]]);
  try {
    const r = await runEvents(['--all'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url }, 2500);
    assert.equal(r.out, 'wake HR-3 ASSIGNED\nwake WP-12 ISSUE_CHAT_MENTION\n');
    assert.equal(r.orphans, '');
  } finally {
    srv.close();
  }
});

test('gwEvents_all_keepsOnePendingLinePerProject', async () => {
  // 20초 안에 몰린 알림을 한 줄로 합치면 가운데 프로젝트(WP)의 알림이 빠져 그 칸이 깨지지 않는다 — 프로젝트마다 마지막 한 줄은 남긴다.
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventRounds([[mention('HR-3', 'ASSIGNED'), mention('WP-12'), mention('QA-1'), mention('WP-13', 'COMMENTED')]]);
  try {
    const r = await runEvents(['--all'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url }, 2500);
    assert.equal(r.out, 'wake HR-3 ASSIGNED\nwake QA-1 ISSUE_CHAT_MENTION\nwake WP-13 COMMENTED\n');
  } finally {
    srv.close();
  }
});

test('gwEvents_lockFile_secondInstanceExitsSilently', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeEventRounds([]);
  const lock = join(home, 'agents', 'ai-dev', 'state', 'events.pid');
  // claude 조상이 없는(세션 키 없음) 실행 — 「하나만」은 잠금 파일로만 지킨다.
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GW_START_PID: '1' };
  try {
    const first = runEvents(['--all', '--lock', lock], env, 3000, { inPs: true });
    await new Promise((r) => setTimeout(r, 800));
    assert.ok(existsSync(lock));
    const second = await runEvents(['--all', '--lock', lock], env, 2000);
    assert.equal(second.code, 0);
    assert.equal(second.out, '');
    assert.equal((await first).code, null); // 첫 것은 끝까지 돌다가 테스트가 끝냈다.
    assert.equal(existsSync(lock), false); // 끝나면 자기 잠금을 지운다.
  } finally {
    srv.close();
  }
});

/** run 이 화면용으로 띄운 기록 따라가기(tail -F events.log, WP-1498)가 이 테스트의 AI 폴더에 남아 있으면 그 pid — run 이 끝난 뒤 비어야 한다.
 * 고아는 init 의 자식이 되어 pgrep -P 로는 못 찾으므로 명령줄로 찾는다(가짜 HOME 폴더 이름은 테스트마다 다르다). */
const eventsTails = () =>
  spawnSync('pgrep', ['-f', `tail .*-F .*${basename(dirname(home))}/home/agents/kodi/state/events.log`], { encoding: 'utf8' }).stdout.trim();

/**
 * agent-events 를 띄우고 during(지금까지의 출력을 읽는 함수)을 마친 뒤, done(출력)이 참이 될 때까지(늦어도 deadlineMs) 기다렸다가
 * SIGTERM 으로 끝낸다 — 고정 시간 대신 조건을 기다려 부하가 걸려도 결과가 같게 한다. 남은 자식이 없는지도 본다.
 */
async function runAgentEvents(args, env, { during, done, deadlineMs = 30000 }) {
  const p = spawn(join(scripts, 'agent-events'), args, {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_START_PID: '500', ...env },
  });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const exited = new Promise((r) => p.on('exit', (code) => r(code)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (during) await during(() => out);
  for (const end = Date.now() + deadlineMs; Date.now() < end && !done(out); ) await sleep(100);
  p.kill('SIGTERM');
  await exited;
  await sleep(200);
  const orphans = spawnSync('pgrep', ['-P', String(p.pid)], { encoding: 'utf8' }).stdout.trim();
  return { out, orphans };
}

const eventWindows = (tmux) => panes(tmux, 'kodi').filter((p) => p.win === 'events');

tmuxTest('agentEvents_ensure_startsOnceUnderConcurrentCalls', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  const outs = await Promise.all(Array.from({ length: 3 }, () => runAsync('agent-events', ['ensure', d], { GW_TMUX: wrapper })));
  assert.deepEqual(outs.map((o) => o.stdout).sort(), ['exists\n', 'exists\n', 'started\n']);
  assert.equal(eventWindows(tmux).length, 1);
  assert.equal(eventWindows(tmux)[0].dead, false);
});

tmuxTest('agentEvents_ensure_revivesDeadWindow', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  const [before] = eventWindows(tmux);
  // pane-died 훅(WP-2330)이 스스로 되살리면 결과가 흔들리므로 이 테스트에서는 훅을 지우고 ensure 가 revived 를 낸다(훅 경로는 따로 시험).
  tmux('set-hook', '-uw', '-t', before.id, 'pane-died[77]');
  process.kill(Number(before.pid), 'SIGTERM');
  await untilSlow(() => eventWindows(tmux)[0] && eventWindows(tmux)[0].dead);
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'revived\n');
  const [after] = eventWindows(tmux);
  assert.equal(after.id, before.id);
  assert.equal(after.dead, false);
  assert.equal(eventWindows(tmux).length, 1);
  // 쉬는 중(키가 없어 5분 대기)이어도 창이 닫히면(SIGHUP) 바로 끝난다 — 남아 있다가 감시를 하나 더 띄우지 않게.
  tmux('kill-server');
  const alive = () => spawnSync('pgrep', ['-f', `agent-events run ${d}`]).status === 0;
  await until(() => !alive());
});

test('agentEvents_ensure_noTmux', () => {
  const r = run('agent-events', ['ensure', aiDir()], { env: { GW_TMUX: '/nonexistent/tmux' } });
  assert.deepEqual([r.status, r.stdout], [3, 'no-tmux\n']);
  assert.equal(run('agent-events', ['ensure', join(home, 'nope')]).status, 2);
});

test('agentEvents_run_appendsWakeLinesAndReconnects', async () => {
  const d = aiDir();
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const srv = await fakeEventRounds([[mention('WP-1'), mention('WD-2')], [mention('WP-3')]]);
  try {
    // 끊긴 뒤 5초 쉬고 다시 붙는다 — 두 번 끊기므로 10초 남짓. 기대한 줄이 다 쌓일 때까지 기다린다.
    const logFile = join(d, 'state', 'events.log');
    const expected = 'wake WP-1 ISSUE_CHAT_MENTION\nwake WD-2 ISSUE_CHAT_MENTION\nwake - reconnect\nwake WP-3 ISSUE_CHAT_MENTION\n';
    const read = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
    // 칸이 없는 프로젝트를 여는 open(WP-1272)은 tmux 를 못 읽으면 아무것도 하지 않는다 — 사람의 tmux 를 건드리지 않게 없는 tmux 를 준다.
    const r = await runAgentEvents(['run', d], { GENIA_WORKS_API_URL: srv.url, GW_TMUX: '/nonexistent/tmux' }, {
      done: (out) => read().startsWith(expected) && /^\d\d:\d\d:\d\d wake WP-3 /m.test(out),
    });
    assert.equal(r.orphans, '');
    // 감시 창(알림 탭) 화면 — 안내 줄과, 기록에 쓴 줄을 시각(HH:MM:SS)을 붙여 그대로 보인다(WP-1498).
    assert.match(r.out, /^알림 감시 — 받은 알림과 칸 깨우기 기록$/m);
    for (const line of expected.trim().split('\n')) assert.match(r.out, new RegExp(`^\\d\\d:\\d\\d:\\d\\d ${line}$`, 'm'), r.out);
    assert.ok(!r.out.includes('ak_FAKE_KODI'));
    assert.equal(eventsTails(), '');
    // 기록 파일의 모양은 그대로다(시각을 붙이지 않는다 — agent-events tail 이 읽는다).
    const log = read();
    assert.ok(log.startsWith(expected), log);
    assert.ok(!log.includes('ak_FAKE_KODI'));
  } finally {
    srv.close();
  }
});

test('agentEvents_run_marksReconnectWhenWatcherRestarts', async () => {
  const d = aiDir();
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const srv = await fakeEventRounds([]); // 연결을 열어 둔 채 아무 알림도 보내지 않는다
  const logFile = join(d, 'state', 'events.log');
  const read = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
  // 감시는 실제 경로(/private/var/… — 맥의 임시 폴더는 링크다)로 잠금 파일을 받으므로 폴더 이름 끝부분으로 찾는다.
  const watcher = () => spawnSync('pgrep', ['-f', `gw-events --all --lock .*${basename(dirname(d))}/kodi/state/events.pid`], { encoding: 'utf8' }).stdout.trim();
  try {
    // 다시 붙음은 쉬는 칸을 깨우려(poke, WP-1403) tmux 를 읽는다 — 사람의 tmux 를 건드리지 않게 없는 tmux 를 준다.
    const r = await runAgentEvents(['run', d], { GENIA_WORKS_API_URL: srv.url, GW_TMUX: '/nonexistent/tmux' }, {
      // 붙어 있던 gw-events 가 5초 넘게 돈 뒤 죽으면, 다시 띄우면서 칸들이 놓친 알림을 확인하도록 「다시 붙음」을 남긴다.
      during: async () => {
        await until(() => watcher() !== '');
        await new Promise((res) => setTimeout(res, 5500));
        for (const pid of watcher().split('\n')) process.kill(Number(pid), 'SIGTERM');
      },
      done: () => read().includes('wake - reconnect'),
    });
    assert.equal(read(), 'wake - reconnect\n');
    assert.equal(r.orphans, '');
  } finally {
    srv.close();
  }
});

// WP-1498 — 감시 창을 처음 열면 안내와 최근 기록이 보이고, 기록을 1MB 에서 넘긴 뒤에도 새 줄이 화면에 계속 나온다.
test('agentEvents_run_showsRecentLinesAndKeepsFollowingAfterRotation', async () => {
  const d = aiDir();
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const logFile = join(d, 'state', 'events.log');
  mkdirSync(join(d, 'state'), { recursive: true });
  // 1MB 를 막 넘기기 직전까지 채운다 — 첫 wake 줄이 넘기기(events.log → events.log.1)를 일으킨다.
  // 1,048,560 바이트 — 넘기기 기준(1,048,576)보다 16 작고, 첫 wake 줄(29바이트)을 쓰면 넘는다.
  const filler = `${'x'.repeat(99)}\n`.repeat(10485) + `${'y'.repeat(30)}\n`;
  writeFileSync(logFile, `${filler}open WP started\npoke WP sent\n`);
  assert.equal(statSync(logFile).size, 1048560);
  const srv = await fakeEventRounds([[mention('WP-1')], [mention('WP-3')]]);
  try {
    const r = await runAgentEvents(['run', d], { GENIA_WORKS_API_URL: srv.url, GW_TMUX: '/nonexistent/tmux' }, {
      done: (out) => /^\d\d:\d\d:\d\d wake WP-3 /m.test(out),
    });
    assert.equal(r.orphans, '');
    assert.equal(eventsTails(), '');
    const lines = r.out.split('\n');
    // 시작 화면 — 안내 줄 다음에 최근 기록(시각을 모르니 --:--:--)이 이어진다.
    assert.equal(lines[0], '알림 감시 — 받은 알림과 칸 깨우기 기록');
    assert.ok(lines.includes('--:--:-- open WP started'), r.out);
    assert.ok(lines.includes('--:--:-- poke WP sent'), r.out);
    assert.ok(lines.indexOf('--:--:-- poke WP sent') < lines.findIndex((l) => / wake WP-1 /.test(l)), r.out);
    // 최근 줄은 한 번만 — 따라가기가 시작 확인용으로 다시 읽는 마지막 줄은 시각을 붙여 또 내지 않는다.
    assert.equal(lines.filter((l) => l.endsWith(' poke WP sent')).length, 1, r.out);
    // 넘긴 뒤 새 파일에 쓴 줄(다시 붙음·WP-3)도 화면에 나온다.
    assert.match(r.out, /^\d\d:\d\d:\d\d wake WP-1 ISSUE_CHAT_MENTION$/m);
    assert.match(r.out, /^\d\d:\d\d:\d\d wake - reconnect$/m);
    assert.match(r.out, /^\d\d:\d\d:\d\d wake WP-3 ISSUE_CHAT_MENTION$/m);
    assert.ok(existsSync(`${logFile}.1`));
    // 새 파일에는 넘긴 뒤의 줄만 있다 — 기록 모양은 그대로(시각 없음).
    const fresh = readFileSync(logFile, 'utf8');
    assert.match(fresh, /^wake - reconnect$/m);
    assert.match(fresh, /^wake WP-3 ISSUE_CHAT_MENTION$/m);
    assert.ok(!fresh.includes('xxxx') && !/^\d\d:/m.test(fresh), fresh);
    assert.match(readFileSync(`${logFile}.1`, 'utf8'), /^wake WP-1 ISSUE_CHAT_MENTION$/m);
    assert.ok(!r.out.includes('ak_FAKE_KODI'));
  } finally {
    srv.close();
  }
});

// WP-1272 — 칸이 없는 프로젝트의 알림이 오면 정기 확인을 기다리지 않고 맡는 프로젝트를 다시 읽어 칸을 연다.
tmuxTest('agentEvents_open_startsPaneForAssignedProjectOnceAndSkipsUnassigned', async (t) => {
  if (!hasJq) return t.skip('jq 없음');
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  const url = remoteRepo();
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 60\n');
  chmodSync(join(bin, 'claude'), 0o755);
  // open 은 감시 창(events — 그 AI 의 tmux 세션)에서 불린다 — 세션이 있어야 칸이 없는지 안다.
  tmux('new-session', '-d', '-s', 'kodi', '-n', 'events', 'sleep', '60');
  const srv = await fakeProjectServer({ body: JSON.stringify([{ projectKey: 'WP', repositoryUrl: url }]) });
  const env = { GW_TMUX: wrapper, GENIA_WORKS_API_URL: srv.url };
  const open = (key) => runAsync('agent-events', ['open', d, key], env);
  const logFile = join(d, 'state', 'events.log');
  const read = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
  try {
    // 같은 프로젝트 알림이 한꺼번에 와도 칸은 하나만 생긴다.
    const outs = await Promise.all([open('WP'), open('WP'), open('WP')]);
    assert.ok(outs.every((o) => o.status === 0));
    assert.equal(read().split('\n').filter((l) => l === 'open WP started').length, 1, read());
    assert.equal(panes(tmux, 'kodi').filter((p) => p.key === 'WP').length, 1);
    // 칸이 생긴 뒤의 알림은 서버에 묻지도 않는다.
    const asked = srv.reqs.length;
    await open('WP');
    assert.equal(srv.reqs.length, asked);
    assert.ok(srv.reqs.every((q) => q.url === '/api/v1/agent-runtime/me/projects' && q.auth === 'Bearer ak_FAKE_KODI'));

    // 맡는 프로젝트가 아니면 기록만 남기고, 10분 동안은 다시 묻지 않는다.
    await open('HR');
    assert.match(read(), /^open HR not-assigned$/m);
    const afterSkip = srv.reqs.length;
    await open('HR');
    assert.equal(srv.reqs.length, afterSkip);
    assert.equal(panes(tmux, 'kodi').filter((p) => p.key === 'HR').length, 0);
    assert.ok(!read().includes('ak_FAKE_KODI'));
    assert.equal(readdirSync(join(d, 'state')).filter((f) => f.startsWith('open-') && f.endsWith('.lock')).length, 0);
  } finally {
    srv.close();
  }
});

// WP-2330 — 감시 창이 5분마다 새 프로젝트 칸을 모델 없이 띄운다(projects).
tmuxTest('agentEvents_projects_addsOnlyMissingPaneOncePerSlotAndLogsResult', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  tmux('new-session', '-d', '-s', 'kodi', '-n', 'WP', 'sleep', '60');
  const list = join(home, 'fake-projects');
  writeFileSync(list, '#!/bin/sh\nprintf "WP\\thttp://x/wp.git\\t\\nHR\\thttp://x/hr.git\\tdev\\n"\n');
  const rec = join(home, 'add-args');
  const add = join(home, 'fake-add');
  writeFileSync(add, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${rec}"\nif [ -f "${home}/add-fail" ]; then echo ignored; echo clone-failed; exit 1; fi\nexit 0\n`);
  chmodSync(list, 0o755);
  chmodSync(add, 0o755);
  const env = { GW_TMUX: wrapper, GW_AGENT_PROJECTS: list, GW_AGENT_PROJECT: add };
  const logFile = join(d, 'state', 'events.log');
  const read = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
  const r = await runAsync('agent-events', ['projects', d], env);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(rec, 'utf8'), `add ${d} HR http://x/hr.git dev\n`);
  assert.match(read(), /^newproj HR started$/m);
  // 같은 5분 구간의 두 번째는 아무것도 부르지 않는다.
  await runAsync('agent-events', ['projects', d], env);
  assert.equal(readFileSync(rec, 'utf8').split('\n').filter(Boolean).length, 1);
  // 실패는 마지막 줄을 남긴다(다음 구간 표시를 지워 다시 돌린다).
  for (const f of readdirSync(join(d, 'state'))) if (f.startsWith('checked-')) rmSync(join(d, 'state', f), { recursive: true });
  writeFileSync(join(home, 'add-fail'), '');
  await runAsync('agent-events', ['projects', d], env);
  assert.match(read(), /^newproj HR failed clone-failed$/m);
  assert.equal(readdirSync(join(d, 'state')).filter((f) => f === 'projects.lock').length, 0);
});

test('agentEvents_open_withoutTmuxDoesNothing', async () => {
  const d = aiDir();
  const r = await runAsync('agent-events', ['open', d, 'WP'], { GW_TMUX: '/nonexistent/tmux', GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(r.status, 0);
  assert.equal(existsSync(join(d, 'state', 'events.log')), false);
  assert.equal(run('agent-events', ['open', d, 'bad key']).status, 2);
});

test('agentEvents_tail_filtersByProject', async () => {
  const d = aiDir();
  const log = join(d, 'state', 'events.log');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(log, 'wake WD-9 OLD\n'); // tail 을 걸기 전 줄은 내지 않는다.
  const r = await runAgentEvents(['tail', d, 'wd'], { GW_TMUX: '/nonexistent/tmux' }, {
    // tail 이 파일을 열었는지 알 수 없으니 표시 줄이 나올 때까지 덧붙인 뒤 진짜 줄을 쓴다.
    during: async (out) => {
      for (let i = 0; i < 100 && !out().includes('READY'); i++) {
        appendFileSync(log, 'wake WD-0 READY\n');
        await new Promise((res) => setTimeout(res, 100));
      }
      appendFileSync(log, 'wake WD-1 ASSIGNED\nwake WP-2 COMMENTED\nwake WDX-3 COMMENTED\ngw-events: 인증 실패(HTTP 401)\nwake - reconnect\n');
    },
    done: (out) => out.includes('reconnect'),
  });
  assert.equal(r.out.replaceAll('wake WD-0 READY\n', ''), 'wake WD-1 ASSIGNED\nwake - reconnect\n');
  assert.ok(!r.out.includes('OLD'));
  assert.equal(r.orphans, '');
});

// ---------------------------------------------------------------- agent-events poke — 쉬는 Claude Code 칸 깨우기 (WP-1403)
// 칸의 모델이 Monitor 걸기를 건너뛰면 wake 줄이 칸에 닿지 않는다 — 감시 창이 쉬는 칸에 /loop 를 직접 넣는다.
// 가짜 칸은 Claude Code v2.1 의 실제 화면 모양(입력 상자 = 위아래 ─ 줄 사이의 「❯ + U+00A0」 줄, 안내문·제안은 흐린 글자, 일하는 중은 상자 위
// 「✻ 동사… (8s · ↓ 81 tokens)」·「✳ 동사…」 줄)을 그대로 찍고, 받은 입력 줄을 파일에 적는다.
const RULE = '─'.repeat(40);
const DIM = (s) => `\x1b[2m${s}\x1b[0m`;
const INV = (s) => `\x1b[7m${s}\x1b[27m`; // ink 의 가짜 커서 — 반전된 한 칸
const P = '\x1b[39m❯\u00a0'; // 입력 상자의 프롬프트 — 실제 화면처럼 줄바꿈 없는 공백(U+00A0)이 붙는다
/** 칸 화면 — above 는 입력 상자 위 줄들, box 는 상자 안 줄들, footer 는 상자 아래 상태 줄. 앞에 지난 지시(❯ 로 시작하는 기록 줄)를 둔다. */
const screen = (above, box, footer = '  ⏵⏵ bypass permissions on (shift+tab to cycle)') =>
  [`\x1b[38;5;246m\x1b[48;5;237m❯\u00a0\x1b[38;5;231m이전 지시\x1b[39m`, '⏺ ok', ...above, RULE, ...box, RULE, footer].join('\n');
const IDLE = screen(['✻ Baked for 26s · done 2:19 PM'], [`${P}${DIM('Try "fix lint errors"')}`]);
const loopFor = (key) => `/loop /genia-works:work-loop ${key}`;
const LOOP = loopFor('WP');

/** 그 키의 가짜 칸을 띄운다 — 화면을 찍고 받은 입력을 <home>/typed-<키> 에 적는다. 화면이 보일 때까지 기다린다. */
// later 를 주면 처음 화면(text)을 찍고 기다리다가 finish() 를 부르면 화면을 지우고 later 를 찍는다(일하던 칸이 쉬게 되는 것).
// 그 전에 들어온 입력도 tty 에 쌓였다가 cat 이 읽으므로, 일하는 동안 잘못 넣었으면 typed 에 남는다.
async function fakeClaudePane(wrapper, tmux, key, text, later) {
  const typed = join(home, `typed-${key}`);
  const go = join(home, `go-${key}`);
  const script = later === undefined
    ? 'printf "%s" "$1"; exec cat > "$2"'
    : 'printf "%s" "$1"; while [ ! -f "$3" ]; do sleep 0.1; done; printf "\\033[2J\\033[H%s" "$4"; exec cat > "$2"';
  const r = agentWindow(wrapper, ['kodi', key, home, 'sh', '-c', script, 'sh', text, typed, go, later ?? '']);
  assert.equal(r.status, 0, r.stderr);
  const id = panes(tmux, 'kodi').find((p) => p.key === key).id;
  await until(() => tmux('capture-pane', '-p', '-t', id).includes('bypass permissions'));
  return { typed: () => (existsSync(typed) ? readFileSync(typed, 'utf8') : ''), finish: () => writeFileSync(go, '') };
}

// 다시 보기(WP-1403)는 테스트마다 정한다 — 기본은 기다리지 않고(MAX 0) 바로 판정한다.
// 막 뜬 칸 보호(WP-1403)도 테스트마다 정한다 — 기본은 끈다(FRESH 0).
// env(WP-1714) — poke 에 더 넘길 환경(GW_CLEAR_* 등). 안 주면 기존과 같다.
// attachedIdleSec(WP-1459) — 보고 있는 칸을 입력 없은 지 몇 초부터 풀지. 안 주면 스크립트 기본(600초).
function pokeSetup(t, { cli = 'claude', retrySec = '1', retryMax = '0', freshSec = '0', attachedIdleSec, env = {} } = {}) {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  run('agent-home', [d, 'set', 'cli', cli]);
  const logFile = join(d, 'state', 'events.log');
  const log = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
  const poke = (key, ...extra) => runAsync('agent-events', ['poke', d, key, ...extra], {
    GW_TMUX: wrapper, GW_POKE_RETRY_SEC: retrySec, GW_POKE_RETRY_MAX: retryMax, GW_POKE_FRESH_SEC: freshSec,
    ...(attachedIdleSec === undefined ? {} : { GW_ATTACHED_IDLE_SEC: attachedIdleSec }),
    ...env,
  });
  return { wrapper, tmux, d, log, poke };
}

// util-linux 의 script(-c·-f)만 쓴다 — macOS/BSD 에는 없는 옵션이라 linux 이고 script 가 있을 때만 돌리고, 아니면 건너뛴다(false 를 낸다).
const canAttach = process.platform === 'linux' && spawnSync('sh', ['-c', 'command -v script']).status === 0;

/** 격리 서버의 kodi 세션에 진짜 클라이언트를 붙인다(script 가 가짜 터미널을 준다) — 붙을 때까지 기다리고, 테스트가 끝나면 끈다. */
async function attachClient(t, wrapper, tmux) {
  const child = spawn('script', ['-qfc', `${wrapper} attach -t =kodi`, '/dev/null'], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, TERM: 'xterm' } });
  // spawn 실패('error')가 처리되지 않은 예외로 번져 전체 실행을 죽이지 않게 한다.
  child.on('error', () => {});
  t.after(() => { child.kill('SIGKILL'); tmux('kill-server'); });
  await until(() => tmux('list-clients', '-t', '=kodi', '-F', '#{client_activity}') !== '');
}

// 붙은 클라이언트가 필요한 테스트 — tmux 가 없거나 붙일 수 없는 환경이면 건너뛴다.
const attachTest = canAttach
  ? tmuxTest
  : (name, fn) => test(name, { skip: !hasTmux ? 'tmux 없음' : '붙은 클라이언트 흉내는 linux + util-linux script 에서만' }, fn);

const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

tmuxTest('agentEvents_poke_notClaudeCliSkips', async (t) => {
  // 실행기가 claude 가 아니면(antigravity 등 — 구동기가 이미 깨운다) 칸을 읽지도 깨우기를 넣지도 않는다(WP-2913).
  const { wrapper, tmux, log, poke } = pokeSetup(t, { cli: 'antigravity' });
  const { typed } = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(typed(), '');
  assert.match(log(), /^poke WP not-claude$/m);
});

tmuxTest('agentEvents_poke_sendsLoopToIdleClaudePane', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const r = await poke('WP');
  assert.equal(r.status, 0, r.stderr);
  await until(() => wp.typed().includes('\n'));
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
  // WP-2159 — 표시는 /loop 를 넣은 초(숫자 한 줄)다.
  // 표시는 「넣은 초 넣기 전 대화 영역 지문」(WP-2159 리뷰 후속).
  assert.match(readFileSync(pokeMark(aiDir(), 'WP'), 'utf8'), /^\d+ \d+-\d+\n$/);
});

// 보고 있는 칸(WP-1459) — 사람이 붙어 있어도 마지막 입력이 GW_ATTACHED_IDLE_SEC(기본 600초) 넘게 오래됐으면 막지 않는다.
attachTest('agentEvents_poke_attachedRecentInputBlocks', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  await attachClient(t, wrapper, tmux);
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^poke WP attached$/m);
});

attachTest('agentEvents_poke_attachedIdleClientAllowsPoke', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t, { attachedIdleSec: '1' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  await attachClient(t, wrapper, tmux);
  await settle(2200);
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed().includes('\n'));
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
});

tmuxTest('agentWindow_paneReportsInputIdleSeconds', async (t) => {
  const { wrapper, tmux } = pokeSetup(t);
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const r = run('agent-window', ['--pane', 'kodi', 'WP'], { env: { GW_TMUX: wrapper } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split(' ')[4], '-1');
  // 여섯째 낱말 — 모드(copy-mode 등) 중이면 1 (WP-1459).
  assert.equal(r.stdout.trim().split(' ')[5], '0');
});

// copy-mode 칸(WP-1459) — 사람이 스크롤해 읽는 중이라 붙은 화면이 없어도 attached 로 막고 아무것도 넣지 않는다.
tmuxTest('agentEvents_poke_copyModePaneIsAttached', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const id = panes(tmux, 'kodi').find((p) => p.key === 'WP').id;
  tmux('copy-mode', '-t', id);
  const r = run('agent-window', ['--pane', 'kodi', 'WP'], { env: { GW_TMUX: wrapper } });
  assert.equal(r.stdout.trim().split(' ')[5], '1');
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^poke WP attached$/m);
});

// 일하는 칸 안내(WP-1459) — 이슈 키·종류가 있으면 기다리지 않고 안내 한 줄, 같은 이슈는 5분에 한 번, /loop 표시는 건드리지 않는다.
const NOTICE = (k) => `[genia-works 알림] ${k} ISSUE_CHAT_MENTION — 하던 일 사이에 확인해 주세요\n`;
const BUSY = screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]);

tmuxTest('agentEvents_poke_noticesBusyPaneOnce', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY);
  assert.equal((await poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION')).status, 0);
  await until(() => wp.typed().includes('\n'));
  assert.equal(wp.typed(), NOTICE('WP-1451'));
  // 기다리지 않는 설정(retryMax 0) — 안내만 들어가고 마지막 줄은 busy.
  assert.match(log(), /^poke WP noticed WP-1451\npoke WP busy\n/);
  assert.equal(existsSync(pokeMark(d, 'WP')), false);
  assert.equal((await poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION')).status, 0);
  await settle();
  assert.equal(wp.typed(), NOTICE('WP-1451'));
  assert.match(log(), /^poke WP notice-debounced WP-1451$/m);
  assert.equal((await poke('WP', 'WP-1452', 'ISSUE_CHAT_MENTION')).status, 0);
  await until(() => wp.typed() === NOTICE('WP-1451') + NOTICE('WP-1452'));
});

// 안내는 /loop 를 대신하지 않는다 — 안내가 먼저 바로 들어가고, 칸이 쉬게 되면 /loop 가 뒤따른다(안내는 한 번만).
tmuxTest('agentEvents_poke_noticesImmediatelyThenWaitsForIdle', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { retryMax: '20' });
  // 일하는 가짜 칸은 finish() 전에는 입력을 읽지 않는다(tty 에 쌓인다) — 안내가 바로 갔는지는 기록으로 본다.
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY, IDLE);
  const started = Date.now();
  const p = poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION');
  await until(() => log().includes('noticed'));
  assert.ok(Date.now() - started < 1000 + 1000, '기다리지 않고 바로 넣는다');
  await settle(1500);
  assert.equal(log(), 'poke WP noticed WP-1451\n', '일하는 동안에는 /loop 를 넣지 않고 안내도 되풀이하지 않는다');
  assert.equal(existsSync(pokeMark(d, 'WP')), false);
  wp.finish();
  assert.equal((await p).status, 0);
  await until(() => wp.typed().includes(LOOP));
  await settle();
  assert.equal(wp.typed(), `${NOTICE('WP-1451')}${LOOP}\n`);
  assert.equal(log(), 'poke WP noticed WP-1451\npoke WP sent-after-wait\n');
  assert.ok(existsSync(pokeMark(d, 'WP')));
});

// WP-2159: 직전 /loop 30초 뒤(몰아침 창 5초 밖)에 일하는 칸으로 온 알림은 버리지 않는다 — 안내 한 줄 뒤 쉬게 되면 /loop 를 넣는다.
tmuxTest('agentEvents_poke_busyWithinMinuteNoticesThenLoops', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { retryMax: '20' });
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(pokeMark(d, 'WP'), ago(30));
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY, IDLE);
  const p = poke('WP', 'WP-11', 'ISSUE_CHAT_MENTION');
  await until(() => log().includes('poke WP noticed WP-11'));
  await settle(1500);
  assert.equal(log(), 'poke WP noticed WP-11\n', '일하는 동안에는 안내만 가고 debounced 로 끝나지 않는다');
  wp.finish();
  assert.equal((await p).status, 0);
  await until(() => wp.typed().includes(LOOP));
  await settle();
  assert.equal(wp.typed(), `${NOTICE('WP-11')}${LOOP}\n`);
  assert.equal(log(), 'poke WP noticed WP-11\npoke WP sent-after-wait\n');
});

tmuxTest('agentEvents_poke_noticeDebouncedStillSendsLoopWhenIdle', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { retryMax: '20' });
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(noticeMark(d, 'WP-1451'), `${Math.floor(Date.now() / 1000)}\n`);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY, IDLE);
  const p = poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION');
  await settle(1500);
  assert.equal(wp.typed(), '');
  wp.finish();
  assert.equal((await p).status, 0);
  await until(() => wp.typed().includes(LOOP));
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(log(), 'poke WP notice-debounced WP-1451\npoke WP sent-after-wait\n');
});

// 엄격한 모양이 아니면 안내 없이 기존 기다림 동작(busy 기록) 그대로.
tmuxTest('agentEvents_poke_noNoticeForLooseIssueOrKind', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY);
  // 이슈 키·종류가 아예 없거나 공백 든 값도 같다.
  assert.equal((await poke('WP')).status, 0);
  for (const [i, k] of [['WP-1 x', 'ISSUE_CHAT_MENTION'], ['WP-1451', 'a"b'], ['WP', 'ISSUE_CHAT_MENTION'], ['wp-1', 'ISSUE_CHAT_MENTION'], ['WP-abc', 'ISSUE_CHAT_MENTION'], ['-x', 'ISSUE_CHAT_MENTION'], ['WP-1451', 'issue_chat']]) {
    assert.equal((await poke('WP', i, k)).status, 0);
  }
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^poke WP busy$/m);
  assert.doesNotMatch(log(), /notice/);
});

tmuxTest('agentEvents_poke_idlePaneWithIssueGetsLoopNotNotice', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION')).status, 0);
  await until(() => wp.typed().includes('\n'));
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
});

tmuxTest('agentEvents_poke_skipsBusyPane', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  // v2.1 의 일하는 중 표시(도구 실행·훅)와 예전 판의 「esc to interrupt」 — 입력 줄이 비어 있어도 넣지 않는다.
  const busy = {
    WP: screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]),
    HR: screen(['⏺ Bash(sleep 8)', '  ⎿  Running…', '✽ Effecting… (running PreToolUse hooks… 1/2 · 6s · ↓ 14 tokens)'], [P]),
    QA: screen(['✳ Wrangling…'], [P]),
    // 할 일 목록이 길면 스피너 줄이 상자에서 멀다 — 마지막 출력(⏺) 아래 전체를 본다
    DOC: screen(['✻ Effecting… (1m 2s · ↓ 3.1k tokens)', ...Array.from({ length: 12 }, (_, i) => `  ⎿  ☐ 할 일 ${i + 1}`)], [P]),
    OPS: screen(['✶ Thinking… (esc to interrupt)'], ['> ']),
  };
  const fakes = {};
  for (const [k, s] of Object.entries(busy)) fakes[k] = await fakeClaudePane(wrapper, tmux, k, s);
  for (const k of Object.keys(busy)) assert.equal((await poke(k)).status, 0);
  await settle();
  for (const k of Object.keys(busy)) {
    assert.equal(fakes[k].typed(), '', k);
    assert.match(log(), new RegExp(`^poke ${k} busy$`, 'm'));
  }
  // 넣지 않았으면 표시를 남기지 않는다 — 일이 끝난 뒤 온 알림은 바로 깨운다.
  assert.ok(!readdirSync(join(aiDir(), 'state')).some((f) => f.startsWith('poke-')));
});

// 상태 줄(상자 아래)의 셸·에이전트·백그라운드 표시는 쉬는 칸에도 굳어 남는다 — 바쁨 근거가 아니다(WP-1459).
tmuxTest('agentEvents_poke_sendsLoopDespiteBackgroundShellFooter', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const cases = {
    BG: screen(['⏺ started', '✻ Brewed for 9s · done 2:49 PM · 1 shell still running'], [P], '  ⏵⏵ bypass permissions on · 1 shell'),
    BG2: screen(['⏺ started', '✻ Brewed for 9s · done 2:49 PM'], [P], '  ⏵⏵ bypass permissions on · 2 shells'),
    AG: screen(['✻ Baked for 26s · done 2:19 PM'], [P], '  ⏵⏵ bypass permissions on · 2 agents'),
    BT: screen(['✻ Baked for 26s · done 2:19 PM'], [P], '  ⏵⏵ bypass permissions on · 1 background task'),
  };
  const fakes = {};
  for (const [k, s] of Object.entries(cases)) fakes[k] = await fakeClaudePane(wrapper, tmux, k, s);
  for (const k of Object.keys(cases)) {
    assert.equal((await poke(k)).status, 0);
    await until(() => fakes[k].typed().includes('\n'));
    assert.equal(fakes[k].typed(), `${loopFor(k)}\n`, k);
    assert.match(log(), new RegExp(`^poke ${k} sent$`, 'm'));
  }
});

// 긴 글을 쓰는 동안(Claude Code 2.1.3xx)에는 스피너 줄이 없고 상태 줄의 「esc to interrupt」가 유일한 바쁨 표시다 — 넣지 않는다(WP-1459).
tmuxTest('agentEvents_poke_skipsPaneStreamingWithFooterEscOnly', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const footer = '  ⏵⏵ bypass permissions on · 1 shell · esc to interrupt · ↓ to manage';
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['글을 쓰는 중입니다', '이어서 쓰는 글 한 줄'], [P], footer));
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^poke WP busy$/m);
  // 안내가 딸린 poke 는 바쁜 칸 경로 — 안내 한 줄을 넣는다.
  assert.equal((await poke('WP', 'WP-1451', 'ISSUE_CHAT_MENTION')).status, 0);
  await until(() => wp.typed() === NOTICE('WP-1451'));
  assert.match(log(), /^poke WP noticed WP-1451$/m);
  assert.equal(existsSync(pokeMark(d, 'WP')), false);
});

// 지난 출력 블록(● 2.1.3xx)이 위에 있고 지금은 쉬는 칸이면 넣는다 — 위로 훑기가 ● 에서 멈춘다(WP-1459).
tmuxTest('agentEvents_poke_sendsLoopWhenEarlierBulletBlockAboveAndIdle', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['✻ Effecting… (8s · ↓ 81 tokens)', '● 이전 답', '  끝났습니다'], [P], '  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage'));
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed().includes('\n'));
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
});

// 일하는 중 표시가 있어도 사람이 친 글자가 상자에 있으면 typing — 친 글자가 바쁨보다 먼저다(WP-1459).
tmuxTest('agentEvents_poke_typedTextBeatsBusy', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [`${P}사람이 치는 중`]));
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^poke WP typing$/m);
});

tmuxTest('agentEvents_poke_skipsPaneWithTypedTextOrUnknownScreen', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const cases = {
    // 사람이 치는 중 — 흐리지 않은 글자
    WP: screen(['✻ Baked for 26s · done 2:19 PM'], [`${P}사람이 치는 중`]),
    // 여러 줄 입력의 둘째 줄에만 글자가 있다
    HR: screen(['✻ Baked for 26s · done 2:19 PM'], [P, '  둘째 줄']),
    // 흐린 안내문 뒤에 친 글자
    QA: screen([], [`${P}${DIM('Try')} x`]),
    // 친 글자 + 끝의 반전 커서 칸 / 반전 커서가 친 한 글자 위에 있다(뒤에 흐린 안내문이 없다)
    CUR: screen([], [`${P}abc${INV(' ')}`]),
    CUR2: screen([], [`${P}${INV('a')}`]),
    // 입력 상자가 아니라 확인 창(❯ 는 메뉴 고르기) — 모르는 화면은 넣지 않는다
    OPS: ['Quick safety check: Is this a project you trust?', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'].join('\n') + '\nbypass permissions',
  };
  const fakes = {};
  for (const [k, s] of Object.entries(cases)) fakes[k] = await fakeClaudePane(wrapper, tmux, k, s);
  for (const k of Object.keys(cases)) assert.equal((await poke(k)).status, 0);
  await settle();
  for (const k of Object.keys(cases)) assert.equal(fakes[k].typed(), '', k);
  assert.match(log(), /^poke WP typing$/m);
  assert.match(log(), /^poke HR typing$/m);
  assert.match(log(), /^poke QA typing$/m);
  assert.match(log(), /^poke CUR typing$/m);
  assert.match(log(), /^poke CUR2 typing$/m);
  assert.match(log(), /^poke OPS unknown$/m);
});

// 일하는 중에 온 알림을 버리지 않는다 — 키 잠금을 쥔 채 RETRY_SEC 마다 다시 보고 RETRY_MAX 초 안에 쉬게 되면 한 번 넣는다.
tmuxTest('agentEvents_poke_waitsForBusyPaneThenSendsOnce', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t, { retryMax: '20' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]), IDLE);
  const first = poke('WP');
  await settle(1500);
  // 기다리는 동안 같은 키 알림이 또 오면 그냥 끝난다 — 기다리는 쪽이 맡는다.
  const second = await poke('WP');
  assert.equal(second.status, 0);
  assert.equal(log(), '', '기다리는 동안에는 기록하지 않는다');
  assert.equal(wp.typed(), '');
  wp.finish();
  assert.equal((await first).status, 0);
  await until(() => wp.typed().includes('\n'));
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(log(), 'poke WP sent-after-wait\n');
  assert.ok(existsSync(pokeMark(aiDir(), 'WP')));
});

tmuxTest('agentEvents_poke_givesUpOnPaneBusyPastLimit', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t, { retryMax: '2' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]));
  const started = Date.now();
  assert.equal((await poke('WP')).status, 0);
  assert.ok(Date.now() - started >= 2000, '제한 시간까지 다시 본다');
  await settle();
  assert.equal(wp.typed(), '');
  // 마지막 이유 한 줄만 남긴다.
  assert.equal(log(), 'poke WP busy\n');
  assert.ok(!existsSync(pokeMark(aiDir(), 'WP')));
});

// 쉬는 칸으로 봐야 하는 화면 — 빈 입력 줄의 반전 커서가 흐린 안내문 첫 글자 위에 있다, 모델의 마지막 글이 「…」로 끝나거나 도구 표시 글자를 담는다.
tmuxTest('agentEvents_poke_idleDespiteCursorAndEllipsisText', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t);
  const cases = {
    WP: screen(['✻ Baked for 26s · done 2:19 PM'], [`${P}${INV('T')}${DIM('ry "fix lint errors"')}`]),
    HR: screen(['  다음 정기 확인까지 쉽니다…', 'Waiting for review…', '  Running… 이라는 글자는 기록일 뿐', '  1 shell still running 이라는 글', '✻ Baked for 26s · done 2:19 PM'], [P]),
  };
  const fakes = {};
  for (const [k, s] of Object.entries(cases)) fakes[k] = await fakeClaudePane(wrapper, tmux, k, s);
  for (const k of Object.keys(cases)) assert.equal((await poke(k)).status, 0);
  await until(() => Object.values(fakes).every((f) => f.typed().includes('\n')));
  assert.equal(fakes.WP.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke HR sent$/m);
});

// 막 뜬 칸(open·start 가 띄우거나 다시 띄움)은 첫 /loop 가 아직 제출되지 않았을 수 있다 — 넣지 않고 기다린다.
tmuxTest('agentEvents_poke_skipsFreshPaneAndOpeningKey', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { freshSec: '60' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.equal(log(), 'poke WP starting\n');
  // 그 키를 open 이 여는 중(잠금)이어도 기다린다.
  const hr = await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  const lock = join(d, 'state', 'open-HR.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), String(process.pid));
  const env = { GW_TMUX: wrapper, GW_POKE_RETRY_SEC: '1', GW_POKE_RETRY_MAX: '20', GW_POKE_FRESH_SEC: '0' };
  const waiting = runAsync('agent-events', ['poke', d, 'HR'], env);
  await settle(1500);
  assert.equal(hr.typed(), '');
  rmSync(lock, { recursive: true });
  assert.equal((await waiting).status, 0);
  await until(() => hr.typed().includes('\n'));
  assert.match(log(), /^poke HR sent-after-wait$/m);
});

// WP-2159 — 몰아침 창(5초) 밖이면 칸 상태로 정한다: 빠른 회차가 이미 끝나 idle 이면 새 알림에 /loop 를 다시 넣는다.
tmuxTest('agentEvents_poke_sendsAgainAfterQuickTurnEnded', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  // 회차가 30초 전에 시작해 금방 끝난 것 — 칸은 그대로 idle.
  writeFileSync(pokeMark(d, 'WP'), ago(30));
  assert.equal((await poke('WP', 'WP-11', 'ASSIGNED')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n${LOOP}\n`);
  assert.equal(log().split('\n').filter((l) => l === 'poke WP sent').length, 2, log());
  assert.doesNotMatch(log(), /debounced/);
  assert.doesNotMatch(log(), /noticed/);
});

// WP-2159 리뷰 후속 — 직전 /loop 뒤 GW_POKE_CONFIRM_SEC(기본 60초) 안이고 대화 영역이 넣은 때와 같으면(아직 /loop 를 그리지 않음)
// idle 로 읽혀도 두 번째 /loop 를 넣지 않고 기다린다. 지문이 달라졌거나(회차가 돌고 끝남) 확인 창이 지났으면 넣는다.
tmuxTest('agentEvents_poke_waitsWhileScreenUnchangedSinceLoop', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { retryMax: '2' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  const sentPrint = markPrint(d, 'WP');
  assert.ok(sentPrint, '넣기 전 지문을 적는다');
  // 30초 전에 넣었고 화면은 그대로 — 창 밖이지만 아직 그 회차가 그리지 않은 것.
  writeFileSync(pokeMark(d, 'WP'), ago(30, sentPrint));
  assert.equal((await poke('WP', 'WP-11', 'ASSIGNED')).status, 0);
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP pending$/m);
  // 지문이 다르면(회차가 화면을 바꾸고 끝남) 넣는다.
  writeFileSync(pokeMark(d, 'WP'), ago(30, '1-1'));
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n${LOOP}\n`);
  // 확인 창(60초)이 지났으면 지문이 같아도 넣는다.
  const again = markPrint(d, 'WP');
  writeFileSync(pokeMark(d, 'WP'), ago(90, again));
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n${LOOP}\n${LOOP}\n`);
});

// WP-2159 리뷰 후속 — 확인 창은 기다린 시간도 센다: 화면이 그대로라 처음엔 pending 이어도 기다리다 확인 창을 넘기면 넣는다.
tmuxTest('agentEvents_poke_pendingEndsWhenConfirmWindowPassesWhileWaiting', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { retryMax: '20', env: { GW_POKE_BURST_SEC: '0', GW_POKE_CONFIRM_SEC: '3' } });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  const sentPrint = markPrint(d, 'WP');
  // 1초 전에 넣음 — 몰아침 창 0초(바로 창 밖)·확인 창 3초로 두어, 기다리는 동안 확인 창이 지나는 것을 본다.
  writeFileSync(pokeMark(d, 'WP'), ago(1, sentPrint));
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n${LOOP}\n`);
  assert.match(log(), /^poke WP sent-after-wait$/m);
});

// WP-2159 리뷰 후속 — 시계가 뒤로 가 표시가 미래 시각이면(나이 음수) 창 안으로 읽지 않는다.
tmuxTest('agentEvents_poke_futureMarkIsNotDebounced', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  writeFileSync(pokeMark(d, 'WP'), ago(-100));
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
});

// WP-2159 — 옛 형식(빈 파일·숫자 아닌 내용) 표시는 시각을 못 읽으니 디바운스하지 않는다.
tmuxTest('agentEvents_poke_legacyEmptyMarkIsNotDebounced', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const hr = await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  writeFileSync(pokeMark(d, 'WP'), '');
  writeFileSync(pokeMark(d, 'HR'), 'x\n');
  assert.equal((await poke('WP')).status, 0);
  assert.equal((await poke('HR')).status, 0);
  await until(() => wp.typed().includes('\n') && hr.typed().includes('\n'));
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(hr.typed(), `${LOOP.replace('work-loop WP', 'work-loop HR')}\n`);
  assert.match(log(), /^poke WP sent$/m);
  assert.match(log(), /^poke HR sent$/m);
});

// WP-2159 — GW_POKE_BURST_SEC 가 숫자가 아니면 기본 5초로 돌아간다.
tmuxTest('agentEvents_poke_burstSecNonNumericFallsBackToFive', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { env: { GW_POKE_BURST_SEC: 'abc' } });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  // 실제 두 poke 사이 시간에 기대지 않게 표시를 1초 전으로 둔다 — 5초 창 안이라 버려져야 한다(WP-2159 리뷰 후속).
  writeFileSync(pokeMark(d, 'WP'), ago(1));
  assert.equal((await poke('WP')).status, 0);
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
  assert.match(log(), /^poke WP debounced$/m);
});

tmuxTest('agentEvents_poke_debouncesRepeatedWakes', async (t) => {
  // 몰아침 창을 넉넉히(60초) — 느린 CI 에서 poke 사이가 기본 5초를 넘어 깜빡 실패하지 않게(WP-2159).
  const { wrapper, tmux, log, poke } = pokeSetup(t, { env: { GW_POKE_BURST_SEC: '60' } });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  // 한꺼번에 여럿, 그 뒤 또 하나 — 칸에는 한 번만 들어간다.
  await Promise.all([poke('WP'), poke('WP'), poke('WP')]);
  await poke('WP');
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(log().split('\n').filter((l) => l === 'poke WP sent').length, 1, log());
  assert.match(log(), /^poke WP debounced$/m);
  assert.equal(readdirSync(join(aiDir(), 'state')).filter((f) => f.endsWith('.lock')).length, 0);
});

tmuxTest('agentEvents_poke_allKeysForReconnect', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const hr = await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  // 감시 창(events)·키 없는 창(예전 구성의 프로젝트 창 — 창 이름이 키처럼 보여도)은 칸이 아니다 — 건드리지도 기록하지도 않는다.
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'events', 'sleep', '60');
  const oldTyped = join(home, 'typed-OLD');
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'OLD', 'sh', '-c', 'printf "%s" "$1"; exec cat > "$2"', 'sh', IDLE, oldTyped);
  assert.equal((await poke('-')).status, 0);
  await until(() => wp.typed().includes('\n') && hr.typed().includes('\n'));
  await settle();
  assert.equal(existsSync(oldTyped) ? readFileSync(oldTyped, 'utf8') : '', '');
  assert.ok(!log().includes('poke OLD'), log());
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(hr.typed(), `${loopFor('HR')}\n`);
  assert.match(log(), /^poke WP sent$/m);
  assert.match(log(), /^poke HR sent$/m);
  // 칸이 없는 키는 아무것도 넣지 않는다(칸 열기는 open 이 맡는다).
  assert.equal((await poke('QA')).status, 0);
  assert.match(log(), /^poke QA no-pane$/m);
  assert.equal(run('agent-events', ['poke', d, 'bad key']).status, 2);
});

// 서버가 불안정하면 「wake - reconnect」가 1~2분마다 온다 — 그때마다 모든 칸에 /loop 를 넣지 않고 다시 붙음 깨우기는 간격(기본 600초)에 한 번만.
// 키 알림(poke WP)은 이 간격에 막히지 않는다(키마다 몰아침 창만 — WP-2159).
tmuxTest('agentEvents_poke_reconnectWakesOncePerInterval', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const hr = await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  assert.equal((await poke('-')).status, 0);
  await until(() => wp.typed().includes('\n') && hr.typed().includes('\n'));
  // 키마다 /loop 표시를 지워 「한참 지난 뒤 또 다시 붙음」을 흉내 낸다 — 다시 붙음 간격에만 걸려야 한다(WP-2159).
  rmSync(pokeMark(d, 'WP'), { force: true });
  rmSync(pokeMark(d, 'HR'), { force: true });
  assert.equal((await poke('-')).status, 0);
  assert.equal((await poke('-')).status, 0);
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
  assert.equal(hr.typed(), `${loopFor('HR')}\n`);
  assert.match(log(), /^poke - debounced$/m);
  // 키 알림은 그대로 깨운다.
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n${LOOP}\n`);
  assert.equal(hr.typed(), `${loopFor('HR')}\n`);
});

tmuxTest('agentEvents_poke_ignoresNonClaudeRunner', async (t) => {
  const { wrapper, tmux, log, poke } = pokeSetup(t, { cli: 'genia' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  assert.equal((await poke('WP')).status, 0);
  assert.equal((await poke('-')).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(!log().includes('sent'), log());
});

// ---------------------------------------------------------------- agent-events poke — /loop 전에 비우기 (WP-1714)
// 비우기 표시가 있고 스위치가 on 이면 /loop 앞에 /clear 를 넣는다. 가짜 칸은 화면이 안 바뀌어도(지문 그대로) /loop 는 넣어야 한다 — 깨어남을 잃지 않는다.
const clearPokeEnv = { GW_CLEAR_WAIT_SEC: '2', GW_CLEAR_MIN_AGE_SEC: '20' };

tmuxTest('agentEvents_poke_clearsBeforeLoopWhenMarked', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { env: clearPokeEnv });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  clearMark(d, 'WP', 60);
  const r = await poke('WP');
  assert.equal(r.status, 0, r.stderr);
  await until(() => wp.typed() === `/clear\n${LOOP}\n`);
  assert.match(log(), /^clear WP sent$[\s\S]*^poke WP sent/m);
});

// 스위치 파일이 없으면 on(WP-2338) — 새로 만든·옮긴 칸도 따로 켜지 않아도 /loop 앞에 /clear 를 넣는다.
tmuxTest('agentEvents_poke_clearsBeforeLoopWhenSwitchFileMissing', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { env: clearPokeEnv });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMark(d, 'WP', 60); // clearMode 를 쓰지 않는다 = 스위치 파일 없음
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `/clear\n${LOOP}\n`);
  assert.match(log(), /^clear WP sent$/m);
});

tmuxTest('agentEvents_poke_unmarkedPaneOnlyGetsLoop', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { env: clearPokeEnv });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.ok(!log().includes('clear WP'), log());
});

tmuxTest('agentEvents_poke_shadowDoesNotClear', async (t) => {
  const { wrapper, tmux, d, log, poke } = pokeSetup(t, { env: clearPokeEnv });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'shadow');
  clearMark(d, 'WP', 60);
  assert.equal((await poke('WP')).status, 0);
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.match(log(), /^clear WP would$/m);
});

// ---------------------------------------------------------------- agent-events sweep — 오래 쉬는 칸 안전장치 (WP-1427)
// 알림이 없어도 칸이 1시간 넘게 쉬면 poke 경로로 /loop 를 넣는다. 일하는 칸·입력 중인 칸은 건드리지 않고, 같은 칸에 1시간에 한 번만 넣는다.
const sweepEnv = (wrapper) => ({ GW_TMUX: wrapper, GW_POKE_FRESH_SEC: '0', GW_POKE_RETRY_MAX: '0', GW_IDLE_POKE_SECS: '3600' });
const idleMark = (d, key) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  return join(d, 'state', `idle-${key}`);
};
// 안내 기록(notice-<이슈 키>)·/loop 표시(poke-<키>)의 파일 — idleMark 처럼 state 폴더를 만들어 두고 경로를 낸다.
const noticeMark = (d, issue) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  return join(d, 'state', `notice-${issue}`);
};
const pokeMark = (d, key) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  return join(d, 'state', `poke-${key}`);
};
/** 표시 한 줄 — secs 초 전(음수면 미래) 시각과, 주면 넣기 전 대화 영역 지문(WP-2159 리뷰 후속). */
const ago = (secs, print) => `${Math.floor(Date.now() / 1000) - secs}${print ? ` ${print}` : ''}\n`;
/** poke 표시에 적힌 넣기 전 대화 영역 지문(WP-2159 리뷰 후속). */
const markPrint = (d, key) => readFileSync(pokeMark(d, key), 'utf8').trim().split(' ')[1];
/** 기록(「시각 지문」)의 지문은 그대로 두고 시각만 secs 초 앞으로 당긴 줄 — 같은 화면을 그만큼 오래 본 것처럼. */
const backdate = (d, key, secs) => `${Math.floor(Date.now() / 1000) - secs} ${readFileSync(idleMark(d, key), 'utf8').trim().split(' ')[1]}\n`;

// ---- WP-2330 하트비트와 넘기기(handoff) — 감시 창이 살아 있을 때만 쉬는 칸의 다음 확인을 넘겨받는다.
/** handoff 시험 공용 — 한 시간 안의 ISO 시각(최대 지금+3600초로 자르지 않게). */
const soonIso = () => new Date(Math.floor(Date.now() / 1000) * 1000 + 1800 * 1000).toISOString();
const handoffSetup = async (t, beatAgo) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  const sd = join(d, 'state');
  mkdirSync(sd, { recursive: true });
  const env = { GW_TMUX: wrapper };
  // 넘기기는 sweep-served(sweep 이 칸 목록을 읽은 때)의 나이로 정한다 — sweep-beat 는 지킴이 전용.
  if (beatAgo !== undefined) writeFileSync(join(sd, 'sweep-served'), `${Math.floor(Date.now() / 1000) - beatAgo}\n`);
  return { wrapper, tmux, d, sd, env };
};

tmuxTest('handoff: 감시 창이 있고 beat 가 새것이면 handed 와 wake-next', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  // 한 시간 안의 시각이어야 자르지 않는다(최대 지금+3600초).
  const soon = soonIso();
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soon], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(readFileSync(join(sd, 'wake-next-WP'), 'utf8').trim(), String(Date.parse(soon) / 1000));
});

tmuxTest('handoff: 이 회차를 연 /loop 표시(loop)는 낡은 것이라 지우고 넘긴다(WP-2720·WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec()} loop\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
  assert.ok(existsSync(join(sd, 'wake-next-WP')));
});

tmuxTest('handoff: 유예보다 오래된 사람 글 표시는 지우고 넘긴다(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec() - 200} human\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
  assert.ok(existsSync(join(sd, 'wake-next-WP')));
});

tmuxTest('handoff: 직전에 들어온 사람 글 표시는 지우지 않고 schedule input(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec() - 5} human\n`);
  writeFileSync(join(sd, 'wake-next-WP'), '123\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule input']);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
});

tmuxTest('handoff: 직전에 들어온 안내(notice) 표시도 schedule input(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec()} notice\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule input']);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
});

tmuxTest('handoff: 이 회차를 연 입력(open) 표시는 회차가 유예 안에 끝나도 낡은 것이라 지우고 넘긴다(WP-2741 리뷰 후속)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec() - 5} human open\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(r.stderr, '');
  assert.equal(existsSync(join(sd, 'input-WP')), false);
  assert.ok(existsSync(join(sd, 'wake-next-WP')));
});

tmuxTest('handoff: 앞자리 0 인 깨진 표시도 시각으로 읽어 낡으면 넘긴다(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), '0899 human\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
});

tmuxTest('handoff: 종류 없는 옛 표시는 시각으로 가른다(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), `${nowSec()}\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule input']);
  writeFileSync(join(sd, 'input-WP'), `${nowSec() - 200}\n`);
  const r2 = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r2.status, r2.stdout.trim()], [0, 'handed']);
});

tmuxTest('handoff: 깨진 표시는 지우고 넘긴다(WP-2741)', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  writeFileSync(join(sd, 'input-WP'), 'garbage\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  assert.equal(existsSync(join(sd, 'input-WP')), false);
});

tmuxTest('handoff: seen 이 잠금을 잡아 wake-next 를 지운 직전 사람 입력도 표시로 남아 넘기지 않는다(WP-2741 코드 리뷰)', async (t) => {
  // 잠금이 비어 seen 이 바로 잡는 흔한 경우 — 표시를 지우면 handoff 가 새 입력을 모르고 넘겨 일하는 칸이 IDLE 로 덮인다.
  const { d, sd, env } = await handoffSetup(t, 0);
  const seen = run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP' } });
  assert.equal(seen.status, 0);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule input']);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
});

tmuxTest('handoff: 키 잠금을 다른 쪽이 쥐면 오래 기다리지 않고 넘기지 않는다 — schedule lock(WP-2741)', async (t) => {
  // 잠금 없이 판정하면 보기와 지우기 사이에 seen 이 남긴 새 표시를 지울 수 있다(코드 리뷰) — 넘기지 않고 표시도 건드리지 않는다.
  const { d, sd, env } = await handoffSetup(t, 0);
  mkdirSync(join(sd, 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(sd, 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — poke 가 칸을 기다리는 중
  writeFileSync(join(sd, 'input-WP'), `${nowSec()} loop\n`);
  writeFileSync(join(sd, 'wake-next-WP'), '123\n');
  const t0 = Date.now();
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], { ...env, GW_HANDOFF_LOCK_TRIES: '2' });
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule lock']);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
  assert.ok(existsSync(join(sd, 'input-WP')), '잠금 없이는 표시를 지우지 않는다');
  // 기본 대기(3초)보다 짧으면 GW_HANDOFF_LOCK_TRIES 가 먹은 것이다 — ensure·tmux 기동이 붙어 부하에서 느려도 흔들리지 않게 여유를 둔다(최종 리뷰).
  assert.ok(Date.now() - t0 < 2800);
});

tmuxTest('handoff: sweep-served 가 낡았으면(기본 기준 max(600, 2×300+60)=660 초과) schedule beat, wake-next 지움', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 700);
  writeFileSync(join(sd, 'wake-next-WP'), '123\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2026-12-04T10:00:00Z'], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule beat']);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
});

test('handoff: tmux 가 없으면 schedule no-tmux', async () => {
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2026-12-04T10:00:00Z'], { GW_TMUX: '/nonexistent/tmux' });
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule no-tmux']);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), false);
});

tmuxTest('handoff: ISO 를 못 읽으면 schedule time', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', 'not-a-time'], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule time']);
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
});

test('handoff: 키 모양이 틀리면 usage 종료 2', async () => {
  const d = aiDir();
  const r = await runAsync('agent-events', ['handoff', d, 'bad key', '2026-12-04T10:00:00Z'], { GW_TMUX: '/nonexistent/tmux' });
  assert.equal(r.status, 2);
});

test('sweep: cli 가 claude 가 아니어도 sweep-loop 한 바퀴 뒤 beat 가 생긴다', async (t) => {
  const d = aiDir();
  run('agent-home', [d, 'set', 'cli', 'genia']);
  const beat = join(d, 'state', 'sweep-beat');
  const p = spawn(join(scripts, 'agent-events'), ['sweep-loop', d], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, GW_IDLE_SWEEP_SEC: '1', GW_TMUX: 'false-tmux-none' }, stdio: 'ignore' });
  t.after(() => p.kill());
  await until(() => existsSync(beat));
  assert.match(readFileSync(beat, 'utf8'), /^\d+\n$/);
});

// ---- WP-2330 sweep-guard 와 감시 창 되살리기(revive·tmux 훅)
/** 느린 조건(초 단위 주기)을 기다린다 — until 은 3초뿐이다. */
const untilSlow = async (cond, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end && !cond(); ) await new Promise((r) => setTimeout(r, 100));
  assert.ok(cond());
};
const sweepLoopPids = (d) => spawnSync('pgrep', ['-f', `agent-events sweep-loop ${d}`], { encoding: 'utf8' }).stdout.trim();
const startGuard = (t, d, env) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  const p = spawn(join(scripts, 'agent-events'), ['sweep-guard', d], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, GW_TMUX: 'false-tmux-none', GW_IDLE_SWEEP_SEC: '100', ...env },
    stdio: 'ignore',
  });
  t.after(() => {
    p.kill('SIGTERM');
    for (const pid of sweepLoopPids(d).split('\n').filter(Boolean)) spawnSync('kill', ['-KILL', pid]);
  });
  return p;
};

test('sweep-guard: sweep-loop 를 죽이면 다시 띄우고 sweep revived dead', async (t) => {
  const d = aiDir();
  startGuard(t, d, { GW_SWEEP_GUARD_SEC: '1' });
  await untilSlow(() => sweepLoopPids(d) !== '');
  const first = sweepLoopPids(d);
  spawnSync('kill', ['-KILL', first]);
  await untilSlow(() => sweepLoopPids(d) !== '' && sweepLoopPids(d) !== first);
  assert.match(readFileSync(join(d, 'state', 'events.log'), 'utf8'), /^sweep revived dead$/m);
});

test('sweep-guard: beat 가 낡으면(STOP) 끝내고 다시 띄운다', async (t) => {
  const d = aiDir();
  // 낡음 기준 = max(STALE, 2×IDLE+여유) — 짧게 보려면 IDLE·여유도 줄인다.
  startGuard(t, d, { GW_SWEEP_GUARD_SEC: '1', GW_SWEEP_STALE_SEC: '2', GW_IDLE_SWEEP_SEC: '1', GW_SWEEP_MARGIN_SEC: '0' });
  await untilSlow(() => sweepLoopPids(d) !== '');
  const first = sweepLoopPids(d);
  spawnSync('kill', ['-STOP', first]);
  await untilSlow(() => sweepLoopPids(d) !== '' && sweepLoopPids(d) !== first, 20000);
  assert.match(readFileSync(join(d, 'state', 'events.log'), 'utf8'), /^sweep revived stale$/m);
  assert.notEqual(spawnSync('kill', ['-0', first]).status, 0, '낡은 loop 는 남지 않는다');
});

test('revive: 30초 안에 두 번 불러도 ensure 는 GW_REVIVE_GAP_SEC 만큼 띄어 한다', async () => {
  const d = aiDir();
  const env = { GW_TMUX: '/nonexistent/tmux', GW_REVIVE_GAP_SEC: '2' };
  await runAsync('agent-events', ['revive', d], env);
  const t0 = Date.now();
  await runAsync('agent-events', ['revive', d], env);
  assert.ok(Date.now() - t0 >= 900, // 초 단위 시각이라 첫 기록과 두 번째 사이에 초가 넘어갔으면 쉬는 시간이 1초로 줄 수 있다.
     `두 번째가 ${Date.now() - t0}ms 만에 끝났다`);
  assert.equal(readFileSync(join(d, 'state', 'events.log'), 'utf8').match(/^revive no-tmux$/gm).length, 2);
});

tmuxTest('ensure: 세션 훅 pane-died[77]·window-unlinked[77] 에 revive 를 건다', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  const [ev] = eventWindows(tmux);
  assert.match(tmux('show-hooks', '-w', '-t', ev.id), /pane-died\[77\].*agent-events' revive/);
  assert.match(tmux('show-hooks', '-t', '=kodi:'), /window-unlinked\[77\].*agent-events' revive/);
});

tmuxTest('감시 창을 kill-window 하면 곧 다시 뜬다', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  tmux('new-window', '-d', '-t', '=kodi:', '-n', 'other', 'cat'); // 세션이 사라지지 않게 다른 창을 둔다.
  tmux('kill-window', '-t', '=kodi:events');
  await untilSlow(() => eventWindows(tmux).length === 1 && !eventWindows(tmux)[0].dead);
  // revive 가 창을 만든 뒤에야 결과 줄을 쓰므로 줄이 생길 때까지 기다린다.
  const logText = () => (existsSync(join(d, 'state', 'events.log')) ? readFileSync(join(d, 'state', 'events.log'), 'utf8') : '');
  await untilSlow(() => /^revive started$/m.test(logText()));
});

// 오래된 안내 기록(notice-<이슈 키>, WP-1459)은 sweep 이 지운다 — GW_NOTICE_SEC(기본 300초)가 지난 것만, 새 것은 둔다.
test('agentEvents_sweep_removesStaleNoticeMarks', async () => {
  const d = aiDir();
  run('agent-home', [d, 'set', 'cli', 'claude']);
  const sd = join(d, 'state');
  mkdirSync(sd, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(noticeMark(d, 'WP-1'), `${now - 1000}\n`);
  writeFileSync(noticeMark(d, 'WP-2'), `${now}\n`);
  assert.equal((await runAsync('agent-events', ['sweep', d], { GW_TMUX: 'false-tmux-none' })).status, 0);
  assert.equal(existsSync(noticeMark(d, 'WP-1')), false);
  assert.equal(existsSync(noticeMark(d, 'WP-2')), true);
});

tmuxTest('agentEvents_sweep_pokesPaneIdleOverAnHourOnlyOnce', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const sweep = () => runAsync('agent-events', ['sweep', d], sweepEnv(wrapper));
  // 기록이 없으면(감시 창이 막 살아났다) 지금부터 센다 — 넣지 않는다.
  assert.equal((await sweep()).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(idleMark(d, 'WP')));
  // 1시간 안이면 아직 넣지 않는다.
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3000));
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
  // 1시간이 넘으면 넣는다.
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3700));
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
  // 시각이 지금으로 고쳐져 곧바로 다시 부르면 넣지 않는다 — 1시간에 한 번.
  await sweep();
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`);
});

// 상태 줄에 굳은 「· 1 shell」이 남은 쉬는 칸도 1시간 뒤 sweep 이 깨운다(WP-1459).
tmuxTest('agentEvents_sweep_pokesIdlePaneWithStaleShellFooter', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', screen(['✻ Baked for 26s · done 2:19 PM'], [`${P}${DIM('Try "fix lint errors"')}`], '  ⏵⏵ bypass permissions on · 1 shell'));
  const sweep = () => runAsync('agent-events', ['sweep', d], sweepEnv(wrapper));
  assert.equal((await sweep()).status, 0);
  assert.ok(existsSync(idleMark(d, 'WP')));
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3700));
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
});

// 5분 표본만 보면 잠깐 일하고 다시 쉰 칸도 늘 idle 로 찍힌다 — 화면 지문이 바뀌었으면(그 사이 출력함) 시간을 다시 센다.
tmuxTest('agentEvents_sweep_restartsCountWhenScreenChanged', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const later = screen(['⏺ 확인했습니다', '✻ Baked for 3s · done 2:49 PM'], [`${P}${DIM('Try "fix lint errors"')}`]);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE, later);
  const sweep = () => runAsync('agent-events', ['sweep', d], sweepEnv(wrapper));
  await sweep();
  const first = readFileSync(idleMark(d, 'WP'), 'utf8').trim().split(' ');
  assert.equal(first.length, 2, '기록은 「시각 지문」');
  // 같은 화면을 오래전부터 본 것처럼 만들고, 그 사이 칸이 일하고 다시 쉬어 화면이 바뀌었다.
  writeFileSync(idleMark(d, 'WP'), `${Math.floor(Date.now() / 1000) - 7200} ${first[1]}\n`);
  wp.finish();
  const id = panes(tmux, 'kodi').find((p) => p.key === 'WP').id;
  await until(() => tmux('capture-pane', '-p', '-t', id).includes('확인했습니다'));
  await sweep();
  await settle();
  // 넣지 않고 지금부터 다시 센다(지문도 새 화면 것으로).
  assert.equal(wp.typed(), '');
  assert.ok(!log().includes('sent'), log());
  const [since, print] = readFileSync(idleMark(d, 'WP'), 'utf8').trim().split(' ');
  assert.ok(Math.floor(Date.now() / 1000) - Number(since) < 60, since);
  assert.notEqual(print, first[1]);
});

// 지문은 대화 영역(입력 상자 위)만 본다 — 아래 상태 줄(남은 시간·ctx%·모델 이름)만 바뀌면 다시 세지 않고 1시간이 넘으면 넣는다.
tmuxTest('agentEvents_sweep_ignoresFooterChanges', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const box = [`${P}${DIM('Try "fix lint errors"')}`];
  const before = screen(['✻ Baked for 26s · done 2:19 PM'], box, '  ⏵⏵ bypass permissions on · ctx 41% · Opus');
  const after = screen(['✻ Baked for 26s · done 2:19 PM'], box, '  ⏵⏵ bypass permissions on · ctx 42% · resets in 3h · Opus');
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', before, after);
  const sweep = () => runAsync('agent-events', ['sweep', d], sweepEnv(wrapper));
  await sweep();
  const first = readFileSync(idleMark(d, 'WP'), 'utf8').trim().split(' ');
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3700));
  wp.finish();
  const id = panes(tmux, 'kodi').find((p) => p.key === 'WP').id;
  await until(() => tmux('capture-pane', '-p', '-t', id).includes('resets in'));
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.match(log(), /^poke WP sent$/m);
  assert.ok(first[1], '지문이 비어 있지 않다');
});

// 감시 창이 (오래) 죽었다 살아나면 지난 idle 기록을 모두 지운다. 끝날 때는 sweep-loop 와 그 쉬는 sleep 까지 남기지 않는다.
test('agentEvents_run_clearsIdleMarksAndLeavesNoSweepOrphans', async () => {
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'idle-WP'), ago(99999));
  writeFileSync(join(d, 'state', 'idle-HR'), ago(99999));
  const loops = () => spawnSync('pgrep', ['-f', `agent-events sweep-loop ${d}`], { encoding: 'utf8' }).stdout.trim();
  const naps = () => spawnSync('pgrep', ['-fx', 'sleep 4243'], { encoding: 'utf8' }).stdout.trim();
  // AI 키가 없어 gw-events 는 곧 끝나고 run 은 5분 쉰다 — 그사이 sweep-loop 가 떠 있어야 한다.
  const { orphans } = await runAgentEvents(['run', d], { GW_IDLE_SWEEP_SEC: '4243', GW_TMUX: '/nonexistent-tmux' }, {
    done: () => !existsSync(join(d, 'state', 'idle-WP')) && !existsSync(join(d, 'state', 'idle-HR')) && loops() !== '' && naps() !== '',
    deadlineMs: 10000,
  });
  assert.ok(!existsSync(join(d, 'state', 'idle-WP')));
  assert.ok(!existsSync(join(d, 'state', 'idle-HR')));
  assert.equal(orphans, '');
  await until(() => loops() === '' && naps() === '');
});

// 이제 없는 칸의 기록은 sweep 이 지운다.
tmuxTest('agentEvents_sweep_removesMarksOfGonePanes', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  writeFileSync(idleMark(d, 'OLD'), ago(7200));
  await runAsync('agent-events', ['sweep', d], sweepEnv(wrapper));
  assert.ok(!existsSync(idleMark(d, 'OLD')));
  assert.ok(existsSync(join(d, 'state', 'idle-WP')));
});

tmuxTest('agentEvents_sweep_leavesBusyAndTypingPanesAlone', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const cases = {
    WP: screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]),
    HR: screen(['✻ Baked for 26s · done 2:19 PM'], [`${P}지금 치는 중`]),
    QA: 'not a claude screen',
  };
  const fakes = {};
  for (const [k, text] of Object.entries(cases)) {
    fakes[k] = await fakeClaudePane(wrapper, tmux, k, text.includes('─') ? text : `${text}\nbypass permissions`);
    writeFileSync(idleMark(d, k), ago(7200));
  }
  assert.equal((await runAsync('agent-events', ['sweep', d], sweepEnv(wrapper))).status, 0);
  await settle();
  for (const k of Object.keys(cases)) {
    assert.equal(fakes[k].typed(), '', k);
    // 쉬는 칸이 아니면 센 시간을 버린다 — 다시 쉬게 되면 그때부터 1시간을 센다.
    assert.ok(!existsSync(idleMark(d, k)), k);
  }
  assert.ok(!log().includes('sent'), log());
});

tmuxTest('agentEvents_sweep_ignoresNonClaudeRunner', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t, { cli: 'genia' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  writeFileSync(idleMark(d, 'WP'), ago(7200));
  assert.equal((await runAsync('agent-events', ['sweep', d], sweepEnv(wrapper))).status, 0);
  await settle();
  assert.equal(wp.typed(), '');
});

// ---------------------------------------------------------------- agent-events sweep — 쉬는 칸 비우기 (WP-1714)
// work-loop 이 남긴 「비워도 됨」 표시(clear-ok-<키>)가 있고 칸이 쉬고 사람이 최근 말을 걸지 않았을 때만 /clear 를 넣는다. 놓치면 실패이므로 의심되면 넣지 않는다.
const clearMark = (d, key, secs) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', `clear-ok-${key}`), `${Math.floor(Date.now() / 1000) - secs} idle\n`);
};
const clearMode = (d, mode) => {
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'clear-mode'), `${mode}\n`);
};
const clearEnv = (wrapper, extra = {}) => ({ ...sweepEnv(wrapper), GW_CLEAR_MIN_AGE_SEC: '20', GW_CLEAR_HUMAN_HOLD_SEC: '7200', ...extra });
const clearOk = (d, key) => join(d, 'state', `clear-ok-${key}`);

tmuxTest('agentEvents_sweep_clearsIdlePaneWithOldMarkWhenOn', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  clearMark(d, 'WP', 60);
  assert.equal((await runAsync('agent-events', ['sweep', d], clearEnv(wrapper))).status, 0);
  await until(() => wp.typed() === '/clear\n');
  assert.ok(!existsSync(clearOk(d, 'WP')));
  assert.match(log(), /^clear WP sent$/m);
  // 비운 칸의 1시간 기록은 지금부터 다시 센다(빈 지문).
  assert.match(readFileSync(idleMark(d, 'WP'), 'utf8'), /^\d+ \n$/);
});

tmuxTest('agentEvents_sweep_shadowLogsWouldOnceAndTypesNothing', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'shadow');
  clearMark(d, 'WP', 60);
  const sweep = () => runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await sweep();
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
  assert.equal((log().match(/^clear WP would$/gm) || []).length, 1, log());
  assert.ok(!existsSync(clearOk(d, 'WP')));
});

// 스위치 파일이 없으면 on(WP-2338).
tmuxTest('agentEvents_sweep_clearsIdlePaneWhenSwitchFileMissing', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMark(d, 'WP', 60); // clearMode 를 쓰지 않는다 = 스위치 파일 없음
  assert.equal((await runAsync('agent-events', ['sweep', d], clearEnv(wrapper))).status, 0);
  await until(() => wp.typed() === '/clear\n');
  assert.ok(!existsSync(clearOk(d, 'WP')));
  assert.match(log(), /^clear WP sent$/m);
});

// 기본이 on 이어도 사람이 최근 말을 건 칸은 비우지 않는다.
tmuxTest('agentEvents_sweep_missingSwitchStillHonorsHumanHold', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMark(d, 'WP', 60);
  writeFileSync(join(d, 'state', 'human-WP'), ago(3600));
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^clear WP skipped-human$/m);
});

// 파일이 있는데 값이 비었거나 모르는 값이면 의도를 모르므로 shadow(넣지 않고 로그만).
for (const [label, value] of [['empty', ''], ['unknown', 'onn']]) {
  tmuxTest(`agentEvents_sweep_emptyOrUnknownModeStaysShadow_${label}`, async (t) => {
    const { wrapper, tmux, d, log } = pokeSetup(t);
    const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
    clearMode(d, value);
    clearMark(d, 'WP', 60);
    await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
    await settle();
    assert.equal(wp.typed(), '');
    assert.match(log(), /^clear WP would$/m);
  });
}

tmuxTest('agentEvents_sweep_offDropsMarkSilently', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'off');
  clearMark(d, 'WP', 60);
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(!existsSync(clearOk(d, 'WP')));
  assert.ok(!/^clear /m.test(log()), log());
});

tmuxTest('agentEvents_sweep_keepsMarkWhenPokeStampIsFresh', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  clearMark(d, 'WP', 60);
  // 같은 키 poke 가 방금 /loop 를 넣었다 — 비우면 /loop 와 섞이므로 넣지 않고 표시도 둔다.
  writeFileSync(join(d, 'state', 'poke-WP'), '');
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(clearOk(d, 'WP')));
});

tmuxTest('agentEvents_sweep_keepsFreshMark', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  clearMark(d, 'WP', 5);
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(clearOk(d, 'WP')));
});

tmuxTest('agentEvents_sweep_skipsWhenHumanSpokeRecently', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  const sweep = () => runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  // 표시보다 오래된 사람 글(부르기 도중 친 글)도 막는다.
  clearMark(d, 'WP', 60);
  writeFileSync(join(d, 'state', 'human-WP'), ago(3600));
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(!existsSync(clearOk(d, 'WP')));
  assert.match(log(), /^clear WP skipped-human$/m);
  // 키를 못 찾은 사람 글(human-all)도 같다.
  rmSync(join(d, 'state', 'human-WP'));
  clearMark(d, 'WP', 60);
  writeFileSync(join(d, 'state', 'human-all'), ago(10));
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(!existsSync(clearOk(d, 'WP')));
  assert.equal((log().match(/^clear WP skipped-human$/gm) || []).length, 2, log());
});

tmuxTest('agentEvents_sweep_clearsAfterHumanHoldExpires', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  clearMode(d, 'on');
  clearMark(d, 'WP', 60);
  writeFileSync(join(d, 'state', 'human-WP'), ago(7300));
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await until(() => wp.typed() === '/clear\n');
});

tmuxTest('agentEvents_sweep_keepsMarkOnBusyPane', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const busy = screen(['✻ Effecting… (8s · ↓ 81 tokens)'], [P]);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', `${busy}\nbypass permissions`);
  clearMode(d, 'on');
  clearMark(d, 'WP', 60);
  await runAsync('agent-events', ['sweep', d], clearEnv(wrapper));
  await settle();
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(clearOk(d, 'WP')));
  assert.ok(!/^clear /m.test(log()), log());
});

// ---------------------------------------------------------------- gw-wake-mode (WP-1427)
test('gwWakeMode_priorityAndFallbackToSelf', () => {
  const mode = (env) => {
    // 이 셸에 이미 있는 값이 섞이지 않게 세 변수를 모두 덮어쓴다(빈 값 = 없음).
    const r = run('gw-wake-mode', [], { env: { GENIA_WORKS_WAKE_MODE: '', GENIA_WORKS_RUNNER_WAKES: '', GENIA_WORKS_PANE_WAKES: '', ...env } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(mode({}), 'self\n');
  assert.equal(mode({ GENIA_WORKS_PANE_WAKES: '1' }), 'pane\n');
  assert.equal(mode({ GENIA_WORKS_RUNNER_WAKES: '1' }), 'runner\n');
  // 둘 다 1 이면 실행기가 먼저.
  assert.equal(mode({ GENIA_WORKS_RUNNER_WAKES: '1', GENIA_WORKS_PANE_WAKES: '1' }), 'runner\n');
  // 실행기 표시가 가장 먼저 — Claude 칸이 물려준 WAKE_MODE=pane 을 상속한 채 옛 실행기가 RUNNER_WAKES=1 만 켜도 runner.
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'pane', GENIA_WORKS_RUNNER_WAKES: '1' }), 'runner\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'self', GENIA_WORKS_RUNNER_WAKES: '1' }), 'runner\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'runner', GENIA_WORKS_PANE_WAKES: '1' }), 'runner\n');
  // 그다음 새 변수(pane·self)가 옛 PANE_WAKES 보다 먼저.
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'pane' }), 'pane\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'self', GENIA_WORKS_PANE_WAKES: '1' }), 'self\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'runner' }), 'runner\n');
  // 이상한 값은 무시한다 — 옛 변수가 있으면 그쪽, 없으면 self.
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'foo' }), 'self\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'PANE' }), 'self\n');
  assert.equal(mode({ GENIA_WORKS_WAKE_MODE: 'foo', GENIA_WORKS_PANE_WAKES: '1' }), 'pane\n');
  // 옛 변수는 정확히 1 일 때만 켜진다.
  assert.equal(mode({ GENIA_WORKS_RUNNER_WAKES: '0', GENIA_WORKS_PANE_WAKES: 'yes' }), 'self\n');
});

tmuxTest('agentEvents_run_pokesIdlePaneOnWake', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  run('gw-keys', ['add', 'kodi'], { input: 'ak_FAKE_KODI\n' });
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const hr = await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  const srv = await fakeEventRounds([[mention('WP-1')]]);
  try {
    // WP 알림은 WP 칸만 깨운다 — HR 칸은 그대로.
    // WP 칸이 깨어난 그때의 두 칸을 본다 — 알림 서버가 연결을 끊으면 곧 「다시 붙음」이 모든 칸을 깨우므로 화면 줄을 기다린 뒤에는 늦다.
    let typedAtWake;
    const r = await runAgentEvents(['run', d], { GENIA_WORKS_API_URL: srv.url, GW_TMUX: wrapper, GW_POKE_FRESH_SEC: '0' }, {
      during: async () => {
        for (let i = 0; i < 300 && !wp.typed().includes('\n'); i++) await new Promise((res) => setTimeout(res, 100));
        typedAtWake = { wp: wp.typed(), hr: hr.typed() };
      },
      done: (out) => /^\d\d:\d\d:\d\d poke WP sent$/m.test(out),
    });
    assert.equal(typedAtWake.wp, `${LOOP}\n`);
    assert.equal(typedAtWake.hr, '');
    assert.match(log(), /^wake WP-1 ISSUE_CHAT_MENTION$/m);
    assert.match(log(), /^poke WP sent$/m);
    // 깨우기 결과(poke 줄)도 감시 창 화면에 시각과 함께 나온다(WP-1498).
    assert.match(r.out, /^\d\d:\d\d:\d\d wake WP-1 ISSUE_CHAT_MENTION$/m);
    assert.match(r.out, /^\d\d:\d\d:\d\d poke WP sent$/m);
    assert.ok(!r.out.includes('ak_FAKE_KODI'));
  } finally {
    srv.close();
  }
});

tmuxTest('agentProject_start_ensuresEventsWindow', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'repos', 'WP'), { recursive: true });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 60\n');
  chmodSync(join(bin, 'claude'), 0o755);
  // 결과 줄은 그대로 agent-window 의 것이다(감시 창 결과는 내지 않는다).
  assert.equal(run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'started kodi\n');
  assert.equal(eventWindows(tmux).length, 1);
  assert.equal(run('agent-project', ['start', d, 'WP'], { env: { GW_TMUX: wrapper } }).stdout, 'exists kodi\n');
  assert.equal(eventWindows(tmux).length, 1);
});

tmuxTest('agentWindow_keys_excludesEventsWindow', (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  agentWindow(wrapper, ['kodi', 'WP', home, 'sleep', '60']);
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  const keys = run('agent-window', ['--keys', 'kodi'], { env: { GW_TMUX: wrapper } });
  assert.deepEqual([keys.status, keys.stdout], [0, 'WP\n']);
  // 엔트리포인트 감독이 한 번에 읽는 칸 상태 — 키와 죽음 여부, 감시 창은 뺀다.
  assert.equal(run('agent-window', ['--states', 'kodi'], { env: { GW_TMUX: wrapper } }).stdout, 'WP 0\n');
  assert.equal(run('agent-window', ['--paths', 'kodi'], { env: { GW_TMUX: wrapper } }).stdout.split('\n').filter(Boolean).length, 1);
  assert.deepEqual(run('agent-home', [d, 'missing', 'WP'], { env: { GW_TMUX: wrapper } }).stdout, '');
  // --restart 는 프로젝트 칸만 다시 띄우고 감시 창은 건드리지 않는다.
  const [before] = eventWindows(tmux);
  assert.equal(agentWindow(wrapper, ['--restart', 'kodi', 'WP', home, 'sleep', '61']).stdout, 'restarted kodi\n');
  const [after] = eventWindows(tmux);
  assert.deepEqual([after.id, after.pid, after.dead], [before.id, before.pid, false]);
});

// ---- gw-clear-mark (WP-1714)

test('gwClearMark_set_writesMarkOnlyInPaneMode', () => {
  const d = aiDir();
  const mark = join(d, 'state', 'clear-ok-WP');
  rmSync(join(d, 'state'), { recursive: true, force: true });
  run('gw-clear-mark', ['set', 'WP', 'timeout'], { env: { GENIA_WORKS_AGENT_DIR: d, GENIA_WORKS_WAKE_MODE: 'self' } });
  assert.equal(existsSync(mark), false);
  run('gw-clear-mark', ['set', 'WP', 'timeout'], { env: { GENIA_WORKS_WAKE_MODE: 'pane' } }); // 폴더 변수 없음
  assert.equal(existsSync(mark), false);
  const r = run('gw-clear-mark', ['set', 'WP', 'timeout'], { env: { GENIA_WORKS_AGENT_DIR: d, GENIA_WORKS_WAKE_MODE: 'pane' } });
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
  assert.match(readFileSync(mark, 'utf8'), /^\d{10} timeout\n$/);
  run('gw-clear-mark', ['set', 'WP', 'weird'], { env: { GENIA_WORKS_AGENT_DIR: d, GENIA_WORKS_WAKE_MODE: 'pane' } });
  assert.match(readFileSync(mark, 'utf8'), / idle\n$/);
});

test('gwClearMark_set_recordsOrClearsWakeSnapshot', () => {
  // idle 이면 gw-wake-check record 를, timeout·error 면 clear 를 부른다(WP-2329). pane 이 아니면 아무것도 부르지 않는다.
  const d = aiDir();
  const log = join(d, 'fake-calls');
  const fake = join(d, 'fake-wake-check');
  writeFileSync(fake, '#!/bin/sh\necho "$*" >> "$FAKE_LOG"\necho noisy\n');
  chmodSync(fake, 0o755);
  const env = { GENIA_WORKS_AGENT_DIR: d, GENIA_WORKS_WAKE_MODE: 'pane', GW_WAKE_CHECK: fake, FAKE_LOG: log };
  mkdirSync(join(d, 'state'), { recursive: true });
  const idle = run('gw-clear-mark', ['set', 'WP', 'idle'], { env });
  assert.equal(idle.status, 0); assert.equal(idle.stdout, '');
  assert.equal(readFileSync(log, 'utf8'), 'record WP\n');
  const to = run('gw-clear-mark', ['set', 'WP', 'timeout'], { env });
  assert.equal(to.status, 0); assert.equal(to.stdout, '');
  run('gw-clear-mark', ['set', 'WP', 'error'], { env });
  assert.equal(readFileSync(log, 'utf8'), 'record WP\nclear WP\nclear WP\n');
  // self(pane 도 runner 도 아님)이면 부르지 않는다.
  run('gw-clear-mark', ['set', 'WP', 'idle'], { env: { ...env, GENIA_WORKS_WAKE_MODE: 'self' } });
  assert.equal(readFileSync(log, 'utf8'), 'record WP\nclear WP\nclear WP\n');
});

test('gwClearMark_set_runnerRecordsSnapshotWithoutClearMark', () => {
  // runner 칸은 깨우기 스냅샷만 남기고 지운다(WP-2331) — 비워도 됨 표시(clear-ok)는 pane 만 쓴다.
  for (const mode of [{ GENIA_WORKS_WAKE_MODE: 'runner' }, { GENIA_WORKS_RUNNER_WAKES: '1' }]) {
    const d = aiDir();
    const log = join(d, 'fake-calls');
    rmSync(log, { force: true });
    const fake = join(d, 'fake-wake-check');
    writeFileSync(fake, '#!/bin/sh\necho "$*" >> "$FAKE_LOG"\n');
    chmodSync(fake, 0o755);
    const env = { GENIA_WORKS_AGENT_DIR: d, GW_WAKE_CHECK: fake, FAKE_LOG: log, ...mode };
    run('gw-clear-mark', ['set', 'WP', 'idle'], { env });
    assert.equal(readFileSync(log, 'utf8'), 'record WP\n');
    assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
    run('gw-clear-mark', ['set', 'WP', 'timeout'], { env });
    assert.equal(readFileSync(log, 'utf8'), 'record WP\nclear WP\n');
    assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
  }
});

test('gwClearMark_set_runnerWithoutAgentDirCallsNothing', () => {
  // runner 라도 AI 폴더 변수가 없으면 스냅샷을 만지지 않는다.
  const d = aiDir();
  const log = join(d, 'fake-calls');
  const fake = join(d, 'fake-wake-check');
  writeFileSync(fake, '#!/bin/sh\necho "$*" >> "$FAKE_LOG"\n');
  chmodSync(fake, 0o755);
  run('gw-clear-mark', ['set', 'WP', 'idle'], { env: { GENIA_WORKS_WAKE_MODE: 'runner', GW_WAKE_CHECK: fake, FAKE_LOG: log } });
  assert.equal(existsSync(log), false);
});

test('gwClearMark_seen_withoutTmuxDropsAllMarks', () => {
  // tmux 를 못 읽고 칸 환경의 키도 없으면 그 AI 의 비우기 표시를 모두 지우고, 사람 글이면 human-all 을 쓴다.
  // 넘기기 표시(wake-next-*)는 어느 칸인지 모르니 건드리지 않는다(WP-2330 리뷰 후속).
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'clear-ok-WP'), ago(100)); writeFileSync(join(d, 'state', 'clear-ok-WD'), ago(100));
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n'); writeFileSync(join(d, 'state', 'wake-next-WD'), '123\n');
  run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: '' } });
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WD')), false);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), true);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WD')), true);
  assert.match(readFileSync(join(d, 'state', 'human-all'), 'utf8'), /^\d{10}\n$/);
});

test('gwClearMark_seen_withoutTmuxUsesPaneProjectEnv', () => {
  // tmux 를 못 읽어도 칸 환경의 GENIA_WORKS_PROJECT 가 있으면 그 키의 표시만 지운다(WP-2330 리뷰 후속).
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  for (const k of ['WP', 'WD']) {
    writeFileSync(join(d, 'state', `clear-ok-${k}`), ago(100));
    writeFileSync(join(d, 'state', `wake-next-${k}`), '123\n');
  }
  run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP' } });
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), false);
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WD')), true);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WD')), true);
  assert.ok(existsSync(join(d, 'state', 'human-WP')));
  assert.equal(existsSync(join(d, 'state', 'human-all')), false);
});

test('gwClearMark_seen_keepsWakeNextWhenPokeLockHeld', () => {
  // poke 잠금을 살아 있는 주인이 쥐고 있어 3초 안에 못 잡으면 wake-next 는 지우지 않고 표준 오류로 알린다(WP-2720).
  // clear-ok 는 잠금과 무관하게 지운다 — 낡은 「비워도 됨」이 남아 새 입력 뒤 /clear 가 들어가지 않게(코드 리뷰).
  // 종료 코드는 0 그대로(훅이 부르는 도구), 사람 글 기록(human)은 잠금과 무관해 쓴다.
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'clear-ok-WP'), ago(100));
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — 넘겨받지 못한다
  // GW_SEEN_LOCK_TRIES 로 기다림을 0.2초로 줄인다 — 시험이 3초를 기다리지 않게(WP-2720 리뷰 후속).
  const r = run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP', GW_SEEN_LOCK_TRIES: '2' } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /poke 잠금을 잡지 못해 wake-next.*\(WP\)/);
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), true);
  assert.ok(existsSync(join(d, 'state', 'human-WP')));
  // 남은 wake-next 를 judge·poke·sweep 이 지울 수 있게 입력 받음 표시를 남긴다.
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human open\n$/);
  assert.ok(existsSync(join(d, 'state', 'poke-WP.lock')));
});

test('gwClearMark_seen_writesHumanMarkBeforeWaitingForPokeLock', async () => {
  // 잠금을 기다리는 동안(최대 3초)에도 human-<키> 와 입력 표시는 이미 있어야 한다 — sweep 의 try_clear 가 사람 글 기록 없이 /clear 를 넣지 못하게(WP-2720 리뷰 후속).
  const d = aiDir();
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  let done = false;
  // 기다림을 10초(100회)로 길게 줘 부하에서 셸이 늦게 떠도 기록이 보일 때까지 기다릴 여유를 둔다 — 확인 뒤 잠금을 풀어 곧바로 끝낸다(시험은 10초를 기다리지 않는다).
  const p = runAsync('gw-clear-mark', ['seen', d, '%9', 'human'], { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP', GW_SEEN_LOCK_TRIES: '100' }).then((r) => { done = true; return r; });
  await until(() => existsSync(join(d, 'state', 'human-WP')) && existsSync(join(d, 'state', 'input-WP')));
  assert.equal(done, false, '잠금을 기다리는 중에 이미 기록이 있어야 한다');
  rmSync(join(d, 'state', 'poke-WP.lock'), { recursive: true, force: true }); // 쥔 쪽이 풀었다 — 기다리던 seen 이 잠금을 잡아 마친다
  const r = await p;
  assert.equal(r.stderr, '');
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), false);
  // 잠금을 잡아도 입력 표시는 남긴다(WP-2741 — handoff 가 직전 입력을 가를 증거). wake-next 가 있었으니 이번 회차를 연 입력(open)이다.
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human open\n$/);
});

test('gwClearMark_seen_silentWhenLockHeldButNoWakeNext', () => {
  // 지울 wake-next 가 없으면 잠금을 못 잡아도 표준 오류는 비어 있다(헛된 안내 없음) — 입력 표시만 남는다(WP-2720 코드 리뷰).
  const d = aiDir();
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`);
  const r = run('gw-clear-mark', ['seen', d, '%9', 'notice'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP', GW_SEEN_LOCK_TRIES: '2' } });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.ok(existsSync(join(d, 'state', 'input-WP')));
});

test('gwClearMark_seen_removesFilesUnderPokeLock', () => {
  // 잠금을 잡으면 두 파일을 지우고, 하위 셸이 끝나 잠금 폴더도 남지 않으며, 표준 오류는 비어 있다(WP-2720).
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'clear-ok-WP'), ago(100));
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  const r = run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP' } });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), false);
  // 표시는 남긴다 — 이 입력이 handoff 직전에 들어왔는지 handoff 가 가를 수 있게(WP-2741 코드 리뷰). 남은 표시는 handoff·sweep 이 지운다.
  // wake-next 가 있었으니(쉬며 넘겨받은 칸) 이 입력이 이번 회차를 연 것이다 — open 을 붙인다(WP-2741 리뷰 후속).
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human open\n$/);
  assert.equal(existsSync(join(d, 'state', 'poke-WP.lock')), false);
});

test('gwClearMark_seen_secondInputInRoundIsNotOpen', () => {
  // 앞 입력이 잠금을 못 잡아 wake-next 와 표시를 남겼으면 같은 회차의 두 번째 입력은 open 없이 쓴다 — handoff 가 새 입력으로 읽는다(WP-2741 코드 리뷰).
  const d = aiDir();
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — seen 이 잠금을 못 잡는다
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  const env = { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP', GW_SEEN_LOCK_TRIES: '2' };
  run('gw-clear-mark', ['seen', d, '%9', 'human'], { env });
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human open\n$/);
  run('gw-clear-mark', ['seen', d, '%9', 'human'], { env });
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human\n$/);
});

test('gwClearMark_seen_noOpenWhenNoWakeNext', () => {
  // wake-next 가 없으면(회차 도중) 새 입력이라 open 없이 쓴다 — handoff 가 새 입력으로 읽는다(WP-2741 리뷰 후속).
  const d = aiDir();
  const r = run('gw-clear-mark', ['seen', d, '%9', 'human'], { env: { GW_TMUX: 'false', GENIA_WORKS_PROJECT: 'WP' } });
  assert.equal(r.status, 0);
  assert.match(readFileSync(join(d, 'state', 'input-WP'), 'utf8'), /^\d{10} human\n$/);
});

tmuxTest('gwClearMark_seen_resolvesPaneKey', async (t) => {
  // loop·notice 는 그 키 표시만 지우고, human 은 human-<키> 를 쓴다(다른 키 표시는 그대로).
  const { wrapper, tmux, d } = pokeSetup(t);
  mkdirSync(join(d, 'state'), { recursive: true });
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const id = panes(tmux, 'kodi').find((p) => p.key === 'WP').id;
  for (const kind of ['loop', 'notice', 'human']) {
    writeFileSync(join(d, 'state', 'clear-ok-WP'), ago(100)); writeFileSync(join(d, 'state', 'clear-ok-WD'), ago(100));
    assert.equal(run('gw-clear-mark', ['seen', d, id, kind], { env: { GW_TMUX: wrapper } }).status, 0);
    assert.equal(existsSync(join(d, 'state', 'clear-ok-WP')), false, kind);
    assert.equal(existsSync(join(d, 'state', 'clear-ok-WD')), true, kind);
  }
  assert.ok(existsSync(join(d, 'state', 'human-WP')));
  assert.equal(existsSync(join(d, 'state', 'human-all')), false);
});

test('gwClearMark_miss_logsResumeMissInPaneMode', () => {
  const d = aiDir();
  rmSync(join(d, 'state'), { recursive: true, force: true });
  run('gw-clear-mark', ['miss', 'WP', 'WP-12'], { env: { GENIA_WORKS_AGENT_DIR: d, GENIA_WORKS_WAKE_MODE: 'pane' } });
  assert.equal(readFileSync(join(d, 'state', 'events.log'), 'utf8'), 'clear WP resume-miss WP-12\n');
});

// ---- WP-2330 판정으로 깨우기 — 넘겨받은 칸(wake-next-<키>)은 시각이 지나면 gw-wake-check 가 판정해 일이 있을 때만 /loop 를 넣는다.
/** 가짜 판정기·가짜 gw-status 를 만든다. 판정기는 out 을 내고 호출 인자를 wc.calls 에, gw-status 는 환경·인자를 st.calls 에 적는다. */
const judgeFakes = (d, out, delay = 0) => {
  const check = join(d, 'fake-check');
  const status = join(d, 'fake-status');
  writeFileSync(check, `#!/bin/sh\necho "$@" >> '${join(d, 'check.calls')}'\n${delay ? `sleep ${delay}\n` : ''}echo '${out}'\n`, { mode: 0o755 });
  writeFileSync(status, `#!/bin/sh\necho "project=$GENIA_WORKS_PROJECT as=$GENIA_WORKS_AS args=$*" >> '${join(d, 'status.calls')}'\necho RUN\n`, { mode: 0o755 });
  const calls = (n) => (existsSync(join(d, n)) ? readFileSync(join(d, n), 'utf8') : '');
  return { env: { GW_WAKE_CHECK: check, GW_STATUS: status }, checks: () => calls('check.calls'), statuses: () => calls('status.calls') };
};
const wakeNext = (d, key) => join(d, 'state', `wake-next-${key}`);
const nowSec = () => Math.floor(Date.now() / 1000);
/** idle 칸 + 가짜 판정기를 갖춘 sweep 준비 — next 는 wake-next 에 쓸 줄(초 단위 에포크 또는 문자열). */
const judgeSweep = async (t, { out, next, mark = true }) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, out);
  const sweep = () => runAsync('agent-events', ['sweep', d], { ...sweepEnv(wrapper), ...f.env });
  mkdirSync(join(d, 'state'), { recursive: true });
  if (next !== undefined) writeFileSync(wakeNext(d, 'WP'), `${next}\n`);
  if (mark) {
    await sweep(); // 지문을 잡아 둔다 — 이 첫 회차는 wake-next 가 미래여야 판정하지 않는다.
  }
  return { wrapper, tmux, d, log, wp, f, sweep };
};

tmuxTest('sweep: 넘긴 칸이 시각 전이면 판정도 /loop 도 없다', async (t) => {
  const { d, wp, f, sweep } = await judgeSweep(t, { out: 'work x', next: nowSec() + 1000 });
  await sweep();
  await settle();
  assert.equal(f.checks(), '');
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(wakeNext(d, 'WP')));
});

tmuxTest('sweep: 시각이 지나고 판정 none 이면 /loop 없이 wake-next 를 다음 시각으로, gw-status IDLE 로', async (t) => {
  const iso = '2026-12-04T10:00:00Z';
  const { d, wp, f, log, sweep } = await judgeSweep(t, { out: `none same ${iso}`, next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(f.checks(), /^check WP$/m);
  assert.equal(readFileSync(wakeNext(d, 'WP'), 'utf8').trim(), String(Date.parse(iso) / 1000));
  assert.match(f.statuses(), new RegExp(`^project=WP as=\\S+ args=IDLE  ${iso}$`, 'm'));
  assert.match(log(), /^wakecheck WP none same 2026-12-04T10:00:00Z$/m);
});

tmuxTest('sweep: 판정 work changed 면 /loop 를 넣고 wake-next 를 지운다', async (t) => {
  const { d, wp, f, log, sweep } = await judgeSweep(t, { out: 'work changed', next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.equal(existsSync(wakeNext(d, 'WP')), false);
  assert.match(log(), /^wakecheck WP work changed$/m);
  assert.equal(f.checks().trim().split('\n').length, 1, '판정은 한 번 — sweep 이 부른 poke 는 다시 판정하지 않는다');
});

tmuxTest('sweep: 판정기가 빈 출력이면 unknown 으로 보고 깨운다', async (t) => {
  const { d, wp, log, sweep } = await judgeSweep(t, { out: '', next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.match(log(), /^wakecheck WP unknown/m);
});

tmuxTest('sweep: 판정 none 에 ISO 가 없으면 wake-next 는 지금+1200초, gw-status 에도 그 시각을 ISO 로', async (t) => {
  const { d, f, sweep } = await judgeSweep(t, { out: 'none same', next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await sweep();
  await until(() => f.statuses() !== '');
  const v = Number(readFileSync(wakeNext(d, 'WP'), 'utf8').trim());
  assert.ok(Math.abs(v - (nowSec() + 1200)) <= 5, String(v));
  // 리뷰 후속: 시각 없이 보고하지 않는다 — wake-next 와 같은 시각의 UTC ISO.
  const iso = new Date(v * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  assert.match(f.statuses(), new RegExp(`^project=WP as=\\S+ args=IDLE  ${iso}$`, 'm'));
});

tmuxTest('poke(이슈 키 없음): 판정 none 이어도 키 잠금을 다른 poke 가 쥐고 있으면 wake-next 를 다시 쓰지 않는다', async (t) => {
  // 리뷰 후속: wake-next 기록은 poke 가 /loop 를 넣고 지우는 것과 같은 키 잠금 안에서 한다.
  const { wrapper, tmux, d, log } = pokeSetup(t);
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — 넘겨받지 못한다
  const before = `${nowSec() - 5}`;
  writeFileSync(wakeNext(d, 'WP'), `${before}\n`);
  const r = await runAsync('agent-events', ['poke', d, 'WP'], { ...sweepEnv(wrapper), ...f.env });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(wakeNext(d, 'WP'), 'utf8').trim(), before);
  assert.equal(f.statuses(), '');
  assert.match(log(), /^poke WP wakecheck-none$/m);
});

// ---- WP-2720 리뷰 후속 — seen 이 poke 잠금을 못 잡아 wake-next 를 못 지워도 입력 받음 표시(input-<키>)로 결국 지운다.
tmuxTest('poke(이슈 키 없음): 입력 받음 표시가 있으면 판정 none 이어도 wake-next 를 다시 쓰지 않고 지운다(일하는 칸을 IDLE 로 덮지 않는다)', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  writeFileSync(join(d, 'state', 'input-WP'), `${nowSec() - 200} human\n`); // 유예(120초) 밖 — 낡은 표시는 wake-next 와 함께 지운다(WP-2741)
  const r = await runAsync('agent-events', ['poke', d, 'WP'], { ...sweepEnv(wrapper), ...f.env });
  assert.equal(r.status, 0);
  assert.equal(existsSync(wakeNext(d, 'WP')), false, 'wake-next 를 다시 쓰지 않고 지운다');
  assert.equal(existsSync(join(d, 'state', 'input-WP')), false);
  assert.equal(f.statuses(), '', '일하는 칸에 IDLE 을 알리지 않는다');
  assert.match(log(), /^poke WP wakecheck-none$/m);
});

tmuxTest('sweep: 낡은 입력 받음 표시는 판정·poke 없이 wake-next 와 표시를 지운다', async (t) => {
  const { d, wp, f, sweep } = await judgeSweep(t, { out: 'none same 2026-12-04T10:00:00Z', next: nowSec() + 1000 });
  writeFileSync(join(d, 'state', 'input-WP'), `${nowSec() - 200} human\n`);
  await sweep();
  await settle();
  assert.equal(existsSync(wakeNext(d, 'WP')), false);
  assert.equal(existsSync(join(d, 'state', 'input-WP')), false);
  assert.equal(f.checks(), '');
  assert.equal(wp.typed(), '');
});

// ---- WP-2741 리뷰 후속 — sweep·judge 는 wake-next 만 지우고, 새 입력 표시는 handoff 가 가르게 남긴다.
tmuxTest('sweep: 직전에 들어온 입력 표시는 wake-next 만 지우고 남긴다 — 그 뒤 handoff 가 새 입력으로 읽는다(WP-2741 리뷰 후속)', async (t) => {
  const { wrapper, d, wp, f, sweep } = await judgeSweep(t, { out: 'none same 2026-12-04T10:00:00Z', next: nowSec() + 1000 });
  writeFileSync(join(d, 'state', 'input-WP'), `${nowSec() - 5} human\n`);
  await sweep();
  await settle();
  assert.equal(existsSync(wakeNext(d, 'WP')), false);
  assert.ok(existsSync(join(d, 'state', 'input-WP')), '새 입력 표시는 handoff 가 가른다');
  assert.equal(f.checks(), '');
  assert.equal(wp.typed(), '');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', soonIso()], { GW_TMUX: wrapper });
  assert.equal(r.stdout.trim(), 'schedule input');
});

for (const mark of ['loop', 'human open']) {
  tmuxTest(`sweep: 이 회차를 연 표시(${mark})는 새 입력이 아니라 wake-next 와 함께 지운다(WP-2741 리뷰 후속)`, async (t) => {
    const { d, sweep } = await judgeSweep(t, { out: 'none same 2026-12-04T10:00:00Z', next: nowSec() + 1000 });
    writeFileSync(join(d, 'state', 'input-WP'), `${nowSec() - 5} ${mark}\n`);
    await sweep();
    await settle();
    assert.equal(existsSync(wakeNext(d, 'WP')), false);
    assert.equal(existsSync(join(d, 'state', 'input-WP')), false);
  });
}

tmuxTest('sweep: 입력 받음 표시가 있어도 키 잠금을 쥔 쪽이 있으면 건드리지 않고 다음 sweep 으로 미룬다', async (t) => {
  const { d, f, sweep } = await judgeSweep(t, { out: 'work x', next: nowSec() + 1000 });
  writeFileSync(join(d, 'state', 'input-WP'), `${nowSec()}\n`);
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — 넘겨받지 못한다
  await sweep();
  await settle();
  assert.ok(existsSync(wakeNext(d, 'WP')));
  assert.ok(existsSync(join(d, 'state', 'input-WP')));
  assert.equal(f.checks(), '');
});

tmuxTest('sweep: 칸이 없는 키의 입력 받음 표시는 지운다(같은 키의 새 칸이 옛 표시로 wake-next 를 잃지 않게)', async (t) => {
  const { d, sweep } = await judgeSweep(t, { out: 'work x', next: nowSec() + 1000 });
  writeFileSync(join(d, 'state', 'input-ZZ'), `${nowSec()}\n`);
  await sweep();
  await settle();
  assert.equal(existsSync(join(d, 'state', 'input-ZZ')), false);
});

tmuxTest('sweep: 입력 받음 표시가 있고 키 잠금을 못 잡아도 그 키의 idle 갱신은 평소 경로로 이어진다(키마다 기다리지 않는다)', async (t) => {
  const { d, sweep } = await judgeSweep(t, { out: 'work x', next: nowSec() + 1000 });
  writeFileSync(join(d, 'state', 'input-WP'), `${nowSec()}\n`);
  mkdirSync(join(d, 'state', 'poke-WP.lock'), { recursive: true });
  writeFileSync(join(d, 'state', 'poke-WP.lock', 'owner'), `${process.pid}\n`); // 살아 있는 주인 — 넘겨받지 못한다
  const idle = join(d, 'state', 'idle-WP');
  writeFileSync(idle, '1 stale\n');
  const t0 = Date.now();
  await sweep();
  assert.ok(Date.now() - t0 < 2500, '잠금을 기다리지 않는다');
  assert.notEqual(readFileSync(idle, 'utf8'), '1 stale\n', 'idle 기록이 평소 경로로 갱신된다');
});

tmuxTest('poke(이슈 키 없음): /loop 를 넣으면 입력 받음 표시도 지운다', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'work changed');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await runAsync('agent-events', ['poke', d, 'WP', 'WP-1', 'assigned'], { ...sweepEnv(wrapper), ...f.env });
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.equal(existsSync(join(d, 'state', 'input-WP')), false);
});

// ---- WP-2741 — judge 가 잠금을 푼 뒤 gw-status IDLE 을 보내기 전에 입력이 들어왔으면(표시·wake-next 변화) 보내지 않는다.
/** none 판정 sweep 을 GW_JUDGE_PRE_REPORT 훅(잠금을 푼 뒤·IDLE 보고 앞에 부른다)과 함께 돌린다. body 는 훅 셸 본문. */
const preReportSweep = async (t, body) => {
  const iso = '2026-12-04T10:00:00Z';
  const { wrapper, d, wp, f, log } = await judgeSweep(t, { out: `none same ${iso}`, next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  const hook = join(d, 'pre-report-hook');
  writeFileSync(hook, `#!/bin/sh\n${body(d)}\n`, { mode: 0o755 });
  await runAsync('agent-events', ['sweep', d], { ...sweepEnv(wrapper), ...f.env, GW_JUDGE_PRE_REPORT: hook });
  await settle();
  return { d, wp, f, log, iso };
};

tmuxTest('sweep: 판정 none 기록 뒤 IDLE 보고 직전에 입력이 들어오면 IDLE 을 보내지 않는다(WP-2741)', async (t) => {
  const { wp, f, log } = await preReportSweep(t, (d) => `echo "$(date +%s) human" > '${join(d, 'state', 'input-WP')}'`);
  assert.equal(f.statuses(), '');
  assert.match(log(), /^judge WP idle-skip$/m);
  assert.match(log(), /^wakecheck WP none same 2026-12-04T10:00:00Z$/m);
  assert.equal(wp.typed(), '');
});

tmuxTest('sweep: IDLE 보고 직전에 wake-next 가 지워졌으면(seen 이 잠금을 잡아 지움) IDLE 을 보내지 않는다(WP-2741)', async (t) => {
  const { f, log } = await preReportSweep(t, (d) => `rm -f '${wakeNext(d, 'WP')}'`);
  assert.equal(f.statuses(), '');
  assert.match(log(), /^judge WP idle-skip$/m);
});

tmuxTest('sweep: IDLE 보고 직전에 wake-next 가 다른 시각으로 바뀌었으면 보내지 않는다(WP-2741)', async (t) => {
  const { f, log } = await preReportSweep(t, (d) => `printf '1\\n' > '${wakeNext(d, 'WP')}'`);
  assert.equal(f.statuses(), '');
  assert.match(log(), /^judge WP idle-skip$/m);
});

tmuxTest('sweep: IDLE 보고 직전 다시 봐도 바뀐 것이 없으면 보낸다(WP-2741)', async (t) => {
  const { f, log, iso } = await preReportSweep(t, () => ':');
  assert.match(f.statuses(), new RegExp(`^project=WP as=\\S+ args=IDLE  ${iso}$`, 'm'));
  assert.doesNotMatch(log(), /idle-skip/);
});

tmuxTest('sweep: 넘긴 칸은 1시간 넘게 쉬어도 판정 none 이면 넣지 않는다', async (t) => {
  const { d, wp, sweep } = await judgeSweep(t, { out: 'none same 2026-12-04T10:00:00Z', next: nowSec() + 1000 });
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3700));
  await sweep();
  await settle();
  assert.equal(wp.typed(), '');
});

tmuxTest('sweep: wake-next 가 숫자가 아니면 지우고 기존 1시간 경로', async (t) => {
  const { d, wp, f, sweep } = await judgeSweep(t, { out: 'none same x' });
  writeFileSync(wakeNext(d, 'WP'), 'abc\n');
  writeFileSync(idleMark(d, 'WP'), backdate(d, 'WP', 3700));
  await sweep();
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.equal(existsSync(wakeNext(d, 'WP')), false);
  assert.equal(f.checks(), '');
});

tmuxTest('sweep: 일하는 칸은 시각이 지나도 판정하지 않는다', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY);
  const f = judgeFakes(d, 'work x');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await runAsync('agent-events', ['sweep', d], { ...sweepEnv(wrapper), ...f.env });
  await settle();
  assert.equal(f.checks(), '');
  assert.equal(wp.typed(), '');
});

tmuxTest('poke(이슈 키 없음): 넘긴 칸 판정 none 이면 poke WP wakecheck-none', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  const r = await runAsync('agent-events', ['poke', d, 'WP'], { ...sweepEnv(wrapper), ...f.env });
  assert.equal(r.status, 0);
  await settle();
  assert.equal(wp.typed(), '');
  assert.match(log(), /^wakecheck WP none same/m);
  assert.match(log(), /^poke WP wakecheck-none$/m);
});

tmuxTest('poke(이슈 키 있음): 판정 없이 넣는다', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() + 1000}\n`);
  await runAsync('agent-events', ['poke', d, 'WP', 'WP-1', 'assigned'], { ...sweepEnv(wrapper), ...f.env });
  await until(() => wp.typed() === `${LOOP}\n`);
  assert.equal(f.checks(), '');
  assert.equal(existsSync(wakeNext(d, 'WP')), false, '/loop 를 넣었으니 wake-next 는 지운다');
});

// ---- WP-2330 최종 리뷰 반영
tmuxTest('poke(이슈 키 없음): 판정이 느려도 그 사이 온 같은 키 알림 poke 는 /loop 를 넣는다', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const f = judgeFakes(d, 'work x', 6); // 판정이 6초 걸린다 — 잠금 밖이어야 알림 poke 가 3초 재시도에 막히지 않는다.
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  const slow = runAsync('agent-events', ['poke', d, 'WP'], { ...sweepEnv(wrapper), ...f.env });
  await settle(500);
  await runAsync('agent-events', ['poke', d, 'WP', 'WP-1', 'assigned'], { ...sweepEnv(wrapper), ...f.env });
  await until(() => wp.typed() === `${LOOP}\n`);
  await slow;
  await settle();
  assert.equal(wp.typed(), `${LOOP}\n`, '판정이 끝난 poke 가 /loop 를 또 넣지 않는다(몰아침 창)');
});

tmuxTest('handoff: 먼 미래 시각은 지금+3600초로 자른다', async (t) => {
  const { d, sd, env } = await handoffSetup(t, 0);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2099-01-01T00:00:00Z'], env);
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
  const v = Number(readFileSync(join(sd, 'wake-next-WP'), 'utf8').trim());
  assert.ok(Math.abs(v - (nowSec() + 3600)) <= 5, String(v));
});

test('handoff: 실행기가 claude 가 아니면 schedule cli, wake-next 지움', async () => {
  const d = aiDir();
  run('agent-home', [d, 'set', 'cli', 'genia']);
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(join(d, 'state', 'wake-next-WP'), '123\n');
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2026-12-04T10:00:00Z'], { GW_TMUX: '/nonexistent/tmux' });
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule cli']);
  assert.equal(existsSync(join(d, 'state', 'wake-next-WP')), false);
});

tmuxTest('revive: 간격 뒤 세션이 없으면 되살리지 않고 revive no-session', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  const r = await runAsync('agent-events', ['revive', d], { GW_TMUX: wrapper, GW_REVIVE_GAP_SEC: '0' });
  assert.equal(r.status, 0);
  assert.match(readFileSync(join(d, 'state', 'events.log'), 'utf8'), /^revive no-session$/m);
  assert.equal(spawnSync(wrapper, ['has-session', '-t', '=kodi']).status === 0, false, '세션을 새로 만들지 않는다');
  void tmux;
});

tmuxTest('revive: window-unlinked 로 불렀는데 감시 창이 멀쩡하면 기록하지 않고, 인자 없이 부르면 revive exists', async (t) => {
  const { wrapper } = tmuxServer(t);
  const d = aiDir();
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  const env = { GW_TMUX: wrapper, GW_REVIVE_GAP_SEC: '0' };
  await runAsync('agent-events', ['revive', d, 'window-unlinked'], env);
  const logOf = () => readFileSync(join(d, 'state', 'events.log'), 'utf8');
  assert.ok(!/^revive exists$/m.test(logOf()), logOf());
  await runAsync('agent-events', ['revive', d], env);
  assert.match(logOf(), /^revive exists$/m);
});

tmuxTest('ensure: pane-died 훅이 켜진 채 run 이 죽으면 events.log 에 revive revived', async (t) => {
  const { wrapper, tmux } = tmuxServer(t);
  const d = aiDir();
  assert.equal(run('agent-events', ['ensure', d], { env: { GW_TMUX: wrapper } }).stdout, 'started\n');
  const [before] = eventWindows(tmux);
  process.kill(Number(before.pid), 'SIGTERM');
  await untilSlow(() => /^revive revived$/m.test(existsSync(join(d, 'state', 'events.log')) ? readFileSync(join(d, 'state', 'events.log'), 'utf8') : ''));
});

tmuxTest('sweep: 판정하는 사이 wake-next 가 지워졌으면 다시 쓰지도 IDLE 을 알리지도 않는다', async (t) => {
  const { d, f, sweep } = await judgeSweep(t, { out: 'none same 2026-12-04T10:00:00Z', next: nowSec() + 1000 });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  // 판정기가 도는 동안 칸이 /loop 로 깨어 wake-next 를 지운 것처럼 판정기가 직접 지운다.
  writeFileSync(join(d, 'fake-check'), `#!/bin/sh\nrm -f '${wakeNext(d, 'WP')}'\necho 'none same 2026-12-04T10:00:00Z'\n`, { mode: 0o755 });
  await sweep();
  await settle();
  assert.equal(existsSync(wakeNext(d, 'WP')), false);
  assert.equal(f.statuses(), '');
});

tmuxTest('sweep: 판정이 느려도 칸 고리를 마치면(판정을 기다리기 전에) 하트비트를 쓴다', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  await fakeClaudePane(wrapper, tmux, 'HR', IDLE);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z', 2); // 칸마다 2초
  const sd = join(d, 'state');
  mkdirSync(sd, { recursive: true });
  for (const k of ['WP', 'HR']) writeFileSync(wakeNext(d, k), `${nowSec() - 5}\n`);
  const beat = join(sd, 'sweep-beat');
  const start = nowSec() - 1000;
  writeFileSync(beat, `${start}\n`);
  const p = runAsync('agent-events', ['sweep', d], { ...sweepEnv(wrapper), ...f.env });
  await settle(3000); // 첫 판정(2초)은 끝났고 둘째는 도는 중
  assert.ok(Number(readFileSync(beat, 'utf8').trim()) > start + 900, '첫 판정 뒤 하트비트가 갱신돼야 한다');
  await p;
});

// ---- WP-2330 코드 리뷰 반영
tmuxTest('handoff: sweep-served 가 없으면(beat 만 새것이어도) schedule beat', async (t) => {
  const { d, sd, env } = await handoffSetup(t);
  writeFileSync(join(sd, 'sweep-beat'), `${nowSec()}\n`);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2026-12-04T10:00:00Z'], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule beat']);
});

tmuxTest('handoff: sweep-served 가 미래 시각(음수 나이)이면 낡은 것으로 schedule beat', async (t) => {
  const { d, env } = await handoffSetup(t, -500);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', '2026-12-04T10:00:00Z'], env);
  assert.deepEqual([r.status, r.stdout.trim()], [1, 'schedule beat']);
});

tmuxTest('handoff: 낡음 기준은 sweep 간격에 따라 늘어난다(IDLE 600 이면 1260초까지 새것)', async (t) => {
  const { d, env } = await handoffSetup(t, 1000);
  const r = await runAsync('agent-events', ['handoff', d, 'WP', new Date(Date.now() + 1800 * 1000).toISOString()], { ...env, GW_IDLE_SWEEP_SEC: '600' });
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'handed']);
});

test('sweep: 칸 목록을 못 읽으면(tmux 실패) sweep-served 를 쓰지 않는다', async () => {
  const d = aiDir();
  const r = await runAsync('agent-events', ['sweep', d], { GW_TMUX: '/nonexistent/tmux' });
  assert.equal(r.status, 0);
  assert.equal(existsSync(join(d, 'state', 'sweep-served')), false);
});

tmuxTest('sweep: 칸 목록을 읽으면 sweep-served 를 쓴다', async (t) => {
  const { d, sweep } = await judgeSweep(t, { out: 'work x', next: nowSec() + 1000 });
  await sweep();
  assert.match(readFileSync(join(d, 'state', 'sweep-served'), 'utf8'), /^\d+\n$/);
});

tmuxTest('sweep: 판정 work 인데 poke 가 못 넣으면(pending) wake-next 가 남는다', async (t) => {
  const { wrapper, d, log, f, sweep } = await judgeSweep(t, { out: 'work changed', next: nowSec() + 1000 });
  // 직전 /loop 뒤 10초·화면이 그대로면 poke 는 pending 으로 기다리다(한도 0) 못 넣고 끝난다.
  const print = readFileSync(idleMark(d, 'WP'), 'utf8').trim().split(' ')[1];
  writeFileSync(pokeMark(d, 'WP'), ago(10, print));
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  await sweep();
  await until(() => /^poke WP pending$/m.test(log()));
  assert.ok(existsSync(wakeNext(d, 'WP')), '못 넣었으니 wake-next 는 남아 다음 sweep 이 다시 한다');
  assert.match(log(), /^wakecheck WP work changed$/m);
  assert.equal(f.checks().trim().split('\n').length, 1);
});

tmuxTest('poke: 이슈 키 없는 poke 가 일하는 칸이면 판정하지 않고 handed-not-idle', async (t) => {
  const { wrapper, tmux, d, log } = pokeSetup(t);
  const wp = await fakeClaudePane(wrapper, tmux, 'WP', BUSY);
  const f = judgeFakes(d, 'none same 2026-12-04T10:00:00Z');
  mkdirSync(join(d, 'state'), { recursive: true });
  writeFileSync(wakeNext(d, 'WP'), `${nowSec() - 5}\n`);
  const r = await runAsync('agent-events', ['poke', d, 'WP'], { GW_TMUX: wrapper, GW_POKE_RETRY_MAX: '0', GW_POKE_FRESH_SEC: '0', ...f.env });
  assert.equal(r.status, 0);
  assert.match(log(), /^poke WP handed-not-idle$/m);
  assert.equal(f.checks(), '', '일하는 칸이라 판정하지 않는다');
  assert.equal(f.statuses(), '', 'IDLE 을 알리지 않는다');
  assert.equal(wp.typed(), '');
  assert.ok(existsSync(wakeNext(d, 'WP')));
});

tmuxTest('gwClearMark_seen: 칸에 입력이 들어가면 그 키의 wake-next 도 지운다(키를 모르면 건드리지 않는다)', async (t) => {
  const { wrapper, tmux, d } = pokeSetup(t);
  const sd = join(d, 'state');
  mkdirSync(sd, { recursive: true });
  await fakeClaudePane(wrapper, tmux, 'WP', IDLE);
  const id = panes(tmux, 'kodi').find((p) => p.key === 'WP').id;
  writeFileSync(join(sd, 'wake-next-WP'), '123\n');
  writeFileSync(join(sd, 'wake-next-WD'), '123\n');
  run('gw-clear-mark', ['seen', d, id, 'loop'], { env: { GW_TMUX: wrapper } });
  assert.equal(existsSync(join(sd, 'wake-next-WP')), false);
  assert.equal(existsSync(join(sd, 'wake-next-WD')), true, '다른 키는 그대로');
  run('gw-clear-mark', ['seen', d, '%9', 'notice'], { env: { GW_TMUX: 'false' } });
  assert.equal(existsSync(join(sd, 'wake-next-WD')), true, '키를 모르면 다른 칸의 넘기기를 지우지 않는다(WP-2330 리뷰 후속)');
});

test('sweep-guard: 낡음 기준은 2×GW_IDLE_SWEEP_SEC+60 이상이다(STALE 가 작아도 새 beat 를 낡다고 하지 않는다)', async (t) => {
  const d = aiDir();
  // STALE=1 이어도 IDLE=100 이면 기준은 260초 — 가만히 두면(beat 가 1초 넘게 묵어도) 다시 띄우지 않는다.
  startGuard(t, d, { GW_SWEEP_GUARD_SEC: '1', GW_SWEEP_STALE_SEC: '1' });
  await untilSlow(() => sweepLoopPids(d) !== '');
  const first = sweepLoopPids(d);
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(sweepLoopPids(d), first);
  assert.doesNotMatch(existsSync(join(d, 'state', 'events.log')) ? readFileSync(join(d, 'state', 'events.log'), 'utf8') : '', /sweep revived/);
});

test('sweep-guard: 부모(run)가 SIGKILL 로 죽으면 지킴이와 sweep-loop 도 끝난다', async (t) => {
  const d = aiDir();
  mkdirSync(join(d, 'state'), { recursive: true });
  const wrapper = spawn('sh', ['-c', '"$0" sweep-guard "$1" </dev/null >/dev/null 2>&1 & echo $!; wait', join(scripts, 'agent-events'), d], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, GW_TMUX: 'false-tmux-none', GW_IDLE_SWEEP_SEC: '100', GW_SWEEP_GUARD_SEC: '1' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let guardPid = '';
  wrapper.stdout.on('data', (b) => (guardPid += b));
  t.after(() => {
    wrapper.kill('SIGKILL');
    if (guardPid.trim()) spawnSync('kill', ['-KILL', guardPid.trim()]);
    for (const pid of sweepLoopPids(d).split('\n').filter(Boolean)) spawnSync('kill', ['-KILL', pid]);
  });
  await untilSlow(() => guardPid.trim() !== '' && sweepLoopPids(d) !== '');
  wrapper.kill('SIGKILL');
  await untilSlow(() => spawnSync('kill', ['-0', guardPid.trim()]).status !== 0 && sweepLoopPids(d) === '', 10000);
});


// ---- WP-2330 리뷰 후속
test('gw_iso_to_epoch: GNU date 가 없어도(jq 경로) +09:00·-0500·+09·Z·소수 초를 읽는다', () => {
  const lib = join(scripts, 'gw-lib.sh');
  const conv = (v) => spawnSync('sh', ['-c', '. "$1"; date() { return 1; }; gw_iso_to_epoch "$2"', 'x', lib, v], { encoding: 'utf8' });
  const want = String(Date.parse('2026-12-04T09:00:00Z') / 1000);
  for (const v of ['2026-12-04T09:00:00Z', '2026-12-04T18:00:00+09:00', '2026-12-04T04:00:00-0500', '2026-12-04T18:00:00.123+09:00', '2026-12-04T18:00:00+09']) {
    const r = conv(v);
    assert.deepEqual([r.status, r.stdout.trim()], [0, want], v);
  }
  for (const v of ['garbage', '2026-12-04 18:00', '']) assert.equal(conv(v).status, 1, v);
});

test('gw-wake-check: 사용법 문구가 실제 인자 순서(명령 → 키 → 선택)와 같다', () => {
  const r = run('gw-wake-check', []);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /record <프로젝트 키> \[--pending\] \| check <프로젝트 키> \| clear <프로젝트 키>/);
});

// ---------------------------------------------------------------- 세션 하트비트 상태 파일·gw-heartbeat (WP-2353)

/** 세션 하트비트 상태 파일 경로 — 세션 키(gw-session-key)와 같은 이름이다. 훅도 같은 규칙으로 경로를 만든다. */
const hbFile = () => join(home, '.genia-works', 'heartbeat', '400-Thu_Oct_15_06_00_00_2026');

test('gw-status: WORKING + 이슈 키면 세션 상태 파일에 키와 시각 0 을 적고, IDLE 이면 지운다 — Works 가 띄운 AI 가 아니어도 적는다 (WP-2353)', () => {
  const r = run('gw-status', ['WORKING', 'WP-2353']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'RUN\n');
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-2353\n0\n');
  assert.equal(statSync(hbFile()).mode & 0o777, 0o600);

  // 다른 이슈를 집으면 덮어쓰고 시각은 다시 0 이다.
  run('gw-status', ['WORKING', 'WP-9']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-9\n0\n');

  // 이슈 키 없는 WORKING·형식이 아닌 키는 옛 키 파일을 지운다(옛 이슈로 하트비트가 가지 않게).
  run('gw-status', ['WORKING', '']);
  assert.equal(existsSync(hbFile()), false);
  run('gw-status', ['WORKING', 'WP-9']);
  run('gw-status', ['WORKING', 'wp-1']);
  assert.equal(existsSync(hbFile()), false);

  const idle = run('gw-status', ['IDLE']);
  assert.equal(idle.stdout, 'RUN\n');
  assert.equal(existsSync(hbFile()), false);
});

test('gw-heartbeat-stamp: 상태 파일의 시각 줄만 고치고, 잘못된 키·시각은 건드리지 않고 조용히 종료 0 (WP-2353)', () => {
  run('gw-status', ['WORKING', 'WP-2353']);
  const ok = run('gw-heartbeat-stamp', ['WP-2353', '1700000000']);
  assert.equal(ok.status, 0);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-2353\n1700000000\n');

  // 형식이 아닌 이슈 키·시각은 파일을 바꾸지 않는다.
  const badKey = run('gw-heartbeat-stamp', ['wp-1"x', '1']);
  const badTime = run('gw-heartbeat-stamp', ['WP-2353', '12ab']);
  assert.deepEqual([badKey.status, badTime.status], [0, 0]);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-2353\n1700000000\n');
});

test('gw-heartbeat-stamp: 파일이 지워졌거나 다른 이슈 키로 바뀌었으면 되살리거나 덮어쓰지 않는다 (WP-2353 최종 리뷰)', () => {
  // IDLE 로 지워진 뒤 늦게 온 stamp — 파일을 되살리지 않는다.
  run('gw-status', ['WORKING', 'WP-1']);
  run('gw-status', ['IDLE']);
  run('gw-heartbeat-stamp', ['WP-1', '1700000000']);
  assert.equal(existsSync(hbFile()), false);

  // 다른 이슈를 집은 뒤 늦게 온 옛 이슈 stamp — 새 이슈 줄을 덮어쓰지 않는다.
  run('gw-status', ['WORKING', 'WP-2']);
  run('gw-heartbeat-stamp', ['WP-1', '1700000000']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-2\n0\n');
});

test('gw-status: 같은 이슈 키로 다시 WORKING 이면 마지막 하트비트 시각을 0 으로 덮지 않는다 (WP-2353 리뷰 후속)', () => {
  run('gw-status', ['WORKING', 'WP-2353']);
  run('gw-heartbeat-stamp', ['WP-2353', '1700000000']);
  run('gw-status', ['WORKING', 'WP-2353']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-2353\n1700000000\n');
  // 다른 이슈면 0 부터 다시.
  run('gw-status', ['WORKING', 'WP-9']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-9\n0\n');
});

test('gw-status: BLOCKED 는 옛 키 파일을 지워 다음 IDLE 까지 옛 이슈로 하트비트가 가지 않게 한다 (WP-2353 리뷰 후속)', () => {
  run('gw-status', ['WORKING', 'WP-1']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-1\n0\n');
  const r = run('gw-status', ['BLOCKED', 'WP-1']);
  assert.equal(r.status, 0);
  assert.equal(existsSync(hbFile()), false);
  // 막힌 뒤 다시 일을 잡으면 다시 적는다.
  run('gw-status', ['WORKING', 'WP-1']);
  assert.equal(readFileSync(hbFile(), 'utf8'), 'WP-1\n0\n');
});

test('gw-status: 세션을 못 찾으면(실행기 조상 없음) 상태 파일 없이 그대로 RUN 종료 0 (WP-2353)', () => {
  setTable([['500', '1', 'Thu Oct 15 06:40:01 2026', 'sh gw-status']]);
  const r = run('gw-status', ['WORKING', 'WP-1']);
  assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
  assert.equal(existsSync(join(home, '.genia-works', 'heartbeat')), false);
});

test('gw-heartbeat: AI 키·워크스페이스 헤더로 PUT /agent-runtime/me/heartbeat 를 보내고 본문은 {"issueKey"} — 키는 내지 않는다 (WP-2353)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 204, body: '' });
  try {
    const r = await runAsync('gw-heartbeat', ['WP-2353'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_WORKS_TENANT: '3' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    const [q] = srv.reqs;
    assert.equal(q.method, 'PUT');
    assert.equal(q.url, '/api/v1/agent-runtime/me/heartbeat');
    assert.equal(q.headers.authorization, 'Bearer ak_FAKE_DEV');
    assert.equal(q.headers['x-on-behalf-of-tenant'], '3');
    assert.deepEqual(JSON.parse(q.body), { issueKey: 'WP-2353' });
  } finally {
    srv.close();
  }
});

test('gw-heartbeat: 실패(옛 서버 404·닿지 못함)는 한 줄만 알리고, 키 없음·잘못된 이슈 키는 보내지 않고 조용히 — 모두 종료 0 (WP-2353)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const srv = await fakeStatusServer({ status: 404, body: '' });
  try {
    const old = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url });
    assert.equal(old.status, 0);
    assert.match(old.stderr, /^gw-heartbeat: .*404/);
    assert.doesNotMatch(old.stdout + old.stderr, /ak_FAKE_DEV/);

    const bad = await runAsync('gw-heartbeat', ['wp-1"x'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url });
    const noKey = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_API_URL: srv.url });
    assert.deepEqual([bad.status, bad.stderr, noKey.status, noKey.stderr], [0, '', 0, '']);
    assert.equal(srv.reqs.length, 1);
  } finally {
    srv.close();
  }
  const down = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' });
  assert.equal(down.status, 0);
  assert.match(down.stderr, /^gw-heartbeat: /);
});

test('gw-heartbeat: GW_HEARTBEAT_OK_FILE 은 응답 200·204 일 때만 만들고, 실패·키 없음·잘못된 이슈 키에서는 만들지 않는다 (WP-2715 리뷰 후속)', async () => {
  run('gw-keys', ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n' });
  const dir = jobTmp('gw-okfile-');
  const ok = join(dir, 'WP-1.hb.ok');
  const okSrv = await fakeStatusServer({ status: 204, body: '' });
  const failSrv = await fakeStatusServer({ status: 404, body: '' });
  try {
    const bad = await runAsync('gw-heartbeat', ['wp-1"x'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: okSrv.url, GW_HEARTBEAT_OK_FILE: ok });
    const noKey = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_API_URL: okSrv.url, GW_HEARTBEAT_OK_FILE: ok });
    const fail = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: failSrv.url, GW_HEARTBEAT_OK_FILE: ok });
    assert.deepEqual([bad.status, noKey.status, fail.status], [0, 0, 0]);
    assert.equal(existsSync(ok), false);
    const good = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: okSrv.url, GW_HEARTBEAT_OK_FILE: ok });
    assert.deepEqual([good.status, good.stdout, good.stderr], [0, '', '']);
    assert.equal(existsSync(ok), true);
    // 성공 기록을 쓸 수 없어도(폴더 없음) 종료 0 이고 오류 줄을 내지 않는다 — 오류 줄이 .hb 로 가면 성공한 하트비트가 실패로 보인다.
    const unwritable = await runAsync('gw-heartbeat', ['WP-1'], { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: okSrv.url, GW_HEARTBEAT_OK_FILE: join(dir, 'no-such-dir', 'WP-1.hb.ok') });
    assert.deepEqual([unwritable.status, unwritable.stdout, unwritable.stderr], [0, '', '']);
  } finally {
    okSrv.close();
    failSrv.close();
  }
});

// ---------------------------------------------------------------- gw-heartbeat-turn (WP-2354)

/** gw-heartbeat-turn 을 가짜 gw-heartbeat(받은 인자를 calls 파일에 적는다)와 같은 폴더에 복사해 돌린다. */
function runTurn(args) {
  const dir = join(dirname(table), 'turn-scripts');
  mkdirSync(dir, { recursive: true });
  for (const f of ['gw-heartbeat-turn', 'gw-lib.sh']) cpSync(join(scripts, f), join(dir, f));
  writeFileSync(join(dir, 'gw-heartbeat'), '#!/bin/sh\necho "$1" >> "' + join(dirname(table), 'calls') + '"\n', { mode: 0o755 });
  const r = spawnSync(join(dir, 'gw-heartbeat-turn'), args, {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_PRUNE_PS_ONLY: '1' },
  });
  const calls = existsSync(join(dirname(table), 'calls')) ? readFileSync(join(dirname(table), 'calls'), 'utf8').trim().split('\n') : [];
  return { status: r.status, calls };
}

/** 하트비트 상태 파일 하나를 만든다 — 이름은 "<pid>-<시작시각>", 내용은 "<이슈 키>\n0\n". */
function putHb(pid, content) {
  const d = join(home, '.genia-works', 'heartbeat');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `${pid}-Thu_Oct_15_06_00_00_2026`), content);
}

test('gw-heartbeat-turn: 인자 pid 와 같거나 그 자손인 세션의 이슈 키로만 gw-heartbeat 를 부른다 (WP-2354)', () => {
  setTable([
    ['300', '1', 'Thu Oct 15 06:00:00 2026', 'sh runner'],
    ['310', '300', 'Thu Oct 15 06:00:00 2026', 'node mid'],
    ['320', '310', 'Thu Oct 15 06:00:00 2026', 'opencode run'],
    ['900', '1', 'Thu Oct 15 06:00:00 2026', 'claude other'],
  ]);
  putHb(300, 'WP-1\n0\n');
  putHb(320, 'WP-2\n0\n');
  putHb(900, 'WP-3\n0\n');
  const r = runTurn(['300']);
  assert.equal(r.status, 0);
  assert.deepEqual(r.calls.sort(), ['WP-1', 'WP-2']);
});

test('gw-heartbeat-turn: pid 가 재사용돼 시작 시각이 다른 옛 세션의 파일에는 보내지 않는다 (WP-2354 리뷰 후속)', () => {
  // 파일 이름의 시작 시각(Thu Oct 15 06:00:00)과 지금 pid 300 의 시작 시각(Fri Oct 16 07:00:00)이 다르다 — 옛 세션이 죽고 pid 가 다시 쓰였다.
  setTable([['300', '1', 'Fri Oct 16 07:00:00 2026', 'sh runner']]);
  putHb(300, 'WP-1\n0\n');
  assert.deepEqual(runTurn(['300']), { status: 0, calls: [] });
  // 시작 시각이 같으면 그대로 보낸다.
  setTable([['300', '1', 'Thu Oct 15 06:00:00 2026', 'sh runner']]);
  assert.deepEqual(runTurn(['300']), { status: 0, calls: ['WP-1'] });
});

test('gw-heartbeat-turn: 숫자 아닌 인자·파일 없음·이슈 키 형식 아님·죽은 세션은 부르지 않고 종료 0 (WP-2354)', () => {
  setTable([['300', '1', 'Thu Oct 15 06:00:00 2026', 'sh runner']]);
  assert.deepEqual(runTurn(['abc']), { status: 0, calls: [] });
  assert.deepEqual(runTurn([]), { status: 0, calls: [] });
  assert.deepEqual(runTurn(['300']), { status: 0, calls: [] });
  putHb(300, 'wp-1"x\n0\n');
  assert.deepEqual(runTurn(['300']), { status: 0, calls: [] });
  // ps 표에 없는 세션(죽음)의 파일은 건너뛴다.
  putHb(777, 'WP-5\n0\n');
  assert.deepEqual(runTurn(['777']), { status: 0, calls: [] });
});

// ---------------------------------------------------------------- gw_dir_lock EXIT trap 소유 확인 (WP-2425)

/** gw_dir_lock 으로 잠금을 잡고 owner 를 아래 후처리로 만진 뒤 끝나는 sh 를 돌리고, 끝난 뒤 잠금 폴더와 owner 를 돌려준다. */
function runLockScript(after) {
  const lock = join(dirname(table), 'x.lock');
  const r = spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_dir_lock "$2"' + after, 'sh', scripts, lock], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table },
  });
  const owner = existsSync(join(lock, 'owner')) ? readFileSync(join(lock, 'owner'), 'utf8').trim() : null;
  return { status: r.status, exists: existsSync(lock), owner };
}

test('gw_dir_lock: 넘겨받힌 옛 주인이 끝나도 새 주인의 잠금은 남는다 (WP-2425)', () => {
  // 잡은 뒤 다른 프로세스가 잠금을 넘겨받아 owner 를 바꾼 상황 — 옛 주인의 EXIT trap 이 새 주인의 폴더를 지우면 안 된다.
  const r = runLockScript(' && echo other-key > "$2/owner"');
  assert.equal(r.status, 0);
  assert.equal(r.exists, true);
  assert.equal(r.owner, 'other-key');
});

test('gw_dir_lock: 내 잠금은 끝날 때 풀린다 (WP-2425)', () => {
  const r = runLockScript('');
  assert.equal(r.status, 0);
  assert.equal(r.exists, false);
});

test('gw_dir_lock: owner 가 빈 잠금은 옛 주인이 끝나도 지우지 않는다 (WP-2434)', () => {
  // 잡은 뒤 다른 프로세스가 owner 를 비운 채 잠금을 넘겨받는 중인 상황 — 빈 owner 를 내 잠금으로 보고 지우면 새 주인의 폴더를 지운다.
  const r = runLockScript(' && : > "$2/owner"');
  assert.equal(r.status, 0);
  assert.equal(r.exists, true);
  assert.equal(r.owner, '');
});

test('gw_dir_lock: owner 쓰기가 실패하면 잠금을 남기지 않고 1 을 돌려준다 (WP-2434)', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gw-dirlock-')), 'L');
  // printf 를 실패하는 함수로 덮어 owner 쓰기 실패를 흉내 낸다.
  const r = dirLockSh('printf() { return 1; }; gw_dir_lock "$2"; echo "rc=$?"', [lock]);
  assert.match(r.stdout, /rc=1/);
  assert.equal(existsSync(lock), false);
});

test('gw_dir_lock: owner 쓰기가 0 을 돌려줘도 내용이 비면 잠금을 남기지 않고 1 을 돌려준다 (WP-2434)', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gw-dirlock-')), 'L');
  // printf 를 아무것도 쓰지 않고 성공하는 함수로 덮어 디스크 가득 때 내용이 빠진 쓰기를 흉내 낸다.
  const r = dirLockSh('printf() { return 0; }; gw_dir_lock "$2"; echo "rc=$?"', [lock]);
  assert.match(r.stdout, /rc=1/);
  assert.equal(existsSync(lock), false);
});

test('gw_dir_lock: owner 파일이 없어진 잠금도 옛 주인이 지우지 않는다 (WP-2434)', () => {
  const r = runLockScript(' && rm -f "$2/owner"');
  assert.equal(r.status, 0);
  assert.equal(r.exists, true);
});

test('gw_dir_lock: 잡은 뒤 다른 잠금 시도가 실패해도 내 잠금은 끝날 때 풀린다 (WP-2434)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-dirlock-'));
  const a = join(dir, 'A');
  const b = join(dir, 'B');
  // B 는 이 node 프로세스(살아 있음)가 잡은 잠금 — 두 번째 시도는 실패하지만 전역(내 키·폴더)을 덮어 A 를 못 풀게 되면 안 된다.
  mkdirSync(b);
  writeFileSync(join(b, 'owner'), `${process.pid}\n`);
  const r = dirLockSh('gw_dir_lock "$2" && { gw_dir_lock "$3" || true; }', [a, b]);
  assert.equal(r.status, 0);
  assert.equal(existsSync(a), false);
  assert.equal(existsSync(b), true);
});

// WP-2713: 하위 셸 `( … )` 안에서도 owner 는 그 하위 셸의 키여야 한다 — $$ 는 바깥 셸이라 하위 셸이 죽어도 넘겨받지 못한다.
for (const shell of ['sh', 'bash']) {
  const suffix = shell === 'bash' ? '(bash, WP-2713)' : '(WP-2713)';
  test(`gw_dir_lock: 하위 셸에서 잡은 잠금의 owner 는 그 하위 셸의 키다 ${suffix}`, () => {
    const lock = join(mkdtempSync(join(tmpdir(), 'gw-dirlock-')), 'L');
    const r = dirLockSh('( gw_dir_lock "$2" && echo "owner=$(cat "$2/owner")" && echo "sub=$(gw_self_pid)" ); echo "outer=$$"', [lock], {}, shell);
    const owner = r.stdout.match(/owner=(\S+)/)[1];
    const sub = r.stdout.match(/sub=(\d+)/)[1];
    const outer = r.stdout.match(/outer=(\d+)/)[1];
    assert.notEqual(sub, outer);
    assert.ok(owner === sub || owner.startsWith(`${sub}-`), owner);
    assert.ok(!(owner === outer || owner.startsWith(`${outer}-`)), owner);
  });
}

test('gw_dir_lock: 잠금을 쥔 하위 셸이 SIGKILL 로 죽으면 바깥 셸이 살아 있어도 넘겨받는다 (WP-2713)', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gw-dirlock-')), 'L');
  const r = dirLockSh('( gw_dir_lock "$2" && kill -9 "$(gw_self_pid)" ); gw_dir_lock "$2"; echo "rc=$?"; echo "owner=$(cat "$2/owner")"; echo "outer=$$"', [lock]);
  assert.match(r.stdout, /rc=0/);
  const owner = r.stdout.match(/owner=(\S+)/)[1];
  const outer = r.stdout.match(/outer=(\d+)/)[1];
  assert.ok(owner === outer || owner.startsWith(`${outer}-`), owner);
});

test('gw_dir_lock: 보통 호출의 owner 는 지금처럼 그 셸의 키다 (WP-2713)', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gw-dirlock-')), 'L');
  const r = dirLockSh('gw_dir_lock "$2" && echo "owner=$(cat "$2/owner")"; echo "me=$$"', [lock]);
  const owner = r.stdout.match(/owner=(\S+)/)[1];
  const me = r.stdout.match(/me=(\d+)/)[1];
  assert.ok(owner === me || owner.startsWith(`${me}-`), owner);
});

// WP-2421: gw_dir_lock 넘겨받기 — 낡은 판단으로 산 잠금을 지우지 않고 한 번에 한 대기자만 잡는다.
function dirLockSh(script, args, extra = {}, shell = 'sh') {
  return spawnSync(shell, ['-c', `. "$1/gw-lib.sh"; ${script}`, shell, scripts, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home },
    ...extra,
  });
}

function dirLockFixture(owner) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-dirlock-'));
  const lock = join(dir, 'L');
  mkdirSync(lock);
  if (owner !== undefined) writeFileSync(join(lock, 'owner'), `${owner}\n`);
  return { dir, lock };
}

// 이미 끝난 자식 프로세스의 pid — 「죽은 주인」을 999999 같은 짐작 대신 쓰기 직전에 실제로 죽은 pid 로 만든다(kill -0 이 실패하는지 확인)
function deadPid() {
  for (;;) {
    const { pid } = spawnSync('true');
    try {
      process.kill(pid, 0);
    } catch {
      return String(pid);
    }
  }
}

// 넘겨받기 표지(<잠금>.tk-<주인 값>)가 하나도 남지 않았는지
function markersLeft(lock) {
  return readdirSync(dirname(lock)).filter((n) => n.startsWith(`${basename(lock)}.tk-`));
}

// 마지막으로 바뀐 시각을 2분 전으로 — 「1분 넘음」 판정을 태운다
// 링크면 링크 자신의 시각을 바꾼다(lutimes — 일반 파일·폴더에는 utimes 와 같다)
function backdateTwoMinutes(path) {
  const old = new Date(Date.now() - 120_000);
  lutimesSync(path, old, old);
}

// 여러 프로세스가 동시에 gw_dir_lock 을 잡게 하고 잡은 동안의 기록(+ 잡음, - 풂)을 돌려준다 — 겹치면 ++ 가 나온다
async function runLockers(lock, dir, n = 8) {
  const log = join(dir, 'log');
  writeFileSync(log, '');
  const script = '. "$1/gw-lib.sh"; gw_dir_lock "$2" 100 && { printf + >> "$3"; sleep 0.1; printf - >> "$3"; }';
  await Promise.all(Array.from({ length: n }, () =>
    new Promise((resolve) => {
      spawn('sh', ['-c', script, 'sh', scripts, lock, log], { env: { PATH: process.env.PATH, HOME: home } }).on('close', resolve);
    }),
  ));
  return readFileSync(log, 'utf8');
}

test('dirLock_takeoverKeepsALiveLockSeenAsDead: 처음 본 값과 owner 가 달라졌으면 지우지 않는다', () => {
  const dead = deadPid();
  const { lock } = dirLockFixture(process.pid);
  const r = dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, dead]);
  assert.equal(r.status, 1);
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8').trim(), String(process.pid));
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_takeoverRemovesTheSameDeadLock: 같은 값이면 지우고 넘겨받기 표지도 푼다', () => {
  const dead = deadPid();
  const { lock } = dirLockFixture(dead);
  const r = dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, dead]);
  assert.equal(r.status, 0);
  assert.equal(existsSync(lock), false);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_staleTakeoverIsCleared: 키 없이 1분 넘은 넘겨받기 표지는 치우고, 방금 것이면 물러난다', () => {
  const dead = deadPid();
  const stale = dirLockFixture(dead);
  mkdirSync(`${stale.lock}.tk-${dead}`);
  backdateTwoMinutes(`${stale.lock}.tk-${dead}`);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" "$3"', [stale.lock, dead]).status, 0);
  assert.equal(existsSync(stale.lock), false);
  const fresh = dirLockFixture(dead);
  mkdirSync(`${fresh.lock}.tk-${dead}`);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" "$3"', [fresh.lock, dead]).status, 1);
  assert.equal(existsSync(fresh.lock), true);
});

test('dirLock_concurrentTakeoverOnlyOneHolds: 죽은 주인 잠금을 여럿이 동시에 넘겨받아도 겹쳐 잡지 않는다', async () => {
  const dead = deadPid();
  const { dir, lock } = dirLockFixture(dead);
  const text = await runLockers(lock, dir);
  assert.match(text, /^(\+-)+$/);
  assert.equal(text.length, 16);
});

test('dirLock_takeoverOwnerlessRespectsOneMinute: 주인 없는 잠금은 1분 넘게 그대로일 때만 넘겨받는다', () => {
  const { lock } = dirLockFixture();
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" ""', [lock]).status, 1);
  assert.equal(existsSync(lock), true);
  backdateTwoMinutes(lock);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" ""', [lock]).status, 0);
  assert.equal(existsSync(lock), false);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_leadingZeroTriesWaitsWithoutArithmeticError: 앞자리 0 횟수를 10진수로 읽고 숫자 아님은 0 으로 본다', () => {
  for (const shell of ['sh', 'bash']) {
    const { lock } = dirLockFixture(process.pid);
    const run = (tries) => {
      const t0 = Date.now();
      const r = dirLockSh(`gw_dir_lock "$2" ${tries}`, [lock], { timeout: 10000 }, shell);
      return { r, ms: Date.now() - t0 };
    };
    const zero = run('08');
    assert.equal(zero.r.status, 1, shell);
    assert.equal(zero.r.stderr, '', shell);
    assert.ok(zero.ms >= 700, `${shell} ${zero.ms}ms`);
    const abc = run('abc');
    assert.equal(abc.r.status, 1, shell);
    assert.equal(abc.r.stderr, '', shell);
  }
});

test('dirLock_takeoverOfAlreadyRemovedLockReturnsZero: 이미 풀려 없는 잠금은 바쁨이 아니라 0 으로 돌려준다', () => {
  const dead = deadPid();
  const dir = mkdtempSync(join(tmpdir(), 'gw-dirlock-'));
  const lock = join(dir, 'L');
  const r = dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, dead]);
  assert.equal(r.status, 0);
  assert.equal(existsSync(lock), false);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_staleNonDirectoryLockPathIsTakenOverWithoutSpinning: 잠금 자리에 1분 넘은 일반 파일이 있으면 헛돌지 않고 지운 뒤 잡는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-dirlock-'));
  const lock = join(dir, 'L');
  writeFileSync(lock, '');
  backdateTwoMinutes(lock);
  // 옛 판정(폴더 없음 = 이미 풀림)이면 mkdir 실패 → 넘겨받기 0 → 다시 mkdir 실패로 끝없이 돈다 — 제한 시간으로 잡아낸다
  const r = dirLockSh('gw_dir_lock "$2" && [ -d "$2" ]', [lock], { timeout: 5_000 });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_takeoverMarkerOfDeadHolderIsClearedAtOnce: 넘겨받기 표지를 쥔 쪽이 죽었으면 1분을 기다리지 않고 바로 치운다', () => {
  const dead = deadPid();
  const { lock } = dirLockFixture(dead);
  mkdirSync(`${lock}.tk-${dead}`);
  writeFileSync(join(`${lock}.tk-${dead}`, 'owner'), `${dead}\n`);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, dead]).status, 0);
  assert.equal(existsSync(lock), false);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_takeoverMarkerOfLiveHolderIsKeptEvenWhenOld: 넘겨받기 표지를 쥔 쪽이 살아 있으면 오래돼도(멈춤·잠자기) 치우지 않는다', () => {
  const dead = deadPid();
  const { lock } = dirLockFixture(dead);
  mkdirSync(`${lock}.tk-${dead}`);
  writeFileSync(join(`${lock}.tk-${dead}`, 'owner'), `${process.pid}\n`);
  backdateTwoMinutes(`${lock}.tk-${dead}`);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, dead]).status, 1);
  assert.equal(existsSync(lock), true);
  assert.equal(readFileSync(join(`${lock}.tk-${dead}`, 'owner'), 'utf8').trim(), String(process.pid));
});

test('dirLock_takeoverRechecksTheOwnerIsStillDead: 죽었다고 본 주인이 넘겨받기 안에서 다시 보니 살아 있으면 지우지 않는다', () => {
  const { lock } = dirLockFixture(process.pid);
  assert.equal(dirLockSh('gw_dir_lock_takeover "$2" "$3"', [lock, String(process.pid)]).status, 1);
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8').trim(), String(process.pid));
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_staleBrokenSymlinkLockPathIsTakenOver: 잠금 자리에 1분 넘은 끊어진 링크가 있으면 지운 뒤 잡는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-dirlock-'));
  const lock = join(dir, 'L');
  symlinkSync(join(dir, 'nowhere'), lock);
  backdateTwoMinutes(lock);
  const r = dirLockSh('gw_dir_lock "$2" && [ -d "$2" ]', [lock], { timeout: 5_000 });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0);
});

test('dirLock_triesWithSurroundingSpacesStillWait: 횟수 앞뒤 공백은 떼고 그만큼 기다린다', () => {
  const { lock } = dirLockFixture(process.pid);
  const t0 = Date.now();
  const r = dirLockSh('gw_dir_lock "$2" " 3 "', [lock]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '');
  assert.ok(Date.now() - t0 >= 250, `${Date.now() - t0}ms`);
});

test('dirLock_concurrentTakeoverWithDeadMarkerHolderOnlyOneHolds: 넘겨받기 표지를 쥔 쪽이 죽은 채 남아도 여럿 중 한쪽씩만 잡는다', async () => {
  const dead = deadPid();
  const holder = deadPid();
  const { dir, lock } = dirLockFixture(dead);
  mkdirSync(`${lock}.tk-${dead}`);
  writeFileSync(join(`${lock}.tk-${dead}`, 'owner'), `${holder}\n`);
  const text = await runLockers(lock, dir);
  assert.match(text, /^(\+-)+$/);
  assert.equal(text.length, 16);
});

test('dirLock_selfKeyStaysAliveAfterReturn: gw_self_key 가 담은 키는 부른 셸이 살아 있는 동안 산 것으로 보인다', () => {
  const r = dirLockSh('gw_self_key; sleep 0.3; if gw_owner_alive "$_gw_self_key"; then echo alive; else echo dead; fi', [], {
    timeout: 10000,
  });
  assert.equal(r.stdout.trim(), 'alive');
  const sub = dirLockSh('( gw_self_key; sleep 0.3; if gw_owner_alive "$_gw_self_key"; then echo alive; else echo dead; fi )', [], {
    timeout: 10000,
  });
  assert.equal(sub.stdout.trim(), 'alive');
});

test('dirLock_takeoverMarkerKeyIsAliveWhileHeld: 넘겨받기 함수가 표지에 적은 키는 쥔 동안 산 것이라 둘째 대기자가 빼앗지 않는다', () => {
  const dead = deadPid();
  const { lock } = dirLockFixture(dead);
  // 표지 안의 재확인(gw_owner_stale 잠금 경로) 때, 첫째가 표지를 쥔 채로 따로 띄운 sh(둘째 대기자)가 같은 잠금을 넘겨받으려 한다 —
  // 표지 키가 산 것이면 둘째는 바쁨(1)으로 물러나야 한다.
  const script = [
    'gw_owner_stale() {',
    '  if [ "$1" = "$L" ]; then',
    '    k=$(cat "$L.tk-$2/owner")',
    '    if gw_owner_alive "$k"; then echo marker-alive; else echo marker-dead; fi',
    '    if sh -c \'. "$1/gw-lib.sh"; gw_dir_lock_takeover "$2" "$3"\' sh "$LIB" "$L" "$2"; then echo second-took; else echo second-backed-off; fi',
    '    ! gw_owner_alive "$2"',
    // 표지 쪽 판정은 원래 gw_owner_stale 과 같게 — 둘째 대기자가 표지 주인을 보는 길
    '  elif [ -n "$2" ]; then',
    '    ! gw_owner_alive "$2"',
    '  else',
    '    gw_older_than_1min "$1"',
    '  fi',
    '}',
    'LIB="$1"',
    'L="$2"',
    'gw_dir_lock_takeover "$L" "$3"; echo "rc=$?"',
  ].join('\n');
  const r = dirLockSh(script, [lock, dead], { timeout: 10000 });
  assert.equal(r.stdout.trim().split('\n').join(' '), 'marker-alive second-backed-off rc=0');
  assert.equal(existsSync(lock), false);
  assert.deepEqual(markersLeft(lock), []);
});

test('dirLock_selfPidIsTheSubshellsOwn: 하위 셸 안의 넘겨받기 표지 주인은 바깥 셸이 아닌 그 하위 셸이다', () => {
  const r = dirLockSh('( echo "$(gw_self_pid) $$" ); true', []);
  const [self, outer] = r.stdout.trim().split(' ');
  assert.notEqual(self, outer);
  const top = dirLockSh('echo "$(gw_self_pid) $$"', []);
  const [a, b] = top.stdout.trim().split(' ');
  assert.equal(a, b);
});

// ---------------------------------------------------------------- <MAIN> 경로 검사 (WP-3038)
// 한 실행기가 글자 "MAIN" 을 그대로 넘겨 저장소 아래 MAIN/ 폴더가 생긴 적이 있다 — 절대 경로의 main 폴더가 아니면 파일을 만들기 전에 거절한다.

/** git 저장소(커밋 하나) 폴더 — 검사를 통과하는 정상 MAIN. */
function chkTmp(prefix = 'gw-chk-') {
  return jobTmp(prefix); // 파일 끝 after() 가 지운다(워크트리는 폴더째)
}

function mainRepo(prefix = 'gw-chk-') {
  const dir = gitMain(prefix);
  git('-C', dir, 'commit', '--allow-empty', '-qm', 'init');
  return dir;
}

test('loop-lock acquire: 상대 경로 MAIN 이면 exit 2 이고 MAIN/ 을 만들지 않는다 (WP-3038)', () => {
  const cwd = chkTmp();
  const r = spawnSync(join(scripts, 'loop-lock'), ['acquire', 'MAIN'], { cwd, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_START_PID: '500', GW_PRUNE_PS_ONLY: '1' } });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /MAIN 이 저장소의 main 폴더 절대 경로가 아닙니다/);
  assert.equal(existsSync(join(cwd, 'MAIN')), false);
});

test('loop-lock acquire: git 저장소가 아닌 절대 경로·워크트리 경로면 exit 2, .work-loop 을 만들지 않는다 (WP-3038)', () => {
  const plain = chkTmp();
  const r1 = lock('acquire', plain);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /git 저장소가 아님 — .*fatal/);
  assert.equal(existsSync(join(plain, '.work-loop')), false);

  const main = mainRepo();
  const wtree = join(main, 'wt');
  git('-C', main, 'worktree', 'add', '-q', wtree);
  const r2 = lock('acquire', wtree);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /main 폴더가 아님/);
  assert.equal(existsSync(join(wtree, '.work-loop')), false);
  assert.equal(lock('status', join(main, 'nope')).status, 2);
});

test('loop-lock acquire: --separate-git-dir 로 만든 저장소의 작업 폴더는 받는다 (WP-3038)', () => {
  const work = chkTmp();
  const gitdir = chkTmp();
  git('init', '-q', '--separate-git-dir', join(gitdir, 'g'), work);
  const r = lock('acquire', work);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'ok');
});

test('loop-lock acquire: 심볼릭 링크로 가리킨 main 폴더는 받는다 (WP-3038)', () => {
  const main = mainRepo();
  const link = join(chkTmp(), 'link');
  symlinkSync(main, link);
  const r = lock('acquire', link);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'ok');
});

test('bg-job status: 상대 경로 MAIN 이면 exit 2, 아무것도 만들지 않는다 (WP-3038)', () => {
  const cwd = chkTmp();
  const r = spawnSync(join(scripts, 'bg-job'), ['status', 'MAIN', 'WP-1'], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /MAIN 이 저장소의 main 폴더 절대 경로가 아닙니다/);
  assert.deepEqual(readdirSync(cwd), []);
});


// WP-3038 리뷰 반려 후속 — git 경고·옛 git·GIT_* 환경
/** 진짜 git 앞에 끼우는 가짜 git 폴더 — body 는 sh 본문(진짜 git 은 REAL_GIT 로 부른다). */
function fakeGitDir(body) {
  const dir = jobTmp('gw-fakegit-');
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(dir, 'git'), '#!/bin/sh\nREAL_GIT=' + real + '\n' + body + '\n', { mode: 0o755 });
  return dir;
}

function loopLockStatus(main, pathPrefix, extraEnv = {}) {
  return spawnSync(join(scripts, 'loop-lock'), ['status', main], {
    encoding: 'utf8',
    env: { PATH: `${pathPrefix ? pathPrefix + ':' : ''}${bin}:${process.env.PATH}`, HOME: home, FAKE_PS_TABLE: table, GW_PRUNE_PS_ONLY: '1', ...extraEnv },
  });
}

test('gw_check_main: git 이 경고만 내고 성공하면 진짜 MAIN 을 받는다 (WP-3038)', () => {
  const main = mainRepo();
  const fake = fakeGitDir('echo "warning: unable to access /x/.gitconfig: Permission denied" >&2\nexec "$REAL_GIT" "$@"');
  const r = loopLockStatus(main, fake);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'free');
});

test('gw_check_main: git 2.31 미만(--path-format 을 그대로 되돌림)이면 「git 2.31 이상 필요」로 거절한다 (WP-3038)', () => {
  const main = mainRepo();
  const fake = fakeGitDir('printf "%s\\n" --path-format=absolute .git .git');
  const r = loopLockStatus(main, fake);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /git 2\.31 이상 필요/);
});

test('gw_check_main: git 이 실패하면 stderr 첫 줄을 까닭에 붙인다 (WP-3038)', () => {
  const dir = jobTmp('gw-chk-nogit-');
  const r = loopLockStatus(dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /git 저장소가 아님 — .*fatal/);
});

test('gw_check_main: GIT_DIR 이 다른 저장소를 가리켜도(훅 안) 받은 MAIN 을 판정한다 (WP-3038)', () => {
  const main = mainRepo();
  const other = mainRepo();
  const ok = loopLockStatus(main, '', { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other });
  assert.equal(ok.status, 0, ok.stderr);
  const wt = join(jobTmp('gw-chk-wt-'), 'wt');
  git('-C', main, 'worktree', 'add', '-q', '--detach', wt);
  const bad = loopLockStatus(wt, '', { GIT_DIR: join(main, '.git') });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /main 폴더가 아님/);
});

test('gw_check_main: 통과하면 부른 셸의 GIT_* 저장소 지정을 지워 뒤 git 명령도 MAIN 을 다룬다 (WP-3038)', () => {
  const main = mainRepo();
  const other = mainRepo();
  const r = spawnSync('sh', ['-c', '. "$1/gw-lib.sh"; gw_check_main "$2" && git -C "$2" rev-parse --show-toplevel', 'sh', scripts, main], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(realpathSync(r.stdout.trim()), realpathSync(main));
});
