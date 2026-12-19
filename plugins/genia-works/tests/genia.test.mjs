// genia 확장의 순수 함수·반복 상태 기계 테스트(WP-1294) — genia 없이 node --test 로 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  LoopDriver,
  parseNextCheck,
  clampDelay,
  classifyEventLine,
  eventsCommand,
  projectKeyOf,
  toolBlockReason,
  mcpConfig,
  tenantHeader,
  watchEvents,
  startTurnHeartbeat,
  EVENTS_RESTART_MS,
  GENIA_KEY_PATH_DENY,
  RUNNER_KEY_PATH_DENY,
  GENIA_HEADER_SCRIPT_DENY,
  DEFAULT_DELAY_MS,
  MIN_DELAY_MS,
  MAX_DELAY_MS,
  CHECK_STOP_TIMEOUT_MS,
  noneBackoffDelay,
  checkStop,
  noneDecisionMessage,
  wakeCheck,
  wakeCheckMessage,
  workLoopPrompt,
  mainDirOf,
  driverMainDir,
  homeRoots,
  touchesHomeRoot,
} from '../genia/loop.js'
import { sameProcessStart } from '../genia/external-driver.mjs'
import { TurnWatch, descendantPids, turnLimitsFromEnv, cutNotice, TURN_MAX_MS, TURN_REPEAT_MAX, TURN_INVALID_MAX, TURN_KILL_GRACE_MS, WAIT_REPEAT_FACTOR } from '../genia/turn-watch.js'

const NOW = Date.parse('2026-11-03T10:00:00Z')

test('parseNextCheck: 마지막 GW-NEXT-CHECK 줄의 시각까지(60초~1시간으로 자름), none 은 멈춤, 없으면 기본 20분', () => {
  assert.deepEqual(parseNextCheck('일을 마쳤다\nGW-NEXT-CHECK 2026-11-03T10:25:00Z', NOW), { kind: 'at', delayMs: 25 * 60 * 1000 })
  // 여러 번이면 마지막 것.
  assert.deepEqual(parseNextCheck('GW-NEXT-CHECK 2026-11-03T10:05:00Z\n…\nGW-NEXT-CHECK 2026-11-03T10:02:00Z', NOW).delayMs, 2 * 60 * 1000)
  // 백틱으로 감싸 써도 읽는다.
  assert.equal(parseNextCheck('`GW-NEXT-CHECK 2026-11-03T10:30:00+09:00`', NOW).kind, 'at')
  assert.deepEqual(parseNextCheck('GW-NEXT-CHECK none', NOW), { kind: 'none' })
  assert.deepEqual(parseNextCheck('끝', NOW), { kind: 'missing', delayMs: DEFAULT_DELAY_MS })
  assert.deepEqual(parseNextCheck('GW-NEXT-CHECK 내일', NOW), { kind: 'missing', delayMs: DEFAULT_DELAY_MS })
  // 지난 시각·너무 먼 시각은 자른다.
  assert.equal(parseNextCheck('GW-NEXT-CHECK 2026-11-03T09:00:00Z', NOW).delayMs, MIN_DELAY_MS)
  assert.equal(parseNextCheck('GW-NEXT-CHECK 2026-11-04T10:00:00Z', NOW).delayMs, MAX_DELAY_MS)
  // 줄 가운데 나온 것(설명 문장)은 줄로 보지 않는다.
  assert.equal(parseNextCheck('마지막 줄에 GW-NEXT-CHECK 2026-11-03T10:25:00Z 를 쓴다', NOW).kind, 'missing')
  assert.equal(clampDelay(5), MIN_DELAY_MS)
})

/** 가짜 genia — 부른 인자·걸린 타이머를 기록하고, 타이머는 손으로 돌린다. */
function harness() {
  const runs = []
  const timers = new Map()
  let seq = 0
  const d = new LoopDriver({
    run: (args) => runs.push(args),
    setTimer: (fn, ms) => {
      const h = ++seq
      timers.set(h, { fn, ms })
      return h
    },
    clearTimer: (h) => timers.delete(h),
    now: () => NOW,
  })
  const fire = () => {
    const [h, t] = [...timers.entries()][0]
    timers.delete(h)
    t.fn()
  }
  return { d, runs, timers, fire }
}

