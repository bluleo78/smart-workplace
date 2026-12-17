import { describe, expect, it } from 'vitest'

import type { ProjectResponse } from '@/types/project'

import { groupMailTodoProjects } from './mailTodoProjectGroups'

// 테스트용 최소 프로젝트 — 묶음 나누기는 type 만 본다(WP-2972).
const p = (key: string, type?: string) => ({ key, type }) as unknown as ProjectResponse

describe('groupMailTodoProjects (WP-2972)', () => {
  it('개인을 맨 위 묶음으로, 나머지는 입력 순서대로 팀 묶음', () => {
    const A = p('A', 'TEAM')
    const P = p('P', 'PERSONAL')
    const B = p('B', 'OPEN')
    const C = p('C')
    expect(groupMailTodoProjects([A, P, B, C])).toEqual([
      { kind: 'personal', label: '개인', projects: [P] },
      { kind: 'team', label: '팀', projects: [A, B, C] },
    ])
  })

  it('개인이 없으면 팀 묶음 하나', () => {
    const A = p('A', 'TEAM')
    const B = p('B', 'TEAM')
    expect(groupMailTodoProjects([A, B])).toEqual([{ kind: 'team', label: '팀', projects: [A, B] }])
  })

  it('팀이 없으면 개인 묶음 하나', () => {
    const P = p('P', 'PERSONAL')
    expect(groupMailTodoProjects([P])).toEqual([{ kind: 'personal', label: '개인', projects: [P] }])
  })

  it('개인이 여럿이면 입력 순서대로 모두 개인 묶음', () => {
    const P1 = p('P1', 'PERSONAL')
    const A = p('A', 'TEAM')
    const P2 = p('P2', 'PERSONAL')
    expect(groupMailTodoProjects([P1, A, P2])).toEqual([
      { kind: 'personal', label: '개인', projects: [P1, P2] },
      { kind: 'team', label: '팀', projects: [A] },
    ])
  })

  it('빈 목록은 빈 배열', () => {
    expect(groupMailTodoProjects([])).toEqual([])
  })
})
