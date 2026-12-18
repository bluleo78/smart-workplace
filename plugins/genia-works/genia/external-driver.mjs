// 바깥 구동기(gw-codex-loop·gw-opencode-loop)의 공용 뼈대(WP-1410) — 두 구동기는 「한 회차를 어떻게 부르는가」(setup 이 돌려주는 run)만 다르고 나머지는 같다:
//   - 인자 검사(프로젝트 키가 없으면 사용법을 알리고 2 로 끝남)·플러그인 버전·로그 형식,
//   - 이 칸 신원의 AI 키 읽기(gw-lib 의 gw_identity_key — 값은 메모리에만 두고 출력하지 않는다),
//   - 반복 상태 기계(loop.js 의 LoopDriver)·none 확인(checkStop)·알림 감시(watchEvents)·종료 신호 처리,
//   - 회차 감독(WP-3005) — 한 회차가 시간 상한을 넘기거나(모든 구동기) run 이 알려 준 도구 호출로 같은 명령 반복·잘못된 호출 연속을 보이면
//     자식의 프로세스 그룹과 프로세스 트리째 끊고(SIGTERM, 유예 뒤 SIGKILL — 모델이 띄운 테스트·개발 서버 같은 손자도 함께. 직속 자식이 먼저
//     끝나도 남은 그룹·트리는 close 에서 SIGKILL 로 정리한다) 다음 회차를 새 세션으로 곧바로 다시 부른다.
//     같은 명령 반복은 명령과 출력이 모두 같을 때만 센다 — 출력이 바뀌는 폴링은 끊지 않는다.
//   - 남은 프로세스 정리: 끊은 회차와 구동기 종료(신호·잡지 못한 예외) 때만 그룹·트리를 끝낸다. 정상으로 끝난 회차는 일부러 남은 프로세스를
//     건드리지 않는다 — 모델이 띄운 라이브 스택·개발 서버는 회차 뒤에도 살아 있으라고 띄운 것일 수 있다.
//     회차가 TURN_CUT_STREAK_MAX 번 잇달아 끊기면 곧바로 부르지 않고 기본 간격 뒤에 부른다(헛도는 회차를 쉬지 않고 되풀이하지 않게).
//     상한은 turn-watch.js 의 TurnWatch·turnLimitsFromEnv 가 정한다.
// genia 확장(index.ts → loop.js)은 이 파일을 읽지 않는다 — 자식 프로세스를 띄우는 바깥 구동기 전용이라 loop.js 와 나눠 둔다.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LoopDriver, checkStop, noneDecisionMessage, projectKeyOf, wakeCheck, wakeCheckMessage, startTurnHeartbeat, watchEvents, workLoopPrompt } from './loop.js'
import { TURN_CUT_STREAK_MAX, TurnWatch, cutNotice, descendantPids, turnLimitsFromEnv } from './turn-watch.js'

const DEFAULT_URL = 'https://genia-works.iacloud.kr/mcp'
// 구동기가 멈출 때 SIGTERM 뒤 남은 프로세스가 끝나기를 기다리는 최대 시간·확인 간격 — 넘기면 SIGKILL 로 끝낸다.
const STOP_GRACE_MS = 2000
const STOP_POLL_MS = 100

/**
 * pid(음수면 그 프로세스 그룹)에 신호를 보낸다(WP-3005) — 닿았으면 true. 이미 없으면(ESRCH) false, 권한이 없으면(EPERM) 프로세스는 있으니 true.
 * 신호 0 은 보내지 않고 존재만 본다.
 */
function signal(pid, sig) {
  try {
    process.kill(pid, sig)
    return true
  } catch (e) {
    return e?.code === 'EPERM'
  }
}

