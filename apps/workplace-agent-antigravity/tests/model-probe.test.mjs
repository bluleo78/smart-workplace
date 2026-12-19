// model-probe(WP-3014) — Gemini 계정 모델 목록을 일회성 Pod 에서 받는 스크립트. 가짜 agy 를 PATH 밖 경로(AGY_BIN)로 두고
// 로그인 정보·종료 메시지 파일을 테스트 폴더로 돌려 실제 스크립트를 그대로 돌린다(Docker·tmux 필요 없음).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'bin', 'model-probe');

const LOGIN = '{"access_token":"fake-access-value","refresh_token":"fake-refresh-value","token_type":"Bearer","expiry":"2099-01-01T00:00:00Z"}';
// entrypoint.test.mjs 와 같은 agy models 출력·기대 JSON
const MODELS_TXT = 'Fetching available models...\n  gemini-4-neon-high   Gemini 4 Neon (High)\n  gemini-4-neon-low\n';
const MODELS = {
  models: [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: [] },
    { id: 'gemini-4-neon-low', label: 'gemini-4-neon-low', efforts: [] },
  ],
};
// agy usage --json 출력 — Gemini Models 5h 0.25·weekly 0.9 남음(사용 75%·10%). 토큰 문자열을 섞어 창 값만 골라 내는지도 본다.
const USAGE_OK = {
  status: 'SUCCESS',
  command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.25 }, { window: 'weekly', remaining_fraction: 0.9 }], note: 'fake-access-value' }] } },
};
const USAGE_NO_GEMINI = { status: 'SUCCESS', command: { data: { groups: [{ name: 'Other', buckets: [{ window: '5h', remaining_fraction: 0.5 }] }] } } };
/** 출력·종료 메시지에 토큰 원문이 없어야 한다. */
const assertNoSecrets = (text) => assert.doesNotMatch(text, /fake-access-value|fake-refresh-value/);

/**
 * 테스트 하나의 격리 환경 — 홈·로그인 정보·종료 메시지 파일·가짜 agy.
 * 가짜 agy 는 models 가 불리면 실행 시점의 토큰·표식 권한과 토큰 내용·HOME 을 out/ 에 남기고, mode 에 따라 답한다.
 */
function fixture(t, { mode = 'ok', login = LOGIN, modelsTxt = MODELS_TXT, usage = 'none' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-probe-')));
  t.after(() => spawnSync('rm', ['-rf', root]));
  const d = (...p) => join(root, ...p);
  for (const p of ['home', 'out', 'run']) mkdirSync(d(p), { recursive: true });
  if (login !== null) writeFileSync(d('login-info'), login);
  writeFileSync(d('out', 'models.txt'), modelsTxt);
  writeFileSync(d('out', 'usage.json'), JSON.stringify(usage === 'nogemini' ? USAGE_NO_GEMINI : USAGE_OK));
  writeFileSync(d('agy'), `#!/bin/sh
echo "$1" >> "${d('out', 'calls')}"
if [ "$1" = usage ]; then
  case "${usage}" in
    ok|nogemini) cat "${d('out', 'usage.json')}" ;;
    fail) echo "usage boom with fake-access-value" >&2; exit 1 ;;
    broken) echo "not json fake-access-value" ;;
    hang) exec sleep 30 ;;
    killed) kill -9 $$ ;;
    *) exit 1 ;;
  esac
  exit $?
fi
[ "$1" = models ] || exit 2
tok="$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"
perm() { stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1"; }
{ echo "token-perm=$(perm "$tok")"; echo "session-perm=$(perm "$tok-session")"
  echo "session-size=$(wc -c < "$tok-session" | tr -d ' ')"; echo "home=$HOME"
  echo "ssl=\${SSL_CERT_FILE:-}"; echo "node-ca=\${NODE_EXTRA_CA_CERTS:-}"; } > "${d('out', 'seen')}"
cp "$tok" "${d('out', 'token-copy')}"
[ -z "\${SSL_CERT_FILE:-}" ] || cp "$SSL_CERT_FILE" "${d('out', 'ca-bundle')}"
case "${mode}" in
  hang) exec sleep 30 ;;
  hang-ignore-term) trap '' TERM; while :; do sleep 1; done ;;
  killed) kill -9 $$ ;;
  signin) echo "Fetching available models..."; echo "Error: Please sign in to view available models." >&2; exit 1 ;;
  broken) echo "boom" >&2; exit 3 ;;
  migrate) mv "$tok" "\${tok%-unified}"; rm -f "$tok-session"; cat "${d('out', 'models.txt')}" ;; # agy 1.5.32 처럼 토큰을 새 이름으로 옮긴다(WP-3046)
  *) cat "${d('out', 'models.txt')}" ;;
esac
`);
  chmodSync(d('agy'), 0o755);
  const run = (env = {}) => {
    const r = spawnSync(script, [], {
      encoding: 'utf8',
      // GENIA_RUN_DIR 는 테스트 폴더로 — 기본(/run/genia)이 테스트 머신에 있어도 섞이지 않게
      env: { PATH: process.env.PATH, HOME: d('home'), MODEL_PROBE_LOGIN: d('login-info'), MODEL_PROBE_OUT: d('termination-log'), AGY_BIN: d('agy'), GENIA_RUN_DIR: d('run'), ...env },
    });
    const out = existsSync(d('termination-log')) ? readFileSync(d('termination-log'), 'utf8') : null;
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, out };
  };
  return { d, run };
}

