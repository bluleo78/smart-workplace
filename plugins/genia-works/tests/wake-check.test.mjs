// gw-wake-check 테스트(WP-2329) — 「할 일 없음」 입력 지문을 record 하고 check 가 work·none·unknown 을 바르게 내는지 본다.
// 가짜 HOME(gw-keys 로 가짜 AI 키), 로컬 bare 저장소를 origin 으로 둔 MAIN, 가짜 gw-repo, 가짜 wake-snapshot API 서버를 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'scripts');
const KEY = 'ak_FAKE_WAKE';
// 고정한 「지금」 — 2027-01-15T08:00:00Z (KST 17:00).
const NOW = 1800000000;
const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

/** 에포크 초 -> 스크립트가 내는 UTC ISO(YYYY-MM-DDTHH:MM:SSZ). */
const iso = (epoch) => new Date(epoch * 1000).toISOString().replace('.000Z', 'Z');

/** 가짜 wake-snapshot 서버 — state 의 status·body 를 내고 받은 요청(주소·헤더)을 모은다. */
async function fakeServer() {
  const state = { status: 200, body: JSON.stringify({ fingerprint: FP_A, dueAt: null, items: [] }), reqs: [] };
  const server = createServer((req, res) => {
    state.reqs.push({ url: req.url, headers: req.headers });
    res.writeHead(state.status, { 'Content-Type': 'application/json' });
    res.end(state.body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${server.address().port}/api/v1`;
  state.close = () => server.close();
  state.set = (fingerprint, dueAt = null) => (state.body = JSON.stringify({ fingerprint, dueAt, items: [] }));
  return state;
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: cwd, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

/** 한 시나리오의 환경 일체 — 임시 HOME·AI 폴더·MAIN(origin = 로컬 bare)·가짜 gw-repo·서버. */
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gw-wake-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const aidir = join(root, 'agents', 'ai-dev');
  const main = join(aidir, 'repos', 'WP');
  const bare = join(root, 'origin.git');
  mkdirSync(main, { recursive: true });
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(main, 'remote', 'add', 'origin', bare);
  git(main, 'branch', 'green');
  git(main, 'push', '-q', 'origin', 'main', 'green');
  const prs = join(root, 'prs.json');
  writeFileSync(prs, '[{"number":7,"headRefOid":"' + 'c'.repeat(40) + '","checks":"PASS","mergeable":"MERGEABLE","reviewDecision":null}]');
  const fakeRepo = join(root, 'fake-gw-repo');
  writeFileSync(fakeRepo, '#!/bin/sh\n[ -z "$FAKE_REPO_FAIL" ] || exit 1\nif [ "$1" = kind ]; then\n  echo "${FAKE_REPO_KIND:-github}"\n  exit 0\nfi\n[ -z "$FAKE_REPO_SLEEP" ] || sleep "$FAKE_REPO_SLEEP"\ncat "$FAKE_PRS"\n');
  chmodSync(fakeRepo, 0o755);
  const srv = await fakeServer();
  t.after(() => {
    srv.close();
    rmSync(root, { recursive: true, force: true });
  });
  const f = {
    root, home, aidir, main, bare, prs, srv,
    snap: join(aidir, 'state', 'wake-snap-WP'),
    env: {
      PATH: process.env.PATH,
      HOME: home,
      GENIA_WORKS_AS: 'ai-dev',
      GENIA_WORKS_AGENT_DIR: aidir,
      GENIA_WORKS_API_URL: srv.url,
      GW_WAKE_REPO: fakeRepo,
      FAKE_PRS: prs,
      GW_WAKE_NOW: String(NOW),
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    },
  };
  const k = spawnSync(join(scripts, 'gw-keys'), ['add', 'ai-dev'], { input: KEY + '\n', encoding: 'utf8', env: f.env });
  assert.equal(k.status, 0, k.stderr);
  /** gw-wake-check 실행 — env 로 덮어쓰고(값이 undefined 면 뺀다) {status, stdout(줄바꿈 뗌), stderr} 를 낸다. */
  f.wake = (args, over = {}) => {
    const env = { ...f.env, ...over };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const p = spawn(join(scripts, 'gw-wake-check'), args, { env });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    return new Promise((r) => p.on('close', (status) => r({ status, stdout: stdout.trim(), stderr })));
  };
  f.record = (over) => f.wake(['record', 'WP'], over);
  f.check = (over) => f.wake(['check', 'WP'], over);
  f.notes = (name, text) => {
    mkdirSync(join(main, '.work-loop', 'state', 'notes'), { recursive: true });
    writeFileSync(join(main, '.work-loop', 'state', 'notes', name + '.md'), text);
  };
  return f;
}

test('check: 스냅샷이 없으면 work no-snapshot', async (t) => {
  const f = await fixture(t);
  const r = await f.check();
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'work no-snapshot');
  assert.equal(f.srv.reqs.length, 0);
});

test('record 뒤 아무것도 안 바뀌면 none same <ISO> — 다음 판정은 지금+20분', async (t) => {
  const f = await fixture(t);
  const rec = await f.record();
  assert.equal(rec.stdout, 'recorded');
  const snap = readFileSync(f.snap, 'utf8');
  assert.match(snap, /^fp [0-9a-f]{64}$/m);
  assert.match(snap, /^due -$/m);
  assert.match(snap, /^version \S+$/m);
  assert.match(snap, new RegExp('^at ' + NOW + '$', 'm'));
  const r = await f.check({ GW_WAKE_NOW: String(NOW + 30) });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'none same ' + iso(NOW + 30 + 1200));
});

// WP-3145 — 풀테스트가 필요하면(gw-fulltest-need 가 need) 스냅샷이 30분 넘게 묵었을 때 work fulltest 로 깨운다.
function fakeNeed(f, line) {
  const p = join(f.root, 'fake-fulltest-need');
  writeFileSync(p, '#!/bin/sh\necho "$1" > "' + join(f.root, 'need-arg') + '"\n' + (line ? 'echo "' + line + '"\n' : ''));
  chmodSync(p, 0o755);
  return p;
}

test('풀테스트 필요(need)이고 스냅샷이 31분 묵었으면 work fulltest, MAIN 을 인자로 부른다', async (t) => {
  const f = await fixture(t);
  await f.record();
  const hook = fakeNeed(f, 'need behind');
  const r = await f.check({ GW_FULLTEST_NEED: hook, GW_WAKE_NOW: String(NOW + 1860) });
  assert.equal(r.stdout, 'work fulltest');
  assert.equal(readFileSync(join(f.root, 'need-arg'), 'utf8').trim(), f.main);
});

test('끝난 결과(need result-passed)면 스냅샷이 21분이면 work fulltest, 10분이면 아직 안 깨운다', async (t) => {
  const f = await fixture(t);
  await f.record();
  const hook = fakeNeed(f, 'need result-passed');
  const r = await f.check({ GW_FULLTEST_NEED: hook, GW_WAKE_NOW: String(NOW + 1260) });
  assert.equal(r.stdout, 'work fulltest');
  const early = await f.check({ GW_FULLTEST_NEED: hook, GW_WAKE_NOW: String(NOW + 600) });
  assert.equal(early.stdout, 'none same ' + iso(NOW + 600 + 1200));
});

test('풀테스트 필요라도 스냅샷이 10분이면 기존 판정(none same)', async (t) => {
  const f = await fixture(t);
  await f.record();
  const r = await f.check({ GW_FULLTEST_NEED: fakeNeed(f, 'need behind'), GW_WAKE_NOW: String(NOW + 600) });
  assert.equal(r.stdout, 'none same ' + iso(NOW + 600 + 1200));
});

test('풀테스트 판정이 none·빈 출력이면 31분이어도 기존 판정으로 계속', async (t) => {
  const f = await fixture(t);
  await f.record();
  for (const line of ['none same', '']) {
    const r = await f.check({ GW_FULLTEST_NEED: fakeNeed(f, line), GW_WAKE_NOW: String(NOW + 1860) });
    assert.equal(r.stdout, 'none same ' + iso(NOW + 1860 + 1200), line);
  }
});

test('서버 지문이 바뀌면 work changed', async (t) => {
  const f = await fixture(t);
  await f.record();
  f.srv.set(FP_B);
  assert.equal((await f.check()).stdout, 'work changed');
});

// 로컬 입력이 바뀌면 각각 work changed — PR 머리 커밋·origin/green 이동·백그라운드 작업 끝남·양보 메모.
for (const [name, mutate] of [
  ['PR headRefOid 가 바뀜', (f) => writeFileSync(f.prs, '[{"number":7,"headRefOid":"' + 'd'.repeat(40) + '","checks":"PASS","mergeable":"MERGEABLE","reviewDecision":null}]')],
  ['PR 이 사라짐', (f) => writeFileSync(f.prs, '[]')],
  ['origin/green 이 움직임', (f) => {
    git(f.main, 'checkout', '-q', 'green');
    git(f.main, 'commit', '-q', '--allow-empty', '-m', 'g');
    git(f.main, 'push', '-q', 'origin', 'green');
  }],
  ['bg-job 이 끝남(exit 파일)', (f) => {
    const d = join(f.main, '.work-loop', 'state', 'jobs');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'WP-9.exit'), '0\n');
  }],
  ['notes 에 양보 줄이 생김', (f) => f.notes('WP-9', '양보: 다른 AI 가 집음\n')],
]) {
  test(name + ' -> work changed', async (t) => {
    const f = await fixture(t);
    await f.record();
    assert.equal((await f.check()).stdout, 'none same ' + iso(NOW + 1200));
    mutate(f);
    assert.equal((await f.check()).stdout, 'work changed');
  });
}

test('서버 dueAt 이 지나면 조회 없이 work due', async (t) => {
  const f = await fixture(t);
  f.srv.set(FP_A, iso(NOW + 60));
  await f.record();
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 60) + '$', 'm'));
  const before = f.srv.reqs.length;
  const r = await f.check({ GW_WAKE_NOW: String(NOW + 61) });
  assert.equal(r.stdout, 'work due');
  assert.equal(f.srv.reqs.length, before);
});

test('지문이 같아도 새로 조회한 서버 dueAt 이 지났으면 work due', async (t) => {
  const f = await fixture(t);
  f.srv.set(FP_A, iso(NOW + 600));
  await f.record();
  f.srv.set(FP_A, iso(NOW + 10));
  const r = await f.check({ GW_WAKE_NOW: String(NOW + 30) });
  assert.equal(r.stdout, 'work due');
});

test('서버 dueAt 의 밀리초 꼬리도 읽는다', async (t) => {
  const f = await fixture(t);
  f.srv.set(FP_A, iso(NOW + 60).replace('Z', '.123456Z'));
  await f.record();
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 60) + '$', 'm'));
});

test('none 의 다음 판정은 due 가 더 이르면 due', async (t) => {
  const f = await fixture(t);
  f.srv.set(FP_A, iso(NOW + 300));
  await f.record();
  assert.equal((await f.check()).stdout, 'none same ' + iso(NOW + 300));
});

test('notes 백그라운드 끝날 시각(HH:MM KST)이 지나면 work due', async (t) => {
  const f = await fixture(t);
  // NOW 는 KST 17:00 — 17:30 이면 30분 뒤.
  f.notes('WP-9', '마지막 완료 단계: 백그라운드: push 게이트\n끝날 시각: 17:30\n');
  await f.record();
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 1800) + '$', 'm'));
  assert.equal((await f.check({ GW_WAKE_NOW: String(NOW + 1000) })).stdout, 'none same ' + iso(NOW + 1800));
  assert.equal((await f.check({ GW_WAKE_NOW: String(NOW + 1801) })).stdout, 'work due');
});

test('notes 끝날 시각이 HH:MM 이고 자정을 넘기면 다음 날로 본다', async (t) => {
  const f = await fixture(t);
  // 기록은 KST 23:50(NOW+6시간 50분), 끝날 시각 00:20 은 다음 날 — NOW+7시간 20분.
  f.notes('WP-9', '마지막 완료 단계: 백그라운드: x\n끝날 시각: 00:20\n');
  await f.record({ GW_WAKE_NOW: String(NOW + 24600) });
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 26400) + '$', 'm'));
});

test('notes 끝날 시각이 날짜 포함(YYYY-MM-DD HH:MM·ISO 오프셋)이어도 읽는다', async (t) => {
  const f = await fixture(t);
  f.notes('WP-9', '마지막 완료 단계: 백그라운드: x\n끝날 시각: 2027-01-15 17:10\n');
  await f.record();
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 600) + '$', 'm'));
  f.notes('WP-9', '마지막 완료 단계: 백그라운드: x\n끝날 시각: 2027-01-15T08:20:00+00:00\n');
  await f.record();
  assert.match(readFileSync(f.snap, 'utf8'), new RegExp('^due ' + (NOW + 1200) + '$', 'm'));
});

test('notes 끝날 시각을 못 읽으면 기록 시각이 due — 다음 check 에 work due', async (t) => {
  const f = await fixture(t);
  f.notes('WP-9', '마지막 완료 단계: 백그라운드: x\n끝날 시각: 곧\n');
  await f.record();
  assert.equal((await f.check()).stdout, 'work due');
});

test('record 뒤 6시간이면 work force', async (t) => {
  const f = await fixture(t);
  await f.record();
  assert.equal((await f.check({ GW_WAKE_NOW: String(NOW + 21600) })).stdout, 'work force');
  // 그 직전에는 다음 판정이 force 시각에 맞춰진다.
  assert.equal((await f.check({ GW_WAKE_NOW: String(NOW + 20900) })).stdout, 'none same ' + iso(NOW + 21600));
});

test('플러그인 버전이 다르면 work version', async (t) => {
  const f = await fixture(t);
  await f.record();
  writeFileSync(f.snap, readFileSync(f.snap, 'utf8').replace(/^version .*$/m, 'version 0.0.0-old'));
  assert.equal((await f.check()).stdout, 'work version');
});

test('API 500·JSON 아님·지문 형식 아님은 unknown api (record 는 skipped api)', async (t) => {
  const f = await fixture(t);
  await f.record();
  f.srv.status = 500;
  assert.equal((await f.check()).stdout, 'unknown api');
  f.srv.status = 200;
  f.srv.body = 'not json';
  assert.equal((await f.check()).stdout, 'unknown api');
  f.srv.body = '{"fingerprint":"zz","dueAt":null,"items":[]}';
  assert.equal((await f.check()).stdout, 'unknown api');
  assert.equal((await f.record()).stdout, 'skipped api');
});

test('gw-repo 실패는 unknown repo, origin 없음은 unknown git', async (t) => {
  const f = await fixture(t);
  await f.record();
  assert.equal((await f.check({ FAKE_REPO_FAIL: '1' })).stdout, 'unknown repo');
  git(f.main, 'remote', 'remove', 'origin');
  assert.equal((await f.check()).stdout, 'unknown git');
  assert.equal((await f.record()).stdout, 'skipped git');
});

test('MAIN 이 없으면 unknown git', async (t) => {
  const f = await fixture(t);
  await f.record();
  rmSync(f.main, { recursive: true, force: true });
  assert.equal((await f.check()).stdout, 'unknown git');
});

test('깨진 스냅샷은 unknown broken', async (t) => {
  const f = await fixture(t);
  await f.record();
  writeFileSync(f.snap, 'garbage\n');
  assert.equal((await f.check()).stdout, 'unknown broken');
});

test('AI 폴더 없으면 unknown no-agent-dir, 키 신원 아니면 unknown no-key, record 는 skipped 이고 파일 없음', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.check({ GENIA_WORKS_AGENT_DIR: undefined })).stdout, 'unknown no-agent-dir');
  assert.equal((await f.check({ GENIA_WORKS_AS: undefined })).stdout, 'unknown no-key');
  assert.equal((await f.check({ GENIA_WORKS_AS: 'me' })).stdout, 'unknown no-key');
  assert.equal((await f.record({ GENIA_WORKS_AGENT_DIR: undefined })).stdout, 'skipped no-agent-dir');
  assert.equal((await f.record({ GENIA_WORKS_AS: undefined })).stdout, 'skipped no-key');
  assert.equal(existsSync(f.snap), false);
  assert.equal(f.srv.reqs.length, 0);
});

test('record 중 조회가 실패하면 있던 스냅샷을 지운다', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.record()).stdout, 'recorded');
  assert.equal(existsSync(f.snap), true);
  f.srv.status = 500;
  assert.equal((await f.record()).stdout, 'skipped api');
  assert.equal(existsSync(f.snap), false);
  assert.equal((await f.check({ })).stdout, 'work no-snapshot');
});

test('agent.conf 에 queue 가 있어도 서버 요청 URL 에 queue 가 없고, --queue 는 사용법 오류 2 (WP-2708)', async (t) => {
  const f = await fixture(t);
  // 옛 버전이 저장한 대기열 라벨 — 더는 읽지도 보내지도 않는다.
  writeFileSync(join(f.aidir, 'agent.conf'), 'queue=AI 개발팀\n');
  await f.record();
  assert.ok(f.srv.reqs[0].url.startsWith('/api/v1/agent-runtime/me/wake-snapshot?project=WP'), f.srv.reqs[0].url);
  assert.ok(!f.srv.reqs[0].url.includes('queue'), f.srv.reqs[0].url);
  await f.check();
  assert.ok(!f.srv.reqs[1].url.includes('queue'), f.srv.reqs[1].url);
  // --queue 는 받지 않는다 — 요청도 보내지 않는다.
  const n = f.srv.reqs.length;
  assert.equal((await f.wake(['record', 'WP', '--queue', 'AI 개발팀'])).status, 2);
  assert.equal((await f.wake(['check', 'WP', '--queue', 'AI 개발팀'])).status, 2);
  assert.equal(f.srv.reqs.length, n);
});

test('키(ak_FAKE_WAKE)는 출력·스냅샷 파일에 없고 서버에는 인증 헤더로만 간다', async (t) => {
  const f = await fixture(t);
  const a = await f.record();
  const b = await f.check();
  const c = await f.wake(['clear', 'WP']);
  for (const r of [a, b, c]) {
    assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));
  }
  await f.record();
  assert.ok(!readFileSync(f.snap, 'utf8').includes(KEY));
  assert.equal(f.srv.reqs[0].headers.authorization, 'Bearer ' + KEY);
});

test('clear 는 스냅샷을 지운다; 키 형식·명령이 틀리면 종료 2', async (t) => {
  const f = await fixture(t);
  await f.record();
  assert.equal(existsSync(f.snap), true);
  const c = await f.wake(['clear', 'WP']);
  assert.equal(c.status, 0);
  assert.equal(c.stdout, '');
  assert.equal(existsSync(f.snap), false);
  assert.equal((await f.wake(['clear', 'W P'])).status, 2);
  assert.equal((await f.wake(['check', 'a/b'])).status, 2);
  assert.equal((await f.wake(['bogus', 'WP'])).status, 2);
});

test('gw-repo 가 제한 시간을 넘기면 unknown repo, git 이 멈추면 unknown git — 멈춤이 판정을 막지 않는다', async (t) => {
  const f = await fixture(t);
  await f.record();
  const t0 = Date.now();
  const r = await f.check({ FAKE_REPO_SLEEP: '8', GW_WAKE_LOOKUP_TIMEOUT: '1' });
  assert.equal(r.stdout, 'unknown repo');
  assert.ok(Date.now() - t0 < 6000, '제한 시간 안에 끝나야 한다');
  // 가짜 git — PATH 맨 앞에 두어 ls-remote 가 멈추게 한다.
  const fakeBin = join(f.root, 'fakebin');
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'git'), '#!/bin/sh\nexec sleep 8\n');
  chmodSync(join(fakeBin, 'git'), 0o755);
  const t1 = Date.now();
  const g = await f.check({ PATH: fakeBin + ':' + process.env.PATH, GW_WAKE_LOOKUP_TIMEOUT: '1' });
  assert.equal(g.stdout, 'unknown git');
  assert.ok(Date.now() - t1 < 6000, '제한 시간 안에 끝나야 한다');
});

// WP-2374 — gitlab 기본 제한(18)과 나머지 제한의 합이 loop.js 의 wake-check 제한(45초)보다 작아야 한다. 파일을 읽어 확인한다(느린 시험 아님).
test('gw-wake-check 의 gitlab 기본 제한은 18 이고 제한 합이 loop.js WAKE_CHECK_TIMEOUT_MS 보다 작다', () => {
  const src = readFileSync(join(scripts, 'gw-wake-check'), 'utf8');
  const m = src.match(/^REPO_TIMEOUT_GITLAB=\$\{GW_WAKE_REPO_GITLAB_TIMEOUT:-(\d+)\}/m);
  assert.ok(m, '기본값 줄을 찾아야 한다');
  const gitlab = Number(m[1]);
  assert.equal(gitlab, 18);
  const loop = readFileSync(join(here, '..', 'genia', 'loop.js'), 'utf8');
  const lm = loop.match(/WAKE_CHECK_TIMEOUT_MS = (\d+) \* 1000/);
  assert.ok(lm, 'WAKE_CHECK_TIMEOUT_MS 를 찾아야 한다');
  // 서버 요청 10 + kind 5 + gitlab pr-list + ls-remote 10(풀테스트 판정은 남은 시간만 쓴다).
  assert.ok(10 + 5 + gitlab + 10 < Number(lm[1]), '제한 합이 호출자 제한보다 작아야 한다');
});

// WP-2374 — repo 조회 제한은 종류별: gitlab 은 GW_WAKE_REPO_GITLAB_TIMEOUT(기본 18), 그 밖은 10, 명시 GW_WAKE_LOOKUP_TIMEOUT 이 우선.
test('kind=gitlab 이면 repo 조회 제한이 GW_WAKE_REPO_GITLAB_TIMEOUT — 3초 걸리는 pr-list 가 6초 제한은 통과, 1초 제한은 skipped repo', async (t) => {
  const f = await fixture(t);
  const slow = { FAKE_REPO_KIND: 'gitlab', FAKE_REPO_SLEEP: '3' };
  const ok = await f.record({ ...slow, GW_WAKE_REPO_GITLAB_TIMEOUT: '6' });
  assert.equal(ok.stdout, 'recorded');
  assert.equal(existsSync(f.snap), true);
  const bad = await f.record({ ...slow, GW_WAKE_REPO_GITLAB_TIMEOUT: '1' });
  assert.equal(bad.stdout, 'skipped repo');
});

test('kind=github 이면 GitLab 제한이 적용되지 않고 repo 조회 제한은 10초', async (t) => {
  const f = await fixture(t);
  const t0 = Date.now();
  const r = await f.record({ FAKE_REPO_KIND: 'github', FAKE_REPO_SLEEP: '13', GW_WAKE_REPO_GITLAB_TIMEOUT: '100' });
  assert.equal(r.stdout, 'skipped repo');
  const took = Date.now() - t0;
  assert.ok(took >= 9000 && took < 12500, '10초 제한에서 끊겨야 한다: ' + took);
});

test('GW_WAKE_LOOKUP_TIMEOUT 이 있으면 kind=gitlab 이어도 그 제한이 우선', async (t) => {
  const f = await fixture(t);
  const r = await f.record({ FAKE_REPO_KIND: 'gitlab', FAKE_REPO_SLEEP: '3', GW_WAKE_REPO_GITLAB_TIMEOUT: '6', GW_WAKE_LOOKUP_TIMEOUT: '1' });
  assert.equal(r.stdout, 'skipped repo');
});

test('gw-repo pr-list 가 빈 출력이면 unknown repo', async (t) => {
  const f = await fixture(t);
  await f.record();
  writeFileSync(f.prs, '');
  assert.equal((await f.check()).stdout, 'unknown repo');
});

test('상태 폴더를 못 만들면 record 는 skipped state', async (t) => {
  const f = await fixture(t);
  writeFileSync(join(f.aidir, 'state'), 'file, not dir');
  assert.equal((await f.record()).stdout, 'skipped state');
});

test('record --pending 은 .pending 만 쓰고 본 스냅샷은 없다', async (t) => {
  const f = await fixture(t);
  const r = await f.wake(['record', 'WP', '--pending']);
  assert.equal(r.stdout, 'recorded pending');
  assert.equal(existsSync(f.snap), false);
  assert.equal(existsSync(f.snap + '.pending'), true);
});

test('pending 뒤 서버 지문이 바뀌어도 record 는 pending 을 옮겨, 다음 check 는 work changed', async (t) => {
  const f = await fixture(t);
  await f.wake(['record', 'WP', '--pending']);
  f.srv.set(FP_B);
  assert.equal((await f.record()).stdout, 'recorded from-pending');
  assert.equal(existsSync(f.snap + '.pending'), false);
  assert.equal((await f.check()).stdout, 'work changed');
});

test('45분 넘은 pending 은 버리고 지금 지문으로 record', async (t) => {
  const f = await fixture(t);
  await f.wake(['record', 'WP', '--pending'], { GW_WAKE_NOW: String(NOW - 2701) });
  f.srv.set(FP_B);
  assert.equal((await f.record()).stdout, 'recorded');
  assert.equal(existsSync(f.snap + '.pending'), false);
  assert.match((await f.check()).stdout, /^none same /);
});

test('clear 는 pending·wake-next 도 지운다', async (t) => {
  const f = await fixture(t);
  await f.record();
  await f.wake(['record', 'WP', '--pending']);
  const next = join(f.aidir, 'state', 'wake-next-WP');
  writeFileSync(next, 'x');
  await f.wake(['clear', 'WP']);
  assert.equal(existsSync(f.snap), false);
  assert.equal(existsSync(f.snap + '.pending'), false);
  assert.equal(existsSync(next), false);
});

test('record --pending 중 조회 실패면 pending 만 지우고 본 스냅샷은 둔다', async (t) => {
  const f = await fixture(t);
  await f.record();
  await f.wake(['record', 'WP', '--pending']);
  const r = await f.wake(['record', 'WP', '--pending'], { FAKE_REPO_FAIL: '1' });
  assert.equal(r.stdout, 'skipped repo');
  assert.equal(existsSync(f.snap), true);
  assert.equal(existsSync(f.snap + '.pending'), false);
});

test('--pending 은 record 에만 허용한다', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.wake(['check', 'WP', '--pending'])).status, 2);
  assert.equal((await f.wake(['clear', 'WP', '--pending'])).status, 2);
});
