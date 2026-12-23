// AI 위임 작업 묶음(WP-375 §5.4, WP-1211) — 서버가 묶음 단위로 정렬해 준 목록을 화면 묶음으로 바꾼다.
// 재정렬하지 않는다: 서버 순서대로 훑다가 처음 보는 묶음이면 머리를 넣고, 이미 있는 묶음의 행은 그 묶음에 붙인다(묶음 순서 = 처음 나온 순서). 모든 행이 머리 줄 하나 아래에 놓인다 —
// 같은 프로젝트 에픽 묶음(하위가 1개여도)과 프로젝트마다 하나인 「에픽 없음」 묶음(aiGroup.epicNumber null).
// 한 페이지 안의 묶음은 연속이지만, 이어 받는 중 순서가 바뀌면 같은 묶음이 떨어져 다시 올 수 있어 앞 묶음에 합친다(WP-3363) — 머리 줄·React key 가 겹치지 않게.
// 프로젝트 구간 나누기(splitByProject)는 내 작업과 함께 쓰려고 lib/projectRuns 로 옮겼다(WP-919).
import { epicTypeSummary } from '@/lib/epicColor'
import { issueEpicOf } from '@/lib/epicGroup'
import type { AgentWorkView, IssueResponse } from '@/types/issue'
import type { IssueTypeSummary } from '@/types/issueType'

/** 묶음 머리에 쓰는 에픽 요약 — 에픽 행이 있으면 그 행, 없으면 하위 행의 부모(또는 조부모 에픽, WP-1692) 참조에서. */
export interface EpicHead {
  projectKey: string
  number: number
  title: string
  type: IssueTypeSummary | null
  childCount: number
  childDoneCount: number
}

export type AiTaskEntry =
  | { kind: 'row'; issue: IssueResponse }
  | { kind: 'group'; key: string; epic: EpicHead; head: IssueResponse | null; children: IssueResponse[]; subRows: Record<number, IssueResponse[]> }
  | { kind: 'noEpic'; key: string; projectKey: string; size: number; children: IssueResponse[]; subRows: Record<number, IssueResponse[]> }

type GroupEntry = Extract<AiTaskEntry, { kind: 'group' | 'noEpic' }>

/** 묶음에 행을 붙인다(WP-1800) — family.headNumber 가 같은 묶음 children 의 머리 행을 가리키면 그 머리의 subRows 로, 아니면(머리가 없거나 못 찾음) children 에 그대로 둔다. 서버가 머리를 먼저 주므로 보통 앞선 행에서 찾힌다. 이어 받는 중 머리가 하위보다 늦게 목록에 들면 하위는 그대로 단독 행이다. */
function pushRow(group: GroupEntry, it: IssueResponse) {
  const headNumber = it.aiGroup?.family?.headNumber
  const head = headNumber == null ? undefined : group.children.find((c) => c.number === headNumber)
  if (head) (group.subRows[head.id] ??= []).push(it)
  else group.children.push(it)
}

/** 가족 머리 행의 마지막 보고 시각·정체 여부를 가족 전체 기준으로 바꾼다(WP-1800). 진행 중(endedAt 없음)이고 가족 최근 보고가 있을 때만 — 아니면 w 그대로(작업 예정은 제외).
 *  서버가 싣는 unreported·workerOffline·workerOfflineSince 는 spread 로 그대로 남는다.
 *  정체 경고는 가족 값이 끄기만 하고 새로 켜지는 않는다 — 서버 stale 은 머리의 살아 있는 작업 중 하나라도 무소식이면 참이라, 대표 작업이 무소식이 아닌데(예: 답변 필요) 경고가 뜨지 않게. */
export function familyLastReport(it: IssueResponse, w: AgentWorkView): AgentWorkView {
  const family = it.aiGroup?.family
  // 작업 예정(SUBMITTED)은 시작 보고가 없는 행이라 가족의 보고 시각이 아니라 행 자신의 updatedAt(넘겨받은 시각)이 「미시작」 경고의 기준이다(WP-3006).
  if (!family?.lastReportAt || w.endedAt || w.state === 'SUBMITTED') return w
  return { ...w, updatedAt: family.lastReportAt, stale: w.stale && (family.stale ?? false) }
}

