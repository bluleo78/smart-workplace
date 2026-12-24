// Antigravity 작업 공간 엔트리포인트 테스트(WP-2914) — Claude Code 이미지의 lib.sh + 이 이미지의 lib-antigravity.sh 함수를 하나씩, 그리고 bin/entrypoint 전체를 돌려 본다.
// agy 는 PATH 앞의 가짜(--version·login --status·models 에 답하고, 그 밖 — 구동기의 회차 — 이면 받은 인자·env 를 남기고 기다린다)로, gh·npx·curl(맡는 프로젝트 조회만)도 가짜로 바꾼다.
// tmux 는 진짜를 테스트마다 격리한 서버(-L)로 쓰고, 플러그인은 저장소의 진짜 것(scripts·antigravity 구동기·genia/loop.js·hooks·skills)을 링크한다 —
// 칸 명령(agent-project 의 antigravity 분기 → gw-antigravity-loop → antigravity/driver.mjs)과 칸이 물려받는 env 를 진짜로 확인하려는 것이다.
// gw-models·gw-boot 만 가짜(받은 본문·신원을 남긴다)로 바꾼다 — gw-boot 는 칸 차단 보고(WP-1913)를 파일로 받는다. 키·로그인 정보는 모두 가짜 값이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as h from '../../workplace-agent-claude-code/tests/harness.mjs';
import { bareRepo, exe, tmuxTest, until } from '../../workplace-agent-claude-code/tests/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..');
const repoRoot = join(appDir, '..', '..');
const lib = join(repoRoot, 'apps', 'workplace-agent-claude-code', 'bin', 'lib.sh');
const libAgy = join(appDir, 'bin', 'lib-antigravity.sh');
const entrypoint = join(appDir, 'bin', 'entrypoint');
const pluginRoot = join(repoRoot, 'plugins', 'genia-works');
const pluginScripts = join(pluginRoot, 'scripts');

const CONFIG = {
  agent: { userId: 42, username: 'kodi', tenantId: 3, generation: 7 },
  works: { apiUrl: 'http://127.0.0.1:9/api/v1', mcpUrl: 'http://127.0.0.1:9/mcp' },
  template: { name: 'antigravity', version: '1' },
  config: { model: 'gemini-4-neon-high', queue: 'AI 개발팀' },
  plugins: [],
};

/** 가짜 로그인 정보(agy 구독 토큰 파일 모양 흉내) — 원문이 로그에 나오지 않는지도 이 값으로 본다. */
const LOGIN = '{"access_token":"fake-access-value","refresh_token":"fake-refresh-value","token_type":"Bearer","expiry":"2099-01-01T00:00:00Z"}';

/** agy models 가짜 출력 — 안내 줄·구분자·id 만 있는 줄·같은 id 가 한 번 더 나오는 줄을 섞는다. */
const MODELS_TXT = 'Fetching available models...\n  gemini-4-neon-high   Gemini 4 Neon (High)\n  gemini-4-neon-low\n';
const MODELS_REPORTED = {
  models: [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: [] },
    { id: 'gemini-4-neon-low', label: 'gemini-4-neon-low', efforts: [] },
  ],
};
/** agy usage --json 가짜 출력 — 이슈 WP-3039 의 실제 응답 예(Gemini 계열 두 창 + 쓰지 않은 Claude·GPT 계열 두 창은 reset_time 없음). */
const USAGE_JSON = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini Neon',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.959, reset_time: '2026-12-19T23:51:13Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-19T06:14:08Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 },
            { id: '3p-5h', window: '5h', remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
});
/** USAGE_JSON 을 agy_usage_json 이 바꾼 값 — Claude·GPT 계열은 reset_time 이 없어 secondaryResetsAt 이 없다. */
const USAGE_REPORTED = {
  fiveHour: { usedPercent: 0, resetsAt: '2026-12-19T06:14:08Z', secondaryUsedPercent: 0 },
  weekly: { usedPercent: 4.1, resetsAt: '2026-12-19T23:51:13Z', secondaryUsedPercent: 0 },
};

/** 토큰 파일 이름(agy 가 읽는 자리 — 홈 아래, AI 폴더로 이어진다). */
const TOKEN_REL = ['.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'];
/** agy 1.5.32 가 첫 기동 때 토큰을 옮겨 두는 이름(WP-3046). */
const MOVED_REL = ['.gemini', 'antigravity-cli', 'antigravity-oauth-token'];

/**
 * 테스트 하나의 격리 환경 — 홈·/run/genia·/work·가짜 명령·굳힌 플러그인 폴더·격리 tmux.
 * 굳힌 플러그인 폴더는 이미지가 COPY 하는 폴더들을 저장소의 진짜 것으로 링크하고, scripts 는 파일마다 링크하되 gw-models·gw-boot 만 가짜로 둔다.
 */
