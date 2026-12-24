// 작업 공간 엔트리포인트 테스트(WP-1252) — bin/lib.sh 의 함수를 하나씩, 그리고 bin/entrypoint 전체를 돌려 본다.
// claude·gh·npm 은 PATH 앞의 가짜로 바꾸고, tmux 는 진짜를 테스트마다 격리한 서버(-L)로 쓴다(칸 되살리기·SIGTERM 정리는 tmux 의 실제 동작이라).
// 플러그인 스크립트는 저장소의 plugins/genia-works/scripts 를 그대로 쓴다(서버를 부르는 gw-agent-projects 만 가짜) —
// 엔트리포인트가 플러그인과 실제로 맞물리는지, 칸 안의 claude 가 워크스페이스·generation 을 받는지를 진짜로 확인하려는 것이다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as h from './harness.mjs';
import { exe, pidAlive, sleep, sleepPids, tmuxTest, until, waitSync } from './harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..');
const lib = join(appDir, 'bin', 'lib.sh');
const entrypoint = join(appDir, 'bin', 'entrypoint');
const pluginScripts = join(appDir, '..', '..', 'plugins', 'genia-works', 'scripts');
const lockFile = join(appDir, 'plugins.lock');
const gwLib = join(pluginScripts, 'gw-lib.sh');


/** plugins.lock 의 「이름@마켓 버전」 — 가짜 `claude plugin list --json` 이 같은 버전을 내게 한다. */
const lockEntries = readFileSync(lockFile, 'utf8')
  .split('\n')
  .filter((l) => l.trim() && !l.startsWith('#'))
  .map((l) => l.trim().split(/\s+/));

const CONFIG = {
  agent: { userId: 42, username: 'kodi', tenantId: 3, generation: 7 },
  works: { apiUrl: 'http://127.0.0.1:9/api/v1', mcpUrl: 'http://127.0.0.1:9/mcp' },
  template: { name: 'claude-code', version: '1' },
  config: { model: 'opus', queue: 'AI 개발팀' },
  plugins: lockEntries.map(([id, version]) => {
    const [name, marketplace] = id.split('@');
    return { marketplace, name, version };
  }),
};

