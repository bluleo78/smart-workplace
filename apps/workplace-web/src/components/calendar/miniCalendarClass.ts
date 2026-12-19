import { cachedDateFormatter } from '@/lib/dateFormatterCache'
import { type HolidayMap,holidayName, restDayTone } from '@/lib/restDays'

// 미니 월 캘린더 공용 클래스 — 데스크톱 사이드바 미니 캘린더와 모바일 헤더 미니 달력(WP-136)이 같은 점 모양을 쓴다.
/**
 * 일정·마감이 있는 날 아래 점(dot) — Calendar modifiersClassNames.hasItems 용. `day-has-items` 는 E2E 판별 표식.
 * 고른 날(td[data-selected=true])은 채운 원(bg-primary) 위라 같은 primary 점이 묻혀 보이지 않는다 → 원 안 글자색(primary-foreground)으로.
 */
export const miniCalendarDotClass =
  'day-has-items relative after:absolute after:bottom-0.5 after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-primary data-[selected=true]:after:bg-primary-foreground'

/**
 * 작은 달력의 쉬는 날 modifier(WP-3033) — 공휴일 > 일요일 > 토요일 우선이라 토요일은 공휴일이 아닌 날만, 일요일은 공휴일이 아닌 날만 건다
 * (같은 칸에 빨강·파랑 클래스가 겹쳐 CSS 순서에 기대지 않게). 일요일·공휴일은 같은 빨강이라 겹쳐도 무방하나 한 modifier 로 모은다.
 */
export function miniRestDayModifiers(holidays: HolidayMap) {
  // 판정은 restDays.restDayTone 한 곳 — 공휴일이면 토요일이어도 holiday 라 saturday 에서 빠진다.
  return {
    saturday: (d: Date) => restDayTone(d, holidays) === 'saturday',
    // 공휴일이거나 일요일이면 빨강
    redDay: (d: Date) => {
      const tone = restDayTone(d, holidays)
      return tone === 'holiday' || tone === 'sunday'
    },
  }
}

/**
 * 쉬는 날 글자색 — 토큰만 쓴다. ui/calendar 가 같은 칸(td)에 오늘(text-accent-foreground)·달 밖(text-muted-foreground) 글자색을 붙이므로
 * 같은 우선순위로 겹치지 않게 not-data 변형(선택자 우선순위가 더 높다)으로 오늘·고른 날 칸에는 쉬는 날 색을 걸지 않는다 —
 * 오늘은 지금 강조 그대로, 고른 날은 채운 원 글자색 그대로. 달 밖 칸은 변형 덕에 muted 를 이겨 색을 지키고 opacity-60 으로 흐려진다.
 */
// 색(text-info-text·text-destructive-text)의 원본은 restDays.restDayTextClass — 여기선 Tailwind 가 읽도록 같은 글자를 풀어 쓴다.
// 클래스는 온전한 글자 그대로 쓴다 — Tailwind 는 소스 글자를 정적으로 훑어 CSS 를 만들므로 문자열을 이어 붙이면 클래스가 생성되지 않는다.
export const miniRestDayClassNames = {
  saturday: 'not-data-[today=true]:not-data-[selected=true]:text-info-text data-[outside=true]:opacity-60',
  redDay: 'not-data-[today=true]:not-data-[selected=true]:text-destructive-text data-[outside=true]:opacity-60',
}

/** 작은 달력 날짜 버튼의 접근 이름 — 기본 「2026년 12월 25일 금요일」 뒤에 공휴일 이름을 붙인다(없으면 기본 그대로). */
export function miniDayLabel(holidays: HolidayMap) {
  return (date: Date) => {
    const base = cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(date)
    const name = holidayName(date, holidays)
    return name ? `${base} ${name}` : base
  }
}
