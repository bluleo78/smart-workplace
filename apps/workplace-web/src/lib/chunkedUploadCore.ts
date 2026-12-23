/**
 * 나눠 올리기 핵심(WP-1520 에서 시작, WP-3232 에서 드라이브·노트 녹음 공용으로 뽑음).
 *
 * 큰 파일을 요청 하나로 올리면 연결이 잠깐만 끊겨도 처음부터 다시 올려야 하고, 프록시 본문 한도에도 걸린다.
 * 그래서 서버 세션을 열어 조각(chunkSize) 단위로 보내고, 실패한 조각만 다시 보낸다.
 * 세션 id 는 저장소(localStorage)에 호출부가 정한 키(파일 지문)로 남겨, 창을 닫았다가 같은 파일을 다시 고르면
 * 서버가 받은 바이트(receivedBytes)부터 잇는다.
 *
 * 재시도·409 맞추기·진행률·세션 기억만 여기서 하고, 세션을 열고 조각을 보내는 실제 API 는 어댑터(드라이브·녹음)가 맡는다.
 */
import axios, { CanceledError } from 'axios'

/** 조각 하나의 최대 재시도 횟수와 회차별 대기(ms) — 1·2·4·8·16초 지수 대기. */
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000]

/** 세션 id 를 보관하는 저장소 — localStorage 와 같은 모양. 없거나(null) 막혀 있어도 업로드는 돈다(이어 올리기만 못 한다). */
export type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * 저장소에서 prefix 로 시작하는 세션 키를 지운다 — savedId 를 주면 값이 그 id 인 키만(그 업로드를 가리키는 기억만 비운다).
 * 순회 중 지우면 인덱스가 밀리므로 먼저 모은 뒤 지운다. 저장소 오류는 부르는 쪽이 삼킨다.
 */
export function forgetSessionsByPrefix(store: Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'>, prefix: string, savedId?: string | number): void {
  const keys: string[] = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key?.startsWith(prefix) && (savedId == null || store.getItem(key) === String(savedId))) keys.push(key)
  }
  for (const key of keys) store.removeItem(key)
}

/** 열린 업로드 세션 — 조각 크기·서버가 받은 바이트·전체 크기. */
export interface ChunkedSession<Id> {
  id: Id
  chunkSize: number
  receivedBytes: number
  size: number
}

/** 서버 API 를 감싸는 어댑터 — 드라이브·녹음이 저마다 구현한다. */
export interface ChunkedAdapter<Id, R> {
  /** 남긴 세션(savedId)이 살아 있으면 그 상태로, 죽었으면(404·410) 새로 연다. */
  open(savedId: Id | null): Promise<ChunkedSession<Id>>
  /** 서버가 지금까지 받은 바이트 — 409 응답에 받은 바이트가 없을 때 맞추는 데 쓴다. */
  status(id: Id): Promise<{ receivedBytes: number }>
  /** offset 자리에 조각 하나를 보낸다. onLoaded 는 이 조각에서 보낸 바이트 수. */
  put(id: Id, offset: number, blob: Blob, onLoaded: (loaded: number) => void, signal?: AbortSignal): Promise<{ receivedBytes: number }>
  /** 다 받은 세션을 마친다. */
  complete(id: Id): Promise<R>
  /**
   * 저장소에 남긴 문자열을 id 로 되돌린다 — 숫자 id(녹음)처럼 문자열이 아닌 id 만 준다. 읽을 수 없으면 null(새로 연다).
   * 없으면 문자열을 그대로 id 로 쓴다(드라이브).
   */
  parseSavedId?(raw: string): Id | null
  /**
   * 다시 해도 결과가 같은 「끝난 실패」인가(WP-3310) — 참이면 재시도·409 위치 맞추기 없이 바로 던지고 세션 키를 지운다(조각·완료 모두, keepsSession 이 참이면 남긴다).
   * 상태 코드만으로는 못 가르는 실패(이름 충돌 409·용량 부족 507)가 있는 어댑터만 준다. 없으면 상태 코드 규칙만 따른다(드라이브·녹음).
   */
  isFinal?(err: unknown): boolean
  /**
   * 실패했지만 서버 세션은 살아 있어 나중에 이어 갈 수 있는가(WP-3310) — 참이면 isFinal·4xx 라도 세션 키를 남긴다.
   * 파일이 잠겼거나 용량이 모자란 경우처럼, 사용자가 원인을 푼 뒤 다시 시도할 때 처음부터 다시 올리지 않게 하려는 것이다.
   */
  keepsSession?(err: unknown): boolean
}