/** 원격 저장소(bare) 하나 — 루트에 Playwright 1.60.0 을 적은 pnpm-lock.yaml 이 있다. */
const bareRepo = (root, pw = '1.60.0') =>
  h.bareRepo(root, { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\npackages:\n\n  '@playwright/test@" + pw + "':\n    resolution: {}\n" });

/**
 * 테스트 하나의 격리 환경 — 홈·/run/genia·/work·가짜 명령·가짜 플러그인 폴더·격리 tmux.
 * projects: 가짜 서버가 맡는 프로젝트 조회(GET /agent-runtime/me/projects — WP-1275)에 낼 목록. 진짜 gw-agent-projects --assigned 가 가짜 curl 로 이것을 읽는다.
 */
function fixture(t, { projects, pluginVersions = {}, knownUrl = 'http://127.0.0.1:9/claude/marketplace.json', env: extra = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-entry-')));
  const d = (...p) => join(root, ...p);
  for (const p of ['home/.claude/plugins', 'run', 'work', 'bin', 'out', 'tmp', 'plugin/scripts']) mkdirSync(d(p), { recursive: true });
  writeFileSync(d('run', 'config.json'), JSON.stringify(CONFIG));
  writeFileSync(d('run', 'agent-key'), 'ak_testkey123\n');
  // 저장소 토큰(WP-1268) — runner 가 Secret items 로 꽂는 repo-tokens/<kind>/<host> 파일
  mkdirSync(d('run', 'repo-tokens', 'github'), { recursive: true });
  writeFileSync(d('run', 'repo-tokens', 'github', 'github.com'), 'ghp_secrettoken\n');
  writeFileSync(d('home/.claude/plugins/known_marketplaces.json'), JSON.stringify({ 'genia-works': { source: { source: 'url', url: knownUrl } } }));

  // 가짜 claude — plugin 하위 명령은 기록하고 목록을 내며, 그 밖(칸의 work-loop)은 받은 환경·인자를 남기고 기다린다.
  // OAuth 토큰은 값 대신 있는지만 남긴다(테스트 출력에도 원문을 두지 않는다).
  exe(d('bin', 'claude'), `#!/bin/sh
case "$1" in
  plugin)
    printf '%s\\n' "$*" >> "$FAKE_OUT/claude-plugin.log"
    case "$*" in *"\${FAKE_FAIL_PLUGIN:-@@none@@}"*) exit 1 ;; esac
    [ "$2" = list ] && cat "$FAKE_PLUGIN_LIST"
    exit 0 ;;
  --version) echo "2.1.355 (Claude Code)"; exit 0 ;;
esac
k=$(basename "$PWD")
{ env | grep -E '^GENIA_' | sort; [ -n "\${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && echo CLAUDE_CODE_OAUTH_TOKEN=set; for a in "$@"; do printf 'arg %s\\n' "$a"; done; } > "$FAKE_OUT/pane-$k.tmp"
mv "$FAKE_OUT/pane-$k.tmp" "$FAKE_OUT/pane-$k.env"
[ -f "$FAKE_OUT/exit-now" ] && exit 0
exec sleep 300
`);
  exe(d('bin', 'gh'), `#!/bin/sh
printf 'args %s\\n' "$*" >> "$FAKE_OUT/gh.log"
[ "$1 $2" = "auth login" ] && { printf 'stdin %s %s\\n' "$4" "$(cat)" >> "$FAKE_OUT/gh.stdin"; }
exit 0
`);
  // 가짜 npm(WP-1683) — 엔트리포인트는 저장소 Playwright 를 `npm install --prefix <브라우저 폴더>/.genia-installs/<버전> playwright-core@<버전>` 로 받는다.
  // 받은 버전을 npm.log 에 「install <버전>」 으로 남기고, --prefix 폴더에 가짜 playwright-core(package.json·browsers.json·cli.js)를 만든다.
  // revision 은 버전의 숫자를 이은 것(1.60.0 → 1600). FAKE_NPM_FAIL=<버전> 이면 그 버전은 실패(종료 1)한다.
  // FAKE_NPM_RENDEZVOUS=n 이면 n 개가 시작될 때까지 기다린 결과(npm-seen-<버전>)를 남긴다 — 브라우저 받기가 동시에 도는지(순서대로면 기다리다 시간이 지난다).
  // FAKE_NPM_HANG 이면 오래 붙잡는다(SIGTERM 테스트). FAKE_NPM_LEGACY=<버전> 이면 그 버전의 browsers.json 에 chromium 만 둔다
  // (Playwright 1.48 이하 — chromium-headless-shell 항목은 1.49 부터 있다).
  exe(d('bin', 'npm'), `#!/bin/sh
prefix=""
pkg=""
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix=$2; shift 2 ;;
    playwright-core@*) pkg=$1; shift ;;
    *) shift ;;
  esac
done
v=\${pkg#playwright-core@}
printf 'install %s\\n' "$v" >> "$FAKE_OUT/npm.log"
: > "$FAKE_OUT/npm-started-$v"
if [ -n "\${FAKE_NPM_RENDEZVOUS:-}" ]; then
  n=100
  while [ "$(ls "$FAKE_OUT" | grep -c '^npm-started-')" -lt "$FAKE_NPM_RENDEZVOUS" ] && [ $n -gt 0 ]; do sleep 0.1; n=$((n - 1)); done
  [ $n -gt 0 ] && : > "$FAKE_OUT/npm-seen-$v"
fi
if [ -n "\${FAKE_NPM_HANG:-}" ]; then
  # 손자 프로세스(npm 과 그 자식 sleep)의 pid 를 남긴다 — SIGTERM 뒤 둘 다 없어졌는지 본다.
  echo $$ >> "$FAKE_OUT/npm-pids"
  sleep 15 &
  echo $! >> "$FAKE_OUT/npm-pids"
  wait
fi
[ "$v" = "\${FAKE_NPM_FAIL:-@@none@@}" ] && exit 1
rev=$(printf '%s' "$v" | tr -d .)
core="$prefix/node_modules/playwright-core"
mkdir -p "$core"
printf '{"name":"playwright-core","version":"%s"}' "$v" > "$core/package.json"
if [ "$v" = "\${FAKE_NPM_LEGACY:-@@none@@}" ]; then
  printf '{"browsers":[{"name":"chromium","revision":"%s"}]}' "$rev" > "$core/browsers.json"
else
  printf '{"browsers":[{"name":"chromium","revision":"%s"},{"name":"chromium-headless-shell","revision":"%s"}]}' "$rev" "$rev" > "$core/browsers.json"
fi
cp "$FAKE_PW_CLI" "$core/cli.js"
exit 0
`);
  // 가짜 playwright-core cli.js — 진짜 node 로 돈다. install chromium 이면 browsers.json 의 브라우저 폴더(이름의 - 는 _ 로)에 INSTALLATION_COMPLETE 를 만들고
  // 설치 기록(.links/<버전>)에 core 경로를 적고, pw-install.log 에 「<버전> skip-gc=<PLAYWRIGHT_SKIP_BROWSER_GC>」 를 남긴다.
  writeFileSync(d('bin', 'fake-pw-cli.js'), `const fs = require('fs');
const path = require('path');
if (process.argv[2] !== 'install' || process.argv[3] !== 'chromium') process.exit(2);
const dir = process.env.PLAYWRIGHT_BROWSERS_PATH;
const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
for (const b of JSON.parse(fs.readFileSync(path.join(__dirname, 'browsers.json'), 'utf8')).browsers) {
  const p = path.join(dir, b.name.replace(/-/g, '_') + '-' + b.revision);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'INSTALLATION_COMPLETE'), '');
}
fs.mkdirSync(path.join(dir, '.links'), { recursive: true });
fs.writeFileSync(path.join(dir, '.links', version), __dirname);
fs.appendFileSync(path.join(process.env.FAKE_OUT, 'pw-install.log'), version + ' skip-gc=' + (process.env.PLAYWRIGHT_SKIP_BROWSER_GC || '') + '\\n');
`);
  // 가짜 curl — 맡는 프로젝트 조회(…/agent-runtime/me/projects)는 FAKE_OUT/projects.json 으로 답하고,
  // 이슈 조회(…/projects/<키>/issues/<번호> — 부팅 워크트리 정리의 gw-issue-status, WP-1683)는 FAKE_OUT/issues.json({"WP-1":"DONE"} 꼴)의
  // 상태로 답한다(없는 이슈는 404). 묻은 이슈는 issues.log 에 남긴다. 나머지는 진짜 curl 로 보낸다.
  const realCurl = spawnSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim();
  exe(d('bin', 'curl'), `#!/bin/sh
for a in "$@"; do
  case "$a" in
    */agent-runtime/me/projects)
      cat "$FAKE_OUT/projects.json"; printf '\\n200'
      exit 0 ;;
    */projects/*/issues/*)
      n=\${a##*/}
      p=\${a%/issues/*}
      p=\${p##*/}
      printf '%s-%s\\n' "$p" "$n" >> "$FAKE_OUT/issues.log"
      s=$(jq -r --arg k "$p-$n" '.[$k] // empty' "$FAKE_OUT/issues.json" 2>/dev/null)
      if [ -n "$s" ]; then printf '{"summary":{"status":"%s"}}\\n200' "$s"; else printf '{}\\n404'; fi
      exit 0 ;;
  esac
done
exec ${realCurl} "$@"
`);
  // AI 키 — 진짜 gw-agent-projects 가 읽는 자리에 플러그인의 gw-keys 로 놓는다(엔트리포인트의 install_key 가 같은 값을 다시 놓는다).
  spawnSync(join(pluginScripts, 'gw-keys'), ['add', 'kodi'], { input: 'ak_testkey123\n', env: { PATH: process.env.PATH, HOME: d('home') } });

  // 가짜 플러그인 폴더 — 저장소의 진짜 스크립트로 링크한다(gw-agent-projects 도 진짜 — 서버 대신 가짜 curl 이 답한다).
  for (const f of readdirSync(pluginScripts)) {
    symlinkSync(join(pluginScripts, f), d('plugin', 'scripts', f));
  }
  writeFileSync(d('out', 'projects.json'), JSON.stringify(projects ?? []));

  const list = lockEntries.map(([id, version]) => ({
    id,
    version: pluginVersions[id] ?? (version === 'latest' ? '0.1.31' : version),
    installPath: id === 'genia-works@genia-works' ? d('plugin') : d('elsewhere', id),
  }));
  writeFileSync(d('out', 'plugins.json'), JSON.stringify(list));

  const { wrapper, tmux } = h.isolatedTmux(d('bin'), 'gwentry');
  t.after(() => {
    tmux('kill-server');
    rmSync(root, { recursive: true, force: true });
  });

  const env = {
    PATH: `${d('bin')}:${process.env.PATH}`,
    // 어느 시험도 이 Pod 의 진짜 playwright 데몬·Chrome 을 건드리지 않도록 sweep_pw_daemons 의 판정 글자를 이 실행에서만 맞는 값으로 가둔다(sweep 시험은 pwSetup 이 다시 정한다).
    GENIA_PW_DAEMON_PATTERN: `pwtest-none-${root}/cliDaemon.js`,
    GENIA_PW_PROFILE_PATTERN: `${root}/pwprof-none-`,
    HOME: d('home'),
    TMPDIR: d('tmp'),
    LANG: 'C.UTF-8',
    GENIA_RUN_DIR: d('run'),
    GENIA_WORK: d('work'),
    GENIA_AGENT_NAME: 'kodi',
    GENIA_AGENT_GENERATION: '7',
    GENIA_WORKS_TENANT: '3',
    GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1',
    GENIA_WORKS_MCP_URL: 'http://127.0.0.1:9/mcp',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret-value',
    DOCKER_HOST: `unix://${d('no-docker.sock')}`,
    PLAYWRIGHT_BROWSERS_PATH: d('work', '.cache', 'ms-playwright'),
    GENIA_BASE_BROWSERS: d('no-base-browsers'),
    GENIA_PLAYWRIGHT_CLI_CORE: d('no-playwright-cli'),
    GENIA_XVFB: d('no-xvfb'), // 시험 기계에 Xvfb 가 있어도 진짜 화면을 띄우지 않는다
    GENIA_DIND_WAIT: '0',
    GENIA_SUPERVISE_INTERVAL: '1',
    GW_TMUX: wrapper,
    FAKE_OUT: d('out'),
    FAKE_PLUGIN_LIST: d('out', 'plugins.json'),
    FAKE_PW_CLI: d('bin', 'fake-pw-cli.js'),
    ...extra,
  };
  return { root, d, env, tmux, read: (...p) => readFileSync(d(...p), 'utf8') };
}

/** lib.sh 를 읽고 함수(셸 한 줄)를 부른다 — 동기·비동기(같은 프로세스의 가짜 HTTP 서버가 응답할 수 있게). */
const callLib = (env, script) => h.callLib([lib], env, script);
const callLibAsync = (env, script) => h.callLibAsync([lib], env, script);
/** 엔트리포인트를 뒤에서 띄운다 — 끝나기를 기다리는 exited 와 지금까지의 로그. */
const startEntrypoint = (t, env) => h.startEntrypoint(t, entrypoint, env);

/** 맡은 프로젝트 WP 하나(멤버·저장소 있음)를 내는 목록. */
const oneProject = (url) => [{ projectKey: 'WP', name: 'WP', repositoryUrl: url, repositoryBranch: null }];

/** 세션 kodi 의 칸 — 창 이름·칸 id·죽음 여부·키·pid. */
function panes(tmux) {
  return tmux('list-panes', '-s', '-t', '=kodi', '-F', '#W|#{pane_id}|#{pane_dead}|#{@gw_key}|#{pane_pid}')
    .stdout.split('\n')
    .filter(Boolean)
    .map((l) => {
      const [win, id, dead, key, pid] = l.split('|');
      return { win, id, dead: dead === '1', key, pid: Number(pid) };
    });
}

// ---------------------------------------------------------------- 설정 파일

test('writesSettingsFromConfig', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('home', '.claude', 'settings.json'), '{"model":"haiku","stale":true}');
  const r = callLib(f.env, 'check_required && update_plugins && resolve_plugin_scripts && write_settings');
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(f.read('home', '.claude', 'settings.json'));
  assert.equal(s.model, 'opus');
  assert.equal(s.stale, undefined); // 매번 덮어쓴다 — 옛 값이 남지 않는다
  assert.equal(Object.keys(s.enabledPlugins).length, 6);
  assert.ok(Object.values(s.enabledPlugins).every((v) => v === true));
  assert.equal(s.enabledPlugins['superpowers@superpowers-marketplace'], true);
  assert.deepEqual(s.extraKnownMarketplaces['genia-works'].source, { source: 'url', url: 'http://127.0.0.1:9/claude/marketplace.json' });
  // 덮어써도 claude-plugins-official(빌드 때 더한 마켓플레이스)이 남아야 한다(WP-2648 로 LSP 플러그인은 뺐고 등록만 남긴다)
  assert.deepEqual(s.extraKnownMarketplaces['claude-plugins-official'].source, { source: 'github', repo: 'anthropics/claude-plugins-official' });
  // superpowers 는 만든 사람의 마켓플레이스에서 받는다(WP-1336) — 덮어써도 남아야 superpowers 가 사라지지 않는다
  assert.deepEqual(s.extraKnownMarketplaces['superpowers-marketplace'].source, { source: 'github', repo: 'obra/superpowers-marketplace' });
  assert.equal(s.skipDangerousModePermissionPrompt, true);
  assert.equal(s.pluginConfigs['genia-works@genia-works'].options.server_url, 'http://127.0.0.1:9/mcp');
  // Code Mode(WP-1960)는 settings.json 의 env 로만 켠다 — 대화형 칸은 이것만으로 켜진다(실측)
  assert.deepEqual(s.env, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
});

test('doesNotExportCodeModeToShell', (t) => {
  // 셸 env 로 새면 칸 밖의 헤드리스 `claude -p` 가 Code Mode 를 거부하며 경고를 낸다(WP-1960)
  const f = fixture(t);
  const r = callLib(f.env, 'check_required && update_plugins && resolve_plugin_scripts && write_settings && printf "CM=%s\\n" "${CLAUDE_CODE_EXPERIMENTAL_CODE_MODE-unset}"');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^CM=unset$/m);
});

// write_settings 뒤 셸에 남은 CLAUDE_CODE_EFFORT_LEVEL 을 표식 줄로 찍는다 — 칸(tmux)이 물려받는 값(WP-1542). 없으면 빈 값.
const PRINT_EFFORT_ENV = 'write_settings && printf "EFFORT_ENV=%s\\n" "${CLAUDE_CODE_EFFORT_LEVEL-}"';
const effortEnv = (r) => (r.stdout.match(/EFFORT_ENV=(.*)/) ?? [])[1];

/** 설정 칸 값을 바꾼 config.json 으로 write_settings 만 돌려 settings.json·내보낸 강도 env·호출 결과를 돌려준다(WP-1542). */
function settingsWith(t, configOverride) {
  const f = fixture(t, { env: { CLAUDE_CODE_EFFORT_LEVEL: 'stale' } });
  writeFileSync(f.d('run', 'config.json'), JSON.stringify({ ...CONFIG, config: configOverride }));
  const r = callLib(f.env, `check_required && update_plugins && resolve_plugin_scripts && ${PRINT_EFFORT_ENV}`);
  assert.equal(r.status, 0, r.stderr);
  return { r, s: JSON.parse(f.read('home', '.claude', 'settings.json')), env: effortEnv(r) };
}

test('writesEffortLevelFromConfig', (t) => {
  const { s, env } = settingsWith(t, { model: 'opus', effort: 'xhigh' });
  assert.equal(s.effortLevel, 'xhigh');
  assert.equal(env, 'xhigh');
  assert.equal(s.model, 'opus');
});

test('writesModelSettingsEffortForConfiguredModel', (t) => {
  // 2.1.355 실측: 최상위 effortLevel 은 무시되고 modelSettings.<모델>.effortLevel 만 먹는다 — 옛 버전 호환으로 최상위도 함께 둔다
  const { s } = settingsWith(t, { model: 'opus', effort: 'xhigh' });
  assert.equal(s.modelSettings.opus.effortLevel, 'xhigh');
  assert.equal(s.effortLevel, 'xhigh');
});

test('omitsModelSettingsWithoutModel', (t) => {
  // 모델 이름이 없으면 어느 모델 칸에 적을지 몰라 modelSettings 를 두지 않는다
  const { s } = settingsWith(t, { effort: 'low' });
  assert.equal('modelSettings' in s, false);
  assert.equal(s.effortLevel, 'low');
});

test('exportsMaxEffortForSessions', (t) => {
  // max 는 settings.json 의 기본값으로는 저장되지 않는 값이라(Claude Code 2.1.316) 세션 env 로도 넘긴다
  const { s, env } = settingsWith(t, { model: 'opus', effort: 'max' });
  assert.equal(env, 'max');
  assert.equal(s.effortLevel, 'max');
  // 2.1.355 실측: modelSettings 의 max 도 무시돼 medium 으로 시작한다 — 적지 않고 env 에 맡긴다
  assert.equal('modelSettings' in s, false);
});

test('defaultsEffortLevelToHighWhenMissing', (t) => {
  // effort 키가 없는 옛 에이전트 — 설정 화면이 기본(high)을 보여 주므로 동작도 high
  const f = fixture(t);
  const r = callLib(f.env, `check_required && update_plugins && resolve_plugin_scripts && ${PRINT_EFFORT_ENV}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(f.read('home', '.claude', 'settings.json')).effortLevel, 'high');
  assert.equal(effortEnv(r), 'high');
});

test('omitsEffortLevelWhenEmptyOrInvalid', (t) => {
  // null·숫자처럼 문자열이 아닌 값도 같은 길(빼고 경고)로 간다 — 부팅이 jq 오류로 죽지 않는다
  for (const bad of ['', 'ultra', 'HIGH', 'high; rm -rf /', null, 1]) {
    const { r, s, env } = settingsWith(t, { model: 'opus', effort: bad });
    assert.equal('effortLevel' in s, false, `effort=${bad}`);
    assert.equal(env, '', `effort=${bad}`); // 부모에서 물려받은 옛 값(stale)도 지운다
    assert.equal(s.model, 'opus');
    assert.match(r.stderr, /추론 강도/);
    if (typeof bad === 'string' && bad !== '') assert.equal((r.stdout + r.stderr).includes(bad), false); // 값 원문은 로그에 남기지 않는다
  }
});

test('writesEffortLevelEvenWithoutModel', (t) => {
  const { s } = settingsWith(t, { effort: 'low' });
  assert.equal(s.effortLevel, 'low');
  assert.equal('model' in s, false);
});

test('keepsBakedMarketplaceWhenNewOriginUnreachable', (t) => {
  const f = fixture(t, { knownUrl: 'https://baked.example/claude/marketplace.json' });
  const r = callLib(f.env, 'check_required && update_plugins && resolve_plugin_scripts && write_settings');
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(f.read('home', '.claude', 'settings.json'));
  // 새 주소에 닿지 못하면 굳힌 주소를 그대로 둔다 — 설정만 바꾸면 그 마켓플레이스가 목록에서 사라진다(실측)
  assert.equal(s.extraKnownMarketplaces['genia-works'].source.url, 'https://baked.example/claude/marketplace.json');
  assert.doesNotMatch(f.read('out', 'claude-plugin.log'), /marketplace remove/);
});

// 원하는 주소에 닿으면 굳힌 주소와 같든 다르든 지우고 다시 더한 뒤 genia-works 를 받는다(멱등 — 늘 서버의 버전으로 맞춘다).
for (const [name, baked] of [
  ['readdsMarketplaceWhenOriginDiffersAndReachable', () => 'https://baked.example/claude/marketplace.json'],
  ['readdsMarketplaceWhenOriginSameAndReachable', (origin) => `${origin}/claude/marketplace.json`],
]) {
  test(name, async (t) => {
    const server = createServer((req, res) => res.end('{"plugins":[]}'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const f = fixture(t, { knownUrl: baked(origin), env: { GENIA_WORKS_API_URL: `${origin}/api/v1` } });
    const r = await callLibAsync(f.env, 'check_required && update_plugins && resolve_plugin_scripts && write_settings');
    assert.equal(r.status, 0, r.stderr);
    const s = JSON.parse(f.read('home', '.claude', 'settings.json'));
    assert.equal(s.extraKnownMarketplaces['genia-works'].source.url, `${origin}/claude/marketplace.json`);
    const calls = f.read('out', 'claude-plugin.log').split('\n');
    const at = (re) => calls.findIndex((l) => re.test(l));
    const order = [/^plugin marketplace remove genia-works$/, new RegExp(`^plugin marketplace add ${origin}/claude/marketplace\\.json$`), /^plugin install genia-works@genia-works$/].map(at);
    assert.ok(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], calls.join('\n'));
    // 갱신은 지우고 다시 더하기 하나로만 한다(marketplace update 경로는 없다).
    assert.equal(at(/marketplace update/), -1);
  });
}

test('marksOnboardingAndTrustForRepos', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('home', '.claude.json'), JSON.stringify({ userID: 'u1', projects: { '/x': { allowedTools: ['Bash'] } } }));
  const r = callLib(f.env, 'check_required && resolve_plugin_scripts && mark_trust /work/agents/kodi /work/agents/kodi/repos/WP');
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(f.read('home', '.claude.json'));
  assert.equal(j.hasCompletedOnboarding, true);
  assert.equal(j.bypassPermissionsModeAccepted, true);
  // Code Mode opt-in 확인 창이 사람 없는 칸을 막지 않게(WP-1960)
  assert.equal(j.codeModeCaveatsAcceptedV1, true);
  assert.equal(j.codeModeAutoModeCaveatAcceptedV1, true);
  assert.equal(j.userID, 'u1'); // claude 가 적은 값은 그대로
  assert.deepEqual(j.projects['/x'], { allowedTools: ['Bash'] });
  assert.equal(j.projects['/work/agents/kodi'].hasTrustDialogAccepted, true);
  assert.equal(j.projects['/work/agents/kodi/repos/WP'].hasTrustDialogAccepted, true);
});

// ~/.claude.json 잠금(WP-2725) — Claude Code(proper-lockfile)와 같은 mkdir 규약: 잡으면 폴더가 생기고, 10초 넘게 안 만져진 것은 낡은 잠금으로 넘겨받는다.
test('claudeJsonLockTakesFreeLockAndReleases', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  const r = callLib(f.env, `claude_json_lock "${L}" && [ -d "${L}" ] && claude_json_unlock && [ ! -e "${L}" ]`);
  assert.equal(r.status, 0, r.stderr);
});

test('claudeJsonLockWaitsThenFailsOnFreshLock', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  mkdirSync(L);
  const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '3' }, `claude_json_lock "${L}"; s=$?; claude_json_unlock; exit $s`);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(L), r.stderr);
  assert.ok(existsSync(L)); // 남의 잠금은 unlock 이 지우지 않는다
});

// 숫자가 아니거나 너무 긴(산술이 넘치는) 시도 횟수는 기본값으로 돌아가 — 빈 잠금이면 그래도 잡는다.
test('claudeJsonLockIgnoresNonNumericTries', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  for (const v of ['abc', '', '99999999999999999999']) {
    const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: v }, `claude_json_lock "${L}" && claude_json_unlock && [ ! -e "${L}" ]`);
    assert.equal(r.status, 0, r.stderr);
  }
});

// 앞자리 0 인 횟수(08·09)는 8진수 산술 오류 없이 10진수로 센다(WP-2725 리뷰 후속).
test('claudeJsonLockCountsLeadingZeroTriesAsDecimal', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  mkdirSync(L);
  for (const v of ['08']) {
    const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: v }, `claude_json_lock "${L}"`);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /시간 초과/);
    assert.doesNotMatch(r.stderr, /value too great|base/);
  }
  // 0 을 뗀 뒤에 길이를 본다 — 00020 은 20번(약 2초)이지 기본값 150번(15초)이 아니다.
  const t0 = Date.now();
  const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '00020' }, `claude_json_lock "${L}"`);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(Date.now() - t0 < 10000, `${Date.now() - t0}ms`);
  // 0 만이면 한 번만 시도한다.
  const r0 = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '000' }, `claude_json_lock "${L}"`);
  assert.equal(r0.status, 1, r0.stderr);
});

// 종료 신호(on_term)는 칸을 정리하기 전에 내가 쥔 ~/.claude.json 잠금부터 푼다 — 칸의 claude 가 종료하며 설정을 저장할 때 기다리지 않게(WP-2725 리뷰 후속).
test('onTermReleasesClaudeJsonLockBeforeStoppingPanes', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  const r = callLib(
    f.env,
    `claude_json_lock "${L}" && abort_boot() { :; } && kill_disk_sweep() { :; } && stop_all() { if [ -e "${L}" ]; then echo held; else echo free; fi; } && on_term`,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'free\n');
  assert.ok(!existsSync(L));
});

test('claudeJsonLockTakesOverStaleLock', (t) => {
  const f = fixture(t);
  const L = f.d('home', 'cj.lock');
  mkdirSync(L);
  const old = new Date(Date.now() - 20000);
  utimesSync(L, old, old);
  const r = callLib(f.env, `claude_json_lock "${L}" && claude_json_unlock && [ ! -e "${L}" ]`);
  assert.equal(r.status, 0, r.stderr);
});

// mark_trust 는 ~/.claude.json 을 잠금 안에서 읽고 고친다(WP-2725) — 떠 있는 칸의 claude 가 쓴 변경을 덮어쓰지 않게.
const MARK_TRUST = 'check_required && resolve_plugin_scripts && mark_trust /work/agents/kodi /work/agents/kodi/repos/WP';

test('markTrustFailsWithoutTouchingFileWhileFreshLockHeld', (t) => {
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  writeFileSync(cj, '{"userID":"u1"}');
  mkdirSync(`${cj}.lock`);
  const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '3' }, MARK_TRUST);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(cj, 'utf8'), '{"userID":"u1"}');
  assert.ok(existsSync(`${cj}.lock`)); // 남의 잠금은 그대로
});

test('markTrustSkipsLockWhenAlreadyMarked', (t) => {
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  assert.equal(callLib(f.env, MARK_TRUST).status, 0);
  const before = readFileSync(cj);
  mkdirSync(`${cj}.lock`);
  const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '0' }, MARK_TRUST);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(cj).equals(before)); // 이미 다 적혔으면 잠금도 쓰기도 없다
  assert.ok(existsSync(`${cj}.lock`));
});

test('markTrustSkipsWriteWhenOnlyBypassFlagMissing', (t) => {
  // 2.1.355 는 bypassPermissionsModeAccepted 를 스스로 지운다 — 그 키만 없다고 매번 잠그고 다시 쓰지 않는다
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  assert.equal(callLib(f.env, MARK_TRUST).status, 0);
  const j = JSON.parse(readFileSync(cj, 'utf8'));
  delete j.bypassPermissionsModeAccepted;
  writeFileSync(cj, JSON.stringify(j));
  const before = readFileSync(cj);
  const old = new Date(Date.now() - 60000);
  utimesSync(cj, old, old);
  const mtime = statSync(cj).mtimeMs;
  mkdirSync(`${cj}.lock`); // 쓰려 들면 잠금에 막혀 실패한다
  const r = callLib({ ...f.env, GENIA_CLAUDE_JSON_LOCK_TRIES: '0' }, MARK_TRUST);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(cj).equals(before));
  assert.equal(statSync(cj).mtimeMs, mtime);
});

test('markTrustTakesOverStaleLockAndReleases', (t) => {
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  writeFileSync(cj, '{"userID":"u1"}');
  mkdirSync(`${cj}.lock`);
  const old = new Date(Date.now() - 20000);
  utimesSync(`${cj}.lock`, old, old);
  const r = callLib(f.env, MARK_TRUST);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(cj, 'utf8')).hasCompletedOnboarding, true);
  assert.ok(!existsSync(`${cj}.lock`));
});

test('markTrustRereadsInsideLock', async (t) => {
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  writeFileSync(cj, '{"userID":"u1"}');
  mkdirSync(`${cj}.lock`);
  // 준비(check_required·resolve_plugin_scripts)가 끝나 mark_trust 에 들어간 뒤에 파일을 바꿔야 「잠금 안에서 다시 읽음」을 가른다 — 고정 대기만 두면 느린 CI 에서
  // mark_trust 가 바뀐 뒤에 시작해 잠금 없이 통과할 수 있다. 들어간 표시를 기다리고, 바꾸기 직전 아직 잠금을 기다리는 중인지 확인한다.
  const ready = f.d('out', 'mark-trust-ready');
  let finished = false;
  const running = callLibAsync(f.env, MARK_TRUST.replace('mark_trust ', `touch "${ready}" && mark_trust `)).then((r) => {
    finished = true;
    return r;
  });
  await until(() => existsSync(ready), 'mark_trust 에 들어감');
  await sleep(300);
  assert.equal(finished, false, 'mark_trust 가 잠금을 기다리지 않고 끝났다');
  // 잠금을 쥔 쪽(claude)이 그 사이 파일을 고치고 놓는다 — mark_trust 는 잠금을 잡은 뒤 다시 읽어야 이 변경이 산다.
  writeFileSync(cj, JSON.stringify({ userID: 'u2', projects: { '/y': { allowedTools: ['Read'] } } }));
  rmSync(`${cj}.lock`, { recursive: true });
  const r = await running;
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(readFileSync(cj, 'utf8'));
  assert.equal(j.userID, 'u2');
  assert.deepEqual(j.projects['/y'], { allowedTools: ['Read'] });
  assert.equal(j.hasCompletedOnboarding, true);
  assert.equal(j.projects['/work/agents/kodi'].hasTrustDialogAccepted, true);
  assert.ok(!existsSync(`${cj}.lock`));
});

test('markTrustRefusesNonObjectJson', (t) => {
  const f = fixture(t);
  const cj = f.d('home', '.claude.json');
  writeFileSync(cj, '[1]');
  const r = callLib(f.env, MARK_TRUST);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(cj, 'utf8'), '[1]');
  assert.ok(!existsSync(`${cj}.lock`));
});

test('installsKeyWithMode600', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'check_required && resolve_plugin_scripts && install_key');
  assert.equal(r.status, 0, r.stderr);
  const key = f.d('home', '.genia-works', 'keys', 'kodi');
  assert.equal(readFileSync(key, 'utf8').trim(), 'ak_testkey123');
  assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal(statSync(f.d('home', '.genia-works', 'keys')).mode & 0o777, 0o700);
  assert.doesNotMatch(r.stdout + r.stderr, /ak_testkey123/);
  // 플러그인의 키 저장(gw-keys add)이 형식을 본다 — AI 키가 아니면 놓지 않고 실패한다.
  writeFileSync(f.d('run', 'agent-key'), 'not-a-key\n');
  assert.notEqual(callLib(f.env, 'check_required && resolve_plugin_scripts && install_key').status, 0);
});

test('passesGithubTokenOnStdinOnly', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.read('out', 'gh.stdin'), 'stdin github.com ghp_secrettoken\n');
  const args = f.read('out', 'gh.log');
  assert.match(args, /auth login --hostname github\.com --with-token/);
  assert.match(args, /auth setup-git --hostname github\.com/);
  assert.doesNotMatch(args + r.stderr, /ghp_secrettoken/);
  const git = (k) => spawnSync('git', ['config', '--global', k], { env: f.env, encoding: 'utf8' }).stdout.trim();
  assert.equal(git('user.name'), 'kodi');
  assert.equal(git('user.email'), 'kodi@agents.genia-works.local');
});

/** gh 를 덮어쓴다 — auth login 은 loginScript(종료 코드로 끝나는 셸), auth status 는 statusExit 로 끝난다. 로그인 시도 수는 login.n 에 센다. */
function fakeGh(f, loginScript, statusExit) {
  exe(f.d('bin', 'gh'), `#!/bin/sh
printf 'args %s\\n' "$*" >> "$FAKE_OUT/gh.log"
case "$1 $2" in
  "auth login")
    cat > /dev/null
    n=$(cat "$FAKE_OUT/login.n" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" > "$FAKE_OUT/login.n"
    ${loginScript}
    ;;
  "auth status") exit ${statusExit} ;;
esac
exit 0
`);
}

test('retriesGithubLoginAndRecordsResultForSession', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0' } });
  fakeGh(f, 'if [ "$n" -lt 3 ]; then echo "error connecting to api.github.com" >&2; exit 1; fi; exit 0', 0);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  assert.equal((f.read('out', 'gh.log').match(/auth login/g) || []).length, 3);
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /github github\.com login ok/);
  assert.match(status, /gh auth status 0/);
  assert.doesNotMatch(r.stderr, /GitHub 로그인 실패/);
});

test('recordsFullGithubLoginErrorWithoutToken', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0' } });
  fakeGh(f, 'printf "error validating token: HTTP 401\\ntoken ghp_leakedvalue123 rejected\\nold 0123456789abcdef0123456789abcdef01234567 x\\n" >&2; exit 1', 1);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const path = f.d('work', 'agents', 'kodi', 'state', 'git-auth.log');
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /login failed\(3회\)/);
  // 로그인이 실패하면 시간 제한 없는 gh auth status 를 부르지 않는다(네트워크 장애 때 부팅·종료 신호가 밀리지 않게)
  assert.match(status, /gh auth status 생략/);
  assert.doesNotMatch(f.read('out', 'gh.log'), /auth status/);
  assert.match(status, /HTTP 401/);
  assert.match(status, /token \*\*\* rejected/);
  assert.match(status, /old \*\*\* x/); // 옛 40자 16진 토큰도 가린다
  assert.doesNotMatch(status + r.stdout + r.stderr, /ghp_leakedvalue123|ghp_secrettoken|0123456789abcdef0123456789abcdef01234567/);
  assert.match(r.stderr, /GitHub 로그인 실패/);
  assert.ok(r.stderr.includes(path), r.stderr);
});

test('로그인이 계속 실패한 GitHub 호스트에는 토큰 파일을 읽는 git 자격 증명 도우미를 건다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0' } });
  fakeGh(f, 'echo "boom" >&2; exit 1', 1);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const fill = spawnSync('git', ['credential', 'fill'], {
    env: { ...f.env, GIT_TERMINAL_PROMPT: '0' },
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8',
  });
  assert.equal(fill.status, 0, fill.stderr);
  assert.match(fill.stdout, /username=x-access-token\npassword=ghp_secrettoken\n/);
  assert.doesNotMatch(readFileSync(join(f.env.HOME, '.gitconfig'), 'utf8'), /ghp_/);
  assert.match(f.read('work', 'agents', 'kodi', 'state', 'git-auth.log'), /git 도우미 토큰 파일/);
});

test('환경에 GH_TOKEN·GITHUB_TOKEN 이 있어도 저장 로그인을 한다(gh 가 환경 토큰이 있으면 거절하므로 그 호출에서만 뺀다)', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GH_TOKEN: 'envtoken', GITHUB_TOKEN: 'envtoken2' } });
  fakeGh(f, '[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ] && { echo "The value of the GH_TOKEN environment variable is being used for authentication." >&2; exit 1; }', 0);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.read('out', 'login.n').trim(), '1');
  assert.match(f.read('work', 'agents', 'kodi', 'state', 'git-auth.log'), /login ok/);
});

test('gh 로그인이 응답 없이 멈추면 제한 시간에 끊고 실패로 남긴다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GENIA_GH_LOGIN_TRIES: '1', GENIA_GH_LOGIN_TIMEOUT: '1' } });
  fakeGh(f, 'sleep 20', 0);
  const started = Date.now();
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 10000, '제한 시간에 끊겨야 한다');
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /login failed\(1회\)/);
  assert.match(status, /1초 안에 끝나지 않았습니다/);
});

test('gh 가 오류 출력 없이 곧바로 실패하면 시간 제한이 아니라 종료 코드로 남긴다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GENIA_GH_LOGIN_TRIES: '1' } });
  fakeGh(f, 'exit 3', 0);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /gh auth login 종료 3, 오류 출력 없음/);
  assert.doesNotMatch(status, /시간 제한/);
});

test('제한 시간에 끊기면 앞서 나온 출력이 있어도 시간 제한을 남긴다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GENIA_GH_LOGIN_TRIES: '1', GENIA_GH_LOGIN_TIMEOUT: '1' } });
  fakeGh(f, 'echo "retrying..." >&2; sleep 20', 0);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /retrying\.\.\./);
  assert.match(status, /1초 안에 끝나지 않았습니다/);
});

test('setup_git 뒤에 토큰 값을 담은 변수가 남지 않는다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GENIA_GH_LOGIN_TRIES: '1' } });
  fakeGh(f, 'echo boom >&2; exit 1', 0);
  const r = callLib(f.env, 'check_required && setup_git && echo "LEFT tokval=${tokval-none} mask=${mask-none}"');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /LEFT tokval=none mask=none/);
});

test('접두사 없는 토큰도 그 파일 값으로 가린다', (t) => {
  const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0' } });
  writeFileSync(f.d('run', 'repo-tokens', 'github', 'github.com'), 'PlainSecret12345\n');
  fakeGh(f, 'echo "bad credentials for PlainSecret12345" >&2; exit 1', 1);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const status = f.read('work', 'agents', 'kodi', 'state', 'git-auth.log');
  assert.match(status, /bad credentials for \*\*\*/);
  assert.doesNotMatch(status + r.stdout + r.stderr, /PlainSecret12345/);
});

test('로그인이 성공하면 git 도우미를 따로 걸지 않는다', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const cfg = spawnSync('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper'], { env: f.env, encoding: 'utf8' });
  assert.doesNotMatch(cfg.stdout, /x-access-token/);
  assert.doesNotMatch(f.read('work', 'agents', 'kodi', 'state', 'git-auth.log'), /git 도우미/);
});

test('GENIA_GH_LOGIN_TRIES 가 숫자가 아니거나 0(00 포함)이면 3번 시도한다', (t) => {
  for (const tries of ['abc', '00']) {
    const f = fixture(t, { env: { GENIA_GH_LOGIN_WAIT: '0', GENIA_GH_LOGIN_TRIES: tries } });
    fakeGh(f, 'exit 1', 1);
    const r = callLib(f.env, 'check_required && setup_git');
    assert.equal(r.status, 0, r.stderr);
    assert.equal((f.read('out', 'gh.log').match(/auth login/g) || []).length, 3, tries);
  }
});

test('logsInToEveryGithubHostAndGivesGitlabACredentialHelper', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('run', 'repo-tokens', 'github', 'ghe.example.com'), 'ghp_enterprisetoken\n');
  mkdirSync(f.d('run', 'repo-tokens', 'gitlab'), { recursive: true });
  writeFileSync(f.d('run', 'repo-tokens', 'gitlab', 'gitlab.iacloud.kr'), 'glpat_gitlabsecret\n');
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  const stdin = f.read('out', 'gh.stdin').trim().split('\n').sort();
  assert.deepEqual(stdin, ['stdin ghe.example.com ghp_enterprisetoken', 'stdin github.com ghp_secrettoken']);
  const args = f.read('out', 'gh.log');
  assert.match(args, /auth setup-git --hostname ghe\.example\.com/);
  assert.match(args, /auth setup-git --hostname github\.com/);
  // GitLab 은 gh 를 부르지 않는다
  assert.doesNotMatch(args, /gitlab/);
  assert.doesNotMatch(args + r.stdout + r.stderr, /ghp_|glpat_/);
  // git 이 자격 증명을 물으면 도우미가 그때 토큰 파일을 읽어 답한다 — 설정 파일에는 토큰이 없다.
  const fill = spawnSync('git', ['credential', 'fill'], {
    env: { ...f.env, GIT_TERMINAL_PROMPT: '0' },
    input: 'protocol=https\nhost=gitlab.iacloud.kr\n\n',
    encoding: 'utf8',
  });
  assert.equal(fill.status, 0, fill.stderr);
  assert.match(fill.stdout, /username=oauth2\npassword=glpat_gitlabsecret\n/);
  const gitconfig = readFileSync(join(f.env.HOME, '.gitconfig'), 'utf8');
  assert.doesNotMatch(gitconfig, /glpat_/);
  // 토큰이 바뀌면(Pod 를 다시 만들 때 파일이 바뀐다) 설정을 다시 쓰지 않아도 새 값을 답한다.
  writeFileSync(f.d('run', 'repo-tokens', 'gitlab', 'gitlab.iacloud.kr'), 'glpat_rotated\n');
  const again = spawnSync('git', ['credential', 'fill'], { env: f.env, input: 'protocol=https\nhost=gitlab.iacloud.kr\n\n', encoding: 'utf8' });
  assert.match(again.stdout, /password=glpat_rotated/);
});

test('setupCaMergesExtraCaWithSystemRootsAndExportsForEveryClient', (t) => {
  const f = fixture(t);
  writeFileSync(f.d('tmp', 'system.pem'), 'SYSTEM-ROOTS\n');
  // 추가 CA 가 없으면 아무것도 하지 않는다
  const none = callLib({ ...f.env, GENIA_SYSTEM_CA: f.d('tmp', 'system.pem') }, 'check_required && setup_ca && echo "ssl=${SSL_CERT_FILE:-}"');
  assert.match(none.stdout, /^ssl=$/m);

  mkdirSync(f.d('run', 'ca'), { recursive: true });
  writeFileSync(f.d('run', 'ca', 'ca.crt'), 'CORP-CA\n');
  const r = callLib(
    { ...f.env, GENIA_SYSTEM_CA: f.d('tmp', 'system.pem') },
    'check_required && setup_ca && printf "%s|%s|%s|%s|%s\\n" "$SSL_CERT_FILE" "$GIT_SSL_CAINFO" "$CURL_CA_BUNDLE" "$REQUESTS_CA_BUNDLE" "$NODE_EXTRA_CA_CERTS"',
  );
  assert.equal(r.status, 0, r.stderr);
  const bundle = join(f.env.HOME, '.genia-ca-bundle.pem');
  assert.equal(r.stdout.trim(), [bundle, bundle, bundle, bundle, f.d('run', 'ca', 'ca.crt')].join('|'));
  // 시스템 CA 를 대신하지 않고 합친다 — 추가분만이면 github.com 같은 공인 인증서가 깨진다
  assert.equal(readFileSync(bundle, 'utf8'), 'SYSTEM-ROOTS\nCORP-CA\n');
});

test('warnsOnlyWhenRepoTokensMissing', (t) => {
  const f = fixture(t);
  rmSync(f.d('run', 'repo-tokens'), { recursive: true });
  const r = callLib(f.env, 'check_required && setup_git');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /저장소 토큰/);
  assert.equal(existsSync(f.d('out', 'gh.log')), false);
});

test('exitsWhenConfigMissing', (t) => {
  const f = fixture(t);
  rmSync(f.d('run', 'config.json'));
  const r = spawnSync(entrypoint, [], { env: f.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /config\.json/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  const noName = { ...f.env };
  delete noName.GENIA_AGENT_NAME;
  writeFileSync(f.d('run', 'config.json'), JSON.stringify(CONFIG));
  const r2 = spawnSync(entrypoint, [], { env: noName, encoding: 'utf8' });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /GENIA_AGENT_NAME/);
});

// ---------------------------------------------------------------- 프로젝트·Playwright

test('listsAssignedProjectsFromServer', (t) => {
  const f = fixture(t, {
    // 고르기(실제 멤버·연결된 저장소·키 형식)는 서버가 한다 — 이미지는 받은 목록을 그대로 줄로 바꾼다(WP-1275).
    projects: [
      { projectKey: 'WP', name: 'WP', repositoryUrl: 'https://g/wp.git', repositoryBranch: null },
      { projectKey: 'WD', name: 'WD', repositoryUrl: 'https://g/wd.git', repositoryBranch: 'develop' },
      { projectKey: 'ZZ', name: 'ZZ', repositoryUrl: 'https://g/zz.git' },
    ],
  });
  const r = callLib(f.env, 'check_required && resolve_plugin_scripts && list_projects');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['WP\thttps://g/wp.git\t', 'WD\thttps://g/wd.git\tdevelop', 'ZZ\thttps://g/zz.git\t']);
});

/** 브라우저 폴더(PVC) 안의 경로. */
const pwPath = (f, ...p) => f.d('work', '.cache', 'ms-playwright', ...p);
const npmLog = (f) => (existsSync(f.d('out', 'npm.log')) ? f.read('out', 'npm.log').split('\n').filter(Boolean) : []);

test('ensurePlaywrightInstallsUnderStableFolder', (t) => {
  // 휘발 홈의 npx 캐시 대신 PVC 의 고정 폴더에 받아 설치 기록(.links)이 재시작 뒤에도 STALE 이 되지 않는다(WP-1683).
  const f = fixture(t);
  mkdirSync(f.d('work', 'tmp'), { recursive: true });
  const r = callLib(f.env, 'ensure_playwright 1.60.0');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(npmLog(f), ['install 1.60.0']);
  assert.ok(existsSync(pwPath(f, '.genia-installs', '1.60.0', 'node_modules', 'playwright-core', 'browsers.json')));
  for (const n of ['chromium-1600', 'chromium_headless_shell-1600']) assert.ok(existsSync(pwPath(f, n, 'INSTALLATION_COMPLETE')), n);
  // 받을 때는 Playwright 의 GC 를 끈다 — 지우기는 browser-prune 하나가 한다
  assert.equal(f.read('out', 'pw-install.log'), '1.60.0 skip-gc=1\n');
  assert.equal(f.read('work', '.cache', 'ms-playwright', '.links', '1.60.0'), pwPath(f, '.genia-installs', '1.60.0', 'node_modules', 'playwright-core'));
  assert.ok(!existsSync(pwPath(f, '.genia-chromium-1.60.0')));
  // 다 받았으면 다시 받지 않는다
  assert.equal(callLib(f.env, 'ensure_playwright 1.60.0').status, 0);
  assert.deepEqual(npmLog(f), ['install 1.60.0']);
});

test('ensurePlaywrightReinstallsWhenBrowserIncomplete', (t) => {
  // 「받았는지」는 표시 파일이 아니라 그 버전 browsers.json 의 chromium·headless shell 폴더의 INSTALLATION_COMPLETE 로 본다.
  const f = fixture(t);
  mkdirSync(f.d('work', 'tmp'), { recursive: true });
  assert.equal(callLib(f.env, 'ensure_playwright 1.60.0').status, 0);
  rmSync(pwPath(f, 'chromium_headless_shell-1600', 'INSTALLATION_COMPLETE'));
  assert.equal(callLib(f.env, 'ensure_playwright 1.60.0').status, 0);
  assert.deepEqual(npmLog(f), ['install 1.60.0', 'install 1.60.0']);
  assert.ok(existsSync(pwPath(f, 'chromium_headless_shell-1600', 'INSTALLATION_COMPLETE')));
  // 옛 표시만 있고 폴더가 없는 버전도 받는다(옛 이미지의 표시를 믿지 않는다)
  writeFileSync(pwPath(f, '.genia-chromium-1.61.0'), '');
  assert.equal(callLib(f.env, 'ensure_playwright 1.61.0').status, 0);
  assert.deepEqual(npmLog(f), ['install 1.60.0', 'install 1.60.0', 'install 1.61.0']);
});

test('ensurePlaywrightTrustsSeededSymlink', (t) => {
  // 베이스 이미지의 브라우저(/ms-playwright)를 건 심볼릭 링크 폴더에 INSTALLATION_COMPLETE 가 있으면 그 버전은 받지 않는다.
  const f = fixture(t);
  const base = f.d('base');
  for (const n of ['chromium-1600', 'chromium_headless_shell-1600']) {
    mkdirSync(join(base, n), { recursive: true });
    writeFileSync(join(base, n, 'INSTALLATION_COMPLETE'), '');
  }
  const core = pwPath(f, '.genia-installs', '1.60.0', 'node_modules', 'playwright-core');
  mkdirSync(core, { recursive: true });
  writeFileSync(join(core, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium', revision: '1600' }, { name: 'chromium-headless-shell', revision: '1600' }] }));
  mkdirSync(f.d('work', 'tmp'), { recursive: true });
  const r = callLib({ ...f.env, GENIA_BASE_BROWSERS: base }, 'seed_browsers && ensure_playwright 1.60.0');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(npmLog(f), []);
  assert.ok(lstatSync(pwPath(f, 'chromium-1600')).isSymbolicLink());
});

test('ensurePlaywrightAcceptsLegacyBrowsersJsonWithoutHeadlessShell', (t) => {
  // Playwright 1.48 이하의 browsers.json 에는 chromium-headless-shell 항목이 없다(1.49 부터) — 그때는 chromium 만 보고 「받음」으로 본다.
  // 아니면 받기 뒤에도 늘 실패(1)로 보여 다음 부팅마다 다시 받고, 브라우저 정리도 영영 건너뛴다.
  const f = fixture(t, { env: { FAKE_NPM_LEGACY: '1.48.2' } });
  mkdirSync(f.d('work', 'tmp'), { recursive: true });
  const r = callLib(f.env, 'ensure_playwright 1.48.2');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(pwPath(f, 'chromium-1482', 'INSTALLATION_COMPLETE')));
  assert.equal(callLib(f.env, 'ensure_playwright 1.48.2').status, 0);
  assert.deepEqual(npmLog(f), ['install 1.48.2']);
  // chromium 자체가 덜 받아졌으면 옛 형식이어도 다시 받는다
  rmSync(pwPath(f, 'chromium-1482', 'INSTALLATION_COMPLETE'));
  assert.equal(callLib(f.env, 'ensure_playwright 1.48.2').status, 0);
  assert.deepEqual(npmLog(f), ['install 1.48.2', 'install 1.48.2']);
});

test('ensurePlaywrightFailsWhenInstallFails', (t) => {
  // 받지 못하면 경고와 함께 1 — start_projects 가 이것을 보고 이번 부팅에서는 브라우저를 정리하지 않는다.
  const f = fixture(t, { env: { FAKE_NPM_FAIL: '1.60.0' } });
  mkdirSync(f.d('work', 'tmp'), { recursive: true });
  const r = callLib(f.env, 'ensure_playwright 1.60.0');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Playwright 1\.60\.0 의 chromium 을 받지 못했습니다/);
});

test('readsPlaywrightVersionFromLockfile', (t) => {
  // 규칙은 플러그인 gw-lib 의 gw_playwright_version 에 있다(WP-1683) — 엔트리포인트처럼 gw-lib 를 먼저 읽고 부른다.
  const f = fixture(t);
  const callLib = (env, script) => h.callLib([gwLib, lib], env, script);
  const lock = f.d('a');
  mkdirSync(lock);
  writeFileSync(join(lock, 'pnpm-lock.yaml'), "importers:\n  .:\n    devDependencies:\n      '@playwright/test':\n        specifier: ^1.58.0\n\npackages:\n\n  playwright-core@1.58.2:\n    resolution: {}\n  '@playwright/test@1.58.2':\n    resolution: {}\n");
  assert.equal(callLib(f.env, `playwright_version "${lock}"`).stdout, '1.58.2\n');
  const pkg = f.d('b');
  mkdirSync(pkg);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ devDependencies: { '@playwright/test': '^1.57.0' } }));
  assert.equal(callLib(f.env, `playwright_version "${pkg}"`).stdout, '1.57.0\n');
  const none = f.d('c');
  mkdirSync(none);
  const r = callLib(f.env, `playwright_version "${none}"`);
  assert.deepEqual([r.status, r.stdout], [1, '']);
});

test('pluginLockMismatchFailsBuild', (t) => {
  const ok = fixture(t);
  assert.equal(callLib(ok.env, `verify_plugin_lock "${lockFile}"`).status, 0);
  const bad = fixture(t, { pluginVersions: { 'feature-dev@anthropic-plugin-directory': '9.9.9-zzz' } });
  const r = callLib(bad.env, `verify_plugin_lock "${lockFile}"`);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /feature-dev@anthropic-plugin-directory/);
  // 플러그인 판은 같고 끝의 마켓플레이스 커밋만 다르면 통과 — 공식 디렉터리 저장소 커밋이 수시로 바뀌어 빌드가 멈췄다(v0.9.40·v0.9.42)
  const sameSemver = fixture(t, { pluginVersions: { 'feature-dev@anthropic-plugin-directory': '1.0.1-fa4eb54397ee' } });
  assert.equal(callLib(sameSemver.env, `verify_plugin_lock "${lockFile}"`).status, 0);
  // 플러그인 판이 바뀌면 커밋 꼬리가 있어도 실패
  const bumped = fixture(t, { pluginVersions: { 'feature-dev@anthropic-plugin-directory': '1.0.2-fa4eb54397ee' } });
  assert.notEqual(callLib(bumped.env, `verify_plugin_lock "${lockFile}"`).status, 0);
  // superpowers 는 latest — 새 판이 나와도 빌드를 멈추지 않는다(WP-1336)
  const newer = fixture(t, { pluginVersions: { 'superpowers@superpowers-marketplace': '9.9.9' } });
  assert.equal(callLib(newer.env, `verify_plugin_lock "${lockFile}"`).status, 0);
});

test('pluginLockMatchesTemplate', () => {
  // 이미지에 굳힌 버전(plugins.lock)과 Works 가 desired 로 내는 템플릿의 플러그인 버전이 같아야 한다 — 한쪽만 고치면 Pod 마다 다른 버전이 뜬다.
  const template = readFileSync(join(appDir, '..', 'workplace-api', 'src', 'main', 'resources', 'agent-templates', 'claude-code.yaml'), 'utf8');
  const fromTemplate = [...template.matchAll(/^\s*-\s*\{\s*marketplace:\s*([^,\s]+),\s*name:\s*([^,\s]+),\s*version:\s*([^\s}]+)\s*\}/gm)]
    .map(([, marketplace, name, version]) => `${name}@${marketplace} ${version}`)
    .sort();
  const fromLock = lockEntries.map(([id, version]) => `${id} ${version}`).sort();
  assert.ok(fromLock.length > 0);
  assert.deepEqual(fromTemplate, fromLock);
});

test('dockerfileInstallsKoreanFont', () => {
  // 한글이 WenQuanYi 폭으로 그려지면 배치를 재는 E2E 가 작업 공간에서만 실패한다 — Noto CJK 를 넣고 WenQuanYi 는 지운다(WP-1285).
  const dockerfile = readFileSync(join(appDir, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /apt-get install[^;]*\bfonts-noto-cjk\b/);
  assert.match(dockerfile, /apt-get purge -y fonts-wqy-zenhei/);
});

test('dockerfilesShareGlabAndNpmTarFixes', () => {
  // npm 이 번들로 품은 tar 는 npm 판을 올려도 CVE 판 그대로라(WP-2448) 같은 7.5 줄 수정판으로 그 자리만 바꾼다.
  // 5개 이미지가 같은 값을 쓰고, 덮어쓰기 절차(받기 → 교체 → 판 확인)가 빠지지 않았는지 본다.
  const apps = ['claude-code', 'codex', 'genia-code', 'opencode', 'antigravity'];
  const dockerfiles = apps.map((app) => [app, readFileSync(join(appDir, '..', `workplace-agent-${app}`, 'Dockerfile'), 'utf8')]);
  const arg = (d, name) => d.match(new RegExp(`^ARG ${name}=(\\S+)$`, 'm'))?.[1];
  // CLAUDE_CODE_VERSION 도 같아야 한다 — 한 이미지만 올리면 실행기마다 Code Mode 동작이 갈린다(WP-3206)
  for (const name of ['NPM_VERSION', 'NPM_TAR_VERSION', 'GLAB_VERSION', 'GLAB_SHA256_AMD64', 'GLAB_SHA256_ARM64', 'CLAUDE_CODE_VERSION']) {
    const base = arg(dockerfiles[0][1], name);
    assert.ok(base, `claude-code ${name}`);
    for (const [app, d] of dockerfiles) assert.equal(arg(d, name), base, `${app} ${name}`);
  }
  // glab 은 1.140.0 으로 올린다(WP-3078 — go1.27.5·x/net 0.64.0) — 값이 바뀌었는지 고정해 되돌림을 막는다
  assert.equal(arg(dockerfiles[0][1], 'GLAB_VERSION'), '1.140.0');
  // glab 설치 파일의 sha256 도 같이 고정한다 — 판만 바뀌고 체크섬이 옛 값으로 남는 실수를 막는다
  assert.equal(arg(dockerfiles[0][1], 'GLAB_SHA256_AMD64'), 'ae615c2ab15169ab257f757732c52bf41ec884214d50281e03200bd70f2e0ede');
  assert.equal(arg(dockerfiles[0][1], 'GLAB_SHA256_ARM64'), '4c9e0359204ad51558b5c4fc8540b5b6c85681c2eec1da54585f23e815f16a0a');
  // tar 는 수정판으로 고정한다 — 5종이 함께 옛 판으로 돌아가도 일치 단언은 통과하므로(WP-2448 최종 리뷰 지적)
  assert.equal(arg(dockerfiles[0][1], 'NPM_TAR_VERSION'), '7.5.24');
  for (const [app, d] of dockerfiles) {
    // (a) npm 설치 바로 다음 줄에서 번들 tar 위치를 잡는다
    assert.match(d, /npm install -g --no-fund --no-audit "npm@\$\{NPM_VERSION\}"; \\\n    npm_tar="\$\(npm root -g\)\/npm\/node_modules\/tar"; \\\n/, `${app} npm_tar 위치`);
    // (b) 고정 판 tar 를 받아 (c) 교체된 판이 맞는지 확인한다
    assert.match(d, /npm pack --silent --pack-destination \/tmp "tar@\$\{NPM_TAR_VERSION\}"/, `${app} npm pack`);
    assert.match(d, /test "\$\(node -p "require\(process\.argv\[1\]\)\.version" "\$npm_tar\/package\.json"\)" = "\$\{NPM_TAR_VERSION\}"/, `${app} 판 확인`);
  }
  // kubectl 은 운영·PoC 서버(v1.36)와 같은 minor 로 고정한다(WP-2448) — 배포 담당 AI 가 쓰는 claude-code 이미지의 값을 본다.
  assert.equal(arg(dockerfiles[0][1], 'KUBECTL_VERSION'), 'v1.36.8');});

test('dockerfilesBakePlaywrightCliWithHeadlessChromium', () => {
  // 화면 탐색 스킬은 브라우저를 playwright-cli 로만 다룬다 — 두 작업 공간 이미지 모두 손으로 깔지 않고 바로 쓰게 굳힌다(WP-1404).
  const files = [join(appDir, 'Dockerfile'), join(appDir, '..', 'workplace-agent-genia-code', 'Dockerfile')];
  const versions = files.map((p) => {
    const d = readFileSync(p, 'utf8');
    // 고정 버전으로 npm 전역 설치
    assert.match(d, /npm install -g [^;]*"@playwright\/cli@\$\{PLAYWRIGHT_CLI_VERSION\}"/, p);
    // cli 가 품은 Playwright 의 chromium 을 베이스 브라우저 폴더에 받는다 — GC 가 베이스 chromium 을 지우지 않게
    assert.match(d, /PLAYWRIGHT_SKIP_BROWSER_GC=1 node "\$core\/cli\.js" install --no-shell chromium/, p);
    // Pod 에는 화면·Google Chrome 이 없다 — 전역 설정으로 chromium headless 를 기본으로 두고, 빌드 때 실제로 열어 본다
    const cfg = d.match(/'(\{"browser":.*\})' > \/home\/agent\/\.playwright\/cli\.config\.json/)?.[1];
    assert.ok(cfg, p);
    assert.deepEqual(JSON.parse(cfg), { browser: { browserName: 'chromium', launchOptions: { channel: 'chromium', headless: true } } });
    assert.match(d, /playwright-cli open about:blank; \\\n\s+playwright-cli close/, p);
    // 품은 playwright-core 를 고정 이름으로 가리킨다 — 엔트리포인트가 PVC 의 설치 기록에 올린다(seed_browsers)
    assert.match(d, /ln -sfn "\$core" \/opt\/genia\/playwright-cli-core/, p);
    // 실행 때는 GC 를 끄지 않는다 — 끄면 저장소 Playwright 버전이 바뀔 때마다 옛 브라우저가 PVC 에 쌓인다
    assert.doesNotMatch(d, /^\s+PLAYWRIGHT_SKIP_BROWSER_GC=1 \\$/m, p);
    return d.match(/^ARG PLAYWRIGHT_CLI_VERSION=(\d+\.\d+\.\d+)$/m)?.[1];
  });
  assert.ok(versions[0]);
  assert.equal(versions[0], versions[1]); // 두 실행기가 같은 cli 로 탐색한다
});

test('seedBrowsersRegistersPlaywrightCliInstall', (t) => {
  // 저장소 Playwright 를 받을 때 GC 는 설치 기록(.links)에 있는 설치의 브라우저만 남긴다 — cli 의 chromium 이 지워지지 않게 올린다(WP-1404).
  const core = mkdtempSync(join(tmpdir(), 'gw-pwcore-'));
  t.after(() => rmSync(core, { recursive: true, force: true }));
  const f = fixture(t, { env: { GENIA_PLAYWRIGHT_CLI_CORE: core } });
  assert.equal(callLib(f.env, 'seed_browsers').status, 0);
  assert.ok(!existsSync(f.d('work', '.cache', 'ms-playwright', '.links', 'genia-playwright-cli'))); // browsers.json 없는 폴더는 설치가 아니다
  writeFileSync(join(core, 'browsers.json'), '{"browsers":[]}');
  assert.equal(callLib(f.env, 'seed_browsers').status, 0);
  assert.equal(f.read('work', '.cache', 'ms-playwright', '.links', 'genia-playwright-cli'), core);
});

test('startDisplayLaunchesXvfbOnlyWithoutDisplay', (t) => {
  // 탐색 스킬은 --headed 로 띄운다 — 화면 없는 Pod 에서는 가상 화면을 띄우고 DISPLAY 를 칸에 물려준다(WP-1404).
  const f = fixture(t);
  const xvfb = f.d('bin', 'fake-xvfb');
  writeFileSync(xvfb, `#!/bin/sh\nprintf '%s\\n' "$*" > "$FAKE_OUT/xvfb.args"\n`);
  chmodSync(xvfb, 0o755);
  const run = (env) => callLib({ ...f.env, GENIA_XVFB: xvfb, ...env }, 'start_display; wait; printf "%s" "${DISPLAY:-}"');
  const r = run({});
  assert.equal(r.stdout, ':99');
  assert.equal(f.read('out', 'xvfb.args'), ':99 -screen 0 1920x1080x24 -nolisten tcp\n');
  rmSync(f.d('out', 'xvfb.args'));
  // 이미 화면이 있으면 그대로 둔다
  assert.equal(run({ DISPLAY: ':5' }).stdout, ':5');
  assert.ok(!existsSync(f.d('out', 'xvfb.args')));
  // Xvfb 가 없으면 건너뛴다(DISPLAY 를 내보내지 않는다)
  assert.equal(callLib(f.env, 'start_display; printf "%s" "${DISPLAY:-}"').stdout, '');
});

test('dockerfilesInstallPortAndMacDefaultTools', () => {
  // Mac 에 기본으로 있어 스크립트가 당연히 쓰는 명령 — 없으면 live-stack·explore-stack 의 포트 찾기가 기동 타임아웃까지 헛돈다(WP-1404).
  // AI 는 Pod 에서 root 가 아니라 깔 수 없으니 이미지에 넣고, 빌드 때 lsof·ss·ip·nc 가 실제로 도는지 본다.
  const want = ['lsof', 'iproute2', 'netcat-openbsd', 'net-tools', 'psmisc', 'file', 'xxd', 'bsdextrautils', 'bc', 'zip', 'dnsutils', 'iputils-ping', 'rsync', 'uuid-runtime'];
  for (const p of [join(appDir, 'Dockerfile'), join(appDir, '..', 'workplace-agent-genia-code', 'Dockerfile')]) {
    const d = readFileSync(p, 'utf8');
    const apt = d.match(/apt-get install -y --no-install-recommends \\\n([^;]*);/)?.[1] ?? '';
    const pkgs = apt.split(/[\s\\]+/).filter(Boolean);
    for (const w of want) assert.ok(pkgs.includes(w), `${p}: ${w}`);
    assert.match(d, /lsof -v 2>&1 \| grep -q revision; ss -V; ip -V; nc -h 2>&1 \| grep -q OpenBSD/, p);
  }
});

test('buildSkipsGeniaWorksWhenMarketplaceUnreachable', (t) => {
  // 빌더에서 Works 서버에 닿지 않으면 genia-works 만 굳히지 않고 빌드는 계속된다(Pod 가 뜰 때 받는다).
  const f = fixture(t, { env: { FAKE_FAIL_PLUGIN: 'marketplace add https://unreachable.example' } });
  const list = JSON.parse(f.read('out', 'plugins.json')).filter((p) => p.id !== 'genia-works@genia-works');
  writeFileSync(f.d('out', 'plugins.json'), JSON.stringify(list));
  const r = callLib(f.env, `install_plugins "${lockFile}" https://unreachable.example`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /genia-works 마켓플레이스/);
  assert.doesNotMatch(f.read('out', 'claude-plugin.log'), /plugin install genia-works@genia-works/);
  // 다른 플러그인 설치가 실패하면 여전히 빌드 실패다.
  const g = fixture(t, { env: { FAKE_FAIL_PLUGIN: 'install superpowers' } });
  assert.notEqual(callLib(g.env, `install_plugins "${lockFile}" https://x.example`).status, 0);
});

// ---------------------------------------------------------------- 엔트리포인트 전체(진짜 tmux·플러그인 스크립트)

tmuxTest('panesReceiveTenantAndGenerationEnv', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  const lines = f.read('out', 'pane-WP.env').split('\n');
  const aiDir = f.d('work', 'agents', 'kodi');
  // agent-project 는 워크스페이스·generation 을 넘기지 않는다 — 엔트리포인트가 띄운 tmux 서버의 환경으로 칸까지 간다.
  // 이 값이 없으면 gw-status 가 보고하지 않아(쉴 때 교체 불가) 여러 워크스페이스 AI 가 엉뚱한 워크스페이스로 붙는다.
  for (const want of [
    'GENIA_AGENT_GENERATION=7',
    'GENIA_WORKS_TENANT=3',
    'GENIA_WORKS_AS=kodi',
    `GENIA_WORKS_AGENT_DIR=${aiDir}`,
    'GENIA_WORKS_API_URL=http://127.0.0.1:9/api/v1',
    'CLAUDE_CODE_OAUTH_TOKEN=set',
    'arg bypassPermissions',
    'arg /loop /genia-works:work-loop WP',
  ]) {
    assert.ok(lines.includes(want), `${want} 가 없습니다:\n${lines.join('\n')}`);
  }
  // 연결 정보에 config.queue 가 있어도(fixture 의 queue: 'AI 개발팀') 무시한다 — 칸 인자에 --queue 가 없고, 저장도 로그 경고도 없다(WP-2708).
  assert.ok(!lines.some((l) => l.includes('--queue')), lines.join('\n'));
  assert.doesNotMatch(readFileSync(join(aiDir, 'agent.conf'), 'utf8'), /queue=/);
  assert.doesNotMatch(e.log(), /대기열/);
  // 저장소는 AI 폴더 아래, 신뢰는 AI 폴더와 저장소 모두, Playwright 는 lock 의 버전으로 받았다
  assert.ok(existsSync(join(aiDir, 'repos', 'WP', 'pnpm-lock.yaml')));
  const trust = JSON.parse(f.read('home', '.claude.json')).projects;
  assert.equal(trust[aiDir].hasTrustDialogAccepted, true);
  assert.equal(trust[join(aiDir, 'repos', 'WP')].hasTrustDialogAccepted, true);
  assert.deepEqual(f.read('out', 'npm.log').split('\n').filter(Boolean), ['install 1.60.0']);
  assert.doesNotMatch(e.log(), /oauth-secret-value|ghp_secrettoken|ak_testkey123/);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

// WP-1500: AI 폴더(agent.conf)는 Pod 를 지워도 남는다 — 다른 실행기 템플릿으로 돌던 AI 의 cli=opencode 가 남아 있어도
// 부팅마다 cli=claude 로 덮어써 칸이 claude 로 떠야 한다(덮어쓰지 않으면 gw-opencode-loop 를 띄우다 ENOENT 로 멈췄다).
tmuxTest('bootOverwritesLeftoverCliWithClaude', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const aiDir = f.d('work', 'agents', 'kodi');
  mkdirSync(aiDir, { recursive: true });
  writeFileSync(join(aiDir, 'agent.conf'), 'cli=opencode\n');
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  const conf = readFileSync(join(aiDir, 'agent.conf'), 'utf8');
  assert.match(conf, /^cli=claude$/m);
  assert.doesNotMatch(conf, /opencode/);
  assert.ok(f.read('out', 'pane-WP.env').split('\n').includes('arg /loop /genia-works:work-loop WP'));
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('supervisorRevivesDeadPane', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  await until(() => panes(f.tmux).some((p) => p.win === 'events'), '알림 감시 창', 10000, e.log);
  // 칸의 claude 가 죽는다 → 감독이 그 자리에서 다시 띄운다
  rmSync(f.d('out', 'pane-WP.env'));
  const wp = panes(f.tmux).find((p) => p.key === 'WP');
  process.kill(wp.pid, 'SIGKILL');
  await until(() => existsSync(f.d('out', 'pane-WP.env')), '되살린 WP 칸', 15000, e.log);
  assert.equal(panes(f.tmux).filter((p) => p.key === 'WP').length, 1);
  // 감시 창이 사라져도 감독이 다시 띄운다(모든 칸이 쉬는 동안에도 「연결됨」이 이어지게)
  f.tmux('kill-window', '-t', '=kodi:=events');
  await until(() => panes(f.tmux).some((p) => p.win === 'events' && !p.dead), '다시 띄운 감시 창', 15000, e.log);
  await until(() => /WP: revived/.test(e.log()), 'revived 로그', 10000, e.log);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('restartsLongRunningPane', async (t) => {
  const f = fixture(t, { env: { GENIA_RESTART_AFTER: '2' } });
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  rmSync(f.d('out', 'pane-WP.env'));
  // 칸이 정한 나이를 넘으면(운영 6일 — /loop 7일 만료 전) 죽지 않았어도 다시 띄운다
  await until(() => existsSync(f.d('out', 'pane-WP.env')), '다시 띄운 WP 칸', 15000, e.log);
  // 로그 줄은 agent-project 가 돌아온 뒤에 남는다 — 칸이 먼저 뜰 수 있어 기다린다.
  await until(() => /WP: restarted/.test(e.log()), 'restarted 로그', 10000, e.log);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

// WP-2483 리뷰 후속 — agent-project start 가 신뢰를 못 적고 남긴 표지(state/trust-failed-<키>)를 감독이 회차마다 다시 적어 본다.
test('retryTrustRewritesTrustOrLogsWhyItStillFailsOncePerReason', (t) => {
  const f = fixture(t);
  const aiDir = f.d('work', 'agents', 'kodi');
  const repo = join(aiDir, 'repos', 'WP');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(aiDir, 'state'), { recursive: true });
  const mark = join(aiDir, 'state', 'trust-failed-WP');
  const cj = f.d('home', '.claude.json');
  writeFileSync(cj, JSON.stringify({ userID: 'u1' }));
  // 표지가 없으면 아무것도 하지 않고 1(칸을 다시 띄우지 않는다).
  let r = callLib(f.env, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr, '');
  // 다른 프로세스가 잠금을 쥐고 있어 아직 못 적으면 1, 표지는 남고 이유가 감독 로그에 남는다.
  writeFileSync(mark, '처음 띄울 때의 이유\n');
  mkdirSync(cj + '.lock');
  writeFileSync(join(cj + '.lock', 'x'), ''); // 비지 않은 잠금 폴더 — 넘겨받지 못한다
  r = callLib({ ...f.env, GW_CLAUDE_TRUST_TRIES: '1' }, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 1, r.stderr);
  assert.ok(existsSync(mark));
  // 이유는 표지(처음 띄울 때의 것)가 아니라 지금 gw-claude-trust 가 낸 것이다.
  assert.match(r.stderr, /\[entrypoint\] 경고: WP 저장소 폴더 신뢰를 아직 적지 못했습니다\(gw-claude-trust: 잠금\(.*\)을 잡지 못했다/);
  assert.doesNotMatch(r.stderr, /처음 띄울 때의 이유/);
  // 같은 이유로 또 못 적으면 경고는 다시 남기지 않는다(회차마다 로그가 덮이지 않게).
  r = callLib({ ...f.env, GW_CLAUDE_TRUST_TRIES: '1' }, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /아직 적지 못했습니다/);
  // 잠금이 풀리면 적고 0(감독이 칸을 다시 띄운다). 표지는 다시 띄우기가 끝날 때 agent-project 가 지우므로 여기서는 남는다
  // — 다시 띄우기가 busy 로 실패해도 다음 회차에 또 하게.
  rmSync(cj + '.lock', { recursive: true });
  r = callLib(f.env, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(mark));
  assert.match(r.stderr, /WP: 저장소 폴더 신뢰를 다시 적었습니다/);
  const j = JSON.parse(f.read('home', '.claude.json'));
  assert.equal(j.projects[repo].hasTrustDialogAccepted, true);
  assert.equal(j.userID, 'u1');
  // 다시 띄우기가 실패해 표지가 남으면 다음 회차도 0(또 다시 띄운다) — 다만 같은 줄을 회차마다 쌓지 않는다(WP-2483 리뷰 수정).
  r = callLib(f.env, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /다시 적었습니다/);
  // 표지가 지워지면(칸이 떴다) 기록도 지워, 다음에 또 못 적으면 처음부터 다시 알린다.
  rmSync(mark);
  r = callLib(f.env, 'check_required && resolve_plugin_scripts && retry_trust WP');
  assert.equal(r.status, 1, r.stderr);
  assert.ok(!existsSync(join(aiDir, 'state', 'trust-warned-WP')));
});

tmuxTest('supervisorRestartsPaneLeftWithoutTrustOnceTrustIsWritten', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  await until(() => /WP: started/.test(e.log()), 'started 로그', 10000, e.log);
  // 부팅 뒤 add 로 띄운 칸이 신뢰를 못 적은 채 뜬 상태를 흉내 낸다 — 칸은 살아 있고(신뢰 창에 멈춤) 표지만 남았다.
  const aiDir = f.d('work', 'agents', 'kodi');
  const repo = join(aiDir, 'repos', 'WP');
  const cj = f.d('home', '.claude.json');
  const j = JSON.parse(f.read('home', '.claude.json'));
  delete j.projects[repo];
  writeFileSync(cj, JSON.stringify(j));
  rmSync(f.d('out', 'pane-WP.env'));
  writeFileSync(join(aiDir, 'state', 'trust-failed-WP'), '잠금을 잡지 못했다\n');
  // 감독이 다음 회차에 신뢰를 다시 적고 그 칸을 다시 띄운다.
  await until(() => /WP: 저장소 폴더 신뢰를 다시 적었습니다/.test(e.log()), '다시 적음 로그', 15000, e.log);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), '다시 띄운 WP 칸', 15000, e.log);
  await until(() => /WP: restarted/.test(e.log()), 'restarted 로그', 10000, e.log);
  assert.ok(!existsSync(join(aiDir, 'state', 'trust-failed-WP')));
  assert.equal(JSON.parse(f.read('home', '.claude.json')).projects[repo].hasTrustDialogAccepted, true);
  assert.equal(panes(f.tmux).filter((p) => p.key === 'WP').length, 1);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('sigtermStopsPanesAndExitsZero', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  // 감시 창은 엔트리포인트가 칸을 다 띄운 뒤에 챙긴다 — 둘 다 뜬 뒤에 끈다.
  await until(() => panes(f.tmux).some((p) => p.win === 'events'), '알림 감시 창', 10000, e.log);
  const pids = panes(f.tmux).map((p) => p.pid);
  assert.ok(pids.length >= 2); // WP 칸 + 감시 창
  const t0 = Date.now();
  e.child.kill('SIGTERM');
  const { code } = await e.exited;
  assert.equal(code, 0);
  assert.ok(Date.now() - t0 < 15000, '칸이 끝나면 40초를 다 기다리지 않는다');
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

tmuxTest('doesNotExitWhenLoopsStop', async (t) => {
  const f = fixture(t);
  writeFileSync(f.d('out', 'exit-now'), '');
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  // work-loop 가 멈추고(DRAIN 등) claude 가 끝나도 엔트리포인트는 끝내지 않는다 — 끝내면 kubelet 이 같은 generation 으로 헛돈다
  await sleep(3500);
  assert.equal(e.child.exitCode, null, e.log());
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

/** 프로젝트 여러 개 — 키별 저장소(루트 폴더가 따로 있는 bare repo)와 목록 JSON. */
function severalProjects(f, specs) {
  const list = specs.map(({ key, pw, broken }) => ({
    projectKey: key,
    name: key,
    repositoryUrl: broken ? f.d('git', 'missing', `${key}.git`) : bareRepo(f.d('git', key), pw),
  }));
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(list));
}

tmuxTest('startsSeveralProjectsSkipsFailedCloneAndInstallsSharedPlaywrightOnce', async (t) => {
  // AA·BB 는 Playwright 1.60.0 을 같이 쓰고, CC 는 1.61.0, DD 는 clone 이 실패한다. 브라우저는 버전마다 한 번씩만, 서로 동시에(WP-1267).
  const f = fixture(t, { env: { FAKE_NPM_RENDEZVOUS: '2' } });
  severalProjects(f, [{ key: 'AA' }, { key: 'BB' }, { key: 'CC', pw: '1.61.0' }, { key: 'DD', broken: true }]);
  const e = startEntrypoint(t, f.env);
  const aiDir = f.d('work', 'agents', 'kodi');
  await until(() => ['AA', 'BB', 'CC'].every((k) => existsSync(f.d('out', `pane-${k}.env`))), 'AA·BB·CC 칸의 claude', 40000, e.log);
  await until(() => panes(f.tmux).some((p) => p.win === 'events'), '알림 감시 창', 10000, e.log);
  // 실패한 프로젝트는 칸이 없고 이유가 로그에 남는다 — 다른 프로젝트에는 영향이 없다
  assert.ok(!existsSync(f.d('out', 'pane-DD.env')));
  assert.deepEqual(panes(f.tmux).filter((p) => p.key).map((p) => p.key).sort(), ['AA', 'BB', 'CC']);
  assert.match(e.log(), /DD: .*clone-failed/);
  assert.match(e.log(), /AA: cloned/);
  assert.match(e.log(), /BB: cloned/);
  for (const k of ['AA', 'BB', 'CC']) assert.ok(existsSync(join(aiDir, 'repos', k, 'pnpm-lock.yaml')), k);
  // 버전별 한 번 — 같은 버전을 쓰는 프로젝트가 둘이어도 npm 은 한 번, 두 버전은 서로 기다리지 않고 함께 돌았다
  assert.deepEqual(f.read('out', 'npm.log').split('\n').filter(Boolean).sort(), ['install 1.60.0', 'install 1.61.0']);
  assert.ok(existsSync(f.d('out', 'npm-seen-1.60.0')) && existsSync(f.d('out', 'npm-seen-1.61.0')), '두 버전이 동시에 돌지 않았습니다');
  // PVC 의 고정 폴더에 받았다(WP-1683) — 옛 받기 표시는 더는 만들지 않는다
  for (const v of ['1.60.0', '1.61.0']) {
    assert.ok(existsSync(f.d('work', '.cache', 'ms-playwright', '.genia-installs', v, 'node_modules', 'playwright-core', 'browsers.json')), v);
    assert.ok(!existsSync(f.d('work', '.cache', 'ms-playwright', `.genia-chromium-${v}`)), v);
  }
  // 폴더 신뢰는 칸을 띄우기 전에 한 번에 적었다
  const trust = JSON.parse(f.read('home', '.claude.json')).projects;
  for (const k of ['AA', 'BB', 'CC']) assert.equal(trust[join(aiDir, 'repos', k)].hasTrustDialogAccepted, true);
  // 임시 폴더는 남기지 않는다
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('boot.')), []);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('sigtermDuringParallelBootExitsZeroWithoutWaiting', async (t) => {
  // 브라우저를 받는 중(npm 이 15초 붙잡힘)에 SIGTERM — 뒤에서 도는 일들이 on_term 을 막지 않고 바로 정리·종료한다.
  const f = fixture(t, { env: { FAKE_NPM_HANG: '1' } });
  severalProjects(f, [{ key: 'AA' }, { key: 'BB', pw: '1.61.0' }]);
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'npm-started-1.60.0')) && existsSync(f.d('out', 'npm-started-1.61.0')), '브라우저 받기 시작', 30000, e.log);
  const t0 = Date.now();
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
  assert.ok(Date.now() - t0 < 10000, 'SIGTERM 이 뒤에서 도는 일을 기다렸습니다');
  assert.ok(!existsSync(f.d('out', 'pane-AA.env')), '종료 신호를 받은 뒤에는 칸을 띄우지 않는다');
  // 서브셸뿐 아니라 실제 일을 하는 손자(npm·그 자식)까지 끝났고, 부팅 임시 폴더도 치웠다
  const pids = f.read('out', 'npm-pids').split('\n').filter(Boolean).map(Number);
  assert.equal(pids.length, 4); // 버전 둘 × (npm, sleep)
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), `pid ${pid} 가 아직 살아 있습니다`);
  assert.deepEqual(readdirSync(f.d('work', 'tmp')).filter((n) => n.startsWith('boot.')), []);
});

tmuxTest('sigtermDuringDiskSweepKillsSweepAndSupervisorKeepsRevivingPanes', async (t) => {
  // 디스크 정리는 감독 회차 밖 백그라운드로 돈다(WP-2397) — ① 정리가 도는 동안에도 감독이 죽은 칸을 되살리고 ② SIGTERM 은 도는 정리와 자손을 끄고 0 으로 끝낸다.
  // 도장을 옛날로 두고 간격·최소 간격을 줄여 부팅 뒤 첫 회차에 정리가 돈다. 가짜 agent-sweep 은 잠금이 있을 때(=디스크 정리, 부팅 정리가 아니라)만 오래 잔다.
  const secs = 851 + (process.pid % 40);
  const f = fixture(t, { env: { GENIA_DISK_SWEEP_EVERY: '3600', GENIA_DISK_SWEEP_MIN_GAP: '0' } });
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  rmSync(f.d('plugin', 'scripts', 'agent-sweep'), { force: true });
  exe(f.d('plugin', 'scripts', 'agent-sweep'), `#!/bin/sh
# 디스크 정리는 --skip-active <AI 폴더> 로 부르므로 AI 폴더는 마지막 인자다(WP-2398).
for last; do :; done
if [ -e "$last/state/disk-sweep.lock" ]; then
  exec sleep ${secs}
fi
exit 0
`);
  const state = f.d('work', 'agents', 'kodi', 'state');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'disk-swept'), `${Math.floor(Date.now() / 1000) - 200000}\n`);
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  await until(() => sleepPids(secs).length > 0, '디스크 정리의 agent-sweep(sleep)이 뜸', 30000, e.log);
  // 정리가 도는 중에 칸의 claude 가 죽는다 → 감독이 그 자리에서 다시 띄운다(회차가 정리에 막히지 않는다)
  for (let round = 0; round < 2; round++) {
    rmSync(f.d('out', 'pane-WP.env'));
    const wp = panes(f.tmux).find((p) => p.key === 'WP');
    process.kill(wp.pid, 'SIGKILL');
    await until(() => existsSync(f.d('out', 'pane-WP.env')), `정리 중 되살린 WP 칸(${round + 1}번째)`, 15000, e.log);
    assert.ok(sleepPids(secs).length > 0, '정리가 아직 돌고 있어야 합니다');
  }
  const t0 = Date.now();
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
  assert.ok(Date.now() - t0 < 15000, 'SIGTERM 이 도는 정리를 기다렸습니다');
  assert.deepEqual(sleepPids(secs), [], 'SIGTERM 뒤에도 정리의 agent-sweep(sleep)이 남았습니다');
  assert.ok(!existsSync(join(state, 'disk-sweep.lock')), '잠금이 남았습니다');
});