function fixture(t, { env: extra = {}, gwModels = true, gwUsage = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-')));
  const d = (...p) => join(root, ...p);
  for (const p of ['home', 'run', 'work', 'bin', 'out', 'tmp', 'plugin/scripts']) mkdirSync(d(p), { recursive: true });
  writeFileSync(d('run', 'config.json'), JSON.stringify(CONFIG));
  writeFileSync(d('run', 'agent-key'), 'ak_testkey123\n');
  mkdirSync(d('run', 'repo-tokens', 'github'), { recursive: true });
  writeFileSync(d('run', 'repo-tokens', 'github', 'github.com'), 'ghp_secrettoken\n');
  writeFileSync(d('tmp', 'system.pem'), 'SYSTEM-ROOTS\n');
  writeFileSync(d('out', 'models.txt'), MODELS_TXT);
  writeFileSync(d('out', 'usage.json'), USAGE_JSON);

  exe(d('bin', 'gh'), `#!/bin/sh
printf 'args %s\\n' "$*" >> "$FAKE_OUT/gh.log"
[ "$1 $2" = "auth login" ] && cat >/dev/null
exit 0
`);
  exe(d('bin', 'npx'), `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_OUT/npx.log"
exit 0
`);
  // 가짜 agy — --version(FAKE_AGY_BROKEN 이면 1, version-hang 이면 멈춤), login --status(status-fail 이면 1, status-hang 이면 멈춤),
  // models(FAKE_OUT/models.txt — models-fail 이 있으면 stderr 에 비밀 비슷한 줄을 내고 3, models.txt 가 없으면 로그인 안 됨 문구만 내고 1),
  // 그 밖(구동기가 부른다 — 칸 폴더 이름별로 받은 env·인자를 남기고 기다린다. AI 키는 값 대신 있음만 적는다).
  exe(d('bin', 'agy'), `#!/bin/sh
case "$1" in
  usage)
    # usage --json — usage-fail 이면 stderr 에 비밀 비슷한 줄을 내고 3, usage-hang 이면 멈춤, usage.json 이 출력(없으면 로그인 안 됨 문구만)
    n=$(cat "$FAKE_OUT/usage-count" 2>/dev/null || echo 0); echo $((n + 1)) > "$FAKE_OUT/usage-count"
    if [ -f "$FAKE_OUT/usage-fail" ]; then echo "stderr-should-not-leak" >&2; exit 3; fi
    [ -f "$FAKE_OUT/usage-hang" ] && exec sleep 3574
    if [ -f "$FAKE_OUT/usage.json" ]; then cat "$FAKE_OUT/usage.json"; exit 0; fi
    echo "Error: Please sign in" >&2; exit 1 ;;
  --version) [ -n "\${FAKE_AGY_BROKEN:-}" ] && exit 1; [ -f "$FAKE_OUT/version-hang" ] && exec sleep 3573; echo "1.5.32"; exit 0 ;;
  login)
    [ "$2" = "--status" ] || exit 2
    n=$(cat "$FAKE_OUT/status-count" 2>/dev/null || echo 0); echo $((n + 1)) > "$FAKE_OUT/status-count"
    [ -f "$FAKE_OUT/status-hang" ] && exec sleep 3571
    if [ -f "$FAKE_OUT/status-fail" ]; then echo "Error: not signed in; run 'antigravity login' to sign in" >&2; exit 1; fi
    echo "Signed in"; exit 0 ;;
  models)
    n=$(cat "$FAKE_OUT/models-count" 2>/dev/null || echo 0); echo $((n + 1)) > "$FAKE_OUT/models-count"
    if [ -f "$FAKE_OUT/models-fail" ]; then echo "stderr-should-not-leak" >&2; exit 3; fi
    [ -f "$FAKE_OUT/models-hang" ] && exec sleep 3572
    if [ -f "$FAKE_OUT/models.txt" ]; then cat "$FAKE_OUT/models.txt"
    else
      echo "Fetching available models..."
      echo "Error: Please sign in to view available models. Launch the CLI without arguments to sign in."
      exit 1 # 실제 agy 1.5.32 는 로그인 없이 models 를 부르면 종료 1 이다
    fi
    exit 0 ;;
  *)
    k=$(basename "$PWD")
    { printf 'HOME=%s\\n' "$HOME"
      env | grep -E '^(GENIA_WORKS_(AS|AGENT_DIR|RUNNER_WAKES|WAKE_MODE|MCP_URL|TENANT|MODEL)|GENIA_AGENT_GENERATION)=' | sort
      env | grep -q 'ak_testkey123' && echo 'key-in-env'
      for a in "$@"; do printf 'arg %s\\n' "$a"; done; } > "$FAKE_OUT/agy-$k.tmp"
    mv "$FAKE_OUT/agy-$k.tmp" "$FAKE_OUT/agy-$k.env"
    sleep 300 & trap 'kill $! 2>/dev/null; exit 0' TERM INT; wait ;;
esac
exit 2
`);
  // 가짜 curl — 맡는 프로젝트 조회만 FAKE_OUT/projects.json 으로 답하고, 나머지는 진짜 curl 로 보낸다(닿지 않는 127.0.0.1:9).
  const realCurl = spawnSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim();
  exe(d('bin', 'curl'), `#!/bin/sh
for a in "$@"; do
  case "$a" in
    */agent-runtime/me/projects)
      cat "$FAKE_OUT/projects.json"; printf '\\n200'
      exit 0 ;;
  esac
done
exec ${realCurl} "$@"
`);
  // AI 키 — 진짜 gw-agent-projects 가 읽는 자리에 플러그인의 gw-keys 로 놓는다(엔트리포인트의 install_key 가 같은 값을 다시 놓는다).
  spawnSync(join(pluginScripts, 'gw-keys'), ['add', 'kodi'], { input: 'ak_testkey123\n', env: { PATH: process.env.PATH, HOME: d('home') } });

  // 이미지가 COPY 하는 플러그인 폴더(Dockerfile)를 진짜 것으로 링크한다 — gw-antigravity-loop 가 ../antigravity/driver.mjs 를, 구동기가 ../genia/loop.js·
  // ../hooks/lib.js·../skills 를 찾는다.
  for (const p of ['antigravity', 'genia', 'hooks', 'skills', '.claude-plugin', 'package.json']) symlinkSync(join(pluginRoot, p), d('plugin', p));
  for (const f of readdirSync(pluginScripts)) {
    if (f === 'gw-models' || f === 'gw-boot' || f === 'gw-usage') continue;
    symlinkSync(join(pluginScripts, f), d('plugin', 'scripts', f));
  }
  if (gwModels) {
    exe(d('plugin', 'scripts', 'gw-models'), `#!/bin/sh
if [ -f "$FAKE_OUT/gw-models-fail" ]; then echo "gw-models: 모델 목록 보고 실패(HTTP 503) — 보고하지 않고 계속합니다" >&2; exit 0; fi
n=$(ls "$FAKE_OUT" | grep -c '^gw-models-[0-9]')
{ printf 'as=%s\\n' "$GENIA_WORKS_AS"; cat; } > "$FAKE_OUT/gw-models-$((n + 1))"
exit 0
`);
  }
  if (gwUsage) {
    exe(d('plugin', 'scripts', 'gw-usage'), `#!/bin/sh
if [ -f "$FAKE_OUT/gw-usage-fail" ]; then echo "gw-usage: 사용량 보고 실패(HTTP 503) — 보고하지 않고 계속합니다" >&2; exit 0; fi
n=$(ls "$FAKE_OUT" | grep -c '^gw-usage-[0-9]')
{ printf 'as=%s\\n' "$GENIA_WORKS_AS"; cat; } > "$FAKE_OUT/gw-usage-$((n + 1))"
exit 0
`);
  }
  // gw-boot 만 가짜(받은 신원·인자를 FAKE_OUT/gw-boot-N 파일로 남긴다) — 진입점의 칸 차단 보고(WP-1913)를 파일로 확인한다.
  exe(d('plugin', 'scripts', 'gw-boot'), `#!/bin/sh
n=$(ls "$FAKE_OUT" | grep -c '^gw-boot-[0-9]')
{ printf 'as=%s\\n' "$GENIA_WORKS_AS"; for a in "$@"; do printf '%s\\n' "$a"; done; } > "$FAKE_OUT/gw-boot-$((n + 1))"
exit 0
`);
  writeFileSync(d('out', 'projects.json'), '[]');

  const { wrapper, tmux } = h.isolatedTmux(d('bin'), 'gwagy');
  t.after(() => {
    tmux('kill-server');
    rmSync(root, { recursive: true, force: true });
  });

  const env = {
    PATH: `${d('bin')}:${process.env.PATH}`,
    HOME: d('home'),
    TMPDIR: d('tmp'),
    LANG: 'C.UTF-8',
    GENIA_RUN_DIR: d('run'),
    // tick 이 부르는 sweep_pw_daemons 가 이 Pod 의 진짜 playwright 데몬·Chrome 을 끄지 않도록 판정 글자를 이 회차 고유 값으로 가둔다.
    GENIA_PW_DAEMON_PATTERN: `pwtest-none-${root}/cliDaemon.js`,
    GENIA_PW_PROFILE_PATTERN: `${root}/pwprof-none-`,
    GENIA_WORK: d('work'),
    GENIA_AGENT_NAME: 'kodi',
    GENIA_AGENT_GENERATION: '7',
    GENIA_WORKS_TENANT: '3',
    GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1',
    GENIA_WORKS_MCP_URL: 'http://127.0.0.1:9/mcp',
    GENIA_SYSTEM_CA: d('tmp', 'system.pem'),
    AGY_PLUGIN_DIR: d('plugin'),
    // 칸의 agy 판정은 이 회차의 가짜 agy 로만 — 같은 기계의 다른 테스트·진짜 agy 를 칸으로 보지 않게.
    AGY_PANE_PATTERN: `${d('bin')}/agy .*--output-format stream-json`,
    DOCKER_HOST: `unix://${d('no-docker.sock')}`,
    PLAYWRIGHT_BROWSERS_PATH: d('work', '.cache', 'ms-playwright'),
    GENIA_BASE_BROWSERS: d('no-base-browsers'),
    GENIA_PLAYWRIGHT_CLI_CORE: d('no-playwright-cli'),
    GENIA_XVFB: d('no-xvfb'), // 시험 기계에 Xvfb 가 있어도 진짜 화면을 띄우지 않는다
    GENIA_DIND_WAIT: '0',
    GENIA_SUPERVISE_INTERVAL: '1',
    GW_TMUX: wrapper,
    FAKE_OUT: d('out'),
    ...extra,
  };
  const reports = () =>
    readdirSync(d('out'))
      .filter((n) => /^gw-models-\d+$/.test(n))
      .sort()
      .map((n) => readFileSync(d('out', n), 'utf8'));
  const usageReports = () =>
    readdirSync(d('out'))
      .filter((n) => /^gw-usage-\d+$/.test(n))
      .sort()
      .map((n) => readFileSync(d('out', n), 'utf8'));
  const count = (name) => (existsSync(d('out', name)) ? Number(readFileSync(d('out', name), 'utf8').trim()) : 0);
  return { root, d, env, tmux, reports, usageReports, modelsCalls: () => count('models-count'), usageCalls: () => count('usage-count'), statusCalls: () => count('status-count'), read: (...p) => readFileSync(d(...p), 'utf8') };
}

/** lib.sh + lib-antigravity.sh 를 읽고 함수(셸 한 줄)를 부른다. */
const callLib = (env, script) => h.callLib([lib, libAgy], env, script);
/** 엔트리포인트를 뒤에서 띄운다 — 끝나기를 기다리는 exited 와 지금까지의 로그. */
const startEntrypoint = (t, env) => h.startEntrypoint(t, entrypoint, env);
/** 지금까지 돈 감독 회차 수 — 시간 대신 회차를 기다린다. */
const ticks = (f) => h.ticks(f.d('work', 'agents', 'kodi'));
const BOOT = 'check_required && prepare_dirs && use_plugin && antigravity_env';
const parseReport = (r) => {
  const [first, ...rest] = r.split('\n');
  return { as: first.replace(/^as=/, ''), body: JSON.parse(rest.join('\n')) };
};
/** 로그에 토큰 원문·AI 키·저장소 토큰이 없어야 한다. */
const assertNoSecrets = (text) => assert.doesNotMatch(text, /fake-access-value|fake-refresh-value|ghp_secrettoken|ak_testkey123/);
/** 칸을 띄우려 한 적이 있는지 — 구동기가 부른 가짜 agy 가 남기는 파일. */
const paneLaunched = (f) => existsSync(f.d('out', 'agy-WP.env'));
const oneProject = (f) => writeFileSync(f.d('out', 'projects.json'), JSON.stringify([{ projectKey: 'WP', name: 'WP', repositoryUrl: bareRepo(f.d('git')), repositoryBranch: null }]));

// ---------------------------------------------------------------- 플러그인(use_plugin)

test('use_plugin 은 굳힌 플러그인의 스크립트 폴더를 고르고 antigravity 구동기가 없으면 실패한다', (t) => {
  const f = fixture(t);
  const ok = callLib(f.env, 'check_required && prepare_dirs && use_plugin && echo "GW=$GW_SCRIPTS"');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^GW=${f.d('plugin', 'scripts')}$`, 'm'));
  // 구동기(antigravity/driver.mjs)가 없는 플러그인으로는 칸을 띄울 수 없다 — 엔트리포인트가 이것으로 끝낸다.
  rmSync(f.d('plugin', 'antigravity'));
  const bad = callLib(f.env, 'check_required && prepare_dirs && use_plugin');
  assert.notEqual(bad.status, 0);
});

// ---------------------------------------------------------------- 로그인 정보(seed_login)

test('로그인 정보가 있으면 토큰(600)과 빈 session 표식을 심고 같은 버전이면 다시 덮지 않는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version) => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && seed_login`);
  const token = f.d('home', ...TOKEN_REL);
  const session = `${token}-session`;
  const mark = f.d('work', 'agents', 'kodi', 'state', 'login-version');

  // 처음 — 600 으로 복사하고 표식을 적는다. 홈의 자리는 AI 폴더로 이어진 링크 안이다. 원문은 로그에 없다.
  const first = run('11');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`); // gw_write_atomic 이 줄바꿈 하나를 붙인다
  assert.equal(statSync(token).mode & 0o777, 0o600);
  assert.equal(readFileSync(f.d('work', 'agents', 'kodi', 'antigravity', 'cli', TOKEN_REL[2]), 'utf8'), `${LOGIN}\n`);
  assert.equal(readFileSync(mark, 'utf8').trim(), '11');
  assert.equal(statSync(session).size, 0);
  assert.equal(statSync(session).mode & 0o777, 0o600);
  assertNoSecrets(first.stdout + first.stderr);

  // 같은 버전 — agy 가 스스로 갱신해 다시 쓴 보관본을 옛 Secret 값으로 덮지 않는다. session 표식은 그대로 빈 파일이다.
  writeFileSync(token, '{"access_token":"refreshed-by-agy"}');
  const same = run('11');
  assert.equal(same.status, 0, same.stderr);
  assert.match(readFileSync(token, 'utf8'), /refreshed-by-agy/);
  assert.equal(statSync(session).size, 0);

  // 버전이 바뀜(새로 연결) — 덮어쓴다.
  assert.equal(run('12').status, 0);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
  assert.equal(readFileSync(mark, 'utf8').trim(), '12');
  assert.equal(statSync(session).size, 0);
});

test('새 버전이면 표식을 비워 다시 만들고 같은 버전이면 그대로 둔다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version) => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && seed_login`);
  const token = f.d('home', ...TOKEN_REL);
  const session = `${token}-session`;
  assert.equal(run('11').status, 0);
  assert.equal(statSync(session).size, 0);

  // 같은 버전 — 토큰을 덮지 않았으니 표식도 이미 있으면 그대로 둔다(agy 가 스스로 쓴 내용을 지킨다). 권한만 600 으로 맞춘다.
  writeFileSync(session, 'agy-wrote-this');
  chmodSync(session, 0o644);
  assert.equal(run('11').status, 0);
  assert.equal(readFileSync(session, 'utf8'), 'agy-wrote-this');
  assert.equal(statSync(session).mode & 0o777, 0o600);

  // 새 버전(다른 계정일 수 있다) — 토큰을 새로 심으니 표식은 빈 600 파일로 다시 만든다(옛 내용 버림).
  assert.equal(run('12').status, 0);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
  assert.equal(statSync(session).size, 0);
  assert.equal(statSync(session).mode & 0o777, 0o600);

  // 토큰만 사라졌다(같은 버전) — 토큰을 새로 쓰니 표식도 새로 만든다. 표식만 사라졌으면 만든다.
  writeFileSync(session, 'stale');
  rmSync(token);
  assert.equal(run('12').status, 0);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
  assert.equal(statSync(session).size, 0);
  rmSync(session);
  assert.equal(run('12').status, 0);
  assert.equal(statSync(session).size, 0);
});

