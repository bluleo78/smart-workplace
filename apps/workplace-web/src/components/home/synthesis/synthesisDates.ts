// 요약 위젯 날짜 헬퍼(WP-142) — SynthesisLayer(데스크톱)와 useSynthesisCounts(모바일 접힘 한 줄)가 같은 날짜 규칙을 쓰도록
// 한곳에 둔다(오늘 캘린더 범위 todayRange 는 lib/calendarRange). 쿼리 키(from/to)가 어긋나면 TanStack Query 가 요청을 합치지 못하므로 규칙을 복제하지 않는다.

/** yyyy-MM-dd(로컬) — 마감일(LocalDate) 비교용. */
export function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 마감 이슈 조회 끝 시각(ISO) — 로컬 오늘 범위의 끝(localTo)과 「기준일(todayKey) 다음 날 00:00(로컬)」 중 늦은 쪽(WP-2564).
 * 기준일을 서버(워크스페이스) 오늘로 쓰면 브라우저 로컬 날짜보다 앞설 수 있어, 로컬 상한만 쓰면 서버 오늘 마감 이슈가 조회 범위 밖이 된다.
 * 날짜 키가 같으면 localTo 를 그대로 돌려줘 두 화면(SynthesisLayer·useSynthesisCounts)의 쿼리 키가 같게 유지된다.
 */
export function dueQueryTo(todayKey: string, localTo: string): string {
  const [y, m, day] = todayKey.split('-').map(Number)
  const nextDay = new Date(y, m - 1, day + 1)
  return nextDay.getTime() > new Date(localTo).getTime() ? nextDay.toISOString() : localTo
}

/** 마감 이슈 조회 시작 시각 — 기준일의 1년 전(지남+오늘 마감을 한 번에 조회하기 위한 하한). */
export function dueQueryFrom(today: Date): string {
  const from = new Date(today)
  from.setFullYear(from.getFullYear() - 1)
  return from.toISOString()
}

/** yyyy-MM-dd 기준일 → 그 날 로컬 정오 Date — 로컬 날짜 부분으로 「오늘」을 판정하는 공용 함수(buildMyTaskRows·dueLabel)에 서버 기준일을 now 로 넘기는 용도(WP-2564). 정오라 시각 경계에 걸리지 않는다. */
export function dateFromKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, 12)
}

/** yyyy-MM-dd 키를 「M월 d일」로, 기준 연도(refYear)와 다른 해면 「yyyy년 M월 d일」로 — 시간대 변환 없이 키의 숫자만 쓴다. */
function monthDayLabel(key: string, refYear: number): string {
  const [y, m, d] = key.split('-').map(Number)
  return y === refYear ? `${m}월 ${d}일` : `${y}년 ${m}월 ${d}일`
}

/**
 * 요약 카드 기준일 한 줄 문구(WP-2574) — 마감은 서버(한국 시간) 오늘, 일정은 이 기기 오늘로 세므로 두 날짜가 다르면 둘을 풀어 쓴다.
 * 서버 값이 없거나(serverKey null — 미리보기·조회 실패·응답 전) 두 날짜가 같으면 null — 굳이 보일 필요가 없다.
 * 「올해」는 비교에 쓴 기기 날짜 키의 연도다 — formatDateOnlyMonthDay 처럼 기준 시각을 한국 날짜로 바꿔 판정하면
 * 한국보다 서쪽 기기의 연말(기기 12-31, 한국 01-01)에 기기 날짜 쪽에 연도가 붙고 한국 날짜 쪽에는 빠진다.
 */
export function basisDateLabel(serverKey: string | null, localKey: string): string | null {
  if (serverKey == null || serverKey === localKey) return null
  const refYear = Number(localKey.slice(0, 4))
  return `기준일 · 마감 ${monthDayLabel(serverKey, refYear)}(한국 시간) · 일정 ${monthDayLabel(localKey, refYear)}(이 기기 시간)`
}