/**
 * AA(1.60.0)·BB(1.61.0) 로 한 번 부팅해 칸이 뜨면 끈다 — 재부팅 테스트의 첫 부팅. playwright-cli 의 core(rev 1700)를 이미지처럼 두고
 * (GENIA_PLAYWRIGHT_CLI_CORE — seed_browsers 가 설치 기록에 올린다) 그 chromium 은 PVC 에 진짜 폴더로 둔다(호스트에서 받은 모양).
 */
async function bootTwoVersionsThenStop(t) {
  const cli = mkdtempSync(join(tmpdir(), 'gw-pwcli-'));
  t.after(() => rmSync(cli, { recursive: true, force: true }));
  writeFileSync(join(cli, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium', revision: '1700' }] }));
  const f = fixture(t, { env: { GENIA_PLAYWRIGHT_CLI_CORE: cli } });
  mkdirSync(pwPath(f, 'chromium-1700'), { recursive: true });
  writeFileSync(pwPath(f, 'chromium-1700', 'INSTALLATION_COMPLETE'), '');
  severalProjects(f, [{ key: 'AA' }, { key: 'BB', pw: '1.61.0' }]);
  const e = startEntrypoint(t, f.env);
  await until(() => ['AA', 'BB'].every((k) => existsSync(f.d('out', `pane-${k}.env`))), 'AA·BB 칸의 claude', 40000, e.log);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
  // AA 의 저장소가 Playwright 를 1.62.0 으로 올렸다 — work-loop 가 MAIN 을 새 main 으로 옮긴 모양(엔트리포인트의 fetch 는 작업 트리를 옮기지 않는다).
  writeFileSync(f.d('work', 'agents', 'kodi', 'repos', 'AA', 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n\npackages:\n\n  '@playwright/test@1.62.0':\n    resolution: {}\n");
  for (const k of ['AA', 'BB']) rmSync(f.d('out', `pane-${k}.env`));
  return f;
}

tmuxTest('rebootAfterVersionChangeDropsOnlyOldBrowsers', async (t) => {
  // 다른 저장소(BB)가 아직 쓰는 1.61 과 playwright-cli 의 chromium 은 남고, 아무도 쓰지 않게 된 1.60 만 사라진다(WP-1683).
  const f = await bootTwoVersionsThenStop(t);
  const e = startEntrypoint(t, f.env);
  await until(() => ['AA', 'BB'].every((k) => existsSync(f.d('out', `pane-${k}.env`))), '다시 띄운 AA·BB 칸', 40000, e.log);
  for (const n of ['chromium-1600', 'chromium_headless_shell-1600', join('.genia-installs', '1.60.0'), join('.links', '1.60.0')]) {
    assert.ok(!existsSync(pwPath(f, n)), `${n} 가 남았습니다\n${e.log()}`);
  }
  for (const n of ['chromium-1610', 'chromium_headless_shell-1610', 'chromium-1620', 'chromium_headless_shell-1620', join('.genia-installs', '1.61.0'), join('.genia-installs', '1.62.0'), 'chromium-1700']) {
    assert.ok(existsSync(pwPath(f, n)), `${n} 가 사라졌습니다\n${e.log()}`);
  }
  assert.match(e.log(), /브라우저 정리: removed chromium-1600/);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('skipsPruneWhenAnyInstallFails', async (t) => {
  // 받기가 하나라도 실패하면 정리하지 않는다 — 실패한 버전 대신 쓸 수 있는 옛 브라우저를 지우지 않게. 칸은 그대로 띄운다.
  const f = await bootTwoVersionsThenStop(t);
  mkdirSync(pwPath(f, 'chromium-1500'), { recursive: true });
  const e = startEntrypoint(t, { ...f.env, FAKE_NPM_FAIL: '1.62.0' });
  await until(() => ['AA', 'BB'].every((k) => existsSync(f.d('out', `pane-${k}.env`))), '다시 띄운 AA·BB 칸', 40000, e.log);
  assert.ok(existsSync(pwPath(f, 'chromium-1500')));
  assert.ok(existsSync(pwPath(f, 'chromium-1600')));
  assert.match(e.log(), /브라우저 받기에 실패한 버전이 있어 이번에는 브라우저를 정리하지 않습니다/);
  assert.doesNotMatch(e.log(), /브라우저 정리: removed/);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

tmuxTest('legacyPlaywrightVersionStillPrunesBrowsers', async (t) => {
  // 1.48 형식(chromium-headless-shell 없음) 저장소만 있어도 받기가 성공으로 보여 안 쓰는 브라우저 정리가 돈다.
  const f = fixture(t, { env: { FAKE_NPM_LEGACY: '1.48.2' } });
  mkdirSync(pwPath(f, 'chromium-1500'), { recursive: true });
  writeFileSync(pwPath(f, 'chromium-1500', 'INSTALLATION_COMPLETE'), '');
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git'), '1.48.2'))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  assert.ok(!existsSync(pwPath(f, 'chromium-1500')), `chromium-1500 이 남았습니다\n${e.log()}`);
  assert.ok(existsSync(pwPath(f, 'chromium-1482', 'INSTALLATION_COMPLETE')));
  assert.match(e.log(), /브라우저 정리: removed chromium-1500/);
  assert.doesNotMatch(e.log(), /받지 못했습니다|정리하지 않습니다/);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

// ---------------------------------------------------------------- 부팅 때 워크트리 정리(WP-1683)

/** 테스트용 git — 커밋 신원·전역 설정에 기대지 않는다. */
function gitIn(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

/** MAIN/.claude/worktrees/<이슈 키> 워크트리(origin/main 에서 새 브랜치)와 work-loop 가 남기는 notes 파일 — 정리 후보가 되는 모양. */
function issueWorktree(main, key) {
  gitIn(main, 'worktree', 'add', '-q', `.claude/worktrees/${key}`, '-b', `fix/${key.toLowerCase()}`, 'origin/main');
  mkdirSync(join(main, '.work-loop', 'state', 'notes'), { recursive: true });
  writeFileSync(join(main, '.work-loop', 'state', 'notes', `${key}.md`), 'x');
  return join(main, '.claude', 'worktrees', key);
}

tmuxTest('bootSweepsFinishedIssueWorktreesBeforePanes', async (t) => {
  // Pod 가 뜰 때 칸을 띄우기 전에 모든 저장소(목록에 없는 OLD 포함)의 끝난 이슈 워크트리를 서버 상태로 지운다.
  // DONE 인 WP-1 만 사라지고, 진행 중인 WP-2 와 서버가 모르는(404 — 더는 소속이 아님) OLD-1 은 남는다.
  const f = fixture(t);
  const bare = h.bareRepo(f.d('git'), { '.gitignore': '.claude/worktrees/\n.work-loop/state/\n', 'README.md': 'repo\n' });
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bare)));
  const first = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, first.log);
  first.child.kill('SIGTERM');
  assert.equal((await first.exited).code, 0);
  rmSync(f.d('out', 'pane-WP.env'));

  const repos = f.d('work', 'agents', 'kodi', 'repos');
  const wp1 = issueWorktree(join(repos, 'WP'), 'WP-1');
  const wp2 = issueWorktree(join(repos, 'WP'), 'WP-2');
  gitIn(repos, 'clone', '-q', bare, 'OLD');
  const old1 = issueWorktree(join(repos, 'OLD'), 'OLD-1');
  writeFileSync(f.d('out', 'issues.json'), JSON.stringify({ 'WP-1': 'DONE', 'WP-2': 'IN_PROGRESS' }));

  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), '다시 띄운 WP 칸', 40000, e.log);
  assert.ok(!existsSync(wp1), `WP-1 이 남았습니다\n${e.log()}`);
  assert.ok(existsSync(wp2), 'WP-2 가 사라졌습니다');
  assert.ok(existsSync(old1), 'OLD-1 이 사라졌습니다');
  assert.match(e.log(), /워크트리 정리: WP\tremoved /);
  assert.match(e.log(), /워크트리 정리: OLD\tkept OLD-1: 상태 확인 실패\(8\)/);
  assert.ok(existsSync(f.d('work', 'agents', 'kodi', 'state', 'boot-sweep.log')));
  assert.deepEqual(f.read('out', 'issues.log').split('\n').filter(Boolean).sort(), ['OLD-1', 'WP-1', 'WP-2']);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

test('sweepWorktreesRunsOncePerPod', (t) => {
  // 한 Pod 에 한 번만 — 서버에 닿지 못해 남긴 것은 칸의 work-loop(2-1)가 맡는다. 플러그인에 agent-sweep 이 없으면 경고만.
  // 부팅 정리는 칸을 띄우기 전이라 인자가 AI 폴더 하나뿐이다(--skip-active 없음 — WP-2398). calls() 가 받은 인자 전체를 본다.
  const f = fixture(t);
  const fake = f.d('fake-scripts');
  mkdirSync(fake);
  exe(join(fake, 'agent-sweep'), `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_OUT/agent-sweep.log"
printf 'WP\\tremoved /x/WP-1\\n'
`);
  mkdirSync(f.d('work', 'agents', 'kodi', 'state'), { recursive: true });
  const calls = () => (existsSync(f.d('out', 'agent-sweep.log')) ? f.read('out', 'agent-sweep.log').split('\n').filter(Boolean) : []);
  const skipped = callLib(f.env, `check_required && GW_SCRIPTS="${fake}" && WORKTREES_SWEPT=1 && sweep_worktrees`);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(calls(), []);
  const twice = callLib(f.env, `check_required && GW_SCRIPTS="${fake}" && sweep_worktrees && sweep_worktrees && echo "swept=$WORKTREES_SWEPT"`);
  assert.equal(twice.status, 0, twice.stderr);
  assert.deepEqual(calls(), [f.d('work', 'agents', 'kodi')]);
  assert.match(twice.stderr, /워크트리 정리: WP\tremoved \/x\/WP-1/);
  assert.match(twice.stdout, /swept=1/);
  const none = callLib(f.env, `check_required && GW_SCRIPTS="${f.d('none')}" && sweep_worktrees && echo ok`);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stderr, /agent-sweep 이 없습니다/);
  assert.match(none.stdout, /^ok$/m);
});

// ---------------------------------------------------------------- /work/tmp 정리(WP-1683)

/** 파일·폴더의 수정 시각을 days 일 전으로 맞춘다(음수면 앞으로). 심볼릭 링크는 링크 자신(lutimes). */
const age = (path, days) => {
  const at = new Date(Date.now() - days * 24 * 3600 * 1000);
  (lstatSync(path).isSymbolicLink() ? lutimesSync : utimesSync)(path, at, at);
};
/**
 * 도는 동안의 tmp 정리는 수정 시각(mtime)과 상태 변경 시각(ctime)이 둘 다 오래되어야 지운다 — 테스트는 ctime 을 되돌릴 수 없으므로,
 * 「지워져야 하는 것」을 보는 테스트는 나이 기준을 0분(GENIA_TMP_MAX_AGE_MIN=0 — ctime 조건은 바로 맞는다)으로 두고 mtime 만으로 가른다.
 * 그때 「최근에 바뀐 것」은 mtime 을 앞으로(미래) 맞춰 나타낸다.
 */
const SWEEP_NOW = { GENIA_TMP_MAX_AGE_MIN: '0' };

test('prepareDirsEmptiesTmpAtBoot', (t) => {
  // 부팅 때는 이 컨테이너의 어느 프로세스도 아직 /work/tmp 를 쓰지 않는다 — 지난 Pod 가 남긴 것을 모두 지운다.
  const f = fixture(t);
  const tmp = f.d('work', 'tmp');
  mkdirSync(join(tmp, 'dir'), { recursive: true });
  writeFileSync(join(tmp, 'file'), 'x');
  writeFileSync(join(tmp, 'dir', 'inner'), 'x');
  symlinkSync(join(tmp, 'file'), join(tmp, 'link'));
  mkdirSync(join(tmp, 'claude-1001', 'x'), { recursive: true });
  const r = callLib(f.env, 'check_required && prepare_dirs');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(tmp), []);
});

test('cleanTmpWarnsButContinuesOnUndeletable', (t) => {
  // dind 가 bind mount 로 만든 root 소유 파일처럼 지우지 못하는 것이 있어도 경고만 남기고 부팅을 계속한다.
  if (process.getuid?.() === 0) return t.skip('root 는 권한과 상관없이 지운다');
  const f = fixture(t);
  const locked = f.d('work', 'tmp', 'locked');
  mkdirSync(locked, { recursive: true });
  writeFileSync(join(locked, 'f'), 'x');
  chmodSync(locked, 0o500);
  let r;
  try {
    r = callLib(f.env, 'check_required && prepare_dirs && echo after');
  } finally {
    chmodSync(locked, 0o700); // fixture 의 정리(t.after)가 지울 수 있게 바로 되돌린다
  }
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\/work\/tmp 를 다 비우지 못했습니다 — 1개 남음/);
  assert.match(r.stdout, /^after$/m);
});

// ---------------------------------------------------------------- Gradle 데몬 유휴 시간(WP-3440)

const IDLE_LINE = 'org.gradle.daemon.idletimeout=900000';
/** 두 Gradle 홈의 gradle.properties 경로. */
const gradleProps = (f) => [f.d('work', '.gradle', 'gradle.properties'), f.d('home', '.gradle', 'gradle.properties')];
/** 파일에 마지막으로 적힌 idletimeout 줄 — properties 는 뒤의 값이 이긴다. */
const lastIdle = (path) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => /^\s*org\.gradle\.daemon\.idletimeout/.test(l))
    .at(-1);
const boot = (env, after = '') => {
  const r = callLib(env, `check_required && prepare_dirs${after}`);
  assert.equal(r.status, 0, r.stderr);
  return r;
};

test('gradleIdleTimeoutWrittenToBothHomes', (t) => {
  const f = fixture(t);
  boot(f.env);
  for (const p of gradleProps(f)) assert.equal(lastIdle(p), IDLE_LINE, p);
});

test('gradleIdleTimeoutKeepsExistingSettings', (t) => {
  // 끝에 줄바꿈이 없는 파일 — 앞 설정은 그대로 두고 우리 줄이 따로 선다.
  const f = fixture(t);
  const before = 'org.gradle.jvmargs=-Xmx1g\norg.gradle.daemon.idletimeout=60000\nfoo=bar';
  for (const p of gradleProps(f)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, before);
  }
  boot(f.env);
  for (const p of gradleProps(f)) {
    const after = readFileSync(p, 'utf8');
    assert.ok(after.startsWith(before), after);
    assert.ok(after.split('\n').includes('foo=bar'), after);
    assert.equal(lastIdle(p), IDLE_LINE, p);
  }
});

test('gradleIdleTimeoutNotSwallowedByLineContinuation', (t) => {
  // 마지막 줄이 \ 로 이어진 파일(끝 줄바꿈이 있든 없든) — 이어지는 줄은 빈 줄이 받아 우리 줄·주석이 앞 값에 붙지 않는다.
  for (const before of ['foo=bar\\\n', 'foo=bar\\']) {
    const f = fixture(t);
    const [p] = gradleProps(f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, before);
    boot(f.env);
    const lines = readFileSync(p, 'utf8').split('\n');
    assert.ok(lines.includes(IDLE_LINE), lines.join('\n'));
    assert.equal(lines[lines.indexOf('foo=bar\\') + 1], '', lines.join('\n'));
  }
});

test('gradleIdleTimeoutIsIdempotent', (t) => {
  // 여러 번 다시 떠도 줄이 늘지 않고, 뒤에 다른 값이 적히면 다음 부팅에 우리 줄이 다시 마지막이 된다.
  const f = fixture(t);
  boot(f.env);
  const first = gradleProps(f).map((p) => readFileSync(p, 'utf8'));
  boot(f.env);
  assert.deepEqual(gradleProps(f).map((p) => readFileSync(p, 'utf8')), first);
  for (const p of gradleProps(f)) writeFileSync(p, 'org.gradle.daemon.idletimeout=1\n', { flag: 'a' });
  boot(f.env);
  for (const p of gradleProps(f)) assert.equal(lastIdle(p), IDLE_LINE, p);
});

test('gradleIdleTimeoutReadsOtherSeparatorsAndNonAscii', (t) => {
  // 뒤에 「키 : 값」「키 값」 모양으로 적힌 다른 값도 알아보고 다시 덧붙인다. Latin-1 바이트가 섞여도 글 파일로 읽어 부팅마다 늘지 않는다.
  const f = fixture(t);
  const [p] = gradleProps(f);
  mkdirSync(dirname(p), { recursive: true });
  for (const other of ['org.gradle.daemon.idletimeout : 1', 'org.gradle.daemon.idletimeout 1']) {
    writeFileSync(p, `${IDLE_LINE}\n${other}\n`);
    boot(f.env);
    assert.equal(lastIdle(p), IDLE_LINE, other);
  }
  const latin1 = Buffer.from(`# caf\u00e9\n${IDLE_LINE}\n`, 'latin1');
  writeFileSync(p, latin1);
  boot(f.env);
  assert.deepEqual(readFileSync(p), latin1);
});

test('gradleIdleTimeoutHonorsGradleUserHome', (t) => {
  const f = fixture(t);
  boot({ ...f.env, GRADLE_USER_HOME: f.d('work', 'gh') });
  assert.equal(lastIdle(f.d('work', 'gh', 'gradle.properties')), IDLE_LINE);
  assert.equal(lastIdle(gradleProps(f)[1]), IDLE_LINE);
});

test('gradleIdleTimeoutWarnsButContinuesWhenUnwritable', (t) => {
  // 파일 자리에 폴더가 있어 쓰지 못한다(root 로 돌려도 같다) — 경고 한 줄만 남기고 부팅을 계속하며 다른 홈에는 적는다.
  const f = fixture(t);
  const [work, home] = gradleProps(f);
  mkdirSync(work, { recursive: true });
  const r = boot(f.env, ' && echo after');
  assert.match(r.stderr, /경고: .*gradle\.properties/);
  assert.match(r.stdout, /^after$/m);
  assert.equal(lastIdle(home), IDLE_LINE);
});

test('sweepTmpDeletesOnlyOldFilesAndKeepsSocketsAndClaudeDirs', (t) => {
  const f = fixture(t, { env: SWEEP_NOW });
  const tmp = f.d('work', 'tmp');
  const p = (...x) => join(tmp, ...x);
  mkdirSync(p('gwA'), { recursive: true });
  mkdirSync(p('gwB'));
  mkdirSync(p('claude-1001', 's', 'scratchpad'), { recursive: true });
  for (const x of ['old.txt', 'new.txt', join('gwA', 'old'), join('gwA', 'new')]) writeFileSync(p(x), 'x');
  assert.equal(spawnSync('mkfifo', [p('old.fifo')]).status, 0);
  // 4일 전 — 폴더 mtime 은 안을 다 만든 뒤 맞춘다(안에 만들면 다시 바뀐다).
  for (const x of ['old.txt', join('gwA', 'old'), 'old.fifo', 'gwB', join('claude-1001', 's', 'scratchpad'), join('claude-1001', 's'), 'claude-1001']) age(p(x), 4);
  // 「최근에 바뀐 것」 — 나이 기준 0분에서는 mtime 을 앞으로 맞춰야 오래되지 않은 것이 된다(위 SWEEP_NOW).
  for (const x of ['new.txt', join('gwA', 'new')]) age(p(x), -1);
  const r = callLib(f.env, 'sweep_tmp');
  assert.equal(r.status, 0, r.stderr);
  for (const x of ['new.txt', join('gwA', 'new'), join('claude-1001', 's', 'scratchpad'), 'old.fifo']) assert.ok(existsSync(p(x)), `${x} 가 사라졌습니다`);
  for (const x of ['old.txt', join('gwA', 'old'), 'gwB']) assert.ok(!existsSync(p(x)), `${x} 가 남았습니다`);
});

test('sweepTmpKeepsJustCreatedFilesWithRestoredOldMtime', (t) => {
  // tar·npm 은 받은 파일의 mtime 을 원래 값(1985 등)으로 되살린다 — 방금 만든 파일이어도 mtime 만 보면 지운다.
  // 상태 변경 시각(ctime — 만든·바꾼 때, 되돌릴 수 없다)도 기준을 넘어야 지운다(코드 리뷰). 기본 3일 기준으로 돈다.
  const f = fixture(t);
  const tmp = f.d('work', 'tmp');
  mkdirSync(join(tmp, 'pkg'), { recursive: true });
  writeFileSync(join(tmp, 'pkg', 'index.js'), 'x');
  symlinkSync('index.js', join(tmp, 'pkg', 'main.js'));
  for (const x of ['index.js', 'main.js']) {
    assert.equal(spawnSync('touch', ['-h', '-d', '1985-10-26 01:21', join(tmp, 'pkg', x)]).status, 0);
  }
  const r = callLib(f.env, 'sweep_tmp');
  assert.equal(r.status, 0, r.stderr);
  for (const x of ['index.js', 'main.js']) assert.ok(lstatSync(join(tmp, 'pkg', x), { throwIfNoEntry: false }), `${x} 가 사라졌습니다`);
});

test('sweepTmpKeepsChromeSingletonLinks', (t) => {
  // Chrome 프로필의 잠금(SingletonLock·SingletonSocket·SingletonCookie)은 심볼릭 링크다 — 오래 도는 브라우저의 것은 mtime 이 오래되어도
  // 지우면 다른 Chrome 이 같은 프로필을 열어 깨진다. 이름이 Singleton* 인 링크는 두고, 다른 오래된 링크는 지운다.
  const f = fixture(t, { env: SWEEP_NOW });
  const prof = f.d('work', 'tmp', 'playwright_chromiumdev_profile-x');
  mkdirSync(prof, { recursive: true });
  for (const n of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'old.link']) {
    symlinkSync(`target-${n}`, join(prof, n));
    age(join(prof, n), 4);
  }
  const r = callLib(f.env, 'sweep_tmp');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(prof).sort(), ['SingletonCookie', 'SingletonLock', 'SingletonSocket']);
});