/** 배지에 달 무소식 여부(WP-2689) — 가족 기준 마지막 보고(familyLastReport)가 stale 이고, 멈춘 워크플로우(조치 필요)가 아닐 때만. 대표 작업이 없으면 false. */
export function familyStale(it: IssueResponse, w: AgentWorkView | null | undefined): boolean {
  return !!w && !it.workflowSuspended && familyLastReport(it, w).stale
}

/** 멈춤(조치 필요)·사람 차례 행의 최근 보고 시각을 가족 기준으로 바꾼다(WP-2362 리뷰 후속). 서버는 가족을 가족 안 가장 늦은 시각(멈춘 시각·보고·사람 차례 진입)으로 정렬하므로,
 *  가족 머리 행이 자기 시각만 보이면 하위가 더 늦게 멈춰 위로 올라온 행이 오래된 시각으로 보인다 — 자기 시각과 가족 최근 보고 중 늦은 쪽을 쓴다. 자기 시각이 없으면 없는 그대로. */
export function familyReportAt(it: IssueResponse, ownAt: string | undefined): string | undefined {
  const familyAt = it.aiGroup?.family?.lastReportAt
  if (!ownAt || !familyAt) return ownAt
  return Date.parse(familyAt) > Date.parse(ownAt) ? familyAt : ownAt
}

/** 서버 순서를 유지한 채 행 목록을 에픽 묶음/「에픽 없음」 묶음 항목으로 바꾼다. aiGroup 이 없는 행(이전 서버 응답)만 머리 없는 단독 행이다. */
export function groupAiTasks(items: IssueResponse[]): AiTaskEntry[] {
  const out: AiTaskEntry[] = []
  // 이미 만든 묶음을 key 로 찾는다 — 직전 묶음만 보면 떨어져 다시 온 행이 같은 key 의 묶음을 또 만든다.
  const groups = new Map<string, GroupEntry>()
  for (const it of items) {
    const g = it.aiGroup
    // 묶음 정보가 없는 행 — 머리 없이 그대로(묶음 정보를 싣기 전 서버와 섞여도 행을 잃지 않게).
    if (!g) {
      out.push({ kind: 'row', issue: it })
      continue
    }
    // 「에픽 없음」 묶음 — 프로젝트마다 하나. 머리는 건수(size, 필터 적용 후 전체)만 그린다.
    if (g.epicNumber == null) {
      const key = `${it.projectKey}-no-epic`
      let group = groups.get(key)
      if (group?.kind !== 'noEpic') {
        group = { kind: 'noEpic', key, projectKey: it.projectKey, size: g.size, children: [], subRows: {} }
        groups.set(key, group)
        out.push(group)
      } else {
        // 이어 받는 사이 건수가 바뀌었을 수 있다 — 가장 나중에 받은 서버 건수로.
        group.size = g.size
      }
      pushRow(group, it)
      continue
    }
    const key = `${it.projectKey}-${g.epicNumber}`
    const isHead = it.number === g.epicNumber
    // 새 묶음의 첫 행 — 머리 항목을 만든다(같은 묶음의 뒤따르는 행은 아래에서 붙는다).
    let group = groups.get(key)
    if (group?.kind !== 'group') {
      // 하위 행이 머리를 만들 때 읽을 에픽 — 부모가 에픽이면 부모, 아니면(하위 태스크의 스토리 부모) 서버가 실은 조부모 에픽(WP-1692).
      const epicRef = isHead ? null : issueEpicOf(it)
      group = {
        kind: 'group',
        key,
        head: null,
        children: [],
        subRows: {},
        epic: {
          projectKey: it.projectKey,
          number: g.epicNumber,
          title: isHead ? it.title : (epicRef?.title ?? ''),
          // 머리 아이콘 색 = 에픽 색(WP-1017) — 머리가 에픽 행이면 그 epicColor, 하위 행이면 서버가 에픽 요약(부모 또는 조부모)에 실은 에픽 색.
          type: isHead ? epicTypeSummary(it) : (epicRef?.type ?? null),
          childCount: g.epicChildCount,
          childDoneCount: g.epicChildDoneCount,
        },
      }
      groups.set(key, group)
      out.push(group)
    }
    if (isHead) group.head = it
    else pushRow(group, it)
  }
  return out
}
