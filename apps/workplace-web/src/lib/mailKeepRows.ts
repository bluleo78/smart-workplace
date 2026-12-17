// "안 읽은 메일만" 보기에서 연 메일 유지(WP-186) — 읽음이 되어 서버 결과에서 빠져도, 보기·토글을 바꾸기 전까지는 목록에서 빼지 않는다(Gmail 방식).
// 60초 주기·포커스 재조회가 행을 지워 읽는 도중 목록이 흔들리는 것을 막는다.
import type { EmailMessageSummary } from '@/types/mailMessage'

/**
 * next 에 없는 keptRows(선택 시점 스냅샷)를 끼워 수신 시각 내림차순(동률은 id 내림차순)으로 정렬한다. 서버 행이 있으면 서버 행이 우선.
 * WP-2982 대화 묶음 목록에서는 같은 대화가 서버 목록에 다른 대표로 남아 있어도 서버 행이 이긴다 — 「안 읽은 메일만」에서 대표를 읽으면
 * 서버가 그 대화의 다음 안 읽은 메일을 새 대표로 주는데, 옛 대표 사본까지 되살리면 같은 대화가 두 줄(같은 test id·aria-current 둘)이 된다.
 * 같은 대화인지는 서버 행 id 와 그 묶음의 이 메일함 메일(folderMessageIds), 사본의 folderMessageIds 가 겹치는지로 본다.
 */
export function mergeKeptRows(
  next: EmailMessageSummary[] | undefined,
  keptRows: ReadonlyMap<number, EmailMessageSummary> | undefined,
): EmailMessageSummary[] | undefined {
  if (!next) return undefined
  if (!keptRows || keptRows.size === 0) return next
  // 서버 목록이 덮는 메일 id — 행 자신 + 묶음 행이면 그 대화의 이 메일함 메일 전부.
  const present = new Set(next.flatMap(coveredIds))
  // 사본끼리도 같은 대화면 한 줄만 — 나중에 넣은(지금 연) 사본이 이긴다. 뒤에서부터 보며 고른 사본이 덮는 id 를 present 에 더해
  // 앞선 옛 사본을 거른다(C 를 연 뒤 B 를 읽어 대화가 서버에서 빠지면 C·B 사본이 둘 다 남아 같은 대화가 두 줄이 됐다).
  const revived: EmailMessageSummary[] = []
  for (const r of [...keptRows.values()].reverse()) {
    const ids = coveredIds(r)
    if (ids.some((id) => present.has(id))) continue
    revived.push(r)
    for (const id of ids) present.add(id)
  }
  if (revived.length === 0) return next
  const t = (r: EmailMessageSummary) => (r.receivedAt ? Date.parse(r.receivedAt) : 0)
  return [...next, ...revived].sort((a, b) => t(b) - t(a) || b.id - a.id)
}

/** 행이 덮는 메일 id — 행 자신 + 묶음 행이면 그 대화의 이 메일함 메일 전부(같은 대화인지 견줄 때 쓴다). */
function coveredIds(r: EmailMessageSummary): number[] {
  return [r.id, ...(r.conversation?.folderMessageIds ?? [])]
}

/**
 * WP-2982 유지 스냅샷에 한 행을 넣거나 바꾼 새 Map — 같은 대화(덮는 메일 id 가 겹치는)의 다른 사본은 뺀다.
 * 「안 읽은 메일만」 대화 묶음에서 대표가 바뀔 때마다 사본이 쌓이면 서버가 대화를 뺀 뒤 옛 대표 사본까지 되살아나므로,
 * 유지 집합은 대화마다 지금 사본 하나만 갖는다. 원본은 건드리지 않는다.
 */
export function withKeptRow(
  kept: ReadonlyMap<number, EmailMessageSummary>,
  id: number,
  row: EmailMessageSummary,
): Map<number, EmailMessageSummary> {
  const ids = new Set(coveredIds({ ...row, id }))
  const rows = new Map([...kept].filter(([k, r]) => k === id || !coveredIds(r).some((x) => ids.has(x))))
  return rows.set(id, row)
}

/** 유지 스냅샷의 seen 을 바꾼 새 Map — ids 에 있는 행만('all' 이면 전부). 없는 id 는 무시한다(행을 새로 넣지 않는다). */
export function markSeenInKept(
  kept: ReadonlyMap<number, EmailMessageSummary>,
  ids: readonly number[] | 'all',
  seen: boolean,
): Map<number, EmailMessageSummary> {
  const target = ids === 'all' ? null : new Set(ids)
  return new Map([...kept].map(([id, r]) => [id, !target || target.has(id) ? { ...r, seen } : r]))
}

/** 열린 메일 행(선택 시점 스냅샷)을 끼운 유지 스냅샷(WP-230) — 이미 유지 중이거나 row 가 없으면 kept 그대로. 원본은 건드리지 않는다. */
export function withOpenRow(
  kept: ReadonlyMap<number, EmailMessageSummary> | undefined,
  row: EmailMessageSummary | undefined,
): ReadonlyMap<number, EmailMessageSummary> | undefined {
  if (!row || kept?.has(row.id)) return kept
  return new Map(kept).set(row.id, row)
}
