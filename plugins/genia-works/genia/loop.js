// genia-works 의 Gen:iA Code(genia) 확장이 쓰는 순수 함수·상태 기계 — genia API 를 쓰지 않아 node --test 로 따로 검증한다(WP-1294).
// 알림 감시(watchEvents)만 자식 프로세스를 띄우는데, spawn·kill·타이머를 주입받아 테스트는 가짜로 돈다.
// genia 쪽 연결(이벤트·명령·MCP 등록)은 index.ts 에 두고, 판단은 모두 여기서 한다. Claude Code 의 mod(hooks/register.js)와 lib.js 의 나눔과 같다.
// 알림 감시(watchEvents)는 자식 프로세스를 띄운다 — spawn·kill·타이머는 주입할 수 있게 두어 테스트가 가짜로 돌린다.
import { spawn as nodeSpawn, execFileSync } from 'node:child_process'
import { appendFileSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { isKeyPath, isHeaderScriptCall, toolTargets, containsSecretKey, HEADER_SCRIPT_DENY, KEY_PATH_DENY } from '../hooks/lib.js'

// 다음 확인 간격의 범위·기본값 — work-loop 5번(60초~1시간)과 같다. 줄이 없으면(사람이 끼어들어 끝남 등) 20분 뒤 다시 본다.
export const MIN_DELAY_MS = 60 * 1000
export const MAX_DELAY_MS = 60 * 60 * 1000
export const DEFAULT_DELAY_MS = 20 * 60 * 1000
// 판정 none 이 알린 다음 확인 시각에 맞춰 타이머를 걸 때의 바닥(LoopDriver #noneDelay).
const NONE_AT_FLOOR_MS = 15 * 1000

// genia 에서 보이는 명령 이름 — Claude 플러그인의 /genia-works:login·as·logout 과 같은 일을 한다. genia 확장 명령은 이 이름으로 부른다.
export const GENIA_COMMANDS = { loop: 'gw-loop', login: 'gw-login', as: 'gw-as', logout: 'gw-logout' }

// genia 에서 키 저장소·헤더 스크립트를 막을 때의 문구 — Claude 문구(lib.js 한 곳)의 /genia-works:as 를 genia 명령으로 바꿔 보인다.
export const GENIA_KEY_PATH_DENY = KEY_PATH_DENY.replace(/\/genia-works:as\b/, '/' + GENIA_COMMANDS.as)
export const GENIA_HEADER_SCRIPT_DENY = HEADER_SCRIPT_DENY.replace(/\/genia-works:as\b/, '/' + GENIA_COMMANDS.as)

// 바깥 구동기(OpenCode·Codex) 칸에서 막을 때의 문구(WP-1410) — 그 프로그램에는 신원 전환 명령(/gw-as·/genia-works:as)이 없고, 칸의 신원은
// 구동기가 정한다. 그래서 명령을 안내하지 않고 「직접 다루지 말라」만 알린다.
export const RUNNER_KEY_PATH_DENY = 'genia-works 키 저장소(~/.genia-works)는 열 수 없습니다. 이 칸의 신원과 키는 구동기가 정하니 직접 다루지 마세요.'
export const RUNNER_HEADER_SCRIPT_DENY = 'genia-works 헤더 스크립트는 직접 실행할 수 없습니다 — 이 칸의 신원과 키는 구동기가 정하니 직접 다루지 마세요.'

/**
 * work-loop 의 마지막 줄 「GW-NEXT-CHECK <ISO 시각>|none」 을 읽는다(SKILL.md 「깨우기를 실행기가 맡는 세션」).
 * 돌려주는 값: { kind: 'none' } — 다음 확인을 잡지 않는다(신원 오류·DRAIN·RESTART — LoopDriver 가 checkStop 으로 한 번 더 확인한다),
 *   { kind: 'at', delayMs } — 그 시각까지(60초~1시간으로 자름), { kind: 'missing', delayMs } — 줄이 없거나 시각을 못 읽음(기본 20분).
 * 여러 번 나오면 마지막 것을 쓴다(앞의 것은 중간 설명일 수 있다).
 */
export function parseNextCheck(text, nowMs) {
  const lines = typeof text === 'string' ? text.split(/\r?\n/) : []
  let last
  for (const l of lines) {
    const m = /^\s*`?GW-NEXT-CHECK\s+(\S+?)`?\s*$/.exec(l)
    if (m) last = m[1]
  }
  if (last === undefined) return { kind: 'missing', delayMs: DEFAULT_DELAY_MS }
  if (last.toLowerCase() === 'none') return { kind: 'none' }
  const at = Date.parse(last)
  if (Number.isNaN(at)) return { kind: 'missing', delayMs: DEFAULT_DELAY_MS }
  return { kind: 'at', delayMs: clampDelay(at - nowMs) }
}

/** 다음 확인 간격을 60초~1시간으로 자른다. */
export function clampDelay(ms) {
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, ms))
}

// GW-NEXT-CHECK none 을 받았을 때 멈출지 확인하는 시간 제한(WP-1425) — 신원 확인·상태 보고(gw-status, curl 최대 10초)를 합쳐 이 안에 끝내야 한다.
// 넘기면(네트워크가 매달림 등) 명령을 그룹째 끝내고 멈추지 않는 쪽(잘못 쓴 none)으로 본다 — 구동기가 확인을 기다리다 영영 서지 않게.
export const CHECK_STOP_TIMEOUT_MS = 15 * 1000

/**
 * none 을 받았는데 계속 돌기로 한 것이 연달아 n 번째일 때의 다음 확인 간격 — 기본 20분에서 번마다 두 배(20→40→60분, 1시간으로 자름).
 * 키가 회수돼도 gw-status 는 401·네트워크 실패를 RUN 으로 내므로, 같은 잘못이 되풀이될 때 20분마다 헛돌지 않게 늘린다.
 */
export function noneBackoffDelay(streak) {
  return Math.min(MAX_DELAY_MS, DEFAULT_DELAY_MS * 2 ** Math.max(0, streak))
}

/**
 * work-loop 반복 상태 기계 — 「한 번에 하나만 부른다」·「일하는 중 깨움은 모았다가 끝나면 한 번」·「끝나면 다음 확인을 잡는다」를 맡는다.
 * genia 연결은 주입한다: run(args) — 지금 부르기를 시작한다(쉬는 세션에 /skill:work-loop 넣기), setTimer(fn, ms)·clearTimer(h), now().
 * 선택(WP-1425): checkStop({ nextCheckAt }) — GW-NEXT-CHECK none 을 받았을 때 정말 멈출지 묻는다(Promise<{ stop, reason }>,
 *   보통 아래 checkStop 함수 — 늘 시간 안에 답한다고 믿는다). 계속 돌면 잡을 시각을 넘겨 상태 보고가 서버의 다음 확인 시각을 지우지 않게 한다.
 *   onDecision(decision) — 그 확인 결과(noneDecisionMessage 로 한 줄로 보인다). checkStop 이 없으면 none 은 예전처럼 바로 멈춘다.
 *
 * 흐름: start(args) → 바로 한 번 부름 → settled(text) 에서 다음 확인 시각을 정해 타이머를 건다. 부르는 중에 온 wake() 는 표시만 해 두고,
 * settled 때 표시가 있으면 타이머 대신 바로 다시 부른다(work-loop 4번: 처리 중인 이슈는 끊지 않는다). 쉬는 중 wake() 는 바로 부른다.
 * 사람이 직접 입력해 생긴 실행은 busy() 로 알린다 — 그 사이 타이머·wake 는 settled 까지 기다린다.
 *
 * none 확인(WP-1425): 모델이 규칙(none 은 신원 확인 멈춤·DRAIN·RESTART 에만)을 한 번 틀려도 AI 가 칸을 다시 띄울 때까지 죽지 않게,
 * none 을 받으면 checkStop 으로 상태를 확인한다 — 멈출 까닭(신원 아님·DRAIN·RESTART)이면 멈추고, 그 밖(RUN·확인 실패·시간 초과·reject)이면
 * missing 과 같은 기본 간격(DEFAULT_DELAY_MS)으로 다시 본다(인자를 지우지 않아 알림 wake() 도 계속 받는다). 잘못 쓴 none 이 연달아 오면
 * 간격을 두 배씩 늘린다(noneBackoffDelay) — none 이 아닌 답(at·missing)이나 start() 에서 횟수를 0 으로 되돌린다.
 * 확인은 비동기라 그 사이 start·stop·settled 가 오면 세대 번호(gen)를 올려 늦게 온 결과를 버린다. 쉬는 중 확인 중에 온 wake() 는
 * 진짜 알림(일이 생김)이므로 확인을 버리고 바로 부른다.
 *
 * 판정(WP-2331): wakeCheck() 를 주입하면 타이머가 울릴 때 모델을 부르기 전에 그것으로 일이 있는지 먼저 본다(Promise<{ action: 'none', delayMs }
 * | { action: 'work' }>). none 이면 모델을 부르지 않고 delayMs(60초~1시간으로 자름) 뒤로 타이머만 다시 걸고, work 면 지금처럼 부른다.
 * reject 는 work 로 본다 — 판정 실패로 일을 놓치는 것보다 한 번 더 부르는 편이 낫다. 같은 세대 번호(gen)로 늦게 온 결과를 버린다
 * (그 사이 wake·start·stop·settled 가 오면 그쪽이 더 새롭다). 판정 중 일이 시작되면(busy) work 는 끝난 뒤 한 번(pendingWake), none 은 무시한다.
 * onWakeCheck(결과 + decided: 'timer'|'run'|'pending'|'busy') 는 버려지지 않은 판정마다 한 번 불러 로그용으로 쓴다.
 * 판정 Promise 는 this.checking 에 둔다(테스트가 끝나기를 기다림). wakeCheck 가 없으면 예전처럼 바로 부른다.
 */
export class LoopDriver {
  constructor({ run, setTimer, clearTimer, now = () => Date.now(), checkStop, onDecision, wakeCheck, onWakeCheck }) {
    this.deps = { run, setTimer, clearTimer, now, checkStop, onDecision, wakeCheck, onWakeCheck }
    this.checking = undefined // 타이머 판정(wakeCheck)이 진행 중이면 그 Promise — 판정이 없으면 undefined
    this.args = undefined // 반복 중인 work-loop 인자(없으면 반복하지 않음)
    this.running = false // genia 가 지금 일하는 중(우리가 부른 것이든 사람이 넣은 것이든)
    this.pendingWake = false
    this.timer = undefined
    this.gen = 0 // 세대 번호 — none 확인을 시작할 때와 start·stop·wake·settled 마다 올려, 그 전에 시작한 확인의 결과를 버린다
    this.noneStreak = 0 // 잘못 쓴 none 으로 계속 돌기로 한 연달은 횟수(간격 늘리기용)
  }

  /** 반복 시작 — 인자를 기억하고 바로 한 번 부른다. 이미 일하는 중이면 끝난 뒤 부른다. 진행 중인 none 확인은 버린다. */
  start(args) {
    this.args = args
    this.noneStreak = 0
    this.gen++ // 진행 중인 none 확인은 버린다
    this.#clear()
    if (this.running) this.pendingWake = true
    else this.#invoke()
  }

  /** 반복 그만 — 인자를 비우고 타이머를 지운다(돌고 있는 부르기는 그대로 끝난다). 멈출 까닭이 확인된 GW-NEXT-CHECK none 도 이것으로 멈춘다. */
  stop() {
    this.args = undefined
    this.pendingWake = false
    this.gen++ // 진행 중인 none 확인은 버린다
    this.#clear()
  }

  /**
   * 알림(wake 줄) — 쉬는 중이면 바로 부르고, 일하는 중이면 끝난 뒤 한 번 부른다. 반복 중이 아니면(none 으로 멈춤 포함) 무시한다.
   * 쉬는 중 none 확인 중이면 확인을 버리고 바로 부른다 — 진짜 알림은 할 일이 생겼다는 뜻이라 확인 결과를 기다리지 않는다.
   */
  wake() {
    if (!this.args) return
    if (this.running) {
      this.pendingWake = true
      return
    }
    this.gen++ // 진행 중인 none 확인은 버린다
    this.#clear()
    this.#invoke()
  }

  /** genia 가 일을 시작했다(사람이 넣은 입력 포함) — 그 사이 타이머는 미룬다. */
  busy() {
    this.running = true
  }

  /**
   * genia 가 일을 마쳤다 — 마지막 답(text)에서 다음 확인을 읽어 잡는다. 반환: 이번에 정한 것(테스트·상태 줄용).
   * 'wake' — 모아 둔 깨움으로 바로 다시 부름, 'none' — 멈춤, 'timer' — delayMs 뒤 부름, 'idle' — 반복 중이 아니거나 이미 멈춤,
   * 'checking' — none 을 받아 checkStop 으로 확인하는 중(done: 결정 Promise — 버려진 확인이면 undefined 로 끝난다).
   */
  settled(text) {
    this.running = false
    // 앞서 시작한 none 확인이 있으면 버린다 — 이번 답이 더 새롭다.
    this.gen++
    // 반복 중이 아니면 아무것도 잡지 않는다. GW-NEXT-CHECK none 으로 멈춘 뒤(stop 으로 인자를 비웠다) 사람이 칸에 넣은 입력이 끝나도
    // (그 답엔 줄이 없어 'missing') 여기서 걸려 다시 돌지 않는다 — /gw-loop 를 다시 불러야 재개.
    if (!this.args) return { action: 'idle' }
    const next = parseNextCheck(text, this.deps.now())
    if (next.kind === 'none') {
      if (!this.deps.checkStop) {
        this.stop()
        return { action: 'none' }
      }
      return { action: 'checking', done: this.#checkNone() }
    }
    // none 이 아닌 답이면 잘못 쓴 none 의 연달은 횟수를 되돌린다.
    this.noneStreak = 0
    return this.#schedule(next.delayMs)
  }

  /**
   * 다음 부르기를 잡는다 — 모아 둔 깨움이 있으면 바로, 없으면 delayMs 뒤. settled 와 none 확인(RUN) 결정이 함께 쓴다.
   * 일하는 중이면(none 확인 중 사람이 넣은 일이 시작됨) 잡지 않는다 — 그 일이 끝날 때(settled) 잡는다('busy').
   */
  #schedule(delayMs) {
    if (this.running) return { action: 'busy' }
    if (this.pendingWake) {
      this.pendingWake = false
      this.#clear()
      this.#invoke()
      return { action: 'wake' }
    }
    this.#clear()
    this.timer = this.deps.setTimer(() => {
      this.timer = undefined
      // 타이머가 걸린 뒤 반복을 그만뒀으면(none 포함) 부르지 않는다(지우지 못한 타이머가 남았을 때 대비).
      if (!this.args) return
      if (this.running) this.pendingWake = true
      else if (!this.deps.wakeCheck) this.#invoke()
      else {
        // 끝나면 비운다 — 진행 중일 때만 값이 있게(늦게 끝난 앞 판정이 새 판정을 지우지 않게 같은 Promise 일 때만).
        const p = this.#checkWake().finally(() => {
          if (this.checking === p) this.checking = undefined
        })
        this.checking = p
      }
    }, delayMs)
    return { action: 'timer', delayMs }
  }

  /**
   * none 을 받았을 때 checkStop 으로 멈출지 확인한다. 그 사이 start·stop·wake·settled 가 오면 세대 번호가 바뀌어 결과를 버린다.
   * checkStop 이 reject 하면 멈추지 않는 쪽으로 본다 — 잘못 멈추는 것(조용히 죽음)이 20분 헛도는 것보다 나쁘다.
   */
  #checkNone() {
    this.#clear()
    const gen = ++this.gen
    // 계속 돌기로 하면 잡을 간격 — 확인 전에 정해 상태 보고에 다음 확인 시각으로 넘긴다.
    const delayMs = noneBackoffDelay(this.noneStreak)
    const nextCheckAt = new Date(this.deps.now() + delayMs).toISOString()
    const finish = (result) => (gen === this.gen ? this.#decide(result, delayMs) : undefined)
    return Promise.resolve()
      .then(() => this.deps.checkStop({ nextCheckAt }))
      .then(
        (r) => finish({ stop: Boolean(r?.stop), reason: String(r?.reason ?? '') }),
        () => finish({ stop: false, reason: 'error' }),
      )
  }

  /** none 확인 결과를 반영하고 onDecision 으로 알린다. delayMs — 계속 돌 때 잡을 간격. 반환: { stop, reason, action, delayMs? }. */
  #decide({ stop, reason }, delayMs) {
    let decision
    if (stop) {
      this.stop()
      decision = { stop, reason, action: 'none' }
    } else {
      // 잘못 쓴 none 으로 계속 돈다 — 연달은 횟수를 늘려 다음 none 의 간격을 두 배로 한다.
      this.noneStreak++
      decision = { stop, reason, ...this.#schedule(delayMs) }
    }
    this.deps.onDecision?.(decision)
    return decision
  }

  /**
   * 타이머가 울렸을 때 모델을 부르기 전에 wakeCheck 로 판정한다. 그 사이 start·stop·wake·settled 가 오면 세대 번호가 바뀌어 결과를 버린다.
   * reject 는 work(reason 'error')로 본다. 일하는 중(busy)이면 work 는 pendingWake, none 은 아무것도 하지 않는다.
   * none 이 nextCheckAt(서버에 알린 다음 확인 시각)을 주면 그 시각에 맞춰 타이머를 건다 — 판정에 걸린 시간만큼 늦게 울리지 않게(리뷰 후속).
   * 반영 중 throw(onWakeCheck·run·setTimer)가 나도 루프가 타이머 없이 멈추지 않게 기본 간격으로 다시 건다(리뷰 후속).
   */
  #checkWake() {
    const gen = ++this.gen
    const apply = (r) => {
      if (gen !== this.gen) return
      const none = r.action === 'none'
      let decided = 'run'
      if (none) decided = this.running ? 'busy' : 'timer'
      else if (this.running) decided = 'pending'
      // 판정 결과를 먼저 알린 뒤 움직인다 — 부르기 로그보다 판정 로그가 앞에 오게. 알림은 덤이라 실패해도 움직임은 한다.
      try {
        this.deps.onWakeCheck?.({ ...r, decided })
      } catch {
        // 로그 실패는 판정을 막지 않는다.
      }
      try {
        if (decided === 'timer') this.#schedule(this.#noneDelay(r))
        else if (decided === 'pending') this.pendingWake = true
        else if (decided === 'run') this.#invoke()
      } catch {
        this.#recover()
      }
    }
    return Promise.resolve()
      .then(() => this.deps.wakeCheck())
      .then(
        (r) => apply(r?.action === 'none' ? r : { ...r, action: 'work' }),
        () => apply({ action: 'work', reason: 'error' }),
      )
  }

  /**
   * 판정 none 의 타이머 간격 — nextCheckAt 이 있으면 지금부터 그 시각까지(15초~1시간), 없으면 delayMs 를 60초~1시간으로 자른 값.
   * 아래 15초는 판정이 오래 걸렸거나 시계가 건너뛰어 시각이 이미 지났을 때 판정을 쉬지 않고 되풀이하지 않게 둔 바닥이다.
   */
  #noneDelay(r) {
    const at = Date.parse(r.nextCheckAt ?? '')
    if (!Number.isNaN(at)) return Math.min(MAX_DELAY_MS, Math.max(NONE_AT_FLOOR_MS, at - this.deps.now()))
    return clampDelay(Number.isFinite(r.delayMs) ? r.delayMs : DEFAULT_DELAY_MS)
  }

  /**
   * 판정 반영이 throw 했을 때 — 부르다 실패했으면 일하는 중 표시를 거두고, 걸린 타이머가 없으면 기본 간격으로 다시 건다.
   * 그것마저 실패하면 더 할 수 있는 것이 없다(다음 wake()·start() 가 되살린다).
   */
  #recover() {
    this.running = false
    if (!this.args || this.timer !== undefined) return
    try {
      this.#schedule(DEFAULT_DELAY_MS)
    } catch {
      // 타이머조차 걸 수 없다.
    }
  }

  #invoke() {
    this.running = true
    this.deps.run(this.args)
  }

  #clear() {
    if (this.timer !== undefined) this.deps.clearTimer(this.timer)
    this.timer = undefined
  }
}