test('LoopDriver: 시작하면 바로 한 번 부르고, 끝나면 GW-NEXT-CHECK 로 다음 확인을 잡아 그때 다시 부른다', () => {
  const { d, runs, timers, fire } = harness()
  d.start('WP --queue "AI 개발팀"')
  assert.deepEqual(runs, ['WP --queue "AI 개발팀"'])
  assert.deepEqual(d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z'), { action: 'timer', delayMs: 20 * 60 * 1000 })
  assert.equal(timers.size, 1)
  fire()
  assert.equal(runs.length, 2)
})

test('LoopDriver: 일하는 중 온 깨움은 모았다가 끝나면 한 번만 바로 부르고, 쉬는 중 깨움은 타이머를 지우고 바로 부른다', () => {
  const { d, runs, timers } = harness()
  d.start('WP')
  d.wake()
  d.wake()
  assert.equal(runs.length, 1) // 하던 일을 끊지 않는다
  assert.deepEqual(d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z'), { action: 'wake' })
  assert.equal(runs.length, 2)
  assert.equal(timers.size, 0)
  d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z')
  assert.equal(timers.size, 1)
  d.wake()
  assert.equal(runs.length, 3)
  assert.equal(timers.size, 0) // 잡아 둔 확인은 지운다(겹쳐 부르지 않게)
})

test('LoopDriver: 타이머가 울릴 때 사람이 넣은 일이 돌고 있으면 겹쳐 부르지 않고 끝난 뒤 부른다', () => {
  const { d, runs, fire } = harness()
  d.start('WP')
  d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z')
  d.busy() // 사람이 칸에 직접 입력
  fire()
  assert.equal(runs.length, 1)
  assert.equal(d.settled('').action, 'wake')
  assert.equal(runs.length, 2)
})

test('LoopDriver: GW-NEXT-CHECK none 이면 멈추고 그 뒤 깨움도 무시한다, 다시 start 하면 이어 간다', () => {
  const { d, runs, timers } = harness()
  d.start('WP')
  assert.deepEqual(d.settled('GW-NEXT-CHECK none'), { action: 'none' })
  d.wake()
  assert.equal(runs.length, 1)
  assert.equal(timers.size, 0)
  d.start('WP')
  assert.equal(runs.length, 2)
})

test('LoopDriver: none 으로 멈춘 뒤 사람이 칸에 입력해 끝나도(줄 없음) 타이머를 걸지 않고 다시 부르지 않는다', () => {
  const { d, runs, timers } = harness()
  d.start('WP')
  d.settled('GW-NEXT-CHECK none')
  d.busy() // 사람이 칸에 직접 입력
  assert.deepEqual(d.settled('사람에게 한 답'), { action: 'idle' })
  assert.deepEqual([runs.length, timers.size], [1, 0])
  d.start('WP') // /gw-loop 를 다시 부를 때만 재개
  assert.equal(runs.length, 2)
})

test('LoopDriver: 지우지 못한 타이머가 멈춘 뒤 울려도 부르지 않는다', () => {
  const { d, runs, timers } = harness()
  d.start('WP')
  d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z')
  // 걸린 타이머의 콜백을 미리 잡아 둔다 — stop 이 지워도 이미 울리기 시작한 타이머(지우지 못한 것)를 흉내 낸다.
  const [[, t]] = [...timers]
  d.stop()
  t.fn()
  assert.equal(runs.length, 1)
  // none 으로 멈춘 경우도 같다.
  const h = harness()
  h.d.start('WP')
  h.d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z')
  const [[, t2]] = [...h.timers]
  h.d.busy()
  assert.deepEqual(h.d.settled('GW-NEXT-CHECK none'), { action: 'none' })
  t2.fn()
  assert.equal(h.runs.length, 1)
})

test('LoopDriver: 반복 중이 아니면 끝나도 아무것도 잡지 않는다(사람이 쓰는 genia 세션)', () => {
  const { d, runs, timers } = harness()
  d.busy()
  assert.deepEqual(d.settled('GW-NEXT-CHECK 2026-11-03T10:20:00Z'), { action: 'idle' })
  d.wake()
  assert.deepEqual([runs.length, timers.size], [0, 0])
})

test('알림 감시: start-agent 칸은 agent-events tail, 직접 띄운 세션은 gw-events, 줄은 wake·fatal·나머지로 나눈다', () => {
  assert.deepEqual(eventsCommand({ scriptsDir: '/p/scripts', agentDir: '/h/kodi', projectKey: 'WP' }), ['/p/scripts/agent-events', 'tail', '/h/kodi', 'WP'])
  assert.deepEqual(eventsCommand({ scriptsDir: '/p/scripts', projectKey: 'WP' }), ['/p/scripts/gw-events', 'WP'])
  assert.equal(classifyEventLine('wake WP-12 comment'), 'wake')
  assert.equal(classifyEventLine('wake - reconnect'), 'wake')
  assert.equal(classifyEventLine('gw-events: 인증 실패(HTTP 401) — 키를 확인하세요. 주기 확인만 합니다'), 'fatal')
  assert.equal(classifyEventLine('open WP started'), 'ignore')
  assert.equal(projectKeyOf('WP --queue "AI 개발팀"'), 'WP')
  assert.equal(projectKeyOf('  '), undefined)
  assert.equal(projectKeyOf('../x'), undefined)
})

/** 가짜 알림 감시 — spawn 한 자식(stdout 은 PassThrough)·kill·타이머를 기록한다. 진짜 프로세스·30초 기다림 없이 돈다. */
function eventsHarness(opts = {}) {
  const spawned = []
  const kills = []
  const timers = new Map()
  let seq = 0
  let pid = 1000
  const wakes = []
  const fatals = []
  const w = watchEvents({
    scriptsDir: '/p/scripts',
    projectKey: 'WP',
    onWake: (l) => wakes.push(l),
    onFatal: (l) => fatals.push(l),
    spawn: (cmd, args, options) => {
      const c = new EventEmitter()
      c.stdout = new PassThrough()
      c.pid = ++pid
      spawned.push({ cmd, args, options, child: c })
      return c
    },
    kill: (p, sig) => kills.push([p, sig]),
    setTimer: (fn, ms) => {
      const h = ++seq
      timers.set(h, { fn, ms })
      return h
    },
    clearTimer: (h) => timers.delete(h),
    ...opts,
  })
  const fire = () => {
    const [h, t] = [...timers.entries()][0]
    timers.delete(h)
    t.fn()
  }
  return { w, spawned, kills, timers, wakes, fatals, fire }
}

// readline 의 line 은 다음 차례에 나온다 — 단언 전에 한 번 기다린다.
const tick = () => new Promise((r) => setImmediate(r))

test('watchEvents: 자기 그룹(detached)으로 띄워 wake 줄은 onWake, 나머지 줄은 버리고, 끝나면 30초 뒤 다시 띄운다', async () => {
  const { w, spawned, timers, wakes, fatals, fire } = eventsHarness()
  assert.equal(spawned.length, 1)
  assert.deepEqual([spawned[0].cmd, spawned[0].args], ['/p/scripts/gw-events', ['WP']])
  assert.equal(spawned[0].options.detached, true)
  assert.equal(w.running, true)
  spawned[0].child.stdout.write('open WP started\nwake WP-12 comment\n')
  await tick()
  assert.deepEqual([wakes, fatals], [['wake WP-12 comment'], []])
  spawned[0].child.emit('exit', 1)
  assert.equal(w.running, false)
  assert.deepEqual([...timers.values()].map((t) => t.ms), [EVENTS_RESTART_MS])
  fire()
  assert.equal(spawned.length, 2)
  assert.equal(w.running, true)
})

test('watchEvents: fatal 줄(gw-events: …)이면 onFatal 뒤 끝나도 다시 띄우지 않는다', async () => {
  const { w, spawned, timers, fatals } = eventsHarness()
  spawned[0].child.stdout.write('gw-events: 인증 실패(HTTP 401)\n')
  await tick()
  assert.deepEqual(fatals, ['gw-events: 인증 실패(HTTP 401)'])
  spawned[0].child.emit('exit', 1)
  assert.deepEqual([timers.size, spawned.length, w.running], [0, 1, false])
})

test('watchEvents: stop 은 감시 그룹째(-pid) 끝내고 재시작 대기도 지운다, shouldRestart 가 거짓이면 다시 띄우지 않는다', () => {
  const a = eventsHarness()
  const pid = a.spawned[0].child.pid
  a.w.stop()
  assert.deepEqual(a.kills, [[-pid, 'SIGTERM']])
  a.spawned[0].child.emit('exit', null) // 끝낸 뒤 오는 exit 는 재시작을 걸지 않는다
  assert.deepEqual([a.timers.size, a.w.running], [0, false])

  const b = eventsHarness()
  b.spawned[0].child.emit('exit', 0)
  assert.equal(b.timers.size, 1)
  b.w.stop() // 재시작 대기 중 stop — 타이머를 지우고, 떠 있는 자식이 없어 kill 하지 않는다
  assert.deepEqual([b.timers.size, b.kills.length], [0, 0])

  const c = eventsHarness({ shouldRestart: () => false })
  c.spawned[0].child.emit('exit', 0)
  assert.deepEqual([c.timers.size, c.spawned.length], [0, 1])
})

test('tenantHeader: 숫자 워크스페이스만 X-On-Behalf-Of-Tenant 로, 그 밖에는 빈 객체', () => {
  assert.deepEqual(tenantHeader('7'), { 'X-On-Behalf-Of-Tenant': '7' })
  assert.deepEqual(tenantHeader('7; x'), {})
  assert.deepEqual(tenantHeader(''), {})
  assert.deepEqual(tenantHeader(undefined), {})
})

test('toolBlockReason: 키 저장소 경로·헤더 스크립트 실행은 bash·read·write·codemode 모두 막고, 평범한 호출은 둔다', () => {
  const home = '/Users/x/.genia-works/keys/kodi'
  assert.equal(toolBlockReason('bash', { command: `cat ${home}` }), GENIA_KEY_PATH_DENY)
  assert.equal(toolBlockReason('read', { path: home }), GENIA_KEY_PATH_DENY)
  assert.equal(toolBlockReason('write', { path: '/Users/x/.genia-works/sessions/1' , content: 'x' }), GENIA_KEY_PATH_DENY)
  assert.equal(toolBlockReason('codemode', { code: `await fs.readFile("${home}")` }), GENIA_KEY_PATH_DENY)
  assert.equal(toolBlockReason('bash', { command: '/p/scripts/gw-headers --authorization' }), GENIA_HEADER_SCRIPT_DENY)
  assert.equal(toolBlockReason('codemode', { code: 'await exec("/p/scripts/gw-headers")' }), GENIA_HEADER_SCRIPT_DENY)
  assert.equal(toolBlockReason('bash', { command: 'git status' }), undefined)
  // 쓰는 내용에 경로가 언급된 것은 막지 않는다(문서 작성 등).
  assert.equal(toolBlockReason('write', { path: '/r/README.md', content: '키는 ~/.genia-works 에 둔다' }), undefined)
  assert.ok(GENIA_HEADER_SCRIPT_DENY.includes('/gw-as'))
})

test('mcpConfig: AI 신원이면 헤더 스크립트 명령으로 키를 읽고, 내 토큰이면 받아 둔 값, 워크스페이스는 숫자일 때만, User-Agent 는 genia', () => {
  const ai = mcpConfig({ url: 'https://w/mcp', scriptsDir: "/a b/it's/scripts", aiIdentity: 'kodi', myToken: undefined, tenant: '7', version: '0.1.34' })
  assert.equal(ai.headers.Authorization, `!'/a b/it'\\''s/scripts/gw-headers' --authorization`)
  assert.equal(ai.headers['X-On-Behalf-Of-Tenant'], '7')
  assert.equal(ai.headers['User-Agent'], 'genia/0.1.34')
  const me = mcpConfig({ url: 'https://w/mcp', scriptsDir: '/s', aiIdentity: '', myToken: 'swp_x', tenant: '7; rm', version: '1' })
  assert.equal(me.headers.Authorization, 'Bearer swp_x')
  assert.equal(me.headers['X-On-Behalf-Of-Tenant'], undefined)
  assert.equal(mcpConfig({ url: 'u', scriptsDir: '/s', aiIdentity: '' }).headers.Authorization, 'Bearer invalid')
})

test('genia 패키지 목록: 확장과 스킬을 이 플러그인 폴더에서 그대로 가리킨다(스킬 사본 없음)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(pkg.pi, { extensions: ['./genia/index.ts'], skills: ['./skills'] })
  assert.equal(pkg.dependencies, undefined) // genia 가 주는 모듈은 묶지 않는다
})

test('conflictingMcpEntry: 손으로 적은 genia-works(이름의 - · _ 차이 포함) 항목을 찾고, 깨진 JSON 은 없는 것으로 본다', async () => {
  const { conflictingMcpEntry } = await import('../genia/loop.js')
  assert.equal(conflictingMcpEntry('{"mcpServers":{"genia-works":{"url":"x"}}}'), 'genia-works')
  assert.equal(conflictingMcpEntry('{"mcpServers":{"Genia_Works":{"url":"x"}}}'), 'Genia_Works')
  assert.equal(conflictingMcpEntry('{"mcpServers":{"github":{}}}'), undefined)
  assert.equal(conflictingMcpEntry('{'), undefined)
})

/** none 확인(WP-1425)용 가짜 genia — checkStop 결과를 손으로 정하고(resolve·reject), onDecision 을 기록한다. */
function checkHarness() {
  const runs = []
  const timers = new Map()
  const decisions = []
  const checks = []
  let seq = 0
  const d = new LoopDriver({
    run: (args) => runs.push(args),
    setTimer: (fn, ms) => {
      const h = ++seq
      timers.set(h, { fn, ms })
      return h
    },
    clearTimer: (h) => timers.delete(h),
    now: () => NOW,
    checkStop: (input) =>
      new Promise((resolve, reject) => {
        checks.push({ resolve, reject, input })
      }),
    onDecision: (x) => decisions.push(x),
  })
  // 확인을 시작해 결정 Promise 를 돌려준다 — 결과는 checks.at(-1) 로 정한다.
  const settleNone = () => {
    const r = d.settled('끝\nGW-NEXT-CHECK none')
    assert.equal(r.action, 'checking')
    return r.done
  }
  // checkStop 은 다음 마이크로태스크에서 불린다 — 결과를 정하기 전에 한 번 기다린다.
  const tick = () => new Promise((r) => setImmediate(r))
  // 걸린 타이머 하나를 울린다(다음 확인 타이머).
  const fire = () => {
    const [h, t] = [...timers.entries()][0]
    timers.delete(h)
    t.fn()
  }
  return { d, runs, timers, decisions, checks, settleNone, tick, fire }
}

test('LoopDriver none 확인: 상태가 RUN 이면 멈추지 않고 기본 20분 타이머, 그 뒤 깨움도 바로 부른다(WP-1425)', async () => {
  const { d, runs, timers, decisions, checks, settleNone, tick } = checkHarness()
  d.start('WP')
  const done = settleNone()
  await tick()
  assert.equal(timers.size, 0) // 확인 중엔 타이머가 없다(시간 제한은 checkStop 이 진다)
  // 계속 돌 때 잡을 시각을 넘겨 상태 보고가 서버의 다음 확인 시각을 지우지 않게 한다.
  assert.deepEqual(checks[0].input, { nextCheckAt: new Date(NOW + DEFAULT_DELAY_MS).toISOString() })
  checks[0].resolve({ stop: false, reason: 'RUN' })
  const decision = await done
  assert.deepEqual(decision, { stop: false, reason: 'RUN', action: 'timer', delayMs: DEFAULT_DELAY_MS })
  assert.deepEqual(decisions, [decision])
  assert.deepEqual([...timers.values()].map((t) => t.ms), [DEFAULT_DELAY_MS])
  assert.equal(noneDecisionMessage(decision), 'GW-NEXT-CHECK none 이지만 상태가 RUN 이라 20분 뒤 다시 봅니다')
  d.wake()
  assert.equal(runs.length, 2)
  assert.equal(timers.size, 0)
})

test('LoopDriver none 확인: DRAIN·RESTART·신원 아님이면 멈추고 타이머 없이 깨움도 무시한다', async () => {
  for (const reason of ['DRAIN', 'RESTART', 'identity']) {
    const { d, runs, timers, checks, settleNone, tick } = checkHarness()
    d.start('WP')
    const done = settleNone()
    await tick()
    checks[0].resolve({ stop: true, reason })
    assert.deepEqual(await done, { stop: true, reason, action: 'none' })
    assert.equal(timers.size, 0)
    d.wake()
    assert.equal(runs.length, 1)
  }
  assert.ok(noneDecisionMessage({ stop: true, reason: 'DRAIN', action: 'none' }).includes('다음 확인을 잡지 않습니다'))
  assert.ok(noneDecisionMessage({ stop: true, reason: 'identity', action: 'none' }).includes('AI 키 신원이 아님'))
})

test('LoopDriver none 확인: checkStop 이 실패(reject)하면 멈추지 않는다', async () => {
  const a = checkHarness()
  a.d.start('WP')
  const done = a.settleNone()
  await a.tick()
  a.checks[0].reject(new Error('x'))
  assert.deepEqual(await done, { stop: false, reason: 'error', action: 'timer', delayMs: DEFAULT_DELAY_MS })
  assert.ok(noneDecisionMessage(await done).includes('상태를 확인하지 못해 20분 뒤'))
  assert.ok(noneDecisionMessage({ stop: false, reason: 'timeout', action: 'timer', delayMs: DEFAULT_DELAY_MS }).includes('상태를 확인하지 못해'))
})

test('LoopDriver none 확인: 쉬는 중 확인 중에 온 깨움은 확인을 버리고 바로 부르며, 늦게 온 결과는 버린다', async () => {
  const a = checkHarness()
  a.d.start('WP')
  const done = a.settleNone()
  a.d.wake()
  assert.equal(a.runs.length, 2) // 진짜 알림 — 확인을 기다리지 않는다
  assert.equal(a.timers.size, 0)
  await a.tick()
  a.checks[0].resolve({ stop: true, reason: 'DRAIN' })
  assert.equal(await done, undefined)
  assert.equal(a.decisions.length, 0)
  assert.equal(a.d.args, 'WP') // 늦은 DRAIN 으로 멈추지 않는다
})

test('LoopDriver none 확인: 잘못 쓴 none 이 연달아 오면 간격을 20→40→60분으로 늘리고, none 이 아닌 답·start 에서 되돌린다', async () => {
  assert.deepEqual([0, 1, 2, 3].map(noneBackoffDelay), [DEFAULT_DELAY_MS, 2 * DEFAULT_DELAY_MS, MAX_DELAY_MS, MAX_DELAY_MS])
  const { d, timers, checks, settleNone, tick, fire } = checkHarness()
  const round = async () => {
    const done = settleNone()
    await tick()
    checks.at(-1).resolve({ stop: false, reason: 'RUN' })
    return done
  }
  d.start('WP')
  const delays = []
  for (let i = 0; i < 3; i++) {
    const r = await round()
    delays.push(r.delayMs)
    assert.deepEqual([...timers.values()].map((t) => t.ms), [r.delayMs])
    fire()
  }
  assert.deepEqual(delays, [20, 40, 60].map((m) => m * 60 * 1000))
  assert.equal(noneDecisionMessage({ stop: false, reason: 'RUN', action: 'timer', delayMs: delays[1] }), 'GW-NEXT-CHECK none 이지만 상태가 RUN 이라 40분 뒤 다시 봅니다')
  assert.equal(checks.at(-1).input.nextCheckAt, new Date(NOW + MAX_DELAY_MS).toISOString())
  // none 이 아닌 답이면 되돌린다.
  d.settled('끝')
  fire()
  assert.equal((await round()).delayMs, DEFAULT_DELAY_MS)
  fire()
  assert.equal((await round()).delayMs, 2 * DEFAULT_DELAY_MS)
  // start 도 되돌린다.
  d.start('WP')
  assert.equal((await round()).delayMs, DEFAULT_DELAY_MS)
})

test('LoopDriver none 확인: 확인 중 stop() 이면 결정이 와도 다시 돌지 않고, start() 면 새로 부른 뒤 늦은 결정은 버린다', async () => {
  const a = checkHarness()
  a.d.start('WP')
  const done = a.settleNone()
  a.d.stop()
  await a.tick()
  a.checks[0].resolve({ stop: false, reason: 'RUN' })
  assert.equal(await done, undefined)
  assert.deepEqual([a.runs.length, a.timers.size, a.decisions.length], [1, 0, 0])
  a.d.wake()
  assert.equal(a.runs.length, 1)
  const b = checkHarness()
  b.d.start('WP')
  const done2 = b.settleNone()
  b.d.start('WP')
  assert.equal(b.runs.length, 2)
  await b.tick()
  b.checks[0].resolve({ stop: true, reason: 'DRAIN' })
  assert.equal(await done2, undefined)
  assert.equal(b.d.args, 'WP') // 늦은 DRAIN 으로 새 반복을 멈추지 않는다
  assert.equal(b.timers.size, 0)
})

test('LoopDriver none 확인: 확인 중 사람이 넣은 일이 돌면 RUN 결정은 아무것도 잡지 않고, 그 일이 끝날 때 잡는다', async () => {
  const { d, runs, timers, checks, settleNone, tick } = checkHarness()
  d.start('WP')
  const done = settleNone()
  d.busy()
  await tick()
  checks[0].resolve({ stop: false, reason: 'RUN' })
  assert.equal((await done).action, 'busy')
  assert.deepEqual([runs.length, timers.size], [1, 0])
  assert.deepEqual(d.settled('사람에게 한 답'), { action: 'timer', delayMs: DEFAULT_DELAY_MS })
  // 확인 중 settled 가 다시 오면(사람 입력이 먼저 끝남) 앞선 확인은 버린다.
  const h = checkHarness()
  h.d.start('WP')
  const done2 = h.settleNone()
  h.d.busy()
  h.d.settled('사람에게 한 답')
  await h.tick()
  h.checks[0].resolve({ stop: true, reason: 'DRAIN' })
  assert.equal(await done2, undefined)
  assert.equal(h.d.args, 'WP')
})

test('LoopDriver: checkStop 이 없으면 none 은 예전처럼 바로 멈춘다', () => {
  const { d, runs, timers } = harness()
  d.start('WP')
  assert.deepEqual(d.settled('GW-NEXT-CHECK none'), { action: 'none' })
  d.wake()
  assert.deepEqual([runs.length, timers.size], [1, 0])
})

test('checkStop: 신원 실패는 identity 로 멈춤, gw-status 의 DRAIN·RESTART 는 멈춤, RUN·실행 실패·시간 초과는 계속', async () => {
  const fake = (identityCode, status) => {
    const calls = []
    const exec = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      if (cmd === 'sh') return { code: identityCode, stdout: '' }
      if (status instanceof Error) throw status
      return status
    }
    return { exec, calls }
  }
  const run = async (identityCode, status, extra = {}) => {
    const f = fake(identityCode, status)
    return { r: await checkStop({ scriptsDir: '/p/scripts', exec: f.exec, ...extra }), calls: f.calls }
  }
  const id = await run(1, { code: 0, stdout: 'RUN\n' })
  assert.deepEqual(id.r, { stop: true, reason: 'identity' })
  assert.equal(id.calls.length, 1) // 신원이 아니면 상태 보고를 하지 않는다
  // 키 값은 셸 안에서 버리고, $0 을 gw-lib.sh 로 두어 이 세션 선택을 찾게 한다.
  assert.ok(id.calls[0].args[1].includes('gw_identity_key >/dev/null'))
  assert.equal(id.calls[0].args[2], '/p/scripts/gw-lib.sh')
  assert.deepEqual((await run(0, { code: 0, stdout: 'DRAIN\n' })).r, { stop: true, reason: 'DRAIN' })
  assert.deepEqual((await run(0, { code: 0, stdout: 'RESTART\n' })).r, { stop: true, reason: 'RESTART' })
  // HOLD(새 작업만 받지 않음, WP-1514)는 하던 일을 계속하므로 RUN 처럼 멈추지 않는다.
  assert.deepEqual((await run(0, { code: 0, stdout: 'HOLD\n' })).r, { stop: false, reason: 'RUN' })
  const ok = await run(0, { code: 0, stdout: 'RUN\n' })
  assert.deepEqual(ok.r, { stop: false, reason: 'RUN' })
  assert.deepEqual([ok.calls[1].cmd, ok.calls[1].args], ['/p/scripts/gw-status', ['IDLE']])
  assert.ok(ok.calls[1].opts.timeoutMs <= CHECK_STOP_TIMEOUT_MS)
  // 다음 확인 시각을 함께 보고한다(서버의 값을 지우지 않게). 시각 형식이 아니면 넘기지 않는다.
  const at = '2026-11-03T10:20:00.000Z'
  assert.deepEqual((await run(0, { code: 0, stdout: 'RUN' }, { nextCheckAt: at })).calls[1].args, ['IDLE', '', at])
  // identity 'env'(Codex 구동기) — readKey 처럼 $0 을 sh 로 두어 GENIA_WORKS_AS 만 본다. 키는 여기서도 버린다.
  const env = await run(1, { code: 0, stdout: 'RUN' }, { identity: 'env' })
  assert.deepEqual(env.r, { stop: true, reason: 'identity' })
  assert.deepEqual(env.calls[0].args.slice(2), ['sh', '/p/scripts'])
  assert.ok(env.calls[0].args[1].includes('gw_identity_key >/dev/null'))
  assert.deepEqual((await run(0, { code: 0, stdout: '' })).r, { stop: false, reason: 'RUN' })
  assert.deepEqual((await run(0, new Error('spawn'))).r, { stop: false, reason: 'error' })
  assert.deepEqual((await run(null, { code: 0, stdout: 'DRAIN' })).r, { stop: false, reason: 'error' })
  // 시간 초과 — 남은 시간이 없으면 timeout.
  let t = 0
  const slow = async () => {
    t += 30_000
    return { code: null, stdout: '' }
  }
  assert.deepEqual(await checkStop({ scriptsDir: '/p', exec: slow, now: () => t }), { stop: false, reason: 'timeout' })
})

