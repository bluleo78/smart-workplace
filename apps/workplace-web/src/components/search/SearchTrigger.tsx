// 상단 검색 트리거(WP-1353) — 32px 원형 🔍 버튼과 그것이 여는 가운데 팔레트를 한 덩어리로 둔다.
// 버튼 크기는 TopCenterSlot 의 150px 계산(칩 반폭 70 + 간격 8 + 이 아이콘 32 + 간격 8 + 도움말 「?」 32)과 맞물리므로 바꾸면 그쪽도 고친다.
// 팔레트는 Radix 포털로 뜨므로 이 틀의 크기·위치에 영향이 없다.
import { Search } from 'lucide-react'

import { TOP_CENTER_ROUND_BUTTON } from '@/components/layout/topCenterButton'

import { SearchPalette } from './SearchPalette'
import { useSearchPalette } from './useSearchPalette'

export function SearchTrigger() {
  const { open, setOpen, session } = useSearchPalette()
  return (
    <>
      <button
        type="button"
        data-testid="global-search-toggle"
        // 새 이슈 창처럼 검색 중에도 남는 창이 이 단추 누름을 알아보는 표식(lib/searchDismiss, WP-3640).
        data-search-trigger
        aria-label="검색 (/)"
        title="검색 (/)"
        // 열린 채 다시 눌러도 팔레트의 「바깥 누름」으로 닫혔다가 click 으로 다시 열리지 않게(깜빡임·검색어 초기화) 누름 단계에서 막는다.
        // 팔레트의 바깥 누름 감지는 document 의 pointerdown 이라 전파를 끊어야 닿지 않는다.
        onPointerDown={(e) => {
          if (open) e.stopPropagation()
        }}
        // non-modal 팔레트는 포커스 트랩이 없다 — 열린 채 버튼을 누르면 mousedown 기본 동작이 포커스를 입력에서 버튼으로 옮겨
        // 이어 치던 글자를 잃는다(WP-2534 — SearchPalette 의 modal={false} 보완, 위 onPointerDown 과 짝). 열려 있을 때만 막아, 닫혀 있을 땐 평소처럼 버튼이 포커스를 받는다.
        onMouseDown={(e) => {
          if (open) e.preventDefault()
        }}
        onClick={() => setOpen(true)}
        className={TOP_CENTER_ROUND_BUTTON}
      >
        <Search className="h-4 w-4" aria-hidden />
      </button>
      {/* 다른 화면이 openSearchPalette({ q, app }) 로 연 검색어·탭도 이 팔레트가 받는다(WP-1356). */}
      <SearchPalette open={open} onOpenChange={setOpen} session={session} />
    </>
  )
}