test('로그인 마운트가 없으면 토큰과 표식을 지우고 칸을 띄우지 않는다', (t) => {
  // 연결을 끊으면 runner 가 마운트를 뺀다 — 보관본·표식을 지워 실제로 끊기게 하고 경고를 남긴다. can_launch 는 agy 를 묻지 않고 막는다.
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  assert.equal(callLib({ ...f.env, GENIA_LOGIN_VERSION: '11' }, `${BOOT} && seed_login`).status, 0);
  rmSync(f.d('run', 'login-info'));
  const r = callLib(f.env, `${BOOT} && seed_login && { can_launch && echo LAUNCH || echo BLOCKED; }`);
  assert.equal(r.status, 0, r.stderr);
  const token = f.d('home', ...TOKEN_REL);
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(`${token}-session`), false);
  assert.equal(existsSync(f.d('work', 'agents', 'kodi', 'state', 'login-version')), false);
  assert.match(r.stderr, /Gemini 로그인 정보가 연결되지 않았습니다 — 관리 화면에서 연결하세요\(연결 전에는 칸을 띄우지 않습니다\)/);
  assert.match(r.stdout, /BLOCKED/);
  assert.equal(f.statusCalls(), 0); // 토큰이 없으면 agy 에 묻지 않는다
  assertNoSecrets(r.stdout + r.stderr);
});

test('agy 가 토큰을 antigravity-oauth-token 으로 옮긴 뒤에도 칸을 막지 않는다', (t) => {
  // agy 1.5.32 는 첫 기동에서 -unified·-session 을 antigravity-oauth-token 으로 옮기고 옛 두 파일을 지운다(migrate.go) — 옮긴 이름도 로그인으로 인정해야 한다.
  const f = fixture(t);
  const moved = f.d('home', ...MOVED_REL);
  const boot = callLib(f.env, BOOT);
  assert.equal(boot.status, 0, boot.stderr);
  assert.equal(existsSync(f.d('home', ...TOKEN_REL)), false); // 옛 이름(-unified)은 없다
  writeFileSync(moved, LOGIN, { mode: 0o600 });
  const ok = callLib(f.env, `${BOOT} && { can_launch && echo LAUNCH || echo BLOCKED; } && { pane_blocked_reason; echo rc=$?; }`);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /LAUNCH/);
  assert.match(ok.stdout, /rc=1/);
  assert.ok(f.statusCalls() >= 1); // 토큰을 인정했으니 agy 에 로그인 상태를 묻는다

  // 옮긴 토큰이 빈 파일이면 로그인이 아니다 — 막고 agy 에 묻지 않는다.
  const g = fixture(t);
  assert.equal(callLib(g.env, BOOT).status, 0);
  writeFileSync(g.d('home', ...MOVED_REL), '');
  const empty = callLib(g.env, `${BOOT} && { can_launch && echo LAUNCH || echo BLOCKED; }`);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /BLOCKED/);
  assert.equal(g.statusCalls(), 0);
  assertNoSecrets(ok.stdout + ok.stderr + empty.stdout + empty.stderr);
});

test('agy 가 옮긴 토큰은 같은 버전이면 다시 심지 않고 새 버전이면 지운 뒤 다시 심는다', (t) => {
  // agy 1.5.32 가 -unified·-session 을 옮긴 토큰으로 바꾸고 지운 뒤에 seed_login 이 -unified 를 되심으면, 갱신된 옮긴 토큰과 옛 보관본이 공존해 어느 쪽이 맞는지 알 수 없다.
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version) => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && seed_login`);
  const token = f.d('home', ...TOKEN_REL);
  const session = `${token}-session`;
  const moved = f.d('home', ...MOVED_REL);
  const mark = f.d('work', 'agents', 'kodi', 'state', 'login-version');
  assert.equal(run('11').status, 0);

  // agy 가 옮겼다 — 옛 두 파일은 없고 옮긴 토큰만 있다. 같은 버전이면 아무것도 심지 않는다.
  rmSync(token);
  rmSync(session);
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');
  const same = run('11');
  assert.equal(same.status, 0, same.stderr);
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(session), false);
  assert.equal(readFileSync(moved, 'utf8'), '{"access_token":"moved-by-agy"}');

  // 새 버전(새로 연결) — 옮긴 토큰을 지우고 새 토큰을 심는다.
  assert.equal(run('12').status, 0);
  assert.equal(existsSync(moved), false);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
  assert.equal(statSync(session).size, 0);

  // 표식이 사라졌을 때도 같다 — 옮긴 토큰을 지우고 다시 심는다.
  rmSync(token);
  rmSync(session);
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');
  rmSync(mark);
  assert.equal(run('12').status, 0);
  assert.equal(existsSync(moved), false);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
});

test('같은 버전에서 옮긴 토큰 옆에 남은 옛 보관본(-unified·-session)은 지우고 옮긴 토큰을 지킨다', (t) => {
  // 옛 이미지는 agy 가 옮긴 뒤에도 부팅마다 -unified 를 되심었다 — 둘이 함께 남은 Pod 에서 agy 가 다시 이전하면 갱신된 옮긴 토큰을 옛 Secret 값으로 덮는다.
  // 임시 조치로 건 심볼릭 링크(-unified → 옮긴 토큰)도 링크만 지우고 대상은 남긴다.
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version) => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && seed_login && { can_launch && echo LAUNCH || echo BLOCKED; }`);
  const token = f.d('home', ...TOKEN_REL);
  const session = `${token}-session`;
  const moved = f.d('home', ...MOVED_REL);
  assert.equal(run('11').status, 0);

  // 옛 보관본·표식과 옮긴 토큰이 함께 있다 — 옛 두 파일을 지우고 옮긴 토큰은 그대로 둔다. 칸은 뜬다.
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');
  const both = run('11');
  assert.equal(both.status, 0, both.stderr);
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(session), false);
  assert.equal(readFileSync(moved, 'utf8'), '{"access_token":"moved-by-agy"}');
  assert.match(both.stdout, /LAUNCH/);

  // 임시 조치의 링크 — 링크만 지운다.
  symlinkSync(moved, token);
  assert.equal(run('11').status, 0);
  assert.equal(existsSync(token), false);
  assert.equal(readFileSync(moved, 'utf8'), '{"access_token":"moved-by-agy"}');
});

