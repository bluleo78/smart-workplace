// gw-fulltest-need·gw-status 풀테스트 필요 알림 테스트(WP-3145) — 실제 git 저장소와 로컬 bare origin 을 임시 폴더에 만들어 본다(네트워크 없음).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'scripts');
const made = [];
const home = mkdtempSync(join(tmpdir(), 'gw-fn-home-'));
made.push(home);
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
});

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, ...GIT_ENV } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** bare origin 을 가진 MAIN — 통합 브랜치(main)에 커밋 하나를 푸시해 둔다. reviewer 면 검토자 표식(notes/green.md)을 둔다. */
function makeMain({ reviewer = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gw-fn-'));
  made.push(root);
  const origin = join(root, 'origin.git');
  const main = join(root, 'main');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main', main);
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(main, 'push', '-q', 'origin', 'main');
  if (reviewer) {
    mkdirSync(join(main, '.work-loop', 'state', 'notes'), { recursive: true });
    writeFileSync(join(main, '.work-loop', 'state', 'notes', 'green.md'), 'x\n');
  }
  mkdirSync(join(main, '.work-loop', 'state', 'jobs'), { recursive: true });
  return { root, origin, main };
}
const need = (main, env = {}) =>
  spawnSync(join(scripts, 'gw-fulltest-need'), [main], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, ...env } });
const job = (args) => spawnSync(join(scripts, 'bg-job'), args, { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });

test('gw-fulltest-need: green 이 없으면 none no-green, green 이 HEAD 와 같으면 none same, 뒤처지면 need behind', () => {
  const { main } = makeMain();
  let r = need(main);
  assert.deepEqual([r.status, r.stdout], [0, 'none no-green\n']);
  git(main, 'push', '-q', 'origin', 'main:refs/heads/green');
  r = need(main);
  assert.deepEqual([r.status, r.stdout], [0, 'none same\n']);
  git(main, 'commit', '-q', '--allow-empty', '-m', 'two');
  git(main, 'push', '-q', 'origin', 'main');
  r = need(main);
  assert.deepEqual([r.status, r.stdout], [0, 'need behind\n']);
});

test('gw-fulltest-need: 검토자 표식이 없으면 git 을 부르지 않고 none not-reviewer (origin 이 깨져 있어도)', () => {
  const { main, origin } = makeMain({ reviewer: false });
  rmSync(origin, { recursive: true, force: true });
  const r = need(main);
  assert.deepEqual([r.status, r.stdout], [0, 'none not-reviewer\n']);
  assert.deepEqual(need(join(main, 'nope')).stdout, 'none not-reviewer\n');
});

test('gw-fulltest-need: 조회 실패(origin 없음)면 none fail 이고 종료 0', () => {
  const { main, origin } = makeMain();
  rmSync(origin, { recursive: true, force: true });
  const r = need(main, { GW_FULLTEST_NEED_TIMEOUT: '5' });
  assert.deepEqual([r.status, r.stdout], [0, 'none fail\n']);
});

test('gw-fulltest-need: 풀테스트가 running 이면 none running, 끝났으면 need result-passed·result-failed', () => {
  const { main } = makeMain();
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    assert.equal(need(main).stdout, 'none running\n');
  } finally {
    job(['stop', main, 'green']);
  }
  for (const [cmd, want] of [[['true'], 'need result-passed\n'], [['false'], 'need result-failed\n']]) {
    const m = makeMain().main;
    assert.equal(job(['start', m, 'green', m, '--', ...cmd]).status, 0);
    let out = '';
    for (let i = 0; i < 100; i++) {
      out = need(m).stdout;
      if (out !== 'none running\n') break;
      spawnSync('sleep', ['0.1']);
    }
    assert.equal(out, want);
  }
});

// ---------------------------------------------------------------- gw-status 통합

async function fakeStatusServer(desired = 'RUN') {
  const server = createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(`{"desired":"${desired}"}`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, close: () => server.close() };
}
function status(args, env) {
  return new Promise((resolve) => {
    const c = spawn(join(scripts, 'gw-status'), args, { env: { PATH: process.env.PATH, HOME: home, ...env } });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}
spawnSync(join(scripts, 'gw-keys'), ['add', 'ai-dev'], { input: 'ak_FAKE_DEV\n', env: { PATH: process.env.PATH, HOME: home } });

test('gw-status: IDLE 에서 풀테스트가 필요하면 표준 오류에 알리고 표준 출력은 RUN 한 줄·종료 0', async () => {
  const { main } = makeMain();
  const srv = await fakeStatusServer('RUN');
  const env = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_API_URL: srv.url, GENIA_AGENT_GENERATION: '7', GW_STATUS_MAIN: main };
  try {
    git(main, 'push', '-q', 'origin', 'main:refs/heads/green');
    let r = await status(['IDLE'], env);
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.doesNotMatch(r.stderr, /풀테스트 필요/);
    git(main, 'commit', '-q', '--allow-empty', '-m', 'two');
    git(main, 'push', '-q', 'origin', 'main');
    r = await status(['IDLE'], env);
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.match(r.stderr, /gw-status: 풀테스트 필요\(behind\) — 검토자\(lead 역할\)면 fulltest-green\.md 를 읽고 띄운다/);
    // WORKING 보고에는 판정하지 않는다.
    r = await status(['WORKING', 'WP-3'], env);
    assert.doesNotMatch(r.stderr, /풀테스트 필요/);
  } finally {
    srv.close();
  }
});

test('gw-status: 개발자 MAIN(표식 없음)은 알리지 않고, DRAIN 이나 풀테스트가 도는 중(WORKING 변환)에도 알리지 않는다', async () => {
  const dev = makeMain({ reviewer: false }).main;
  git(dev, 'commit', '-q', '--allow-empty', '-m', 'two');
  const base = { GENIA_WORKS_AS: 'ai-dev', GENIA_AGENT_GENERATION: '7' };
  const srv = await fakeStatusServer('RUN');
  try {
    const r = await status(['IDLE'], { ...base, GENIA_WORKS_API_URL: srv.url, GW_STATUS_MAIN: dev });
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.doesNotMatch(r.stderr, /풀테스트 필요/);
  } finally {
    srv.close();
  }
  const { main } = makeMain();
  const srvD = await fakeStatusServer('DRAIN');
  try {
    const r = await status(['IDLE'], { ...base, GENIA_WORKS_API_URL: srvD.url, GW_STATUS_MAIN: main });
    assert.deepEqual([r.status, r.stdout], [0, 'DRAIN\n']);
    assert.doesNotMatch(r.stderr, /풀테스트 필요/);
  } finally {
    srvD.close();
  }
  const srvW = await fakeStatusServer('RUN');
  try {
    assert.equal(job(['start', main, 'green', main, '--', 'sleep', '30']).status, 0);
    const r = await status(['IDLE'], { ...base, GENIA_WORKS_API_URL: srvW.url, GW_STATUS_MAIN: main });
    assert.deepEqual([r.status, r.stdout], [0, 'RUN\n']);
    assert.match(r.stderr, /풀테스트가 도는 중/);
    assert.doesNotMatch(r.stderr, /풀테스트 필요/);
  } finally {
    job(['stop', main, 'green']);
    srvW.close();
  }
});
