// 바깥 구동기(gw-codex-loop·gw-opencode-loop)의 공용 뼈대(WP-1410) — 두 구동기는 「한 회차를 어떻게 부르는가」(setup 이 돌려주는 run)만 다르고 나머지는 같다:
//   - 인자 검사(프로젝트 키가 없으면 사용법을 알리고 2 로 끝남)·플러그인 버전·로그 형식,
//   - 이 칸 신원의 AI 키 읽기(gw-lib 의 gw_identity_key — 값은 메모리에만 두고 출력하지 않는다),
//   - 반복 상태 기계(loop.js 의 LoopDriver)·none 확인(checkStop)·알림 감시(watchEvents)·종료 신호 처리,
//   - 회차 감독(WP-3005) — 한 회차가 시간 상한을 넘기거나(모든 구동기) run 이 알려 준 도구 호출로 같은 명령 반복·잘못된 호출 연속을 보이면
//     자식의 프로세스 그룹과 프로세스 트리째 끊고(SIGTERM, 유예 뒤 SIGKILL — 모델이 띄운 테스트·개발 서버 같은 손자도 함께. 직속 자식이 먼저
//     끝나도 남은 그룹·트리는 끊을 때부터 센 유예가 다 지난 뒤 SIGKILL 로 정리한다) 다음 회차를 새 세션으로 곧바로 다시 부른다.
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
import { LoopDriver, checkStop, noneDecisionMessage, projectKeyOf, wakeCheck, wakeCheckMessage, startTurnHeartbeat, watchEvents, workLoopPrompt, driverMainDir } from './loop.js'
import { TURN_CUT_STREAK_MAX, TurnWatch, cutNotice, descendantPids, turnLimitsFromEnv } from './turn-watch.js'

const DEFAULT_URL = 'https://genia-works.iacloud.kr/mcp'
// 구동기가 멈출 때 SIGTERM 뒤 남은 프로세스가 끝나기를 기다리는 최대 시간·확인 간격 — 넘기면 SIGKILL 로 끝낸다.
const STOP_GRACE_MS = 2000
const STOP_POLL_MS = 250 // 한 번 볼 때마다 ps 를 부르므로 너무 잦지 않게(최대 8번)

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
 * 지금 도는 프로세스 표를 읽는다(WP-3005) — `ps -A -o pid=,ppid=,pgid=,lstart=,stat=` 를 짧은 제한 시간으로 읽어 { text, rows(pid → 행) } 로 돌려준다.
 * ps 는 UTC·C 로캘로 부른다 — lstart 가 지역 언어·시간대에 따라 달라지면 Date.parse 가 NaN 이 되어 sameProcessStart 가 늘 「같다」고 답해 pid 재사용
 * 확인이 꺼진다. scripts/gw-lib.sh 의 gw_lstart·gw_proc_key 와 같은 규칙이라 둘을 함께 본다(바꿀 때 서로 맞춘다).
 * 행: { pid, ppid, pgid, start(lstart 문자열 — pid 가 다시 쓰였는지 가리는 열쇠), stat }. lstart 는 「Fri Dec 18 12:50:18 2026」처럼 낱말 5개라 앞 3열(숫자)과
 * 마지막 열(stat) 사이를 이어 붙인다 — macOS 와 Linux procps 가 같은 형식을 낸다. 형식이 틀린 줄은 건너뛴다. ps 가 실패하면(없음·시간 넘김 등) undefined.
 */
function readProcesses() {
  let text
  try {
    text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart=,stat='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
      env: { ...process.env, TZ: 'UTC0', LC_ALL: 'C' },
    })
  } catch {
    return undefined
  }
  const rows = new Map()
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 5 || !/^\d+$/.test(cols[0]) || !/^\d+$/.test(cols[1]) || !/^\d+$/.test(cols[2])) continue
    rows.set(Number(cols[0]), { pid: Number(cols[0]), ppid: Number(cols[1]), pgid: Number(cols[2]), start: cols.slice(3, -1).join(' '), stat: cols[cols.length - 1] })
  }
  return { text, rows }
}