test('sweepTmpDueRunsAtMostOncePerInterval', (t) => {
  // 감독 회차마다 부르지만 GENIA_TMP_SWEEP_EVERY(운영 1시간)에 한 번만 돈다 — 기록은 AI 폴더의 state/tmp-swept(에포크 초).
  const f = fixture(t, { env: { ...SWEEP_NOW, GENIA_TMP_SWEEP_EVERY: '3600' } });
  const tmp = f.d('work', 'tmp');
  const aiDir = f.d('work', 'agents', 'kodi');
  mkdirSync(tmp, { recursive: true });
  mkdirSync(join(aiDir, 'state'), { recursive: true });
  const due = () => callLib(f.env, `check_required && adopt_plugin_scripts "${f.d('plugin', 'scripts')}" && sweep_tmp_due`);
  const old = (name) => {
    writeFileSync(join(tmp, name), 'x');
    age(join(tmp, name), 4);
  };
  old('a');
  assert.equal(due().status, 0);
  assert.ok(!existsSync(join(tmp, 'a')));
  assert.ok(existsSync(join(aiDir, 'state', 'tmp-swept')));
  old('b');
  assert.equal(due().status, 0);
  assert.ok(existsSync(join(tmp, 'b')), '한 시간 안에 다시 돌았습니다');
  writeFileSync(join(aiDir, 'state', 'tmp-swept'), `${Math.floor(Date.now() / 1000) - 7200}\n`);
  assert.equal(due().status, 0);
  assert.ok(!existsSync(join(tmp, 'b')));
});

