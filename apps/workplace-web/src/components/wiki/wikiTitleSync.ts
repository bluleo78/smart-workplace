import { extractApiErrorCode, isPermanentClientStatus } from '@/lib/api-error'
import { backoffDelay } from '@/lib/backoff'
import { toSingleLine } from '@/lib/singleLine'

/**
 * 노트 제목 입력의 동기화 판정(WP-287) — 본문은 실시간 동기화(Yjs)지만 제목은 짧은 REST 저장(나중 값 우선)이다.
 *
 * 규칙:
 * - 화면에 보이는 제목은 `local` 하나다. 입력 중(포커스)·보내기 대기(dirty)·응답 대기(pending) 동안엔 원격 제목이 덮지 않는다.
 * - 그 밖의 때엔 원격(캐시) 제목으로 맞춘다. 단, 내가 보냈던 옛 제목이 늦게 메아리쳐 오면(SSE 순서 역전) 마지막에 보낸
 *   제목을 유지한다 — 안 그러면 "abc"→"abcd" 를 연달아 저장했을 때 "abc" 의 늦은 이벤트가 화면을 되돌린다.
 * - 내가 보낸 적 없는 제목이 오면 진짜 원격 변경이므로 반영하고 보낸 기록을 비운다.
 * - 메아리는 몇 초 안에 오므로 보낸 기록은 ECHO_WINDOW_MS 동안만 메아리로 본다 — 그 뒤 같은 제목이 오면(남이 내 옛 제목으로
 *   되돌림) 진짜 원격 변경으로 반영한다. 안 그러면 내 화면만 마지막에 보낸 제목에 머물러 서버·사이드바와 영영 어긋난다.
 * - 저장이 일시 실패하면 입력을 되돌리지 않는다(dirty 로 남기고 createTitleSaver 가 간격을 두고 다시 보낸다).
 * - 다시 보내도 소용없는 실패(권한 없음·페이지 없음 등 4xx)면 내 입력을 포기하고(abandoned) 원격 제목을 다시 따른다.
 * - 보내기 대기 중 원격 제목으로 되돌리면(revert) 보낼 것이 없다 — 원격 제목을 다시 따른다.
 * - 원격 제목은 한 줄로 맞춰 받는다(WP-315) — API·MCP 로 개행이 든 제목이 저장돼 있어도 입력란엔 한 줄로 보인다.
 *   정규화한 값을 원격 기준으로 삼으므로 열기만 해서는 저장하지 않고, 사용자가 고치면 한 줄 값이 저장된다.
 */
export interface TitleSyncState {
  /** 입력란에 보이는 제목. */
  local: string
  /** 마지막으로 본 원격(캐시) 제목. */
  remote: string
  /** 입력란 포커스 중. */
  focused: boolean
  /** 바꿨지만 아직 보내지 않음(디바운스 대기·실패 후). */
  dirty: boolean
  /** 보냈고 응답을 기다리는 요청 수. */
  pending: number
  /** 최근 보낸 제목과 보낸 시각(오래된 → 최근). 늦은 메아리 판별용. */
  sent: { title: string; at: number }[]
  /** 알림이 사라진 뒤 제목 아래에 남는 실패 표시 — WP-2951. */
  saveError: string | null
}

export type TitleSyncAction =
  | { type: 'focus' }
  | { type: 'blur' }
  | { type: 'change'; title: string }
  | { type: 'sent'; title: string; now: number }
  /** stale 는 새 입력에 밀린 오래된 요청의 완료 — saveError 를 지우지 않는다(WP-2951). */
  | { type: 'settled'; stale?: boolean }
  | { type: 'failed' }
  | { type: 'abandoned' }
  | { type: 'remote'; title: string; now: number }
  | { type: 'saveError'; message: string }

/** 보낸 기록 보관 개수 — 메아리는 몇 초 안에 오므로 최근 몇 건이면 충분하다. */
const SENT_HISTORY = 10
/** 이 시간 안에 돌아온 내 옛 제목만 늦은 메아리로 본다. */
export const ECHO_WINDOW_MS = 10_000

