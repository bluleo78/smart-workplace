// issueListWindow — 이슈 목록 창 렌더링(WP-2241)이 쓰는 항목 배열과 높이.
// 그룹 머리·이슈 행을 한 줄로 늘어놓은 "항목" 단위로 행 범위를 계산해야 접힌 그룹·머리 행까지 같은 오프셋 표에 담긴다.
// 이 파일은 DOM 을 모르는 순수 함수만 둔다(범위 계산은 lib/rowWindow, 구독은 hooks/useRowWindow).
import { formatIssueKey } from '@/lib/issueKey'
import type { RowWindowSegment } from '@/lib/rowWindow'
import type { IssueResponse } from '@/types/issue'

/** 목록의 한 줄 — 그룹 머리, 또는 이슈 행(number 는 여러 프로젝트를 함께 보면 겹칠 수 있어 issueKey 를 함께 둔다. groupKey 는 그룹 모드에서 속한 그룹, 평면이면 null). */
export type ListEntry =
  | { kind: 'head'; groupKey: string }
  | { kind: 'row'; number: number; issueKey: string; groupKey: string | null }

/**
 * 화면에 그려지는 순서대로 항목을 만든다.
 * - 평면(groups 가 null): items 의 행만.
 * - 그룹: 그룹마다 [머리, (접히지 않았으면) 행들]. 접힌 그룹은 머리만 남는다.
 */
export function buildListEntries(
  items: IssueResponse[],
  groups: { key: string; issues: IssueResponse[] }[] | null,
  collapsed: ReadonlySet<string>,
): ListEntry[] {
  if (!groups) return items.map((it) => ({ kind: 'row', number: it.number, issueKey: formatIssueKey(it.projectKey, it.number), groupKey: null }))
  const entries: ListEntry[] = []
  for (const g of groups) {
    entries.push({ kind: 'head', groupKey: g.key })
    if (collapsed.has(g.key)) continue
    for (const it of g.issues) {
      entries.push({ kind: 'row', number: it.number, issueKey: formatIssueKey(it.projectKey, it.number), groupKey: g.key })
    }
  }
  return entries
}

/** 항목별 높이(px) — 머리는 headH, 행은 rowH. prefixOffsets 의 입력이다. */
export function entryHeights(entries: readonly ListEntry[], rowH: number, headH: number): number[] {
  return entries.map((e) => (e.kind === 'head' ? headH : rowH))
}

/** clipSegments 의 조각 — 그릴 항목 하나, 또는 생략 구간(from 포함·to 미포함, 구간 안으로 잘린 값). */
export type ClippedPart =
  | { kind: 'entry'; index: number }
  | { kind: 'spacer'; from: number; to: number }

/**
 * 전체 목록의 창 조각(windowedSegments)을 항목 구간 [start, end) 안으로 잘라 돌려준다. 그룹마다 tbody 가 따로라
 * 한 조각(생략 구간)이 그룹 경계를 넘을 수 있어, 각 그룹은 자기 구간과 겹치는 부분만 그린다.
 * segments 가 null(창 렌더링을 쓰지 않음)이면 구간의 모든 항목을 그대로 돌려준다.
 */
export function clipSegments(segments: readonly RowWindowSegment[] | null, start: number, end: number): ClippedPart[] {
  if (!segments) return Array.from({ length: Math.max(0, end - start) }, (_, k) => ({ kind: 'entry', index: start + k }))
  const parts: ClippedPart[] = []
  for (const seg of segments) {
    if (seg.kind === 'row') {
      if (seg.index >= start && seg.index < end) parts.push({ kind: 'entry', index: seg.index })
    } else {
      const from = Math.max(seg.from, start)
      const to = Math.min(seg.to, end)
      if (from < to) parts.push({ kind: 'spacer', from, to })
    }
  }
  return parts
}

/**
 * 항목을 유일하게 가리키는 키 — 행은 `row:<이슈 키>@<그룹 키|flat>`(같은 이슈가 여러 그룹에 보여도 구분), 그룹 머리는 `head:<그룹 키>`.
 * 번호만 쓰면 「모든 이슈」에서 번호가 같은 다른 프로젝트 행과 겹쳐 스크롤이 튀므로 이슈 키를 쓴다(WP-3390).
 * 다음 쪽이 붙어 항목 인덱스가 밀려도 보던 항목(스크롤 앵커)을 다시 찾는 데 쓴다.
 */
