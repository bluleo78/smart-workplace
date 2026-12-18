// 바깥 구동기 회차 감독(WP-3005) — 한 회차의 헛돎(같은 명령 반복·잘못된 도구 호출 연속·시간 상한)을 알아채는 순수 함수·감시자.
// 바깥 구동기(genia/external-driver.mjs)만 쓴다 — genia 확장(index.ts → loop.js)은 회차를 끊지 않으므로 loop.js 와 나눠 두어 확장이 읽지 않게 한다.
import { createHash } from 'node:crypto'

// 외부 구동기(opencode·codex·agy)는 Claude Code 와 달리 한 회차가 헛돌아도 끊을 장치가 없어, 같은 명령을 되풀이하거나
// 시간을 끝없이 쓰는 회차가 구동기를 붙잡는다. 아래 상한을 넘기면 구동기가 회차를 끊고 새 세션으로 다시 시작한다.

// 회차 시간 상한(90분)·같은 명령 연속 횟수(8)·잘못된 도구 호출 연속 횟수(5)·SIGTERM 뒤 SIGKILL 까지 유예(10초) 기본값.
export const TURN_MAX_MS = 90 * 60 * 1000
export const TURN_REPEAT_MAX = 8
export const TURN_INVALID_MAX = 5
export const TURN_KILL_GRACE_MS = 10 * 1000
// 잇달아 끊긴 회차가 이 수에 이르면 곧바로 다시 부르지 않고 기본 간격(loop.js 의 DEFAULT_DELAY_MS) 뒤에 부른다 — 같은 벽에 막힌 회차를 쉬지 않고 되풀이하지 않게.
export const TURN_CUT_STREAK_MAX = 3

/**
 * 환경 변수에서 회차 감독 상한을 읽는다. 형식이 틀리면(음수·소수·문자 등) 그 항목만 기본값으로 둔다.
 * - GW_TURN_MAX_MINUTES: 양의 소수(분) — 시간 상한. 짧게 줄여 시험할 수 있게 소수를 허용한다.
 * - GW_TURN_REPEAT_MAX: 2 이상 정수 — 같은 명령 연속 횟수(1 이면 첫 호출부터 끊겨 의미가 없다). sleep·wait 로 기다리는 명령은 이 값의 WAIT_REPEAT_FACTOR(4)배.
 * - GW_TURN_INVALID_MAX: 1 이상 정수 — 잘못된 도구 호출 연속 횟수.
 * - GW_TURN_KILL_GRACE_MS: 0 이상 정수 — SIGTERM 뒤 SIGKILL 까지 기다리는 시간(ms).
 * 돌려주는 값: { maxMs, repeatMax, invalidMax, killGraceMs }. 두 시간 값은 TIMER_MAX_MS 를 넘지 않게 줄인다 — 쓰는 쪽은 그대로 setTimeout 에 건다.
 */
// setTimeout 이 받는 최대 지연(약 24.8일) — 이보다 크면 Node 가 1ms 로 줄여 바로 터지므로, 환경 변수가 큰 값이어도 여기까지만 건다.
const TIMER_MAX_MS = 2147483647

export function turnLimitsFromEnv(env = process.env) {
  // 정수 문자열만 받는다(공백·부호·지수 표기 거부).
  const int = (v, min, dflt) => (/^\d+$/.test(String(v ?? '')) && Number(v) >= min ? Number(v) : dflt)
  const minutes = String(env.GW_TURN_MAX_MINUTES ?? '')
  const validMinutes = /^\d+(\.\d+)?$/.test(minutes) && Number(minutes) > 0
  return {
    // 0.02 * 60000 같은 부동소수 찌꺼기를 없애려 반올림한다.
    maxMs: Math.min(validMinutes ? Math.max(1, Math.round(Number(minutes) * 60000)) : TURN_MAX_MS, TIMER_MAX_MS),
    repeatMax: int(env.GW_TURN_REPEAT_MAX, 2, TURN_REPEAT_MAX),
    invalidMax: int(env.GW_TURN_INVALID_MAX, 1, TURN_INVALID_MAX),
    killGraceMs: Math.min(int(env.GW_TURN_KILL_GRACE_MS, 0, TURN_KILL_GRACE_MS), TIMER_MAX_MS),
  }
}

