// 메일 「크게 보기」(WP-2277) — 주소 view=full 이 단일 원천이다. 판정·주소 만들기를 순수 함수로 둔다.

/** 크게 보기 주소 키. */
export const MAIL_FULL_VIEW_PARAM = 'view'
/** 크게 보기 켜짐 값. */
export const MAIL_FULL_VIEW_VALUE = 'full'

/**
 * 크게 보기가 실제로 적용되는지 — 주소가 view=full 이고, 데스크톱이며, 메일이 열려 있을 때만 참.
 * 모바일이거나 메일이 없으면 주소에 view=full 이 남아 있어도 평소 칸 구성을 보인다.
 * hasMessage 는 호출부가 주소의 messageId 가 비어 있지 않은지로 판정해 넘긴다.
 */
export function isMailFullView(
  search: URLSearchParams,
  opts: { isMobile: boolean; hasMessage: boolean },
): boolean {
  return search.get(MAIL_FULL_VIEW_PARAM) === MAIL_FULL_VIEW_VALUE && !opts.isMobile && opts.hasMessage
}

/** 크게 보기 켬/끔을 반영한 새 쿼리를 만든다 — 입력은 바꾸지 않고, view 외의 키(messageId·folder 등)는 보존한다. */
export function withMailFullView(search: URLSearchParams, on: boolean): URLSearchParams {
  const next = new URLSearchParams(search)
  if (on) next.set(MAIL_FULL_VIEW_PARAM, MAIL_FULL_VIEW_VALUE)
  else next.delete(MAIL_FULL_VIEW_PARAM)
  return next
}
