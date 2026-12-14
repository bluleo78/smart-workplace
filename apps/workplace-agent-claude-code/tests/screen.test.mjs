// agent-screen 테스트(WP-1277) — 진짜 tmux 를 테스트마다 격리한 서버(-L)로 띄워 보기 세션·읽기 전용·창 고르기·정리를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const here = dirname(fileURLToPath(import.meta.url));
const screen = join(here, '..', 'bin', 'agent-screen');
let seq = 0;

/** 격리 tmux 와 AI 세션(창 WP·events, 240x60) 하나를 준비한다. AI 이름에 . 이 있어도 tmux 이름 규칙(. → _)대로 찾는지 함께 본다. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gw-screen-'));
  const sock = `gwscreen-${process.pid}-${++seq}`;
  const wrapper = join(root, 'tmux');
  writeFileSync(wrapper, `#!/bin/sh\nexec tmux -L ${sock} -f /dev/null "$@"\n`);
  chmodSync(wrapper, 0o755);
  const tmux = (...a) => spawnSync(wrapper, a, { encoding: 'utf8' });
  tmux('new-session', '-d', '-s', 'kodi_dev', '-n', 'WP', '-x', '240', '-y', '60', 'sleep 600');
  tmux('new-window', '-d', '-t', '=kodi_dev:', '-n', 'events', 'sleep 600');
  t.after(() => tmux('kill-server'));
  const env = { PATH: process.env.PATH, HOME: root, GW_TMUX: wrapper, GENIA_AGENT_NAME: 'kodi.dev' };
  const run = (...a) => spawnSync(screen, a, { env, encoding: 'utf8' });
  return { tmux, run, env };
}

/** 가짜 터미널(script)로 attach 를 띄운다 — exec 의 tty 자리. env 로 환경변수를 덮어쓸 수 있다. */
function attach(f, args, env = {}) {
  return inTty(f, [screen, 'attach', ...args].map((a) => `'${a}'`).join(' '), env);
}

/** 가짜 터미널(script, 90x30)에서 셸 명령 한 줄을 돌린다 — macOS·리눅스의 script 인자 차이를 한곳에 둔다. */
function inTty(f, cmd, env = {}) {
  const line = `stty cols 90 rows 30; ${cmd}`;
  const argv = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', line] : ['-qc', line, '/dev/null'];
  return spawn('script', argv, { env: { ...f.env, ...env }, stdio: 'ignore' });
}

async function waitFor(fn, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = fn();
    if (v) return v;
    await sleep(100);
  }
  return fn();
}

test('windows: 창 번호·이름·크기·보는 창을 탭으로, 세션이 없으면 3', (t) => {
  const f = fixture(t);
  const r = f.run('windows');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), ['0\tWP\t240\t60\t1', '1\tevents\t240\t60\t0']);
  f.tmux('kill-session', '-t', '=kodi_dev');
  assert.equal(f.run('windows').status, 3);
});

test('attach: 읽기 전용 보기 세션 — 보는 동안 창이 관리자 크기를 따르고 AI 현재 창은 그대로, 끝나면 보기 세션을 지우고 크기를 되돌린다', async (t) => {
  const f = fixture(t);
  const p = attach(f, ['s-1']);
  t.after(() => p.kill());
  const flags = await waitFor(() => f.tmux('list-clients', '-F', '#{client_session} #{client_flags}').stdout.trim());
  assert.match(flags, /^gw-view-s-1 .*read-only/);
  // 보는 동안은 관리자 터미널(90x30, 보기 세션은 상태 줄을 끈다)에 맞춘다
  await waitFor(() => f.tmux('display-message', '-p', '-t', '=kodi_dev:0', '#{window_width}x#{window_height}').stdout.trim() === '90x30');

  assert.equal(f.run('select', 's-1', '1').status, 0);
  const lines = f.run('windows', 's-1').stdout.trim().split('\n');
  assert.deepEqual(lines, ['0\tWP\t90\t30\t0', '1\tevents\t90\t30\t1']);
  // AI 세션의 현재 창은 그대로
  assert.equal(f.tmux('display-message', '-p', '-t', '=kodi_dev:', '#{window_index}').stdout.trim(), '0');

  p.kill('SIGHUP');
  const gone = await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-1').status !== 0);
  assert.ok(gone, '보기 세션이 남았다');
  const restored = await waitFor(() => f.tmux('display-message', '-p', '-t', '=kodi_dev:0', '#{window_width}x#{window_height}').stdout.trim() === '240x60');
  assert.ok(restored, 'AI 창 크기가 되돌아오지 않았다');
});

