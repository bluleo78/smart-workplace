// 프로젝트 구간(WP-426, WP-919) — 서버가 프로젝트 단위로 정렬해 준 목록을 화면의 프로젝트 구간으로 나눈다.
// AI 위임 작업과 내 작업(WP-915)이 함께 쓴다. 재정렬하지 않는다: 서버 순서대로 훑다가 처음 보는 프로젝트면 새 구간을 열고, 이미 있으면 그 구간에 붙인다.
import type { IssueResponse } from '@/types/issue'

/** 프로젝트 구간 — 서버가 프로젝트 단위로 정렬해 준 목록에서 같은 프로젝트의 행들. */
export interface ProjectRun {
  key: string
  name: string
  /** 서버가 센 그 프로젝트의 전체 행 수 — 아직 불러오지 않은 행도 포함하므로 items.length 와 다를 수 있다. */
  size: number
  items: IssueResponse[]
}

/**
 * 서버 순서를 유지한 채 같은 projectKey 를 한 구간으로 모은다(구간 순서 = 처음 나온 순서, 구간 안은 받은 순서).
 * 한 페이지 안의 프로젝트 행은 연속이지만, 이어 받는 중 프로젝트 순서가 바뀌면 떨어져 다시 올 수 있어 앞 구간에 합친다(WP-3363) — 머리 줄이 두 번 그려지지 않게.
 * name 은 구간 첫 행, size 는 가장 나중에 받은 행(이어 받는 사이 건수가 늘 수 있다)의 projectGroup(내 작업) → aiProject(AI 위임 작업) 순으로 읽고,
 * 둘 다 없으면(이름이 빈 문자열이어도) key / 구간 행 수로 대체한다.
 * 스크롤 중 정렬 키가 바뀌면 이미 받은 행이 다음 페이지에 다시 올 수 있다 — 같은 id 는 처음 것만 둔다
 * (같은 머리 줄·행이 두 번 그려지거나 React key 가 겹치지 않게).
 */
export function splitByProject(items: IssueResponse[]): ProjectRun[] {
  const runs = new Map<string, ProjectRun>()
  const seen = new Set<number>()
  for (const it of items) {
    if (seen.has(it.id)) continue
    seen.add(it.id)
    const run = runs.get(it.projectKey)
    if (run) {
      run.items.push(it)
      // 서버 건수는 가장 나중에 받은 값, 없으면 구간 행 수로 센다.
      run.size = projectInfo(it)?.size ?? run.size + 1
    } else {
      const info = projectInfo(it)
      runs.set(it.projectKey, { key: it.projectKey, name: info?.name || it.projectKey, size: info?.size ?? 1, items: [it] })
    }
  }
  // Map 은 넣은 순서를 지키므로 구간은 처음 나온 순서다.
  return [...runs.values()]
}

/** 행에 실린 프로젝트 이름·건수 — 내 작업 묶음(projectGroup)을 AI 위임 작업(aiProject)보다 먼저 본다. */
function projectInfo(it: IssueResponse) {
  return it.projectGroup ?? it.aiProject
}