test('writes models json to termination file', (t) => {
  const f = fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.out), MODELS);
});

test('token file is 600 and session marker exists', (t) => {
  const f = fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const seen = readFileSync(f.d('out', 'seen'), 'utf8');
  assert.match(seen, /token-perm=600/);
  assert.match(seen, /session-perm=600/);
  assert.match(seen, /session-size=0/); // 빈 표식
  assert.equal(readFileSync(f.d('out', 'token-copy'), 'utf8'), LOGIN); // 내용 변환 없이 그대로
  // 끝난 뒤에는 토큰을 남기지 않는다.
  assert.equal(existsSync(f.d('home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified')), false);
});

test('agy 가 토큰을 antigravity-oauth-token 으로 옮겨도 끝난 뒤 남기지 않는다', (t) => {
  // agy 1.5.32 는 agy models 를 부를 때 -unified 를 antigravity-oauth-token 으로 옮긴다(WP-3046) — 옮긴 토큰도 지워야 토큰이 남지 않는다.
  const f = fixture(t, { mode: 'migrate' });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const cli = f.d('home', '.gemini', 'antigravity-cli');
  assert.equal(existsSync(join(cli, 'antigravity-oauth-token')), false);
  assert.equal(existsSync(join(cli, 'antigravity-oauth-token-unified')), false);
});

test('unwritable HOME falls back to a temp dir', (t) => {
  const f = fixture(t);
  const r = f.run({ HOME: '/nonexistent-model-probe-home' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.out), MODELS);
  assert.doesNotMatch(readFileSync(f.d('out', 'seen'), 'utf8'), /home=\/nonexistent-model-probe-home/);
});

test('추가 CA 가 꽂혀 있으면 엔트리포인트처럼 시스템 CA 와 합쳐 agy 에 넘긴다', (t) => {
  const f = fixture(t);
  mkdirSync(f.d('run', 'ca'), { recursive: true });
  writeFileSync(f.d('run', 'ca', 'ca.crt'), 'EXTRA-CA\n');
  writeFileSync(f.d('system-ca.pem'), 'SYSTEM-CA\n');
  const r = f.run({ GENIA_SYSTEM_CA: f.d('system-ca.pem') });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.out), MODELS);
  const seen = readFileSync(f.d('out', 'seen'), 'utf8');
  assert.match(seen, new RegExp(`ssl=${f.d('home', '.genia-ca-bundle.pem')}`));
  assert.match(seen, new RegExp(`node-ca=${f.d('run', 'ca', 'ca.crt')}`));
  assert.equal(readFileSync(f.d('out', 'ca-bundle'), 'utf8'), 'SYSTEM-CA\nEXTRA-CA\n');
});