/** wakeCheck 용 가짜 exec — 판정기 출력 표를 돌려주고 호출·events.log 줄을 기록한다. */
function wakeFake(first, { t = 0 } = {}) {
  const calls = []
  const lines = []
  const exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    if (cmd.endsWith('gw-wake-check')) {
      if (first instanceof Error) throw first
      return first
    }
    return { code: 0, stdout: 'RUN\n' }
  }
  const run = () => wakeCheck({ scriptsDir: '/p/scripts', agentDir: '/a', projectKey: 'WP', exec, now: () => t, appendLog: (path, line) => lines.push({ path, line }) })
  return { run, calls, lines }
}

test('wakeCheck: none same <ISO> 면 그 시각까지(자름) none, gw-status IDLE "" <다음 시각> 을 보고하고 events.log 에 wakecheck 줄', async () => {
  const f = wakeFake({ code: 0, stdout: 'none same 1970-01-01T00:10:00Z\n' })
  const r = await f.run()
  assert.deepEqual(r, { action: 'none', delayMs: 600000, reason: 'same', nextCheckAt: '1970-01-01T00:10:00.000Z' })
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].cmd, '/p/scripts/gw-wake-check')
  assert.deepEqual(f.calls[0].args, ['check', 'WP'])
  assert.equal(f.calls[0].opts.env.GENIA_WORKS_AGENT_DIR, '/a')
  assert.equal(f.calls[1].cmd, '/p/scripts/gw-status')
  assert.deepEqual(f.calls[1].args, ['IDLE', '', '1970-01-01T00:10:00.000Z'])
  assert.deepEqual(f.lines, [{ path: '/a/state/events.log', line: 'wakecheck WP none same 1970-01-01T00:10:00Z\n' }])
})