const sentIncludes = (s: TitleSyncState, title: string) => s.sent.some((e) => e.title === title)

export function initTitleSync(remoteTitle: string): TitleSyncState {
  const remote = toSingleLine(remoteTitle)
  return { local: remote, remote, focused: false, dirty: false, pending: 0, sent: [], saveError: null }
}

/** 내 입력이 진행 중이 아니면 원격 제목으로 맞춘다(늦은 메아리면 마지막에 보낸 제목). */
function settle(s: TitleSyncState): TitleSyncState {
  if (s.focused || s.dirty || s.pending > 0) return s
  const local = sentIncludes(s, s.remote) ? s.sent[s.sent.length - 1].title : s.remote
  return local === s.local ? s : { ...s, local }
}

/**
 * 입력이 원격(서버) 제목과 같아졌으면 실패 표시를 지운다(WP-2951) — 그 순간 실패한 제목은 입력에 없고
 * 화면에 남은 제목은 이미 저장된 값이라 「이 제목은 저장되지 않았습니다」 가 사실이 아니기 때문이다.
 * blur 로 되돌림·남이 제목을 바꿔 밀어냄·abandoned 되돌림이 모두 이 규칙을 쓴다.
 */
function clearSaveErrorIfReverted(s: TitleSyncState): TitleSyncState {
  return s.local === s.remote ? { ...s, saveError: null } : s
}

export function titleSyncReducer(s: TitleSyncState, a: TitleSyncAction): TitleSyncState {
  switch (a.type) {
    case 'focus':
      return { ...s, focused: true }
    case 'blur':
      // blur 는 포커스를 떼는 순간 진행 중 입력을 원격 제목으로 되돌릴 수 있다(settle) — 되돌아 실패한 제목이
      // 사라졌으면 표시도 지워야 한다(WP-2951). 안 그러면 저장된 제목 아래에 옛 실패 안내가 남는다.
      return clearSaveErrorIfReverted(settle({ ...s, focused: false }))
    case 'change':
      // 응답 대기가 없는데 원격 제목으로 되돌렸으면 보낼 것이 없다(needsTitleSave 와 같은 판정).
      // 새 입력은 새 시도 — 지난 실패 표시는 이 문자열에 대한 오류가 아니므로 바로 지운다(WP-2951).
      return { ...s, local: a.title, dirty: needsTitleSave(s, a.title), saveError: null }
    case 'sent':
      return {
        ...s,
        dirty: false,
        pending: s.pending + 1,
        sent: [...s.sent, { title: a.title, at: a.now }].slice(-SENT_HISTORY),
      }
    case 'settled': {
      // 저장 성공 — 성공한 제목에 「저장되지 않았다」가 붙어 있으면 안 되므로 실패 표시를 지운다(WP-2951).
      // 단 오래된(새 입력에 밀린) 요청의 완료는 지금 입력에 남은 실패의 결과가 아니므로 최신 실패 표시를
      // 지우지 않는다 — 늦게 도착한 옛 제목 응답이 실패한 새 제목 아래 안내를 지우지 않게(WP-2951 검토 지적 2).
      const next = settle({ ...s, pending: Math.max(0, s.pending - 1) })
      return a.stale ? next : { ...next, saveError: null }
    }
    case 'failed':
      // 재시도 중 — 실패 표시는 그대로 남는다(WP-2951).
      return { ...s, pending: Math.max(0, s.pending - 1), dirty: true }
    case 'abandoned': {
      const next = settle({ ...s, pending: Math.max(0, s.pending - 1), dirty: false })
      // 입력이 원격 제목으로 되돌아 실패한 제목이 사라졌으면 표시도 지우고, 포커스 중이면(실패한 제목이 남아 있으면) 유지한다(WP-2951).
      return clearSaveErrorIfReverted(next)
    }
    case 'saveError':
      return { ...s, saveError: a.message }
    case 'remote': {
      const remote = toSingleLine(a.title)
      // 메아리로 볼 수 있는 최근 기록만 남긴다. 마지막에 보낸 제목은 판정 기준이라 시간과 무관하게 유지한다.
      const last = s.sent[s.sent.length - 1]
      const recent = s.sent.filter((e) => e === last || a.now - e.at <= ECHO_WINDOW_MS)
      // 최근에 보낸 적 없는 제목 = 진짜 원격 변경 → 보낸 기록은 더 이상 메아리 판별에 쓸 수 없다.
      const sent = recent.some((e) => e.title === remote) ? recent : []
      // 남이 제목을 바꾸면 settle 내 실패한 제목이 입력에서 밀려날 수 있다 — 그 순간 표시를 같은 규칙으로 지운다(WP-2951).
      return clearSaveErrorIfReverted(settle({ ...s, remote, sent }))
    }
  }
}