/**
 * 자식이 이끄는 프로세스 그룹 전체에 신호를 보낸다(WP-3005).
 * 왜: 모델이 띄운 셸 명령(테스트 러너·개발 서버)이 자식만 끝나고 고아로 남으면 포트·DB 를 쥔 채 새 세션도 같은 벽에 부딪힌다.
 * 자식은 늘 detached 로 떠 제 그룹을 이끈다(pgid = pid) — 그룹이 없으면 자식도 이미 끝났으니 자식 핸들로 되보내지 않는다. pid 가 없으면(띄우기 실패) 보낼 곳이 없다.
 */
function killGroup(c, sig) {
  if (c.pid) signal(-c.pid, sig)
}

/**
 * pid 의 자손 pid 를 지금 시점으로 잡는다(WP-3005) — `ps -A -o pid=,ppid=` 를 짧은 제한 시간으로 읽어 turn-watch.js 의 descendantPids 로 푼다.
 * 왜: 진짜 opencode·codex 는 셸 도구를 제 프로세스 그룹·세션으로 띄울 수 있어 그룹 신호만으로는 닿지 않는다. 부모가 죽으면 자손이 init 으로
 * 옮겨 더는 찾을 수 없으니 신호를 보내기 전에 잡아 둔다. ps 가 실패하면(없음·시간 넘김 등) 빈 배열 — 그룹 신호만 보낸다.
 * bg-job(scripts/bg-job) 작업은 setsid 로 떠 띄운 셸 도구가 돌아오면 고아(부모 = init)가 되므로 자손으로 잡히지 않는다 — 의도한 것이다
 * (회차를 넘어 살아 있으라고 띄운 백그라운드 작업이라 끊기·종료에도 남긴다).
 */
function snapshotTree(pid) {
  if (!pid) return []
  try {
    const ps = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })
    return descendantPids(ps, pid)
  } catch {
    return []
  }
}

/**
 * 자식의 프로세스 그룹과 미리 잡아 둔 자손 pid 들에 신호를 보낸다(WP-3005) — 제 그룹·세션으로 빠져나간 손자까지 닿게.
 * 이미 끝난 pid(ESRCH)는 무시한다.
 */
function killTree(c, pids, sig) {
  killGroup(c, sig)
  for (const p of pids) signal(p, sig)
}

/** pid(음수면 그룹)에 프로세스가 남아 있는가 — 신호 0 은 존재만 본다. */
const exists = (pid) => signal(pid, 0)

/**
 * 구동기가 멈출 때 자식의 그룹·트리를 끝낸다(WP-3005) — 트리를 잡고 SIGTERM, 최대 STOP_GRACE_MS 동안 STOP_POLL_MS 마다 남았는지 본 뒤
 * 남은 것은 SIGKILL. 곧 process.exit 하므로 이벤트 루프를 못 쓴다 — Atomics.wait 로 동기 대기한다.
 * 직속 자식은 끝나도 이벤트 루프가 거두지 못해 좀비로 남아 있다고 보일 수 있다 — 그때는 유예를 다 기다린 뒤 SIGKILL(좀비에는 효과 없음)로 끝난다.
 */
function stopTree(c) {
  const pid = c.pid
  const tree = snapshotTree(pid)
  killTree(c, tree, 'SIGTERM')
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  const alive = () => (pid && exists(-pid)) || tree.some((p) => exists(p))
  for (let waited = 0; waited < STOP_GRACE_MS && alive(); waited += STOP_POLL_MS) Atomics.wait(sleeper, 0, 0, STOP_POLL_MS)
  killTree(c, tree, 'SIGKILL')
}

