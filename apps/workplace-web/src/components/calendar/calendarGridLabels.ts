// WP-3176: 캘린더 화면의 두 달력 grid(사이드바·모바일 미니 달력 / 본문 월 뷰)가 같은 달에서 같은 이름을 갖지 않게 한다.
// 스크린리더 사용자가 두 grid 를 이름으로 구분하도록 접두어를 달리 둔다.
import { format } from 'date-fns'
import { ko } from 'date-fns/locale'

const monthText = (date: Date) => format(date, 'yyyy년 M월', { locale: ko })

/** 미니 달력 grid 이름 — 인자는 표시 중인 달의 날짜(달을 넘기면 이름도 따라 바뀐다). 예: 「미니 달력 2026년 12월」. */
export const miniCalendarGridLabel = (date: Date): string => `미니 달력 ${monthText(date)}`

/** 본문 월 뷰 grid 이름. 예: 「월 달력 2026년 12월」. */
export const monthViewGridLabel = (date: Date): string => `월 달력 ${monthText(date)}`

/** 미니 달력 두 곳(사이드바·모바일 패널)이 Calendar 에 넘기는 labels — 모듈 상수라 렌더마다 새 객체를 만들지 않는다. */
export const miniCalendarLabels = { labelGrid: miniCalendarGridLabel }