/**
 * pid 가 이끄는 그룹과 자손의 모습을 지금 시점으로 잡는다(WP-3005) — { pgid, members(pid → { start, pgid }) }.
 * 왜: 진짜 opencode·codex 는 셸 도구를 제 프로세스 그룹·세션으로 띄울 수 있어 그룹 신호만으로는 닿지 않는다. 부모가 죽으면 자손이 init 으로
 * 옮겨 더는 찾을 수 없으니 신호를 보내기 전에 잡아 둔다. 자손은 turn-watch.js 의 descendantPids 로 풀고, 같은 그룹 구성원(pgid = pid)과 자식 자신도 넣는다.
 * 시작 시각(start)도 함께 적어 둔다 — 유예 뒤 늦은 SIGKILL 이 그 사이 끝나 pid 가 다시 쓰인 남의 프로세스를 쏘지 않게 같은 프로세스인지 가리는 데 쓴다.
 * pid 가 없거나 ps 가 실패하면 members 가 비어 있다 — 그룹 신호만 보내고, 남았는지는 liveMembers 가 신호 0 으로 본다.
 * bg-job(scripts/bg-job) 작업은 setsid 로 떠 띄운 셸 도구가 돌아오면 고아(부모 = init)가 되므로 자손으로 잡히지 않는다 — 의도한 것이다
 * (회차를 넘어 살아 있으라고 띄운 백그라운드 작업이라 끊기·종료에도 남긴다).
 */
function takeSnapshot(pid) {
  const snap = { pgid: pid, members: new Map() }
  if (!pid) return snap
  const ps = readProcesses()
  if (!ps) return snap
  const tree = new Set(descendantPids(ps.text, pid))
  for (const r of ps.rows.values()) {
    if (r.pid === pid || r.pgid === pid || tree.has(r.pid)) snap.members.set(r.pid, { start: r.start, pgid: r.pgid })
  }
  return snap
}

/**
 * 자식의 프로세스 그룹과 미리 잡아 둔 구성원들에 곧바로 신호를 보낸다(WP-3005) — 제 그룹·세션으로 빠져나간 손자까지 닿게.
 * 이미 끝난 pid(ESRCH)는 무시한다. 방금 잡은 스냅샷에 쓰는 것이라 pid 가 다시 쓰였는지는 보지 않는다(유예 뒤 늦은 신호는 killVerified).
 */
function killTree(c, snap, sig) {
  killGroup(c, sig)
  for (const p of snap.members.keys()) signal(p, sig)
}

// 같은 프로세스로 볼 시작 시각 차이의 허용 범위(ms) — Linux procps 는 lstart 를 부팅 시각·클럭 틱에서 셈해 ps 를 부를 때마다 ±1초쯤 흔들릴 수 있다.
const START_TOLERANCE_MS = 2000

/**
 * 스냅샷에 적어 둔 시작 시각(lstart 문자열) 둘이 같은 프로세스의 것인가(WP-3005). 문자열을 그대로 견주면 Linux 에서 ±1초 흔들려 살아 있는 프로세스를
 * 「pid 가 다시 쓰였다」고 잘못 가려 SIGKILL 을 빠뜨릴 수 있으므로, 시각으로 풀어 START_TOLERANCE_MS 안이면 같다고 본다.
 * 풀지 못하면(형식이 낯설다) 같다고 본다 — 확인하지 못해 못 죽이는 쪽보다 죽이는 쪽으로 틀린다.
 */
export function sameProcessStart(a, b) {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isNaN(ta) || Number.isNaN(tb)) return true
  return Math.abs(ta - tb) <= START_TOLERANCE_MS
}

/** pid(음수면 그룹)에 프로세스가 남아 있는가 — 신호 0 은 존재만 본다(좀비도 있다고 본다). */
const exists = (pid) => signal(pid, 0)

/**
 * 스냅샷의 구성원과 그 그룹에 아직 같은 프로세스로 도는(좀비가 아닌) 것을 돌려준다(WP-3005) — [{ pid, pgid }].
 * 같은 프로세스인지는 pid 와 시작 시각이 모두 스냅샷과 같은지로 본다(그 사이 끝난 pid 가 다시 쓰였으면 시작 시각이 달라 빠진다 — sameProcessStart).
 * 스냅샷에 없던 그룹 구성원(pgid 가 스냅샷의 그룹인 것 — 그 사이 새로 뜬 것·잡히기 전에 고아가 된 것)도 센다.
 * 좀비(stat 이 Z 로 시작)는 이미 끝난 것으로 본다 — 구동기가 stop 에서 동기로 기다리는 동안은 이벤트 루프가 직속 자식의 끝남을 거두지 못해 좀비로 남는데,
 * 신호 0 은 좀비도 「있다」고 답해 자식이 이미 끝났어도 유예를 다 기다리게 된다.
 * 스냅샷을 못 잡았거나(구성원 없음) ps 를 못 쓰면 신호 0 으로 구성원·그룹의 존재만 본다(좀비·재사용을 가리지 못하지만 못 알아채는 쪽으로는 틀리지 않는다).
 */
