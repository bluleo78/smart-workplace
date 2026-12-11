// gw-claude-trust 테스트 — 임시 HOME 의 .claude.json 에 칸 폴더 신뢰를 잠금 아래 적는지 검증한다(WP-2483).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, existsSync, lstatSync, symlinkSync, utimesSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'scripts', 'gw-claude-trust');
const hasJq = spawnSync('jq', ['--version']).status === 0;
const opts = { skip: !hasJq && 'jq 없음' };

function mkHome() {
  return mkdtempSync(join(tmpdir(), 'gw-trust-'));
}
function envFor(home, extra = {}) {
  return { PATH: process.env.PATH, HOME: home, ...extra };
}
function run(home, args, extra) {
  return spawnSync(script, args, { encoding: 'utf8', env: envFor(home, extra) });
}
const cfgOf = (home) => join(home, '.claude.json');
const readCfg = (home) => JSON.parse(readFileSync(cfgOf(home), 'utf8'));

test('gw-claude-trust: 파일이 없으면 만들고 신뢰를 적는다(0600)', opts, () => {
  const home = mkHome();
  const r = run(home, ['/w/a/repos/WP']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(readCfg(home).projects['/w/a/repos/WP'].hasTrustDialogAccepted, true);
  assert.equal(statSync(cfgOf(home)).mode & 0o777, 0o600);
});

test('gw-claude-trust: 다른 값은 보존하고 인자 둘 다 적는다', opts, () => {
  const home = mkHome();
  writeFileSync(cfgOf(home), JSON.stringify({ userID: 'u1', hasCompletedOnboarding: true, projects: { '/x': { allowedTools: ['Bash'] } } }));
  const r = run(home, ['/w/a', '/w/b']);
  assert.equal(r.status, 0, r.stderr);
  const c = readCfg(home);
  assert.equal(c.userID, 'u1');
  assert.equal(c.hasCompletedOnboarding, true);
  assert.deepEqual(c.projects['/x'].allowedTools, ['Bash']);
  assert.equal(c.projects['/w/a'].hasTrustDialogAccepted, true);
  assert.equal(c.projects['/w/b'].hasTrustDialogAccepted, true);
});

test('gw-claude-trust: 이미 true 면 파일을 쓰지 않는다', opts, () => {
  const home = mkHome();
  writeFileSync(cfgOf(home), JSON.stringify({ projects: { '/w/a': { hasTrustDialogAccepted: true } } }));
  const before = statSync(cfgOf(home));
  const r = run(home, ['/w/a']);
  assert.equal(r.status, 0, r.stderr);
  const after = statSync(cfgOf(home));
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.ino, before.ino);
});

test('gw-claude-trust: 잠금이 풀리길 기다린 뒤 적고, 잠금 폴더는 남지 않는다', opts, async () => {
  const home = mkHome();
  const lock = cfgOf(home) + '.lock';
  mkdirSync(lock);
  setTimeout(() => spawnSync('rmdir', [lock]), 300);
  const code = await new Promise((resolve) => {
    const p = spawn(script, ['/w/a'], { env: envFor(home), stdio: 'ignore' });
    p.on('close', resolve);
  });
  assert.equal(code, 0);
  assert.equal(readCfg(home).projects['/w/a'].hasTrustDialogAccepted, true);
  assert.equal(existsSync(lock), false);
});

test('gw-claude-trust: 오래된 잠금은 넘겨받는다', opts, () => {
  const home = mkHome();
  const lock = cfgOf(home) + '.lock';
  mkdirSync(lock);
  const old = new Date(Date.now() - 60000);
  utimesSync(lock, old, old);
  const r = run(home, ['/w/a']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readCfg(home).projects['/w/a'].hasTrustDialogAccepted, true);
  assert.equal(existsSync(lock), false);
});

