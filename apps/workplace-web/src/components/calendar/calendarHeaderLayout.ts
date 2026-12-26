// 데스크톱 캘린더 머리 줄 배치를 폭으로 고른다(WP-3582). 옆 패널이 열리면 창 폭이 아니라 머리 줄 폭이 줄어 머리 줄 폭이 기준이다.

/** buttons = 보기 단추 다섯 개, select = 선택 상자, stacked = 「오늘 ‹ ›」와 선택 상자를 아래 줄로. */
export type CalendarHeaderLayout = 'buttons' | 'select' | 'stacked'

// 기준은 둘이다. 제목 앞에 사이드바 여는 단추(40px)가 보이면 두 자리 달에서 단추 다섯 개로 606px, 「작업주」 선택 상자로 494px 까지
// 연월이 잘려 607·500 을 쓴다. 단추가 없으면 그만큼 여유가 있어 600·460 이다(604px 은 단추 다섯 개 — 확정안).
const WIDTHS = { select: 600, stacked: 460 }
const OPENER_WIDTHS = { select: 607, stacked: 500 }

/** 머리 줄 폭(px, 소수 가능)과 여는 단추 유무에 맞는 배치 — 기준값과 같으면 좁은 쪽이다. */
export function calendarHeaderLayout(width: number, openerShown: boolean): CalendarHeaderLayout {
  const max = openerShown ? OPENER_WIDTHS : WIDTHS
  if (width <= max.stacked) return 'stacked'
  if (width <= max.select) return 'select'
  return 'buttons'
}