test('추가 CA 가 없으면 CA env 를 바꾸지 않는다', (t) => {
  const f = fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const seen = readFileSync(f.d('out', 'seen'), 'utf8');
  assert.match(seen, /^ssl=$/m);
  assert.match(seen, /^node-ca=$/m);
});

test('not signed in -> sign_in, exit 1', (t) => {
  const f = fixture(t, { mode: 'signin' });
  const r = f.run();
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.out), { error: 'sign_in' });
});

test('empty or missing login-info -> sign_in without running agy', (t) => {
  const empty = fixture(t, { login: '' });
  const r1 = empty.run();
  assert.equal(r1.status, 1);
  assert.deepEqual(JSON.parse(r1.out), { error: 'sign_in' });
  assert.equal(existsSync(empty.d('out', 'seen')), false);
  const missing = fixture(t, { login: null });
  const r2 = missing.run();
  assert.equal(r2.status, 1);
  assert.deepEqual(JSON.parse(r2.out), { error: 'sign_in' });
});

test('hang -> timeout', (t) => {
  const f = fixture(t, { mode: 'hang' });
  const started = Date.now();
  const r = f.run({ AGY_MODELS_TIMEOUT: '1' });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.out), { error: 'timeout' });
  assert.ok(Date.now() - started < 10000, 'agy 를 오래 기다리지 않는다');
});

test('SIGTERM 을 무시하는 agy 도 -k 로 끊어 timeout 으로 본다', (t) => {
  const f = fixture(t, { mode: 'hang-ignore-term' });
  const started = Date.now();
  const r = f.run({ AGY_MODELS_TIMEOUT: '1' });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.out), { error: 'timeout' });
  assert.ok(Date.now() - started < 15000, 'agy 를 오래 기다리지 않는다');
});

// 리뷰 후속: 137 은 OOM 킬러 등 다른 SIGKILL 도 낸다 — 제한 시간에 닿기 전에 끝났으면 시간 초과가 아니라 failed
test('제한 시간 전에 SIGKILL 로 끝난 agy 는 timeout 이 아니라 failed', (t) => {
  const f = fixture(t, { mode: 'killed' });
  const r = f.run({ AGY_MODELS_TIMEOUT: '30' });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.out), { error: 'failed' });
});

test('agy failure without sign-in text -> failed; garbage output -> parse', (t) => {
  const broken = fixture(t, { mode: 'broken' });
  const r1 = broken.run();
  assert.equal(r1.status, 1);
  assert.deepEqual(JSON.parse(r1.out), { error: 'failed' });
  const garbage = fixture(t, { modelsTxt: 'Loading...\nNo models available\n' });
  const r2 = garbage.run();
  assert.equal(r2.status, 1);
  assert.deepEqual(JSON.parse(r2.out), { error: 'parse' });
});

test('truncates over 4096 bytes', (t) => {
  const lines = Array.from({ length: 300 }, (_, i) => `gemini-model-${i}   Gemini Model Number ${i}`).join('\n');
  const f = fixture(t, { modelsTxt: lines + '\n' });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Buffer.byteLength(r.out) <= 4096, `size ${Buffer.byteLength(r.out)}`);
  const body = JSON.parse(r.out);
  assert.equal(body.truncated, true);
  assert.ok(body.models.length > 0 && body.models.length < 300);
  assert.equal(body.models[0].id, 'gemini-model-0'); // 앞 모델을 지킨다
});

test('usage 성공이면 종료 메시지에 usage 가 붙는다', (t) => {
  const f = fixture(t, { usage: 'ok' });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.out);
  assert.equal(out.usage.fiveHour.usedPercent, 75);
  assert.equal(out.usage.weekly.usedPercent, 10);
  assert.ok(out.models.length > 0);
});

