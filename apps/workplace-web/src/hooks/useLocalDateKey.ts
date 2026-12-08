// 로컬 날짜(yyyy-MM-dd) 구독 훅(WP-2564) — 자정을 넘겨 열어 둔 화면이 「오늘」 을 어제로 들고 있지 않게 한다.
// 날짜가 바뀐 걸 렌더가 우연히 다시 돌 때만 알면 늦으므로, 탭이 다시 보일 때·창이 포커스를 얻을 때·1분마다 날짜를 다시 읽는다.
// 값이 같으면 setState 가 렌더를 만들지 않으므로 평소 비용은 없다.
import { format } from 'date-fns'
import { useEffect, useState } from 'react'

const DATE_KEY_FORMAT = 'yyyy-MM-dd'
/** 날짜 변경 확인 주기(ms) — 탭이 계속 보이는 채로 자정을 넘기는 경우용. */
const DATE_CHECK_INTERVAL_MS = 60_000

/** 브라우저 로컬 오늘 yyyy-MM-dd — 자정을 넘기면 값이 바뀌어 이 값을 쿼리 키에 넣은 조회가 다시 받아진다. */
export function useLocalDateKey(): string {
  const [key, setKey] = useState(() => format(new Date(), DATE_KEY_FORMAT))
  useEffect(() => {
    const sync = () => setKey(format(new Date(), DATE_KEY_FORMAT))
    const id = setInterval(sync, DATE_CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])
  return key
}