/** 확인 명령 하나의 결과 — 종료 코드(시간 초과·실행 실패면 null)와 표준 출력(조금만). 시간 초과면 그룹째 끝낸다. */
function execCommand(cmd, args, { timeoutMs, env }) {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    let timer
    const end = (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout: out })
    }
    let c
    try {
      // 자기 프로세스 그룹으로 띄워 시간 초과 때 그룹째(gw-status 가 부른 curl 까지) 끝낸다. 표준 오류는 버린다(보이지 않는다).
      c = nodeSpawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true, env: { ...process.env, ...env } })
    } catch {
      return end(null)
    }
    c.stdout.on('data', (d) => {
      if (out.length < 4096) out += d
    })
    c.on('error', () => end(null))
    c.on('close', (code) => end(typeof code === 'number' ? code : null))
    timer = setTimeout(() => {
      try {
        process.kill(-c.pid, 'SIGKILL')
      } catch {
        // 이미 끝났다.
      }
      end(null)
    }, timeoutMs)
  })
}

/**
 * gw-status 출력의 첫 줄이 멈출 상태(DRAIN·RESTART)면 그 값, 아니면 undefined — checkStop 과 wakeCheck 가 같은 규칙을 쓴다.
 * HOLD(새 작업만 받지 않음, WP-1514)는 하던 일을 계속하므로 RUN 처럼 멈추지 않는다.
 */
export function stopState(stdout) {
  const desired = String(stdout ?? '').split(/\r?\n/)[0].trim()
  return desired === 'DRAIN' || desired === 'RESTART' ? desired : undefined
}

/**
 * GW-NEXT-CHECK none 을 정말 따를지 확인한다(WP-1425) — LoopDriver 의 checkStop 으로 genia 확장·Codex 구동기가 함께 쓴다.
 * 1. 신원: gw-lib.sh 의 gw_identity_key 가 확실히 실패(0 이 아닌 종료)하면 AI 키 신원이 아니다 → { stop: true, reason: 'identity' }
 *    (work-loop 1번 멈춤과 같은 경우 — 헛도는 루프를 막는다). 키 값은 셸 안에서 /dev/null 로 버리고 종료 코드만 본다.
 *    identity 'session'(genia, 기본) — $0 을 gw-lib.sh 경로로 넘겨 gw_identity 가 같은 폴더의 gw-session-key 로 이 세션의 선택(/gw-as)을 찾게 한다.
 *    identity 'env'(Codex 구동기) — 구동기의 readKey 처럼 $0 을 sh 로 두어 GENIA_WORKS_AS 만 본다. codex 는 구동기의 자식이지 조상이 아니라
 *    세션 찾기(조상 프로세스)가 엉뚱한 바깥 CLI 세션을 볼 수 있기 때문이다.
 * 2. 상태: gw-status IDLE "" <nextCheckAt> 의 첫 줄이 DRAIN·RESTART 면 { stop: true }, 그 밖(RUN·HOLD·빈 값)은 { stop: false, reason: 'RUN' }.
 *    nextCheckAt(계속 돌 때 잡을 시각, ISO)을 함께 보고해 서버의 다음 확인 시각을 지우지 않는다(형식 검사는 gw-status 가 한다).
 * 실행 실패·시간 초과(timeoutMs 안에 둘을 모두 끝내야 한다 — 넘긴 명령은 그룹째 끝낸다)는 { stop: false, reason: 'error'|'timeout' } — 멈추지 않는 쪽.
 * 늘 이 시간 안에 답한다(LoopDriver 는 따로 시간 제한을 두지 않는다). exec(cmd, args, { timeoutMs }) → Promise<{ code: number|null, stdout }> 는 테스트용 주입 자리다.
 */
export async function checkStop({ scriptsDir, nextCheckAt, identity = 'session', exec = execCommand, timeoutMs = CHECK_STOP_TIMEOUT_MS, now = () => Date.now() }) {
  const deadline = now() + timeoutMs
  const left = () => Math.max(1, deadline - now())
  const failed = () => ({ stop: false, reason: deadline <= now() ? 'timeout' : 'error' })
  const idArgs =
    identity === 'env'
      ? ['-c', '. "$1/gw-lib.sh" && gw_identity_key >/dev/null 2>&1', 'sh', scriptsDir]
      : ['-c', '. "$0" && gw_identity_key >/dev/null 2>&1', scriptsDir + '/gw-lib.sh']
  try {
    const id = await exec('sh', idArgs, { timeoutMs: left() })
    if (id.code === null) return failed()
    if (id.code !== 0) return { stop: true, reason: 'identity' }
    const st = await exec(scriptsDir + '/gw-status', nextCheckAt ? ['IDLE', '', nextCheckAt] : ['IDLE'], { timeoutMs: left() })
    if (st.code === null) return failed()
    const desired = stopState(st.stdout)
    if (desired) return { stop: true, reason: desired }
    return { stop: false, reason: 'RUN' }
  } catch {
    return { stop: false, reason: 'error' }
  }
}

/** 깨우기 판정 스크립트(gw-wake-check)의 제한 시간 — 판정 + 다음 시각 보고를 이 안에 끝낸다. */
export const WAKE_CHECK_TIMEOUT_MS = 45 * 1000

/** events.log 에 한 줄 덧붙인다 — 폴더가 없으면 만든다. 기록 실패는 판정을 막지 않으므로 삼킨다. */
function defaultAppend(path, line) {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, line)
}

/**
 * 타이머가 울릴 때 모델을 부르기 전에 일이 있는지 본다(WP-2331) — LoopDriver 의 wakeCheck 로 넘긴다.
 * gw-wake-check check <키> 의 첫 줄을 읽는다: "none same <ISO>" 면 그 시각까지(60초~1시간으로 자름) 부르지 않고(none) 다음 시각을 gw-status IDLE 로 보고,
 * "work …"·"unknown …"·빈 출력·모르는 낱말·시간 초과·실행 실패·throw 는 모두 믿지 않고 깨운다(work) — 일을 놓치는 것이 헛도는 것보다 나쁘다.
 * agentDir(AI 폴더)이 없으면 판정할 수 없어 스크립트를 부르지 않고 work. 결과는 감시 창과 같은 형식(wakecheck <키> <결과> <나머지>)으로 events.log 에 남긴다.
 * 대기열 라벨은 다루지 않는다 — 판정기가 AI 폴더의 라벨을 저장·비교하지 않고 서버가 정한 담당 이슈만 본다(WP-2708).
 * none 이어도 gw-status 가 DRAIN·RESTART 를 돌려주면 work 로 바꾼다 — 모델이 깨어나 GW-NEXT-CHECK none 으로 끝내야 구동기가 멈춘다
 *   (안 깨우면 강제 깨움 6시간 뒤까지 꺼지지 않는다).
 * exec(cmd, args, { timeoutMs, env }) → Promise<{ code, stdout }>, appendLog(path, line) 은 테스트용 주입 자리다.
 */
export async function wakeCheck({ scriptsDir, agentDir, projectKey, exec = execCommand, timeoutMs = WAKE_CHECK_TIMEOUT_MS, now = () => Date.now(), appendLog = defaultAppend }) {
  if (!agentDir) return { action: 'work', reason: 'no-agent-dir' }
  // 프로젝트 키를 못 읽었으면 판정기를 부르지 않는다 — 부르면 인자 오류가 timeout 처럼 기록된다(리뷰 후속).
  if (!projectKey) return { action: 'work', reason: 'no-project' }
  const deadline = now() + timeoutMs
  const left = () => Math.max(1, deadline - now())
  // 기록 한 줄 — 나머지가 비면 끝 공백 없이(감시 창의 note 와 같다).
  const log = (word, rest) => {
    try {
      appendLog(agentDir + '/state/events.log', 'wakecheck ' + projectKey + ' ' + word + (rest ? ' ' + rest : '') + '\n')
    } catch {
      // 기록은 덤이다.
    }
  }
  const work = (reason, word, rest) => {
    log(word, rest)
    return { action: 'work', reason }
  }
  try {
    const r = await exec(scriptsDir + '/gw-wake-check', ['check', projectKey], { timeoutMs: left(), env: { GENIA_WORKS_AGENT_DIR: agentDir } })
    // 실행 실패도 null 이지만 구분하지 않는다 — 어느 쪽이든 판정을 못 얻었다.
    if (r.code === null) return work('timeout', 'unknown', 'timeout')
    const line = String(r.stdout ?? '').split(/\r?\n/)[0].trim()
    const words = line.split(/\s+/)
    if (words[0] === 'none') {
      const at = Date.parse(words[2] ?? '')
      // 다음 확인 시각은 판정을 읽은 지금 한 번 정한다 — 서버에 알린 시각과 타이머가 울릴 시각이 같게(리뷰 후속).
      const nextAt = now() + (Number.isNaN(at) ? DEFAULT_DELAY_MS : clampDelay(at - now()))
      const nextCheckAt = new Date(nextAt).toISOString()
      // 다음 확인 시각을 서버에 알린다. 보고가 실패·throw 해도 판정은 none 을 유지한다(로그도 한 줄).
      // 다만 서버가 DRAIN·RESTART 를 돌려주면 모델을 깨워 멈추게 한다(위 설명).
      let desired = ''
      try {
        const st = await exec(scriptsDir + '/gw-status', ['IDLE', '', nextCheckAt], { timeoutMs: left() })
        desired = stopState(st?.stdout)
      } catch {
        // 보고는 덤이다.
      }
      if (desired) return work('status ' + desired, 'work', 'status-' + desired)
      log('none', words.slice(1).join(' '))
      // 남은 시간 — 판정·보고에 걸린 시간을 뺀다. LoopDriver 는 nextCheckAt 으로 타이머를 건다.
      return { action: 'none', delayMs: Math.max(0, nextAt - now()), reason: 'same', nextCheckAt }
    }
    if (words[0] === 'work' || words[0] === 'unknown') return work(line, words[0], words.slice(1).join(' '))
    return work('unknown-output', 'unknown', line)
  } catch {
    return work('error', 'unknown', 'error')
  }
}

/**
 * 판정 결과(LoopDriver onWakeCheck)를 사람에게 보일 한 줄로 — 키 값은 담지 않는다.
 * 알릴 것이 없으면 undefined — 일하는 중(busy)의 none 은 타이머를 걸지 않으므로 「n분 뒤 다시 판정」이 거짓이 된다(리뷰 후속).
 */
export function wakeCheckMessage(result) {
  if (result.action === 'none' && result.decided !== undefined && result.decided !== 'timer') return undefined
  // 남은 시간이 1분 안이어도 「0분」으로 보이지 않게 1분 바닥을 둔다.
  if (result.action === 'none') return '바뀐 것이 없어 부르지 않습니다 — ' + Math.max(1, Math.round(result.delayMs / 60000)) + '분 뒤 다시 판정'
  // 일하는 중(pending)이면 지금 부르지 않고 그 일이 끝난 뒤 부른다.
  if (result.decided === 'pending') return '깨우기 판정 ' + (result.reason ?? '') + ' — 지금 일이 끝나면 work-loop 를 부릅니다'
  return '깨우기 판정 ' + (result.reason ?? '') + ' — work-loop 를 부릅니다'
}

/** none 확인 결정(LoopDriver onDecision)을 사람에게 보일 한 줄로 — genia 알림·Codex 구동기 로그가 같은 문구를 쓴다. 키 값은 담지 않는다. */
export function noneDecisionMessage(decision) {
  const { reason, action } = decision ?? {}
  if (action === 'none') {
    const why = reason === 'identity' ? 'AI 키 신원이 아님' : '상태 ' + reason
    return `다음 확인을 잡지 않습니다(GW-NEXT-CHECK none, ${why}) — 칸을 다시 띄우면 다시 시작합니다`
  }
  const state = reason === 'RUN' ? '상태가 RUN 이라' : '상태를 확인하지 못해'
  if (action === 'wake') return `GW-NEXT-CHECK none 이지만 ${state} 모아 둔 깨움으로 바로 다시 부릅니다`
  if (action === 'busy') return `GW-NEXT-CHECK none 이지만 ${state} 지금 일이 끝나면 다음 확인을 잡습니다`
  const minutes = Math.round((decision?.delayMs ?? DEFAULT_DELAY_MS) / 60000)
  return `GW-NEXT-CHECK none 이지만 ${state} ${minutes}분 뒤 다시 봅니다`
}

/**
 * 알림 감시 출력 한 줄의 뜻 — 'wake'(깨움) · 'fatal'(「gw-events: …」 — AI 키 신원 아님·인증 실패, 다시 띄우지 않는다) · 'ignore'.
 * agent-events tail(start-agent 칸)과 gw-events(직접 띄운 세션)가 같은 줄 형식을 낸다.
 */
export function classifyEventLine(line) {
  if (/^wake\s/.test(line)) return 'wake'
  if (/^gw-events:/.test(line)) return 'fatal'
  return 'ignore'
}

/**
 * 알림 감시로 띄울 명령 — start-agent 칸(GENIA_WORKS_AGENT_DIR 가 있음)은 감시 창의 기록을 따라가는 agent-events tail,
 * 사람이 직접 띄운 세션은 gw-events. work-loop SKILL.md 「알림으로 깨우기 — 걸기」와 같은 규칙이다.
 */
export function eventsCommand({ scriptsDir, agentDir, projectKey }) {
  return agentDir
    ? [scriptsDir + '/agent-events', 'tail', agentDir, projectKey]
    : [scriptsDir + '/gw-events', projectKey]
}

// 알림 감시가 끝났을 때 다시 띄우기까지 — 감시 창이 늘 붙잡고 있으므로 짧게, 그러나 같은 실패를 쉬지 않고 되풀이하지 않게.
export const EVENTS_RESTART_MS = 30 * 1000

/**
 * 알림 감시 생애 주기 — eventsCommand 로 고른 명령을 자기 프로세스 그룹(detached)으로 띄워 출력 줄을 classifyEventLine 으로 나눈다.
 * wake 줄은 onWake(line), fatal 줄은 onFatal(line) 뒤 다시 띄우지 않는다(work-loop 5번: 주기 확인만). 그 밖의 이유로 끝나면
 * restartMs 뒤 다시 띄운다(shouldRestart() 가 거짓이면 띄우지 않음). stop() 은 재시작을 막고 감시 그룹째(감시가 부른 curl 등까지) 끝낸다.
 * genia 확장(index.ts)과 Codex 구동기(codex/driver.mjs)가 함께 쓴다. spawn·kill·타이머는 테스트용 주입 자리다.
 * 돌려주는 값: { stop(), running } — running 은 지금 감시 프로세스가 떠 있는지(재시작 대기 중·fatal·stop 뒤면 false).
 */