test('새로 연결할 때 새 토큰을 놓지 못하면 agy 가 옮긴 토큰을 남기고 경고한다', (t) => {
  // 쓰기(gw_write_atomic)가 실패하면(디스크 참 등) 살아 있던 로그인까지 잃지 않게 — 옮긴 토큰은 새 토큰이 놓인 뒤에만 지운다(WP-3046 리뷰 후속).
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version, pre = '') => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && ${pre} seed_login`);
  // -unified 쓰기만 실패시키는 가짜 — 나머지(표식 등)는 원래 gw_write_atomic 으로.
  const failToken = 'eval "orig_$(declare -f gw_write_atomic)" && gw_write_atomic() { case "$1" in *-unified) return 1;; esac; orig_gw_write_atomic "$@"; } &&';
  const token = f.d('home', ...TOKEN_REL);
  const moved = f.d('home', ...MOVED_REL);
  assert.equal(run('11').status, 0);
  rmSync(token);
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');

  const failed = run('12', failToken);
  assert.equal(failed.status, 0, failed.stderr);
  assert.equal(readFileSync(moved, 'utf8'), '{"access_token":"moved-by-agy"}');
  assert.match(failed.stdout + failed.stderr, /새 Gemini 로그인 정보를 놓지 못해/);
  assertNoSecrets(failed.stdout + failed.stderr);

  // 다음 부팅에 쓰기가 되면 그때 지운다.
  assert.equal(run('12').status, 0);
  assert.equal(existsSync(moved), false);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
});

test('새로 연결할 때 표식만 못 써도 새 토큰이 놓였으면 agy 가 옮긴 옛 계정 토큰을 지운다', (t) => {
  // 새 토큰(-unified)과 옛 계정의 옮긴 토큰이 함께 남으면 agy 가 어느 계정으로 돌지 알 수 없다(WP-3046 리뷰 후속).
  if (process.getuid?.() === 0) return t.skip('root 는 권한과 상관없이 쓴다');
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = (version) => callLib({ ...f.env, GENIA_LOGIN_VERSION: version }, `${BOOT} && seed_login`);
  const moved = f.d('home', ...MOVED_REL);
  const state = f.d('work', 'agents', 'kodi', 'state');
  assert.equal(run('11').status, 0);
  rmSync(f.d('home', ...TOKEN_REL));
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');

  chmodSync(state, 0o555);
  t.after(() => { if (existsSync(state)) chmodSync(state, 0o755); });
  const r = run('12');
  chmodSync(state, 0o755);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(moved), false);
  assert.equal(readFileSync(f.d('home', ...TOKEN_REL), 'utf8'), `${LOGIN}\n`);
});

test('같은 버전에서 옮긴 이름이 -unified 를 가리키는 링크면 진짜 토큰을 지우지 않는다', (t) => {
  // 반대 방향 임시 조치(antigravity-oauth-token → -unified 링크) — 링크를 따라가 옮긴 토큰으로 보면 -unified 를 지워 끊긴 링크만 남는다(WP-3046 리뷰 후속).
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const run = () => callLib({ ...f.env, GENIA_LOGIN_VERSION: '11' }, `${BOOT} && seed_login && { can_launch && echo LAUNCH || echo BLOCKED; }`);
  const token = f.d('home', ...TOKEN_REL);
  const moved = f.d('home', ...MOVED_REL);
  assert.equal(run().status, 0);
  symlinkSync(token, moved);
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(token, 'utf8'), `${LOGIN}\n`);
  assert.equal(lstatSync(moved).isSymbolicLink(), true);
  assert.equal(readFileSync(moved, 'utf8'), `${LOGIN}\n`);
  assert.match(r.stdout, /LAUNCH/);
});

test('로그인 마운트가 없으면 agy 가 옮긴 토큰도 지우고 칸을 띄우지 않는다', (t) => {
  // 연결 끊기 — 옮긴 토큰이 남으면 끊었는데도 로그인으로 보여 칸이 떠 버린다.
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  assert.equal(callLib({ ...f.env, GENIA_LOGIN_VERSION: '11' }, `${BOOT} && seed_login`).status, 0);
  const moved = f.d('home', ...MOVED_REL);
  rmSync(f.d('home', ...TOKEN_REL));
  writeFileSync(moved, '{"access_token":"moved-by-agy"}');
  rmSync(f.d('run', 'login-info'));
  const r = callLib(f.env, `${BOOT} && seed_login && { can_launch && echo LAUNCH || echo BLOCKED; }`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(moved), false);
  assert.match(r.stdout, /BLOCKED/);
  assert.equal(f.statusCalls(), 0);
  assertNoSecrets(r.stdout + r.stderr);
});

// ---------------------------------------------------------------- Antigravity 환경(antigravity_env)

test('antigravity-cli 는 AI 폴더(700) 링크이고 이미지의 config/plugins 는 남는다', (t) => {
  const f = fixture(t);
  const gemini = f.d('home', '.gemini');
  // 이미지 빌드 때 생긴 실폴더 — antigravity-cli 는 지우고 링크로 바꾸고, config/plugins(굳힌 플러그인)는 건드리지 않는다.
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true });
  writeFileSync(join(gemini, 'antigravity-cli', 'x'), 'baked\n');
  mkdirSync(join(gemini, 'config', 'plugins', 'superpowers'), { recursive: true });
  writeFileSync(join(gemini, 'config', 'plugins', 'superpowers', 'p'), 'plugin\n');
  const data = f.d('work', 'agents', 'kodi', 'antigravity', 'cli');
  const link = join(gemini, 'antigravity-cli');

  const r = callLib(f.env, BOOT);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(readlinkSync(link), data);
  assert.equal(statSync(data).mode & 0o777, 0o700);
  assert.equal(existsSync(join(link, 'x')), false);
  assert.equal(readFileSync(join(gemini, 'config', 'plugins', 'superpowers', 'p'), 'utf8'), 'plugin\n');
  assert.equal(lstatSync(join(gemini, 'config')).isSymbolicLink(), false);

  // 이미 같은 링크면 그대로 두고(안의 파일 보존), 다른 곳을 가리키는 옛 링크면 다시 건다.
  writeFileSync(join(data, 'keep'), 'k\n');
  assert.equal(callLib(f.env, BOOT).status, 0);
  assert.equal(readFileSync(join(link, 'keep'), 'utf8'), 'k\n');
  rmSync(link);
  symlinkSync(f.d('tmp'), link);
  assert.equal(callLib(f.env, BOOT).status, 0);
  assert.equal(readlinkSync(link), data);
  assert.equal(existsSync(f.d('tmp', 'system.pem')), true); // 옛 링크의 대상은 지우지 않는다
  assertNoSecrets(r.stdout + r.stderr);
});

test('config.model 을 GENIA_WORKS_MODEL 로 내보내고 꼴이 이상하면 경고만 한다', (t) => {
  const f = fixture(t);
  const withModel = (model) => writeFileSync(f.d('run', 'config.json'), JSON.stringify({ ...CONFIG, config: { model } }));
  const show = (env = f.env) => callLib(env, `${BOOT} && echo "MODEL=\${GENIA_WORKS_MODEL-UNSET}"`);

  // 올바른 모델 id — 내보낸다(구동기가 agy --model 로 넘긴다)
  const ok = show();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^MODEL=gemini-4-neon-high$/m);
  assert.doesNotMatch(ok.stderr, /꼴이 이상/);

  // 따옴표·개행이 든 값 — 내보내지 않고(앞서 있던 값도 지운다) 경고만 한다. 값 원문은 로그에 싣지 않는다.
  withModel('bad"\nmodel; rm -rf');
  const bad = show({ ...f.env, GENIA_WORKS_MODEL: 'stale-value' });
  assert.equal(bad.status, 0, bad.stderr);
  assert.match(bad.stdout, /^MODEL=UNSET$/m);
  assert.match(bad.stderr, /모델 값의 꼴이 이상해 넘기지 않습니다/);
  assert.doesNotMatch(bad.stderr, /rm -rf|stale-value/);

  // 빈 값 — 조용히 뺀다(agy 기본 모델)
  withModel('');
  const empty = show({ ...f.env, GENIA_WORKS_MODEL: 'stale-value' });
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /^MODEL=UNSET$/m);
  assert.doesNotMatch(empty.stderr, /꼴이 이상/);
  assertNoSecrets(ok.stdout + ok.stderr + bad.stdout + bad.stderr + empty.stdout + empty.stderr);
});

// ---------------------------------------------------------------- 전역 지시(write_antigravity_agents_md)

test('AGENTS.md 가 using-superpowers 경로와 antigravity-tools.md 를 담고 스킬이 없으면 지우고 경고한다', (t) => {
  const f = fixture(t);
  const skill = f.d('home', '.agents', 'skills', 'superpowers', 'using-superpowers', 'SKILL.md');
  const out = f.d('home', '.gemini', 'AGENTS.md');
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, '---\nname: using-superpowers\n---\n');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, 'stale\n');
  const r = callLib(f.env, `${BOOT} && write_antigravity_agents_md`);
  assert.equal(r.status, 0, r.stderr);
  const md = readFileSync(out, 'utf8');
  assert.doesNotMatch(md, /stale/);
  assert.ok(md.includes(`using-superpowers 스킬 파일 ${skill} 을 읽고 그대로 따른다`), md);
  assert.match(md, /Antigravity 에서 같은 일을 하는 도구로 바꿔 쓴다/);
  assert.match(md, /references\/antigravity-tools\.md/);
  assert.doesNotMatch(md, /Codex|codex/);
  assert.equal(statSync(out).mode & 0o777, 0o600);

  // 이미지에 스킬이 없으면 없는 경로를 가리키지 않게 옛 파일을 지우고 경고만 한다.
  rmSync(skill);
  writeFileSync(out, 'stale\n');
  const gone = callLib(f.env, `${BOOT} && write_antigravity_agents_md`);
  assert.equal(gone.status, 0, gone.stderr);
  assert.equal(existsSync(out), false);
  assert.match(gone.stderr, /using-superpowers 스킬\(.*\)이 없습니다/);
  assertNoSecrets(r.stdout + r.stderr + gone.stdout + gone.stderr);
});

// ---------------------------------------------------------------- 로그인 확인(agy login --status)

test('agy login --status 가 1 이면 칸을 띄우지 않고 막힘 사유를 보고한다', { skip: !h.hasTmux && 'tmux 없음' }, async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  writeFileSync(f.d('out', 'status-fail'), '');
  oneProject(f);
  const e = startEntrypoint(t, { ...f.env, GENIA_LOGIN_VERSION: '11' });
  // 토큰은 있어도 agy 가 로그인을 인정하지 않는다 — 감독 회차가 gw-boot blocked 로 사유를 보고한다(신원은 GENIA_WORKS_AS).
  await until(() => existsSync(f.d('out', 'gw-boot-1')), '막힘 사유 보고', 20000, e.log);
  assert.match(f.read('out', 'gw-boot-1'), /^as=kodi\nblocked\n경고: Antigravity 로그인이 확인되지 않습니다\(agy login --status 실패\)/m);
  await until(() => ticks(f) >= 3, '감독 회차 세 번', 15000, e.log);
  assert.equal(e.child.exitCode, null, e.log());
  assert.equal(paneLaunched(f), false);
  assert.equal(existsSync(f.d('work', 'agents', 'kodi', 'repos', 'WP')), false);
  assert.equal(f.modelsCalls(), 0); // 막힌 동안은 모델 목록도 묻지 않는다
  assert.notEqual(f.tmux('list-sessions').status, 0);
  assert.match(e.log(), /Antigravity 로그인이 확인되지 않습니다/);
  assertNoSecrets(e.log());
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

test('agy login --status 가 답하지 않으면 제한 시간으로 끊고 막힌다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  writeFileSync(f.d('out', 'status-hang'), '');
  const started = Date.now();
  const r = callLib(
    { ...f.env, GENIA_LOGIN_VERSION: '11', AGY_STATUS_TIMEOUT: '1' },
    `${BOOT} && seed_login && { can_launch && echo LAUNCH || echo BLOCKED; } && pane_blocked_reason && cat "$AI_DIR/state/pane-blocked"`,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 30000, '제한 시간(1초)으로 끊지 못했습니다');
  assert.match(r.stdout, /BLOCKED/);
  assert.doesNotMatch(r.stdout, /LAUNCH/);
  assert.match(r.stdout, /Antigravity 로그인이 확인되지 않습니다\(agy login --status 실패\)/);
  assert.ok(f.statusCalls() >= 1);
  // 멈춘 가짜 agy(sleep 3571)를 남기지 않는다 — 제한 시간에 자손까지 끈다
  const left = h.sleepPids(3571);
  assert.deepEqual(left, []);
  assertNoSecrets(r.stdout + r.stderr);
});

test('agy --version 이 답하지 않으면 제한 시간으로 끊고 빈 줄을 내 부팅을 잇는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'version-hang'), '');
  const started = Date.now();
  const r = callLib({ ...f.env, AGY_VERSION_TIMEOUT: '1' }, 'v=$(agy_version_line); echo "V=[$v]"');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 30000, '제한 시간(1초)으로 끊지 못했습니다');
  assert.match(r.stdout, /V=\[\]/);
  // 멈춘 가짜 agy(sleep 3573)를 남기지 않는다
  const left = h.sleepPids(3573);
  assert.deepEqual(left, []);
});

test('agy --version 이 답하면 첫 줄을 낸다', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'echo "V=[$(agy_version_line)]"');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /V=\[1\.5\.32\]/);
});

test('agy models 가 답하지 않으면 제한 시간으로 끊고 경고한다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'models-hang'), '');
  const started = Date.now();
  const r = callLib({ ...f.env, AGY_MODELS_TIMEOUT: '1' }, `${BOOT} && report_models && echo "WAIT=$((AGY_MODELS_NEXT - SECONDS))"`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 30000, '제한 시간(1초)으로 끊지 못했습니다');
  assert.match(r.stderr, /Antigravity 모델 목록을 읽지 못했습니다\(agy 종료 코드 1\d\d — 128 이상은 1 초 제한으로 끊은 것\) — 600 초 뒤 다시 합니다/);
  assert.equal(f.reports().length, 0);
  assert.equal(f.modelsCalls(), 1);
  const wait = Number(r.stdout.match(/WAIT=(\d+)/)?.[1]);
  assert.ok(wait > 590 && wait <= 600, `WAIT=${wait}`);
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-models.')), []);
  // 멈춘 가짜 agy(sleep 3572)를 남기지 않는다 — 제한 시간에 자손까지 끈다
  const left = h.sleepPids(3572);
  assert.deepEqual(left, []);
  assertNoSecrets(r.stdout + r.stderr);
});

test('한 감독 회차에서는 agy login --status 를 한 번만 부르고 다음 회차에 다시 묻는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  writeFileSync(f.d('out', 'status-fail'), '');
  const r = callLib(
    { ...f.env, GENIA_LOGIN_VERSION: '11' },
    `${BOOT} && seed_login && SUPERVISE_TICKS=1 && { can_launch; can_launch; pane_blocked_reason; echo "RC=$?"; } && echo "CALLS1=$(cat "$FAKE_OUT/status-count")" && SUPERVISE_TICKS=2 && { can_launch; echo "CALLS2=$(cat "$FAKE_OUT/status-count")"; }`,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /RC=0/); // 막힌 사유는 캐시한 결과로도 그대로 판정한다
  assert.match(r.stdout, /CALLS1=1/);
  assert.match(r.stdout, /CALLS2=2/);
  assert.match(r.stderr, /Antigravity 로그인이 확인되지 않습니다/);
  assertNoSecrets(r.stdout + r.stderr);
});

test('한 번 로그인이 확인된 뒤에는 agy login --status 가 잇달아 3번 실패할 때까지 칸을 막지 않는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const r = callLib(
    { ...f.env, GENIA_LOGIN_VERSION: '11' },
    [
      `${BOOT} && seed_login`,
      'SUPERVISE_TICKS=1; can_launch; echo "T1=$?"',
      ': > "$FAKE_OUT/status-fail"',
      'SUPERVISE_TICKS=2; can_launch; echo "T2=$?"',
      'SUPERVISE_TICKS=3; can_launch; echo "T3=$?"',
      'SUPERVISE_TICKS=4; can_launch; echo "T4=$?"',
      'rm "$FAKE_OUT/status-fail"',
      'SUPERVISE_TICKS=5; can_launch; echo "T5=$?"',
      ': > "$FAKE_OUT/status-fail"',
      'SUPERVISE_TICKS=6; can_launch; echo "T6=$?"',
    ].join('\n'),
  );
  assert.equal(r.status, 0, r.stderr);
  // 확인된 뒤 한두 번 실패는 경고만, 세 번째 잇단 실패에 막는다. 다시 통과하면 세는 것을 0 으로 되돌린다.
  assert.match(r.stdout, /T1=0[\s\S]*T2=0[\s\S]*T3=0[\s\S]*T4=1[\s\S]*T5=0[\s\S]*T6=0/);
  assert.match(r.stderr, /agy login --status 가 실패했습니다\(1\/3\)/);
  assert.match(r.stderr, /agy login --status 가 실패했습니다\(2\/3\)/);
  assert.doesNotMatch(r.stderr, /\(3\/3\)/);
  assertNoSecrets(r.stdout + r.stderr);
});

test('칸의 agy 가 도는 동안은 agy login --status·agy models 를 더 띄우지 않는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const r = callLib(
    { ...f.env, GENIA_LOGIN_VERSION: '11' },
    [
      `${BOOT} && seed_login`,
      'SUPERVISE_TICKS=1; can_launch; echo "T1=$?"',
      // 칸의 구동기 회차처럼 stream-json 인자로 가짜 agy 를 띄워 둔다(가짜는 기다린다)
      '( cd "$FAKE_OUT" && exec "$(dirname "$FAKE_OUT")/bin/agy" --output-format stream-json --dangerously-skip-permissions -p x ) & pane=$!',
      'i=0; while ! agy_panes_busy && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done',
      ': > "$FAKE_OUT/status-fail"',
      'SUPERVISE_TICKS=2; can_launch; echo "T2=$?"',
      'report_models; echo "WAIT=$((AGY_MODELS_NEXT - SECONDS))"',
      'kill $pane 2>/dev/null; wait $pane 2>/dev/null',
      'echo "STATUS=$(cat "$FAKE_OUT/status-count")"',
    ].join('\n'),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /T1=0/);
  assert.match(r.stdout, /T2=0/); // 칸이 도는 중이라 묻지 않았다 — status-fail 이 있어도 막지 않는다
  assert.match(r.stdout, /STATUS=1/);
  assert.match(r.stdout, /WAIT=(59\d|600)/);
  assert.match(r.stderr, /칸의 agy 가 도는 중이라 모델 목록 묻기를 600 초 미룹니다/);
  assert.equal(f.modelsCalls(), 0);
  assert.equal(f.reports().length, 0);
});

// 감독 회차 하나 — 회차 번호를 정하고 can_launch 결과를 T<n>= 으로 낸다
const tick = (n) => `SUPERVISE_TICKS=${n}; can_launch; echo "T${n}=$?"`;

test('앞 실패에서 AGY_STATUS_FAILS_WINDOW 초 넘게 떨어진 실패는 잇단 실패로 세지 않는다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const r = callLib(
    { ...f.env, GENIA_LOGIN_VERSION: '11' }, // 기본 창 600초
    [
      `${BOOT} && seed_login`,
      tick(1),
      ': > "$FAKE_OUT/status-fail"',
      tick(2),
      tick(3),
      'SECONDS=$((SECONDS + 700))', // 긴 칸 작업으로 실패 사이가 벌어졌다
      tick(4),
      tick(5),
      tick(6),
    ].join('\n'),
  );
  assert.equal(r.status, 0, r.stderr);
  // 1/3·2/3 → 700초 뒤 실패는 다시 1/3 → 2/3 → 창 안의 세 번째 잇단 실패에 막는다
  assert.match(r.stdout, /T1=0[\s\S]*T2=0[\s\S]*T3=0[\s\S]*T4=0[\s\S]*T5=0[\s\S]*T6=1/);
  assert.equal((r.stderr.match(/실패했습니다\(1\/3\)/g) || []).length, 2, r.stderr);
  assert.equal((r.stderr.match(/실패했습니다\(2\/3\)/g) || []).length, 2, r.stderr);
  assertNoSecrets(r.stdout + r.stderr);
});

test('pane_blocked_reason 은 토큰이 없으면 연결 사유를, 로그인이 되면 1 을 돌려 사유 파일을 남긴다', (t) => {
  const f = fixture(t);
  const state = f.d('work', 'agents', 'kodi', 'state');
  mkdirSync(state, { recursive: true });
  const none = callLib(f.env, `${BOOT} && pane_blocked_reason && cat "$AI_DIR/state/pane-blocked"`);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /Gemini\(Antigravity\) 로그인 정보가 연결되지 않았습니다/);

  // 판정 중에 풀렸다 — 1 로 tick 의 낡은 blocked 보고를 건너뛰게 하되, 사유 파일은 남겨 다음 회차의 ok 보고가 지운다.
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  writeFileSync(join(state, 'pane-blocked'), '지난 사유\n');
  const ok = callLib({ ...f.env, GENIA_LOGIN_VERSION: '11' }, `${BOOT} && seed_login && { pane_blocked_reason && echo "RC=0" || echo "RC=$?"; }`);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /RC=1/);
  assert.equal(readFileSync(join(state, 'pane-blocked'), 'utf8'), '지난 사유\n');
});

// ---------------------------------------------------------------- 모델 목록 보고(report_models)

test('agy models 출력을 gw-models 표준 입력으로 보낸다', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, `${BOOT} && report_models`);
  assert.equal(r.status, 0, r.stderr);
  const reports = f.reports();
  assert.equal(reports.length, 1, r.stderr);
  const { as, body } = parseReport(reports[0]);
  assert.equal(as, 'kodi');
  assert.deepEqual(body, MODELS_REPORTED);
  assert.match(r.stderr, /Antigravity 모델 목록을 알렸습니다\(2개\)/);
  assert.ok(existsSync(f.d('work', 'agents', 'kodi', 'state', 'models-reported')));
  // 임시 파일을 남기지 않는다
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-models.')), []);
  // 간격(AGY_MODELS_INTERVAL)이 지나기 전까지 다시 묻지 않는다 — 지나면 다시 묻는다
  assert.equal(callLib(f.env, `${BOOT} && report_models && report_models && report_models`).status, 0);
  assert.equal(f.modelsCalls(), 2); // 위 한 번 + 이번(세 번 불러도 한 번)
  assert.equal(callLib({ ...f.env, AGY_MODELS_INTERVAL: '0' }, `${BOOT} && report_models && report_models`).status, 0);
  assert.equal(f.modelsCalls(), 4);
  assertNoSecrets(r.stdout + r.stderr);
});

test('agy_models_json 은 줄 모양 규칙대로 모델만 고르고 같은 id 는 처음 것만 둔다', (t) => {
  const f = fixture(t);
  const raw = [
    'Fetching available models...',
    '',
    '  gemini-4-neon-high   Gemini 4 Neon (High)  ',
    '- gemini-4-neon-low: Gemini 4 Neon (Low)',
    'gemini-4-neon-mid : Gemini 4 Neon (Mid)',
    'gemini-4-neon-high   다시 나온 같은 id',
    'gemini-3.5-pro - Gemini 3.5 Pro',
    '* gemini-x-1 Gemini X',
    '1. gemini-y-2',
    '2) models/gemini-z-3: Gemini Z',
    'loading...',
    'no models available',
    'gemini..bad-1',
    '123 4567',
    'Error: Please sign in to view available models.',
    '\u001b[1mflash-lite\u001b[0m',
  ].join('\n');
  writeFileSync(f.d('out', 'raw.txt'), raw);
  const r = callLib(f.env, `agy_models_json "${f.d('out', 'raw.txt')}"`);
  assert.equal(r.status, 0, r.stderr);
  // 줄 앞 목록 표시(`- `·`* `·`1. `·`2) `)와 `models/` 앞붙이는 떼고 읽는다. `-` 없는 낱말(loading...·no)·`..`·숫자만·안내·오류 줄은 건너뛴다.
  assert.deepEqual(JSON.parse(r.stdout), {
    models: [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: [] },
      { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)', efforts: [] },
      { id: 'gemini-4-neon-mid', label: 'Gemini 4 Neon (Mid)', efforts: [] },
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', efforts: [] },
      { id: 'gemini-x-1', label: 'Gemini X', efforts: [] },
      { id: 'gemini-y-2', label: 'gemini-y-2', efforts: [] },
      { id: 'gemini-z-3', label: 'Gemini Z', efforts: [] },
      { id: 'flash-lite', label: 'flash-lite', efforts: [] },
    ],
  });
  // 하나도 없으면 실패(1) — 빈 목록을 보내지 않는다
  writeFileSync(f.d('out', 'none.txt'), 'Fetching available models...\nError: x\n');
  const none = callLib(f.env, `agy_models_json "${f.d('out', 'none.txt')}"; echo "RC=$?"`);
  assert.match(none.stdout, /RC=1/);
  assert.doesNotMatch(none.stdout, /models/);
});

test('agy models 가 로그인 안 됨 문구를 내고 1 로 끝나면 실패로 경고하고 10분 뒤 다시 한다', (t) => {
  const f = fixture(t);
  rmSync(f.d('out', 'models.txt')); // 가짜 agy 가 실제처럼 `Error: Please sign in to view available models. …` 만 내고 1 로 끝난다
  const r = callLib(f.env, `${BOOT} && report_models && echo "WAIT=$((AGY_MODELS_NEXT - SECONDS))" && report_models && report_models`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.reports().length, 0);
  assert.match(r.stderr, /Antigravity 모델 목록을 읽지 못했습니다\(agy 종료 코드 1 — .*\) — 600 초 뒤 다시 합니다/);
  assert.doesNotMatch(r.stderr, /알렸습니다|Please sign in/);
  assert.equal(existsSync(f.d('work', 'agents', 'kodi', 'state', 'models-reported')), false);
  // 다음 시도는 AGY_MODELS_RETRY(600초) 뒤 — 그 사이에는 다시 묻지 않는다
  const wait = Number(r.stdout.match(/WAIT=(\d+)/)?.[1]);
  assert.ok(wait > 590 && wait <= 600, `WAIT=${wait}`);
  assert.equal(f.modelsCalls(), 1);
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-models.')), []);
  // 다시 해 볼 때가 되면(여기서는 0초) 다시 묻고, 로그인된 뒤의 목록이면 알린다
  writeFileSync(f.d('out', 'models.txt'), MODELS_TXT);
  const retry = callLib({ ...f.env, AGY_MODELS_RETRY: '0' }, `${BOOT} && AGY_MODELS_NEXT=0 && report_models`);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(f.reports().length, 1);
  assertNoSecrets(r.stdout + r.stderr + retry.stdout + retry.stderr);
});

test('agy models 가 로그인 안 됨 문구만 내고 0 으로 끝나도 파서가 실패로 보고 경고한다', (t) => {
  // 실제 agy 는 1 로 끝나지만, 0 으로 끝나는 판이 와도 빈 목록을 보내지 않는지(lib 의 방어) 지킨다.
  const f = fixture(t);
  writeFileSync(f.d('out', 'models.txt'), 'Fetching available models...\nError: Please sign in to view available models.\n');
  const r = callLib(f.env, `${BOOT} && report_models`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.reports().length, 0);
  assert.match(r.stderr, /Antigravity 모델 목록의 형식이 다르거나 비었습니다\(로그인이 안 됐을 수 있습니다\) — 600 초 뒤 다시 합니다/);
  assert.equal(f.modelsCalls(), 1);
  assertNoSecrets(r.stdout + r.stderr);
});

test('agy models 가 실패하거나 gw-models 가 실패를 알려도 종료 코드와 사유만 남기고 다시 한다', (t) => {
  // agy 가 실패하면 종료 코드만 남기고(stderr 는 버린다) 보고하지 않는다.
  const f = fixture(t);
  writeFileSync(f.d('out', 'models-fail'), '');
  const r = callLib(f.env, `${BOOT} && report_models && report_models`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.modelsCalls(), 1);
  assert.equal(f.reports().length, 0);
  assert.match(r.stderr, /Antigravity 모델 목록을 읽지 못했습니다\(agy 종료 코드 3 — /);
  assert.doesNotMatch(r.stderr, /stderr-should-not-leak/);

  // gw-models 는 늘 0 으로 끝나고 실패를 stderr 한 줄로 알린다 — 그 줄을 로그에 옮기고 성공으로 치지 않는다(6시간 기다리지 않게).
  const g = fixture(t);
  writeFileSync(g.d('out', 'gw-models-fail'), '');
  const gr = callLib({ ...g.env, AGY_MODELS_RETRY: '0' }, `${BOOT} && report_models && sleep 1 && report_models`);
  assert.equal(gr.status, 0, gr.stderr);
  assert.equal(g.modelsCalls(), 2);
  assert.match(gr.stderr, /경고: gw-models: 모델 목록 보고 실패\(HTTP 503\)/);
  assert.doesNotMatch(gr.stderr, /알렸습니다/);
  assert.equal(existsSync(g.d('work', 'agents', 'kodi', 'state', 'models-reported')), false);
});

test('옛 플러그인(gw-models 없음)이면 모델 목록 보고는 한 번만 경고하고 성공으로 친다', (t) => {
  const f = fixture(t, { gwModels: false });
  const r = callLib({ ...f.env, AGY_MODELS_INTERVAL: '0' }, `${BOOT} && report_models && report_models`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stderr.match(/이 플러그인 버전에는 gw-models 가 없습니다/g) ?? []).length, 1);
  assert.equal(f.reports().length, 0);
  assert.equal(f.modelsCalls(), 0); // 알릴 곳이 없으면 agy models 를 띄우지 않는다
});

// ---------------------------------------------------------------- 사용량 보고(report_usage)

/** agy_usage_json 을 원문 문자열로 불러 { status, out } 을 낸다. */
function usageJson(f, raw) {
  writeFileSync(f.d('out', 'raw.json'), raw);
  const r = callLib(f.env, `agy_usage_json "${f.d('out', 'raw.json')}"; echo "RC=$?"`);
  const m = r.stdout.match(/^([\s\S]*?)RC=(\d+)\n?$/);
  return { rc: Number(m[2]), out: m[1].trim(), stderr: r.stderr };
}

test('agy_usage_json 은 Gemini 계열을 창 값으로, Claude·GPT 계열을 secondary 로 바꾼다', (t) => {
  const f = fixture(t);
  const ok = usageJson(f, USAGE_JSON);
  assert.equal(ok.rc, 0, ok.stderr);
  assert.equal(ok.out.split('\n').length, 1); // 한 줄 JSON
  assert.deepEqual(JSON.parse(ok.out), USAGE_REPORTED);

  // Claude·GPT 계열에 reset_time 과 0 이 아닌 사용률이 있으면 secondaryResetsAt 도 싣는다(1 - 0.8 → 20, 반올림 소수 둘째 자리)
  const raw = JSON.parse(USAGE_JSON);
  raw.command.data.groups[1].buckets[0] = { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.8333, reset_time: '2026-12-20T00:00:00Z' };
  const sec = usageJson(f, JSON.stringify(raw));
  assert.equal(sec.rc, 0, sec.stderr);
  assert.deepEqual(JSON.parse(sec.out).weekly, {
    usedPercent: 4.1,
    resetsAt: '2026-12-19T23:51:13Z',
    secondaryUsedPercent: 16.67,
    secondaryResetsAt: '2026-12-20T00:00:00Z',
  });
});

test('agy_usage_json 은 reset_time 이 없으면 resetsAt 을 싣지 않고, 창 하나만 있어도 그 창만 낸다', (t) => {
  const f = fixture(t);
  const raw = JSON.parse(USAGE_JSON);
  delete raw.command.data.groups[0].buckets[0].reset_time; // weekly
  raw.command.data.groups[0].buckets.pop(); // 5h 버킷 없음
  raw.command.data.groups.pop(); // Claude·GPT 계열 없음
  const r = usageJson(f, JSON.stringify(raw));
  assert.equal(r.rc, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.out), { weekly: { usedPercent: 4.1 } });
  assert.doesNotMatch(r.out, /resetsAt|secondary|fiveHour/);
});

test('agy_usage_json 은 ISO-8601 UTC 로 읽히지 않는 reset_time 은 그 칸만 빼고 낸다(서버 400 방지)', (t) => {
  const f = fixture(t);
  for (const bad of ['', 'soon', '2026-12-19 23:51:13', '2026-12-19T23:51:13+09:00', 1734652273, '2026-1-9T3:5:1Z', '2026-12-19T23:51:13Z ', ' 2026-12-19T23:51:13Z', '2026-02-30T00:00:00Z', '2026-12-19T23:51:60Z']) {
    const raw = JSON.parse(USAGE_JSON);
    raw.command.data.groups[0].buckets[0].reset_time = bad; // Gemini weekly
    raw.command.data.groups[1].buckets[0].reset_time = bad; // Claude·GPT weekly
    const r = usageJson(f, JSON.stringify(raw));
    assert.equal(r.rc, 0, `${JSON.stringify(bad)}: ${r.stderr}`);
    const weekly = JSON.parse(r.out).weekly;
    assert.deepEqual(weekly, { usedPercent: 4.1, secondaryUsedPercent: 0 }, JSON.stringify(bad));
  }
  // 소수 초가 붙은 UTC 시각은 그대로 싣는다
  const raw = JSON.parse(USAGE_JSON);
  raw.command.data.groups[0].buckets[0].reset_time = '2026-12-19T23:51:13.250Z';
  const ok = usageJson(f, JSON.stringify(raw));
  assert.equal(JSON.parse(ok.out).weekly.resetsAt, '2026-12-19T23:51:13.250Z');
});

test('agy_usage_json 은 깨진 JSON·빈 출력·status 실패·Gemini 계열 없음·쓸 수 있는 창 없음을 1 로 낸다', (t) => {
  const f = fixture(t);
  const withGemini = (mutate) => {
    const raw = JSON.parse(USAGE_JSON);
    mutate(raw);
    return JSON.stringify(raw);
  };
  const bad = {
    broken: '{"status":"SUCC',
    empty: '',
    text: 'Error: Please sign in',
    status: withGemini((r) => (r.status = 'ERROR')),
    noGemini: withGemini((r) => r.command.data.groups.shift()),
    noGroups: withGemini((r) => delete r.command.data.groups),
    // 범위 밖(음수·1 초과)·숫자가 아닌 remaining_fraction 은 그 버킷을 버리고, 남은 창이 없으면 실패
    outOfRange: withGemini((r) => r.command.data.groups[0].buckets.forEach((b, i) => (b.remaining_fraction = i === 0 ? 1.5 : -0.1))),
    notNumber: withGemini((r) => r.command.data.groups[0].buckets.forEach((b) => (b.remaining_fraction = '0.5'))),
    otherWindows: withGemini((r) => r.command.data.groups[0].buckets.forEach((b) => (b.window = '1d'))),
  };
  for (const [name, raw] of Object.entries(bad)) {
    const r = usageJson(f, raw);
    assert.equal(r.rc, 1, name);
    assert.equal(r.out, '', name);
  }
  // 한 버킷만 범위 밖이면 그것만 버리고 나머지 창은 낸다
  const one = usageJson(f, withGemini((r) => (r.command.data.groups[0].buckets[0].remaining_fraction = 2)));
  assert.equal(one.rc, 0);
  assert.deepEqual(Object.keys(JSON.parse(one.out)), ['fiveHour']);
});

test('agy usage 출력을 gw-usage 표준 입력으로 보낸다', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, `${BOOT} && report_usage && echo "WAIT=$((AGY_USAGE_NEXT - SECONDS))"`);
  assert.equal(r.status, 0, r.stderr);
  const reports = f.usageReports();
  assert.equal(reports.length, 1, r.stderr);
  const { as, body } = parseReport(reports[0]);
  assert.equal(as, 'kodi');
  assert.deepEqual(body, USAGE_REPORTED);
  assert.match(r.stderr, /Antigravity 사용량을 알렸습니다/);
  assert.match(r.stdout, /WAIT=(59\d|600)/); // 간격 기본값 600 초
  // 임시 파일을 남기지 않는다
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-usage.')), []);
  // 간격이 지나기 전까지 다시 묻지 않는다 — 지나면 다시 묻는다
  assert.equal(callLib(f.env, `${BOOT} && report_usage && report_usage && report_usage`).status, 0);
  assert.equal(f.usageCalls(), 2);
  assert.equal(callLib({ ...f.env, AGY_USAGE_INTERVAL: '0' }, `${BOOT} && report_usage && report_usage`).status, 0);
  assert.equal(f.usageCalls(), 4);
  assertNoSecrets(r.stdout + r.stderr);
});

test('agy usage 가 실패하거나 형식이 다르면 경고만 하고 gw-usage 를 부르지 않으며 10분 뒤 다시 한다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'usage-fail'), '');
  const r = callLib(f.env, `${BOOT} && report_usage && echo "WAIT=$((AGY_USAGE_NEXT - SECONDS))" && report_usage && report_usage`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.usageCalls(), 1); // 10분이 지나기 전엔 다시 묻지 않는다
  assert.equal(f.usageReports().length, 0);
  assert.match(r.stdout, /WAIT=(59\d|600)/);
  assert.match(r.stderr, /Antigravity 사용량을 읽지 못했습니다\(agy 종료 코드 3 — /);
  assert.doesNotMatch(r.stderr, /stderr-should-not-leak/);
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-usage.')), []);

  // 종료 0 이어도 Gemini 계열이 없으면(파서 실패) 보고하지 않는다
  const g = fixture(t);
  writeFileSync(g.d('out', 'usage.json'), '{"status":"SUCCESS","command":{"data":{"groups":[]}}}');
  const gr = callLib(g.env, `${BOOT} && report_usage`);
  assert.equal(gr.status, 0, gr.stderr);
  assert.equal(g.usageReports().length, 0);
  assert.match(gr.stderr, /Antigravity 사용량의 형식이 다르거나 비었습니다/);

  // gw-usage 가 stderr 한 줄로 실패를 알리면 그 줄을 로그에 옮기고 성공으로 치지 않는다
  const h2 = fixture(t);
  writeFileSync(h2.d('out', 'gw-usage-fail'), '');
  const hr = callLib({ ...h2.env, AGY_USAGE_RETRY: '0' }, `${BOOT} && report_usage && report_usage`);
  assert.equal(hr.status, 0, hr.stderr);
  assert.equal(h2.usageCalls(), 2);
  assert.match(hr.stderr, /경고: gw-usage: 사용량 보고 실패\(HTTP 503\)/);
  assert.doesNotMatch(hr.stderr, /알렸습니다/);
});

test('agy usage 가 답하지 않으면 제한 시간으로 끊고 경고한다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'usage-hang'), '');
  const r = callLib({ ...f.env, AGY_USAGE_TIMEOUT: '1' }, `${BOOT} && report_usage && echo "WAIT=$((AGY_USAGE_NEXT - SECONDS))"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Antigravity 사용량을 읽지 못했습니다\(agy 종료 코드 1\d\d — 128 이상은 1 초 제한으로 끊은 것\)/);
  assert.match(r.stdout, /WAIT=(59\d|600)/);
  assert.equal(f.usageReports().length, 0);
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('agy-usage.')), []);
});

