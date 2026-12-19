// 공용 달력(components/ui/calendar.tsx, react-day-picker) 날짜 단추의 접근 이름 — 월 보기 격자 이동(calendarGridNav)과 따로 둔다(WP-3075).
import { cachedDateFormatter } from './dateFormatterCache'

/**
 * 날짜 단추의 접근 이름 — 「2026년 12월 25일 금요일 성탄절, 오늘, 선택됨」(월 보기 calendarDayLabel 과 같은 순서).
 * labelDayButton 을 덮어쓰면서 modifiers 를 버리면 화면 읽기 도구가 오늘·고른 날짜를 알리지 못해
 * today·selected 를 이름 끝에 붙인다(WP-3075). react-day-picker v9 는 범위 선택에서 시작·끝·가운데 날(range_middle) 모두에
 * selected 를 켜므로 범위 안의 모든 날에 「선택됨」이 붙는다(시작·끝 구별은 하지 않는다).
 * 날짜 부분은 렌더마다 칸 수만큼 불리므로 캐시한 Intl 포맷터를 쓴다(WP-2799).
 * react-day-picker 의 Modifiers(Record<string, boolean>)를 그대로 받는다.
 * holiday 는 그 날의 공휴일 이름 — 날짜 바로 뒤에 붙인다(작은 달력의 공휴일 이름, WP-3033).
 */
export function dayButtonLabel(
  day: Date,
  modifiers: { today?: boolean; selected?: boolean },
  holiday?: string | null,
): string {
  const date = cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(day)
  return date + (holiday ? ` ${holiday}` : '') + (modifiers.today ? ', 오늘' : '') + (modifiers.selected ? ', 선택됨' : '')
}