test('wakeCheck: work changed·unknown api 는 work, 빈 출력·모르는 낱말은 work unknown-output, 코드 null 은 work timeout(모두 gw-status 안 부름)', async () => {
  const cases = [
    [{ code: 0, stdout: 'work changed\n' }, 'work changed', 'wakecheck WP work changed\n'],
    [{ code: 0, stdout: 'unknown api\n' }, 'unknown api', 'wakecheck WP unknown api\n'],
    [{ code: 0, stdout: '' }, 'unknown-output', 'wakecheck WP unknown\n'],
    [{ code: 0, stdout: 'huh x\n' }, 'unknown-output', 'wakecheck WP unknown huh x\n'],
    [{ code: null, stdout: '' }, 'timeout', 'wakecheck WP unknown timeout\n'],
  ]
  for (const [out, reason, line] of cases) {
    const f = wakeFake(out)
    assert.deepEqual(await f.run(), { action: 'work', reason })
    assert.equal(f.calls.length, 1)
    assert.equal(f.lines[0].line, line)
  }
})

test('wakeCheck: ISO 를 못 읽으면 20분, 과거 시각이면 60초', async () => {
  assert.equal((await wakeFake({ code: 0, stdout: 'none same garbage\n' }).run()).delayMs, DEFAULT_DELAY_MS)
  assert.equal((await wakeFake({ code: 0, stdout: 'none same 1970-01-01T00:00:00Z\n' }, { t: 600000 }).run()).delayMs, MIN_DELAY_MS)
})

test('wakeCheck: agentDir 이 없으면 스크립트를 부르지 않고 work no-agent-dir', async () => {
  const calls = []
  const r = await wakeCheck({ scriptsDir: '/p', projectKey: 'WP', exec: async (...a) => calls.push(a) })
  assert.deepEqual(r, { action: 'work', reason: 'no-agent-dir' })
  assert.equal(calls.length, 0)
})

test('wakeCheck: gw-status 보고가 throw 해도 none 을 유지하고 events.log 는 한 줄', async () => {
  const lines = []
  const exec = async (cmd) => {
    if (cmd.endsWith('gw-status')) throw new Error('boom')
    return { code: 0, stdout: 'none same 1970-01-01T00:10:00Z\n' }
  }
  const r = await wakeCheck({ scriptsDir: '/p', agentDir: '/a', projectKey: 'WP', exec, now: () => 0, appendLog: (_p, l) => lines.push(l) })
  assert.equal(r.action, 'none')
  assert.equal(r.delayMs, 600000)
  assert.equal(lines.length, 1)
})

test('wakeCheck: exec 가 throw 해도 work', async () => {
  const r = await wakeFake(new Error('boom')).run()
  assert.equal(r.action, 'work')
})

test('wakeCheckMessage: none 은 분, work 는 이유', () => {
  assert.equal(wakeCheckMessage({ action: 'none', delayMs: 600000 }), '바뀐 것이 없어 부르지 않습니다 — 10분 뒤 다시 판정')
  assert.equal(wakeCheckMessage({ action: 'work', reason: 'work changed' }), '깨우기 판정 work changed — work-loop 를 부릅니다')
})

test('checkStop: 진짜 스크립트로 — 키가 없는 신원은 identity, 등록된 키·Works 밖이면 RUN(키는 출력되지 않는다)', async () => {
  const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts')
  const home = join(mkdtempSync(join(tmpdir(), 'gw-check-')), 'home')
  mkdirSync(home)
  assert.equal(spawnSync(join(scripts, 'gw-keys'), ['add', 'kodi'], { input: 'ak_FAKE_CHECK_1\n', env: { PATH: process.env.PATH, HOME: home } }).status, 0)
  const saved = { HOME: process.env.HOME, AS: process.env.GENIA_WORKS_AS, GEN: process.env.GENIA_AGENT_GENERATION }
  try {
    process.env.HOME = home
    delete process.env.GENIA_AGENT_GENERATION
    process.env.GENIA_WORKS_AS = 'nobody'
    assert.deepEqual(await checkStop({ scriptsDir: scripts }), { stop: true, reason: 'identity' })
    process.env.GENIA_WORKS_AS = 'kodi'
    assert.deepEqual(await checkStop({ scriptsDir: scripts }), { stop: false, reason: 'RUN' })
  } finally {
    for (const [k, v] of [['HOME', saved.HOME], ['GENIA_WORKS_AS', saved.AS], ['GENIA_AGENT_GENERATION', saved.GEN]]) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

/** 타이머 판정(WP-2331)용 가짜 genia — wakeCheck 결과를 손으로 정하고(resolve·reject), onWakeCheck 를 기록한다. withCheck=false 면 wakeCheck 없이 만든다. */
function wakeHarness({ withCheck = true } = {}) {
  const runs = []
  const timers = new Map()
  const results = []
  const pending = []
  let seq = 0
  const d = new LoopDriver({
    run: (args) => runs.push(args),
    setTimer: (fn, ms) => {
      const h = ++seq
      timers.set(h, { fn, ms })
      return h
    },
    clearTimer: (h) => timers.delete(h),
    now: () => NOW,
    wakeCheck: withCheck ? () => new Promise((resolve, reject) => pending.push({ resolve, reject })) : undefined,
    onWakeCheck: (r) => results.push(r),
  })
  const fire = () => {
    const [h, t] = [...timers.entries()][0]
    timers.delete(h)
    t.fn()
  }
  // 반복을 시작하고 한 번 일한 뒤 10분 타이머를 걸어 둔다.
  const begin = () => {
    d.start('WP')
    d.settled('GW-NEXT-CHECK 2026-11-03T10:10:00Z')
    assert.equal(timers.size, 1)
  }
  // wakeCheck 는 다음 마이크로태스크에서 불린다 — 결과를 정하기 전에 한 번 기다린다.
  const tick = () => new Promise((r) => setImmediate(r))
  return { d, runs, timers, results, pending, fire, begin, tick }
}

test('LoopDriver 판정: 타이머가 울리면 wakeCheck 를 부르고 none 이면 부르지 않고 delayMs 로 타이머를 다시 건다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.pending[0].resolve({ action: 'none', delayMs: 300000, reason: 'quiet' })
  await h.d.checking
  assert.equal(h.runs.length, 1)
  assert.equal(h.timers.size, 1)
  assert.equal([...h.timers.values()][0].ms, 300000)
  assert.deepEqual(h.results, [{ action: 'none', delayMs: 300000, reason: 'quiet', decided: 'timer' }])
})

test('LoopDriver 판정: delayMs 없는 none 은 기본 간격(20분)으로 타이머를 건다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.pending[0].resolve({ action: 'none' })
  await h.d.checking
  assert.equal([...h.timers.values()][0].ms, 1200000)
})

test('LoopDriver 판정: work 면 부르고, wakeCheck 가 reject 해도 부른다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.pending[0].resolve({ action: 'work' })
  await h.d.checking
  assert.equal(h.runs.length, 2)
  assert.equal(h.results[0].decided, 'run')
  h.d.settled('GW-NEXT-CHECK 2026-11-03T10:10:00Z')
  h.fire()
  await h.tick()
  h.pending[1].reject(new Error('boom'))
  await h.d.checking
  assert.equal(h.runs.length, 3)
  assert.deepEqual(h.results[1], { action: 'work', reason: 'error', decided: 'run' })
})