test('gw-claude-trust: 잠금 시간 초과면 1, 파일·남의 잠금은 그대로', opts, () => {
  const home = mkHome();
  const lock = cfgOf(home) + '.lock';
  mkdirSync(lock);
  writeFileSync(cfgOf(home), '{"a":1}');
  const r = run(home, ['/w/a'], { GW_CLAUDE_TRUST_TRIES: '3' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /잠금/);
  assert.equal(readFileSync(cfgOf(home), 'utf8'), '{"a":1}');
  assert.equal(existsSync(lock), true);
});

test('gw-claude-trust: 대기 횟수가 앞자리 0(08)·너무 긴 값이어도 산술 오류 없이 잠금 시간 초과 1 로 끝난다', opts, () => {
  for (const tries of ['08', '0', '99999999999999999999']) {
    const home = mkHome();
    const lock = cfgOf(home) + '.lock';
    mkdirSync(lock);
    // 너무 긴 값은 기본값(15초)으로 돌아가므로 기다리지 않게 잠금을 곧 풀어 준다 — 그 경우는 0 으로 끝나야 한다.
    const long = tries.length > 4;
    const r = long
      ? spawnSync('sh', ['-c', `(sleep 0.5; rmdir "${lock}") & exec "${script}" /w/a`], { encoding: 'utf8', timeout: 20000, env: envFor(home, { GW_CLAUDE_TRUST_TRIES: tries }) })
      : spawnSync(script, ['/w/a'], { encoding: 'utf8', timeout: 20000, env: envFor(home, { GW_CLAUDE_TRUST_TRIES: tries }) });
    assert.doesNotMatch(r.stderr, /Illegal number|bad number/, tries);
    if (long) {
      assert.equal(r.status, 0, `${tries}: ${r.stderr}`);
    } else {
      assert.equal(r.status, 1, `${tries}: ${r.stderr}`);
      assert.match(r.stderr, /잠금/);
    }
  }
});

test('gw-claude-trust: 앞자리 0 이 붙은 대기 횟수(00020)는 0 을 뗀 값으로 센다 — 길이 검사로 기본값(15초)이 되지 않는다', opts, () => {
  const home = mkHome();
  const lock = cfgOf(home) + '.lock';
  mkdirSync(lock);
  const t0 = Date.now();
  const r = spawnSync(script, ['/w/a'], { encoding: 'utf8', timeout: 30000, env: envFor(home, { GW_CLAUDE_TRUST_TRIES: '00020' }) });
  const ms = Date.now() - t0;
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /잠금/);
  // 20번(0.1초씩, 약 2초)에 끝나야 한다 — 150번(15초)이면 0 을 떼기 전에 길이를 본 것이다.
  assert.ok(ms < 10000, `${ms}ms`);
});

test('gw-claude-trust: 오래된 잠금을 못 치워도 무한 루프 없이 1 로 끝난다', opts, () => {
  const home = mkHome();
  const lock = cfgOf(home) + '.lock';
  mkdirSync(lock);
  writeFileSync(join(lock, 'x'), '');
  const old = new Date(Date.now() - 60000);
  utimesSync(lock, old, old);
  const r = spawnSync(script, ['/w/a'], { encoding: 'utf8', timeout: 20000, env: envFor(home, { GW_CLAUDE_TRUST_TRIES: '3' }) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /잠금/);
  assert.equal(existsSync(join(lock, 'x')), true);
});

test('gw-claude-trust: JSON 이 깨졌으면 1 이고 내용을 그대로 둔다', opts, () => {
  const home = mkHome();
  writeFileSync(cfgOf(home), '{oops');
  const r = run(home, ['/w/a']);
  assert.equal(r.status, 1);
  assert.equal(readFileSync(cfgOf(home), 'utf8'), '{oops');
  assert.equal(existsSync(cfgOf(home) + '.lock'), false);
});

test('gw-claude-trust: 심볼릭 링크 폴더는 링크 경로와 실제 경로 둘 다 적는다', opts, () => {
  const home = mkHome();
  const real = join(home, 'real');
  const link = join(home, 'link');
  mkdirSync(real);
  symlinkSync(real, link);
  const r = run(home, [link]);
  assert.equal(r.status, 0, r.stderr);
  const c = readCfg(home);
  assert.equal(c.projects[link].hasTrustDialogAccepted, true);
  assert.equal(c.projects[realpathSync(real)].hasTrustDialogAccepted, true);
});

test('gw-claude-trust: CLAUDE_CONFIG_DIR 가 있으면 그 아래 .claude.json 에 적는다', opts, () => {
  const home = mkHome();
  const conf = join(home, 'conf');
  mkdirSync(conf);
  const r = run(home, ['/w/a'], { CLAUDE_CONFIG_DIR: conf });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(join(conf, '.claude.json'), 'utf8')).projects['/w/a'].hasTrustDialogAccepted, true);
  assert.equal(existsSync(cfgOf(home)), false);
});

test('gw-claude-trust: 설정 파일이 심볼릭 링크면 1 이고 링크·대상을 그대로 둔다', opts, () => {
  const home = mkHome();
  const target = join(home, 'dotfiles-claude.json');
  writeFileSync(target, '{"userID":"u1"}');
  symlinkSync(target, cfgOf(home));
  const r = run(home, ['/w/a']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /심볼릭 링크/);
  assert.equal(lstatSync(cfgOf(home)).isSymbolicLink(), true);
  assert.equal(readFileSync(target, 'utf8'), '{"userID":"u1"}');
});

test('gw-claude-trust: 이미 신뢰면 남이 쥔 잠금이 있어도 기다리지 않고 0', opts, () => {
  const home = mkHome();
  writeFileSync(cfgOf(home), JSON.stringify({ projects: { '/w/a': { hasTrustDialogAccepted: true } } }));
  mkdirSync(cfgOf(home) + '.lock');
  const started = Date.now();
  const r = run(home, ['/w/a'], { GW_CLAUDE_TRUST_TRIES: '50' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 2000, '잠금을 기다렸습니다');
  assert.ok(existsSync(cfgOf(home) + '.lock'), '남의 잠금을 지웠습니다');
});

test('gw-claude-trust: 인자가 없으면 2', () => {
  const r = run(mkHome(), []);
  assert.equal(r.status, 2);
});