tmuxTest('supervisorSweepsTmpWhileRunning', async (t) => {
  // 도는 동안에도 감독 회차가 3일 지난 tmp 를 지운다(Claude 는 boot 모드 감독 루프가 회차마다 sweep_tmp_due 를 부른다).
  const f = fixture(t, { env: { ...SWEEP_NOW, GENIA_TMP_SWEEP_EVERY: '0' } });
  writeFileSync(f.d('out', 'projects.json'), JSON.stringify(oneProject(bareRepo(f.d('git')))));
  const e = startEntrypoint(t, f.env);
  await until(() => existsSync(f.d('out', 'pane-WP.env')), 'WP 칸의 claude', 30000, e.log);
  const stale = f.d('work', 'tmp', 'stale.bin');
  writeFileSync(stale, 'x');
  age(stale, 4);
  await until(() => !existsSync(stale), '감독 회차의 tmp 정리', 15000, e.log);
  e.child.kill('SIGTERM');
  assert.equal((await e.exited).code, 0);
});

test('tickSweepsTmpOnceEvenWhenItCannotLaunch', (t) => {
  // tick 모드(Gen:iA·Codex·OpenCode)는 로그인 전(can_launch 실패)에도 회차마다 tmp 정리를 부른다 — 로그인을 오래 기다리는 Pod 도 tmp 가 찬다.
  // 띄울 수 있을 때도 한 회차에 한 번만(supervise_once 가 따로 부르지 않는다).
  const f = fixture(t);
  const fake = f.d('fake-scripts');
  mkdirSync(fake);
  exe(join(fake, 'agent-window'), '#!/bin/sh\nexit 0\n');
  mkdirSync(f.d('work', 'agents', 'kodi', 'state'), { recursive: true });
  const run = (launch) =>
    callLib(f.env, `check_required && GW_SCRIPTS="${fake}" && PROJECTS_READY=1 && EVENTS_WARNED=1 && sweep_tmp_due() { echo swept; } && sweep_disk_due() { :; } && can_launch() { return ${launch}; } && tick && tick`);
  for (const launch of [1, 0]) {
    const r = run(launch);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['swept', 'swept'], `can_launch=${launch}`);
  }
});

test('bootSupervisorSweepsTmpEveryRound', (t) => {
  // boot 모드(Claude)는 회차마다 supervise_once 뒤에 tmp 정리를 한 번 부른다(supervise_nap 을 세 번째에 끝내 두 회차만 본다).
  const f = fixture(t);
  const r = callLib(
    f.env,
    'n=0; supervise_nap() { n=$((n + 1)); [ "$n" -le 2 ] || exit 0; }; start_projects() { echo boot; }; ensure_events() { :; }; supervise_once() { echo once; }; sweep_tmp_due() { echo swept; }; sweep_disk_due() { :; }; run_supervisor boot',
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['boot', 'once', 'swept', 'once', 'swept']);
});

test('bgWaitTimeout_killsCommandAndWatchdogOnAbortBoot', async (t) => {
  // 종료 신호(abort_boot)에 명령뿐 아니라 지킴이(sleep 뒤 kill_tree)도 끈다 — 지킴이가 남으면 나중에 같은 pid 를 물려받은 다른 프로세스를 끌 수 있다.
  const f = fixture(t);
  const secs = 250 + (process.pid % 40); // 이 테스트만의 sleep 길이 — 다른 sleep 과 섞이지 않게
  const alive = (n) => sleepPids(n).length > 0;
  const sh = spawn('bash', ['-c', `. "${lib}" && trap 'abort_boot; exit 0' TERM && bg_wait_timeout ${secs} sleep ${secs + 1}`], { env: f.env, stdio: 'ignore' });
  t.after(() => sh.kill('SIGKILL'));
  await until(() => alive(secs) && alive(secs + 1), '명령과 지킴이');
  sh.kill('SIGTERM');
  await new Promise((r) => sh.once('exit', r));
  await until(() => !alive(secs) && !alive(secs + 1), '명령과 지킴이가 함께 끝남', 5000);
});

test('bgWaitTimeout_returnsCommandStatusAndCleansBgPids', (t) => {
  // 제한 안에 끝나면 명령의 종료 코드를 돌려주고, 명령·지킴이 pid 를 BG_PIDS 에서 뺀다(다른 뒤의 일은 남긴다). 제한을 넘기면 끊어 128 이상.
  const f = fixture(t);
  const r = callLib(f.env, 'BG_PIDS=" 111"; bg_wait_timeout 5 sh -c "exit 3"; rc=$?; printf "rc=%s pids=%s\\n" "$rc" "$BG_PIDS"; bg_wait_timeout 1 sleep 30; echo "late=$?"');
  assert.match(r.stdout, /^rc=3 pids=111 $/m);
  const late = Number(r.stdout.match(/^late=(\d+)$/m)?.[1]);
  assert.ok(late >= 128, r.stdout);
});

// ---------------------------------------------------------------- 디스크 정리(WP-2360)

/**
 * 가짜 pnpm·pgrep 을 fixture 의 PATH 앞 폴더에 둔다. pnpm 은 받은 인자를 out/pnpm.log 에 남기고,
 * pgrep 은 out/cmdlines(한 줄에 명령줄 하나)에 받은 패턴을 grep -E 로 맞춰 본다 — 하나도 못 찾으면 종료 1(진짜 pgrep 처럼).
 * -a 가 있으면 맞은 명령줄을, 아니면 가짜 pid 를 낸다.
 */
function fakePnpmPgrep(f, cmdlines = []) {
  writeFileSync(f.d('out', 'cmdlines'), cmdlines.map((l) => `${l}\n`).join(''));
  exe(f.d('bin', 'pnpm'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$FAKE_OUT/pnpm.log"\npwd >> "$FAKE_OUT/pnpm.cwd"\nexit "${FAKE_PNPM_RC:-0}"\n');
  exe(
    f.d('bin', 'pgrep'),
    `#!/bin/sh
flags=""
pat=""
for a in "$@"; do
  case "$a" in
    -*) flags="$flags$a" ;;
    *) pat=$a ;;
  esac
done
hits=$(grep -E -- "$pat" "$FAKE_OUT/cmdlines")
[ -n "$hits" ] || exit 1
case "$flags" in
  *a*) printf '%s\\n' "$hits" ;;
  *) echo 4242 ;;
esac
exit 0
`,
  );
}
/** fixture 의 out 폴더 파일 내용 — 없으면 빈 문자열. */
const outFile = (f, name) => (existsSync(f.d('out', name)) ? f.read('out', name) : '');
const pnpmCwd = (f) => outFile(f, 'pnpm.cwd');
const pnpmLog = (f) => outFile(f, 'pnpm.log');

test('prunePnpmStoreRunsPruneWhenIdle', (t) => {
  const f = fixture(t);
  fakePnpmPgrep(f);
  const r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.match(pnpmLog(f), /^store prune$/m);
  assert.match(r.stderr, /디스크 정리: pnpm — store prune 완료/);
});

test('prunePnpmStoreRunsInEachMainWithPackageJson', (t) => {
  // corepack 이 저장소별 pnpm 메이저를 고르므로 package.json 이 있는 MAIN 마다 그 폴더에서 prune 을 돈다.
  const f = fixture(t);
  fakePnpmPgrep(f);
  for (const k of ['AA', 'BB']) mkdirSync(f.d('work', 'agents', 'kodi', 'repos', k), { recursive: true });
  mkdirSync(f.d('work', 'agents', 'kodi', 'repos', 'CC'), { recursive: true });
  writeFileSync(f.d('work', 'agents', 'kodi', 'repos', 'AA', 'package.json'), '{}');
  writeFileSync(f.d('work', 'agents', 'kodi', 'repos', 'BB', 'package.json'), '{}');
  const r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  const cwds = pnpmCwd(f).split('\n').filter(Boolean).map((c) => c.split('/').pop());
  assert.deepEqual(cwds, ['AA', 'BB']);
  assert.match(r.stderr, /store prune 완료 \(AA\)/);
  assert.match(r.stderr, /store prune 완료 \(BB\)/);
});

test('prunePnpmStoreSkipsWhileBgJobRunning', (t) => {
  // 칸 밖에서 도는 bg-job 이 있으면 store 를 건드리지 않는다 — 플러그인 폴더 대신 running 을 내는 가짜 bg-job 이 든 폴더를 GW_SCRIPTS 로 준다.
  const f = fixture(t);
  fakePnpmPgrep(f);
  const jobs = f.d('work', 'agents', 'kodi', 'repos', 'WP', '.work-loop', 'state', 'jobs');
  mkdirSync(jobs, { recursive: true });
  writeFileSync(join(jobs, 'WP-1.pid'), '1\n');
  mkdirSync(f.d('fake-scripts'), { recursive: true });
  exe(f.d('fake-scripts', 'bg-job'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$FAKE_OUT/bg-job.log"\necho running\n');
  const r = callLib(f.env, `check_required && GW_SCRIPTS="${f.d('fake-scripts')}" prune_pnpm_store`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(pnpmLog(f), /store prune/);
  assert.match(r.stderr, /건너뜀 — 도는 작업/);
  assert.match(f.read('out', 'bg-job.log'), /^status .*\/repos\/WP WP-1$/m);
});

test('prunePnpmStoreIgnoresLongRunningPnpm', (t) => {
  // 오래 도는 `pnpm exec vite` 는 store 를 쓰지 않는다 — 건너뛰지 않는다. `pnpm install` 이 돌면 건너뛴다.
  const f = fixture(t);
  fakePnpmPgrep(f, ['node /usr/lib/node_modules/pnpm/bin/pnpm.cjs exec vite --port 6273', 'pnpm exec vite --port 6273']);
  let r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.match(pnpmLog(f), /^store prune$/m);
  assert.match(r.stderr, /store prune 완료/);
  rmSync(f.d('out', 'pnpm.log'));
  fakePnpmPgrep(f, ['pnpm exec vite --port 6273', 'pnpm install --frozen-lockfile']);
  r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(pnpmLog(f), /store prune/);
  assert.match(r.stderr, /건너뜀 — 도는 작업/);
});

test('prunePnpmStoreSkipsWhileOtherStoreWritingPnpmRuns', (t) => {
  // dlx·remove 같은 다른 store 쓰기 명령도 설치로 센다. `pnpm item`·`pnpm test`·`pnpm run …` 은 아니다.
  for (const cmd of ['pnpm dlx shadcn add x', 'pnpm remove foo', 'pnpm install-test']) {
    const f = fixture(t);
    fakePnpmPgrep(f, [cmd]);
    const r = callLib(f.env, 'check_required && prune_pnpm_store');
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(pnpmLog(f), /store prune/, cmd);
    assert.match(r.stderr, /건너뜀 — 도는 작업/, cmd);
  }
  for (const cmd of ['pnpm item', 'pnpm test', 'pnpm run build', 'pnpm dev']) {
    const f = fixture(t);
    fakePnpmPgrep(f, [cmd]);
    const r = callLib(f.env, 'check_required && prune_pnpm_store');
    assert.equal(r.status, 0, r.stderr);
    assert.match(pnpmLog(f), /^store prune$/m, cmd);
  }
});

test('prunePnpmStoreLooksOnlyAtFirstNonOptionArgAfterPnpm', (t) => {
  // 하위 명령은 pnpm 뒤 첫 비옵션 인자만 본다 — 뒤쪽 인자의 install 류 낱말은 세지 않고, --filter 값은 건너뛴다. 앞의 pid 도 상관없다.
  for (const cmd of ['pnpm test -- -t add', 'pnpm --filter web test add', 'pnpm exec vitest run install']) {
    const f = fixture(t);
    fakePnpmPgrep(f, [cmd]);
    const r = callLib(f.env, 'check_required && prune_pnpm_store');
    assert.equal(r.status, 0, r.stderr);
    assert.match(pnpmLog(f), /^store prune$/m, cmd);
  }
  for (const cmd of [
    'pnpm --filter web install',
    '4242 pnpm -r i',
    'pnpm -C apps/web add x',
    'pnpm recursive install',
    'npx pnpm@9 install',
    'pnpm --reporter silent install',
    'sh -c pnpm -r build && pnpm install',
  ]) {
    const f = fixture(t);
    fakePnpmPgrep(f, [cmd]);
    const r = callLib(f.env, 'check_required && prune_pnpm_store');
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(pnpmLog(f), /store prune/, cmd);
    assert.match(r.stderr, /건너뜀 — 도는 작업/, cmd);
  }
});

test('prunePnpmStoreSkipsWhenBgJobScriptMissingButNotOnEmptyAnswer', (t) => {
  // pid 파일이 있는데 bg-job 스크립트가 없으면 도는지 모르는 것 — 건너뛴다. 스크립트가 빈 답이면(이름이 틀린 pid 파일 등) 도는 것이 아니다 — 돈다.
  for (const body of [null, '#!/bin/sh\nexit 2\n']) {
    const f = fixture(t);
    fakePnpmPgrep(f);
    const jobs = f.d('work', 'agents', 'kodi', 'repos', 'WP', '.work-loop', 'state', 'jobs');
    mkdirSync(jobs, { recursive: true });
    writeFileSync(join(jobs, 'WP-1.pid'), '1\n');
    mkdirSync(f.d('fake-scripts'), { recursive: true });
    if (body) exe(f.d('fake-scripts', 'bg-job'), body);
    const r = callLib(f.env, `check_required && GW_SCRIPTS="${f.d('fake-scripts')}" prune_pnpm_store`);
    assert.equal(r.status, 0, r.stderr);
    if (body) {
      assert.match(pnpmLog(f), /^store prune$/m);
    } else {
      assert.doesNotMatch(pnpmLog(f), /store prune/);
      assert.match(r.stderr, /건너뜀 — 도는 작업/);
    }
  }
});

test('prunePnpmStoreSharesOneTimeoutAcrossMains', (t) => {
  // 시한은 저장소 모두의 합이다 — 멈춘 첫 prune 은 시한에서 끊고, 시한을 다 썼으니 두 번째는 돌리지 않고 건너뛴다고 남긴다.
  const f = fixture(t);
  fakePnpmPgrep(f);
  exe(f.d('bin', 'pnpm'), '#!/bin/sh\npwd >> "$FAKE_OUT/pnpm.cwd"\nsleep 30\n');
  for (const k of ['AA', 'BB']) {
    mkdirSync(f.d('work', 'agents', 'kodi', 'repos', k), { recursive: true });
    writeFileSync(f.d('work', 'agents', 'kodi', 'repos', k, 'package.json'), '{}');
  }
  const started = Date.now();
  const r = callLib(f.env, 'check_required && GENIA_DISK_SWEEP_PNPM_TIMEOUT=2 prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 20000);
  assert.match(r.stderr, /store prune 이 시한 안에 끝나지 않아 끊음/);
  const cwds = pnpmCwd(f).split('\n').filter(Boolean).map((c) => c.split('/').pop());
  assert.deepEqual(cwds, ['AA']);
  assert.match(r.stderr, /시한\(2초\)을 다 써 남은 저장소는 건너뜀/);
});

test('diskSweepTimeoutsTreatZeroAsDefault', (t) => {
  // 0 은 단계를 바로 끊어 정리가 꺼지므로 기본값으로 되돌린다.
  const f = fixture(t, { env: { GENIA_DISK_SWEEP_STEP_TIMEOUT: '0', GENIA_DISK_SWEEP_BROWSER_TIMEOUT: '0', GENIA_DISK_SWEEP_PNPM_TIMEOUT: '0' } });
  const r = callLib(f.env, 'printf "%s %s %s\\n" "$GENIA_DISK_SWEEP_STEP_TIMEOUT" "$GENIA_DISK_SWEEP_BROWSER_TIMEOUT" "$GENIA_DISK_SWEEP_PNPM_TIMEOUT"');
  assert.equal(r.stdout.trim(), '300 180 120');
});

test('prunePnpmStoreSkipsWhilePnpmCjsInstallRuns', (t) => {
  // shim 없이 `node …/pnpm.cjs install` 로 뜬 설치도 잡는다.
  const f = fixture(t);
  fakePnpmPgrep(f, ['node /usr/lib/node_modules/pnpm/bin/pnpm.cjs install --frozen-lockfile']);
  const r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(pnpmLog(f), /store prune/);
  assert.match(r.stderr, /건너뜀 — 도는 작업/);
});

test('prunePnpmStoreSkipsRemainingMainsWhenWorkStartsMidway', (t) => {
  // 첫 MAIN 을 prune 하는 사이 설치가 시작되면(가짜 pnpm 이 cmdlines 에 install 을 적는다) 두 번째 MAIN 은 건드리지 않는다.
  const f = fixture(t);
  fakePnpmPgrep(f);
  exe(f.d('bin', 'pnpm'), '#!/bin/sh\npwd >> "$FAKE_OUT/pnpm.cwd"\necho "pnpm install" >> "$FAKE_OUT/cmdlines"\nexit 0\n');
  for (const k of ['AA', 'BB']) {
    mkdirSync(f.d('work', 'agents', 'kodi', 'repos', k), { recursive: true });
    writeFileSync(f.d('work', 'agents', 'kodi', 'repos', k, 'package.json'), '{}');
  }
  const r = callLib(f.env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  const cwds = pnpmCwd(f).split('\n').filter(Boolean).map((c) => c.split('/').pop());
  assert.deepEqual(cwds, ['AA']);
  assert.match(r.stderr, /store prune 완료 \(AA\)/);
  assert.match(r.stderr, /디스크 정리: pnpm — 건너뜀 — 도는 작업/);
});

/** gradle 사용자 홈(fixture 의 work/.gradle)에 버전 폴더들을 만든다. 만든 폴더 경로(홈 기준 상대)를 돌려준다. */
function makeGradleHome(f, paths) {
  const g = f.d('work', '.gradle');
  for (const p of paths) mkdirSync(join(g, p), { recursive: true });
  return g;
}

/** gradle-wrapper.properties 를 <dir> 에 만들어 distributionUrl 이 <ver> 를 가리키게 한다. */
function putGradleWrapper(dir, ver) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'gradle-wrapper.properties'), `distributionUrl=https\\://services.gradle.org/distributions/gradle-${ver}-bin.zip\n`);
}

test('pruneGradleDeletesUnreferencedVersionsOnly', (t) => {
  const f = fixture(t);
  const g = makeGradleHome(f, [
    'caches/8.5', 'caches/8.14.3', 'caches/7.6', 'caches/modules-2', 'caches/jars-9', 'caches/transforms-4', 'caches/build-cache-1',
    'wrapper/dists/gradle-8.5-bin/x', 'wrapper/dists/gradle-8.14.3-bin/x', 'wrapper/dists/gradle-7.6-all/x',
    'daemon/8.5', 'daemon/8.14.3', 'daemon/7.6',
  ]);
  const wrapper = f.d('work', 'agents', 'kodi', 'repos', 'WP', 'gradle', 'wrapper');
  putGradleWrapper(wrapper, '8.14.3');
  // 7.6 은 도는 데몬이 쓴다(저장소는 가리키지 않음) — 가짜 pgrep 이 명령줄로 알려 준다.
  fakePnpmPgrep(f, ['12 /opt/java -cp /work/.gradle/wrapper/dists/gradle-7.6-all/abc/gradle-7.6/lib/gradle-launcher-7.6.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 7.6']);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['caches/8.5', 'wrapper/dists/gradle-8.5-bin', 'daemon/8.5']) assert.ok(!existsSync(join(g, p)), `${p} 가 남았습니다`);
  for (const p of ['caches/8.14.3', 'caches/7.6', 'caches/modules-2', 'caches/jars-9', 'caches/transforms-4', 'caches/build-cache-1',
    'wrapper/dists/gradle-8.14.3-bin', 'wrapper/dists/gradle-7.6-all', 'daemon/8.14.3', 'daemon/7.6']) assert.ok(existsSync(join(g, p)), `${p} 가 사라졌습니다`);
  assert.match(r.stderr, /디스크 정리: gradle — 버전 폴더 3개·데몬 로그 0개 지움/);
});

test('pruneGradleKeepsPreReleaseVersionsInUse', (t) => {
  // rc·milestone 처럼 대시가 더 든 버전도 저장소 고정·도는 데몬으로 지킨다. 안 쓰는 rc 는 지운다.
  const f = fixture(t);
  const g = makeGradleHome(f, [
    'caches/9.0.0-rc-1', 'daemon/9.0.0-rc-1', 'wrapper/dists/gradle-9.0.0-rc-1-bin/x',
    'caches/8.0-milestone-1', 'daemon/8.0-milestone-1', 'wrapper/dists/gradle-8.0-milestone-1-all/x',
    'caches/9.1.0-rc-2', 'daemon/9.1.0-rc-2', 'wrapper/dists/gradle-9.1.0-rc-2-bin/x',
    'caches/modules-2', 'caches/jars-9', 'caches/transforms-4', 'caches/build-cache-1',
  ]);
  const wrapper = f.d('work', 'agents', 'kodi', 'repos', 'WP', 'gradle', 'wrapper');
  putGradleWrapper(wrapper, '9.0.0-rc-1');
  fakePnpmPgrep(f, ['12 /opt/java org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.0-milestone-1']);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['caches/9.1.0-rc-2', 'daemon/9.1.0-rc-2', 'wrapper/dists/gradle-9.1.0-rc-2-bin']) assert.ok(!existsSync(join(g, p)), `${p} 가 남았습니다`);
  for (const p of ['caches/9.0.0-rc-1', 'daemon/9.0.0-rc-1', 'wrapper/dists/gradle-9.0.0-rc-1-bin',
    'caches/8.0-milestone-1', 'daemon/8.0-milestone-1', 'wrapper/dists/gradle-8.0-milestone-1-all',
    'caches/modules-2', 'caches/jars-9', 'caches/transforms-4', 'caches/build-cache-1']) assert.ok(existsSync(join(g, p)), `${p} 가 사라졌습니다`);
});

test('pruneGradleDeletesOldDaemonLogs', (t) => {
  const f = fixture(t);
  const g = makeGradleHome(f, ['daemon/8.14.3']);
  fakePnpmPgrep(f);
  const wrapper = f.d('work', 'agents', 'kodi', 'repos', 'WP', 'gradle', 'wrapper');
  putGradleWrapper(wrapper, '8.14.3');
  writeFileSync(join(g, 'daemon', '8.14.3', 'daemon-1.out.log'), 'x');
  writeFileSync(join(g, 'daemon', '8.14.3', 'daemon-2.out.log'), 'x');
  age(join(g, 'daemon', '8.14.3', 'daemon-1.out.log'), 8);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(join(g, 'daemon', '8.14.3')), ['daemon-2.out.log']);
  assert.match(r.stderr, /데몬 로그 1개 지움/);
});

test('pruneGradleSkipsVersionFoldersWhenOnlyDaemonVersionFound', (t) => {
  // wrapper 버전이 하나도 없으면 도는 데몬 버전만 있어도 버전 폴더를 지우지 않는다(저장소가 받는 중이거나 미러 URL 일 수 있다).
  const f = fixture(t);
  const g = makeGradleHome(f, ['caches/8.5', 'daemon/8.5', 'wrapper/dists/gradle-8.5-bin/x', 'caches/7.6']);
  fakePnpmPgrep(f, ['12 /opt/java org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.5']);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['caches/8.5', 'daemon/8.5', 'wrapper/dists/gradle-8.5-bin', 'caches/7.6']) assert.ok(existsSync(join(g, p)), `${p} 가 사라졌습니다`);
  assert.match(r.stderr, /디스크 정리: gradle — 건너뜀 — 지킬 버전을 못 찾음/);
});