test('칸의 agy 가 도는 동안은 agy usage 를 띄우지 않고 10분 뒤로 미룬다', (t) => {
  const f = fixture(t);
  const r = callLib(
    f.env,
    [
      BOOT,
      '( cd "$FAKE_OUT" && exec "$(dirname "$FAKE_OUT")/bin/agy" --output-format stream-json --dangerously-skip-permissions -p x ) & pane=$!',
      'i=0; while ! agy_panes_busy && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done',
      'report_usage; echo "WAIT=$((AGY_USAGE_NEXT - SECONDS))"',
      'kill $pane 2>/dev/null; wait $pane 2>/dev/null',
      // 죽인 칸의 종료 코드(143)가 wait 를 거쳐 스크립트 종료 코드로 새면 타이밍에 따라 실패한다 — 위 단언만 보게 0 으로 끝낸다.
      'true',
    ].join('\n'),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /WAIT=(59\d|600)/);
  assert.match(r.stderr, /칸의 agy 가 도는 중이라 사용량 묻기를 600 초 미룹니다/);
  assert.equal(f.usageCalls(), 0);
  assert.equal(f.usageReports().length, 0);
});

test('옛 플러그인(gw-usage 없음)이면 사용량 보고는 한 번만 경고하고 agy usage 를 띄우지 않는다', (t) => {
  const f = fixture(t, { gwUsage: false });
  const r = callLib({ ...f.env, AGY_USAGE_INTERVAL: '0' }, `${BOOT} && report_usage && report_usage`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stderr.match(/이 플러그인 버전에는 gw-usage 가 없습니다/g) ?? []).length, 1);
  assert.equal(f.usageReports().length, 0);
  assert.equal(f.usageCalls(), 0);
});

