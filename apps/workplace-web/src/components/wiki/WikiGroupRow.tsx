// 노트 트리의 날짜 묶음 행(WP-2527) — 날짜 제목 하위 페이지를 「연 › 월」로 묶어 접고 펴는 단추.

import { ChevronDown, ChevronRight } from 'lucide-react'

import { wikiTreeIndentPx } from '@/lib/wikiTree'

/**
 * 연·월 묶음 행. 화면에서만 있는 가상 묶음이라 드래그 대상이 아니고 ＋·⋯ 도 없다 —
 * SortableContext 밖의 평범한 button(Enter·Space 토글은 기본 동작)이다.
 * 라벨은 「2026년」「12월」, 오른쪽에 그 묶음의 페이지 수를 보인다.
 */
export function WikiGroupRow({
  groupKey,
  label,
  count,
  open,
  depth,
  onToggle,
}: {
  groupKey: string
  label: string
  count: number
  open: boolean
  depth: number
  onToggle: (key: string, open: boolean) => void
}) {
  return (
    // WP-2601: 스크린리더가 목록 항목·화면 단계(aria-level)로 읽도록 바깥 div 에 role 을 단다.
    <div role="listitem" aria-level={depth + 1} className="flex items-center" style={{ paddingLeft: wikiTreeIndentPx(depth) }}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label} ${count}개 페이지`}
        data-testid={`wiki-tree-group-${groupKey}`}
        onClick={() => onToggle(groupKey, open)}
        className="flex min-h-8 w-full min-w-0 items-center rounded text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <span className="flex size-8 shrink-0 items-center justify-center">
          {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
        </span>
        <span className="min-w-0 flex-1 truncate px-1 py-1">{label}</span>
        <span className="shrink-0 px-2 text-xs tabular-nums">{count}</span>
      </button>
    </div>
  )
}