test('pruneGradleSkipsVersionFoldersWhenKeepListEmpty', (t) => {
  // wrapper 도 도는 gradle 도 못 찾으면 지킬 목록이 비어 모든 버전이 「안 쓰는 것」으로 보인다 — 버전 폴더는 두고 7일 넘은 데몬 로그만 지운다.
  const f = fixture(t);
  const g = makeGradleHome(f, ['caches/8.5', 'daemon/8.5', 'wrapper/dists/gradle-8.5-bin/x']);
  fakePnpmPgrep(f);
  writeFileSync(join(g, 'daemon', '8.5', 'old.out.log'), 'x');
  age(join(g, 'daemon', '8.5', 'old.out.log'), 8);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['caches/8.5', 'daemon/8.5', 'wrapper/dists/gradle-8.5-bin']) assert.ok(existsSync(join(g, p)), `${p} 가 사라졌습니다`);
  assert.ok(!existsSync(join(g, 'daemon', '8.5', 'old.out.log')), '옛 데몬 로그가 남았습니다');
  assert.match(r.stderr, /디스크 정리: gradle — 건너뜀 — 지킬 버전을 못 찾음/);
  assert.match(r.stderr, /데몬 로그 1개 지움/);
});

test('pruneGradleKeepsVersionsFromNestedWrapperInRepoAndWorktree', (t) => {
  // wrapper 가 apps/<앱>/gradle/wrapper 처럼 하위에 있어도(저장소·워크트리 모두) 그 버전은 지킨다. node_modules 안은 보지 않는다.
  const f = fixture(t);
  const g = makeGradleHome(f, ['caches/8.14.3', 'caches/8.10.2', 'caches/7.0', 'caches/6.9']);
  fakePnpmPgrep(f);
  const main = f.d('work', 'agents', 'kodi', 'repos', 'WP');
  putGradleWrapper(join(main, 'apps', 'x', 'gradle', 'wrapper'), '8.14.3');
  putGradleWrapper(join(main, '.claude', 'worktrees', 'WP-1', 'apps', 'x', 'gradle', 'wrapper'), '8.10.2');
  putGradleWrapper(join(main, 'node_modules', 'y', 'gradle', 'wrapper'), '7.0');
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  for (const p of ['caches/8.14.3', 'caches/8.10.2']) assert.ok(existsSync(join(g, p)), `${p} 가 사라졌습니다`);
  for (const p of ['caches/7.0', 'caches/6.9']) assert.ok(!existsSync(join(g, p)), `${p} 가 남았습니다`);
});

test('pruneGradleNoopWithoutGradleHome', (t) => {
  const f = fixture(t);
  fakePnpmPgrep(f);
  const r = callLib(f.env, 'check_required && prune_gradle');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

// ---------------------------------------------------------------- 공용 감독·플러그인 도우미(WP-1445)

test('runSupervisor_diesOnUnknownModeWithoutLooping', (t) => {
  // 감독 모드는 tick(Gen:iA·Codex·OpenCode)·boot(Claude) 둘뿐이다 — 오타면 감독 없이 도는 대신 바로 끝나야 Pod 가 다시 뜬다.
  const f = fixture(t);
  const r = callLib(f.env, 'run_supervisor tic');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /알 수 없는 감독 모드입니다 — tic/);
});

test('useBakedPlugin_adoptsScriptsOnlyWhenDriverExists', (t) => {
  // 굳힌 플러그인은 그 실행기의 구동기(<하위 폴더>/driver.mjs)가 있어야 쓴다 — 없으면 1 이고 GW_SCRIPTS 를 정하지 않는다.
  const f = fixture(t);
  const plugin = dirname(pluginScripts);
  const missing = callLib(f.env, `use_baked_plugin "${plugin}" no-such-runner; echo "rc=$? gw=\${GW_SCRIPTS:-}"`);
  assert.match(missing.stdout, /^rc=1 gw=$/m, missing.stderr);
  const ok = callLib(f.env, `use_baked_plugin "${plugin}" codex; echo "rc=$? gw=$GW_SCRIPTS"`);
  assert.match(ok.stdout, /^rc=0 gw=.*plugins\/genia-works\/scripts$/m, ok.stderr);
});

// ---------------------------------------------------------------- 디스크 정리 묶음·판정(WP-2360)

/**
 * 디스크 정리 묶음 시험용 fixture — 가짜 df·pnpm·pgrep 을 PATH 앞에 두고, 호출을 out/calls 에 남기는 가짜 agent-sweep·browser-prune·bg-job 을
 * fake-scripts 에 둔다. df 는 FAKE_DF 의 「사용KB:사용%」 목록에서 호출 횟수(out/df-calls)번째 것을 낸다(모자라면 마지막 것). FAKE_DF=fail 이면 종료 1.
 * 도장(state/disk-swept)은 지금 - stampAge 초로 쓴다(stampAge 가 null 이면 안 쓴다).
 */
function diskSweepFixture(t, { stampAge = null, df = '500000:50', env = {}, sweepBody = 'exit 0', pruneBody = 'exit 0' } = {}) {
  const f = fixture(t, { env: { FAKE_DF: df, ...env } });
  fakePnpmPgrep(f);
  exe(f.d('bin', 'df'), `#!/bin/sh
[ "$FAKE_DF" = fail ] && exit 1
n=$(cat "$FAKE_OUT/df-calls" 2>/dev/null || echo 0)
n=$((n + 1))
echo $n > "$FAKE_OUT/df-calls"
i=0
pick=""
for e in $(echo "$FAKE_DF" | tr ',' ' '); do
  i=$((i + 1))
  pick=$e
  [ $i -eq $n ] && break
done
used=\${pick%%:*}
pct=\${pick##*:}
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/x 1000000 %s 0 %s%% /work\\n' "$used" "$pct"
`);
  mkdirSync(f.d('fake-scripts'), { recursive: true });
  exe(f.d('fake-scripts', 'agent-sweep'), `#!/bin/sh\necho agent-sweep >> "$FAKE_OUT/calls"\nprintf '%s\\n' "$*" >> "$FAKE_OUT/sweep-args"\necho 지운 워크트리 없음\n${sweepBody}\n`);
  exe(f.d('fake-scripts', 'browser-prune'), `#!/bin/sh\necho browser-prune >> "$FAKE_OUT/calls"\necho 브라우저 그대로\n${pruneBody}\n`);
  exe(f.d('fake-scripts', 'bg-job'), '#!/bin/sh\necho idle\n');
  mkdirSync(f.d('work', '.gradle'), { recursive: true });
  const aiDir = f.d('work', 'agents', 'kodi');
  mkdirSync(join(aiDir, 'state'), { recursive: true });
  const stamp = join(aiDir, 'state', 'disk-swept');
  if (stampAge !== null) writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - stampAge}\n`);
  // 디스크 정리는 백그라운드로 돈다(WP-2397) — 정리가 잡고 있는 파이프를 spawnSync 가 끝까지 기다리지 않게 stdout 은 버리고 stderr(정리 로그·경고)는
  // out/due.err 파일로 받는다. 호출에만 거는 리다이렉트(sweep_disk_due >/dev/null)는 bash 가 원래 fd 를 10·11 로 옮겨 두고 서브셸이 그것을 물려받아
  // 파이프가 안 닫히므로, exec 로 이 셸의 stdout·stderr 자체를 바꾼다. 정리 서브셸은 그것을 물려받아 감독 로그 자리에 그 파일에 쓴다.
  // tail 은 sweep_disk_due 뒤에 같은 셸에서 이어 돌 셸 코드(종료 정리 시험이 kill_disk_sweep 을 부르는 데 쓴다).
  const dueScript = (tail) =>
    `check_required && adopt_plugin_scripts "${f.d('plugin', 'scripts')}" && GW_SCRIPTS="${f.d('fake-scripts')}" && exec >/dev/null 2>"$FAKE_OUT/due.err" && sweep_disk_due\n${tail}`;
  const due = (tail = '') => callLib(f.env, dueScript(tail));
  const dueAsync = (tail) => callLibAsync(f.env, dueScript(tail));
  const calls = () => outFile(f, 'calls');
  // 가짜 agent-sweep 이 받은 인자 전체(호출마다 한 줄) — 디스크 정리는 --skip-active 를 켠다(WP-2398).
  const sweepArgs = () => outFile(f, 'sweep-args');
  const stampValue = () => (existsSync(stamp) ? Number(readFileSync(stamp, 'utf8').trim()) : null);
  const lock = join(aiDir, 'state', 'disk-sweep.lock');
  // 정리 서브셸이 쓴 로그(due.err) 내용.
  const dueErr = () => outFile(f, 'due.err');
  // 도는 중 잠금이 없어질 때까지(정리 서브셸이 끝날 때까지) 동기로 기다린다 — 시간이 지나면 실패.
  const waitDone = () => waitSync(() => !existsSync(lock), '디스크 정리가 끝남(잠금이 없어짐)', 20000, dueErr);
  // 정리가 끝나 도장이 start(초) 이후로 갱신될 때까지 — 잠금을 못 쓰는 시험처럼 잠금으로 끝을 알 수 없을 때 쓴다.
  const waitStamp = (start) => waitSync(() => stampValue() >= start, '디스크 정리가 끝나 도장이 갱신됨', 20000, dueErr);
  // 정리를 붙들어 둔 go 파일을 써서 푼다(HOLD_UNTIL_GO).
  const release = () => writeFileSync(f.d('out', 'go'), '');
  // due() 를 부르고 정리가 끝나길 기다린 뒤, stderr 에 정리 로그(due.err)를 합쳐 돌려준다 — 정리가 동기이던 때의 시험을 그대로 쓰게 한다.
  const dueAndWait = () => {
    const r = due();
    waitDone();
    return { ...r, stderr: r.stderr + dueErr() };
  };
  return { f, due, dueAsync, calls, sweepArgs, stampValue, lock, dueErr, waitDone, waitStamp, release, dueAndWait };
}

/** 가짜 agent-sweep 이 go 파일이 생길 때까지 붙들려 있게 하는 sweepBody(out 폴더가 지워져도 빠져나온다) — 시험이 도는 중 상태를 확인한 뒤 go 를 쓴다. */
const HOLD_UNTIL_GO = 'until [ -e "$FAKE_OUT/go" ] || [ ! -d "$FAKE_OUT" ]; do sleep 0.05; done';

test('sweepDiskDueRunsAllStepsWhenStampOlderThanADay', (t) => {
  const start = Math.floor(Date.now() / 1000);
  const x = diskSweepFixture(t, { stampAge: 90000 });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  assert.match(pnpmLog(x.f), /^store prune$/m);
  // 단계 로그가 워크트리 → 브라우저 → pnpm → gradle 순으로 나온다.
  const at = ['워크트리 —', '브라우저 —', 'pnpm —', 'gradle —'].map((k) => r.stderr.indexOf(`디스크 정리: ${k}`));
  assert.ok(at.every((i) => i >= 0), r.stderr);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.ok(x.stampValue() >= start, '도장이 새로 써지지 않았습니다');
});

test('sweepDiskPassesSkipActiveToAgentSweep', (t) => {
  // 감독 회차의 디스크 정리는 칸이 도는 저장소의 워크트리를 건너뛴다(칸의 work-loop 2-1 이 정리) — agent-sweep 에 --skip-active 를 켠다(WP-2398).
  const x = diskSweepFixture(t, { stampAge: 90000 });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.sweepArgs(), `--skip-active ${x.f.d('work', 'agents', 'kodi')}\n`);
});

test('sweepDiskDueSkipsWithinADayBelowThreshold', (t) => {
  const x = diskSweepFixture(t, { stampAge: 3700, df: '500000:50' });
  const before = x.stampValue();
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), '');
  assert.equal(x.stampValue(), before);
});

test('sweepDiskDueRunsAboveThresholdAfterMinGap', (t) => {
  const x = diskSweepFixture(t, { stampAge: 3700, df: '850000:85' });
  assert.equal(x.dueAndWait().status, 0);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  // 같은 사용률이어도 최소 간격(1시간)이 안 지났으면 돌지 않는다.
  const y = diskSweepFixture(t, { stampAge: 600, df: '850000:85' });
  assert.equal(y.dueAndWait().status, 0);
  assert.equal(y.calls(), '');
});

test('sweepDiskDueWritesStampOnlyOnFirstTick', (t) => {
  const x = diskSweepFixture(t, { stampAge: null, df: '950000:95' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), '');
  assert.ok(x.stampValue() > 0, '도장이 생기지 않았습니다');
});

test('sweepDiskDueIgnoresBrokenDf', (t) => {
  const x = diskSweepFixture(t, { stampAge: 3700, df: 'fail' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), '');
});

test('sweepDiskContinuesAfterStepFailure', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: 'exit 1', pruneBody: 'exit 1' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  assert.match(pnpmLog(x.f), /^store prune$/m);
  assert.match(r.stderr, /디스크 정리: gradle —/);
  assert.match(r.stderr, /경고/);
});

test('sweepDiskTreatsBrowserPruneExit3AsSkipNotWarning', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000, pruneBody: 'exit 3' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /browser-prune 실패/);
});

test('sweepDiskSkipsBrowserPruneWhileBgJobRuns', (t) => {
  // bg-job 이 running 이면 browser-prune 은 부르지 않고, 다른 단계(워크트리)는 그대로 돈다.
  const x = diskSweepFixture(t, { stampAge: 90000 });
  const jobs = x.f.d('work', 'agents', 'kodi', 'repos', 'WP', '.work-loop', 'state', 'jobs');
  mkdirSync(jobs, { recursive: true });
  writeFileSync(join(jobs, 'WP-1.pid'), '1\n');
  exe(x.f.d('fake-scripts', 'bg-job'), '#!/bin/sh\necho running\n');
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), 'agent-sweep\n');
  assert.match(r.stderr, /디스크 정리: 브라우저 — 건너뜀 — 도는 작업/);
  assert.match(r.stderr, /디스크 정리: gradle —/);
});

test('sweepDiskSkipsBrowserPruneWhilePlaywrightTestRuns', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000 });
  writeFileSync(x.f.d('out', 'cmdlines'), 'node /w/node_modules/.bin/playwright test --project=chromium\n');
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), 'agent-sweep\n');
  assert.match(r.stderr, /디스크 정리: 브라우저 — 건너뜀 — 도는 작업/);
});

test('sweepDiskCallsBrowserPruneWhenNothingRuns', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000 });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  assert.doesNotMatch(r.stderr, /브라우저 — 건너뜀/);
});

test('stampDiskSweptWithStaleStampSchedulesSweepAboutMinGapAfterBoot', (t) => {
  // 옛 도장 + 사용률 80% + 감독 시작 → 부팅 조용한 시간(MIN_GAP) 동안은 안 돌고, 부팅 시각이 MIN_GAP 보다 옛날이 되면 돈다.
  const x = diskSweepFixture(t, { stampAge: 200000, df: '800000:80' });
  const state = x.f.d('work', 'agents', 'kodi', 'state');
  const now = () => Math.floor(Date.now() / 1000);
  const r = callLib(x.f.env, 'check_required && mark_disk_boot && stamp_disk_swept');
  assert.equal(r.status, 0, r.stderr);
  const age = now() - x.stampValue();
  assert.ok(Math.abs(age - (86400 - 3600)) <= 5, `도장 나이 ${age}`);
  const boot = Number(readFileSync(join(state, 'disk-boot'), 'utf8').trim());
  assert.ok(Math.abs(now() - boot) <= 5, `부팅 시각 ${boot}`);
  assert.equal(x.dueAndWait().status, 0);
  assert.equal(x.calls(), '');
  // 부팅·도장을 옛날로 돌린다 — 도장은 하루 넘게, 부팅은 MIN_GAP 넘게.
  writeFileSync(join(state, 'disk-swept'), `${now() - 86400 - 1}\n`);
  writeFileSync(join(state, 'disk-boot'), `${now() - 3601}\n`);
  assert.equal(x.dueAndWait().status, 0);
  assert.match(x.calls(), /agent-sweep/);
});

test('sweepDiskDueSkipsDuringBootQuietPeriodEvenWhenStampDue', (t) => {
  // 도장이 하루 넘게 옛날(돌 때)이어도 부팅 직후(조용한 시간)에 사용률 80% 이면 안 돈다. 조용한 시간 검사를 지우면 이 시험이 깨져야 한다.
  const x = diskSweepFixture(t, { stampAge: 90000, df: '800000:80' });
  writeFileSync(join(x.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(x.dueAndWait().status, 0);
  assert.equal(x.calls(), '');
});

test('sweepDiskDueRunsDuringBootQuietPeriodWhenUsageUrgent', (t) => {
  // 부팅 직후라도 사용률 95%(>= 90) 이고 도장이 MIN_GAP 보다 옛날이면 돈다. 80% 면 안 돈다.
  const x = diskSweepFixture(t, { stampAge: 3700, df: '950000:95' });
  writeFileSync(join(x.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(x.dueAndWait().status, 0);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  const y = diskSweepFixture(t, { stampAge: 3700, df: '800000:80' });
  writeFileSync(join(y.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(y.dueAndWait().status, 0);
  assert.equal(y.calls(), '');
});

test('sweepDiskDueRunsUrgentInQuietPeriodEvenWithoutStamp', (t) => {
  // 부팅 정리가 계속 실패해 도장이 없어도, 조용한 시간에 사용률 95% 면 돈다. 80% 면 돌지도 도장을 쓰지도 않는다.
  const x = diskSweepFixture(t, { df: '950000:95' });
  writeFileSync(join(x.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(x.dueAndWait().status, 0);
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
  assert.notEqual(x.stampValue(), null);
  const y = diskSweepFixture(t, { df: '800000:80' });
  writeFileSync(join(y.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${Math.floor(Date.now() / 1000)}\n`);
  assert.equal(y.dueAndWait().status, 0);
  assert.equal(y.calls(), '');
  assert.equal(y.stampValue(), null);
});

test('sweepDiskDueIgnoresFutureBootStampAndSweepsFutureDiskStamp', (t) => {
  // 시계가 되감겨 부팅 시각이 미래 → 조용한 시간 없음(도장이 하루 넘게 옛날이면 돈다).
  const now = Math.floor(Date.now() / 1000);
  const x = diskSweepFixture(t, { stampAge: 90000, df: '500000:50' });
  writeFileSync(join(x.f.d('work', 'agents', 'kodi', 'state'), 'disk-boot'), `${now + 5000}\n`);
  assert.equal(x.dueAndWait().status, 0);
  assert.match(x.calls(), /agent-sweep/);
  // 도장이 미래 → 돌 때가 된 것으로 본다.
  const y = diskSweepFixture(t, { stampAge: -5000, df: '500000:50' });
  assert.equal(y.dueAndWait().status, 0);
  assert.match(y.calls(), /agent-sweep/);
});

test('stampDiskSweptReplacesFutureStamp', (t) => {
  const x = diskSweepFixture(t, { stampAge: -50000 });
  assert.equal(callLib(x.f.env, 'check_required && stamp_disk_swept').status, 0);
  const age = Math.floor(Date.now() / 1000) - x.stampValue();
  assert.ok(Math.abs(age - (86400 - 3600)) <= 5, `도장 나이 ${age}`);
});

test('failingStartProjectsNeverStampsDiskSweptNorRewritesDiskBoot', (t) => {
  // 프로젝트 목록을 못 읽어 start_projects 가 계속 실패해도(감독 회차마다 다시 불린다) 도장도 부팅 시각도 건드리지 않는다.
  const x = diskSweepFixture(t, { stampAge: null });
  const state = x.f.d('work', 'agents', 'kodi', 'state');
  const boot = join(state, 'disk-boot');
  writeFileSync(boot, '12345\n');
  const r = callLib(x.f.env, `check_required && adopt_plugin_scripts "${x.f.d('plugin', 'scripts')}" && GW_SCRIPTS="${x.f.d('fake-scripts')}" && list_projects() { return 1; } && { start_projects; start_projects; start_projects; echo done; }`);
  assert.match(r.stdout, /done/, r.stderr);
  assert.equal(x.stampValue(), null);
  assert.equal(readFileSync(boot, 'utf8').trim(), '12345');
});

test('stampDiskSweptLeavesFreshStampAndStampsMissingOne', (t) => {
  // EVERY − MIN_GAP 보다 젊은 도장은 그대로 둔다. 도장이 없으면 EVERY - MIN_GAP 으로 쓴다. 한 Pod 에 한 번만 맞춘다.
  const x = diskSweepFixture(t, { stampAge: 5000 });
  const before = x.stampValue();
  assert.equal(callLib(x.f.env, 'check_required && stamp_disk_swept').status, 0);
  assert.equal(x.stampValue(), before);
  const y = diskSweepFixture(t, { stampAge: null });
  assert.equal(callLib(y.f.env, 'check_required && stamp_disk_swept').status, 0);
  const age = Math.floor(Date.now() / 1000) - y.stampValue();
  assert.ok(Math.abs(age - (86400 - 3600)) <= 5, `도장 나이 ${age}`);
});

test('stampDiskSweptRunsOnlyOncePerPod', (t) => {
  // 같은 셸에서 두 번 불러도(사이에 도장이 옛날이 돼도) 두 번째는 도장을 다시 쓰지 않는다 — DISK_STAMPED 가드.
  const x = diskSweepFixture(t, { stampAge: null });
  const stampFile = join(x.f.d('work', 'agents', 'kodi', 'state'), 'disk-swept');
  const stale = Math.floor(Date.now() / 1000) - 200000;
  const r = callLib(x.f.env, `check_required && stamp_disk_swept && echo ${stale} > "${stampFile}" && stamp_disk_swept`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(x.stampValue(), stale);
});

test('sweepDiskDueCutsOffAtTimeout', (t) => {
  // 시한(1초)을 넘기면 정리와 자손(agent-sweep 의 sleep)을 끄고 경고 한 줄을 남기며 도장을 갱신하고 잠금을 지운다.
  const x = diskSweepFixture(t, { stampAge: 90000, env: { GENIA_DISK_SWEEP_TIMEOUT: '1' }, sweepBody: 'exec sleep 37' });
  const t0 = Date.now();
  const start = Math.floor(t0 / 1000);
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 15000, '제한 시간에 끊지 못했습니다');
  assert.match(r.stderr, /디스크 정리가 1초 안에 끝나지 않아 끊었습니다/);
  assert.equal(x.dueErr().match(/디스크 정리가 1초 안에 끝나지 않아 끊었습니다/g).length, 1, '경고는 정확히 한 번이어야 합니다');
  assert.ok(x.stampValue() >= start);
  assert.deepEqual(sleepPids(37), [], 'agent-sweep 의 sleep 이 남았습니다');
});

test('sweepDiskDueReturnsBeforeSweepFinishes', (t) => {
  // 정리(agent-sweep 이 go 파일이 생길 때까지 붙들림)는 백그라운드로 돈다 — due() 는 정리가 끝나길 기다리지 않고 바로 돌아오고, 그때 정리는 이미 떴거나 잠금이 있다.
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: HOLD_UNTIL_GO });
  const t0 = Date.now();
  const start = Math.floor(t0 / 1000);
  const r = x.due();
  const took = Date.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.ok(took < 2000, `due() 가 정리를 기다렸습니다: ${took}ms`);
  assert.ok(existsSync(x.lock), 'due() 가 돌아온 직후 도는 중 잠금이 있어야 합니다');
  x.release();
  x.waitDone();
  assert.ok(x.stampValue() >= start, '정리가 끝난 뒤 도장이 갱신되지 않았습니다');
  assert.equal(x.calls(), 'agent-sweep\nbrowser-prune\n');
});

test('sweepDiskDueDoesNotStartSecondSweepWhileRunning', (t) => {
  // 정리가 도는 중(잠금의 주인이 살아 있음)에는 다음 회차가 새 정리를 띄우지 않는다.
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: HOLD_UNTIL_GO });
  assert.equal(x.due().status, 0);
  assert.equal(x.due().status, 0);
  x.release();
  x.waitDone();
  assert.equal(x.calls().split('\n').filter((l) => l === 'agent-sweep').length, 1, x.calls());
});

test('sweepDiskDueIgnoresStaleLock', (t) => {
  // 주인이 죽은 낡은 잠금(없는 pid)은 막지 않는다 — 덮어쓰고 정리를 돈다.
  const x = diskSweepFixture(t, { stampAge: 90000 });
  writeFileSync(x.lock, '999999-Thu_Jan_1_00_00_00_1970\n');
  assert.equal(x.due().status, 0);
  x.waitDone();
  assert.equal(x.calls().split('\n').filter((l) => l === 'agent-sweep').length, 1, x.calls());
});

test('sweepDiskDueIgnoresLockWithLivePidButWrongStartTime', (t) => {
  // pid 가 다른 프로세스에 다시 쓰여(살아 있지만 시작 시각이 다름) 낡은 잠금이 산 것처럼 보여도 막지 않는다 — 이 시험 프로세스의 pid 에 가짜 시작 시각을 붙인다.
  const x = diskSweepFixture(t, { stampAge: 90000 });
  writeFileSync(x.lock, `${process.pid}-bogus\n`);
  assert.equal(x.due().status, 0);
  x.waitDone();
  assert.equal(x.calls().split('\n').filter((l) => l === 'agent-sweep').length, 1, x.calls());
});

test('killDiskSweepStopsSweepAndDescendantsAfterStartProjectsClearedBgPids', async (t) => {
  // 종료 신호 때 도는 정리 서브셸과 자손(agent-sweep 의 sleep)을 끈다 — start_projects 가 BG_PIDS 를 비운 뒤에도(DISK_SWEEP_PID 로 찾는다) 잠금까지 지운다.
  const secs = 701 + (process.pid % 40);
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: `exec sleep ${secs}` });
  const go = x.f.d('out', 'go');
  const run = x.dueAsync(`until [ -e "$FAKE_OUT/go" ]; do sleep 0.1; done\nBG_PIDS=""\nkill_disk_sweep\necho "after=[$DISK_SWEEP_PID]" > "$FAKE_OUT/after"`);
  await until(() => sleepPids(secs).length > 0 && existsSync(x.lock), '정리의 agent-sweep(sleep)이 뜸', 15000, x.dueErr);
  const sub = Number(readFileSync(x.lock, 'utf8').split('-')[0]);
  assert.ok(pidAlive(sub), '정리 서브셸이 떠 있어야 합니다');
  writeFileSync(go, '');
  const r = await run;
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(sleepPids(secs), [], 'agent-sweep 의 sleep 이 남았습니다');
  assert.ok(!pidAlive(sub), '정리 서브셸이 남았습니다');
  assert.ok(!existsSync(x.lock), '잠금이 남았습니다');
  assert.equal(x.f.read('out', 'after').trim(), 'after=[]');
});

test('killDiskSweepUsesLockOwnerWhenGlobalEmpty', async (t) => {
  // 전역 DISK_SWEEP_PID 가 비어 있어도(다른 셸이 띄운 정리 등) 잠금의 주인이 살아 있으면 그 pid 의 정리를 자손까지 끈다.
  const secs = 751 + (process.pid % 40);
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: `exec sleep ${secs}` });
  const go = x.f.d('out', 'go');
  const run = x.dueAsync(`until [ -e "$FAKE_OUT/go" ]; do sleep 0.1; done\nDISK_SWEEP_PID=""\nkill_disk_sweep`);
  await until(() => sleepPids(secs).length > 0 && existsSync(x.lock), '정리의 agent-sweep(sleep)이 뜸', 15000, x.dueErr);
  const sub = Number(readFileSync(x.lock, 'utf8').split('-')[0]);
  writeFileSync(go, '');
  const r = await run;
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(sleepPids(secs), [], 'agent-sweep 의 sleep 이 남았습니다');
  assert.ok(!pidAlive(sub), '정리 서브셸이 남았습니다');
  assert.ok(!existsSync(x.lock), '잠금이 남았습니다');
});