/**
 * 바깥 구동기를 띄운다 — process.argv 의 work-loop 인자로 반복을 시작하고 종료 신호까지 돈다.
 *   name:    로그에 쓰는 프로그램 이름(「<name> 를 띄우지 못했습니다」·「<name> 가 <code> 로 끝났습니다」) — codex·opencode.
 *   command: 사용법 안내에 쓰는 칸 명령 이름(gw-codex-loop 등).
 *   setup(ctx): 인자 검사를 통과한 뒤 한 번 불린다. { run, shutdown? } 를 돌려준다.
 *     ctx: { root(플러그인 폴더), log, version(플러그인 버전), mcpUrl, tenant, prompt(loopArgs) → work-loop 프롬프트,
 *            env(extra) → 프로그램에 넘길 환경(지금 환경 + extra(MCP 토큰 등) + 「깨우기는 실행기가」 표시, 사람의 내 토큰은 지운다) }
 *     run(loopArgs, key, turn): 한 회차를 띄우고 { child, finish(code) → 마지막 답 } 을 돌려준다. 진행 요약 로그·대화 이어 받기는 run 이 맡는다.
 *       child 는 detached: true 로 띄운다(unref 는 하지 않는다) — 제 프로세스 그룹을 이끌어야 끊기·종료 때 구동기가 그룹째(손자까지) 신호를 보낸다
 *       (제 그룹·세션으로 빠져나간 손자는 신호 직전에 잡은 프로세스 트리로 닿는다). 정상으로 끝난 회차의 남은 프로세스는 끝내지 않는다.
 *       그룹이 따로라 터미널의 SIGINT·SIGHUP 은 자식에 가지 않는다 — 구동기의 stop 이 그룹에 SIGTERM 을 보내 같은 종료를 지킨다.
 *       turn: { fresh, observe(ev) } — 회차 감독(WP-3005) 계약.
 *         fresh: 직전 회차를 구동기가 끊었으면 true — run 은 argv 를 만들기 전에 저장한 세션·대화를 버리고 새 세션으로 시작한다.
 *         observe(ev): run 이 자식 출력에서 읽은 도구 호출마다 부른다. ev = { kind: 'command'|'invalid'|'tool', text?, output? }(command 의 text 는
 *           명령 원문, output 은 그 출력(있으면) — 메모리에서 비교만 하고 로그에 남기지 않는다. 출력은 해시로만 비교해 명령과 출력이 모두 같을 때만
 *           반복으로 센다). 상한에 걸리면 구동기가 알아서 자식을 끊는다. 도구 호출을 못 읽는 구동기는 안 불러도 된다
 *           (그래도 시간 상한은 구동기가 건다).
 *     ctx.prompt 는 직전 회차를 끊었으면 그 알림(cutNotice)을 프롬프트 맨 앞에 붙인다 — 알림은 끊긴 다음 한 회차에만 쓴다.
 *     shutdown(): 종료 때 정리(임시 폴더 등) — 신호·정상 종료·잡지 못한 예외 어느 쪽이든 한 번 불린다(동기여야 한다 — onceOnExit).
 */