/**
 * 이 제목을 서버로 보내야 하는가 — 원격(서버) 제목과 같고 응답 대기 중인 저장도 없으면 이미 서버 값이라 보낼 것이 없다.
 * 응답 대기 중이면 그 저장이 서버 제목을 바꿀 수 있어 되돌림도 보내야 한다.
 */
export function needsTitleSave(s: TitleSyncState, title: string): boolean {
  return title !== s.remote || s.pending > 0
}

/** 첫 재시도 간격 — 실패마다 두 배. */
export const TITLE_RETRY_BASE_MS = 1000
/** 재시도 간격 상한. */
export const TITLE_RETRY_MAX_MS = 30_000
/** 같은 제목의 자동 재시도 횟수 상한 — 넘으면 멈추고 blur·언마운트·다음 입력 때 다시 보낸다. */
export const TITLE_RETRY_MAX_ATTEMPTS = 6

/** 노트가 옮겨 간 스페이스의 권한이 바뀌는 중이라 서버가 판정하지 못한 409 의 errors.code(WP-3498) — 잠시 뒤 다시 보내면 된다. */
export const PAGE_ACCESS_CHANGING_CODE = 'PAGE_ACCESS_CHANGING'

/**
 * 다시 보내도 결과가 같은 실패인가 — 4xx(요청 시간 초과 408·요청 과다 429·권한이 바뀌는 중 409 제외). 네트워크 오류·5xx 는 일시 실패.
 */
export function isPermanentTitleSaveError(err: unknown): boolean {
  if (extractApiErrorCode(err) === PAGE_ACCESS_CHANGING_CODE) return false
  return isPermanentClientStatus((err as { response?: { status?: number } } | null)?.response?.status)
}

export interface TitleSaverDeps {
  /** 제목 한 건 저장 요청. */
  send(title: string): Promise<unknown>
  /** 입력 멈춤 대기(디바운스). */
  debounceMs: number
  /** 보냄 / 성공 / 일시 실패(다시 보냄) / 포기 — titleSyncReducer 의 sent·settled·failed·abandoned 로 잇는다. */
  onSent(title: string): void
  /**
   * 요청 하나가 끝났다 — titleSyncReducer 의 settled 로 잇는다.
   * stale 는 새 입력에 밀린 오래된 요청의 완료 — 최신 실패의 표시(saveError)를 지우지 않도록 한다(WP-2951).
   */
  onSettled(stale: boolean): void
  onFailed(): void
  onAbandoned(): void
  /**
   * 실패 알림 — 성공하거나 사용자가 제목을 다시 입력하기 전까지 이어진 실패 중 첫 번째에만 부른다(재시도마다 토스트가 쌓이지 않게).
   * 게이트를 소비하는 건 현재 시도의 실패뿐이다 — 오래된 인플라이트 요청의 실패는 알림만 주고 게이트를 닫지 않아
   * 이어지는 새 시도의 실패도 다시 알린다. stale 일 때는 표시(saveError)도 세우지 않는다 — 입력에 남은 건 새 제목이라
   * 그 실패가 아니기 때문이다(WP-2951).
   */
  onError(err: unknown, stale: boolean): void
}