test('LoopDriver 판정: wakeCheck 가 없으면 지금처럼 타이머가 울릴 때 바로 부른다(WP-2331)', () => {
  const h = wakeHarness({ withCheck: false })
  h.begin()
  h.fire()
  assert.equal(h.runs.length, 2)
  assert.equal(h.d.checking, undefined)
})

test('LoopDriver 판정: 판정 중 wake() 는 바로 부르고 늦게 온 none 은 버린다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.d.wake()
  assert.equal(h.runs.length, 2)
  h.pending[0].resolve({ action: 'none', delayMs: 300000 })
  await h.d.checking
  assert.equal(h.timers.size, 0)
  assert.equal(h.results.length, 0)
})

test('LoopDriver 판정: 판정 중 stop() 이면 결과가 와도 아무것도 하지 않는다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.d.stop()
  h.pending[0].resolve({ action: 'work' })
  await h.d.checking
  assert.equal(h.runs.length, 1)
  assert.equal(h.timers.size, 0)
  assert.equal(h.results.length, 0)
})

test('LoopDriver 판정: 판정 중 busy() 이면 work 는 모았다가 끝난 뒤 바로 부르고, none 은 아무것도 하지 않는다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.d.busy()
  h.pending[0].resolve({ action: 'work' })
  await h.d.checking
  assert.equal(h.runs.length, 1)
  assert.equal(h.results[0].decided, 'pending')
  assert.equal(h.d.settled('끝').action, 'wake')
  assert.equal(h.runs.length, 2)
  // none 이면 아무것도 하지 않는다.
  h.d.settled('GW-NEXT-CHECK 2026-11-03T10:10:00Z')
  h.fire()
  await h.tick()
  h.d.busy()
  h.pending[1].resolve({ action: 'none', delayMs: 300000 })
  await h.d.checking
  assert.equal(h.timers.size, 0)
  assert.equal(h.results[1].decided, 'busy')
})

test('LoopDriver 판정: none 의 delayMs 는 60초~1시간으로 자른다(WP-2331)', async () => {
  const h = wakeHarness()
  h.begin()
  h.fire()
  await h.tick()
  h.pending[0].resolve({ action: 'none', delayMs: 5000 })
  await h.d.checking
  assert.equal([...h.timers.values()][0].ms, 60000)
  h.fire()
  await h.tick()
  h.pending[1].resolve({ action: 'none', delayMs: 2 * 3600000 })
  await h.d.checking
  assert.equal([...h.timers.values()][0].ms, 3600000)
})

test('wakeCheck: none 이어도 gw-status 가 DRAIN·RESTART 면 work 로 바꿔 모델이 멈추게 한다(none 줄은 남기지 않는다)', async () => {
  for (const desired of ['DRAIN', 'RESTART']) {
    const lines = []
    const exec = async (cmd) => (cmd.endsWith('gw-wake-check') ? { code: 0, stdout: 'none same 1970-01-01T00:10:00Z\n' } : { code: 0, stdout: desired + '\n' })
    const r = await wakeCheck({ scriptsDir: '/p/scripts', agentDir: '/a', projectKey: 'WP', exec, now: () => 0, appendLog: (_path, line) => lines.push(line) })
    assert.deepEqual(r, { action: 'work', reason: 'status ' + desired })
    assert.deepEqual(lines, ['wakecheck WP work status-' + desired + '\n'])
  }
})

test('wakeCheck: 대기열 라벨을 모른다 — 저장 라벨(agent-home)을 읽지 않고 판정만 믿는다 (WP-2708)', async () => {
  const calls = []
  const exec = async (cmd) => {
    calls.push(cmd)
    if (cmd.endsWith('gw-wake-check')) return { code: 0, stdout: 'none same 1970-01-01T00:10:00Z\n' }
    return { code: 0, stdout: 'RUN\n' }
  }
  const r = await wakeCheck({ scriptsDir: '/p/scripts', agentDir: '/a', projectKey: 'WP', exec, now: () => 0, appendLog: () => {} })
  assert.equal(r.action, 'none')
  assert.equal(calls.some((c) => c.endsWith('agent-home')), false)
  // 옛 호출이 queue 를 넘겨도 무시한다 — 대기열 라벨 비교(queue-mismatch)가 없다.
  const legacy = await wakeCheck({ scriptsDir: '/p/scripts', agentDir: '/a', projectKey: 'WP', queue: 'AI 개발팀', exec, now: () => 0, appendLog: () => {} })
  assert.equal(legacy.action, 'none')
  assert.equal(calls.some((c) => c.endsWith('agent-home')), false)
})

