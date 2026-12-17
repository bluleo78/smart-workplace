import { PROJECT_TYPE_LABEL } from '@/lib/projectType'
import type { ProjectResponse } from '@/types/project'

/*
 * 메일 할 일 「할 일로 담기」 창의 프로젝트 묶음 나누기(WP-2972).
 * 개인 프로젝트를 맨 위 묶음으로 따로 보여 주려고, 목록을 개인 / 팀 두 묶음으로 나눈다.
 * 순수 함수라 화면 없이 vitest 로 지킨다.
 */

/** 대화상자에 그릴 한 묶음 — 종류(kind), 제목(label), 그 아래 프로젝트들. */
export interface MailTodoProjectGroup<P> {
  kind: 'personal' | 'team'
  label: string
  projects: P[]
}

/**
 * 프로젝트 목록을 「개인 / 팀」 묶음으로 나눈다(WP-2972).
 * - 개인: type 이 PERSONAL 인 프로젝트 — 맨 위 묶음으로 둔다(자주 쓰는 내 공간이 먼저 보이도록).
 * - 팀: 그 밖의 모든 프로젝트(TEAM·OPEN·type 없음) — 입력 순서를 그대로 둔다.
 * 제목 문구는 프로젝트 종류 이름(PROJECT_TYPE_LABEL)을 그대로 쓴다. 비어 있는 묶음은 결과에서 뺀다 — 제목만 덩그러니 보이지 않게.
 */
export function groupMailTodoProjects<P extends Pick<ProjectResponse, 'type'>>(
  projects: readonly P[],
): MailTodoProjectGroup<P>[] {
  // 한 번 훑어 개인과 나머지로 나눈다. 입력 순서는 두 묶음 안에서 유지된다.
  const personal: P[] = []
  const team: P[] = []
  for (const project of projects) {
    if (project.type === 'PERSONAL') personal.push(project)
    else team.push(project)
  }
  const groups: MailTodoProjectGroup<P>[] = [
    { kind: 'personal', label: PROJECT_TYPE_LABEL.PERSONAL, projects: personal },
    { kind: 'team', label: PROJECT_TYPE_LABEL.TEAM, projects: team },
  ]
  return groups.filter((g) => g.projects.length > 0)
}