function liveMembers(snap) {
  const live = []
  const ps = readProcesses()
  if (!ps) {
    for (const [p, m] of snap.members) if (exists(p)) live.push({ pid: p, pgid: m.pgid })
    if (live.length === 0 && snap.pgid && exists(-snap.pgid)) live.push({ pid: snap.pgid, pgid: snap.pgid })
    return live
  }
  for (const r of ps.rows.values()) {
    if (r.stat.startsWith('Z')) continue
    const m = snap.members.get(r.pid)
    if ((m && sameProcessStart(m.start, r.start)) || (snap.pgid && r.pgid === snap.pgid)) live.push({ pid: r.pid, pgid: r.pgid })
  }
  return live
}

/**
 * 유예가 지난 뒤의 늦은 SIGKILL(WP-3005) — 지금 도는 그룹 구성원(pgid 가 스냅샷의 그룹인 것)이 하나라도 있으면 그룹(-pgid)째 쏘고, 그룹 밖으로 빠져나간
 * 스냅샷 구성원(트리)은 시작 시각이 같은 같은 프로세스인 것에만 따로 보낸다. 왜: 그룹은 구성원이 남아 있는 동안 pgid 가 다시 쓰이지 않아 안전하지만,
 * 개별 pid 는 유예 동안 끝나 다시 쓰였으면 무관한 프로세스(다른 AI 의 작업·개발 서버)를 죽일 수 있다. 남은 게 없으면 아무것도 쏘지 않는다.
 */
function killVerified(c, snap, sig) {
  const live = liveMembers(snap)
  for (const m of live) signal(m.pid, sig)
  if (live.some((m) => m.pgid === snap.pgid)) killGroup(c, sig)
}

/**
 * 구동기가 멈출 때 자식의 그룹·트리를 끝낸다(WP-3005) — 스냅샷을 잡고 SIGTERM, 최대 STOP_GRACE_MS 동안 STOP_POLL_MS 마다 남았는지 본 뒤
 * 남은 것은 SIGKILL. 곧 process.exit 하므로 이벤트 루프를 못 쓴다 — Atomics.wait 로 동기 대기한다.
 * 남았는지는 스냅샷 구성원과 같은 그룹의 도는(좀비가 아닌) 프로세스로 본다(liveMembers) — 잡히기 전에 고아가 된 그룹 구성원도 유예를 받고, 이벤트 루프가
 * 거두지 못해 좀비로 남은 직속 자식 때문에 늘 유예를 다 기다리는 일은 없다.
 */