/**
 * 기다린 뒤 다시 묻는 폴링 명령인가(WP-3005) — `sleep 30 && gh pr checks`·`until …; do sleep 5; done` 처럼 sleep·wait 단계를 낀 명령.
 * 왜: 이런 명령은 기다리는 동안 출력(예: pending)이 한참 같을 수 있는데, 그건 헛도는 게 아니라 CI·배포를 기다리는 정상 흐름이다.
 * 명령 위치에 sleep·usleep·wait 가 올 때만 본다 — 줄 처음, `; & | (` 와 줄바꿈 뒤, do/then/else 뒤, 그리고 셸 스크립트 인자를 여는 따옴표(`-c '`·`-lc "`) 바로 뒤.
 * 따옴표 뒤를 -c·-lc 로 좁힌 까닭: Codex 는 명령을 `/bin/bash -lc 'sleep 30 && gh pr checks 1'` 처럼 셸 한 줄로 감싸 넘기지만, 그 밖의 따옴표
 * (`grep "sleep" src`·`git commit -m "wait for CI"`·`echo 'wait'`)는 낱말이 인자일 뿐이다. 줄바꿈도 명령 구분자라 공백 정규화 전의 원문(여러 줄 명령)에 대해 시험한다.
 * `timeout N cmd` 는 일반 명령에 시간 제한만 건 것이라 넣지 않는다.
 * 기다리는 명령도 아주 같은 출력이 이어지면 헛도는 것이므로 완전히 면제하지 않고 더 높은 상한(WAIT_REPEAT_FACTOR 배)으로 센다.
 */