test('LoopDriver 판정: 판정이 끝나면 checking 을 비운다', async () => {
  const timers = []
  const d = new LoopDriver({
    run: () => {},
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    now: () => 0,
    wakeCheck: async () => ({ action: 'none', delayMs: 300000 }),
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  timers.at(-1).fn()
  const p = d.checking
  assert.ok(p)
  await p
  await Promise.resolve()
  assert.equal(d.checking, undefined)
})

test('LoopDriver 판정: work 면 판정 결과(onWakeCheck)를 부르기(run)보다 먼저 알린다', async () => {
  const order = []
  const timers = []
  const d = new LoopDriver({
    run: () => order.push('run'),
    setTimer: (fn) => { timers.push(fn); return timers.length },
    clearTimer: () => {},
    now: () => 0,
    wakeCheck: async () => ({ action: 'work', reason: 'work changed' }),
    onWakeCheck: (r) => order.push('check ' + r.decided),
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  order.length = 0
  timers.at(-1)()
  await d.checking
  assert.deepEqual(order, ['check run', 'run'])
})

// ---- 리뷰 후속(PR #2119) — WP-2331

test('LoopDriver 판정: onWakeCheck 가 throw 해도 none 이면 타이머를 다시 건다(리뷰 후속)', async () => {
  const timers = []
  const d = new LoopDriver({
    run: () => {},
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    now: () => 0,
    wakeCheck: async () => ({ action: 'none', delayMs: 300000 }),
    onWakeCheck: () => { throw new Error('log boom') },
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  timers.at(-1).fn()
  await d.checking
  assert.equal(timers.length, 2)
  assert.equal(timers.at(-1).ms, 300000)
})

test('LoopDriver 판정: work 인데 run 이 throw 하면 일하는 중을 거두고 기본 간격(20분)으로 다시 건다(리뷰 후속)', async () => {
  const timers = []
  let calls = 0
  const d = new LoopDriver({
    run: () => {
      calls++
      if (calls > 1) throw new Error('run boom')
    },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    now: () => 0,
    wakeCheck: async () => ({ action: 'work', reason: 'work changed' }),
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  timers.at(-1).fn()
  await d.checking
  assert.equal(calls, 2)
  assert.equal(d.running, false)
  assert.equal(timers.length, 2)
  assert.equal(timers.at(-1).ms, DEFAULT_DELAY_MS)
})

test('LoopDriver 판정: none 의 nextCheckAt 이 있으면 지금부터 그 시각까지로 타이머를 건다(판정에 걸린 시간을 뺀다, 리뷰 후속)', async () => {
  const timers = []
  let t = 0
  const d = new LoopDriver({
    run: () => {},
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    now: () => t,
    // 판정이 40초 걸렸다 — 알린 시각은 판정 시작 60초 뒤.
    wakeCheck: async () => {
      t = 40000
      return { action: 'none', delayMs: 20000, nextCheckAt: new Date(60000).toISOString() }
    },
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  timers.at(-1).fn()
  await d.checking
  assert.equal(timers.at(-1).ms, 20000)
})

test('wakeCheck: 다음 확인 시각은 판정을 읽을 때 정하고, 돌려주는 delayMs 는 보고까지 걸린 시간을 뺀다(리뷰 후속)', async () => {
  let t = 0
  const calls = []
  const exec = async (cmd, args) => {
    calls.push({ cmd, args })
    if (cmd.endsWith('gw-wake-check')) return { code: 0, stdout: 'none same 1970-01-01T00:10:00Z\n' }
    t += 30000 // gw-status 보고가 30초 걸렸다
    return { code: 0, stdout: 'RUN\n' }
  }
  const r = await wakeCheck({ scriptsDir: '/p', agentDir: '/a', projectKey: 'WP', exec, now: () => t, appendLog: () => {} })
  assert.equal(r.nextCheckAt, '1970-01-01T00:10:00.000Z')
  assert.equal(calls[1].args[2], '1970-01-01T00:10:00.000Z')
  assert.equal(r.delayMs, 570000)
})

test('wakeCheck: 프로젝트 키가 없으면 스크립트를 부르지 않고 work no-project(리뷰 후속)', async () => {
  const calls = []
  const r = await wakeCheck({ scriptsDir: '/p', agentDir: '/a', projectKey: undefined, exec: async (...a) => calls.push(a), appendLog: () => {} })
  assert.deepEqual(r, { action: 'work', reason: 'no-project' })
  assert.equal(calls.length, 0)
})

test('LoopDriver 판정: nextCheckAt 이 이미 지났으면 15초 바닥으로 건다(리뷰 후속)', async () => {
  const timers = []
  const d = new LoopDriver({
    run: () => {},
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: () => {},
    now: () => 100000,
    wakeCheck: async () => ({ action: 'none', delayMs: 0, nextCheckAt: new Date(60000).toISOString() }),
  })
  d.start('WP')
  d.settled('GW-NEXT-CHECK 1970-01-01T00:10:00Z')
  timers.at(-1).fn()
  await d.checking
  assert.equal(timers.at(-1).ms, 15000)
})

test('wakeCheckMessage: none 은 1분 바닥, 일하는 중(pending) work 는 끝난 뒤 부른다고 알린다(리뷰 후속)', () => {
  assert.equal(wakeCheckMessage({ action: 'none', delayMs: 10000 }), '바뀐 것이 없어 부르지 않습니다 — 1분 뒤 다시 판정')
  assert.equal(wakeCheckMessage({ action: 'work', reason: 'work changed', decided: 'pending' }), '깨우기 판정 work changed — 지금 일이 끝나면 work-loop 를 부릅니다')
})

test('wakeCheckMessage: 일하는 중(busy) none 은 알릴 것이 없어 undefined(리뷰 후속)', () => {
  assert.equal(wakeCheckMessage({ action: 'none', delayMs: 600000, decided: 'busy' }), undefined)
  assert.equal(wakeCheckMessage({ action: 'none', delayMs: 600000, decided: 'timer' }), '바뀐 것이 없어 부르지 않습니다 — 10분 뒤 다시 판정')
})

// 턴 하트비트(WP-2354) — 가짜 타이머·spawn 으로 간격·pid 인자·stop·오류 삼킴을 확인한다.
function heartbeatHarness(opts = {}) {
  const spawned = []
  const timers = new Map()
  let seq = 0
  const h = startTurnHeartbeat({
    scriptsDir: '/p/scripts',
    getPid: () => 4242,
    spawn: (cmd, args, options) => {
      spawned.push({ cmd, args, options })
      return new EventEmitter()
    },
    setTimer: (fn, ms) => {
      const id = ++seq
      timers.set(id, { fn, ms })
      return id
    },
    clearTimer: (id) => timers.delete(id),
    ...opts,
  })
  const fire = () => {
    const [id, t] = [...timers.entries()][0]
    timers.delete(id)
    t.fn()
  }
  return { h, spawned, timers, fire }
}

test('startTurnHeartbeat: 10분 뒤부터 간격마다 gw-heartbeat-turn <pid> 를 직접 띄운다', () => {
  const { spawned, timers, fire } = heartbeatHarness()
  assert.deepEqual([...timers.values()].map((t) => t.ms), [600000])
  assert.equal(spawned.length, 0)
  fire()
  fire()
  assert.deepEqual(spawned.map((s) => [s.cmd, s.args]), [
    ['/p/scripts/gw-heartbeat-turn', ['4242']],
    ['/p/scripts/gw-heartbeat-turn', ['4242']],
  ])
  assert.equal(spawned[0].options.stdio, 'ignore')
  assert.notEqual(spawned[0].options.detached, true)
  assert.deepEqual([...timers.values()].map((t) => t.ms), [600000])
})

test('startTurnHeartbeat: stop 뒤에는 더 띄우지 않고 타이머를 지운다', () => {
  const { h, spawned, timers, fire } = heartbeatHarness()
  fire()
  h.stop()
  assert.deepEqual([spawned.length, timers.size], [1, 0])
})

test('startTurnHeartbeat: pid 가 없으면 건너뛰고, spawn 오류는 삼키며 계속 돈다', () => {
  let pid
  const a = heartbeatHarness({ getPid: () => pid })
  a.fire()
  assert.equal(a.spawned.length, 0)
  pid = 7
  a.fire()
  assert.deepEqual(a.spawned[0].args, ['7'])

  const b = heartbeatHarness({
    spawn: () => {
      throw new Error('ENOENT')
    },
  })
  b.fire()
  assert.equal(b.timers.size, 1)
})

test('startTurnHeartbeat: spawn 이 비동기 error(스크립트 없음·실행 권한 없음)를 내도 프로세스가 죽지 않고 계속 돈다 (WP-2354 최종 리뷰)', () => {
  // 실제 spawn 실패는 동기 throw 가 아니라 child 의 'error' 이벤트로 온다 — 리스너가 없으면 EventEmitter 가 던져 구동기·확장이 죽는다.
  const children = []
  const { timers, fire } = heartbeatHarness({
    spawn: () => {
      const c = new EventEmitter()
      children.push(c)
      return c
    },
  })
  fire()
  assert.equal(children.length, 1)
  assert.doesNotThrow(() => children[0].emit('error', new Error('spawn ENOENT')))
  assert.equal(timers.size, 1) // 다음 회가 그대로 예약돼 있다.
})

// ── 회차 감독(WP-3005) ──

test('TurnWatch: 같은 명령 8번째에 까닭을 내고 그 뒤엔 다시 내지 않는다', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 8, invalidMax: 5 })
  // 공백 차이(앞뒤·연속 공백)는 같은 명령으로 본다.
  for (let i = 1; i <= 7; i++) {
    assert.equal(w.observe({ kind: 'command', text: i % 2 ? 'git  diff a' : ' git diff a' }), undefined)
  }
  assert.equal(w.observe({ kind: 'command', text: 'git diff   a ' }), '같은 명령 8번 반복')
  assert.equal(w.reason, '같은 명령 8번 반복')
  // 이미 끊는 중이므로 다시 까닭을 내지 않는다.
  assert.equal(w.observe({ kind: 'command', text: 'git diff a' }), undefined)
  assert.equal(w.timeReason(), undefined)
  assert.equal(w.reason, '같은 명령 8번 반복')
})

test('TurnWatch: 다른 명령·다른 도구가 끼면 처음부터 센다', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 8, invalidMax: 5 })
  for (let i = 0; i < 7; i++) assert.equal(w.observe({ kind: 'command', text: 'pnpm test' }), undefined)
  assert.equal(w.observe({ kind: 'tool' }), undefined)
  for (let i = 0; i < 7; i++) assert.equal(w.observe({ kind: 'command', text: 'pnpm test' }), undefined)
  // 다른 명령이 끼어도 연속은 처음부터다.
  assert.equal(w.observe({ kind: 'command', text: 'ls' }), undefined)
  for (let i = 0; i < 7; i++) assert.equal(w.observe({ kind: 'command', text: 'pnpm test' }), undefined)
  assert.equal(w.reason, undefined)
})

test('TurnWatch: 같은 명령이라도 출력이 바뀌면(폴링) 반복으로 세지 않고, 출력까지 같으면 센다', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  // 출력이 매번 다른 폴링 — 몇 번을 불러도 끊지 않는다.
  for (let i = 0; i < 10; i++) assert.equal(w.observe({ kind: 'command', text: 'gh pr checks 1', output: 'pending ' + i }), undefined)
  // 같은 출력이 이어지면 그때부터 센다(직전과 같은 출력이 첫 번째).
  assert.equal(w.observe({ kind: 'command', text: 'gh pr checks 1', output: 'pending 9' }), undefined)
  assert.equal(w.observe({ kind: 'command', text: 'gh pr checks 1', output: 'pending 9' }), '같은 명령 3번 반복')
  // 출력이 없는 호출은 '' 로 본다 — 출력 '' 과 같고, 출력이 있는 호출과는 다르다.
  const v = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  assert.equal(v.observe({ kind: 'command', text: 'ls' }), undefined)
  assert.equal(v.observe({ kind: 'command', text: 'ls', output: 'a' }), undefined)
  assert.equal(v.observe({ kind: 'command', text: 'ls', output: '' }), undefined)
  assert.equal(v.observe({ kind: 'command', text: 'ls' }), undefined)
  assert.equal(v.observe({ kind: 'command', text: 'ls', output: '' }), '같은 명령 3번 반복')
  // 출력 원문은 감시자에 남지 않는다(해시만).
  assert.ok(!JSON.stringify(v).includes('"a"'))
})

test('TurnWatch: sleep·wait 로 기다린 뒤 되묻는 폴링은 같은 출력이 이어져도 일반 상한으로 끊지 않는다', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  for (const cmd of [
    'sleep 30 && gh pr checks 1',
    'sleep 30; gh pr checks 1',
    'gh pr checks 1 || sleep 5',
    'until gh pr checks 1; do sleep 5; done',
    '(sleep 1 && gh pr checks 1)',
    'wait $pid',
    'usleep 500000 && gh pr checks 1',
    '  sleep 30',
    // 여러 줄 — 줄바꿈도 명령 구분자다.
    'gh pr checks 1\nsleep 30',
    'echo start\n  sleep 30 && gh pr checks 1',
    // Codex 모양 — 셸 한 줄로 감싼 명령은 sleep 이 여는 따옴표 바로 뒤에 온다.
    "/bin/bash -lc 'sleep 30 && gh pr checks 1'",
    '/bin/zsh -lc "sleep 30 && gh pr checks 1"',
    "bash -c 'gh pr checks 1; sleep 5'",
  ]) {
    // 같은 출력(pending)이 repeatMax 를 훌쩍 넘게 이어져도 끊지 않는다.
    for (let i = 0; i < 6; i++) assert.equal(w.observe({ kind: 'command', text: cmd, output: 'pending' }), undefined, cmd)
  }
  assert.equal(w.reason, undefined)
})

test('TurnWatch: 기다림 명령은 명령 연속을 끊고, sleep 낱말이 인자일 뿐인 명령·timeout 래퍼는 그대로 센다', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test', output: 'fail' }), undefined)
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test', output: 'fail' }), undefined)
  // 기다림 명령이 끼면 같은 명령 연속이 처음부터다.
  assert.equal(w.observe({ kind: 'command', text: 'sleep 1', output: '' }), undefined)
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test', output: 'fail' }), undefined)
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test', output: 'fail' }), undefined)
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test', output: 'fail' }), '같은 명령 3번 반복')
  // 명령 위치가 아닌 sleep·wait(인자·이름 일부)는 기다림으로 보지 않는다 — 같은 출력이 이어지면 센다.
  // 따옴표 안 낱말(grep "sleep"·git commit -m "wait for CI"·echo 'wait')도 기다림이 아니다 — 따옴표는 -c·-lc 셸 스크립트 인자를 열 때만 명령 위치다.
  for (const cmd of ['echo sleep', 'echo wait', 'grep -r sleeper src', 'timeout 60 pnpm test', 'git commit -m "no wait"', 'grep -rn "sleep" src', 'git commit -m "wait for CI"', "echo 'wait'"]) {
    const v = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
    assert.equal(v.observe({ kind: 'command', text: cmd, output: 'x' }), undefined, cmd)
    assert.equal(v.observe({ kind: 'command', text: cmd, output: 'x' }), undefined, cmd)
    assert.equal(v.observe({ kind: 'command', text: cmd, output: 'x' }), '같은 명령 3번 반복', cmd)
  }
})

test('TurnWatch: 기다리는 명령도 같은 출력이 계속되면 일반 상한의 WAIT_REPEAT_FACTOR 배에서 끊는다', () => {
  assert.equal(WAIT_REPEAT_FACTOR, 4)
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  // 일반 상한(3)을 넘겨도 12번째 전까지는 끊지 않는다.
  for (let i = 1; i < 12; i++) assert.equal(w.observe({ kind: 'command', text: 'pnpm test || sleep 5', output: 'FAIL' }), undefined, String(i))
  assert.equal(w.observe({ kind: 'command', text: 'pnpm test || sleep 5', output: 'FAIL' }), '같은 명령 12번 반복')
  assert.equal(w.reason, '같은 명령 12번 반복')
  // 기본 repeatMax(8)면 32번째 — Codex 모양도 같다.
  const v = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: TURN_REPEAT_MAX, invalidMax: 5 })
  for (let i = 1; i < 32; i++) assert.equal(v.observe({ kind: 'command', text: "/bin/bash -lc 'sleep 30 && gh pr checks 1'", output: 'pending' }), undefined, String(i))
  assert.equal(v.observe({ kind: 'command', text: "/bin/bash -lc 'sleep 30 && gh pr checks 1'", output: 'pending' }), '같은 명령 32번 반복')
  // 출력이 바뀌는 기다림 폴링은 얼마든 끊지 않는다.
  const u = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 3, invalidMax: 5 })
  for (let i = 0; i < 50; i++) assert.equal(u.observe({ kind: 'command', text: 'sleep 30 && gh pr checks 1', output: 'pending ' + i }), undefined)
})