/** 바깥 의존성 — 기본값은 localStorage·타이머·online 이벤트. 테스트는 가짜를 넣는다. */
export interface ChunkedCoreDeps {
  storage: () => SessionStore | null
  /** ms 만큼 기다린다. signal 이 끊기면 즉시 reject 해야 한다. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  /** 온라인이면 바로, 오프라인이면 다시 온라인이 될 때까지 기다린다. signal 이 끊기면 즉시 reject 해야 한다. */
  waitForOnline: (signal?: AbortSignal) => Promise<void>
}

export interface ChunkedRunOptions<Id> {
  signal?: AbortSignal
  /** 전체 진행률(0~100 정수) — 정수 % 가 바뀔 때만 부른다. */
  onProgress?: (percent: number) => void
  /** 세션이 열렸을 때 그 id 를 알린다 — 녹음 진행 항목이 녹음 id 를 알게 한다. */
  onSession?: (id: Id) => void
}

/**
 * 한 키에 묶은 세션 id 저장소 — 읽기·쓰기·지우기의 어떤 오류도 업로드를 막지 않게 삼킨다.
 * 가득 참·차단이면 이어 올리기만 못 할 뿐 업로드는 계속하고, 지우지 못한 키는 다음 시도에서 상태 조회 404 로 정리된다.
 */
function sessionSlot(store: SessionStore | null, key: string) {
  const attempt = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn()
    } catch {
      return fallback
    }
  }
  return {
    get: () => attempt(() => store?.getItem(key) ?? null, null),
    set: (value: string) => attempt(() => store?.setItem(key, value), undefined),
    remove: () => attempt(() => store?.removeItem(key), undefined),
  }
}

/** 응답 상태 코드 — 응답 없이 끝난(네트워크) 오류는 undefined. */
export function statusOf(err: unknown): number | undefined {
  return axios.isAxiosError(err) ? err.response?.status : undefined
}

/**
 * 409(UPLOAD_OFFSET_MISMATCH·UPLOAD_INCOMPLETE) 응답 errors.receivedBytes(문자열 숫자) — 서버가 지금까지 받은 바이트.
 * 없거나 숫자가 아니면 null(호출부가 상태 조회로 맞춘다).
 */