test('before_supervise 는 띄울 수 있을 때 모델 목록 다음에 사용량을 보고한다', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  const r = callLib({ ...f.env, GENIA_LOGIN_VERSION: '11' }, `${BOOT} && seed_login && SUPERVISE_TICKS=1 && before_supervise`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.reports().length, 1);
  assert.equal(f.usageReports().length, 1);
  assert.ok(r.stderr.indexOf('모델 목록을 알렸습니다') < r.stderr.indexOf('사용량을 알렸습니다'));
  assertNoSecrets(r.stdout + r.stderr);
});

// ---------------------------------------------------------------- 이미지·카탈로그(Dockerfile 정적 확인)

test('dockerfileKeepsSharedToolBlockIdenticalToGeniaImage', () => {
  // 도구 블록(apt·glab·Claude Code·사용자)은 Gen:iA Code 이미지의 블록과 글자까지 같아야 한다(Claude Code Dockerfile 에는 블록 표지가 없어 codex 테스트처럼 genia 와 비교) — 한쪽만 바뀌면 작업 공간이 갈린다.
  const block = (p) => readFileSync(p, 'utf8').match(/^# ---- Claude 이미지 Dockerfile 과 같은 도구 블록[\s\S]*?^# ---- 같은 도구 블록 끝 ----$/m)?.[0];
  const mine = block(join(appDir, 'Dockerfile'));
  assert.ok(mine);
  assert.equal(mine, block(join(appDir, '..', 'workplace-agent-genia-code', 'Dockerfile')));
  // Claude Code·npm(WP-1574) 버전은 Claude 이미지와 같아야 한다
  for (const arg of ['CLAUDE_CODE_VERSION', 'NPM_VERSION']) {
    const version = (d) => d.match(new RegExp(`^ARG ${arg}=(\\S+)$`, 'm'))?.[1];
    const claude = version(readFileSync(join(appDir, '..', 'workplace-agent-claude-code', 'Dockerfile'), 'utf8'));
    assert.ok(claude, arg);
    assert.equal(version(readFileSync(join(appDir, 'Dockerfile'), 'utf8')), claude, arg);
  }
});

test('dockerfilePinsAgyAndBakesDriverPluginAndSkills', () => {
  const dockerfile = readFileSync(join(appDir, 'Dockerfile'), 'utf8');
  // agy 는 고정 버전·빌드·sha512 — 받은 파일을 sha512 로 확인하고, 버전은 빌드 ARG 로만(ENV 로 두면 모든 칸·빌드에 새어 나간다)
  assert.match(dockerfile, /^ARG AGY_VERSION=1\.5\.32$/m);
  assert.match(dockerfile, /^ARG AGY_BUILD=6473668667244544$/m);
  assert.match(dockerfile, /^ARG AGY_SHA512=f6ad9a71eaedf44327e9923336b5997566d2c42a960871b7dc900b38fd6a8087b37f5d2a69d155ef885292c76de655cd70d0c4c29c9e0f5592bb7f6895125545$/m);
  assert.match(dockerfile, /echo "\$\{AGY_SHA512\}  \/tmp\/agy\.tgz" \| sha512sum -c -/);
  assert.match(dockerfile, /test "\$\(agy --version\)" = "\$AGY_VERSION"/);
  assert.doesNotMatch(dockerfile, /^ENV AGY_VERSION/m);
  // 자동 업데이트는 끈다 — Pod 가 버전을 바꾸지 못하게
  assert.match(dockerfile, /^ENV AGY_CLI_DISABLE_AUTO_UPDATE=true$/m);
  // 구동기와 그것이 import 하는 것(genia/loop.js → hooks/lib.js), 버전 파일, 스크립트·스킬. tests 는 넣지 않는다
  for (const p of ['antigravity', 'genia', 'hooks', 'scripts', 'skills']) {
    assert.match(dockerfile, new RegExp(`^COPY plugins/genia-works/${p}/ /opt/genia/plugin/genia-works/${p}/$`, 'm'), p);
  }
  assert.match(dockerfile, /^COPY plugins\/genia-works\/package\.json \/opt\/genia\/plugin\/genia-works\/package\.json$/m);
  assert.match(dockerfile, /^COPY plugins\/genia-works\/\.claude-plugin\/ \/opt\/genia\/plugin\/genia-works\/\.claude-plugin\/$/m);
  assert.doesNotMatch(dockerfile, /plugins\/genia-works\/tests|^RUN .*chmod/m);
  assert.match(dockerfile, /^COPY --chmod=755 apps\/workplace-agent-claude-code\/bin\/lib\.sh \/opt\/genia\/bin\/lib\.sh$/m);
  assert.match(dockerfile, /^COPY --chmod=755 apps\/workplace-agent-claude-code\/bin\/agent-screen apps\/workplace-agent-antigravity\/bin\/ \/opt\/genia\/bin\/$/m);
  assert.match(dockerfile, /ENTRYPOINT \["\/usr\/bin\/tini", "--", "\/opt\/genia\/bin\/entrypoint"\]/);
  // 개발 절차 플러그인 받기(install_plugins)가 agy 설치보다 앞 — agy 버전만 올려도 그 단계를 다시 하지 않게(캐시)
  const plugins = dockerfile.indexOf('install_plugins /opt/genia/plugins.lock');
  assert.ok(plugins > 0);
  assert.ok(plugins < dockerfile.indexOf('ARG AGY_VERSION='));
  assert.ok(plugins < dockerfile.indexOf('agy plugin install "$path"'));
});

// ---------------------------------------------------------------- 엔트리포인트 전체(진짜 tmux·플러그인 스크립트·antigravity 구동기)

tmuxTest('엔트리포인트 전체: agent-home 에 antigravity 가 적히고 칸 명령이 gw-antigravity-loop 이며 키가 칸 env 에 없다', async (t) => {
  const f = fixture(t);
  const skill = f.d('home', '.agents', 'skills', 'superpowers', 'using-superpowers', 'SKILL.md');
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, '---\nname: using-superpowers\n---\n');
  writeFileSync(f.d('run', 'login-info'), LOGIN);
  oneProject(f);
  const e = startEntrypoint(t, { ...f.env, GENIA_LOGIN_VERSION: '11' });
  await until(() => paneLaunched(f), 'WP 칸의 agy 회차', 30000, e.log);
  const lines = f.read('out', 'agy-WP.env').split('\n');
  const aiDir = f.d('work', 'agents', 'kodi');
  for (const want of [
    `HOME=${f.d('home')}`,
    'GENIA_WORKS_AS=kodi',
    `GENIA_WORKS_AGENT_DIR=${aiDir}`,
    'GENIA_WORKS_WAKE_MODE=runner',
    'GENIA_WORKS_RUNNER_WAKES=1',
    'GENIA_WORKS_MCP_URL=http://127.0.0.1:9/mcp',
    'GENIA_WORKS_TENANT=3',
    'GENIA_AGENT_GENERATION=7',
    'GENIA_WORKS_MODEL=gemini-4-neon-high', // 엔트리포인트가 config.model 로 내보낸 값을 칸이 물려받는다
    'arg --output-format',
    'arg stream-json',
    'arg --dangerously-skip-permissions',
    'arg --model',
    'arg gemini-4-neon-high',
    'arg -p',
  ]) {
    assert.ok(lines.includes(want), `${want} 가 없습니다:\n${lines.join('\n')}`);
  }
  // AI 키는 칸(agy)의 환경 변수에도 명령줄에도 없다 — 구동기가 mcp_config.json(0600)에만 둔다
  assert.ok(!lines.includes('key-in-env'), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('ak_testkey123')), lines.join('\n'));
  assert.equal(statSync(f.d('home', '.gemini', 'config', 'mcp_config.json')).mode & 0o777, 0o600);
  // 프롬프트는 굳힌 플러그인의 work-loop 스킬을 가리키고 프로젝트 키만 넘긴다
  assert.ok(lines.some((l) => l.startsWith('arg ') && /work-loop/.test(l)), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('--queue')), lines.join('\n'));
  // 실행기는 antigravity 로 적혔고, 로그인은 AI 폴더로 이어진 보관본 자리에, session 표식은 빈 파일. Claude 의 ~/.claude.json 은 만들지 않는다.
  assert.match(readFileSync(join(aiDir, 'agent.conf'), 'utf8'), /cli=antigravity/);
  // 칸 명령은 gw-antigravity-loop <프로젝트 키> — tmux 칸의 시작 명령으로 직접 확인한다.
  const startCmds = f.tmux('list-panes', '-a', '-F', '#{pane_start_command}').stdout;
  assert.match(startCmds, /gw-antigravity-loop WP/, startCmds);
  assert.match(e.log(), /^\[entrypoint\] Antigravity 1\.5\.32$/m); // 부팅 때 agy --version 으로 실제로 도는지 본다
  assert.equal(readlinkSync(f.d('home', '.gemini', 'antigravity-cli')), join(aiDir, 'antigravity', 'cli'));
  assert.equal(readFileSync(f.d('home', ...TOKEN_REL), 'utf8'), `${LOGIN}\n`);
  assert.equal(statSync(f.d('home', ...TOKEN_REL) + '-session').size, 0);
  assert.match(readFileSync(f.d('home', '.gemini', 'AGENTS.md'), 'utf8'), /using-superpowers 스킬 파일 \S+\/using-superpowers\/SKILL\.md 을 읽고/);
  assert.equal(existsSync(f.d('home', '.claude.json')), false);
  // 모델 목록은 부팅 회차에 칸을 띄우기 전에 한 번 묻고 알린다 — 간격(6시간) 안이라 다시 묻지 않는다.
  await until(() => ticks(f) >= 3, '감독 회차 세 번', 15000, e.log);
  assert.equal(f.modelsCalls(), 1, e.log());
  assert.deepEqual(parseReport(f.reports()[0]), { as: 'kodi', body: MODELS_REPORTED });
  // 띄운 칸을 다시 띄우거나 실패로 적지 않는다
  assert.equal((e.log().match(/WP: started/g) ?? []).length, 1, e.log());
  assert.doesNotMatch(e.log(), /WP: (revived|restarted)|WP 칸을 띄우지 못했습니다/);
  assertNoSecrets(e.log());
  await until(() => spawnSync(f.env.GW_TMUX, ['list-windows', '-t', '=kodi', '-F', '#W'], { encoding: 'utf8' }).stdout.includes('events'), '알림 감시 창', 10000, e.log);
  const pids = f.tmux('list-panes', '-a', '-F', '#{pane_pid}').stdout.split('\n').filter(Boolean).map(Number);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.deepEqual(pids.filter(alive), []);
  assert.notEqual(f.tmux('list-sessions').status, 0); // tmux 서버도 끝났다
});