test('attach --input: read-only 없이 붙고, 남은 보기 세션(붙은 클라이언트 없음)은 치운다', async (t) => {
  const f = fixture(t);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-old');
  // 치우는 것은 만든 지 기준 시간을 넘긴 것뿐이다 — 기준을 0 으로 내리고 1초 이상 묵힌다
  await sleep(1100);
  const p = attach(f, ['s-2', '--input', '--window', '1'], { GW_VIEW_STALE_SEC: '0' });
  t.after(() => p.kill());
  const flags = await waitFor(() => f.tmux('list-clients', '-F', '#{client_session} #{client_flags}').stdout.trim());
  assert.match(flags, /^gw-view-s-2 /);
  assert.doesNotMatch(flags, /read-only/);
  assert.equal(f.tmux('display-message', '-p', '-t', '=gw-view-s-2:', '#{window_index}').stdout.trim(), '1');
  assert.notEqual(f.tmux('has-session', '-t', '=gw-view-old').status, 0);
});

test('사용법: 세션 id·창 번호 형식이 아니면 2', (t) => {
  const f = fixture(t);
  assert.equal(f.run('attach', 'a;b').status, 2);
  assert.equal(f.run('select', 's-1', 'x').status, 2);
  assert.equal(f.run('nope').status, 2);
  // 칸 id 는 %숫자 만
  assert.equal(f.run('pane', 's-1', '3').status, 2);
  assert.equal(f.run('pane', 's-1', '%x').status, 2);
  assert.equal(f.run('panes', 'a;b').status, 2);
});

/** WP 창(0)에 칸을 하나 더 두고 칸 키를 단다 — [p0, p1] 칸 id 를 돌려준다. */
function splitWp(f) {
  f.tmux('split-window', '-d', '-t', '=kodi_dev:0', 'sleep 600');
  const [p0, p1] = f.tmux('list-panes', '-t', '=kodi_dev:0', '-F', '#{pane_id}').stdout.trim().split('\n');
  f.tmux('set-option', '-p', '-t', p0, '@gw_key', 'WP');
  f.tmux('set-option', '-p', '-t', p1, '@gw_key', 'WD');
  return [p0, p1];
}
const zoomed = (f, win = '=kodi_dev:0') => f.tmux('display-message', '-p', '-t', win, '#{window_zoomed_flag} #{pane_id}').stdout.trim();
const prev = (f) => f.tmux('show-options', '-w', '-v', '-t', '=kodi_dev:0', '@gw_view_prev').stdout.trim();

test('panes: 보기 세션 지금 창의 칸 id·키·보는 칸', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const p = attach(f, ['s-3']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-3').status === 0);
  const r = f.run('panes', 's-3');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [`${p0}\tWP\t1`, `${p1}\tWD\t0`]);
  f.tmux('kill-session', '-t', '=kodi_dev');
  assert.equal(f.run('panes', 's-3').status, 3);
});

test('pane: 고른 칸만 확대하고, 닫으면 확대와 원래 칸을 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const p = attach(f, ['s-3']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-3').status === 0);
  let r = f.run('pane', 's-3', p1);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(zoomed(f), `1 ${p1}`);
  assert.equal(prev(f), p0);
  // 다른 칸으로 바꿔도 원래 칸(p0)은 처음 것을 유지
  assert.equal(f.run('pane', 's-3', p0).status, 0);
  assert.equal(zoomed(f), `1 ${p0}`);
  assert.equal(prev(f), p0);
  p.kill('SIGHUP');
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '확대가 풀리지 않았다');
  assert.ok(await waitFor(() => prev(f) === ''), '@gw_view_prev 가 남았다');
});