test('killDiskSweepLeavesUnrelatedProcessWhenLockIsStale', (t) => {
  // 낡은 잠금(pid 는 살아 있지만 시작 시각이 다름)과 빈 전역으로는 아무 프로세스도 끄지 않는다 — 잠금만 지운다.
  const x = diskSweepFixture(t);
  const victim = spawn('sleep', [String(801 + (process.pid % 40))], { stdio: 'ignore' });
  t.after(() => victim.kill('SIGKILL'));
  writeFileSync(x.lock, `${victim.pid}-bogus\n`);
  const r = callLib(x.f.env, `check_required && kill_disk_sweep && echo ok`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok$/m);
  assert.ok(pidAlive(victim.pid), '상관없는 프로세스를 껐습니다');
  assert.ok(!existsSync(x.lock));
});

test('sweepDiskDueDoesNotStartSecondSweepWhenLockUnwritable', (t) => {
  // 잠금 파일을 못 써도(디스크가 꽉 찬 급한 때 — 여기서는 잠금 자리에 디렉터리를 둔다) 같은 감독 프로세스의 다음 회차는 메모리에 둔 주인 키로 도는 정리를 알아보고
  // 새 정리를 띄우지 않는다 — sweep_disk_due 를 한 셸에서 두 번 부른다(같은 감독 프로세스).
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: HOLD_UNTIL_GO });
  mkdirSync(x.lock);
  const start = Math.floor(Date.now() / 1000);
  const r = x.due('sweep_disk_due');
  assert.equal(r.status, 0, r.stderr);
  // 정리가 붙들려 있는 동안 두 번째 due 까지 불렀으니 이제 풀고 끝나길 기다린다.
  x.release();
  x.waitStamp(start);
  assert.equal(x.calls().split('\n').filter((l) => l === 'agent-sweep').length, 1, x.calls());
});

test('killDiskSweepLeavesUnrelatedProcessWhenGlobalPidIsReused', (t) => {
  // 전역 DISK_SWEEP_PID 가 정리가 끝난 뒤 다른 프로세스에 다시 쓰인 pid 여도(메모리 키와 시작 시각이 다름) 그 프로세스를 끄지 않는다.
  const x = diskSweepFixture(t);
  const victim = spawn('sleep', [String(901 + (process.pid % 40))], { stdio: 'ignore' });
  t.after(() => victim.kill('SIGKILL'));
  const r = callLib(x.f.env, `check_required && DISK_SWEEP_PID=${victim.pid} && DISK_SWEEP_KEY=${victim.pid}-bogus && kill_disk_sweep && echo ok`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok$/m);
  assert.ok(pidAlive(victim.pid), '상관없는 프로세스를 껐습니다');
});

test('killDiskSweepLeavesUnrelatedProcessWhenKeyMissingAndPidNotMyChild', (t) => {
  // 정리의 세션 키를 못 얻었을 때(DISK_SWEEP_KEY 가 빔)도 kill -0 만으로 정리로 보지 않는다(WP-2397 리뷰 후속) — pid 가 살아 있어도 이 감독이 띄운 자식이 아니면
  // (정리가 끝난 뒤 pid 가 다른 프로세스에 다시 쓰임) 끄지 않는다. 이 시험 프로세스가 띄운 sleep 은 감독 셸의 자식이 아니다.
  const x = diskSweepFixture(t);
  const victim = spawn('sleep', [String(951 + (process.pid % 20))], { stdio: 'ignore' });
  t.after(() => victim.kill('SIGKILL'));
  const r = callLib(x.f.env, `check_required && DISK_SWEEP_PID=${victim.pid} && DISK_SWEEP_KEY="" && kill_disk_sweep && echo ok`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok$/m);
  assert.ok(pidAlive(victim.pid), '상관없는 프로세스를 껐습니다');
});

test('killDiskSweepStopsMyChildWhenKeyMissing', (t) => {
  // 키가 비어도 감독 셸이 직접 띄운 자식이면 정리로 보고 끈다 — 부모 확인이 진짜 정리까지 놓치지 않는다.
  const secs = 981 + (process.pid % 20);
  const x = diskSweepFixture(t);
  const r = callLib(x.f.env, `check_required; sleep ${secs} & p=$!; DISK_SWEEP_PID=$p; DISK_SWEEP_KEY=""; kill_disk_sweep; wait "$p" 2>/dev/null; echo done`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^done$/m);
  assert.deepEqual(sleepPids(secs), [], '키 없는 자기 자식 정리를 끄지 못했습니다');
});

