import type { KeyboardEvent } from 'react'

// 클릭 가능한 표 행의 키보드 포커스 링(§2.8 ≥2px). 바깥 링은 표 감싸개(components/ui/table 의 overflow-x-auto)에 잘려
// 윗변만 보이므로 안쪽(ring-inset)으로 그리고, 기본 outline 과 겹치지 않게 끈다(WP-2477). clickableRowProps 를 쓰는 행의 className 에 더한다.
export const CLICKABLE_ROW_FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

// 클릭 가능한 <tr>(또는 임의 요소)에 키보드 접근성을 부여하는 공용 함수.
// React 훅이 아니라 순수 함수 — .map() 콜백 안에서 호출해도 Rules of Hooks 위반이 아니다.
// tabIndex=0 + Enter/Space onKeyDown 을 일괄 스프레드로 적용한다 (#810).
// role=button 은 붙이지 않는다 — WAI-ARIA 에서 button 은 자손을 표현용으로 만들어 td 가 cell 로 남지 않는다.
// 행은 기본 row 로 두고 aria-label 로 할 일을 알린다(row 는 저자 이름을 받아도 칸을 숨기지 않는다, WP-2525).
// 안에 버튼·링크가 없는 행에만 쓴다 — 있으면 안쪽 컨트롤의 이벤트가 행으로 올라와 행 이동을 일으킨다(WP-1555).
// 키(Enter/Space)는 아래 target 검사로 걸러도 마우스 클릭은 행 onClick 으로 그대로 올라오고, Tab 진입점도 행·컨트롤로 겹친다.
// 그런 표는 RoleListPage 처럼 이름 링크를 진입점으로 둔다.
export function clickableRowProps(onActivate: () => void, ariaLabel?: string) {
  return {
    tabIndex: 0,
    ...(ariaLabel != null ? { 'aria-label': ariaLabel } : {}),
    onClick: onActivate,
    onKeyDown: (e: KeyboardEvent) => {
      // 행 안 버튼·링크 등 자식에서 버블링된 키는 행이 가로채지 않는다.
      // 가로채면 preventDefault 로 자식 버튼의 Enter click 이 취소되고 행이 대신 활성화되던 문제(WP-1555).
      if (e.target !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onActivate()
      }
    },
  }
}