export function watchEvents({
  scriptsDir,
  agentDir,
  projectKey,
  onWake,
  onFatal,
  shouldRestart = () => true,
  restartMs = EVENTS_RESTART_MS,
  spawn = nodeSpawn,
  kill = (pid, signal) => process.kill(pid, signal),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const [cmd, ...args] = eventsCommand({ scriptsDir, agentDir, projectKey })
  let child
  let timer
  let fatal = false
  let stopped = false

  function launch() {
    timer = undefined
    if (child || fatal || stopped) return
    const c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    child = c
    createInterface({ input: c.stdout }).on('line', (line) => {
      const kind = classifyEventLine(line)
      if (kind === 'wake') onWake?.(line)
      else if (kind === 'fatal') {
        // AI 키 신원이 아님·인증 실패 — 다시 띄우지 않는다.
        fatal = true
        onFatal?.(line)
      }
    })
    c.on('exit', () => {
      if (child === c) child = undefined
      if (!fatal && !stopped && shouldRestart()) timer = setTimer(launch, restartMs)
    })
  }

  launch()
  return {
    get running() {
      return Boolean(child)
    },
    stop() {
      stopped = true
      if (timer !== undefined) clearTimer(timer)
      timer = undefined
      if (child?.pid) {
        try {
          kill(-child.pid, 'SIGTERM')
        } catch {
          // 이미 끝났다.
        }
      }
      child = undefined
    },
  }
}

// 턴 하트비트 간격 — 서버가 「살아 있는 세션」으로 보는 기준(10분)보다 길지 않게 10분마다 보낸다(WP-2354).
export const TURN_HEARTBEAT_MS = 10 * 60 * 1000

/**
 * 구동기가 도는 턴(Codex·OpenCode 자식 한 회차) 동안 intervalMs 마다 gw-heartbeat-turn <pid> 를 띄운다(WP-2354).
 * 왜: 이 프로그램들은 Claude Code 와 달리 도구 호출 hook 이 없어, 긴 턴 동안 하트비트가 끊겨 세션이 죽은 것으로 보이기 때문.
 * getPid() 가 undefined 면 그 회는 건너뛰고, 하트비트 실패·spawn 오류는 삼켜 구동기 회차를 막지 않는다. stop() 뒤엔 더 띄우지 않는다.
 * spawn·타이머는 테스트용 주입 자리다. 돌려주는 값: { stop() }.
 */
export function startTurnHeartbeat({
  scriptsDir,
  getPid,
  intervalMs = TURN_HEARTBEAT_MS,
  spawn = nodeSpawn,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let timer
  let stopped = false

  function schedule() {
    timer = setTimer(tick, intervalMs)
    // 타이머가 구동기 종료를 붙잡지 않게 한다(실제 Node 타이머만 unref 가 있다).
    timer?.unref?.()
  }

  function tick() {
    timer = undefined
    if (stopped) return
    try {
      const pid = getPid()
      if (pid !== undefined) {
        const c = spawn(scriptsDir + '/gw-heartbeat-turn', [String(pid)], { stdio: 'ignore' })
        c?.on?.('error', () => {}) // 띄우지 못해도 회차에는 영향이 없다.
      }
    } catch {
      // 삼킨다 — 하트비트는 부가 기능이다.
    }
    if (!stopped) schedule()
  }

  schedule()
  return {
    stop() {
      stopped = true
      if (timer !== undefined) clearTimer(timer)
      timer = undefined
    },
  }
}

/** /gw-loop 인자의 첫 단어(프로젝트 키) — 알림 감시가 그 프로젝트만 보게. 키 형식이 아니면 undefined. */
export function projectKeyOf(args) {
  const first = String(args ?? '').trim().split(/\s+/)[0]
  return /^[A-Za-z0-9_-]+$/.test(first) ? first : undefined
}

// 도구 입력에서 검사할 글 — Claude mod 와 같은 필드(경로·명령) + genia 의 codemode 스크립트(code·script)
// + OpenCode 의 파일 경로(read·write·edit 의 filePath — camelCase 라 mod 의 file_path 에 걸리지 않는다, WP-1410).
const SCRIPT_FIELDS = ['code', 'script', 'filePath']

/**
 * OpenCode apply_patch 의 patchText 에서 고칠 파일 경로만 뽑는다(WP-1410) — 「*** Add/Update/Delete File: 경로」·「*** Move to: 경로」 줄.
 * 패치 본문(바꿀 내용)에 키 저장소가 언급된 것까지 막지 않으려고 머리 줄만 본다(mod 가 content 를 보지 않는 것과 같은 까닭).
 */
function patchTargets(patchText) {
  if (typeof patchText !== 'string') return []
  const out = []
  for (const m of patchText.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) out.push(m[1].trim())
  return out
}

// 경로 표기 정리(WP-2913 리뷰) — `config//mcp_config.json`·`config/./mcp_config.json` 처럼 같은 파일을 다르게 쓴 글도 비밀 경로 판정에 걸리게
// 겹친 `/` 와 `/./` 를 `/` 하나로 접는다. `..` 같은 다른 우회는 막지 못한다(README 의 한계).
const collapseSlashes = (t) => (t.includes('//') || t.includes('/./') ? t.replace(/\/(?:\.?\/)+/g, '/') : t)

// ANSI-C 따옴표(`$'…'`) 안의 한 이스케이프를 푼다(WP-3092) — `body[i]` 는 `\` 다. [푼 글, 다음 읽을 자리] 를 돌려준다.
// 셸(bash)이 푸는 모양을 따른다: `\a \b \e \E \f \n \r \t \v \\ \' \" \?`·`\NNN`(8진 1~3자리)·`\xHH`(1~2)·`\uHHHH`(1~4)·`\UHHHHHHHH`(1~8)·`\cX`.
// 이전엔 `\x`·`\NNN` 만 풀고 `\u`·`\U`·`\c` 는 글자만 남겨, `c$'\u006ci'` 같이 쪼갠 경로가 가드가 보는 글과 셸이 쓰는 경로가 달랐다.
// 자릿수가 모자라거나 모르는 `\X` 는 `\X` 그대로 둔다(셸도 그대로 남긴다). 0x10FFFF 를 넘는 `\U` 값은 글자가 될 수 없어 버린다.
const ANSI_C_SIMPLE = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' }
// `body[from…]` 에서 re 에 맞는 글자가 최대 max 개 이어지는 끝 자리(WP-3092) — 이스케이프마다 클로저를 새로 만들지 않게 밖에 둔다.
const scanDigits = (body, from, max, re) => {
  let j = from
  while (j < body.length && j - from < max && re.test(body[j])) j++
  return j
}
const ansiCEscape = (body, i) => {
  const c = body[i + 1]
  if (c === undefined) return ['\\', i + 1] // 글 끝에 홀로 남은 `\`
  if (Object.hasOwn(ANSI_C_SIMPLE, c)) return [ANSI_C_SIMPLE[c], i + 2]
  // 숫자 이스케이프 — 8진은 `\` 바로 뒤 1~3자리, `\x`·`\u`·`\U` 는 16진 1~2·1~4·1~8자리
  if (c >= '0' && c <= '7') {
    const j = scanDigits(body, i + 1, 3, /[0-7]/)
    return [String.fromCharCode(parseInt(body.slice(i + 1, j), 8) & 0xff), j] // 셸처럼 한 바이트로 접는다
  }
  const hexMax = c === 'x' ? 2 : c === 'u' ? 4 : c === 'U' ? 8 : 0
  if (hexMax) {
    const j = scanDigits(body, i + 2, hexMax, /[0-9a-fA-F]/)
    if (j === i + 2) return ['\\' + c, i + 2] // 16진 자리가 하나도 없으면 셸도 `\x` 를 그대로 둔다
    const code = parseInt(body.slice(i + 2, j), 16)
    return [code > 0x10ffff ? '' : String.fromCodePoint(code), j]
  }
  // `\c\\`·`\c\'` 는 bash 가 4글자를 먹는다 — `\\` 는 `\` 하나로 읽어 0x1c, `\'` 는 이스케이프라 문자열을 닫지 않고 0x1c 뒤 글자 `'` 를 남긴다.
  // 3글자로 읽으면 남은 글자가 뒤 따옴표 짝을 어긋나게 한다(WP-3092 리뷰 5차)
  if (c === 'c' && body[i + 2] === '\\' && (body[i + 3] === '\\' || body[i + 3] === "'")) return ['\x1c' + (body[i + 3] === "'" ? "'" : ''), i + 4]
  if (c === 'c' && i + 2 < body.length && body[i + 2] !== "'") return [String.fromCharCode(body.charCodeAt(i + 2) & 0x1f), i + 3] // 제어 문자 `\cX`
  return ['\\' + c, i + 2] // 모르는 이스케이프는 그대로
}

// 셸이 지우는 따옴표·`\` 를 뺀 글(WP-3082 리뷰 후속, WP-3092 에서 상태 기계로) — 실행기 비밀 경로 판정에서 이름을 쪼갠 글(`antigravity/c"li"`)을 잡으려고 쓴다.
// 왼쪽부터 한 글자씩 읽으며 셸의 따옴표 상태(보통·홑·겹·ANSI-C)를 따라간다. 이전엔 정규식 몇 개로 차례로 지워서, 홑따옴표 안의 `$'`
// (`echo 'x$'; cat c$'\x6ci'`)를 ANSI-C 시작으로 잘못 읽어 뒤 따옴표의 짝이 어긋났고, 겹따옴표 안 `\l` 의 `\` 까지 지웠다(셸은 남긴다).
//  - 보통: `\`+줄바꿈은 둘 다 지우고, `\X` 는 X 만 남긴다. `'`·`"`·`$"`·`$'` 는 각 상태를 연다(따옴표 글자는 지운다).
//  - 홑따옴표: 닫는 `'` 까지 글자 그대로. 겹따옴표: `\` 뒤가 `$`·백틱·`"`·`\` 면 그 글자만, 줄바꿈이면 둘 다 지우고 그 밖은 `\` 를 남긴다.
//  - ANSI-C: 닫는 `'` 까지 ansiCEscape 로 이스케이프를 푼다.
//  - 겹따옴표 안 명령 치환 `$(…)`·백틱(`…`): 셸은 거기서 새 따옴표 맥락을 시작하므로(`"$(cat c'l'i)"` 의 `'l'` 은 따옴표다) 보통 상태로 돌아가
//    닫는 `)`·백틱에서 겹따옴표로 되돌아온다. 되돌아갈 자리는 스택에 쌓는다(치환 안의 겹따옴표·치환 속 치환도 같다).
// 닫히지 않은 따옴표·치환은 글 끝까지 그 상태로 읽는다 — 짝 없는 따옴표로 남은 글을 숨길 수 없게 남은 글도 지운 글로 판정한다.
// 한 번 훑는 선형 처리라 긴 글에서도 느려지지 않는다(느리면 hook 시간 초과로 통과된다). 따옴표·`\` 가 없으면 같은 글을 돌려준다.
// mask(WP-3092): 셸이 펼치지 않는 글자 — 홑따옴표·ANSI-C·`\` 뒤의 `$`·백틱·`{`·`?`·`[`, 겹따옴표 안의 `{`·`?`·`[` — 를 EXP_LITERAL_MASK 로 바꿔 돌려준다.
// 펼침 경로 판정(expandableSecretPath)이 지운 글에서 「따옴표로 막은 `$X`」(`cl\$i`·`'$X'`)를 실제 펼침으로 오탐하지 않게 하려는 것이다.
const EXP_LITERAL_MASK = '\uE000'
// 백틱 치환 안에서 bash 가 먼저 `\` 를 지우는 글자(`\``·`\\`·`\$`) — 홑따옴표 안이어도 짝으로 읽는다(WP-3092 리뷰 6차 코드 리뷰)
const isTickEscape = (t, i) => t[i] === '\\' && (t[i + 1] === '`' || t[i + 1] === '\\' || t[i + 1] === '$')
// tickAware(WP-3092 리뷰 7차): 참이면 「새 읽기」 — `$$` 를 두 글자로 읽고, 백틱 치환 안에서 연 따옴표는 닫는 백틱에서 끝내며(치환 속 `$(` 안이어도),
// 치환 안 `\``·`\\`·`\$` 를 bash 처럼 먼저 푼다. 거짓이면 「앞 읽기」(6f6940277 까지의 읽기) — 주석·heredoc 안 백틱을 치환으로 잘못 보는 글은
// 앞 읽기가, `$$'`·백틱 안 따옴표로 짝을 어긋나게 한 글은 새 읽기가 잡는다. 판정은 두 읽기 중 하나라도 비밀 경로면 막는다.
// commentAware(WP-3092 리뷰 7차 코드 리뷰): 참이면 따옴표 밖 주석(낱말 머리 `#` 부터 줄 끝)과 heredoc 몸(`<<` 뒤 다음 줄부터 끝 표시 줄까지)을
// 글자 그대로 둔다 — bash 는 그 안의 따옴표·백틱을 보지 않는다. 주석의 홀로 선 `'`·백틱이 뒤 명령의 따옴표 짝을 어긋나게 하는 우회를 이 읽기가 잡는다.
// (heredoc 몸이 셸로 다시 들어가는 `sh <<E` 같은 글은 다른 읽기가 몸을 명령으로 읽어 잡는다.)
const HEREDOC_HEAD = /^<<(-?)[ \t]*(['"]?)([A-Za-z0-9_.-]+)\2/
const unquoteText = (t, mask = false, tickAware = true, commentAware = false) => {
  if (!/["'\\]/.test(t)) return t
  const out = []
  // 펼치지 않는 글자 하나를 낸다(mask 일 때만 펼침 글자를 가린다). inDouble: 겹따옴표 안이면 `$`·백틱은 여전히 펼쳐지므로 가리지 않는다.
  const lit = (ch, inDouble) => out.push(mask && (inDouble ? '{?[' : '$`{?[').includes(ch) ? EXP_LITERAL_MASK : ch)
  let state = 'normal' // 'normal' | 'single' | 'double' | 'ansi'
  let ansiNul = false // ANSI-C 안에서 NUL 을 만났다 — bash 는 거기서 그 `$'…'` 의 글을 끝내므로 닫는 `'` 까지 버린다(WP-3092 리뷰 4차)
  // 치환(`$(`·백틱) 안으로 들어가며 쌓는 되돌아갈 자리 — { back: 닫으면 돌아갈 상태, tick: 백틱 치환인가, depth: `$(` 안 안쪽 `(` 깊이 }
  const stack = []
  let ticks = 0 // 스택에 든 백틱 치환 수
  const heredocs = [] // 몸을 아직 읽지 않은 heredoc — { end: 끝 표시, tabs: `<<-` 인가 }
  let hd = null // 맞춘 heredoc 머리
  let i = 0
  while (i < t.length) {
    const ch = t[i]
    if (tickAware && ticks > 0 && ch === '`') {
      // 백틱 치환 안 — bash 는 따옴표·`$(` 를 보지 않고 다음 백틱에서 치환을 끝내므로, 닫히지 않은 따옴표·`$(` 도 여기서 끝난다(WP-3092 리뷰 6·7차).
      // 가장 가까운 백틱 치환까지 스택을 내린다 — 각 자리는 한 번만 내려가므로 선형이다
      out.push(ch)
      let top = stack.pop()
      while (!top.tick) top = stack.pop()
      ticks--
      state = top.back
      ansiNul = false
      i++
    } else if (tickAware && ticks > 0 && state === 'single' && isTickEscape(t, i)) {
      // `'\\`` 의 `\\` 는 `\` 하나이고 그 뒤 백틱이 치환을 닫는다
      lit(t[i + 1], false)
      i += 2
    } else if (state === 'single') {
      if (ch === "'") state = 'normal'
      else lit(ch, false)
      i++
    } else if (state === 'ansi') {
      if (ch === "'") {
        state = 'normal'
        ansiNul = false
        i++
      } else if (ch === '\\') {
        const [text, next] = ansiCEscape(t, i)
        for (const x of text) {
          if (x === '\0') ansiNul = true // `\0`·`\x00`·`\u0000`·`\c@`·`\400` — c$'\0'li 는 셸에서 cli 다
          if (!ansiNul) lit(x, false)
        }
        i = next
      } else {
        if (!ansiNul) lit(ch, false)
        i++
      }
    } else if (state === 'double') {
      if (ch === '"') {
        state = 'normal' // 겹따옴표를 닫으면 그 겹따옴표를 연 맥락(최상위 또는 치환 안)의 보통 상태다
        i++
      } else if (ch === '\\') {
        const n = t[i + 1]
        if (n === '\n') i += 2 // 줄 잇기
        else if (n === '$' || n === '`' || n === '"' || n === '\\') {
          lit(n, false)
          i += 2
        } else {
          out.push(ch) // 그 밖의 `\X` 는 `\` 를 남긴다
          i++
        }
      } else if (ch === '$' && t[i + 1] === '{') {
        out.push('${') // 겹따옴표 안 `${…}` 도 펼쳐진다 — `{` 를 가리면 `c"${X}"i` 를 놓친다(WP-3092 리뷰 4차)
        i += 2
      } else if (ch === '$' && t[i + 1] === '(') {
        out.push('$(')
        stack.push({ back: 'double', tick: false, depth: 0 })
        state = 'normal'
        i += 2
      } else if (ch === '`') {
        out.push(ch)
        stack.push({ back: 'double', tick: true, depth: 0 })
        ticks++
        state = 'normal'
        i++
      } else {
        lit(ch, true)
        i++
      }
    } else if (commentAware && ch === '#' && (i === 0 || /[\s;&|()`]/.test(t[i - 1]))) {
      // 주석 — 줄 끝까지 글자 그대로(따옴표·백틱을 보지 않는다)
      let j = t.indexOf('\n', i)
      if (j < 0) j = t.length
      for (let k = i; k < j; k++) lit(t[k], false)
      i = j
    } else if (commentAware && ch === '<' && t[i + 1] === '<' && t[i + 2] !== '<' && t[i - 1] !== '<' && (hd = HEREDOC_HEAD.exec(t.slice(i, i + 256)))) {
      // heredoc 머리 — 끝 표시를 적어 두고, 이 명령 줄이 끝나는 줄바꿈 뒤 몸을 글자 그대로 둔다(`<<<` 는 here-string 이라 보지 않는다)
      const [head, dash, , end] = hd
      heredocs.push({ end, tabs: dash === '-' })
      for (const x of head) lit(x, false)
      i += head.length
    } else if (commentAware && ch === '\n' && heredocs.length) {
      // 명령 줄 끝 — 쌓인 heredoc 몸을 차례로 글자 그대로 넘긴다(끝 표시 줄까지, 없으면 글 끝까지)
      out.push(ch)
      i++
      for (const h of heredocs) {
        while (i < t.length) {
          let j = t.indexOf('\n', i)
          if (j < 0) j = t.length
          const line = t.slice(i, j)
          for (const x of line) lit(x, false)
          if (j < t.length) out.push('\n')
          i = j + 1
          if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.end) break
        }
      }
      heredocs.length = 0
    } else if (ch === '\\') {
      if (i + 1 < t.length && t[i + 1] !== '\n') lit(t[i + 1], false) // `\X` → X, `\`+줄바꿈·글 끝 `\` 는 지운다
      i += 2
    } else if (ch === "'") {
      state = 'single'
      i++
    } else if (ch === '"') {
      state = 'double'
      i++
    } else if (tickAware && ch === '$' && t[i + 1] === '$') {
      out.push('$$') // `$$`(프로세스 번호) — 뒤 `'`·`"` 는 보통 따옴표다. `$$'` 를 ANSI-C 로 읽으면 따옴표 짝이 어긋난다(WP-3092 리뷰 6차)
      i += 2
    } else if (ch === '$' && t[i + 1] === "'") {
      state = 'ansi'
      i += 2
    } else if (ch === '$' && t[i + 1] === '"') {
      state = 'double'
      i += 2
    } else if (ch === '`') {
      // 보통 상태의 백틱 — 열려 있는 백틱 치환이면 닫고(겹따옴표 안에서 열었다면 겹따옴표로 되돌아간다), 아니면 새 백틱 치환을 연다
      out.push(ch)
      const top = stack[stack.length - 1]
      if (top && top.tick) {
        state = top.back
        stack.pop()
        ticks--
      } else {
        stack.push({ back: 'normal', tick: true, depth: 0 })
        ticks++
      }
      i++
    } else if (ch === '(' || ch === ')') {
      out.push(ch)
      const top = stack[stack.length - 1]
      if (top && !top.tick) {
        if (ch === '(') top.depth++
        else if (top.depth > 0) top.depth--
        else {
          state = top.back // 이 `)` 가 치환을 닫는다
          stack.pop()
        }
      }
      i++
    } else if (ch === '$' && t[i + 1] === '(') {
      // 보통 상태의 `$(` — 안도 보통 상태지만, 안에서 연 따옴표 속 `)` 와 짝이 어긋나지 않게 닫는 자리를 쌓아 둔다
      out.push('$(')
      stack.push({ back: 'normal', tick: false, depth: 0 })
      i += 2
    } else {
      out.push(ch)
      i++
    }
  }
  return out.join('')
}

// 펼침이 든 경로 조각 판정(WP-3092)
// 왜: 셸은 이름 가운데의 중괄호 `{…,…}`·명령 치환 `$(…)`·`${…}`·변수 `$X`·백틱·`?`·`[…]` 를 실행 직전에 펼쳐 실제 경로로 만든다.
//   `/a/antigrav{ity,}/cli/x`·`/a/antigravity/c$(echo l)i/x`·`~/.gem{ini,}/config/x` 는 글자만 보는 AGY_SECRET_PATHS 에 안 걸려
//   Pod 의 구독 토큰(antigravity/cli)·.gemini·mcp_config.json 이 대화로 샐 수 있었다.
// 어떻게: 글을 경로 조각으로 읽고, 펼침 자리를 「아무 글」로 본 패턴으로 만들어 대상 이름(`.gemini`·`mcp_config.json`·`antigravity/cli`)이 될 수 있으면 막는다.
//  - 조각 나눔: `/` 는 조각 끝(다음 조각은 같은 경로), 공백·`;&|<>()=:` 은 경로 끝. 짝 맞춘 `$(…)`·`${…}`·백틱·`{…}` 는 한 덩어리라 안의 `/`·공백은 나누지 않는다.
//  - 펼침: `{…}`(안에 바깥 `,` 나 `..` 가 있을 때만 — 아니면 글자)·`$(…)`·`${…}`·`$이름`·`$숫자`·`$특수`·백틱 → 글자 수 무관(STAR), `?`·`[…]` → 글자 하나(ANY).
//    짝이 안 닫힌 `$(`·`${`·백틱은 글 끝까지 펼침으로 본다(셸이 어떻게 읽든 잡도록). 글롭 `*` 는 펼침이 아니라 글자로 본다 —
//    저장소의 `plugins/genia-works/antigravity/*.mjs` 를 막지 않으려고(README 한계).
//  - 오탐 방지: 앞 조각(`.gemini`·`mcp_config.json`·`antigravity` 자리)의 펼침 밖 글자가 2 미만이면(`$D`·`a$X`) 보지 않는다 — `node $ROOT/cli/index.js` 가 안 걸리게.
//    뒤 조각(`cli` 자리)은 글자 수를 따지지 않는다(`antigravity/c$X`).
// 한 번 훑는 선형 처리 — 짝은 미리 한 번에(스택) 맞추고, 조각은 최소 길이가 대상보다 길면(최대 15) 더는 쌓지 않으며, 맞춤은 정규식이 아니라
// O(대상×조각) 글롭 맞춤이라 `{`·`$(` 수만 번 반복에도 느려지거나 정규식이 폭주하지 않는다(느리면 hook 시간 초과로 통과된다).
const EXP_STAR = 0 // 글자 수 무관한 펼침
const EXP_ANY = 1 // 글자 하나인 펼침(`?`·`[…]`)
const EXP_MAX_LEN = 15 // 보는 대상 이름 중 가장 긴 것(`mcp_config.json`·`antigravity/cli`) — 이보다 긴 조각은 어느 대상도 못 맞춘다
const expNewPiece = () => ({ tokens: [], min: 0, lits: 0, exp: false, dead: false })
// 조각에 글자 하나(펼침 밖) 쌓기 — 최소 길이가 한도를 넘으면 죽은 조각(더는 안 쌓는다)
const expAddLit = (p, ch) => {
  if (p.dead) return
  p.lits++
  p.min++
  if (p.min > EXP_MAX_LEN) p.dead = true
  else p.tokens.push(ch)
}
// 조각에 펼침 쌓기 — 연달아 오는 STAR 는 하나로 합친다
const expAddExp = (p, kind) => {
  if (p.dead) return
  p.exp = true
  if (kind === EXP_ANY) {
    p.min++
    if (p.min > EXP_MAX_LEN) p.dead = true
    else p.tokens.push(EXP_ANY)
  } else if (p.tokens[p.tokens.length - 1] !== EXP_STAR) p.tokens.push(EXP_STAR)
}
// 토큰(글자·STAR·ANY)이 대상 글 전체와 맞는가 — 두 포인터 글롭 맞춤(별에서 되돌아가는 O(대상×토큰))
const expMatch = (tokens, target) => {
  let ti = 0
  let si = 0
  let star = -1
  let mark = 0
  while (si < target.length) {
    const tk = tokens[ti]
    if (ti < tokens.length && tk === EXP_STAR) {
      star = ti++
      mark = si
    } else if (ti < tokens.length && (tk === EXP_ANY || tk === target[si])) {
      ti++
      si++
    } else if (star >= 0) {
      ti = star + 1
      si = ++mark
    } else return false
  }
  while (tokens[ti] === EXP_STAR) ti++
  return ti === tokens.length
}
// 한 경로(조각 목록)가 비밀 이름이 될 수 있는가
const expPathHits = (pieces) => {
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]
    if (p.dead || p.lits < 2) continue // 펼침 밖 글자가 2 미만이면 보지 않는다
    // 앞 조각은 펼침이 아닌 글자로 시작해야 한다 — `$name.json`·`${f}.json`·`${A}ini` 처럼 펼침으로 시작하는 조각은 `mcp_config.json` 등이 될 수 있어도 일상 글(변수 파일 이름)이라 오탐이 커서 보지 않는다(README 한계)
    if (typeof p.tokens[0] !== 'string') continue
    if (p.exp && (expMatch(p.tokens, '.gemini') || expMatch(p.tokens, 'mcp_config.json'))) return true
    const n = pieces[i + 1]
    if (!p.exp && !(n && n.exp)) continue
    if (expMatch(p.tokens, 'antigravity/cli')) return true // 조각 하나에 `/` 까지 든 경우(`antigrav{ity/cli,x}`)
    if (n && !n.dead) {
      // 이은 조각 판정이 `antigravity`+`cli` 따로 맞추기를 포함한다(11+1+3 = EXP_MAX_LEN)
      if (p.min + 1 + n.min <= EXP_MAX_LEN && expMatch([...p.tokens, '/', ...n.tokens], 'antigravity/cli')) return true
    }
  }
  return false
}
const EXP_WORD_END = /[\s;&|<>]/ // 셸 낱말을 끝내는 글자(중괄호 짝 맞춤용)
const EXP_SEP = /[\s;&|<>()=:]/
// 글 t 를 훑어 같은 짝으로 닫히는 자리를 한 번에 찾는다 — close[i] = i 의 짝(`{`→`}`·`$(` 의 `(`→`)`), 없으면 -1. spread[i] = `{`(`${` 아님) 안에 바깥 `,`·`..` 가 있어 펼치는가.
// 중괄호와 괄호는 따로 짝을 맞추고(WP-3092 리뷰), 셸이 글자로만 보는 것은 짝 맞춤에 세지 않는다(WP-3092 리뷰 2차):
//  - `\X`·홑따옴표·겹따옴표·`$'…'` 안의 글자(`\(`·`"("`·`'('`·`"}"`)는 모두 그냥 글자다 — `antigrav{\(,ity}` 의 `\(` 가 뒤 쉼표를 가리지 않는다.
//  - 괄호는 따옴표 밖의 `$(` 만 연다(명령·산술 치환). 맨 `(` 는 세지 않는다. 백틱 안의 쉼표·`..` 도 바깥 것이 아니라 세지 않는다.
// 쉼표·`..` 는 그 중괄호를 연 뒤 열린 `$(`·백틱 안이 아닌 것(바깥)만 센다. 닫히지 않은 따옴표는 글자로 보고 바로 뒤부터 계속 훑는다(주석·heredoc 의 `don't`).
// 따옴표는 한 번 건너뛰는 선형 처리라 긴 글에서도 느려지지 않는다.
// ignoreQuotes 면 따옴표를 그냥 글자로 본다(`\X` 는 그대로 이스케이프) — 주석·heredoc 의 홀로 쓴 따옴표를 뒤의 진짜 따옴표가 우연히 닫아
// 그 사이 중괄호 펼침이 가려지는 글(`# x"⏎cat …antigrav{ity,}/cli/x "y"`)을 이 읽기로 잡는다(WP-3092 리뷰 3차).
// tickAware: unquoteText 와 같은 「새 읽기」(참)·「앞 읽기」(거짓) 가르기(WP-3092 리뷰 7차).
const expPairs = (t, ignoreQuotes = false, tickAware = true) => {
  const n = t.length
  const close = new Int32Array(n).fill(-1)
  const spread = new Uint8Array(n)
  const braces = [] // 열린 `{` 자리
  const braceOpenParens = [] // 그 `{` 를 열 때 열려 있던 `$(` 수
  const braceOpenTick = [] // 그 `{` 를 열 때 백틱 안이었는가
  const parens = [] // 열린 `$(` 의 `(` 자리
  let tick = false
  // 닫는 따옴표를 한 번 못 찾으면 그 뒤로도 없으므로 표시해 둔다 — 홀로 쓴 따옴표 수십만 개에서도 선형(다시 찾으면 제곱이 된다)
  let noSingle = false
  let noDouble = false
  let noAnsi = false
  let tickStray = false // 백틱 치환 안에서 닫히지 않은 따옴표가 있었다
  let tickParens = 0 // 백틱 치환을 열 때 열려 있던 `$(` 수 — 치환이 닫히면 그 안에서 연 `$(` 도 끝난다
  let i = 0
  while (i < n) {
    const c = t[i]
    if (c === '\\') i += 2 // 이스케이프된 글자
    else if (tickAware && c === '$' && t[i + 1] === '$') i += 2 // `$$`(프로세스 번호) — 뒤 `'` 는 ANSI-C 가 아니라 보통 따옴표다(WP-3092 리뷰 6차)
    else if (c === "'" && !noSingle && !ignoreQuotes) {
      // 홑따옴표 — 닫는 `'` 까지 글자. 백틱 치환 안이면 bash 가 다음 백틱에서 치환을 끝내므로 그 앞에서 닫혀야 한다(WP-3092 리뷰 6차)
      let j = i + 1
      // 백틱 치환 안의 `\``·`\\`·`\$` 만 짝으로 건너뛴다 — 그 밖의 `\X` 는 홑따옴표 안 글자라 `'a\'` 는 `\` 뒤 `'` 에서 닫힌다(코드 리뷰)
      const tt = tickAware && tick
      while (j < n && t[j] !== "'" && !(tt && t[j] === '`')) j += tt && isTickEscape(t, j) ? 2 : 1
      if (j >= n) noSingle = true // 닫는 따옴표가 없다 — 이 뒤로도 없으므로 다시 찾지 않는다. 이 `'` 는 글자로 보고 바로 뒤부터 계속 훑는다
      else if (t[j] === '`') tickStray = true // 치환 안에서 닫히지 않았다 — 이 `'` 는 글자로 본다
      i = j < n && t[j] === "'" ? j + 1 : i + 1
    } else if (c === '"' && !noDouble && !ignoreQuotes) {
      let j = i + 1
      while (j < n && t[j] !== '"' && !(tickAware && tick && t[j] === '`')) j += t[j] === '\\' ? 2 : 1
      if (j >= n) noDouble = true // 안 닫힌 `"` 는 글자(# 주석·heredoc 의 홀로 쓴 따옴표가 뒤 펼침을 가리지 않게)
      else if (t[j] === '`') tickStray = true
      i = j < n && t[j] === '"' ? j + 1 : i + 1
    } else if (c === '$' && t[i + 1] === "'" && !noAnsi && !ignoreQuotes) {
      let j = i + 2
      while (j < n && t[j] !== "'" && !(tickAware && tick && t[j] === '`')) j += t[j] === '\\' ? 2 : 1 // ANSI-C 는 `\'` 도 글자
      if (j >= n) noAnsi = true // 안 닫힌 `$'` 도 글자
      else if (t[j] === '`') tickStray = true
      i = j < n && t[j] === "'" ? j + 1 : i + 1
    } else if (c === '`') {
      tick = !tick
      if (tick) tickParens = parens.length
      else if (tickAware) {
        // 닫는 백틱은 치환 안에서 열고 닫지 않은 `$(` 도 끝낸다(WP-3092 리뷰 7차) — 그 안에서 연 중괄호도 함께 버린다
        while (parens.length > tickParens) parens.pop()
        while (braces.length && braceOpenParens[braceOpenParens.length - 1] > parens.length) {
          braces.pop()
          braceOpenParens.pop()
          braceOpenTick.pop()
        }
      }
      i++
    } else if (c === '$' && t[i + 1] === '(') {
      parens.push(i + 1)
      i += 2
    } else if (c === ')') {
      if (parens.length) close[parens.pop()] = i
      // 닫힌 `$(` 안에서 연 중괄호는 밖의 `}` 와 짝이 되지 않는다(WP-3092 최종 리뷰)
      while (braces.length && braceOpenParens[braceOpenParens.length - 1] > parens.length) {
        braces.pop()
        braceOpenParens.pop()
        braceOpenTick.pop()
      }
      i++
    } else if (c === '{') {
      braces.push(i)
      braceOpenParens.push(parens.length)
      braceOpenTick.push(tick)
      i++
    } else if (c === '}') {
      if (braces.length) {
        close[braces.pop()] = i
        braceOpenParens.pop()
        braceOpenTick.pop()
      }
      i++
    } else if (c === ',' || (c === '.' && t[i + 1] === '.')) {
      const top = braces[braces.length - 1]
      // `${X:-a,b}` 의 쉼표는 변수 펼치기 안이라 세지 않는다
      if (top !== undefined && braceOpenParens[braceOpenParens.length - 1] === parens.length && braceOpenTick[braceOpenTick.length - 1] === tick && t[top - 1] !== '$') spread[top] = 1
      i++
    } else if (EXP_WORD_END.test(c)) {
      // 중괄호 펼침은 한 낱말 안에서만 짝이 된다 — 따옴표 밖 공백·`;&|<>` 를 넘는 `{a, ; … ; }` 는 셸에서 그냥 글자다(WP-3092 최종 리뷰).
      // 같은 `$(`·백틱 깊이에서 연 맨 `{`(`${` 는 낱말을 넘을 수 있어 그대로 둔다)만 버린다. 각 `{` 는 한 번만 버려지므로 선형이다.
      while (braces.length) {
        const top = braces[braces.length - 1]
        if (t[top - 1] === '$' || braceOpenParens[braceOpenParens.length - 1] !== parens.length || braceOpenTick[braceOpenTick.length - 1] !== tick) break
        braces.pop()
        braceOpenParens.pop()
        braceOpenTick.pop()
      }
      i++
    } else i++
  }
  return { close, spread, stray: noSingle || noDouble || noAnsi || tickStray } // stray: 짝 없이 남은 따옴표가 있었는가(따옴표 무시 읽기를 할지 정한다)
}
// 따옴표 짝을 믿을 수 없는 글 — 펼침 판정의 따옴표 무시 읽기(expPairs ignoreQuotes)를 이때만 해,
// 짝 맞은 따옴표 안의 글(`git commit -m "fix: .gem{ini,}"`)이 새로 거절되지 않게 한다(WP-3092). 짝 없이 남은 따옴표는 호출부가 expPairs 의 stray 로
// 따로 보고, 이 함수는 짝이 맞아도 믿을 수 없는 두 때를 본다:
//  - 따옴표 밖에 주석(낱말 머리의 `#` — 백틱 치환 머리 포함)이나 heredoc(`<<`)이 있다(따옴표 안의 `#`·`<<` 는 글자다) — 셸은 그 안의 따옴표를 따옴표로 보지 않아, `# don't … # it's` 처럼
//    짝수로 둔 따옴표가 그 사이 명령의 펼침을 가릴 수 있다.
//  - 겹따옴표 안에 `$(`·백틱이 있다 — 치환 안은 새 따옴표 맥락인데 `case` 패턴의 `)` 같은 글을 이 읽기가 치환 끝으로 잘못 볼 수 있다.
const quotesUntrusted = (t, tickAware = true) => {
  // 따옴표 상태(보통·홑·겹)를 따라 읽어, 따옴표 밖의 주석 머리 `#`·heredoc `<<` 만 센다 — 짝 맞은 겹따옴표 안의 `#`(`git commit -m "WP-1 #1: …"`)는
  // 글자라 따옴표를 믿어도 된다(WP-3092 리뷰 5차). 겹따옴표 안 `$(`·백틱은 그대로 믿을 수 없는 때다.
  // q: '' 보통 · "'" 홑 · '"' 겹 · 'a' ANSI-C(`$'…'` — `\` 가 다음 글자를 이스케이프해 `\'` 로 닫히지 않는다, 코드 리뷰)
  let q = ''
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (q === "'") {
      if (c === "'") q = ''
    } else if (q === 'a') {
      if (c === '\\') i++
      else if (c === "'") q = ''
    } else if (q === '"') {
      if (c === '\\') i++
      else if (c === '"') q = ''
      else if (c === '`' || (c === '$' && t[i + 1] === '(')) return true
    } else if (c === '\\') i++
    else if (tickAware && c === '$' && t[i + 1] === '$') i++ // `$$` 뒤 `'` 는 ANSI-C 가 아니다 — $ 를 둘씩 읽어 홀짝을 가른다(WP-3092 리뷰 6차)
    else if (c === '$' && t[i + 1] === "'") {
      q = 'a'
      i++
    } else if (c === "'" || c === '"') q = c
    else if (c === '#' && (i === 0 || /[\s;&|()`]/.test(t[i - 1]))) return true
    else if (c === '<' && t[i + 1] === '<') return true
  }
  return false
}
const EXP_DEPTH = 8 // 치환·중괄호 안을 다시 보는 깊이 한도 — 일은 O(글 길이 × 깊이)라 선형이다
// 각 자리에서 다음 백틱·`]`·경로 끝(EXP_SEP 나 `/`)이 나오는 자리를 오른쪽부터 한 번에 구한다(없으면 글 길이).
// 안쪽을 다시 볼 때 매번 indexOf 로 글 끝까지 찾으면 제곱이 되므로 미리 만들어 둔다.
const expNext = (t) => {
  const n = t.length
  const tick = new Int32Array(n + 1).fill(n)
  const bracket = new Int32Array(n + 1).fill(n)
  const stop = new Int32Array(n + 1).fill(n)
  // 다음 따옴표·`\`·`[` 자리 — `[…]` 의 닫는 `]` 가 따옴표·`\` 로 가려졌거나 안에 `[:lower:]` 같은 이름 클래스가 있는지 보려고
  const special = new Int32Array(n + 1).fill(n)
  for (let i = n - 1; i >= 0; i--) {
    const c = t[i]
    tick[i] = c === '`' ? i : tick[i + 1]
    bracket[i] = c === ']' ? i : bracket[i + 1]
    stop[i] = c === '/' || EXP_SEP.test(c) ? i : stop[i + 1]
    special[i] = c === '"' || c === "'" || c === '\\' || c === '[' ? i : special[i + 1]
  }
  return { tick, bracket, stop, special }
}
// 펼침 경로 판정 — 따옴표를 헤아린 읽기와 따옴표를 글자로 본 읽기 중 하나라도 비밀 경로가 되면 막는다(WP-3092 리뷰 3차).
// 홀로 쓴 따옴표가 뒤 따옴표와 우연히 짝지어 펼침을 가리는 글을 따옴표 무시 읽기가 잡는다 — 따옴표 짝을 믿을 수 없을 때(quotesUntrusted)만. 두 번 훑어도 선형이다.
// 앞 읽기와 새 읽기가 다를 수 있는 글 — 둘은 백틱과 `$$` 에서만 다르게 읽는다. 둘 다 없으면 앞 읽기를 건너뛴다
const tickSensitive = (t) => t.includes('`') || t.includes('$$')
const expandableSecretPath = (t) => {
  // 펼침이 될 만한 글자가 없으면 볼 것이 없다
  if (!/[{$`?[]/.test(t)) return false
  const nx = expNext(t)
  // 새 읽기와 앞 읽기(tickAware) 중 하나라도 비밀 경로면 막는다(WP-3092 리뷰 7차) — 새 따옴표 규칙이 앞 읽기가 막던 글을 다시 열지 않게
  const quoted = /["']/.test(t)
  let untrusted = false
  for (const tickAware of tickSensitive(t) ? [true, false] : [true]) {
    const pairs = expPairs(t, false, tickAware)
    if (expScan(t, pairs, nx, 0, t.length, 0, false)) return true
    // 따옴표 글자가 없으면 따옴표 무시 읽기가 같으므로 다시 훑지 않는다(stray 면 따옴표가 있다)
    untrusted ||= pairs.stray || (quoted && quotesUntrusted(t, tickAware))
  }
  return untrusted && expScan(t, expPairs(t, true), nx, 0, t.length, 0, false)
}
// 짝 정보(close·spread)로 글 t 의 [start, end) 를 경로 조각으로 나눠 비밀 경로가 되는지 본다.
// 바깥 읽기에서 `$(…)`·`${…}`·백틱·펼치는 `{…,…}` 는 「아무 글」 한 덩어리지만, 그 안도 따로 명령 글로 다시 본다(WP-3092 최종 리뷰) —
// `echo $(cat /a/antigrav{ity,}/cli/x)`·`cat {/a/antigrav{ity,}/cli/x,y}` 처럼 치환·중괄호로 감싼 명령을 잡으려고. 중괄호 안(alt)은
// 바깥 쉼표가 갈래를 나누므로 경로 끝으로 본다. 깊이 EXP_DEPTH 까지만 다시 본다.
const expScan = (t, pairs, nx, start, end, depth, alt) => {
  const { close, spread } = pairs
  // 짝이 [start, end) 안에서 닫히면 그 자리, 아니면 -1(안 닫힘 — 이 구간 끝까지 펼침)
  const closeIn = (k) => (close[k] >= 0 && close[k] < end ? close[k] : -1)
  // 안쪽 [s, e) 를 다시 본다(깊이 한도 안에서만)
  const inner = (s, e, isAlt) => depth < EXP_DEPTH && s < e && expScan(t, pairs, nx, s, e, depth + 1, isAlt)
  let pieces = []
  let cur = expNewPiece()
  let i = start
  while (i < end) {
    const c = t[i]
    if (c === '/') {
      pieces.push(cur)
      cur = expNewPiece()
      i++
    } else if (EXP_SEP.test(c) || (alt && c === ',')) {
      pieces.push(cur)
      if (expPathHits(pieces)) return true
      pieces = []
      cur = expNewPiece()
      i++
    } else if (c === '$') {
      const n = i + 1 < end ? t[i + 1] : undefined
      if (n === '(' || n === '{') {
        expAddExp(cur, EXP_STAR)
        const j = closeIn(i + 1)
        if (inner(i + 2, j >= 0 ? j : end, false)) return true
        i = j >= 0 ? j + 1 : end // 안 닫히면 구간 끝까지
      } else if (n !== undefined && /[A-Za-z_]/.test(n)) {
        expAddExp(cur, EXP_STAR)
        i += 2
        while (i < end && /[A-Za-z0-9_]/.test(t[i])) i++
      } else if (n !== undefined && /[0-9@*#?$!-]/.test(n)) {
        expAddExp(cur, EXP_STAR)
        i += 2
      } else {
        expAddLit(cur, c)
        i++
      }
    } else if (c === '`') {
      expAddExp(cur, EXP_STAR)
      const j = nx.tick[i + 1] < end ? nx.tick[i + 1] : -1
      if (inner(i + 1, j >= 0 ? j : end, false)) return true
      i = j >= 0 ? j + 1 : end
    } else if (c === '{') {
      const j = closeIn(i)
      if (j >= 0 && spread[i]) {
        expAddExp(cur, EXP_STAR)
        if (inner(i + 1, j, true)) return true
        i = j + 1
      } else {
        expAddLit(cur, c)
        i++
      }
    } else if (c === '?') {
      expAddExp(cur, EXP_ANY)
      i++
    } else if (c === '[') {
      // `[]` 는 글자 클래스가 아니다 — 안에 한 글자 이상. 같은 낱말·같은 경로 조각 안의 `]` 와만 짝이 된다(공백·`;`·`/` 를 넘지 않는다, WP-3092 최종 리뷰)
      // 첫 글자(부정 `!`·`^` 뒤라면 그다음 글자)의 `]` 는 클래스 글자다(`[]a]`·`[!]x]`, 코드 리뷰)
      const first = i + 1 < end && (t[i + 1] === '!' || t[i + 1] === '^') ? i + 3 : i + 2
      const j = first <= end ? nx.bracket[first] : end
      // 안에 `[` 가 있으면 `[:lower:]`·`[=a=]`·`[.a.]` 같은 이름 클래스일 수 있다 — 셸은 이름 안의 `]` 로 닫지 않고 짝 `:]` 뒤 `]` 에서 닫는다
      // (`c[[:lower:]]i` 는 `cli` 와 맞는다). 따옴표 갈래와 같이 남은 조각을 「아무 글」로 본다(WP-3092 리뷰 5차)
      if (j < end && nx.special[i + 1] < j) {
        // 클래스 안에 따옴표·`\` 가 있다 — 셸은 따옴표 안·`\` 뒤 `]` 로 클래스를 닫지 않아(`c[l"]"]i` 는 `cli` 와 맞는다) 어디서 닫히는지
        // 따지기 애매하다. 이 경로 조각의 남은 글을 통째로 「아무 글」로 보아 막는 쪽으로 기운다(WP-3092 리뷰 4차)
        // 따옴표 안의 공백·`;`(`c[l" "]i`)도 클래스 글자라 경로 끝보다 먼저 본다(코드 리뷰). 건너뛴 글은 따로 명령으로 다시 본다(그 안의 `$(`·백틱).
        expAddExp(cur, EXP_STAR)
        const k = Math.min(nx.stop[i + 1], end)
        if (inner(i + 1, k, false)) return true
        i = k
      } else if (j >= end || nx.stop[i + 1] < j) {
        expAddLit(cur, c)
        i++
      } else {
        expAddExp(cur, EXP_ANY)
        i = j + 1
      }
    } else {
      expAddLit(cur, c) // `*` 도 글자다(글롭은 펼침으로 보지 않는다)
      i++
    }
  }
  pieces.push(cur)
  return expPathHits(pieces)
}

// agy 가 건드리면 안 되는 곳(WP-2913) — antigravity 일 때만 본다. 읽히면 대화로 새므로 키 저장소처럼 막는다.
// ~/.gemini 아래 전부와 폴더 자체를 막고 .gemini/config/plugins/… 만 둔다(에이전트가 그 아래 스킬 파일을 읽는다). 그 안에
// mcp_config.json(이 칸의 MCP 키 값)·hooks.json·구독 로그인 토큰과 대화 기록(antigravity-cli)이 있다.
// 「.gemini 뒤가 /config/plugins/ 가 아니면 막는다」로 두어 파일·폴더 이름을 글롭·따옴표·중괄호로 쓴 글(`.gemini/c*/…`·`.gemini/co"nfig"/…`·
// `config/{mcp_config,x}.json`·`grep -r … ~/.gemini`)도 걸린다(WP-2913 리뷰). 폴더 이름 자체를 글롭·따옴표로 쓴 글(`~/.gem*/`·`~/.gem"ini"/`)은
// .gemini 로 읽히지 않으므로, 키 파일 이름 mcp_config.json 은 경로 없이 이름만 나와도 막는다(`find ~ -name mcp_config.json` 포함 — WP-2913 리뷰 2차).
// `config/plugins/../` 같은 경로 우회와 파일 이름까지 글롭·따옴표로 쓴 글(`mcp_conf*.json`)은 막지 못한다(README 한계).
// Pod 에서 `~/.gemini/antigravity-cli` 는 `$AI_DIR/antigravity/cli` 로 가는 링크라 실제 경로로 부르면 .gemini 글자가 없다(WP-3082). 그래서
// ① 실제 경로 `antigravity/cli`(바로 뒤를 중괄호·`$`·백틱으로 펼친 글 포함)를 막는다 — 앞 글자가 `-` 면 걸리지 않아 저장소의 `apps/workplace-agent-antigravity/…` 는 읽는다.
//   따옴표·`\` 로 쪼갠 글(`c"li"`·`c\li`·`antigrav"ity"`)은 그 글자를 지운 글로도 판정해 잡는다(unquoteText, WP-3082 리뷰 후속).
// ② 토큰 파일 이름은 앞부분 `antigravity-oauth` 만 나와도 막는다 — `cd …/antigravity && cat cli/<토큰>` 처럼 나뉜 경로를 잡으려고. 남은 우회는 README 한계.
const AGY_SECRET_PATHS = [/\.gemini(?!\/config\/plugins\/)(?:$|[^\w-])/, /mcp_config\.json/, /(?:^|[^\w-])antigravity\/(?:cli(?:$|[^\w-])|[{$`])/, /antigravity-oauth/]

// agy 의 도구 출력 파일(WP-3055) — agy 는 긴 도구 응답을 `~/.gemini/<…>/.system_generated/steps/<n>/output.txt` 로 돌려 두고 그 파일을 읽어 이어 가므로,
// 위 .gemini 전체 차단에서 이 파일 하나만 뺀다(키 저장소·헤더 스크립트 판정은 그대로). 세 겹으로 좁힌다:
// ① 글 모양 — 시작은 `~/`·`$HOME/`·`${HOME}/`·절대 경로이고 그 앞은 글 시작·공백뿐, 뒤도 글 끝·공백뿐이다(리뷰 2 — 따옴표·`=`·다른 글자에 붙은
//    경로는 셸이 `~`·`$HOME` 을 풀지 않거나 다른 경로로 읽으므로 가드가 확인한 파일과 셸이 읽는 파일이 달라진다). 폴더 조각은 `.`·`..` 가 아니고,
//    뒤가 `/` 인 상위 우회·글롭·중괄호는 모양에 맞지 않는다. 앞 절대 경로 조각은 `@`·`+` 가 든 HOME(`/work/agents/<이메일>`)도 받되(리뷰 3)
//    셸 특수 글자는 받지 않고, `.gemini` 가 될 수 없게 해 긴 글에서도 판정이 느려지지 않는다(느려지면 hook 시간 초과로 통과된다).
// ② 판정 때 실제 파일 — 일반 파일이고 .gemini 아래에 링크가 없어야 한다(agyAllowedFile, 링크로 바꾼 output.txt·없는 파일 만들기 막기).
//    다만 agy 의 데이터 폴더 `~/.gemini/antigravity-cli` 는 Pod 엔트리포인트가 `$AI_DIR/antigravity/cli` 로 잇는 링크이고, 도구 출력 파일은 그 아래
//    `brain/<대화 id>/.system_generated/steps/<n>/output.txt` 에 있다(agy 1.5.32 바이너리 안내문 `<appDataDir>/brain/<conversation-id>/.system_generated/…`,
//    CLI appDataDir = `~/.gemini/antigravity-cli/`). 그 링크 하나만 받아 주고 링크가 가리키는 실제 폴더 안에서는 다시 링크가 없어야 한다(리뷰 1).
// ③ 읽기 호출만 — 판정 뒤에 셸이 돌므로 한 명령 안의 `ln -sf … && cat …`·쓰기는 ② 로 못 막는다. 읽기 도구이거나 셸 연산자·치환·리다이렉트 없는
//    읽기 명령 하나(sed 는 -i·w 로 쓸 수 있어 뺀다)일 때만 허용한다. 셸 명령에서는 따옴표 안에 든 경로는 허용하지 않는다(리뷰 2 —
//    `"x ~/…"` 처럼 공백 뒤라도 따옴표 안이면 셸은 한 덩어리 글자로 읽는다).
const AGY_ALLOW_PATH = /(?<!\S)(?:~\/|\$HOME\/|\$\{HOME\}\/|\/(?:(?!\.{1,2}\/|\.gemini\/)[^\s/'"`;&|<>()$\\{}*?[\]!#]+\/)*)\.gemini\/(?:(?!\.{1,2}\/)[\w.-]+\/)*\.system_generated\/steps\/\d+\/output\.txt(?!\S)/g
const AGY_READ_TOOLS = new Set(['view_file', 'read_file', 'read'])
// agy 의 데이터 폴더 — Pod 에서는 영속 폴더로 가는 링크다(apps/workplace-agent-antigravity/bin/lib-antigravity.sh antigravity_env).
const AGY_DATA_DIR = '/.gemini/antigravity-cli'
const AGY_READ_COMMAND = /^\s*(?:cat|head|tail|wc|nl|grep)(?:\s[^;&|<>`$\\(){}\n\r]*)?$/

// ② — HOME 등 .gemini 위가 링크인 것은 괜찮다(Pod 의 HOME 이 링크여도 허용이 듣게). 없거나 오류면 false 라 그대로 막힌다.
function agyAllowedFile(matched) {
  const p = matched.replace(/^(?:~|\$HOME|\$\{HOME\})\//, () => homedir().replace(/\/+$/, '') + '/')
  const base = p.slice(0, p.indexOf('/.gemini/'))
  try {
    // 하드 링크(nlink > 1)는 다른 파일(토큰)과 같은 내용일 수 있어 받지 않는다 — agy 가 만드는 출력 파일은 링크가 하나다(자체 리뷰).
    const st = lstatSync(p)
    if (!st.isFile() || st.nlink > 1) return false
    const real = realpathSync(p)
    const realBase = realpathSync(base || '/')
    if (real === join(realBase, p.slice(base.length))) return true
    // agy 데이터 폴더 링크(~/.gemini/antigravity-cli → 실제 폴더) 하나만 받는다 — .gemini 자체는 링크가 아니고, 링크가 가리키는 실제 폴더 안에는 링크가 없어야 한다.
    const dataDir = base + AGY_DATA_DIR
    if (!p.startsWith(dataDir + '/')) return false
    const realGemini = join(realBase, '.gemini')
    if (realpathSync(base + '/.gemini') !== realGemini) return false
    // 링크 대상도 확인한다(WP-3082) — 링크를 ~/.gemini 안이나 키 저장소·엉뚱한 폴더로 바꿔 두면 그 아래 output.txt 라는 이름의 파일로
    // 거기 든 내용을 읽을 수 있다. 엔트리포인트가 정한 `$AI_DIR/antigravity/cli` 모양(…/antigravity/cli)일 때만 받는다 —
    // 가드 프로세스에는 AI_DIR 가 없어(엔트리포인트가 내보내지 않음) 경로 모양으로 본다. ~/.gemini 아래나 키 저장소 경로면 받지 않는다.
    const realData = realpathSync(dataDir)
    if (!realData.endsWith('/antigravity/cli')) return false
    if (realData.startsWith(realGemini + '/')) return false
    if (isKeyPath(realData)) return false
    return real === join(realData, p.slice(dataDir.length))
  } catch {
    return false
  }
}

// 허용을 볼 글의 상한 — 도구 출력 파일을 읽는 호출은 짧다. 넘으면 허용하지 않고 원래 글로 판정해, 긴 글로 hook 시간(10초)을 넘겨
// 판정 없이 통과되는 길을 막는다(자체 리뷰 — 경로를 수천 번 되풀이한 글이 판정을 느리게 했다).
const AGY_ALLOW_MAX_TEXT = 16_384
const AGY_ALLOW_MAX_MATCHES = 8

// 글의 각 자리가 셸 따옴표('…'·"…") 안인지 한 번 훑어 표로 만든다 — ③ 의 읽기 명령에는 \ 가 없으므로 따옴표 짝만 센다.
// 읽기 도구의 경로 인자는 셸을 거치지 않지만, 따옴표 든 경로가 그 자리에 올 일이 없어 같이 막아도 잃는 것이 없다.
function shellQuoteMask(text) {
  const inside = new Uint8Array(text.length)
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      inside[i] = 1
      if (c === quote) quote = ''
    } else if (c === "'" || c === '"') {
      quote = c
      inside[i] = 1
    }
  }
  return inside
}

// AGY_ALLOW_PATH 에 맞고 따옴표 밖인 경로를 공백으로 지운다 — allowed(경로) 가 true 인 것만. 상한을 넘는 글·매치는 지우지 않는다(그대로 막힌다).
// 따옴표 표는 첫 매치에서야 만든다(매치 없는 글에 표를 만들지 않게).
function stripAllowedPaths(text, allowed) {
  if (text.length > AGY_ALLOW_MAX_TEXT) return text
  let inside
  let n = 0
  return text.replace(AGY_ALLOW_PATH, (m, at) => {
    inside ??= shellQuoteMask(text)
    return ++n <= AGY_ALLOW_MAX_MATCHES && !inside[at] && allowed(m) ? ' ' : m
  })
}

// ③ 판정용 — 홑따옴표 안(셸이 아무것도 풀지 않는다)과 $·`·\ 없는 겹따옴표 안은 글자 그대로라 지우고 본다.
// grep 패턴의 `|`·`(`·`{` 를 받게 한다(자체 리뷰). 겹따옴표 안의 $·`·\ 는 셸이 풀므로 지우지 않아 그대로 걸린다.
const removeShellLiterals = (t) => t.replace(/'[^']*'|"[^"$`\\]*"/g, "''")

// secretPaths 판정에 쓸 글 — ①② 에 맞는 경로를 공백으로 지운 글(③ 이 아니면 지우지 않는다). 지운 자리는 공백이라 한 명령의 다른 경로는 그대로 걸린다.
// 도구 출력 경로가 없는 보통 호출은 아무것도 하지 않는다(모든 agy 도구 호출이 거치는 길이라). 셸 명령은 파일을 보기 전에 모양(③)부터 보고,
// 같은 경로의 파일 확인은 호출 하나에서 한 번만 한다.
function agyAllowedTexts(toolName, input, norm) {
  if (!norm.some((t) => t.includes('/.system_generated/steps/'))) return norm
  if (!AGY_READ_TOOLS.has(toolName)) {
    if (toolName !== 'run_command' || typeof input?.CommandLine !== 'string') return norm
    const shape = stripAllowedPaths(collapseSlashes(input.CommandLine), () => true)
    if (!AGY_READ_COMMAND.test(removeShellLiterals(shape))) return norm
  }
  const seen = new Map()
  const allowed = (m) => {
    if (!seen.has(m)) seen.set(m, agyAllowedFile(m))
    return seen.get(m)
  }
  return norm.map((t) => stripAllowedPaths(t, allowed))
}

// 홈 폴더 통째를 가리키는 말들(WP-3074) — `~`·`$HOME`·`${HOME}`·홈 경로와 그 조상 경로(`/` 포함, 끝 `/` 없이).
// 왜: `grep -r refresh_token ~` 처럼 .gemini 를 이름으로 쓰지 않고 홈 전체를 훑는 호출이 AGY_SECRET_PATHS 를 빠져나가
// ~/.gemini 의 토큰을 대화로 흘리므로, 홈을 통째로 대상 삼는 단어를 따로 찾을 수 있게 홈 쪽 이름을 모아 둔다.
export function homeRoots(home) {
  // `~이름`·`~$USER` 도 홈이다(셸이 홈 경로로 펼친다, WP-3074 리뷰) — 이름은 홈 폴더의 마지막 칸으로 어림한다.
  const roots = ['~', '$HOME', '${HOME}', '~$USER', '~${USER}']
  let p = String(home ?? '').replace(/\/+$/, '')
  const name = p.slice(p.lastIndexOf('/') + 1)
  if (name) roots.push('~' + name)
  while (p) {
    roots.push(p)
    const i = p.lastIndexOf('/')
    p = i > 0 ? p.slice(0, i) : ''
  }
  if (String(home ?? '').startsWith('/')) roots.push('/')
  return [...new Set(roots)]
}

// 명령 글에서 홈 루트 단어를 찾는다(WP-3074). 공백과 `;|&()<>=` 와 백틱으로 단어를 나누고 따옴표를 뗀 뒤,
// ① 끝의 `/.`(반복 가능)·`/` 를 뗀 단어(빈 문자열은 `/`)가 루트와 같거나 ② `루트/` 로 시작하고 그 뒤 첫 칸(다음 `/` 전까지)이
// 글롭이면 true. 왜: 홈 전체(`~`)나 `~/*`·`~/.gem*/…` 처럼 첫 칸을 글롭으로 쓴 글은 .gemini 를 가리키지만 이름이 안 드러나고,
// `~/proj/*.md` 처럼 구체 폴더 아래의 글롭이나 `/home/u/repo/a.md` 같은 구체 경로는 홈 통째가 아니므로 통과시킨다.
//  - 끝 `/.`: `~/.`·`"$HOME/."`·`~/''.` 는 홈 자신이므로 떼고 비교한다(그대로면 `.` 이 붙어 루트와 달라져 우회가 된다).
//  - 백틱: `` `echo ~` `` 처럼 명령 치환 안의 `~` 가 단어로 갈라지게 구분자에 넣는다.
//  - 글롭 판정: `/` 루트는 첫 칸이 글롭·점 문자로만 된 글(`/*`·`/.*`·`/*/*`)만 센다 — `grep -rn "/\*" src`·`awk '/[A-Z]/ …'`·
//    `sed -n '/^[0-9]/p'` 처럼 `/` 로 시작하는 정규식·패턴이 `[` 등을 품은 것을 홈 훑기로 오탐하지 않으려는 것이다. 다른 루트(홈과
//    그 위 폴더)는 첫 칸에 `*?[{` 가 하나라도 있으면 센다. `/h*/u` 같은 루트의 부분 글롭은 잡지 못한다(README 한계).
//  - 인자 없는 `cd`: 홈으로 가는 명령이라 `cd && grep -r t .` 가 홈 훑기가 되므로, `cd` 단어가 끝이거나 바로 뒤가 명령 구분자
//    (`;`·`&&`·`||`·`|`·`&`·`)`·백틱·줄바꿈)이면 true. `cd src && ls` 처럼 인자가 있으면 통과한다.
//  - 옵션만 준 `cd --`·`cd -P` 와, 뒤가 리다이렉트(`cd >/dev/null`·`cd 2>/dev/null`)·주석·`}` 인 `cd # …`·`{ cd;}` 도 홈으로 가므로 같게 본다(WP-3074 리뷰).
//  - 따옴표 안의 글자(`git commit -m "run cd; then build"`)는 셸이 명령으로 돌리지 않으므로 인자 없는 cd 판정 전에 지운다(WP-3074 리뷰 2차).
//    다만 셸이 푸는 `$`·백틱이 든 겹따옴표(`"$(cd; pwd)"`)는 지우지 않고(stripQuotedForCd), 글을 다시 셸에 넘기는 명령
//    (`sh -c '…'`·`bash -lc "…"`·`eval '…'`·`su -c`·`csh -c`·`ssh 호스트 '…'`·`script -c '…'`·`sudo -s`·`runuser -c`·`watch '…'`·
//    `tmux`·`screen`·`flock -c`·`parallel`)이 있으면 따옴표 안도 명령이므로 지우지 않고 본다(ssh 부터는 WP-3074 리뷰 후속).
//  - 줄바꿈이 있고 `#`(주석)이나 `<<`(heredoc)가 있으면 따옴표 짝을 셸처럼 맞출 수 없으므로(주석·heredoc 본문의 `'` 는 따옴표가 아니다)
//    따옴표를 지우지 않고 본다(WP-3074 리뷰 후속) — `echo x #'⏎cd; grep -r t .⏎#'` 로 다음 줄의 cd 를 숨기지 못하게.
//  - HOME 펼치기(WP-3074 리뷰 2차): `${HOME}` 이 아닌 `${HOME…}` 매개변수 펼치기(`${HOME%/}`·`${HOME:0}`·`${HOME#}`·`${HOME:-x}`)와,
//    HOME·printenv·getent 를 품은 명령 치환(`$(printenv HOME)`·`` `getent passwd u` ``)은 홈 경로가 되므로 홈으로 본다.
//    치환 안의 `$HOME/구체 경로`(`$(cat $HOME/a)`)는 홈 통째가 아니라 HOME 뒤가 `/`·`}/` 이면 세지 않는다.
//    `$(` 는 homeInSubstitution 이 다음 `)` 까지 잘라 길이 제한 없이 선형으로 본다. 백틱 쪽은 다음 백틱에서 멈춰 제곱이 되지 않는다.
// 앞 경계에만 따옴표를 넣는다 — 셸에 다시 넘기는 글(`sh -c "cd; …"`)은 따옴표 바로 뒤의 cd 가 명령 첫머리다.
// 뒤 경계에는 넣지 않는다 — 넣으면 `cd "$REPO"`·`cd 'x'` 처럼 따옴표로 준 인자를 인자 없는 cd 로 오탐한다.
const BARE_CD = /(?:^|[\s;|&(`{'"!])cd(?:[ \t]+-[-A-Za-z@]*)*[ \t]*(?:$|[;&|)`\n\r#}]|\d*[<>])/
// 글을 다시 셸·인터프리터에 넘기는 명령 — 셸·감싸는 명령·인터프리터·명령을 받는 git 하위 명령(WP-3074 리뷰 4차).
const REENTRY_SHELLS = ['(?:ba|z|da|k|fi|c|tc|s|a|mk|rba|ya|po|rk|pdk)?sh', 'eval', 'busybox', 'xonsh', 'nu']
const REENTRY_WRAPPERS = ['su', 'sudo', 'doas', 'runuser', 'script', 'watch', 'tmux', 'screen', 'flock', 'parallel', 'xargs', 'env', 'expect']
// 명령을 앞에 붙여 감싸는 낱말(WP-3093) — `timeout 5 sh -c '…'`·`nohup sh -c '…'`.
const REENTRY_PREFIX_CMDS = ['timeout', 'nohup', 'time', 'command', 'builtin', 'exec']
// 인터프리터·패키지 실행기·git 하위 명령은 막는 쪽으로 기울여 어디에 있든 본다(WP-3093) — `/bin/sed`·`timeout 5 sed`·`sudo npx` 도 잡고, 글 속 낱말 오탐은 받아들인다.
// `npm exec -c '…'`·`npm x -c '…'` 는 npx 와 같다. 공백은 한 번만 `\s+` 로 받아 선형이다.
const REENTRY_INTERPRETERS = ['[gmn]?awk', 'sed', 'perl', 'python[0-9.]*', 'node', 'bun', 'deno', 'ruby', 'php', 'lua[0-9.]*', 'tclsh', 'wish', 'pwsh', 'powershell', 'osascript']
const REENTRY_PKG_RUNNERS = ['npx', 'bunx', String.raw`npm\s+(?:exec|x)`, String.raw`pnpm\s+(?:dlx|exec)`, String.raw`yarn\s+dlx`]
const REENTRY_GIT = ['rebase', 'submodule', 'bisect', 'filter-branch']
// 셸 내장·예약 실행 명령(WP-3093) — 인자 글을 셸이 다시 읽어 돌린다(`trap '…' EXIT`·`source <(…)`·`fc -s '…'`·`… | at now`).
// at·fc·trap·source·batch·`.` 는 평범한 영어 낱말·인자와 겹침이 잦으므로(`-m "meet at noon; cd; …"`·`find . -name x`) 명령 자리
// (REENTRY_CMDPOS)에서만 본다 — `.`(source 의 다른 이름)은 뒤에 공백과 경로가 올 때만.
const REENTRY_BUILTINS = ['trap', 'source', 'fc', 'at', 'batch']
// 명령 자리 앞 경계 — 줄 처음·`;|&(`{`·줄바꿈 바로 뒤(`&&`·`||` 포함) 또는 then·do·else·elif·`!` 뒤, 앞 공백 허용(WP-3093).
const REENTRY_CMDPOS = String.raw`(?:^|[;|&(\`{\n]|\b(?:then|do|else|elif)\b|!)[ \t]*`
const REENTRY_TAIL = String.raw`(?=[\s;|&)\`<>'"]|$)`
// SHELL_REENTRY 의 앞 경계에 따옴표·역슬래시를 넣는다 — `'sh' -c '…'`·`"bash" -c …`·`\sh -c …` 처럼 셸 이름을 감싸거나 이스케이프해도 같은 셸이다.
// 뒤 경계(REENTRY_TAIL)에 `<`·`>`·따옴표를 넣는다 — `bash<<<'…'`·`sh>/dev/null`·`'sh'` 처럼 공백 없이 붙여도 셸이다.
const SHELL_REENTRY = new RegExp(
  String.raw`(?:^|[\s;|&(\`{/'"\\])(?:` +
    [...REENTRY_SHELLS, ...REENTRY_WRAPPERS, ...REENTRY_PREFIX_CMDS, ...REENTRY_INTERPRETERS, ...REENTRY_PKG_RUNNERS, ...REENTRY_GIT].join('|') +
    String.raw`)` + REENTRY_TAIL +
    String.raw`|` + REENTRY_CMDPOS + String.raw`['"\\]?(?:` + REENTRY_BUILTINS.join('|') + String.raw`)` + REENTRY_TAIL +
    String.raw`|` + REENTRY_CMDPOS + String.raw`\.(?=[ \t]+\S)`,
)
const HOME_PARAM_EXPANSION = /\$\{HOME(?![\w}])/
const HOME_WORD = String.raw`\b(?:HOME\b(?!\}?\/)|printenv\b|getent\b)`
const HOME_WORD_RE = new RegExp(HOME_WORD)
// 명령 치환 안의 HOME 등 — `)` 로 자른 조각마다 첫 `$(` 뒤를, 백틱은 첫 백틱 뒤 전부를 본다(따옴표 속 글자 백틱으로 짝이 어긋나
// 진짜 치환이 밖으로 읽히지 않게, WP-3074 리뷰 5차).
// 조각마다 한 번씩이라 긴 입력에서도 선형이다(WP-3074 리뷰 4차 — `\$\([^)]*?HOME`·`` `[^`]*?HOME[^`]*` `` 정규식은 시작 위치마다
// 끝까지 훑어 제곱이 되고, 길이 제한은 우회가 된다).
function homeInSubstitution(str) {
  if (!HOME_WORD_RE.test(str)) return false
  for (const piece of str.split(')')) {
    const i = piece.indexOf('$(')
    if (i !== -1 && HOME_WORD_RE.test(piece.slice(i + 2))) return true
  }
  const tick = str.indexOf('`')
  return tick !== -1 && HOME_WORD_RE.test(str.slice(tick + 1))
}
// 인자 없는 cd 판정용 따옴표 지우기(WP-3074 리뷰 3차) — 셸처럼 한 글자씩 읽어 짝을 맞춘다. 정규식 하나로 지우면 `\'` 나
// `"$a'"` 속 `'` 를 따옴표로 잘못 짝지어 그 사이의 진짜 명령(`; cd; grep -r t .`)까지 지워 버린다.
//  - 따옴표 밖 `\x` 는 이스케이프라 두 글자를 그대로 둔다. 홑따옴표 안은 이스케이프가 없다.
//  - 겹따옴표 안은 `\x` 를 건너뛰고, 셸이 푸는 `$`·백틱이 들었으면 원문을 두며(`"$(cd; pwd)"`), 아니면 `''` 로 바꾼다.
//  - `$'…'`(ANSI-C 따옴표)는 안에서도 `\x` 가 이스케이프라 `\'` 를 건너뛰며 짝을 찾는다(WP-3074 리뷰 후속) — 홑따옴표처럼 읽으면
//    `echo $'\' ' ; cd; grep -r t . #'` 의 `\'` 를 끝으로 잘못 짝지어 진짜 cd 를 숨긴다.
//    `$$` 는 PID 펼치기라 두 글자를 함께 넘긴다 — `$$'…'` 의 `'` 는 평범한 홑따옴표다. 이스케이프된 `\$` 는 앞의 `\x` 갈래가 먼저 먹어
//    `\$$'…'` 의 `$'` 는 ANSI-C 따옴표로 읽힌다(WP-3074 리뷰 4차).
//  - 짝이 안 맞으면(닫히지 않은 따옴표) 원문을 그대로 돌려줘 아무것도 숨기지 않는다.
//  - ansiC 가 false 면 `$'` 를 `$` 와 평범한 홑따옴표로 읽는다 — dash(/bin/sh)는 `$'…'` 를 모른다. 부르는 쪽은 두 읽기를 모두 보고
//    어느 쪽이든 인자 없는 cd 가 보이면 거절한다(WP-3074 리뷰 6차 — `echo $'\\' ; cd; grep -r t . #'` 는 dash 에서 cd 가 돈다).
function stripQuotedForCd(str, ansiC = true) {
  let out = ''
  let i = 0
  while (i < str.length) {
    const c = str[i]
    if (c === '\\') { out += str.slice(i, i + 2); i += 2; continue }
    if (c === '$' && str[i + 1] === '$') { out += '$$'; i += 2; continue }
    if (ansiC && c === '$' && str[i + 1] === "'") {
      let j = i + 2
      while (j < str.length && str[j] !== "'") j += str[j] === '\\' ? 2 : 1
      if (j >= str.length) return str
      out += "''"
      i = j + 1
      continue
    }
    if (c === "'") {
      const end = str.indexOf("'", i + 1)
      if (end < 0) return str
      out += "''"
      i = end + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      let expands = false
      while (j < str.length && str[j] !== '"') {
        if (str[j] === '\\') j++
        else if (str[j] === '$' || str[j] === '`') expands = true
        j++
      }
      if (j >= str.length) return str
      out += expands ? str.slice(i, j + 1) : "''"
      i = j + 1
      continue
    }
    out += c
    i++
  }
  return out
}
// 인자 없는 cd 판정에서 따옴표 안도 명령으로 볼 글인지 — 셸에 다시 넘기는 명령(SHELL_REENTRY)이 있거나,
// 줄바꿈과 주석 `#`·heredoc `<<` 가 함께 있어 따옴표 짝을 셸처럼 맞출 수 없는 글(WP-3074 리뷰 후속).
// git 별칭의 `!` 는 뒤 글을 셸로 돌린다 — `git -c alias.x='!…'`·`git config alias.x '!…'`(섹션 이름은 대소문자를 가리지 않는다)·
// `GIT_CONFIG_VALUE_<n>='!…'` 환경 변수(WP-3074 리뷰 5차).
// 이름·번호 길이를 묶고 공백 겹침을 없애 긴 입력에서도 선형이다(/simplify).
// git 이 값을 셸로 돌리는 설정 키·환경 변수와 명령을 받는 하위 명령(WP-3093) — 편집기·페이저·ssh·자격 증명 도우미·외부 diff 등은
// 값이 셸 글이므로 `git -c core.editor='cd; …' commit`·`GIT_EDITOR='cd; …' git commit` 의 따옴표 안도 명령으로 본다.
// `git grep -O<명령>`·`git difftool`·`git mergetool` 은 같은 git 명령 안(구분자 `;&|⏎` 전, 길이 제한)에서만 찾는다 — 모두 한정 반복이라 선형이다.
// 설정 키는 git 이 대소문자를 가리지 않는다(i). 환경 변수 이름·`-O` 는 대소문자를 가리고, 환경 변수는 앞이 줄 처음·공백·`;|&()` 일 때만 본다
// (`-m "PAGER= cd; …"` 같은 글 속 이름은 변수 지정이 아니다).
// mergetool.<n>.cmd·core.askPass·core.gitProxy·core.hooksPath·pager.<명령>·diff.<드라이버>.textconv·merge.<드라이버>.driver·gpg.<형식>.program 도 같다(WP-3093).
// 설정 이름 조각(별칭·명령·드라이버 이름) — 길이를 묶어 선형이다.
const GIT_NAME = String.raw`[^=\s'"]{1,64}`
const GIT_SHELL_CONFIG_KEY = new RegExp(
  String.raw`(?:core\.(?:editor|pager|sshCommand|fsmonitor|askPass|gitProxy|hooksPath)|sequence\.editor|credential\.helper|diff\.external|gpg\.program|merge\.tool|(?:difftool|mergetool)\.${GIT_NAME}\.cmd|pager\.${GIT_NAME}|diff\.${GIT_NAME}\.textconv|merge\.${GIT_NAME}\.driver|gpg\.${GIT_NAME}\.program)[=\s]`,
  'i',
)
// 환경 변수 이름(대소문자 구분) — 앞이 줄 처음·공백·`;|&()` 일 때만 본다.
const GIT_SHELL_ENV_VARS = new RegExp(
  String.raw`(?:^|[\s;|&()])(?:GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_SSH_COMMAND|GIT_SSH|GIT_PAGER|GIT_EXTERNAL_DIFF|GIT_ASKPASS|SSH_ASKPASS|EDITOR|VISUAL|PAGER|GIT_PROXY_COMMAND|MANPAGER|LESSOPEN|BROWSER|BASH_ENV)=`,
)
// 명령을 받는 git 하위 명령 — `git grep -O<명령>`·`git difftool`·`git mergetool`.
const GIT_SHELL_SUBCOMMANDS = new RegExp(
  String.raw`\bgit\b[^;&|\n]{0,100}\bgrep\b[^;&|\n]{0,100}\s-[A-Za-z]*O` +
    String.raw`|\bgit\b[^;&|\n]{0,200}\b(?:difftool|mergetool)\b`,
)
// 별칭 이름 뒤에 키를 감싼 따옴표(`git config "alias.x" '!…'`)가 올 수 있어 `['"]?` 를 허용한다(WP-3093).
const GIT_SHELL_ALIAS = new RegExp(String.raw`(?:alias\.${GIT_NAME}['"]?|GIT_CONFIG_VALUE_\d{1,4})[=\s]\s*['"]?!|GIT_CONFIG_PARAMETERS`, 'i')
function keepsQuotesForCd(str) {
  return SHELL_REENTRY.test(str) || GIT_SHELL_ALIAS.test(str) || GIT_SHELL_CONFIG_KEY.test(str) || GIT_SHELL_ENV_VARS.test(str) || GIT_SHELL_SUBCOMMANDS.test(str) || (/[\n\r]/.test(str) && /#|<</.test(str))
}
// 단어 끝의 `/.`·`/` 를 모두 뗀다(`~/.`·`~//./` → `~`) — 정규식 `(?:\/+\.)+\/*$` 는 `/./././…x` 같은 긴 단어에서 시작 위치마다
// 끝까지 되짚어 제곱 시간이 들므로, 뒤에서부터 한 번만 훑는다.
function trimDotSlashTail(word) {
  let end = word.length
  for (;;) {
    if (word[end - 1] === '/') end--
    else if (word[end - 1] === '.' && word[end - 2] === '/') end -= 2
    else break
  }
  return word.slice(0, end)
}
// 인자 없는 cd 가 보이는지 — 따옴표를 지운 글을 bash(`$'…'` ANSI-C)·dash(평범한 홑따옴표) 두 읽기로 모두 본다(WP-3074 리뷰 6차).
// 줄 이음(`\⏎`)은 셸이 따옴표를 읽기 전에 지우므로 지운 글도 함께 본다 — `$\⏎'…'` 는 셸에서 `$'…'` 다. `\\⏎` 처럼 줄 이음이
// 아닌 경우를 잘못 지울 수 있어 원래 글도 그대로 보고, 어느 쪽이든 보이면 거절한다(거절 쪽으로 기울인다, /code-review).
function hasBareCd(str) {
  const joined = str.replace(/\\\r?\n/g, '')
  const texts = joined === str ? [str] : [str, joined]
  return texts.some((t) => keepsQuotesForCd(t)
    ? BARE_CD.test(t)
    : BARE_CD.test(stripQuotedForCd(t)) || (t.includes("$'") && BARE_CD.test(stripQuotedForCd(t, false))))
}
export function touchesHomeRoot(text, roots) {
  const str = String(text ?? '')
  // `cd` 글자가 없으면 인자 없는 cd 일 수 없으므로 따옴표 지우기를 건너뛴다.
  if (str.includes('cd') && hasBareCd(str)) return true
  if (HOME_PARAM_EXPANSION.test(str) || homeInSubstitution(str)) return true
  const words = str.split(/[\s;|&()<>=`]+/).map((w) => w.replace(/['"]/g, ''))
  // 중괄호 펼치기(`{~,/x}`·`{$HOME,}`)는 셸이 물결·변수 펼치기보다 먼저 하므로, `{` 가 든 단어는 `{},` 로 한 번 더 나눠 그 조각도 본다
  // (WP-3074 리뷰). 나누기 전 단어도 그대로 보아 `~/.gem{ini,x}/` 같은 첫 칸 글롭 판정은 그대로 둔다. `${HOME}` 은 조각나지 않게 먼저 접는다.
  for (const w of [...words]) if (w.includes('{')) words.push(...w.replace(/\$\{(\w+)\}/g, '$$$1').split(/[{},]+/))
  for (const word of words) {
    if (!word) continue
    const w = trimDotSlashTail(word) || '/'
    for (const root of roots) {
      if (w === root) return true
      const prefix = root === '/' ? '/' : root + '/'
      if (word.startsWith(prefix)) {
        const first = word.slice(prefix.length).split('/')[0]
        if (root === '/' ? /^[.*?]+$/.test(first) : /[*?[{]/.test(first)) return true
      }
    }
  }
  return false
}

// 홈 루트 단어 목록(WP-3074) — os.homedir() 에 더해 process.env.HOME 이 다르면 그 쪽 것까지 합친다(HOME 을 바꿔 띄운 칸에서 둘이 갈릴 수 있다).
// 홈이 심볼릭 링크이거나 다른 실제 경로로도 닿으면(macOS `/System/Volumes/Data/Users/…`, Pod 의 링크된 HOME) 그 실제 경로와 조상도 넣고,
// 로그인 이름의 `~이름` 도 넣는다(WP-3074 리뷰). 실제 경로·사용자 정보를 못 읽어도 판정은 이어 간다(가드는 예외를 내지 않는다).
function defaultHomeRoots() {
  const homes = [homedir(), process.env.HOME].filter(Boolean)
  const roots = [...homes, ...homes.map(realDir)].filter(Boolean).flatMap(homeRoots)
  try {
    roots.push('~' + userInfo().username)
  } catch {
    // 사용자 정보를 못 읽는 환경 — 홈 폴더 이름으로 어림한 `~이름` 만 쓴다.
  }
  return [...new Set(roots)]
}

// 경로·명령이 아니라 글 내용이 담기는 인자 이름 — 파일 본문(CodeContent·ReplacementContent·ReplacementChunks)·커밋/챗 글·설명.
// 내용은 읽기·실행 대상이 아니므로 보지 않는다 — 안 그러면 이 연동 코드나 README 를 고치거나 글에 .gemini 를 적기만 해도 막힌다(WP-2913 리뷰 2차 자체 검토).
// 이름이 정확히 같을 때만 뺀다 — 부분 일치면 `NotebookPath`·`ContentPath` 같은 경로 인자까지 빠져 우회가 된다(WP-2913 리뷰 2차 /simplify).
const CONTENT_KEYS = new Set([
  'CodeContent', 'ReplacementContent', 'TargetContent', 'ReplacementChunks', 'Instruction', 'Description', // agy 파일 편집 도구
  'body', 'content', 'message', 'note', 'comment', 'summary', 'title', 'text', // MCP 도구의 글 인자(챗·댓글·보고)
])

// 홈 폴더 통째 판정(WP-3074)을 할 인자 — 명령·경로가 담기는 인자만. 자유 글(노트 편집 newText·oldText, grep_search Query, 목록 query·q·search·name,
// MCP 설명 description·reason·instructions 등)의 `/`·`~` 는 홈을 가리키는 말이 아니므로 보지 않는다(WP-3074 리뷰 2차 — 오탐으로 노트·검색이 막혔다).
// 키 저장소·.gemini·헤더 스크립트 판정은 이 목록과 상관없이 모든 문자열(collectStrings)을 그대로 본다.
// 명령 인자는 이름 목록으로, 경로 인자는 이름 끝(…Path·…Dir·…Directory·…File·…Folder, 복수 포함 — SearchPath·DirectoryPath·AbsolutePath·
// TargetFile·SearchDirectory·file_path·notebook_path)으로 고른다 — agy 는 버전마다 인자 이름이 바뀌어 끝말로 보아야 새 경로 인자가 빠지지 않는다.
// 고른 인자(command·…Path) 아래 객체에서는 본문 인자(CONTENT_KEYS)만 고르지 않는다 — `files: [{ path, content }]` 의 본문을 명령으로 보지 않게.
// 자유 글 이름(query·name 등)은 맨 위에서 고르지 않을 뿐, 고른 경로 인자 아래의 name·query(`files: [{ name: '/srv/agent' }]`·
// `SearchPath: { query: '~' }`)는 경로로 본다(WP-3074 리뷰 6차).
// 단, 명령 인자(HOME_COMMAND_KEYS) 아래에서는 본문 키 이름(text·body 등)도 명령 글로 본다 — `{ command: { text: 'grep -r t ~' } }` 를 놓치지 않게(WP-3093).
const HOME_COMMAND_KEYS = new Set(['commandline', 'command', 'cmd', 'code', 'script', 'cwd', 'workdir', 'glob', 'uri'])
const HOME_PATH_KEY = /(?:paths?|dirs?|director(?:y|ies)|files?|folders?)$/i
// 끝말이 같아도 경로가 아닌 인자 이름(WP-3074 리뷰 후속) — `profile`(프로필 이름)·`xpath`(XML 질의)는 자유 글이라 그 `/` 를 홈으로 오탐한다.
// 소문자로 이어 쓴 경로 인자(`outputdir`·`basedir`·`logfile`)와 `IndexPath`·`SandboxPath` 는 그대로 보아야 하므로 정확히 이 이름만 뺀다.
// 이름 전체이거나, 밑줄·camelCase 낱말 경계(`elementXPath`·`userProfile`·`user_profile`)로 끝날 때만 — `IndexPath`·`RegexPath` 의 소문자 x 는 경계가 아니다.
const NOT_PATH_KEY = /(?:^|_)(?:profiles?|xpaths?)$/i
const NOT_PATH_KEY_CAMEL = /[a-z0-9](?:X[Pp]aths?|Profiles?)$/
const isPathKey = (k) => HOME_PATH_KEY.test(k) && !NOT_PATH_KEY.test(k) && !NOT_PATH_KEY_CAMEL.test(k)

// 홈 판정용 글 모으기 — 명령·경로 인자(HOME_COMMAND_KEYS·isPathKey)의 문자열만. 그 인자가 배열·객체면 안의 문자열을 모두 넣고,
// 아니면 중첩 객체 안의 명령·경로 인자를 찾아 내려간다(깊이 제한은 collectStrings 와 같다).
// 고른 표시('cmd'=명령 인자 아래·'path'=경로 인자 아래)는 아래로 이어받되 경로 아래에서는 본문 인자(CONTENT_KEYS)에서 끊고(명령 아래에서는 끊지 않는다), 이름 없이 온 맨 위 배열 안의 객체만 이름으로 다시 고른다 —
// `[{ query: '/' }]` 는 자유 글, `{ command: { argv: [...] } }` 처럼 고른 인자 아래 객체는 그대로 고른다(WP-3074 리뷰 4·5차).
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
function collectHomeTexts(value, out = [], depth = 0, picked = false) { // picked: false | 'cmd' | 'path'
  if (typeof value === 'string') {
    if (picked) out.push(value)
  } else if (value && typeof value === 'object' && depth < 8) {
    const isArray = Array.isArray(value)
    for (const [k, v] of Object.entries(value)) {
      const isCmdKey = HOME_COMMAND_KEYS.has(k.toLowerCase())
      let keep
      if (isArray) keep = picked && !(depth === 0 && isPlainObject(v)) ? picked : false
      else if (picked === 'cmd') keep = 'cmd' // 명령 인자 아래는 어떤 키든 명령 글로 이어받는다(경로 꼴 이름으로 갈아타 본문 키를 빼지 않게)
      else if (isCmdKey || isPathKey(k)) keep = isCmdKey ? 'cmd' : 'path'
      else keep = picked && !CONTENT_KEYS.has(k) ? 'path' : false
      collectHomeTexts(v, out, depth + 1, keep)
    }
  }
  return out
}

// 값 안의 문자열을 모두 모은다 — 배열·객체 안까지, 내용 인자(CONTENT_KEYS)는 빼고(깊이 제한 — 순환·지나치게 깊은 입력에 매달리지 않게).
function collectStrings(value, out = [], depth = 0) {
  if (typeof value === 'string') out.push(value)
  else if (value && typeof value === 'object' && depth < 8) {
    const isArray = Array.isArray(value)
    for (const [k, v] of Object.entries(value)) if (isArray || !CONTENT_KEYS.has(k)) collectStrings(v, out, depth + 1)
  }
  return out
}

// 실행기마다 더 보는 것(WP-1410·2913) — 실행기를 줄 때만 보므로 genia·Codex 의 판정은 바뀌지 않는다.
//   targetFields: 경로·명령으로 쓰이는 도구 인자 — OpenCode bash 의 workdir(명령이 도는 폴더).
//                 「workdir=키 저장소, command=cat keys/x」처럼 명령에는 키 저장소가 보이지 않는 우회를 막는다.
//   allStrings: 인자의 모든 문자열 값(배열·중첩 포함, 글 내용 인자는 빼고)을 본다 — agy 는 도구·인자 이름이 버전마다 바뀌어 목록으로는 빠지는 인자가 생긴다(WP-2913 리뷰 2차).
//   secretPaths: 그 실행기 고유의 비밀 경로(키 저장소처럼 막는다).
//   blockHomeRoot: 홈 폴더 통째를 대상으로 삼는 단어(`~`·`$HOME`·홈 경로·`~/*` 등)도 막는다(WP-3074) — `.gemini` 를 이름으로 쓰지 않고 홈 전체를
//              `grep -r … ~` 로 훑으면 ~/.gemini 의 토큰이 대화로 새기 때문이다.
// (OpenCode 1.18.31 도구 인자: bash command·workdir, read·write·edit·lsp filePath, glob pattern·path, grep pattern·path·include, list path —
//  path·pattern 은 mod 와 같은 필드로, filePath 는 SCRIPT_FIELDS 로 이미 본다.)
const CLI_GUARD_PROFILES = {
  opencode: { targetFields: ['workdir'] },
  antigravity: {
    allStrings: true,
    secretPaths: AGY_SECRET_PATHS,
    allowedTexts: agyAllowedTexts, // secretPaths 판정에서 agy 도구 출력 파일만 빼는 글(WP-3055)
    blockHomeRoot: true,
    expandableSecret: true, // 이름 가운데를 셸 펼침(중괄호·치환·변수·백틱·`?`·`[…]`)으로 쪼갠 비밀 경로도 본다(WP-3092)
  },
}

/**
 * 키를 지키는 도구 차단 판정(KEY_PATH_DENY·HEADER_SCRIPT_DENY 대응) — 막아야 하면 사람에게 보일 이유, 아니면 undefined.
 * bash 는 헤더 스크립트 실행도 막는다(그 출력이 활성 AI 키다). 우회(다른 이름으로 복사해 실행 등)는 막지 못한다 — README 에 적는다.
 * cli: 부르는 실행기 — 없거나 genia 면 genia 문구(/gw-as 안내), opencode·codex 면 명령을 안내하지 않는 문구(RUNNER_*)를 낸다(WP-1410).
 *      실행기별로 더 보는 인자·비밀 경로는 CLI_GUARD_PROFILES 가 정한다(opencode workdir, antigravity 모든 문자열 인자·.gemini 경로·mcp_config.json·홈 폴더 통째·데이터 폴더 실제 경로 antigravity/cli·토큰 파일 이름 antigravity-oauth-token — WP-3082, 이름 가운데 셸 펼침으로 쪼갠 경로 — WP-3092).
 * home: 홈 폴더로 볼 경로 — 없으면 os.homedir() 와(다르면) process.env.HOME 둘 다(WP-3074, 홈 통째 판정은 antigravity 만).
 */
export function toolBlockReason(toolName, input, { cli, home } = {}) {
  // genia 가 아닌 실행기(바깥 구동기 — codex·opencode)는 모두 /gw-as 같은 genia 명령이 없다.
  const external = Boolean(cli) && cli !== 'genia'
  const keyDeny = external ? RUNNER_KEY_PATH_DENY : GENIA_KEY_PATH_DENY
  const headerDeny = external ? RUNNER_HEADER_SCRIPT_DENY : GENIA_HEADER_SCRIPT_DENY
  const profile = CLI_GUARD_PROFILES[cli] ?? {}
  const texts = [...toolTargets(input)]
  if (input && typeof input === 'object') {
    for (const k of [...SCRIPT_FIELDS, ...(profile.targetFields ?? [])]) if (typeof input[k] === 'string') texts.push(input[k])
    texts.push(...patchTargets(input.patchText))
    if (profile.allStrings) collectStrings(input, texts)
  }
  // 모든 판정(키 저장소·실행기 비밀 경로·헤더 스크립트) 전에 겹친 `/`·`/./` 를 접는다(WP-2913 리뷰) — `~//.genia-works` 같은 표기 우회를 막는다.
  // allStrings 는 위에서 이미 넣은 인자를 다시 모으므로 같은 글은 한 번만 본다.
  const norm = [...new Set(texts)].map(collapseSlashes)
  if (norm.some(isKeyPath)) return keyDeny
  // 실행기 고유의 비밀 경로(WP-2913 — agy 의 키 설정·구독 토큰 폴더).
  // 허용 경로(WP-3055)는 실행기 프로필이 지운 글로만 판정한다 — isKeyPath·헤더 판정은 원래 norm 을 쓴다.
  const { secretPaths, allowedTexts, expandableSecret } = profile
  const secretTexts = allowedTexts ? allowedTexts(toolName, input, norm) : norm
  // 따옴표·`\` 를 지운 글로도 본다(WP-3082 리뷰 후속) — 셸은 그 글자를 지운 뒤 경로로 쓰므로 `antigravity/c"li"` 가 실제 경로가 된다. 원래 글도 그대로 본다.
  if (
    secretPaths &&
    secretTexts.some((t) => {
      const u = unquoteText(t) // 글마다 한 번만 만든다 — 따옴표·`\` 가 없으면 같은 글이라 다시 보지 않는다
      // 따옴표·`\` 를 모두 지운 글로도 본다(WP-3092 자체 리뷰) — 주석·heredoc 의 홀로 선 따옴표(`# don't`)가
      // 상태 기계의 따옴표 짝을 어긋나게 하거나 `"$(case …)"` 처럼 상태 기계가 틀리는 글로 뒤의 `c"l"i`·`c\li` 를 숨기는 우회를 막으려고
      // 조건 없이 늘 본다. 겹따옴표 안 `"c\li"` 처럼 셸 경로가 실제 경로가 아닌 글도 막히는 쪽으로 기운다.
      // 앞 읽기(tickAware 거짓)로 지운 글도 본다(WP-3092 리뷰 7차) — 새 읽기와 같으면 다시 보지 않는다
      const uOld = u !== t && tickSensitive(t) ? unquoteText(t, false, false) : u
      // 주석·heredoc 을 글자로 둔 읽기(리뷰 7차 코드 리뷰) — `#`·`<<` 가 있을 때만 만든다
      const hasCommentish = u !== t && /#|<</.test(t)
      const uC = hasCommentish ? unquoteText(t, false, true, true) : u
      if (secretPaths.some((re) => re.test(t) || (u !== t && re.test(u)) || (uOld !== u && re.test(uOld)) || (uC !== u && re.test(uC)))) return true
      if (u !== t) {
        const bare = t.replace(/\\\n/g, '').replace(/["'\\]/g, '') // 위 두 판정이 빗나갈 때만 만든다
        if (secretPaths.some((re) => re.test(bare))) return true
      }
      // 펼침이 든 경로 조각(WP-3092) — 원래 글과 지운 글 둘 다 본다. 프로필이 켠 실행기(antigravity)만 보므로 다른 실행기 판정은 그대로다.
      // 지운 글은 셸이 펼치지 않는 글자(홑따옴표·`\$` 등)를 가린 꼴로 본다 — 지운 글에 남은 `$` 가 따옴표로 막은 글자인지 알 수 있게.
      if (!expandableSecret) return false
      if (expandableSecretPath(t)) return true
      if (u === t) return false
      const m = unquoteText(t, true)
      if (expandableSecretPath(m)) return true
      const mOld = tickSensitive(t) ? unquoteText(t, true, false) : m
      if (mOld !== m && expandableSecretPath(mOld)) return true
      const mC = hasCommentish ? unquoteText(t, true, true, true) : m
      return mC !== m && expandableSecretPath(mC)
    })
  )
    return keyDeny
  // 홈 폴더 통째를 대상으로 삼는 글(WP-3074) — `.gemini` 글자 없이 `grep -r refresh_token ~` 로 홈을 훑는 우회로 ~/.gemini 토큰이 새는 것을 막는다.
  // 겹친 `/` 를 접은 글에 적용하므로 `~//*`·`~/./*` 도 `~/*` 로 접혀 걸린다. 홈이 정해지지 않은 다른 실행기는 보지 않아 판정이 그대로다.
  // 명령·경로 인자만 본다(collectHomeTexts, WP-3074 리뷰 2차) — 노트 글·검색어의 `/`·`~` 를 홈으로 오탐하지 않게.
  if (profile.blockHomeRoot) {
    // 명령·경로 인자가 없는 호출(대부분의 MCP 도구)은 홈 루트(실제 경로·사용자 정보 조회)를 만들지 않는다.
    // 이름 없이 온 맨 위 글·배열(`"grep -r x ~"`·`["grep -r x ~"]`)은 명령으로 본다(WP-3074 리뷰 후속).
    const homeTexts = [...new Set(collectHomeTexts(input, [], 0, typeof input === 'string' || Array.isArray(input)))].map(collapseSlashes)
    if (homeTexts.length) {
      const roots = home ? homeRoots(home) : defaultHomeRoots()
      if (homeTexts.some((t) => touchesHomeRoot(t, roots))) return keyDeny
    }
  }
  // 셸 명령이 담기는 인자 — command 와, command 가 아닌 인자에 명령을 담는 실행기(agy run_command 의 CommandLine).
  // allStrings 실행기는 인자 이름이 바뀌어도 빠지지 않게 모은 문자열 모두를 명령처럼 본다(WP-2913 리뷰 2차 /simplify).
  const commands = profile.allStrings ? norm : typeof input?.command === 'string' ? [collapseSlashes(input.command)] : []
  if (commands.some((command) => isHeaderScriptCall({ command }))) return headerDeny
  // codemode 스크립트 안에서 헤더 스크립트를 부르는 것도 막는다(셸 명령처럼 실행 자리를 보지 않고 이름이 보이면).
  if (toolName === 'codemode' && texts.some((t) => /gw-(?:headers|session-key)\b/.test(t))) return headerDeny
  return undefined
}

/** 입력(프롬프트)에 키·토큰 모양이 있으면 true — 대화 기록에 남지 않게 버린다. */
export const promptHasSecret = containsSecretKey

// 프롬프트에서 키를 버릴 때의 문구 — 키 값은 담지 않는다.
export const GENIA_PROMPT_KEY_DROP = 'genia-works 키나 토큰은 대화에 넣을 수 없습니다 — AI 키는 /' + GENIA_COMMANDS.login + ' 으로 등록하세요'

// 바깥 구동기(Codex·OpenCode)가 MCP 토큰을 넘기는 환경 변수 — 그 프로그램 프로세스에만 넣고, 셸 도구에는 물려주지 않는다.
export const TOKEN_ENV = 'GENIA_WORKS_MCP_TOKEN'

/** 워크스페이스 헤더 — tenant 가 숫자일 때만 X-On-Behalf-Of-Tenant 를 붙인다(그 밖의 값은 헤더·TOML 에 끼워 넣지 않는다). genia·Codex 가 함께 쓴다. */
export function tenantHeader(tenant) {
  return tenant && /^[0-9]+$/.test(tenant) ? { 'X-On-Behalf-Of-Tenant': tenant } : {}
}

/**
 * MCP 서버 설정 — 이 세션 신원이 AI 면 헤더 스크립트(--authorization)가 연결할 때마다 키를 읽고, 내 토큰이면 확장이 시작 때 받아 둔 값을 쓴다.
 * 워크스페이스(Works 가 띄운 AI)는 값이 있을 때만 붙인다. User-Agent 를 genia 로 두어 서버 작업 기록의 도구 이름이 bun 으로 남지 않게 한다.
 */
export function mcpConfig({ url, scriptsDir, aiIdentity, myToken, tenant, version }) {
  const headers = {
    Authorization: aiIdentity ? '!' + shellQuote(scriptsDir + '/gw-headers') + ' --authorization' : 'Bearer ' + (myToken || 'invalid'),
    'User-Agent': 'genia/' + (version || '0'),
    ...tenantHeader(tenant),
  }
  return { url, headers, description: 'Gen:iA Works — 이슈·노트·드라이브·메일·채널·캘린더·연락처·알림' }
}

/**
 * genia 설정(mcp.json 내용)에 genia-works 서버가 따로 적혀 있는지 — 있으면 그 항목이 확장의 등록보다 먼저 쓰여 신원 전환·키 보호가 듣지 않는다.
 * genia 는 이름의 - 와 _ 를 같게 본다(mcp.md 「Configuration rules」).
 */
export function conflictingMcpEntry(mcpJsonText) {
  try {
    const servers = JSON.parse(mcpJsonText)?.mcpServers ?? {}
    return Object.keys(servers).find((n) => n.replace(/-/g, '_').toLowerCase() === 'genia_works')
  } catch {
    return undefined
  }
}

/**
 * work-loop 를 부르는 프롬프트 — 플러그인 설치와 무관하게 스킬 파일을 직접 가리킨다(스킬은 Claude 플러그인과 한 벌).
 * 「이 스킬 폴더」를 알려 스킬 안의 `<이 스킬 폴더>/../../scripts/…` 경로가 풀리게 한다. 바깥 구동기(Codex·OpenCode)가 함께 쓴다.
 * notice 가 있으면(직전 회차를 끊은 알림 — cutNotice) 그 줄을 맨 앞에 붙인다(WP-3005).
 * main(main 작업 폴더의 절대 경로)이 있으면 마지막 줄로 알려, 스킬의 `<MAIN>` 자리에 글자 MAIN 이 아닌 실제 경로가 들어가게 한다(WP-3038).
 */
export function workLoopPrompt({ skillsDir, args, notice, main }) {
  const dir = skillsDir + '/work-loop'
  return [
    ...(notice ? [notice] : []),
    `genia-works work-loop 스킬을 한 번 실행한다. 스킬 파일 ${dir}/SKILL.md 를 읽고 그대로 따른다(같은 폴더의 다른 .md 도 스킬이 가리키면 읽는다).`,
    `이 스킬 폴더는 ${dir} 이다. 인자: ${args}`,
    ...(main ? [`MAIN(main 작업 폴더)은 ${main} 이다 — 스킬의 \`<MAIN>\` 자리에는 이 절대 경로를 그대로 넣는다(글자 MAIN 을 넘기지 않는다).`] : []),
  ].join('\n')
}

/**
 * 폴더 dir 에서 git-dir·common-dir·show-toplevel 세 값을 읽는다(실패·옛 git 이면 undefined). GIT_DIR 등 저장소 지정 환경은 지워
 * 부른 곳(훅 안 등)의 저장소가 아니라 dir 을 보게 하고, git 이 timeout(ms) 안에 끝나지 않으면 포기한다(멈춘 git 이 구동기 시작을 막지 않게).
 * stderr 는 버린다 — 경고만 내고 성공한 git 도 stdout 으로 판정한다(WP-3038).
 */
function revParseMain(dir, timeout = 5000) {
  const env = { ...process.env }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete env[k]
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, env })
    const lines = out.replace(/\n$/, '').split('\n')
    // 옛 git(2.31 미만)은 --path-format 을 글자 그대로 되돌려 주어 첫 줄이 '/' 로 시작하지 않는다.
    if (lines.length !== 3 || !lines.every((l) => l.startsWith('/'))) return undefined
    const [gitDir, common, top] = lines
    return { gitDir, common, top }
  } catch {
    return undefined
  }
}

/** 경로의 실제 경로(심볼릭 링크를 푼 값) — 없으면 undefined. */
function realDir(p) {
  try {
    return realpathSync(p)
  } catch {
    return undefined
  }
}

/**
 * cwd 가 속한 저장소의 main 작업 폴더(절대 경로)를 구한다 — git-dir 이 common-dir 과 같으면 show-toplevel(--separate-git-dir·서브모듈도 작업 폴더가 나온다),
 * 아니면(연결된 워크트리) common-dir 의 부모를 후보로 삼는다. 후보는 scripts/gw-lib.sh gw_check_main 과 같은 규칙(그 폴더의 git-dir == common-dir 이고
 * show-toplevel 이 후보와 같은 실제 경로)으로 다시 확인해, 맞지 않으면(bare 저장소·separate-git-dir 클론의 워크트리 등) undefined — 스크립트가 거절할 값을
 * 프롬프트로 넘기지 않게. 저장소 밖이거나 git 이 없어도 undefined(프롬프트에 MAIN 줄을 넣지 않는다)(WP-3038). 판정을 바꾸면 gw_check_main 도 함께 고친다.
 */
export function mainDirOf(cwd) {
  // 두 번 부를 수 있어도 합쳐 5초 안에 끝낸다 — 시작 때 한 번 동기로 불리므로.
  const deadline = Date.now() + 5000
  const here = revParseMain(cwd)
  if (!here) return undefined
  const main = here.gitDir === here.common ? here.top : dirname(here.common)
  const left = deadline - Date.now()
  if (main !== here.top && left <= 0) return undefined
  const check = main === here.top ? here : revParseMain(main, left)
  if (!check || check.gitDir !== check.common) return undefined
  const top = realDir(check.top)
  return top !== undefined && top === realDir(main) ? main : undefined
}

/**
 * 구동기의 MAIN — start-agent 칸이면(agentDir·projectKey 가 있으면) 저장소를 두는 자리 `<agentDir>/repos/<projectKey>` 만 본다.
 * 그 폴더가 저장소 main 폴더 그 자체일 때만 쓰고(그 자리가 저장소가 아니면 git 이 위로 올라가 AI 폴더 저장소를 내므로 같은 실제 경로인지 견준다),
 * 아니면 undefined 다 — 칸의 cwd 는 그 자리 자체라 cwd 로 다시 구하면 같은 까닭으로 AI 폴더 저장소가 나간다(WP-3038 리뷰 후속).
 * 칸이 아니면(사람이 띄움) cwd 로 {@link mainDirOf} 를 구한다. 못 구하면 undefined(프롬프트에 MAIN 줄을 넣지 않는다).
 * gw-status 의 gw_status_main 과 같은 규칙이다 — 함께 고친다.
 */
export function driverMainDir({ agentDir, projectKey, cwd }) {
  if (!agentDir || !projectKey) return mainDirOf(cwd)
  // 없는 자리면 mainDirOf 가 undefined 다. 저장소가 아닌 자리면 git 이 위로 올라가 다른 폴더를 내므로 자리 자체인지 실제 경로로 견준다.
  const candidate = join(agentDir, 'repos', projectKey)
  const main = mainDirOf(candidate)
  return main !== undefined && realDir(main) === realDir(candidate) ? main : undefined
}

/**
 * 진행 요약에 넣을 미리보기 — 민감값을 먼저 숨긴 뒤 한 줄로 만든다(긴 토큰의 앞부분도 남기지 않는다). Codex·OpenCode 구동기가 함께 쓴다.
 */
export function safePreview(text) {
  // 셸 문자열의 이스케이프된 따옴표는 키·값 양쪽 경계로 인식해 JSON 인자의 비밀값도 가린다.
  const redacted = String(text)
    .replace(/\bBearer\s+[^\s"'`]+/gi, 'Bearer [REDACTED]')
    .replace(/(\b(?:[\w-]+_)?(?:token|api_key|password|secret)\b(?:\\*["'])?\s*[:=]\s*)(?:\\+"[\s\S]*?(?:\\+"|$)|\\+'[\s\S]*?(?:\\+'|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s,;"'`]+)/gi, '$1[REDACTED]')
    .replace(/\b(?:ak_|swp_)[^\s"'`,;]+/g, '[REDACTED]')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  // UTF-16 단위로 자르면 이모지가 깨지므로 120 Unicode code points 로 제한한다(WP-1423).
  return Array.from(redacted).slice(0, 120).join('')
}

/** 셸 한 단어로 감싼다(경로의 공백·따옴표). */
export function shellQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}