tmuxTest('로그인 정보가 없으면 칸·알림 감시 창을 띄우지 않고 모델 목록도 묻지 않으며 agy 가 버전에 답하지 않으면 경고한다', async (t) => {
  const f = fixture(t);
  oneProject(f);
  const e = startEntrypoint(t, { ...f.env, FAKE_AGY_BROKEN: '1' });
  await until(() => /Gemini\(Antigravity\) 로그인 정보가 연결되지 않았습니다|Gemini 로그인 정보가 연결되지 않았습니다/.test(e.log()), '로그인 없음 경고', 15000, e.log);
  assert.match(e.log(), /경고: agy --version 이 답하지 않습니다/);
  await until(() => ticks(f) >= 3, '감독 회차 세 번', 15000, e.log);
  assert.equal(e.child.exitCode, null, e.log());
  assert.equal(paneLaunched(f), false);
  assert.equal(f.modelsCalls(), 0);
  assert.equal(f.statusCalls(), 0);
  assert.match(f.read('out', 'gw-boot-1'), /^as=kodi\nblocked\n.*로그인 정보가 연결되지 않았습니다/m);
  assert.notEqual(f.tmux('list-sessions').status, 0);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

// 공용 lib.sh 의 sweep_pw_daemons 를 전용 lib 가 덮어쓰지 않았는지 본다(다른 이미지 테스트와 같은 확인).
test('공용 lib.sh 의 sweep_pw_daemons 를 그대로 쓴다', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'type -t sweep_pw_daemons');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'function');
});

// 쉬는 Gradle 데몬 15분 종료(WP-3440)는 공용 lib.sh 의 prepare_dirs 에 있다 — 이 이미지에서도 두 Gradle 홈에 적히고 진입점이 그 함수를 부르는지 본다.
test('bootSetsGradleIdleTimeout', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'check_required && prepare_dirs');
  assert.equal(r.status, 0, r.stderr);
  for (const dir of ['work', 'home']) {
    assert.match(readFileSync(f.d(dir, '.gradle', 'gradle.properties'), 'utf8'), /^org\.gradle\.daemon\.idletimeout=900000$/m, dir);
  }
  assert.match(readFileSync(entrypoint, 'utf8'), /^prepare_dirs$/m);
});