test('usage 실패(종료 1)·깨진 JSON·Gemini 계열 없음이면 usage 없이 모델만', (t) => {
  const reasons = { fail: 'failed', broken: 'parse', nogemini: 'parse' };
  for (const usage of ['fail', 'broken', 'nogemini']) {
    const f = fixture(t, { usage });
    const r = f.run();
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.out);
    assert.equal('usage' in out, false, usage);
    assert.deepEqual(out, MODELS);
    assert.match(r.stderr, new RegExp(`model-probe: usage ${reasons[usage]}`), usage);
    assertNoSecrets(r.stdout + r.stderr + r.out);
  }
});

test('usage 가 멈추면 AGY_USAGE_TIMEOUT 뒤 끊고 모델만', (t) => {
  const f = fixture(t, { usage: 'hang' });
  const started = Date.now();
  const r = f.run({ AGY_USAGE_TIMEOUT: '1' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.out);
  assert.equal('usage' in out, false);
  assert.deepEqual(out, MODELS);
  assert.match(r.stderr, /model-probe: usage timeout/);
  assert.ok(Date.now() - started < 15000, 'agy usage 를 오래 기다리지 않는다');
});

test('models 실패면 usage 를 묻지 않는다', (t) => {
  const f = fixture(t, { mode: 'signin', usage: 'ok' });
  const r = f.run();
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.out), { error: 'sign_in' });
  assert.doesNotMatch(readFileSync(f.d('out', 'calls'), 'utf8'), /usage/);
});

// 모델만으로는 한도 안(약 3.9KB)이지만 usage 를 붙이면 넘는 목록 — usage 때문에 모델이 줄거나 truncated 가 붙으면 안 된다.
const NEAR_LIMIT = Array.from({ length: 40 }, (_, i) => `gemini-model-${String(i).padStart(2, '0')}   Gemini Model Number ${i} ${'x'.repeat(30)}`).join('\n');

test('모델만으로 한도 안이면 usage 가 넘겨도 모델은 그대로(truncated 없음), usage 만 뺀다', (t) => {
  const alone = fixture(t, { modelsTxt: NEAR_LIMIT + '\n' }).run();
  const aloneSize = Buffer.byteLength(alone.out.trim());
  assert.ok(aloneSize > 3800 && aloneSize <= 4096, `alone size ${aloneSize}`);
  const f = fixture(t, { modelsTxt: NEAR_LIMIT + '\n', usage: 'ok' });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.out);
  assert.equal(body.models.length, 40);
  assert.equal('truncated' in body, false);
  assert.equal('usage' in body, false);
  assert.match(r.stderr, /model-probe: usage dropped/);
});

test('usage 가 일찍 SIGKILL 로 끝나면 timeout 이 아니라 failed', (t) => {
  const f = fixture(t, { usage: 'killed' });
  const r = f.run({ AGY_USAGE_TIMEOUT: '30' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal('usage' in JSON.parse(r.out), false);
  assert.match(r.stderr, /model-probe: usage failed/);
});

test('모델 하나로도 usage 가 붙으면 넘을 때 usage 만 버리고 모델은 남긴다', (t) => {
  const f = fixture(t, { modelsTxt: `gemini-huge   ${'가'.repeat(1325)}\n`, usage: 'ok' });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Buffer.byteLength(r.out) <= 4096, `size ${Buffer.byteLength(r.out)}`);
  const body = JSON.parse(r.out);
  assert.equal(body.models.length, 1);
  assert.equal(body.models[0].id, 'gemini-huge');
  assert.equal('usage' in body, false);
});

test('no secret in stdout/stderr/out', (t) => {
  for (const mode of ['ok', 'signin', 'broken']) {
    const f = fixture(t, { mode, usage: 'ok' });
    const r = f.run();
    assertNoSecrets(r.stdout + r.stderr + (r.out ?? ''));
  }
  const hang = fixture(t, { mode: 'hang' });
  const r = hang.run({ AGY_MODELS_TIMEOUT: '1' });
  assertNoSecrets(r.stdout + r.stderr + (r.out ?? ''));
});