test('sameProcessStart: 시작 시각이 ±2초 안이면 같은 프로세스, 그보다 어긋나면 다른 프로세스, 풀지 못하면 같다고 본다', () => {
  const t = 'Fri Dec 18 12:50:18 2026'
  assert.equal(sameProcessStart(t, t), true)
  // Linux procps 의 ps 마다 ±1초 흔들림은 같은 프로세스다.
  assert.equal(sameProcessStart(t, 'Fri Dec 18 12:50:19 2026'), true)
  assert.equal(sameProcessStart(t, 'Fri Dec 18 12:50:17 2026'), true)
  assert.equal(sameProcessStart(t, 'Fri Dec 18 12:50:20 2026'), true) // 경계(2초)
  // 2초를 넘게 어긋나면 pid 가 다시 쓰인 다른 프로세스다.
  assert.equal(sameProcessStart(t, 'Fri Dec 18 12:50:21 2026'), false)
  assert.equal(sameProcessStart(t, 'Fri Dec 18 13:50:18 2026'), false)
  // 날짜가 바뀌는 경계에서도 시각 차이로 본다(문자열 비교가 아니다).
  assert.equal(sameProcessStart('Fri Dec 18 23:59:59 2026', 'Sat Dec 19 00:00:00 2026'), true)
  // 풀지 못하면 같다고 본다 — 못 죽이는 쪽보다 죽이는 쪽으로 틀린다.
  assert.equal(sameProcessStart('???', t), true)
  assert.equal(sameProcessStart(t, ''), true)
  assert.equal(sameProcessStart(undefined, t), true)
})

test('descendantPids: ps 출력에서 root 의 자손(손자 포함)만 너비 우선으로 찾고, 깨진 줄·남의 프로세스는 빼며 고리에도 끝난다', () => {
  const ps = ['  1     0', ' 100     1', ' 101   100', ' 102   100', ' 103   101', ' 200     1', ' 201   200', 'garbage', '', ' x 100', ' 104 103 extra'].join('\n')
  assert.deepEqual(descendantPids(ps, 100), [101, 102, 103, 104])
  assert.deepEqual(descendantPids(ps, 200), [201])
  assert.deepEqual(descendantPids(ps, 999), [])
  assert.deepEqual(descendantPids('', 100), [])
  assert.deepEqual(descendantPids(undefined, 100), [])
  // pid 가 다시 쓰여 고리가 생겨도 멈춘다 — root 자신은 내지 않는다.
  assert.deepEqual(descendantPids('5 6\n6 5', 5), [6])
})

test('TurnWatch: invalid 5번 연속이면 잘못된 도구 호출 5번 연속', () => {
  const w = new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 8, invalidMax: 5 })
  for (let i = 0; i < 4; i++) assert.equal(w.observe({ kind: 'invalid' }), undefined)
  assert.equal(w.observe({ kind: 'tool' }), undefined) // 정상 도구가 끼면 연속이 끊긴다.
  for (let i = 0; i < 4; i++) assert.equal(w.observe({ kind: 'invalid' }), undefined)
  assert.equal(w.observe({ kind: 'invalid' }), '잘못된 도구 호출 5번 연속')
  assert.equal(w.observe({ kind: 'invalid' }), undefined)
})

test('TurnWatch: timeReason 은 분 단위 까닭을 내고 reason 을 채운다(이미 있으면 undefined)', () => {
  assert.equal(new TurnWatch({ maxMs: TURN_MAX_MS, repeatMax: 8, invalidMax: 5 }).timeReason(), '시간 상한 90분 넘김')
  const w = new TurnWatch({ maxMs: 1200, repeatMax: 8, invalidMax: 5 })
  assert.equal(w.timeReason(), '시간 상한 0.02분 넘김')
  assert.equal(w.reason, '시간 상한 0.02분 넘김')
  assert.equal(w.timeReason(), undefined)
})

test('turnLimitsFromEnv: 형식이 틀리면 기본값, 소수 분 허용', () => {
  assert.deepEqual(turnLimitsFromEnv({}), { maxMs: TURN_MAX_MS, repeatMax: TURN_REPEAT_MAX, invalidMax: TURN_INVALID_MAX, killGraceMs: TURN_KILL_GRACE_MS })
  assert.equal(turnLimitsFromEnv({ GW_TURN_MAX_MINUTES: '0.02' }).maxMs, 1200)
  assert.equal(turnLimitsFromEnv({ GW_TURN_MAX_MINUTES: '30' }).maxMs, 30 * 60 * 1000)
  for (const bad of ['0', '-5', 'abc', '', '1e3', '5분']) assert.equal(turnLimitsFromEnv({ GW_TURN_MAX_MINUTES: bad }).maxMs, TURN_MAX_MS, bad)
  assert.equal(turnLimitsFromEnv({ GW_TURN_REPEAT_MAX: '3' }).repeatMax, 3)
  for (const bad of ['1', '0', '2.5', 'x']) assert.equal(turnLimitsFromEnv({ GW_TURN_REPEAT_MAX: bad }).repeatMax, TURN_REPEAT_MAX, bad)
  assert.equal(turnLimitsFromEnv({ GW_TURN_INVALID_MAX: '1' }).invalidMax, 1)
  for (const bad of ['0', '-1', '1.5', 'x']) assert.equal(turnLimitsFromEnv({ GW_TURN_INVALID_MAX: bad }).invalidMax, TURN_INVALID_MAX, bad)
  assert.equal(turnLimitsFromEnv({ GW_TURN_KILL_GRACE_MS: '0' }).killGraceMs, 0)
  assert.equal(turnLimitsFromEnv({ GW_TURN_KILL_GRACE_MS: '300' }).killGraceMs, 300)
  for (const bad of ['-1', '1.5', 'x']) assert.equal(turnLimitsFromEnv({ GW_TURN_KILL_GRACE_MS: bad }).killGraceMs, TURN_KILL_GRACE_MS, bad)
})

test('cutNotice·workLoopPrompt: notice 가 있으면 첫 줄, 없으면 그대로', () => {
  const notice = cutNotice('같은 명령 3번 반복')
  assert.equal(
    notice,
    '직전 회차를 구동기가 끊었다(같은 명령 3번 반복) — 새 세션이다. 이어 하는 이슈가 있으면 먼저 report_agent_work 로 WORKING, note 「회차 끊음 — 같은 명령 3번 반복」 으로 보고하고, 같은 명령을 되풀이하지 말고 다른 방법으로 이어 한다.',
  )
  const base = workLoopPrompt({ skillsDir: '/p/skills', args: 'WP' })
  const withNotice = workLoopPrompt({ skillsDir: '/p/skills', args: 'WP', notice })
  assert.equal(withNotice.split('\n')[0], notice)
  assert.equal(withNotice, notice + '\n' + base)
  assert.equal(workLoopPrompt({ skillsDir: '/p/skills', args: 'WP', notice: undefined }), base)
})