const WAITING_COMMAND = /(?:^\s*|[;&|(\n]\s*|\b(?:do|then|else)\s+|\s-l?c\s+['"]\s*)(?:sleep|usleep|wait)(?=[\s;&|)'"]|$)/

// 기다리는 명령(WAITING_COMMAND)의 같은 출력 반복 상한은 일반 상한(repeatMax)의 몇 배인가 — `pnpm test || sleep 5` 처럼 같은 실패가 기다림과 함께
// 되풀이되는 회차가 시간 상한(90분)까지 가지 않고 그 훨씬 전에 끊기게 하되, 정상 폴링에는 넉넉한 여유(기본 8 × 4 = 32번)를 준다. GW_TURN_REPEAT_MAX 에서 따라온다.
export const WAIT_REPEAT_FACTOR = 4

/**
 * 한 회차 안의 도구 호출을 지켜보다 헛도는 신호를 알아채는 감시자.
 * 왜: 같은 명령을 계속 되풀이하거나 잘못된 도구 호출만 이어지는 회차는 더 돌려도 나아지지 않아 끊고 새 세션으로 다시 시작하는 편이 낫다.
 * 같은 명령은 명령과 그 출력이 모두 직전 명령 호출과 같을 때만 반복으로 센다 — 출력이 바뀌는 같은 명령(빌드·배포 상태를 기다리며 되묻는
 * 폴링)은 일이 나아가는 중이라 끊지 않는다. 출력은 sha1 해시로만 비교하고 원문은 두지 않는다.
 * sleep·wait 로 기다린 뒤 되묻는 명령(WAITING_COMMAND)은 같은 출력(pending)이 이어져도 일반 상한이 아니라 repeatMax × WAIT_REPEAT_FACTOR 번째에야 끊는다
 * — 기다림 자체는 나아가는 중이지만 끝없이 같은 결과면 그래도 헛도는 것이다.
 * 명령 원문도 출력과 함께 해시로만 비교하고 로그·반환값에 남기지 않는다(비밀이 섞일 수 있다).
 * 한 번 까닭이 정해지면(reason) 이미 끊는 중이므로 그 뒤 호출은 다시 까닭을 내지 않는다.
 */
export class TurnWatch {
  /** @param {{maxMs:number, repeatMax:number, invalidMax:number}} limits */
  constructor({ maxMs, repeatMax, invalidMax }) {
    this.maxMs = maxMs
    this.repeatMax = repeatMax
    this.invalidMax = invalidMax
    /** 끊는 까닭 — 처음 걸린 것 하나만 남는다. */
    this.reason = undefined
    // 직전 명령 호출의 열쇠 — 정규화한 명령과 출력을 함께 sha1 한 것(명령이 아닌 호출 뒤에는 undefined). 원문은 두지 않는다.
    this.lastKey = undefined
    this.commandStreak = 0
    this.invalidStreak = 0
  }

  /**
   * 도구 호출 하나를 센다. kind: 'command'(같은 명령 비교 대상)·'invalid'(잘못된 도구 호출)·'tool'(그 밖).
   * output 은 command 의 출력(있으면) — 없거나 문자열이 아니면 '' 로 본다(출력 없는 호출끼리는 같은 출력).
   * 처음 상한에 걸린 때만 까닭 문장을 돌려주고, 그 전이나 이미 끊는 중이면 undefined.
   */
  observe({ kind, text, output }) {
    // 이미 끊는 중이면 더 세지 않는다.
    if (this.reason !== undefined) return undefined
    // 잘못된 도구 호출은 연속일 때만 센다 — invalid 가 아닌 호출이 끼면 처음부터.
    this.invalidStreak = kind === 'invalid' ? this.invalidStreak + 1 : 0
    if (kind === 'command') {
      const raw = String(text ?? '')
      // 앞뒤 공백을 지우고 연속 공백을 한 칸으로 줄여 같은 명령인지 비교한다.
      const norm = raw.trim().replace(/\s+/g, ' ')
      // 명령과 출력을 한 해시로 비교한다 — 둘 다 같아야 헛도는 반복이다(출력이 바뀌면 폴링이 나아가는 중).
      const key = createHash('sha1')
        .update(norm + '\0' + (typeof output === 'string' ? output : ''))
        .digest('hex')
      this.commandStreak = key === this.lastKey ? this.commandStreak + 1 : 1
      this.lastKey = key
      // 기다림 명령(공백 정규화 전의 원문 — 줄바꿈 포함)은 더 높은 상한으로 센다.
      const repeatLimit = WAITING_COMMAND.test(raw) ? this.repeatMax * WAIT_REPEAT_FACTOR : this.repeatMax
      if (this.commandStreak >= repeatLimit) return (this.reason = `같은 명령 ${repeatLimit}번 반복`)
    } else {
      // 다른 명령은 위에서 1 로 새로 시작하고, 다른 도구·invalid 가 끼면 명령 연속을 끊는다.
      this.commandStreak = 0
      this.lastKey = undefined
    }
    if (this.invalidStreak >= this.invalidMax) return (this.reason = `잘못된 도구 호출 ${this.invalidMax}번 연속`)
    return undefined
  }

  /**
   * 시간 상한을 넘겼을 때 부른다 — 까닭 `시간 상한 <분>분 넘김` 을 reason 에 채워 돌려준다.
   * 이미 다른 까닭으로 끊는 중이면 undefined(까닭을 덮어쓰지 않는다).
   */
  timeReason() {
    if (this.reason !== undefined) return undefined
    return (this.reason = `시간 상한 ${Number((this.maxMs / 60000).toFixed(2))}분 넘김`)
  }
}

/**
 * `ps -A -o pid=,ppid=` 출력에서 root 의 자손 pid(자식·손자…, root 자신은 빼고)를 찾는다(WP-3005).
 * 왜: 진짜 opencode·codex 는 셸 도구를 제 프로세스 그룹·세션으로 띄울 수 있어 그룹 신호(kill(-pid))만으로는 닿지 않는다 —
 * 끊기·종료 직전에 부모-자식 관계로 트리를 잡아 두고 그 pid 들에도 신호를 보낸다. 형식이 틀린 줄은 건너뛴다.
 * 같은 ps 부모 관계 풀이의 셸 판이 scripts/gw-repo(collect_descendants)·scripts/bg-job-heartbeat(bg_reap)에 있고, external-driver.mjs 의 readProcesses 도 같은 ps 를
 * 읽는다 — ps 이식 문제를 고칠 때 네 곳을 함께 본다.
 * 돌려주는 값: 자손 pid 배열(너비 우선 순서). root 가 없거나 자식이 없으면 빈 배열.
 */
export function descendantPids(psText, root) {
  // ppid → 자식 pid 목록
  const children = new Map()
  for (const line of String(psText ?? '').split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 2 || !/^\d+$/.test(cols[0]) || !/^\d+$/.test(cols[1])) continue
    const pid = Number(cols[0])
    const ppid = Number(cols[1])
    if (!children.has(ppid)) children.set(ppid, [])
    children.get(ppid).push(pid)
  }
  const out = []
  // 방문한 pid 는 다시 보지 않는다 — ps 가 찍는 동안 pid 가 다시 쓰여 고리가 생겨도 끝나게.
  const seen = new Set([Number(root)])
  const queue = [Number(root)]
  while (queue.length) {
    for (const c of children.get(queue.shift()) ?? []) {
      if (seen.has(c)) continue
      seen.add(c)
      out.push(c)
      queue.push(c)
    }
  }
  return out
}

/**
 * 직전 회차를 끊은 뒤 새 세션의 프롬프트 맨 앞에 붙일 알림 줄.
 * 왜: 새 세션은 직전 맥락이 없으니, 끊긴 사실을 알리고 이슈에 보고하게 하며 같은 방법을 되풀이하지 않게 한다.
 */
export function cutNotice(reason) {
  return `직전 회차를 구동기가 끊었다(${reason}) — 새 세션이다. 이어 하는 이슈가 있으면 먼저 report_agent_work 로 WORKING, note 「회차 끊음 — ${reason}」 으로 보고하고, 같은 명령을 되풀이하지 말고 다른 방법으로 이어 한다.`
}