function stopTree(c) {
  const snap = takeSnapshot(c.pid)
  killTree(c, snap, 'SIGTERM')
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  const alive = () => liveMembers(snap).length > 0
  for (let waited = 0; waited < STOP_GRACE_MS && alive(); waited += STOP_POLL_MS) Atomics.wait(sleeper, 0, 0, STOP_POLL_MS)
  // 기다린 사이 끝나 pid 가 다시 쓰였을 수 있어 같은 프로세스인지 확인하고 보낸다.
  killVerified(c, snap, 'SIGKILL')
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

  // 시작 때 한 번 MAIN 절대 경로를 구해 프롬프트로 알린다(WP-3038). start-agent 칸은 AI 폴더의 repos/<키> 만 본다 —
  // AI 폴더 자체가 git 저장소면 cwd 로 구한 값은 엉뚱한 저장소일 수 있다(WP-3038 리뷰 후속). 사람이 띄운 구동기만 cwd 로 구한다.
  const mainDir = driverMainDir({
    agentDir: process.env.GENIA_WORKS_AGENT_DIR,
    // agent-project 가 칸에 넣는 폴더 키를 먼저 쓴다(gw-status 와 같다) — 인자는 사람이 친 대소문자 그대로일 수 있다.
    projectKey: process.env.GENIA_WORKS_PROJECT || projectKey,
    cwd: process.cwd(),
  })

  const { run, shutdown } = setup({
    root,
    log,
    version,
    mcpUrl: process.env.GENIA_WORKS_MCP_URL || DEFAULT_URL,
    tenant: process.env.GENIA_WORKS_TENANT,
    // 직전 회차를 끊었으면 그 알림을 붙인다 — invoke 가 run 을 부른 뒤 lastCutReason 을 비우므로 끊긴 다음 한 회차에만 쓰인다.
    prompt: (loopArgs) => workLoopPrompt({ skillsDir: join(root, 'skills'), args: loopArgs, main: mainDir, notice: lastCutReason === undefined ? undefined : cutNotice(lastCutReason) }),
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
  // 끊긴 회차 중 SIGKILL 유예를 기다리는 것들 — { c, snap } 모음. 구동기가 그 사이 끝나면 타이머도 사라지므로 stop·exit 에서 이 목록을
  // SIGKILL 로 마저 정리한다(WP-3005).
  const lingering = new Set()

  function invoke(loopArgs) {
    const key = readKey()
    if (!key) log('AI 키를 찾지 못했습니다 — GENIA_WORKS_AS 와 등록된 키를 확인하세요(work-loop 이 신원 확인에서 멈춥니다)')
    const limits = turnLimitsFromEnv(process.env)
    const watch = new TurnWatch(limits)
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

    // 회차를 끊는다 — 로그 한 줄(명령 원문은 안 남긴다) 뒤 프로세스 트리를 잡고 그룹·트리에 SIGTERM, 유예가 지나면 남은 것에 SIGKILL
    // (SIGTERM 을 무시하거나 느리게 끝나는 자식·손자 대비). SIGKILL 타이머는 직속 자식이 먼저 끝나도 그대로 둔다 — 남은 손자에게도 끊을 때부터 센
    // 유예를 주고, killVerified 는 남은 게 없으면 아무것도 쏘지 않는다.
    // 까닭은 watch.reason 에 남는다 — watch 는 까닭을 한 번만 내므로 한 회차에 한 번만 불린다.
    // 이미 끝난 회차면(close 뒤 늦게 온 출력·타이머) 아무것도 하지 않는다 — 끊김으로 잘못 세지 않게.
    function cut(why) {
      if (closed) return
      log(`회차 끊음 — ${why}: 새 세션으로 다시 시작합니다`)
      // 신호보다 먼저 트리를 잡는다 — 신호로 중간 셸이 죽으면 그 자손은 init 으로 옮겨 더는 자식의 자손으로 보이지 않는다.
      // 잡은 스냅샷은 유예 뒤 SIGKILL 도 같이 쓴다(그때는 중간 셸이 죽어 자손이 init 으로 옮겨 다시 못 찾는다).
      const snap = takeSnapshot(c.pid)
      killTree(c, snap, 'SIGTERM')
      // 구동기가 그 사이 끝나면 타이머도 사라지므로 lingering 에 올려 stop·exit 가 마저 정리하게 한다.
      const entry = { c, snap }
      lingering.add(entry)
      setTimeout(() => {
        lingering.delete(entry)
        killVerified(c, snap, 'SIGKILL')
      }, limits.killGraceMs)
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
      const text = r.finish(code)
      // 신호로 끝나면 code 는 null 이다 — OOM(SIGKILL)·바깥 종료가 보이게 신호 이름을 남긴다.
      if (signal) log(`${name} 가 신호 ${signal} 로 끝났습니다`)
      else if (code !== 0) log(`${name} 가 ${code} 로 끝났습니다`)
      if (watch.reason !== undefined) {
        // 끊긴 회차는 직속 자식이 SIGTERM 으로 끝나도 SIGTERM 을 무시하거나 정리에 시간이 걸리는 손자(테스트 러너·개발 서버)가 그룹·트리에 남을 수 있다 —
        // cut 이 걸어 둔 SIGKILL 타이머가 끊을 때부터 센 유예 뒤에 남은 것을 정리한다(그대로 둔다).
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
  // 곧바로 SIGKILL 한다(기다릴 수 없다). stop 이 이미 정리했으면 child 가 남아 있어도 신호는 ESRCH 로 무시된다. takeSnapshot·killTree 는 던지지 않는다.
  onceOnExit(() => {
    if (child?.pid) killTree(child, takeSnapshot(child.pid), 'SIGKILL')
    reapLingering()
  })

  // 유예를 기다리던 끊긴 회차의 남은 그룹·트리를 곧바로 SIGKILL 로 정리한다 — 구동기가 끝나면 유예 타이머도 사라져 손자가 고아로 남기 때문(WP-3005).
  function reapLingering() {
    for (const { c, snap } of lingering) killVerified(c, snap, 'SIGKILL')
    lingering.clear()
  }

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
    reapLingering()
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