export function runExternalDriver({ name, command, setup }) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const scripts = join(root, 'scripts')
  const version = (() => {
    try {
      return JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version
    } catch {
      return '0'
    }
  })()

  const args = process.argv.slice(2).join(' ').trim()
  const projectKey = projectKeyOf(args)
  if (!projectKey) {
    process.stderr.write(`사용: ${command} <프로젝트 키>\n`)
    process.exit(2)
  }

  const log = (msg) => process.stdout.write(`[${new Date().toISOString()}] ${msg}\n`)

  // 이 칸 신원의 AI 키 — 스크립트와 같은 규칙(gw_identity_key: 세션 선택 > GENIA_WORKS_AS). 값은 메모리에만 두고 출력하지 않는다.
  function readKey() {
    try {
      return execFileSync('sh', ['-c', '. "$1/gw-lib.sh" && gw_identity_key', 'sh', scripts], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      return ''
    }
  }

  const { run, shutdown } = setup({
    root,
    log,
    version,
    mcpUrl: process.env.GENIA_WORKS_MCP_URL || DEFAULT_URL,
    tenant: process.env.GENIA_WORKS_TENANT,
    // 직전 회차를 끊었으면 그 알림을 붙인다 — invoke 가 run 을 부른 뒤 lastCutReason 을 비우므로 끊긴 다음 한 회차에만 쓰인다.
    prompt: (loopArgs) => workLoopPrompt({ skillsDir: join(root, 'skills'), args: loopArgs, notice: lastCutReason === undefined ? undefined : cutNotice(lastCutReason) }),
    env: (extra) => {
      const env = { ...process.env, ...extra, GENIA_WORKS_WAKE_MODE: 'runner', GENIA_WORKS_RUNNER_WAKES: '1' }
      delete env.GENIA_WORKS_TOKEN
      return env
    },
  })

  let child
  let events
  let heartbeat // 지금 턴의 하트비트 — 자식은 동시에 하나라 변수 하나면 된다(WP-2354)
  let exiting = false
  // 회차 감독(WP-3005) — 직전 회차를 끊은 까닭. 있으면 다음 한 회차를 새 세션(fresh)으로 시작하고 프롬프트 앞에 알림을 붙인 뒤 비운다.
  let lastCutReason
  // 잇달아 끊긴 회차 수 — 끊기지 않고 끝난 회차가 오면 0 으로 되돌린다. TURN_CUT_STREAK_MAX 에 이르면 곧바로 다시 부르지 않는다.
  let cutStreak = 0

  function invoke(loopArgs) {
    const key = readKey()
    if (!key) log('AI 키를 찾지 못했습니다 — GENIA_WORKS_AS 와 등록된 키를 확인하세요(work-loop 이 신원 확인에서 멈춥니다)')
    const limits = turnLimitsFromEnv(process.env)
    const watch = new TurnWatch(limits)
    let killTimer
    let closed = false // 이번 회차 자식이 이미 끝났는가 — 늦게 온 끊기(관찰·타이머)가 끝난 회차를 다시 끊지 않게
    // 이번 회차가 새 세션이어야 하는가 — 직전 회차가 끊겼을 때만. 알림(ctx.prompt)·fresh 는 이 한 회차만 쓰고 run 뒤에 비운다.
    const turn = {
      fresh: lastCutReason !== undefined,
      observe: (ev) => {
        const why = watch.observe(ev)
        if (why) cut(why)
      },
    }
    const r = run(loopArgs, key, turn)
    lastCutReason = undefined
    child = r.child
    const c = child
    // 끊을 때 잡은 자식의 자손 pid — 유예 뒤 SIGKILL·close 정리가 같은 목록을 쓴다(그때는 중간 셸이 죽어 자손이 init 으로 옮겨 다시 못 찾는다).
    let tree = []

    // 회차를 끊는다 — 로그 한 줄(명령 원문은 안 남긴다) 뒤 프로세스 트리를 잡고 그룹·트리에 SIGTERM, 유예 안에 안 끝나면 그룹·트리에 SIGKILL
    // (SIGTERM 을 무시하는 자식 대비).
    // 까닭은 watch.reason 에 남는다 — watch 는 까닭을 한 번만 내므로 한 회차에 한 번만 불린다.
    // 이미 끝난 회차면(close 뒤 늦게 온 출력·타이머) 아무것도 하지 않는다 — 끊김으로 잘못 세지 않게.
    function cut(why) {
      if (closed) return
      log(`회차 끊음 — ${why}: 새 세션으로 다시 시작합니다`)
      // 신호보다 먼저 트리를 잡는다 — 신호로 중간 셸이 죽으면 그 자손은 init 으로 옮겨 더는 자식의 자손으로 보이지 않는다.
      tree = snapshotTree(c.pid)
      killTree(c, tree, 'SIGTERM')
      killTimer = setTimeout(() => killTree(c, tree, 'SIGKILL'), limits.killGraceMs)
    }
    // 시간 상한 — 자식이 먼저 끝나면 close 에서 지운다.
    const maxTimer = setTimeout(() => {
      const why = watch.timeReason()
      if (why) cut(why)
    }, limits.maxMs)

    // 턴 동안 10분마다 하트비트 — 자식(실행기) pid 의 세션 상태 파일로 보낸다(WP-2354).
    heartbeat?.stop()
    heartbeat = startTurnHeartbeat({ scriptsDir: scripts, getPid: () => child?.pid })
    c.on('error', (e) => log(`${name} 를 띄우지 못했습니다: ` + e.message))
    c.on('close', (code, signal) => {
      closed = true
      child = undefined
      heartbeat?.stop()
      heartbeat = undefined
      clearTimeout(maxTimer)
      clearTimeout(killTimer)
      const text = r.finish(code)
      // 신호로 끝나면 code 는 null 이다 — OOM(SIGKILL)·바깥 종료가 보이게 신호 이름을 남긴다.
      if (signal) log(`${name} 가 신호 ${signal} 로 끝났습니다`)
      else if (code !== 0) log(`${name} 가 ${code} 로 끝났습니다`)
      if (watch.reason !== undefined) {
        // 끊긴 회차는 직속 자식이 SIGTERM 으로 끝나도 SIGTERM 을 무시한 손자가 그룹·트리에 남을 수 있다 — close 에서 SIGKILL 타이머를 지웠으니
        // 남은 그룹과 끊을 때 잡은 트리를 곧바로 SIGKILL 로 정리한다. 이미 비었으면 ESRCH 라 무시한다(그룹이 남아 있는 동안은 pgid 가 다시
        // 쓰이지 않는다).
        killTree(c, tree, 'SIGKILL')
        // 끊긴 회차 — 답은 버린다(끊기 전 GW-NEXT-CHECK 가 있어도 쓰지 않는다). 다음 회차는 새 세션·알림과 함께 부른다.
        lastCutReason = watch.reason
        cutStreak++
        if (!exiting) afterCut()
        return
      }
      // 끊기지 않고 끝난 회차 — 잇단 끊김 수를 되돌린다.
      cutStreak = 0
      if (text) process.stdout.write(text.trimEnd() + '\n')
      if (exiting) return
      const s = driver.settled(text)
      if (s.action === 'timer') log(`다음 확인 ${Math.round(s.delayMs / 1000)}초 뒤`)
      else if (s.action === 'checking') log('GW-NEXT-CHECK none — 멈출지 상태를 확인합니다')
      // none 확인 결과는 onDecision 이 한 줄로 남긴다.
    })
  }

  /**
   * 끊긴 회차 뒤 다음 회차를 잡는다(WP-3005). settled('') 가 모아 둔 깨움으로 이미 다시 불렀으면('wake') 아무것도 하지 않는다 — 두 번 부르게
   * 되고, 미룬다는 줄도 사실과 달라지므로. 잇달아 TURN_CUT_STREAK_MAX 번 끊겼으면 곧바로 다시 부르지 않는다 — settled('') 가 잡은 기본 간격(20분)
   * 뒤에 부른다. 왜: 같은 벽(멈춘 서버·깨진 환경)에 막힌 회차를 쉬지 않고 되풀이하면 비용만 쓴다. 그 밖에는 곧바로 깨운다.
   */
  function afterCut() {
    const s = driver.settled('')
    if (s.action === 'wake') return
    if (cutStreak >= TURN_CUT_STREAK_MAX) log(`회차가 ${cutStreak}번 잇달아 끊겨 바로 다시 부르지 않고 기본 간격 뒤에 다시 봅니다`)
    else driver.wake()
  }

  const agentDir = process.env.GENIA_WORKS_AGENT_DIR
  const driver = new LoopDriver({
    run: invoke,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h),
    // none 확인(WP-1425) — 신원은 readKey 처럼 GENIA_WORKS_AS 로 본다(프로그램은 구동기의 자식이라 조상 찾기로는 이 칸을 못 찾는다 —
    // loop.js checkStop 설명).
    checkStop: ({ nextCheckAt }) => checkStop({ scriptsDir: scripts, nextCheckAt, identity: 'env' }),
    onDecision: (d) => {
      if (!exiting) log(noneDecisionMessage(d))
    },
    // 타이머가 깨울 때 일이 있는지 먼저 판정한다(WP-2331) — 빈 주기에 work-loop 를 부르지 않는다. AI 폴더(스냅샷을 둘 곳)가 없으면 판정 없이 예전처럼 부른다.
    wakeCheck: agentDir ? () => wakeCheck({ scriptsDir: scripts, agentDir, projectKey }) : undefined,
    onWakeCheck: agentDir
      ? (r) => {
          // 알릴 것이 없으면(일하는 중 none — 리뷰 후속) wakeCheckMessage 가 undefined 다.
          const message = wakeCheckMessage(r)
          if (!exiting && message) log(message)
        }
      : undefined,
  })

  // 구동기 정리는 신호(stop)만이 아니라 정상 종료·잡지 못한 예외로 끝날 때도 한 번 돈다(WP-2913 리뷰 2차 — agy 는 이때 키 항목을 뺀다).
  const cleanup = shutdown && onceOnExit(shutdown)
  // 잡지 못한 예외 등으로 stop 을 거치지 않고 끝날 때도 자식(runner)을 고아로 남기지 않는다(WP-3005) — exit 처리기라 동기로 트리를 잡아
  // 곧바로 SIGKILL 한다(기다릴 수 없다). stop 이 이미 정리했으면 child 가 남아 있어도 신호는 ESRCH 로 무시된다. snapshotTree·killTree 는 던지지 않는다.
  onceOnExit(() => {
    if (child?.pid) killTree(child, snapshotTree(child.pid), 'SIGKILL')
  })

  function stop() {
    exiting = true
    driver.stop()
    // 알림 감시의 재시작을 막고 감시 그룹째 끝낸다.
    events?.stop()
    heartbeat?.stop()
    // 자식은 detached 로 제 그룹을 이끌어 터미널의 SIGINT·SIGHUP 을 받지 않는다 — 그룹·트리째 SIGTERM 을 보내 예전과 같이 함께 끝내고(손자 포함),
    // 곧 process.exit 하므로 최대 2초 동기로 기다린 뒤 남은 것은 SIGKILL 한다 — 구동기만 끝나고 runner 가 고아로 남지 않게(WP-3005).
    if (child) {
      stopTree(child)
      // 이미 정리했다 — exit 처리기가 같은 자식을 다시 잡지 않게 비운다.
      child = undefined
    }
    cleanup?.()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.on('SIGHUP', stop)

  // 알림 감시 — wake 줄은 기록하고 깨우며, fatal 줄(신원·인증 실패)은 기록만 하고 주기 확인으로 돈다. 그 밖에 끝나면 감시가 스스로 다시 뜬다.
  events = watchEvents({
    scriptsDir: scripts,
    agentDir: process.env.GENIA_WORKS_AGENT_DIR,
    projectKey,
    onWake: (line) => {
      log(line)
      driver.wake()
    },
    onFatal: log,
  })
  driver.start(args)
}

/**
 * 프로세스가 어떻게 끝나든 cleanup 을 한 번만 부르도록 'exit' 에 걸고, 직접 부를 수 있는 같은 함수를 돌려준다(WP-2913 리뷰 2차).
 * 'exit' 는 잡지 못한 예외로 죽을 때도(기본 처리기가 스택을 찍은 뒤) 불리므로 uncaughtException 처리기는 걸지 않는다 — 기본 동작을 바꾸지 않게.
 * 'exit' 처리기 안에서는 동기 작업만 도므로 cleanup 은 동기여야 한다.
 */
export function onceOnExit(cleanup, proc = process) {
  let done = false
  const once = () => {
    if (done) return
    done = true
    cleanup()
  }
  proc.on('exit', once)
  return once
}