test('retryStartProjectsSkipsWhileDiskSweepRunsThenRetries', (t) => {
  // start_projects 재시도(PROJECTS_READY≠1)는 디스크 정리가 도는 동안 건너뛰고(ensure_playwright·prune_browsers·fetch 가 정리와 겹치지 않게, WP-2397 리뷰 후속)
  // 정리가 끝난 다음 회차에 다시 시도해 성공하면 PROJECTS_READY 를 1 로 한다. start_projects 는 호출만 세는 가짜로 바꾼다.
  const x = diskSweepFixture(t, { stampAge: 90000, sweepBody: HOLD_UNTIL_GO });
  const out = x.f.d('out');
  const r = x.due(`start_projects() { echo called >> "${out}/sp"; return 0; }
PROJECTS_READY=0
retry_start_projects
echo "ready=$PROJECTS_READY calls=$(wc -l < "${out}/sp" 2>/dev/null || echo 0)" > "${out}/r1"
touch "${out}/go"
n=200
while [ -e "${x.lock}" ] && [ "$n" -gt 0 ]; do sleep 0.1; n=$((n - 1)); done
retry_start_projects
echo "ready=$PROJECTS_READY calls=$(wc -l < "${out}/sp" 2>/dev/null || echo 0)" > "${out}/r2"
PROJECTS_READY=1
retry_start_projects
echo "calls=$(wc -l < "${out}/sp" 2>/dev/null || echo 0)" > "${out}/r3"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(x.f.read('out', 'r1'), /ready=0 calls=\s*0/, '정리가 도는 동안 start_projects 를 다시 불렀습니다');
  assert.match(x.f.read('out', 'r2'), /ready=1 calls=\s*1/, '정리가 끝난 뒤 다시 시도하지 않았습니다');
  assert.match(x.f.read('out', 'r3'), /calls=\s*1/, '이미 준비됐는데 또 불렀습니다');
});

test('sweepDiskStepTimeoutDoesNotStarveLaterSteps', (t) => {
  // agent-sweep 이 멈춰도 자기 시한(GENIA_DISK_SWEEP_STEP_TIMEOUT)에 끊기고 browser-prune·pnpm·gradle 단계는 그대로 돈다.
  const x = diskSweepFixture(t, { stampAge: 90000, env: { GENIA_DISK_SWEEP_STEP_TIMEOUT: '1' }, sweepBody: 'exec sleep 30' });
  const t0 = Date.now();
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 15000, '단계 시한에 끊지 못했습니다');
  assert.match(r.stderr, /agent-sweep 이 시한 안에 끝나지 않아/);
  assert.match(x.calls(), /^browser-prune$/m);
  assert.match(pnpmLog(x.f), /^store prune$/m);
  assert.match(r.stderr, /디스크 정리: gradle —/);
  assert.doesNotMatch(r.stderr, /디스크 정리가 .*초 안에 끝나지 않아/);
});

test('sweepDiskDueFallsBackToDefaultOnNonNumericTimeout', (t) => {
  // 숫자가 아닌 시한은 기본(900)으로 되돌린다 — 꺼지지 않고, 멈춘 정리를 끊을 수 있는 값이 남는다.
  const x = diskSweepFixture(t, { stampAge: 90000, env: { GENIA_DISK_SWEEP_TIMEOUT: 'abc' } });
  const r = callLib(x.f.env, 'printf "%s\\n" "$GENIA_DISK_SWEEP_TIMEOUT"');
  assert.equal(r.stdout.trim(), '900');
});

test('sweepDiskLogsUsageBeforeAfter', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000, df: '800000:80,700000:70' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /디스크 정리: \/work 사용 80% → 70% \(확보 97\.7MiB\)/);
});

test('sweepDiskLogsUnknownUsageWhenDfBroken', (t) => {
  const x = diskSweepFixture(t, { stampAge: 90000, df: 'fail' });
  const r = x.dueAndWait();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /디스크 정리: \/work 사용 \?% → \?% \(확보 \?\)/);
});

test('humanSizeFormatsKiBMiBGiB', (t) => {
  const f = fixture(t);
  const r = callLib(f.env, 'for n in 0 -5 512 1023 1024 100000 1048570 1048576 1572864; do human_size $n; echo; done');
  assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['0KiB', '0KiB', '512KiB', '1023KiB', '1.0MiB', '97.7MiB', '1.0GiB', '1.0GiB', '1.5GiB']);
});

test('superviseTickCallsSweepDiskDue', (t) => {
  // tick 회차 끝에서 sweep_disk_due 가 돈다(도장이 하루 넘었으면 agent-sweep 호출). boot 모드는 루프가 돌아오지 않아 소스에서 sweep_tmp_due 옆에 있는지 본다.
  const x = diskSweepFixture(t, { stampAge: 90000 });
  exe(join(x.f.d('fake-scripts'), 'agent-window'), '#!/bin/sh\nexit 0\n');
  const r = callLib(x.f.env, `check_required && adopt_plugin_scripts "${x.f.d('plugin', 'scripts')}" && GW_SCRIPTS="${x.f.d('fake-scripts')}" && PROJECTS_READY=1 && EVENTS_WARNED=1 && sweep_tmp_due() { :; } && can_launch() { return 1; } && tick`);
  assert.equal(r.status, 0, r.stderr);
  x.waitDone();
  assert.match(x.calls(), /^agent-sweep$/m);
  const src = readFileSync(lib, 'utf8');
  assert.equal([...src.matchAll(/^\s*sweep_tmp_due\n\s*sweep_disk_due$/gm)].length, 2, 'tick 끝과 boot 루프 둘 다 sweep_tmp_due 뒤에 sweep_disk_due 가 있어야 합니다');
});

// ---------------------------------------------------------------- playwright-cli 데몬 정리(WP-2647)
// 가짜 데몬 — 실행 파일 이름이 node 이고(bash 의 exec -a) 인자 끝에 cliDaemon.js 경로가 오며, 가짜 Chrome 자식(--user-data-dir=<프로필>)을 하나 둔다.
// 나이는 GENIA_PW_DAEMON_MAX_AGE 를 1 로 낮추고 잠깐 기다려 「오래됨」을 만든다. 머신 전체를 훑는 함수라 진짜 playwright 세션을 건드리지 않도록,
// 매 실행 고유한 경로를 GENIA_PW_DAEMON_PATTERN 으로 지정해 가짜 데몬만 잡게 가둔다.
function pwSetup(t, f, profileName = 'profile') {
  const base = mkdtempSync(join(tmpdir(), 'pwd-'));
  const marker = `node_modules/pwtest-${process.pid}-${Math.random().toString(36).slice(2)}/playwright-core/lib/entry/cliDaemon.js`;
  const script = join(base, 'fake-daemon.sh');
  writeFileSync(script, '#!/bin/bash\nbash -c "sleep 300 & wait" chrome "--user-data-dir=$1" &\nwait\n');
  const profile = join(base, profileName);
  mkdirSync(join(profile, 'Default'), { recursive: true });
  const cookies = join(profile, 'Default', 'Cookies');
  writeFileSync(cookies, 'x');
  const pids = [];
  // 프로필 패턴도 이 회차의 고유 폴더(base) 아래로만 가둔다 — 진짜 Pod 의 Playwright Chrome 은 맞지 않는다.
  f.env = { ...f.env, GENIA_PW_DAEMON_PATTERN: marker, GENIA_PW_PROFILE_PATTERN: `${base}/(ud-|playwright_chromiumdev_profile-)` };
  t.after(() => {
    for (const p of pids) try { process.kill(p, 'SIGKILL'); } catch {}
    spawnSync('pkill', ['-KILL', '-f', base]);
    spawnSync('pkill', ['-KILL', '-f', marker]);
    rmSync(base, { recursive: true, force: true });
  });
  const track = (p) => { pids.push(p); return p; };
  return {
    base, marker, profile, cookies, track,
    // exec -a node 로 실행 파일 이름을 node 로 속인 가짜 데몬 — 인자: 스크립트, 프로필, 마커.
    daemon: () => track(Number(spawnSync('bash', ['-c', `( exec -a node bash '${script}' '${profile}' '${marker}' ) >/dev/null 2>&1 </dev/null & echo $!`], { encoding: 'utf8' }).stdout.trim())),
  };
}

// 실행 파일 이름을 exeName 으로 속인 가짜 프로세스(exec -a) — 인자는 위치 인자로 안전하게 넘긴다. setsid 면 부모(셸)와 끊긴 입양 프로세스가 된다.
function fakeProc(x, exeName, args, { setsid = false } = {}) {
  const script = `${setsid ? 'setsid ' : ''}bash -c 'exec -a "$0" bash -c "sleep 300; :" x "$@"' "$@" >/dev/null 2>&1 </dev/null & echo $!`;
  return x.track(Number(spawnSync('bash', ['-c', script, 'x', exeName, ...args], { encoding: 'utf8' }).stdout.trim()));
}

test('sweepPwDaemonsKillsOldDaemonTreeOnly', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  const daemon = x.daemon();
  const bystander = spawn('sleep', ['300'], { stdio: 'ignore' });
  t.after(() => { try { process.kill(bystander.pid, 'SIGKILL'); } catch {} });
  // 프로필 폴더의 마지막 쓰기를 한 시간 전으로 돌려 「안 쓰는 데몬」으로 만든다.
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(x.cookies, old, old);
  utimesSync(join(x.profile, 'Default'), old, old);
  utimesSync(x.profile, old, old);
  await sleep(2200);
  assert.ok(pidAlive(daemon));
  // 기준을 넘지 않았으면(기본 2시간) 아무것도 끄지 않고 로그도 없다.
  const keep = callLib(f.env, 'sweep_pw_daemons');
  assert.equal(keep.status, 0, keep.stderr);
  assert.ok(pidAlive(daemon), '최근 데몬을 껐습니다');
  assert.doesNotMatch(keep.stderr, /Playwright 데몬/);
  // 기준을 1초로 낮추면 데몬과 자식이 꺼지고 무관한 프로세스는 남는다.
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\[entrypoint\] 메모리 정리: Playwright 데몬 — 1개 끔 \(확보 [0-9.]+(KiB|MiB)\)/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
  assert.ok(pidAlive(bystander.pid), '무관한 프로세스를 껐습니다');
  // 더는 없으면 오류도 로그도 없다.
  const none = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.equal(none.status, 0, none.stderr);
  assert.doesNotMatch(none.stderr, /Playwright 데몬/);
});

test('sweepPwDaemonsSkipsDaemonStillInUse', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  const daemon = x.daemon();
  await sleep(2200);
  // 나이는 넘었어도 프로필 폴더에 방금 쓴 파일이 있으면 쓰는 중이라 끄지 않는다 — 폴더 시각은 옛 시각으로 돌리고 Cookies 파일만 새로 써서 「파일 쓰기」 감지를 증명한다.
  const longAgo = new Date(Date.now() - 3600 * 1000);
  utimesSync(join(x.profile, 'Default'), longAgo, longAgo);
  utimesSync(x.profile, longAgo, longAgo);
  utimesSync(x.cookies, new Date(), new Date());
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(pidAlive(daemon), '쓰는 중인 데몬을 껐습니다');
  assert.doesNotMatch(r.stderr, /Playwright 데몬/);
  // 쓴 지 오래되면 같은 조건에서 꺼진다.
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(x.cookies, old, old);
  utimesSync(join(x.profile, 'Default'), old, old);
  utimesSync(x.profile, old, old);
  const r2 = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r2.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
});

test('sweepPwDaemonsKillsDaemonStillWritingProfileOnceHardAgeExceeded', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  const daemon = x.daemon();
  await sleep(2200);
  // 탭이 열린 Chrome 은 프로필 파일을 계속 쓴다 — 방금 쓴 파일이 있어도 상한 나이(HARD_AGE)를 넘기면 끈다.
  utimesSync(x.cookies, new Date(), new Date());
  const keep = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.ok(pidAlive(daemon), '상한 전에 쓰는 중인 데몬을 껐습니다');
  assert.doesNotMatch(keep.stderr, /Playwright 데몬/);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1', GENIA_PW_DAEMON_HARD_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
});

test('sweepPwDaemonsIdleMinZeroTurnsOffInUseCheck', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  const daemon = x.daemon();
  await sleep(2200);
  utimesSync(x.cookies, new Date(), new Date());
  // IDLE_MIN=0 이면 쓰는 중 판정을 끄고 나이만으로 끈다.
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1', GENIA_PW_DAEMON_IDLE_MIN: '0' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
});

test('sweepPwDaemonsKillsChromeOfProfileWithoutLiveDaemon', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  // 데몬(node)이 먼저 죽어 입양된 Chrome — 명령줄의 프로필이 playwright 데몬 프로필 모양(ud-)이고 살아 있는 데몬이 없다.
  const prefix = `pwprof-${process.pid}-${Math.random().toString(36).slice(2)}`;
  f.env = { ...f.env, GENIA_PW_PROFILE_PATTERN: `${prefix}/ud-` };
  const orphanProfile = join(x.base, prefix, 'ud-s1-chrome');
  const orphan = fakeProc(x, 'chrome', [`--user-data-dir=${orphanProfile}`]);
  // 같은 모양이 아닌 프로필의 Chrome 은 건드리지 않는다.
  const other = fakeProc(x, 'chrome', [`--user-data-dir=${join(x.base, 'normal-profile-dir')}`]);
  await sleep(2200);
  const keep = callLib(f.env, 'sweep_pw_daemons');
  assert.ok(pidAlive(orphan), '나이 전에 껐습니다');
  assert.doesNotMatch(keep.stderr, /Playwright 데몬/);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(orphan), '입양된 Chrome 이 꺼지기');
  assert.ok(pidAlive(other), '다른 프로필의 Chrome 을 껐습니다');
});

test('sweepPwDaemonsProfilePathWithSpaceDoesNotMatchPrefixOfOtherProcess', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f, 'my profile');
  const daemon = x.daemon();
  // 공백 앞 접두(…/my)만 담은 무관한 프로세스 — 잘린 경로로 부분 일치해 꺼지면 안 된다.
  const bystander = x.track(Number(spawnSync('bash', ['-c', `bash -c 'sleep 300; :' x '${join(x.base, 'my')}' >/dev/null 2>&1 </dev/null & echo $!`], { encoding: 'utf8' }).stdout.trim()));
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(x.cookies, old, old);
  utimesSync(join(x.profile, 'Default'), old, old);
  utimesSync(x.profile, old, old);
  await sleep(2200);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
  assert.ok(pidAlive(bystander), '공백 앞 접두만 담은 프로세스를 껐습니다');
});

test('sweepPwDaemonsIgnoresNonNodeProcessMentioningDaemonPath', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  // less·tail·vim 처럼 cliDaemon.js 경로를 인자로만 든 프로세스는 데몬이 아니다 — 실행 파일이 node 가 아니면 건드리지 않는다.
  const viewer = x.track(Number(spawnSync('bash', ['-c', `bash -c 'sleep 300; :' '${x.marker}' >/dev/null 2>&1 </dev/null & echo $!`], { encoding: 'utf8' }).stdout.trim()));
  await sleep(2200);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(pidAlive(viewer), 'node 가 아닌 프로세스를 데몬으로 보고 껐습니다');
  assert.doesNotMatch(r.stderr, /Playwright 데몬/);
});

test('sweepPwDaemonsAlsoKillsOrphanedBrowserOfSameProfile', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  const daemon = x.daemon();
  // 데몬과 부모 자식 관계가 끊긴(입양된) Chrome 헬퍼 — 같은 프로필 경로를 명령줄에 담는다.
  const orphan = fakeProc(x, 'chrome_crashpad_handler', [`--database=${x.profile}/Crashpad`], { setsid: true });
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(x.cookies, old, old);
  utimesSync(join(x.profile, 'Default'), old, old);
  utimesSync(x.profile, old, old);
  await sleep(2200);
  assert.ok(pidAlive(orphan));
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon) && !pidAlive(orphan), '데몬과 입양된 브라우저가 꺼지기');
});

test('sweepPwDaemonsKillsAdoptedChromeOfPlaywrightTempProfile', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  // 격리 모드의 임시 프로필(playwright_chromiumdev_profile-*) — 기본 패턴만으로 찾아야 한다(GENIA_PW_PROFILE_PATTERN 을 덮어쓰지 않는다).
  const tmpProfile = join(x.base, 'playwright_chromiumdev_profile-AbC123');
  const chrome = fakeProc(x, 'chrome', [`--user-data-dir=${tmpProfile}`], { setsid: true });
  const crashpad = fakeProc(x, 'chrome_crashpad_handler', [`--database=${tmpProfile}/Crashpad`], { setsid: true });
  const other = fakeProc(x, 'chrome', [`--user-data-dir=${join(x.base, 'normal-profile-dir')}`], { setsid: true });
  await sleep(2200);
  const keep = callLib(f.env, 'sweep_pw_daemons');
  assert.ok(pidAlive(chrome), '나이 전에 껐습니다');
  assert.doesNotMatch(keep.stderr, /Playwright 데몬/);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(chrome) && !pidAlive(crashpad), '입양된 Chrome·crashpad 가 꺼지기');
  assert.ok(pidAlive(other), '다른 프로필의 Chrome 을 껐습니다');
});

test('sweepPwDaemonsKillsLiveUnownedTempProfileBrowserAndLoneCrashpad', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  // 부모(이 셸 트리)가 살아 있는 데몬 비소유 브라우저(E2E 러너 워커 모양) — 데몬 트리 밖이고 나이가 넘으면 끈다. setsid 없이 띄운다.
  const live = fakeProc(x, 'chrome', [`--user-data-dir=${join(x.base, 'playwright_chromiumdev_profile-live1')}`]);
  // Chrome 은 이미 끝났고 crashpad 만 남은 고아 — --database 에서 프로필을 읽어 거둔다.
  const lone = fakeProc(x, 'chrome_crashpad_handler', [`--database=${join(x.base, 'playwright_chromiumdev_profile-gone2')}/Crashpad`], { setsid: true });
  // 패턴 밖 프로필의 crashpad 는 건드리지 않는다.
  const other = fakeProc(x, 'chrome_crashpad_handler', [`--database=${join(x.base, 'normal-profile-dir')}/Crashpad`], { setsid: true });
  await sleep(2200);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 2개 끔/);
  await until(() => !pidAlive(live) && !pidAlive(lone), '데몬 비소유 브라우저와 고아 crashpad 가 꺼지기');
  assert.ok(pidAlive(other), '패턴 밖 crashpad 를 껐습니다');
});

test('sweepPwDaemonsKeepsLiveUnownedBrowserWhileInUseAndKillsAtHardAge', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f);
  // 살아 있는 부모 + 프로필에 방금 쓴 파일 — 데몬 비소유 브라우저도 쓰는 중이면 유지하고, HARD_AGE 를 넘기면 끈다.
  const prof = join(x.base, 'playwright_chromiumdev_profile-busy');
  mkdirSync(join(prof, 'Default'), { recursive: true });
  writeFileSync(join(prof, 'Default', 'Cookies'), 'x');
  const live = fakeProc(x, 'chrome', [`--user-data-dir=${prof}`]);
  await sleep(2200);
  const keep = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.ok(pidAlive(live), '쓰는 중인 데몬 비소유 브라우저를 껐습니다');
  assert.doesNotMatch(keep.stderr, /Playwright 데몬/);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1', GENIA_PW_DAEMON_HARD_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔 — 그중 데몬 비소유 브라우저 1개/);
  await until(() => !pidAlive(live), '브라우저가 꺼지기');
});

test('sweepPwDaemonsKeepsTempProfileChromeOfDaemonInUse', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f, 'playwright_chromiumdev_profile-live');
  const daemon = x.daemon();
  // 살아 있는(쓰는 중인) 데몬 프로필의 입양 Chrome — 임시 프로필 모양이어도 데몬 소유라 데몬이 쓰는 중이면 함께 남는다.
  const sibling = fakeProc(x, 'chrome', [`--user-data-dir=${x.profile}`], { setsid: true });
  utimesSync(x.cookies, new Date(), new Date());
  await sleep(2200);
  utimesSync(x.cookies, new Date(), new Date());
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.ok(pidAlive(daemon) && pidAlive(sibling), '쓰는 중인 데몬 트리의 Chrome 을 껐습니다');
  assert.doesNotMatch(r.stderr, /Playwright 데몬/);
});

test('sweepPwDaemonsKeepsUnrelatedProcessesNearProfilePath', async (t) => {
  const f = fixture(t);
  const x = pwSetup(t, f, 'prof-s-chrome');
  const daemon = x.daemon();
  // 프로필 폴더를 들여다보는 AI 명령(tail -f)과, 이름만 접두가 같은 다른 프로필(…-beta)의 Chrome — 둘 다 그 데몬 소유가 아니다.
  const tail = fakeProc(x, 'tail', ['-f', `${x.profile}/chrome_debug.log`]);
  const beta = fakeProc(x, 'chrome', [`--user-data-dir=${x.profile}-beta`], { setsid: true });
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(x.cookies, old, old);
  utimesSync(join(x.profile, 'Default'), old, old);
  utimesSync(x.profile, old, old);
  await sleep(2200);
  const r = callLib({ ...f.env, GENIA_PW_DAEMON_MAX_AGE: '1' }, 'sweep_pw_daemons');
  assert.match(r.stderr, /Playwright 데몬 — 1개 끔/);
  await until(() => !pidAlive(daemon), '데몬이 꺼지기');
  assert.ok(pidAlive(tail), 'tail -f 를 껐습니다');
  assert.ok(pidAlive(beta), '이름만 접두가 같은 다른 프로필의 Chrome 을 껐습니다');
});

test('superviseLoopCallsSweepPwDaemons', () => {
  // tick 끝과 boot 루프 둘 다 sweep_disk_due 뒤에서 부른다.
  const src = readFileSync(lib, 'utf8');
  assert.equal([...src.matchAll(/^\s*sweep_disk_due\n\s*sweep_pw_daemons$/gm)].length, 2);
});

// ---------------------------------------------------------------- pnpm store 잠금(WP-2399)
// bin/shim/pnpm 감싸개 — store 를 쓰는 명령(install 등)은 공유 잠금, `pnpm store prune` 은 배타 잠금으로 겹치지 않게 한다.
// 원래 pnpm 은 가짜(인자를 events 에 「<순번> start <인자>」·「<순번> end <인자>」로 한 줄씩 남기고, install·store prune 이면 FAKE_HOLD 초 잔다)로 바꾼다.
// 시간 재기는 피하고 events 의 줄 순서와 「느린 쪽이 끝나기 전에 도는가」로 단언한다.

const shimSrc = join(appDir, 'bin', 'shim', 'pnpm');

/** 감싸개 복사본·가짜 원래 pnpm·store 폴더를 임시 폴더에 둔다. 돌려주는 도구: run(동기)·spawnBg(뒤에서)·events·holdLock(남이 쥔 잠금). */
function shimFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pnpm-shim-'));
  const shimDir = join(root, 'shim');
  const realDir = join(root, 'real');
  const out = join(root, 'out');
  const store = join(root, 'store');
  const lock = join(store, '.genia-store.lock');
  for (const p of [shimDir, realDir, out, store]) mkdirSync(p, { recursive: true });
  writeFileSync(join(out, 'events'), '');
  writeFileSync(lock, '');
  const shim = join(shimDir, 'pnpm');
  copyFileSync(shimSrc, shim);
  chmodSync(shim, 0o755);
  copyFileSync(join(appDir, 'bin', 'shim', 'pnpx'), join(shimDir, 'pnpx'));
  chmodSync(join(shimDir, 'pnpx'), 0o755);
  exe(
    join(realDir, 'pnpm'),
    `#!/bin/sh
n=$(( $(wc -l < "$FAKE_OUT/events") + 1 ))
printf '%s start %s\\n' "$n" "$*" >> "$FAKE_OUT/events"
echo "$#" > "$FAKE_OUT/argc"
case "$*" in
  *"store prune"*|*install*) sleep "\${FAKE_HOLD:-0}" ;;
esac
n=$(( $(wc -l < "$FAKE_OUT/events") + 1 ))
printf '%s end %s\\n' "$n" "$*" >> "$FAKE_OUT/events"
exit "\${FAKE_PNPM_RC:-0}"
`,
  );
  /** 시험 환경 — 감싸개 → 가짜 원래 pnpm → 기존 PATH 순. GENIA_PNPM_STORE_LOCKED 같은 값은 시험이 넘길 때만 있다. */
  const env = (extra = {}) => ({
    PATH: `${shimDir}:${realDir}:${process.env.PATH}`,
    HOME: root,
    FAKE_OUT: out,
    npm_config_store_dir: store,
    ...extra,
  });
  const children = [];
  t.after(() => {
    for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  });
  const bg = (cmd, args, e) => {
    const child = spawn(cmd, args, { env: e, stdio: 'ignore' });
    children.push(child);
    return { child, exited: new Promise((r) => child.on('exit', (code) => r(code))) };
  };
  const x = {
    root,
    shimDir,
    out,
    store,
    lock,
    env,
    run: (args, extra = {}, opts = {}) => spawnSync(shim, args, { env: env(extra), encoding: 'utf8', timeout: 20000, ...opts }),
    spawnBg: (args, extra = {}) => bg(shim, args, env(extra)),
    /**
     * 같은 잠금을 기다려야 하는 명령들을 한꺼번에 띄우고 ms 뒤에도 모두 살아 있는지 본다(하나씩 시간제한을 기다리면 합만큼 걸린다).
     * jobs 는 [실행 파일 이름, 인자, 추가 환경] 목록. 확인 뒤 모두 끈다. 돌려주는 값: 이미 끝난 명령 설명들(비어 있어야 통과).
     */
    async stillWaiting(jobs, ms = 1200) {
      const running = jobs.map(([cmd, args, extra = {}]) => ({ desc: `${cmd} ${args.join(' ')}`, ...bg(join(shimDir, cmd), args, env(extra)) }));
      await sleep(ms);
      const ended = running.filter((j) => j.child.exitCode !== null || j.child.signalCode !== null).map((j) => j.desc);
      for (const j of running) j.child.kill('SIGKILL');
      return ended;
    },
    /** 순번을 뗀 events 줄들 — 예: ['start store prune', 'end store prune']. */
    events: () => readFileSync(join(out, 'events'), 'utf8').split('\n').filter(Boolean).map((l) => l.replace(/^\d+ /, '')),
    argc: () => readFileSync(join(out, 'argc'), 'utf8').trim(),
    /**
     * 남이 잠금을 secs 초 쥐게 하고, 실제로 쥘 때까지 기다린다. mode 'x'(배타, 기본)는 공유 시도가, 's'(공유 — 설치가 쥔 것과 같다)는
     * 배타 시도가 막히면 쥔 것이다.
     */
    async holdLock(secs, mode = 'x') {
      const holder = bg('flock', [`-${mode}`, lock, 'sleep', String(secs)], env());
      const probe = mode === 'x' ? '-s' : '-x';
      await until(() => spawnSync('flock', ['-n', probe, lock, 'true']).status === 1, '잠금 쥠', 10000);
      return holder;
    },
  };
  return x;
}

test('pnpm 감싸개: prune 이 도는 동안 시작한 install 은 prune 이 끝난 뒤에 돈다', async (t) => {
  const x = shimFixture(t);
  const prune = x.spawnBg(['store', 'prune'], { FAKE_HOLD: '1' });
  await until(() => x.events().includes('start store prune'), 'prune 시작', 10000);
  const r = x.run(['install']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(x.events(), ['start store prune', 'end store prune', 'start install', 'end install']);
  await prune.exited;
});

test('pnpm 감싸개: install 이 도는 동안 prune 은 시작하지 않고 75 로 끝난다', async (t) => {
  const x = shimFixture(t);
  const install = x.spawnBg(['install'], { FAKE_HOLD: '2' });
  await until(() => x.events().includes('start install'), 'install 시작', 10000);
  const r = x.run(['store', 'prune'], { GENIA_PNPM_PRUNE_LOCK_WAIT: '1' });
  assert.equal(r.status, 75, r.stderr);
  // 아직 install 이 도는 중이다 — prune 은 가짜 pnpm 에 닿지도 못했다.
  assert.deepEqual(x.events(), ['start install']);
  await install.exited;
  assert.deepEqual(x.events(), ['start install', 'end install']);
});

test('pnpm 감싸개: 대기 초가 숫자가 아니면 기본값으로 기다렸다가 prune 이 돈다', async (t) => {
  const x = shimFixture(t);
  const install = x.spawnBg(['install'], { FAKE_HOLD: '2' });
  await until(() => x.events().includes('start install'), 'install 시작', 10000);
  // flock -w abc 였다면 바로 64 로 끝난다 — 기본값(60초)으로 install 이 끝나길 기다린 뒤 prune 이 돌아야 한다.
  const r = x.run(['store', 'prune'], { GENIA_PNPM_PRUNE_LOCK_WAIT: 'abc' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(x.events(), ['start install', 'end install', 'start store prune', 'end store prune']);
  await install.exited;
});

test('pnpm 감싸개: install 끼리는 서로 기다리지 않는다', async (t) => {
  const x = shimFixture(t);
  // 둘 다 5초 쥔다 — 두 번째가 첫 번째의 end 전에 start 하는지로 가르므로, 두 번째가 몇 초 늦게 떠도(느린 CI) 결과가 같다.
  const a1 = x.spawnBg(['install'], { FAKE_HOLD: '5' });
  const a2 = x.spawnBg(['install', '--frozen-lockfile'], { FAKE_HOLD: '5' });
  await until(() => x.events().filter((l) => l.startsWith('start')).length === 2, '두 install 이 모두 시작', 10000);
  // 배타로 기다렸다면 두 번째 start 는 첫 번째 end 뒤에 나와 이 시점에 end 가 이미 있다.
  assert.equal(x.events().filter((l) => l.startsWith('end')).length, 0, '공유 잠금이라 둘 다 시작한 뒤에야 끝나야 합니다');
  await Promise.all([a1.exited, a2.exited]);
  assert.deepEqual(x.events().map((l) => l.split(' ')[0]), ['start', 'start', 'end', 'end']);
});

test('pnpm 감싸개: store 를 쓰지 않는 명령은 잠금을 기다리지 않는다', async (t) => {
  const x = shimFixture(t);
  const holder = await x.holdLock(8);
  const cmds = [['exec', 'vite'], ['test'], ['run', 'build'], ['--version'], ['store', 'path'], ['store', 'status'], []];
  for (const args of cmds) {
    // 잠금을 기다렸다면 시간제한(4초)에 걸려 status 가 null 이 된다.
    const r = x.run(args, {}, { timeout: 4000 });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  }
  assert.equal(x.events().filter((l) => l.startsWith('start')).length, cmds.length);
  assert.equal(holder.child.exitCode, null, '잠금을 쥔 쪽이 아직 살아 있어야 합니다(명령들이 그 전에 끝났다는 뜻)');
});

test('pnpm 감싸개: 값을 받는 옵션 뒤의 install 도 잠금 대상이다', async (t) => {
  const x = shimFixture(t);
  await x.holdLock(3);
  const job = x.spawnBg(['--filter', 'web', 'install']);
  await sleep(700);
  assert.deepEqual(x.events(), [], '배타 잠금이 잡힌 동안은 원래 pnpm 에 닿지 않아야 합니다');
  await until(() => x.events().includes('start --filter web install'), '잠금이 풀린 뒤 install 시작', 15000);
  assert.equal(await job.exited, 0);
});

test('pnpm 감싸개: --registry·--prefix 같은 값 옵션이 하위 명령 앞에 와도 잠금 대상이다', async (t) => {
  const x = shimFixture(t);
  const holder = await x.holdLock(8);
  // 잠금을 무시했다면 곧바로 끝난다 — 배타 잠금이 잡혀 있으니 모두 기다리고 있어야 한다.
  const jobs = [['--registry', 'http://r.example', 'install'], ['--prefix', 'p', 'add', 'x'], ['--lockfile-dir', 'l', 'store', 'add']].map((a) => ['pnpm', a]);
  assert.deepEqual(await x.stillWaiting(jobs), [], '값 옵션이 앞에 와도 잠금을 기다려야 합니다');
  assert.deepEqual(x.events(), []);
  assert.equal(holder.child.exitCode, null);
});

test('pnpm 감싸개: deploy·patch-commit·link·prune 도 잠금 대상이고 pnpx 는 pnpm dlx 로 같은 잠금을 받는다', async (t) => {
  const x = shimFixture(t);
  const holder = await x.holdLock(8);
  const jobs = [['deploy', 'out'], ['patch-commit', 'p'], ['link', '../x'], ['prune']].map((a) => ['pnpm', a]);
  jobs.push(['pnpx', ['cowsay']]);
  assert.deepEqual(await x.stillWaiting(jobs), [], '모두 잠금을 기다려야 합니다');
  assert.deepEqual(x.events(), []);
  holder.child.kill('SIGKILL');
  await holder.exited;
  const ok = spawnSync(join(x.shimDir, 'pnpx'), ['cowsay', 'hi'], { env: x.env(), encoding: 'utf8', timeout: 10000 });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(x.events(), ['start dlx cowsay hi', 'end dlx cowsay hi']);
});

test('pnpm 감싸개: GENIA_PNPM_STORE_LOCKED 의 pid 가 조상이면 잠금 없이 통과한다', async (t) => {
  const x = shimFixture(t);
  const holder = await x.holdLock(8);
  // sh 가 자기 pid($$)를 잠금 주인으로 적고 감싸개를 자식으로 띄운다 — 그 pid 는 감싸개의 조상이다.
  const r = spawnSync('sh', ['-c', `GENIA_PNPM_STORE_LOCKED=$$ "${join(x.shimDir, 'pnpm')}" install; exit $?`], {
    env: x.env(),
    encoding: 'utf8',
    timeout: 4000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(x.events(), ['start install', 'end install']);
  assert.equal(holder.child.exitCode, null);
});

test('pnpm 감싸개: GENIA_PNPM_STORE_LOCKED 의 pid 가 조상이 아니면(떨어져 나온 자손) 잠금을 기다린다', async (t) => {
  const x = shimFixture(t);
  const holder = await x.holdLock(8);
  // 값이 숫자가 아니거나, 조상이 아닌 살아 있는 pid(잠금을 쥔 flock 자신)이거나, pid 1 이면 통과시키지 않는다 — 잠금이 잡힌 동안 막혀 시간제한(2초)에 걸린다.
  const stale = ['1', String(holder.child.pid), 'abc'].map((v) => ['pnpm', ['install'], { GENIA_PNPM_STORE_LOCKED: v }]);
  assert.deepEqual(await x.stillWaiting(stale), [], 'GENIA_PNPM_STORE_LOCKED 가 조상이 아닌 값이면 통과하면 안 됩니다');
  assert.deepEqual(x.events(), [], '잠금을 기다리는 동안 원래 pnpm 에 닿지 않아야 합니다');
});

test('pnpm 감싸개: install 이 데몬 자손을 남기고 끝나도 그 뒤의 prune 은 배타 잠금을 잡는다 (WP-2436)', (t) => {
  const x = shimFixture(t);
  // 가짜 pnpm 대신 「데몬을 띄우고 곧 끝나는 install」 — 데몬은 stdio 를 닫아 spawnSync 가 파이프를 기다리지 않게 한다.
  const daemonPid = join(x.out, 'daemon.pid');
  exe(
    join(x.shimDir, '..', 'real', 'pnpm'),
    `#!/bin/sh
sleep 30 >/dev/null 2>&1 </dev/null &
echo $! > "\${DAEMON_PID_FILE}"
exit 0
`,
  );
  t.after(() => {
    try {
      process.kill(Number(readFileSync(daemonPid, 'utf8').trim()), 'SIGKILL');
    } catch {}
  });
  const r = x.run(['install'], { DAEMON_PID_FILE: daemonPid });
  assert.equal(r.status, 0, r.stderr);
  const pid = Number(readFileSync(daemonPid, 'utf8').trim());
  process.kill(pid, 0); // 데몬이 아직 살아 있다(죽었으면 예외)
  // 보조 프로세스가 pnpm 의 종료를 알아채기까지 최대 1초 걸리므로 잠깐 기다린다 — 데몬이 fd 를 물려받았다면 끝내 못 잡는다.
  const probe = spawnSync('flock', ['-w', '5', '-x', x.lock, 'true']);
  assert.equal(probe.status, 0, '데몬이 살아 있어도 공유 잠금이 남지 않아야 합니다');
});

test('pnpm 감싸개: install 이 도는 동안에는 공유 잠금이 쥐어져 있다 (WP-2436)', (t) => {
  const x = shimFixture(t);
  // 가짜 pnpm 이 install 도중 배타 잠금을 시도해 종료 코드를 적는다 — 공유 잠금이 쥐어져 있다면 배타는 실패(1)해야 한다.
  const probeFile = join(x.out, 'probe');
  exe(
    join(x.shimDir, '..', 'real', 'pnpm'),
    `#!/bin/sh
flock -n -x "\${npm_config_store_dir}/.genia-store.lock" true
echo $? > "\${PROBE_FILE}"
exit 0
`,
  );
  const r = x.run(['install'], { PROBE_FILE: probeFile });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(probeFile, 'utf8').trim(), '1', 'install 이 도는 동안 배타 잠금이 잡히면 안 됩니다(공유 잠금을 쥐고 있어야 함)');
});

test('pnpm 감싸개: pnpm 이 SIGKILL 로 죽어도 잠금은 곧 풀린다 (WP-2436)', async (t) => {
  const x = shimFixture(t);
  const pidFile = join(x.out, 'pnpm.pid');
  exe(
    join(x.shimDir, '..', 'real', 'pnpm'),
    `#!/bin/sh
echo $$ > "\${PID_FILE}"
exec sleep 30
`,
  );
  const job = x.spawnBg(['install'], { PID_FILE: pidFile });
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '', 'pnpm 시작', 10000);
  assert.equal(spawnSync('flock', ['-n', '-x', x.lock, 'true']).status, 1, '도는 동안은 잠금이 쥐어져 있어야 합니다');
  // pnpm(감싸개가 exec 한 같은 프로세스)이 정리 없이 죽는다 — 보조 프로세스가 1초 안에 알아채고 잠금을 푼다.
  process.kill(Number(readFileSync(pidFile, 'utf8').trim()), 'SIGKILL');
  await job.exited;
  assert.equal(spawnSync('flock', ['-w', '5', '-x', x.lock, 'true']).status, 0, 'pnpm 이 죽은 뒤 잠금이 풀려야 합니다');
});

test('pnpm 감싸개: 공유 잠금 실행에서도 파이프 stdin 이 원래 pnpm 에 그대로 닿는다 (WP-2436)', (t) => {
  const x = shimFixture(t);
  const got = join(x.out, 'stdin.txt');
  exe(
    join(x.shimDir, '..', 'real', 'pnpm'),
    `#!/bin/sh
cat > "\${STDIN_OUT}"
`,
  );
  const r = x.run(['install'], { STDIN_OUT: got }, { input: 'hello-stdin\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(got, 'utf8'), 'hello-stdin\n');
});

test('pnpm 감싸개: store 폴더를 만들 수 없으면 잠금 없이 원래 pnpm 을 실행한다', (t) => {
  const x = shimFixture(t);
  const r = x.run(['install'], { npm_config_store_dir: '/proc/genia-nope/store' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(x.events(), ['start install', 'end install']);
});

test('pnpm 감싸개: 종료 코드·인자를 그대로 넘기고, 원래 pnpm 이 없으면 127', (t) => {
  const x = shimFixture(t);
  // 잠금을 거치는 명령(install)과 거치지 않는 명령(run) 모두 종료 코드·인자 개수를 보존한다.
  const locked = x.run(['install', '--frozen-lockfile'], { FAKE_PNPM_RC: '3' });
  assert.equal(locked.status, 3, locked.stderr);
  assert.equal(x.argc(), '2');
  const plain = x.run(['run', 'x y', '--flag=1'], { FAKE_PNPM_RC: '4' });
  assert.equal(plain.status, 4, plain.stderr);
  assert.equal(x.argc(), '3', '공백이 든 인자가 쪼개지면 안 됩니다');
  // 원래 pnpm 이 PATH 에 없다(감싸개 폴더만 있다) — 외부 명령 없이도 127.
  const none = spawnSync(join(x.shimDir, 'pnpm'), ['install'], { env: { PATH: x.shimDir, HOME: x.root }, encoding: 'utf8' });
  assert.equal(none.status, 127, none.stderr);
  assert.match(none.stderr, /pnpm/);
});

test('pnpm 감싸개: 잠금 대상 하위 명령 목록이 lib.sh disk_jobs_running 과 같다', () => {
  const shimText = readFileSync(shimSrc, 'utf8');
  // 감싸개: case 패턴 줄 「install|i|add|…)」, lib.sh: awk 의 split("install i add …", w, " ").
  const fromShim = shimText.match(/^\s*(install\|[a-z|-]+)\)\s*$/m);
  assert.ok(fromShim, '감싸개에서 하위 명령 case 줄을 찾지 못했습니다');
  const fromLib = readFileSync(lib, 'utf8').match(/split\("(install [a-z -]+)", w, " "\)/);
  assert.ok(fromLib, 'lib.sh 에서 split 목록을 찾지 못했습니다');
  assert.deepEqual([...new Set(fromShim[1].split('|'))].sort(), [...new Set(fromLib[1].split(' '))].sort());
});

test('pnpm 감싸개: 값을 받는 옵션 목록이 lib.sh disk_jobs_running 과 같다', () => {
  // 감싸개: 「--filter|-F|…)」 case 패턴 줄, lib.sh: awk 의 `$j ~ /^(--filter|-F|…)$/`.
  const fromShim = readFileSync(shimSrc, 'utf8').match(/^\s*(--filter\|[-a-zA-Z|]+)\)\s*$/m);
  assert.ok(fromShim, '감싸개에서 값 옵션 case 줄을 찾지 못했습니다');
  const fromLib = readFileSync(lib, 'utf8').match(/\$j ~ \/\^\((--filter\|[-a-zA-Z|]+)\)\$\//);
  assert.ok(fromLib, 'lib.sh 에서 값 옵션 정규식을 찾지 못했습니다');
  assert.deepEqual([...new Set(fromShim[1].split('|'))].sort(), [...new Set(fromLib[1].split('|'))].sort());
});

test('Dockerfile: 감싸개를 실행 가능하게 두고 PATH 맨 앞에 둔다', () => {
  const df = readFileSync(join(appDir, 'Dockerfile'), 'utf8');
  assert.match(df, /^RUN chmod 755 [^\n]*\/opt\/genia\/bin\/shim\/pnpm /m);
  assert.match(df, /^RUN chmod 755 [^\n]*\/opt\/genia\/bin\/shim\/pnpx/m);
  assert.match(df, /^ENV PATH=\/opt\/genia\/bin\/shim:/m);
});

// ---- prune 이 잠금을 못 잡으면 실패가 아니라 건너뜀(WP-2399) — 감싸개(종료 코드 75)를 PATH 에 두고 lib.sh 의 prune_pnpm_store 를 돌린다.

/**
 * 감싸개 경유 prune_pnpm_store 시험 환경 — fixture() 의 lib 환경 위에 shimFixture() 의 PATH(감싸개 → 가짜 원래 pnpm)·store 를 얹는다.
 * pgrep 은 fakePnpmPgrep 의 빈 목록이라 disk_jobs_running 이 걸리지 않고, 원래 pnpm 의 호출은 x.events() 에 남는다.
 */
function shimLibFixture(t, extra = {}) {
  const f = fixture(t);
  fakePnpmPgrep(f);
  const x = shimFixture(t);
  // fakePnpmPgrep 의 pgrep 은 $FAKE_OUT/cmdlines 를 읽는다 — FAKE_OUT 을 감싸개 쪽 out 으로 맞췄으니 빈 목록을 거기에 둔다.
  writeFileSync(join(x.out, 'cmdlines'), '');
  // fakePnpmPgrep 가 둔 가짜 pnpm 은 지운다(감싸개가 부를 원래 pnpm 은 shimFixture 의 것). PATH 는 감싸개 → 가짜 원래 pnpm → fixture 의 PATH(가짜 pgrep 이 진짜보다 앞) 순이다.
  rmSync(f.d('bin', 'pnpm'));
  const [shimDir, realDir] = x.env().PATH.split(':');
  const env = { ...f.env, ...x.env(extra), HOME: f.env.HOME, PATH: `${shimDir}:${realDir}:${f.env.PATH}` };
  return { f, x, env };
}

test('디스크 정리: pnpm — 설치가 잠금을 쥐고 있으면 prune 은 실패가 아니라 건너뜀으로 남긴다', async (t) => {
  const { x, env } = shimLibFixture(t, { GENIA_PNPM_PRUNE_LOCK_WAIT: '1' });
  // 설치가 쥔 것과 같은 공유 잠금을 남이 3초 쥔다 — 배타 잠금을 1초 안에 못 잡아 감싸개가 75 로 끝난다.
  await x.holdLock(3, 's');
  const r = await callLibAsync(env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /디스크 정리: pnpm — 건너뜀 — 도는 작업/);
  assert.doesNotMatch(r.stderr, /store prune 실패/);
  assert.ok(!x.events().some((l) => l.includes('store prune')), '잠금을 못 잡았으니 원래 pnpm 의 store prune 은 돌지 않아야 합니다');
});

test('디스크 정리: pnpm — 남은 시한이 잠금 대기 기본값(60초)보다 짧아도 끊음이 아니라 건너뜀으로 남긴다', async (t) => {
  // GENIA_PNPM_PRUNE_LOCK_WAIT 를 주지 않아 감싸개 기본 대기가 60초다 — lib 가 남은 시한(3초)보다 짧게(left-1) 넘기지 않으면 시한이 먼저 끊는다.
  const { x, env } = shimLibFixture(t);
  await x.holdLock(10, 's');
  const r = await callLibAsync(env, 'check_required && GENIA_DISK_SWEEP_PNPM_TIMEOUT=3 prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /디스크 정리: pnpm — 건너뜀 — 도는 작업/);
  assert.doesNotMatch(r.stderr, /시한 안에 끝나지 않아 끊음/);
  assert.ok(!x.events().some((l) => l.includes('store prune')));
});

test('디스크 정리: pnpm — 원래 pnpm 이 우연히 75 로 끝난 것은 건너뜀이 아니라 실패로 남긴다', (t) => {
  // 잠금은 비어 있어 감싸개가 잠금을 잡고 prune 을 돌렸고, 가짜 원래 pnpm 이 75 로 끝났다 — 감싸개의 「잠금 못 잡음」 표시가 없으므로 실패다.
  const { x, env } = shimLibFixture(t, { FAKE_PNPM_RC: '75' });
  const r = callLib(env, 'check_required && prune_pnpm_store');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /store prune 실패\(75\)/);
  assert.doesNotMatch(r.stderr, /건너뜀 — 도는 작업/);
  assert.deepEqual(x.events(), ['start store prune', 'end store prune']);
});

test('디스크 정리: pnpm — prune 이 끝난 뒤에는 바로 설치할 수 있다', (t) => {
  const { x, env } = shimLibFixture(t);
  // prune 이 쥔 배타 잠금이 새지 않았다면 뒤이은 install(공유 잠금)이 막혀 시간제한에 걸린다. 순서는 events 로 확인한다.
  const r = callLib(env, 'check_required && prune_pnpm_store && pnpm install');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /디스크 정리: pnpm — store prune 완료/);
  assert.deepEqual(x.events(), ['start store prune', 'end store prune', 'start install', 'end install']);
});

// 언어 서버(*-lsp) 플러그인은 템플릿·plugins.lock 어디에도 없어야 한다(WP-2648) — 언어 서버가 세션 수명 동안 워크트리를 쌓아 Pod 메모리를 넘기는 일이 있었다.
test('템플릿과 plugins.lock 에 언어 서버(*-lsp) 플러그인이 없다 (WP-2648)', () => {
  const template = readFileSync(join(appDir, '..', 'workplace-api', 'src', 'main', 'resources', 'agent-templates', 'claude-code.yaml'), 'utf8');
  // 주석 줄(#)은 빼고 본다 — 지운 플러그인을 설명하는 주석이 들어와도 실제 설치가 아니면 실패하지 않게.
  const noComments = (s) => s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.ok(!/-lsp@/.test(noComments(readFileSync(lockFile, 'utf8'))), 'plugins.lock 에 -lsp@ 가 있다');
  assert.ok(!/-lsp\b/.test(noComments(template)), 'claude-code.yaml 에 -lsp 가 있다');
  // 이미지에도 언어 서버 바이너리(jdtls·typescript-language-server)를 받거나 설치하는 줄이 되살아나지 않아야 한다 — 플러그인만 뺐다가 바이너리가 남으면 이미지만 커진다.
  const dockerfile = noComments(readFileSync(join(appDir, 'Dockerfile'), 'utf8'));
  assert.doesNotMatch(dockerfile, /jdt-language-server|jdtls|typescript-language-server/, 'Dockerfile 에 언어 서버 설치가 있다');
});

// README 「들어 있는 것」의 Claude Code 버전 표기가 Dockerfile 과 같아야 한다(WP-3206) — 다섯 이미지끼리의 일치는 dockerfilesShareGlabAndNpmTarFixes 가 본다.
test('readmePinsSameClaudeCodeVersionAsDockerfile', () => {
  const version = readFileSync(join(appDir, 'Dockerfile'), 'utf8').match(/^ARG CLAUDE_CODE_VERSION=(\S+)$/m)?.[1];
  assert.ok(version, 'claude-code Dockerfile 에 ARG CLAUDE_CODE_VERSION 이 없다');
  const readme = readFileSync(join(appDir, 'README.md'), 'utf8');
  assert.ok(readme.includes(`Claude Code \`${version}\``), `README 에 Claude Code \`${version}\` 표기가 없다`);
});
