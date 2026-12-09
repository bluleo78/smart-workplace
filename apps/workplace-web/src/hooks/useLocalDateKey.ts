// 로컬 날짜(yyyy-MM-dd) 구독 훅(WP-2564) — 자정을 넘겨 열어 둔 화면이 「오늘」 을 어제로 들고 있지 않게 한다.
// 날짜가 바뀐 걸 렌더가 우연히 다시 돌 때만 알면 늦으므로, 탭이 다시 보일 때·창이 포커스를 얻을 때·1분마다 날짜를 다시 읽는다.
// 구독은 화면 전체에 하나다(WP-2574 리뷰 후속) — 위젯마다 타이머를 따로 두면 마운트 시각이 달라 자정 뒤 최대 60초 동안
// 요약·오늘 일정 위젯이 서로 다른 날을 보이고 같은 범위를 두 번 받는다. 모듈 저장소 하나를 useSyncExternalStore 로 읽어 모든 구독자가 함께 바뀐다.
// 값이 같으면 구독자에게 알리지 않으므로 평소 비용은 없다.
import { format } from 'date-fns'
import { useSyncExternalStore } from 'react'

const DATE_KEY_FORMAT = 'yyyy-MM-dd'
/** 날짜 변경 확인 주기(ms) — 탭이 계속 보이는 채로 자정을 넘기는 경우용. */
const DATE_CHECK_INTERVAL_MS = 60_000

const readKey = () => format(new Date(), DATE_KEY_FORMAT)

/** 지금 구독자들이 보는 날짜 키 — 확인 시점(타이머·가시성·포커스)에만 바뀐다. */
let currentKey = readKey()
const listeners = new Set<() => void>()
let stopWatching: (() => void) | null = null

/** 날짜를 다시 읽어 바뀌었으면 모든 구독자에게 한꺼번에 알린다. */
function sync() {
  const next = readKey()
  if (next === currentKey) return
  currentKey = next
  for (const listener of listeners) listener()
}

/** 첫 구독자가 생기면 타이머·이벤트를 하나만 걸고, 마지막 구독자가 떠나면 푼다. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!stopWatching) {
    // 아무도 구독하지 않던 동안 날짜가 넘어갔을 수 있다 — 첫 구독 때 바로 다시 읽어 낡은 값으로 첫 그림을 그렸으면 곧바로 고친다.
    sync()
    const id = setInterval(sync, DATE_CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    stopWatching = () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && stopWatching) {
      stopWatching()
      stopWatching = null
    }
  }
}

/**
 * 저장된 날짜 키. 구독자가 없으면(첫 화면·모두 떠난 뒤) 지금 날짜로 새로 읽는다 — 홈을 떠났다가 다음 날 돌아올 때
 * 어제 키로 첫 렌더를 해 어제 범위를 한 번 더 조회하지 않게. 구독자가 있는 동안은 sync 에서만 바뀌어 렌더 사이에 값이 같다.
 */
function getSnapshot(): string {
  if (listeners.size === 0) currentKey = readKey()
  return currentKey
}

/** 브라우저 로컬 오늘 yyyy-MM-dd — 자정을 넘기면 값이 바뀌어 이 값을 쿼리 키에 넣은 조회가 다시 받아진다. 모든 구독자가 같은 순간에 같은 값을 본다. */
export function useLocalDateKey(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
