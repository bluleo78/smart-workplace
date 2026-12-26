// 홈 위젯 열 배치(WP-3327) — 저장 순서를 「전체 폭 블록 / 열 블록」으로 나눈다. 보기와 편집이 함께 쓴다.
// CSS 그리드의 행 맞춤 대신 열마다 위로 붙이고, DOM 도 열 상자로 묶어 Tab 순서가 열 순서가 되게 한다.
import { isWideEntry, type ResolvedEntry } from './resolvedEntry'

/** 데스크톱 홈의 가장 많은 열 수. */
export const HOME_COLUMN_COUNT = 3

/** 열 최소 폭 — 편집 단추 여섯(212px)이 카드 안(248 - 여백 32 - 테두리 2 = 214px)에 한 줄로 드는 폭(WP-3647). */
const HOME_COLUMN_MIN_WIDTH = 248
/** 열 사이 간격(gap-4). */
const HOME_COLUMN_GAP = 16

/** 열 수별 격자 클래스 — Tailwind 가 소스에서 찾을 수 있게 온전한 이름으로 둔다. */
export const GRID_COLUMNS_CLASS: Record<number, string> = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3' }

/** 위젯 격자 폭에 최소 폭을 지키며 들어가는 열 수(1 ~ HOME_COLUMN_COUNT). */
export function homeColumnCount(width: number): number {
  const fit = Math.floor((width + HOME_COLUMN_GAP) / (HOME_COLUMN_MIN_WIDTH + HOME_COLUMN_GAP))
  return Math.min(Math.max(fit, 1), HOME_COLUMN_COUNT)
}

/** 배치 한 항목 — index 는 넘긴 목록에서의 자리(편집의 위·아래 이동 비활성 판정에 쓴다). */
export type LayoutItem = { entry: ResolvedEntry; index: number }

/** 배치 블록 — 폭을 다 쓰는 위젯 하나, 또는 그 사이의 위젯을 담은 열 묶음(columns 길이는 늘 layoutBlocks 에 준 열 수). */
export type LayoutBlock = { kind: 'wide'; item: LayoutItem } | { kind: 'columns'; columns: LayoutItem[][] }

/**
 * 목록 순서를 블록으로 나눈다. 좁은 위젯은 현재 열 블록에 왼쪽부터 돌아가며 놓고,
 * 폭을 다 쓰는 위젯은 저장된 자리에서 블록을 끊는다 — 그 아래는 다시 왼쪽 열부터.
 * 카드 높이를 보지 않으므로 본문이 늦게 채워져도 카드가 열을 옮기지 않는다.
 */
export function layoutBlocks(entries: ResolvedEntry[], columnCount: number = HOME_COLUMN_COUNT): LayoutBlock[] {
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
      columns = Array.from({ length: columnCount }, (): LayoutItem[] => [])
      blocks.push({ kind: 'columns', columns })
      placed = 0
    }
    columns[placed % columnCount].push({ entry, index })
    placed += 1
  })
  return blocks
}