function conflictReceivedBytes(err: unknown): number | null {
  if (!axios.isAxiosError(err)) return null
  const raw = (err.response?.data as { errors?: { receivedBytes?: unknown } } | undefined)?.errors?.receivedBytes
  if (raw == null || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

/**
 * 다시 보내 볼 만한 실패인가 — 응답 없는 axios 네트워크 오류(연결 끊김·시간 초과)·5xx·408·429.
 * 그 밖의 4xx(권한·형식·크기 413·범위 400 등)는 다시 보내도 같으므로 바로 실패로 끝낸다.
 * axios 오류가 아닌 것(TypeError 같은 코드 버그)은 응답이 없어도 재시도하지 않는다 — 다섯 번 기다려 봐야 같은 버그라 바로 드러낸다.
 */
function isRetryable(err: unknown): boolean {
  if (!axios.isAxiosError(err) || axios.isCancel(err)) return false
  if (!err.response) return true
  const { status } = err.response
  return status >= 500 || status === 408 || status === 429
}

/**
 * 세션 키를 지워야 하는 실패인가 — 응답이 왔고 재시도로 풀리지 않는 4xx(400·403·404·413 등). 409(위치 맞추기)는 제외한다.
 * 이런 실패 뒤 키를 남기면 같은 파일을 다시 고를 때마다 같은 세션으로 이어 가다 같은 오류에 막힌다 — 새 세션으로 시작하게 지운다.
 * 네트워크 오류·5xx·408·429 는 다음에 이어 올릴 수 있으니 키를 남긴다.
 */
function shouldForgetSession(err: unknown): boolean {
  const status = statusOf(err)
  return status != null && status !== 409 && !isRetryable(err)
}

/**
 * 파일 하나를 세션을 열어 조각으로 이어 올린다.
 * 취소(signal)면 진행 중 요청을 끊고 세션 키를 지운 뒤 axios 취소 오류를 던진다 — 서버 세션 지우기는 호출부(어댑터 쪽)가 한다.
 * 재시도를 다 써서 실패하면 세션 키를 남겨, 같은 파일을 다시 고르면 끊긴 자리부터 잇는다.
 */
export async function runChunkedUpload<Id extends string | number, R>(
  file: File,
  sessionKey: string,
  adapter: ChunkedAdapter<Id, R>,
  options: ChunkedRunOptions<Id>,
  deps: ChunkedCoreDeps,
): Promise<R> {
  const { signal, onProgress, onSession } = options
  const slot = sessionSlot(deps.storage(), sessionKey)

  // 진행률은 정수 % 가 바뀔 때만 알린다 — onUploadProgress 가 자주 와도 다시 그리기를 줄인다.
  let lastPercent = -1
  const report = (bytes: number) => {
    if (!onProgress) return
    const percent = Math.min(100, Math.floor((bytes * 100) / file.size))
    if (percent !== lastPercent) {
      lastPercent = percent
      onProgress(percent)
    }
  }

  try {
    const saved = slot.get()
    const savedId = saved == null ? null : adapter.parseSavedId ? adapter.parseSavedId(saved) : (saved as Id)
    const opened = await adapter.open(savedId)
    // 남긴 세션이 죽어 새로 열었으면 새 id 로 바꿔 적는다.
    if (saved !== String(opened.id)) slot.set(String(opened.id))
    onSession?.(opened.id)
    let offset = opened.receivedBytes
    report(offset)

    // 조각 반복 — 서버가 받은 자리(offset)부터 끝까지. 다 보내면 complete, 덜 받았다는 409 면 상태를 다시 맞춰 잇는다.
    for (;;) {
      while (offset < file.size) {
        offset = await sendChunk(opened.id, offset, opened.chunkSize)
        report(offset)
      }
      try {
        const result = await adapter.complete(opened.id)
        slot.remove()
        return result
      } catch (err) {
        if (statusOf(err) !== 409 || signal?.aborted || adapter.isFinal?.(err)) throw err
        // 서버가 아직 다 받지 못했다(UPLOAD_INCOMPLETE) — 응답의 받은 바이트(없으면 상태 조회)로 맞추고 남은 조각을 보낸다.
        const received = conflictReceivedBytes(err) ?? (await adapter.status(opened.id)).receivedBytes
        if (received >= file.size) throw err
        offset = received
      }
    }
  } catch (err) {
    if (signal?.aborted || axios.isCancel(err)) {
      // 취소 — 이어 올릴 일이 없으니 키를 지운다. 서버 세션은 호출부가 지운다.
      slot.remove()
      throw axios.isCancel(err) ? err : new CanceledError()
    }
    // 재시도로 풀리지 않는 4xx(세션 없음 404·권한 403·형식 400·크기 413 등) — 남긴 키로는 이어 갈 수 없으니 지운다.
    // 네트워크 오류·5xx 등 일시적 실패는 키를 남겨 다음에 같은 파일을 고르면 잇는다.
    // 어댑터가 끝난 실패로 본 것은 409·5xx 라도 지우고, 세션이 살아 있다고 본 것은 남긴다.
    if (!adapter.keepsSession?.(err) && (adapter.isFinal?.(err) || shouldForgetSession(err))) slot.remove()
    throw err
  }

  /**
   * offset 부터 조각 하나를 보내고 서버가 받은 다음 offset 을 돌려준다.
   * 실패하면 같은 조각을 최대 5번 다시 보낸다(오프라인이면 온라인이 될 때까지 먼저 기다린 뒤 1·2·4·8·16초 대기).
   * 409 면 서버가 실제로 받은 바이트(응답 errors.receivedBytes, 없으면 상태 조회)로 맞춰 돌려준다 — 앞선 시도가 서버엔 닿았는데 응답만 잃은 경우다.
   */
  async function sendChunk(id: Id, offset: number, chunkSize: number): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      const end = Math.min(offset + chunkSize, file.size)
      try {
        const { receivedBytes } = await adapter.put(
          id,
          offset,
          file.slice(offset, end),
          (loaded) => report(offset + Math.min(loaded, end - offset)),
          signal,
        )
        return receivedBytes
      } catch (err) {
        if (signal?.aborted || axios.isCancel(err) || adapter.isFinal?.(err)) throw err
        if (statusOf(err) === 409) {
          const synced = conflictReceivedBytes(err) ?? (await adapter.status(id)).receivedBytes
          if (synced !== offset) return synced
          // 서버 값이 지금 offset 과 같다면 맞출 게 없다 — 재시도 횟수를 써서 무한 반복을 막는다.
        } else if (!isRetryable(err)) {
          throw err
        }
        if (attempt >= RETRY_DELAYS_MS.length) throw err
        await deps.waitForOnline(signal)
        await deps.sleep(RETRY_DELAYS_MS[attempt], signal)
      }
    }
  }
}
