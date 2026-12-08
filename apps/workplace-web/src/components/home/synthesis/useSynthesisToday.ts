// 요약 위젯의 「오늘」 기준일(WP-2564) — 서버(워크스페이스) 오늘(GET /me/overview/today 의 today)을 쓴다.
// 내 작업 위젯의 「마감 지남」이 이 값을 기준으로 세므로, 요약의 「오늘 마감」·내 작업 행도 같은 날짜로 세야 브라우저 타임존이
// 서버와 달라도 같은 이슈가 두 분류에 잡히지 않는다. 서버 조회가 실패하면 로컬 날짜로 확정한다.
// useMeToday 와 같은 쿼리 키라 SynthesisLayer·useSynthesisCounts·MyTasksBody 가 함께 써도 요청은 하나로 합쳐진다.
import { useMeToday } from '@/hooks/queries/useMeOverview'
import { showsLoadError } from '@/lib/queryFailure'

import { localDateKey } from './synthesisDates'

/**
 * 홈 위젯 기준일 yyyy-MM-dd. enabled=false(카탈로그 미리보기)면 요청하지 않고 로컬 날짜를 쓴다.
 * ready — 기준일이 확정됐는지(서버 응답 성공·실패 모두, 또는 조회 안 함). false 인 동안 마감 의존 수·행은 로딩으로 둬야
 * 로컬 날짜로 센 값이 서버 날짜가 도착하며 바뀌는 깜빡임·값 점프가 없다.
 */
export function useSynthesisToday(enabled = true): { todayKey: string; localNow: Date; ready: boolean } {
  const server = useMeToday({ enabled })
  const localNow = new Date()
  // 실패 뒤 다시 부르는 중(pending, 데이터 없음)에도 확정 상태를 잇는다(WP-2566·WP-881) — isError 만 보면 다시 시도를 누르는 순간
  // ready 가 꺼져 내 작업 위젯 전체가 로딩 스켈레톤으로 바뀌고, 방금 누른 실패 안내가 사라진다. 기준일은 실패 때와 같이 로컬 날짜다.
  const ready = !enabled || server.isSuccess || showsLoadError(server)
  return { todayKey: server.data?.today ?? localDateKey(localNow), localNow, ready }
}
