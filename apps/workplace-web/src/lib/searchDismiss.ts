// 상단 검색 단추는 창(모달 포함) 위에서도 눌린다(TopCenterSlot, z-70). Radix 는 그 누름과 팔레트 안 누름을 「바깥 누름」으로 보고
// 아래 창을 닫는다. 적던 내용을 둔 채 찾아보고 돌아오는 창만 여기서 거른다(WP-3640).
// 공용 Dialog·Sheet 에는 넣지 않는다 — 검색 결과로 화면이 바뀔 때 남은 창이 옮겨 간 곳에 저장할 수 있어,
// 앱 안 이동을 스스로 다루는 창(useNavigationHold)만 쓴다.

/** 검색 단추와 검색 팔레트(본체·딤)의 표식. */
const SEARCH_SURFACE = '[data-search-trigger], [data-search-palette]'

/**
 * Radix Dialog 의 onInteractOutside 에 끼워 넣는 핸들러 — 상단 검색에서 온 바깥 상호작용으로는 닫지 않는다(WP-3640).
 * 검색 팔레트는 non-modal 이고 아래 창의 React 자식이 아니라, 팔레트 안·딤 누름도 아래 창에는 바깥 누름이다.
 */
export function preventDismissOnSearch(event: Event): void {
  const target = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent?.target
  // 열린 팔레트를 문서에서도 확인한다 — 터치는 판정이 click 까지 밀려, 누른 요소(팔레트의 결과 줄 등)가 그 전에 사라질 수 있다.
  if (
    (target instanceof Element && target.closest(SEARCH_SURFACE)) ||
    document.querySelector('[data-search-palette][data-state="open"]')
  ) {
    event.preventDefault()
  }
}