export function entryKey(entry: ListEntry): string {
  return entry.kind === 'head' ? `head:${entry.groupKey}` : `row:${entry.issueKey}@${entry.groupKey ?? 'flat'}`
}

/** 초점 고정(useRowFocusPin)의 행 키 — 묶음과 무관하게 번호만 쓴다. 상태를 바꿔 묶음이 달라지거나 여러 묶음에 보여도 같은 키다(WP-3302). 「모든 이슈」에서 번호가 겹치면 다른 프로젝트 행도 함께 그려질 뿐 스크롤 앵커에는 쓰지 않는다. */
export function rowPinKey(number: number): string {
  return `row:${number}`
}

/**
 * 상세에서 돌아온 초점이 찾는 행의 이슈 번호 — 그 묶음 키를 가진 행이 없으면 null(WP-3345).
 * groupKey 는 행이 가진 묶음 키 그대로 비교한다(평면 행은 null). 생략하면 어느 묶음이든 본다.
 * 실제로 그리는 항목에서 찾아야 한다 — 접힌 그룹이나 묶음 방식이 바뀐 목록에서 있다고 답하면 오지 않을 행을 끝없이 기다린다.
 */
export function returnRowNumber(entries: readonly ListEntry[], issueKey: string, groupKey?: string | null): number | null {
  for (const e of entries) {
    if (e.kind === 'row' && e.issueKey === issueKey && (groupKey === undefined || e.groupKey === groupKey)) return e.number
  }
  return null
}

/** 항목의 초점 고정 키 — 행은 rowPinKey, 그룹 머리는 `head:<그룹 키>`. 스크롤 앵커용 entryKey 와 달리 같은 이슈의 행은 키가 같다. */
export function entryPinKey(entry: ListEntry): string {
  return entry.kind === 'head' ? `head:${entry.groupKey}` : rowPinKey(entry.number)
}

/**
 * 창 렌더링 중 항목 요소(행·그룹 머리 tr)에 다는 위치 속성. index 는 항목 배열의 인덱스(0부터), 창을 쓰지 않으면 undefined 라 아무것도 달지 않는다.
 * data-index 는 초점 고정 훅이 항목을 찾는 표식이고, aria-rowindex 는 그리지 않은 행이 있어도 화면 읽기 도구가 표 안 위치를 안내하게 한다(머리 행이 1번).
 */
export function entryPosition(index: number | undefined): { 'data-index'?: number; 'aria-rowindex'?: number } {
  return index === undefined ? {} : { 'data-index': index, 'aria-rowindex': index + 2 }
}

/** 범위 밖이어도 늘 그려야 하는 항목을 고르는 조건 — 초점 항목의 고정 키·행 메뉴가 열린 행(없으면 null). */
export interface PinnedTargets {
  focusedKey: string | null
  menuNumber: number | null
  /** 끌기 중인 이슈 번호 — 끌다가 목록이 자동 스크롤돼도 원본 행(useDraggable)이 사라져 놓기가 무시되지 않게 고정한다. */
  dragNumber?: number | null
}

/**
 * 늘 그릴(pin) 항목 인덱스 집합. 같은 번호의 이슈가 여러 그룹에 보이면 모두 고정하고,
 * 초점이 그룹 머리 토글에 있으면 그 머리 항목도 고정한다(창 밖으로 나가 DOM 에서 사라지면 키보드 초점이 body 로 떨어진다).
 */
export function pinnedEntryIndices(entries: readonly ListEntry[], targets: PinnedTargets): Set<number> {
  const pinned = new Set<number>()
  // 고정할 대상이 하나도 없으면(대부분의 렌더) 항목을 훑지 않는다.
  if (targets.focusedKey == null && targets.menuNumber == null && targets.dragNumber == null) return pinned
  entries.forEach((e, i) => {
    if (
      entryPinKey(e) === targets.focusedKey ||
      (e.kind === 'row' && (e.number === targets.menuNumber || e.number === targets.dragNumber))
    ) {
      pinned.add(i)
    }
  })
  return pinned
}
