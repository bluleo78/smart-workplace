// 요약 위젯의 「오늘」 기준일(WP-2564) — 서버(워크스페이스) 오늘(GET /me/overview/today 의 today)을 쓴다.
// 내 작업 위젯의 「마감 지남」이 이 값을 기준으로 세므로, 요약의 「오늘 마감」·내 작업 행도 같은 날짜로 세야 브라우저 타임존이
// 서버와 달라도 같은 이슈가 두 분류에 잡히지 않는다. 서버 조회가 실패하면 로컬 날짜로 확정한다.
// 자정을 넘겨 쿼리 키가 바뀐 동안의 자리 데이터(어제 키의 서버 날짜, WP-2571)는 기준일로 쓰지 않고 로컬 날짜로 센다 — 새 응답이 오면 바뀐다.
// useMeToday 와 같은 쿼리 키라 SynthesisLayer·useSynthesisCounts·MyTasksBody 가 함께 써도 요청은 하나로 합쳐진다.
import { useMeToday } from '@/hooks/queries/useMeOverview'

import { localDateKey } from './synthesisDates'

/**
 * 홈 위젯 기준일 yyyy-MM-dd. enabled=false(카탈로그 미리보기)면 요청하지 않고 로컬 날짜를 쓴다.
 * ready — 기준일이 확정됐는지(서버 응답 성공·실패 모두, 또는 조회 안 함). false 인 동안 마감 의존 수·행은 로딩으로 둬야
 * 로컬 날짜로 센 값이 서버 날짜가 도착하며 바뀌는 깜빡임·값 점프가 없다.
 * 자리 데이터(isPlaceholderData)는 ready 로 보되 기준일은 로컬 날짜다 — 오프라인(조회 paused)이어도 목록을 가리지 않고, 어제 날짜로 세지도 않는다.
 * 같은 키 재조회가 실패해도 이미 받은 서버 날짜는 자리 데이터가 아니라 그대로 쓴다.
 */
export function useSynthesisToday(enabled = true): { todayKey: string; localNow: Date; ready: boolean } {
  const server = useMeToday({ enabled })
  const localNow = new Date()
  const ready = !enabled || server.isSuccess || server.isError
  const serverToday = server.isPlaceholderData ? undefined : server.data?.today
  return { todayKey: serverToday ?? localDateKey(localNow), localNow, ready }
}
