import { PROJECT_TYPE_LABEL } from '@/lib/projectType'
import type { ProjectResponse, ProjectType } from '@/types/project'

/*
 * 메일 할 일 「할 일로 담기」 창의 프로젝트 묶음 나누기(WP-2972).
 * 개인 프로젝트를 맨 위 묶음으로 따로 보여 주려고, 목록을 개인 / 팀 / 접수함 묶음으로 나눈다.
 * 접수함(OPEN)을 「팀」 아래에 두지 않는 것은 WP-1157 규칙(projectType.ts — OPEN 을 「팀」으로 보이지 않기)을 지키려는 것이다.
 * 순수 함수라 화면 없이 vitest 로 지킨다.
 */

/** 대화상자에 그릴 한 묶음 — 프로젝트 종류(kind), 제목(label), 그 아래 프로젝트들. */
export interface MailTodoProjectGroup<P> {
  kind: ProjectType
  label: string
  projects: P[]
}

/**
 * 묶음 순서 — 개인을 맨 위(자주 쓰는 내 공간이 먼저 보이도록), 그다음 팀, 접수함.
 * ProjectType 마다 한 칸을 두어, 종류가 늘면 여기 한 줄만 더하면 된다(빠뜨리면 타입 검사가 막는다).
 */
const GROUP_ORDER: Record<ProjectType, number> = { PERSONAL: 0, TEAM: 1, OPEN: 2 }

/**
 * 프로젝트 목록을 종류별 묶음(개인 / 팀 / 접수함)으로 나눈다(WP-2972).
 * 접수함(OPEN)은 「팀」 제목 아래 섞이지 않게 따로 둔다(WP-1157). type 이 없으면 팀으로 본다.
 * 각 묶음 안은 입력 순서를 그대로 둔다. 제목 문구는 프로젝트 종류 이름(PROJECT_TYPE_LABEL)을 그대로 쓴다.
 * 비어 있는 묶음은 결과에서 뺀다 — 제목만 덩그러니 보이지 않게.
 */
export function groupMailTodoProjects<P extends Pick<ProjectResponse, 'type'>>(
  projects: readonly P[],
): MailTodoProjectGroup<P>[] {
  // 한 번 훑어 종류별로 모은다. 입력 순서는 묶음 안에서 유지된다.
  const byType = new Map<ProjectType, P[]>()
  for (const project of projects) {
    const type = project.type ?? 'TEAM'
    const bucket = byType.get(type)
    if (bucket) bucket.push(project)
    else byType.set(type, [project])
  }
  return [...byType.entries()]
    .sort(([a], [b]) => GROUP_ORDER[a] - GROUP_ORDER[b])
    .map(([kind, items]) => ({ kind, label: PROJECT_TYPE_LABEL[kind], projects: items }))
}