export interface TitleSaver {
  /** 입력이 바뀌었다 — 디바운스 뒤 보낸다. 대기 중인 재시도는 새 입력으로 대체된다. */
  schedule(title: string): void
  /** 대기 중인(디바운스·재시도 대기) 제목을 지금 보낸다 — blur·언마운트. */
  flush(): void
  /** 보낼 것을 버린다 — 원격 제목으로 되돌렸을 때. */
  cancel(): void
  /** 언마운트 — 대기 중인 제목을 보내고, 이후 실패는 재시도하지 않는다. */
  dispose(): void
}

/**
 * 제목 저장 스케줄러(WP-287) — 디바운스·blur/언마운트 즉시 보냄·일시 실패 재시도를 맡는다.
 *
 * 왜: 예전엔 실패하면 대기 중 제목을 이미 비운 뒤라 아무도 다시 보내지 않았다. 서버엔 옛 제목이 남고, 화면은 dirty 로 남아
 * 다른 사람의 제목 변경까지 영영 막았다. 이제 실패한 제목이 가장 최근 입력이면 대기 제목으로 되돌려 1s·2s·4s…(상한 30s)
 * 간격으로 최대 TITLE_RETRY_MAX_ATTEMPTS 번 다시 보낸다. 더 최근 입력이 이미 있으면 그 입력이 서버 값을 정하므로 버린다.
 */
export function createTitleSaver(deps: TitleSaverDeps): TitleSaver {
  let pending: string | null = null
  let latest: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let errorShown = false
  let disposed = false

  const clearTimer = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const send = (title: string) => {
    deps.onSent(title)
    deps.send(title).then(
      () => {
        // 오래된(새 입력에 밀린) 요청의 성공은 게이트·시도 횟수를 건드리지 않는다 — 오래된 성공이 최신 시도의
        // 연속 실패 게이트를 다시 열면 재시도 토스트가 다시 쌓이기 때문이다(WP-2951).
        if (title !== latest) {
          deps.onSettled(true)
          return
        }
        attempts = 0
        errorShown = false
        deps.onSettled(false)
      },
      (err: unknown) => {
        const stale = title !== latest
        // 실패 알림은 게이트가 열려 있을 때만 — 연속 실패의 첫 번째. 게이트를 소비하는 건 현재 시도의 실패뿐이다:
        // 오래된 인플라이트 요청의 실패가 새 입력이 연 게이트를 먹어 최신 시도의 알림을 놓치지 않게(WP-2951).
        if (!errorShown) deps.onError(err, stale)
        if (!stale) errorShown = true
        // 그새 더 최근 입력이 있으면(대기 중이든 이미 보냈든) 그 입력이 서버 값을 정한다 — 옛 제목은 다시 보내지 않고 이 요청만
        // 끝난 것으로 친다. dirty 로 표시하면 다시 보낼 사람이 없어 원격 제목을 영영 막는다.
        if (stale || pending != null) {
          deps.onSettled(stale)
          return
        }
        if (isPermanentTitleSaveError(err)) {
          // 다시 보내도 같다 — 내 입력을 포기하고 원격 제목을 따른다.
          latest = null
          deps.onAbandoned()
          return
        }
        deps.onFailed()
        pending = title
        attempts += 1
        if (disposed || attempts > TITLE_RETRY_MAX_ATTEMPTS) return
        clearTimer()
        timer = setTimeout(flush, backoffDelay(TITLE_RETRY_BASE_MS, TITLE_RETRY_MAX_MS, attempts))
      },
    )
  }

  function flush() {
    clearTimer()
    const title = pending
    pending = null
    if (title != null) send(title)
  }

  return {
    schedule(title) {
      clearTimer()
      pending = title
      latest = title
      attempts = 0
      // 새 입력은 새 시도 — 그 실패부터 다시 알린다(WP-2951).
      errorShown = false
      timer = setTimeout(flush, deps.debounceMs)
    },
    flush,
    cancel() {
      clearTimer()
      pending = null
      latest = null
      attempts = 0
    },
    dispose() {
      disposed = true
      flush()
    },
  }
}
