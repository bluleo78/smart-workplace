// 노트 트리의 「N개 더 보기」 행(WP-2526) — 한 부모의 자식이 많아 잘린 뒤쪽을 20개씩 펼치는 단추.

// WikiTreeRow 의 들여쓰기 폭과 같다.
const INDENT = 16

/**
 * 잘린 형제 뒤에 놓이는 「N개 더 보기」 행.
 * 들여쓰기는 WikiTreeRow 와 같은 규칙(depth * INDENT) + 접기 단추 자리(w-6)만큼 밀어 제목 열에 맞춘다.
 * 드래그 대상이 아니라 SortableContext 밖의 평범한 button 이다(기본 포커스·키보드 동작).
 */
export function WikiMoreRow({
  parentId,
  depth,
  count,
  onClick,
}: {
  parentId: number
  depth: number
  count: number
  onClick: (parentId: number) => void
}) {
  return (
    <div className="flex items-center" style={{ paddingLeft: depth * INDENT }}>
      <span className="h-6 w-6 shrink-0" />
      <button
        type="button"
        data-testid={`wiki-tree-more-${parentId}`}
        onClick={() => onClick(parentId)}
        className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {count}개 더 보기
      </button>
    </div>
  )
}