test('pane: 다른 관리자가 아직 보고 있으면 한 명이 나가도 확대를 유지하고, 마지막이 나가면 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const a = attach(f, ['s-5']);
  const b = attach(f, ['s-6']);
  t.after(() => { a.kill(); b.kill(); });
  await waitFor(() => f.tmux('list-clients').stdout.trim().split('\n').filter(Boolean).length === 2);
  assert.equal(f.run('pane', 's-5', p1).status, 0);
  assert.equal(zoomed(f), `1 ${p1}`);
  a.kill('SIGHUP');
  assert.ok(await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-5').status !== 0), 's-5 보기 세션이 남았다');
  // s-6 이 아직 붙어 있으니 확대와 원래 칸 표시를 그대로 둔다
  assert.equal(zoomed(f), `1 ${p1}`);
  assert.equal(prev(f), p0);
  b.kill('SIGHUP');
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '마지막 관리자가 나갔는데 확대가 풀리지 않았다');
  assert.ok(await waitFor(() => prev(f) === ''), '@gw_view_prev 가 남았다');
});

test('select: 확대된 창을 떠나면 그 창을 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const p = attach(f, ['s-3']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-3').status === 0);
  assert.equal(f.run('pane', 's-3', p1).status, 0);
  assert.equal(f.run('select', 's-3', '1').status, 0);
  assert.equal(zoomed(f), `0 ${p0}`);
});

test('select: 다른 관리자가 그 창을 보고 있으면 떠나도 확대를 두고, leave 가 남은 보기 세션이 있으면 풀지 않는다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const a = attach(f, ['s-7']);
  const b = attach(f, ['s-8']);
  t.after(() => { a.kill(); b.kill(); });
  await waitFor(() => f.tmux('list-clients').stdout.trim().split('\n').filter(Boolean).length === 2);
  assert.equal(f.run('pane', 's-7', p1).status, 0);
  // s-8 이 창 0 을 보고 있으니 s-8 이 아닌 s-7 이 창을 떠나도 확대는 그대로다
  assert.equal(f.run('select', 's-7', '1').status, 0);
  assert.equal(zoomed(f), `1 ${p1}`);
  // 붙기 전의 보기 세션(입력 허용을 바꿔 다시 붙는 중)이 남아 있으면 마지막 관리자가 나가도 확대를 풀지 않는다
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-8-2');
  a.kill('SIGHUP');
  b.kill('SIGHUP');
  assert.ok(await waitFor(() => f.tmux('list-clients').stdout.trim() === ''), '클라이언트가 남았다');
  assert.ok(await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-8').status !== 0), 's-8 보기 세션이 남았다');
  assert.equal(zoomed(f), `1 ${p1}`);
  assert.equal(prev(f), p0);
});

test('attach --pane: 보기 세션을 만든 뒤 그 칸을 확대해 붙고, 없는 칸이면 확대 없이 붙는다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const p = attach(f, ['s-9', '--pane', p1]);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-9'));
  assert.ok(await waitFor(() => zoomed(f) === `1 ${p1}`), '고른 칸이 확대되지 않았다');
  assert.equal(prev(f), p0);
  p.kill('SIGHUP');
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '닫은 뒤 확대가 풀리지 않았다');
  const q = attach(f, ['s-10', '--pane', '%999']);
  t.after(() => q.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-10'), '없는 칸이면 붙지 못했다');
  assert.equal(zoomed(f), `0 ${p0}`);
});

test('leave: 닫는 중 신호가 또 와도 정리를 끝까지 해 확대를 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const p = attach(f, ['s-11']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-11').status === 0);
  assert.equal(f.run('pane', 's-11', p1).status, 0);
  // exec 가 끊길 때처럼 HUP 를 겹쳐 보낸다(가짜 터미널과 agent-screen 프로세스 양쪽)
  p.kill('SIGHUP');
  spawnSync('pkill', ['-HUP', '-f', 'agent-screen attach s-11']);
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '겹친 신호에 정리가 끊겨 확대가 남았다');
  assert.ok(await waitFor(() => prev(f) === ''), '@gw_view_prev 가 남았다');
});

test('leave: 다른 관리자가 다른 창을 보고 있어도 내가 확대하고 떠난 창은 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  const a = attach(f, ['s-12']);
  const b = attach(f, ['s-13', '--window', '1']);
  t.after(() => { a.kill(); b.kill(); });
  await waitFor(() => f.tmux('list-clients').stdout.trim().split('\n').filter(Boolean).length === 2);
  assert.equal(f.run('pane', 's-12', p1).status, 0);
  assert.equal(zoomed(f), `1 ${p1}`);
  // s-13 은 창 1 을 보고 있으니 s-12 가 나가면 아무도 보지 않는 창 0 의 확대를 푼다
  a.kill('SIGHUP');
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '다른 창을 보는 관리자가 있다고 확대가 남았다');
  assert.equal(prev(f), '');
});

