// AI 위임 작업 표의 항목 배열(WP-3574) — 프로젝트 머리·묶음 머리·행을 화면 순서대로 한 줄로 편다.
// 창 렌더링이 화면 근처 항목만 그리려면 머리 줄까지 같은 인덱스·높이 표에 담겨야 한다. DOM 을 모르는 순수 함수만 둔다.
import { formatIssueKey } from '@/lib/issueKey'
import { type ProjectRun, splitByProject } from '@/lib/projectRuns'
import type { IssueResponse } from '@/types/issue'

import { type AiTaskEntry, groupAiTasks } from './aiTaskGroups'

/** 표의 한 줄 — key 는 목록 안에서 하나뿐이라 순서가 바뀌어도 같은 줄을 다시 찾는다(스크롤 앵커·초점 고정·React key). */
export type AiTableEntry =
  | { kind: 'project'; key: string; run: ProjectRun; first: boolean }
  | { kind: 'head'; key: string; group: Exclude<AiTaskEntry, { kind: 'row' }> }
  | { kind: 'row'; key: string; issue: IssueResponse; inGroup: boolean; showParent: boolean; depth: 1 | 2 }

/** 프로젝트 구간(tbody 하나)이 차지하는 항목 범위 [start, end). */
export interface AiTableSection {
  key: string
  start: number
  end: number
}

/** 서버 순서 그대로의 행을 표 항목과 프로젝트 구간으로 바꾼다. */
export function buildAiTableEntries(items: IssueResponse[]): { entries: AiTableEntry[]; sections: AiTableSection[] } {
  const entries: AiTableEntry[] = []
  const sections: AiTableSection[] = []
  const pushRow = (issue: IssueResponse, inGroup: boolean, showParent: boolean, depth: 1 | 2) =>
    entries.push({ kind: 'row', key: `row:${issue.id}`, issue, inGroup, showParent, depth })
  for (const run of splitByProject(items)) {
    const start = entries.length
    entries.push({ kind: 'project', key: `project:${run.key}`, run, first: start === 0 })
    for (const e of groupAiTasks(run.items)) {
      if (e.kind === 'row') {
        pushRow(e.issue, false, true, 1)
        continue
      }
      entries.push({ kind: 'head', key: `head:${e.key}`, group: e })
      for (const c of e.children) {
        // 에픽 묶음 하위는 머리가 부모를 말하니 칩을 숨기고, 「에픽 없음」 하위는 남긴다(WP-1211).
        pushRow(c, true, e.kind === 'noEpic', 1)
        // 진행 중인 하위(WP-1800)는 머리 행 바로 뒤에 한 단계 더 들여써 잇는다. 부모가 머리면 바로 위라 칩을 숨기고, 손자는 실제 부모를 칩으로 남긴다.
        for (const s of e.subRows[c.id] ?? []) pushRow(s, true, s.parent?.number !== c.number, 2)
      }
    }
    sections.push({ key: run.key, start, end: entries.length })
  }
  return { entries, sections }
}

/** 상세를 닫고 돌아온 초점이 찾는 이슈 키 — 제목 링크가 있는 줄(행·에픽 머리)만 갖고, 나머지는 null. */
export function entryOriginKey(entry: AiTableEntry): string | null {
  if (entry.kind === 'row') return formatIssueKey(entry.issue.projectKey, entry.issue.number)
  if (entry.kind === 'head' && entry.group.kind === 'group') return formatIssueKey(entry.group.epic.projectKey, entry.group.epic.number)
  return null
}