test('workLoopPrompt: main 이 있으면 MAIN 절대 경로 줄을 넣고, 없으면 그대로 (WP-3038)', () => {
  const base = workLoopPrompt({ skillsDir: '/p/skills', args: 'WP' })
  const withMain = workLoopPrompt({ skillsDir: '/p/skills', args: 'WP', main: '/r/WP' })
  assert.ok(withMain.includes('MAIN(main 작업 폴더)은 /r/WP 이다'))
  assert.ok(withMain.split('\n').at(-1).startsWith('MAIN(main 작업 폴더)은 /r/WP 이다'))
  assert.equal(workLoopPrompt({ skillsDir: '/p/skills', args: 'WP', main: undefined }), base)
})

test('mainDirOf: 저장소 폴더·워크트리에서 main 폴더를, 저장소 밖에서 undefined (WP-3038)', () => {
  const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' })
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-repo-')))
  git(repo, 'init', '-q')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'i')
  const wt = join(realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-wt-'))), 'w')
  git(repo, 'worktree', 'add', '-q', '-b', 'x', wt)
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-out-')))
  assert.equal(mainDirOf(repo), repo)
  assert.equal(mainDirOf(wt), repo)
  assert.equal(mainDirOf(outside), undefined)
  // --separate-git-dir 저장소는 .git 이 파일이어도 그 작업 폴더를 돌려준다.
  const sepWork = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-sep-')))
  const sepGit = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-sepg-')))
  git(sepWork, 'init', '-q', '--separate-git-dir', join(sepGit, 'g'))
  assert.equal(mainDirOf(sepWork), sepWork)
  for (const d of [repo, dirname(wt), outside, sepWork, sepGit]) rmSync(d, { recursive: true, force: true })
})

test('driverMainDir: AI 폴더가 git 저장소여도 repos/<키> 저장소를 MAIN 으로, 그 자리가 main 폴더가 아니면 undefined (WP-3038 리뷰 후속)', () => {
  const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' })
  const ai = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-ai-')))
  git(ai, 'init', '-q') // AI 폴더 자체가 git 저장소
  const wp = join(ai, 'repos', 'WP')
  mkdirSync(wp, { recursive: true })
  git(wp, 'init', '-q')
  mkdirSync(join(ai, 'repos', 'OPS'), { recursive: true }) // 저장소가 아닌 자리 — git 이 위로 올라가 AI 폴더를 낸다
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-other-')))
  git(other, 'init', '-q')
  // cwd 가 AI 폴더여도 repos/WP 를 MAIN 으로 낸다(예전에는 AI 폴더 저장소가 나갔다).
  assert.equal(driverMainDir({ agentDir: ai, projectKey: 'WP', cwd: ai }), wp)
  // repos/OPS 는 저장소가 아니다 — cwd(칸은 그 자리 자체)로 다시 구하지 않고 undefined. AI 폴더 저장소를 내지 않는다.
  assert.equal(driverMainDir({ agentDir: ai, projectKey: 'OPS', cwd: join(ai, 'repos', 'OPS') }), undefined)
  assert.equal(driverMainDir({ agentDir: ai, projectKey: 'OPS', cwd: other }), undefined)
  // repos/<키> 가 없어도 undefined.
  assert.equal(driverMainDir({ agentDir: ai, projectKey: 'NONE', cwd: ai }), undefined)
  // 칸이 아니면(agentDir 없음) cwd 그대로.
  assert.equal(driverMainDir({ agentDir: undefined, projectKey: 'WP', cwd: other }), other)
  for (const d of [ai, other]) rmSync(d, { recursive: true, force: true })
})

test('mainDirOf: bare 저장소의 워크트리는 main 폴더를 구할 수 없어 undefined, GIT_DIR 이 있어도 cwd 를 본다 (WP-3038)', () => {
  const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' })
  const src = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-src-')))
  git(src, 'init', '-q')
  git(src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init')
  const bareParent = realpathSync(mkdtempSync(join(tmpdir(), 'wp3038-bare-')))
  const bare = join(bareParent, 'r.git')
  spawnSync('git', ['clone', '-q', '--bare', src, bare])
  const wt = join(bareParent, 'wt')
  git(bare, 'worktree', 'add', '-q', '--detach', wt)
  assert.equal(mainDirOf(wt), undefined)
  // 훅 안처럼 GIT_DIR 이 다른 저장소를 가리켜도 cwd 의 저장소를 본다.
  const saved = process.env.GIT_DIR
  process.env.GIT_DIR = join(bare)
  try {
    assert.equal(mainDirOf(src), src)
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = saved
  }
  for (const d of [src, bareParent]) rmSync(d, { recursive: true, force: true })
})

test('touchesHomeRoot: 홈·조상 폴더 통째와 첫 칸 글롭은 걸리고 그 아래 구체 경로는 통과 (WP-3074)', () => {
  const r = homeRoots('/home/u')
  const hit = [
    'grep -r refresh_token ~',
    'grep -r x $HOME',
    'rg tok "$HOME"',
    "rg tok '${HOME}/'",
    'find ~/ -name x',
    'grep -r x /home/u',
    'grep -r x /home/u/',
    'grep -r x /home',
    'grep -r x /',
    'cat ~/*',
    'grep -r x ~/.*',
    'cat ~/.gem*/config/x',
    'cd ~;grep -r x .',
    '/home/u',
  ]
  for (const c of hit) assert.equal(touchesHomeRoot(c, r), true, c)
  const pass = [
    'grep -r x .',
    'cat ~/agents/x',
    'ls ~/proj/*.md',
    "sed 's/a/b/' f",
    'cat /home/u/repo/a.md',
    'git status',
    'echo ~user',
  ]
  for (const c of pass) assert.equal(touchesHomeRoot(c, r), false, c)
  assert.deepEqual(homeRoots('/home/u').sort(), ['$HOME', '${HOME}', '/', '/home', '/home/u', '~', '~$USER', '~${USER}', '~u'].sort())
})

// WP-3074 최종 리뷰 — 끝 `/.`·인자 없는 cd·백틱 우회를 막고, `/` 루트의 글롭 판정을 좁혀 정규식·패턴 오탐을 줄인다.
test('touchesHomeRoot: 끝 /. · 인자 없는 cd · 백틱은 걸리고 / 로 시작하는 정규식은 통과 (WP-3074)', () => {
  const r = homeRoots('/home/u')
  const hit = [
    'grep -r refresh_token ~/.',
    'grep -r t "$HOME/."',
    '/home/u/.',
    "grep -r t ~/''.",
    'grep -r t ~/./.',
    'grep -r t ~/./',
    // 인자 없는 cd 는 홈으로 간다.
    'cd && grep -r t .',
    'cd; grep -r t .',
    'cd',
    'ls || cd | cat',
    'ls && cd',
    '(cd)',
    'cd\ngrep -r t .',
    // 백틱 안의 ~
    'grep -r t `echo ~`',
    // / 루트는 첫 칸이 글롭·점 문자뿐일 때, 다른 루트는 첫 칸에 글롭 문자가 있을 때
    'grep -r x /*',
    'ls /.*',
    'ls /*/',
    'ls /*/*',
    'cat ~/.gem*/x',
    'grep -r x /home/*',
  ]
  for (const c of hit) assert.equal(touchesHomeRoot(c, r), true, c)
  const pass = [
    'cd src && ls',
    'cd ~/repo',
    'git commit -m "fix cd"',
    'grep -rn "/\\*" src',
    "awk '/[A-Z]/ {print}' f",
    "sed -n '/^[0-9]/p' f",
    'ls ./.',
  ]
  for (const c of pass) assert.equal(touchesHomeRoot(c, r), false, c)
  // 루트 부분 글롭(/h*/u)은 잡지 못한다 — README 한계로 적는다.
  assert.equal(touchesHomeRoot('ls /h*/u', r), false)
})

test('toolBlockReason: agy 홈 판정이 도구 인자의 끝 /. 와 인자 없는 cd 도 거절한다 (WP-3074)', () => {
  const opts = { cli: 'antigravity', home: '/home/u' }
  assert.equal(toolBlockReason('grep_search', { SearchPath: '/home/u/.', Query: 'x' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'cd && grep -r t .' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'cd src && ls' }, opts), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'cd && grep -r t .' }, { cli: 'codex', home: '/home/u' }), undefined)
})

// WP-3074 리뷰 — `~이름`·옵션만 준 cd·리다이렉트·주석 뒤 cd·중괄호 펼치기도 홈 통째로 본다.
test('touchesHomeRoot: ~이름·cd 옵션/리다이렉트/주석·중괄호 펼치기 우회를 막는다 (WP-3074 리뷰)', () => {
  const r = homeRoots('/home/u')
  for (const cmd of [
    'grep -r refresh_token ~u',
    'grep -r refresh_token ~$USER',
    'cd -- && grep -r t .',
    'cd -P; grep -r t .',
    'cd >/dev/null && grep -r t .',
    'cd # home',
    '{ cd;}',
    'grep -r t {~,/dev/null}',
    'grep -r t {$HOME,/x}',
    'grep -r t {${HOME},/x}',
    'cat ~/.gem{ini,x}/a',
  ]) assert.equal(touchesHomeRoot(cmd, r), true, cmd)
  for (const cmd of ['cd -P src && ls', 'cat {a,b}.md', 'echo ~user', 'cd src # go']) assert.equal(touchesHomeRoot(cmd, r), false, cmd)
})
