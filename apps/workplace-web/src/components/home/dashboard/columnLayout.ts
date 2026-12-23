// 홈 위젯 열 배치(WP-3327) — 저장 순서를 「전체 폭 블록 / 세 열 블록」으로 나눈다. 보기와 편집이 함께 쓴다.
// CSS 그리드의 행 맞춤 대신 열마다 위로 붙이고, DOM 도 열 상자로 묶어 Tab 순서가 열 순서가 되게 한다.
import { isWideEntry, type ResolvedEntry } from './resolvedEntry'

/** 데스크톱 홈의 열 수. */
export const HOME_COLUMN_COUNT = 3

/** 배치 한 항목 — index 는 넘긴 목록에서의 자리(편집의 위·아래 이동 비활성 판정에 쓴다). */
export type LayoutItem = { entry: ResolvedEntry; index: number }

/** 배치 블록 — 폭을 다 쓰는 위젯 하나, 또는 그 사이의 위젯을 담은 열 묶음(columns 길이는 늘 HOME_COLUMN_COUNT). */
export type LayoutBlock = { kind: 'wide'; item: LayoutItem } | { kind: 'columns'; columns: LayoutItem[][] }

/**
 * 목록 순서를 블록으로 나눈다. 좁은 위젯은 현재 열 블록에 왼쪽부터 돌아가며 놓고,
 * 폭을 다 쓰는 위젯은 저장된 자리에서 블록을 끊는다 — 그 아래는 다시 왼쪽 열부터.
 * 카드 높이를 보지 않으므로 본문이 늦게 채워져도 카드가 열을 옮기지 않는다.
 */
export function layoutBlocks(entries: ResolvedEntry[]): LayoutBlock[] {
  const blocks: LayoutBlock[] = []
  // 지금 채우는 열 블록과 거기 놓은 수 — 전체 폭 위젯을 만나면 끝난다.
  let columns: LayoutItem[][] | null = null
  let placed = 0
  entries.forEach((entry, index) => {
    if (isWideEntry(entry)) {
      blocks.push({ kind: 'wide', item: { entry, index } })
      columns = null
      return
    }
    if (!columns) {
      columns = Array.from({ length: HOME_COLUMN_COUNT }, (): LayoutItem[] => [])
      blocks.push({ kind: 'columns', columns })
      placed = 0
    }
    columns[placed % HOME_COLUMN_COUNT].push({ entry, index })
    placed += 1
  })
  return blocks
}
