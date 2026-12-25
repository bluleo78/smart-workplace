// 노트 트리의 「N개 더 보기」 행(WP-2526) — 한 부모의 자식이 많아 잘린 뒤쪽을 20개씩 펼치는 단추.

import { wikiTreeIndentPx } from '@/lib/wikiTree'

/**
 * 잘린 형제 뒤에 놓이는 「N개 더 보기」 행.
 * 들여쓰기는 WikiTreeRow 와 같은 규칙(wikiTreeIndentPx(depth)) + 접기 단추 자리(size-8, 32px)만큼 밀어 제목 열에 맞춘다.
 * 드래그 대상이 아니라 SortableContext 밖의 평범한 button 이다(기본 포커스·키보드 동작).
 */
export function WikiMoreRow({
  moreKey,
  parentId,
  depth,
  count,
  onClick,
}: {
  // 한도 상태 키 — 부모의 (나머지) 자식은 'p:<id>', 월 묶음은 그 묶음 key(WP-2527).
  moreKey: string
  // 페이지 부모의 더 보기면 그 id, 월 묶음의 더 보기면 null.
  parentId: number | null
  depth: number
  count: number
  onClick: (moreKey: string) => void
}) {
  return (
    // WP-2601: 스크린리더가 목록 항목·화면 단계(aria-level)로 읽도록 바깥 div 에 role 을 단다.
    <div role="listitem" aria-level={depth + 1} className="flex items-center" style={{ paddingLeft: wikiTreeIndentPx(depth) }}>
      <span className="size-8 shrink-0" />
      <button
        type="button"
        // testid 는 터치 행 ⋯ 메뉴(wiki-tree-more-<id>)와 겹치지 않게 따로 둔다. 포커스 이동은 data-more-key 로 찾는다(WP-2526 리뷰 후속).
        data-testid={`wiki-tree-show-more-${parentId ?? moreKey}`}
        data-more-parent={parentId ?? undefined}
        // 포커스 이동은 data-more-key 로 찾는다 — 월 묶음 더 보기는 부모 id 가 없다(WP-2527).
        data-more-key={moreKey}
        onClick={() => onClick(moreKey)}
        className="min-h-8 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {count}개 더 보기
      </button>
    </div>
  )
}