test('pane: 보기 세션이 아직 없으면(다시 붙는 중) 생길 때까지 잠깐 기다렸다 확대한다', async (t) => {
  const f = fixture(t);
  const [, p1] = splitWp(f);
  const r = spawn(screen, ['pane', 's-14', p1], { env: f.env, stdio: 'ignore' });
  const done = new Promise((res) => r.on('exit', res));
  await sleep(500);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-14');
  f.tmux('set-option', '-t', '=gw-view-s-14:', '@gw_ready', '1');
  assert.equal(await done, 0);
  assert.equal(zoomed(f), `1 ${p1}`);
});

test('pane: 확대 잠금을 다른 정리가 쥐고 있으면 풀릴 때까지 기다린다', { skip: spawnSync('sh', ['-c', 'command -v flock']).status !== 0 && 'flock 없음' }, async (t) => {
  const f = fixture(t);
  const [, p1] = splitWp(f);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-15');
  f.tmux('set-option', '-t', '=gw-view-s-15:', '@gw_ready', '1');
  const tmp = mkdtempSync(join(tmpdir(), 'gw-lock-'));
  const env = { ...f.env, TMPDIR: tmp };
  // leave 가 확대를 푸는 중인 것처럼 같은 잠금 파일을 1초 쥔다
  const holder = spawn('flock', ['-x', join(tmp, 'gw-screen-kodi_dev.lock'), 'sleep', '1'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  await sleep(200);
  const started = Date.now();
  const r = spawnSync(screen, ['pane', 's-15', p1], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started >= 500, '잠금을 기다리지 않았다');
  assert.equal(zoomed(f), `1 ${p1}`);
});

test('pane: 칸 하나인 창은 확대하지 않고 0', async (t) => {
  const f = fixture(t);
  const p = attach(f, ['s-3']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-3').status === 0);
  assert.equal(f.run('select', 's-3', '1').status, 0);
  const id = f.tmux('list-panes', '-t', '=kodi_dev:1', '-F', '#{pane_id}').stdout.trim();
  const r = f.run('pane', 's-3', id);
  assert.equal(r.status, 0, r.stderr);
  assert.match(zoomed(f, '=kodi_dev:1'), /^0 /);
});

test('pane: 그 창에 없는 칸은 2', async (t) => {
  const f = fixture(t);
  splitWp(f);
  const p = attach(f, ['s-3']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-3').status === 0);
  assert.equal(f.run('pane', 's-3', '%999').status, 2);
});

test('attach 가 남은 확대를 되돌린다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  f.tmux('resize-pane', '-Z', '-t', p1);
  f.tmux('set-option', '-w', '-t', '=kodi_dev:0', '@gw_view_prev', p0);
  assert.equal(zoomed(f), `1 ${p1}`);
  const p = attach(f, ['s-4']);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => zoomed(f) === `0 ${p0}`), '남은 확대가 풀리지 않았다');
});

test('attach: 보기 세션에 상태 줄이 없고 AI 세션은 그대로', async (t) => {
  const f = fixture(t);
  const p = attach(f, ['s-5']);
  t.after(() => p.kill());
  await waitFor(() => f.tmux('has-session', '-t', '=gw-view-s-5').status === 0);
  assert.ok(await waitFor(() => f.tmux('show-options', '-v', '-t', '=gw-view-s-5:', 'status').stdout.trim() === 'off'));
  assert.notEqual(f.tmux('show-options', '-v', '-t', '=kodi_dev:', 'status').stdout.trim(), 'off');
});

const ready = (f, view) => f.tmux('show-options', '-v', '-t', `=${view}:`, '@gw_ready').stdout.trim();

test('attach: 창 선택·칸 확대를 마치면 보기 세션에 @gw_ready 1', async (t) => {
  const f = fixture(t);
  const [, p1] = splitWp(f);
  const p = attach(f, ['s-20', '--window', '0', '--pane', p1]);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-20'));
  assert.equal(ready(f, 'gw-view-s-20'), '1');
  assert.equal(zoomed(f), `1 ${p1}`);
  // 준비 표시는 보기 세션에만 단다
  assert.equal(ready(f, 'kodi_dev'), '');
});

test('attach: --pane 칸이 없어도 @gw_ready 는 단다', async (t) => {
  const f = fixture(t);
  splitWp(f);
  const p = attach(f, ['s-21', '--pane', '%999']);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-21'));
  assert.equal(ready(f, 'gw-view-s-21'), '1');
});

test('pane: 보기 세션이 있어도 준비 표시 전에는 확대하지 않고, 표시가 달리면 확대한다', async (t) => {
  const f = fixture(t);
  const [p0, p1] = splitWp(f);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-22');
  const r = spawn(screen, ['pane', 's-22', p1], { env: f.env, stdio: 'ignore' });
  const done = new Promise((res) => r.on('exit', res));
  await sleep(300);
  assert.equal(zoomed(f), `0 ${p0}`, '준비 표시 전에 확대했다');
  f.tmux('set-option', '-t', '=gw-view-s-22:', '@gw_ready', '1');
  assert.equal(await done, 0);
  assert.equal(zoomed(f), `1 ${p1}`);
});

test('select: 준비 표시를 기다린 뒤 창을 바꾼다', async (t) => {
  const f = fixture(t);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-23');
  const r = spawn(screen, ['select', 's-23', '1'], { env: f.env, stdio: 'ignore' });
  const done = new Promise((res) => r.on('exit', res));
  await sleep(300);
  assert.equal(f.tmux('display-message', '-p', '-t', '=gw-view-s-23:', '#{window_index}').stdout.trim(), '0', '준비 표시 전에 창을 바꿨다');
  f.tmux('set-option', '-t', '=gw-view-s-23:', '@gw_ready', '1');
  assert.equal(await done, 0);
  assert.equal(f.tmux('display-message', '-p', '-t', '=gw-view-s-23:', '#{window_index}').stdout.trim(), '1');
});

test('pane: 준비 표시가 끝내 없으면 3초 뒤 그대로 확대한다', async (t) => {
  const f = fixture(t);
  const [, p1] = splitWp(f);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-s-24');
  const started = Date.now();
  const r = spawn(screen, ['pane', 's-24', p1], { env: f.env, stdio: 'ignore' });
  const code = await new Promise((res) => r.on('exit', res));
  assert.equal(code, 0);
  assert.ok(Date.now() - started >= 2500, '3초를 기다리지 않았다');
  assert.equal(zoomed(f), `1 ${p1}`);
});

test('attach: 붙지 않은 지 얼마 안 된 남의 보기 세션은 두고, 오래된 것만 치운다', async (t) => {
  const f = fixture(t);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-young');
  const p = attach(f, ['s-25']);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-25'));
  assert.equal(f.tmux('has-session', '-t', '=gw-view-young').status, 0, '새 보기 세션을 지웠다');
  await sleep(1100);
  const q = attach(f, ['s-26'], { GW_VIEW_STALE_SEC: '0' });
  t.after(() => q.kill());
  assert.ok(await waitFor(() => f.tmux('has-session', '-t', '=gw-view-young').status !== 0), '오래된 보기 세션이 남았다');
});

test('attach: 한 번 붙었다 클라이언트 없이 남은 보기 세션(비정상 종료)은 기준 시간 전이라도 바로 치운다', async (t) => {
  const f = fixture(t);
  f.tmux('new-session', '-d', '-t', '=kodi_dev', '-s', 'gw-view-crashed');
  // 클라이언트를 붙였다 떼어 「붙은 적 있음」(session_last_attached)을 남긴다 — agent-screen 이 leave 없이 죽은 자리.
  const c = inTty(f, `TERM=xterm-256color '${f.env.GW_TMUX}' attach-session -t =gw-view-crashed`);
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-crashed'));
  c.kill('SIGKILL');
  f.tmux('detach-client', '-s', '=gw-view-crashed');
  assert.ok(await waitFor(() => f.tmux('list-clients').stdout.trim() === ''));
  const p = attach(f, ['s-27']);
  t.after(() => p.kill());
  assert.ok(await waitFor(() => f.tmux('list-clients', '-F', '#{client_session}').stdout.trim() === 'gw-view-s-27'));
  assert.notEqual(f.tmux('has-session', '-t', '=gw-view-crashed').status, 0, '비정상 종료로 남은 보기 세션이 남았다');
});
