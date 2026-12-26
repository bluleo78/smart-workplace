import { describe, expect, it } from 'vitest'

import type { AssignmentUser, WorkflowAssignments } from '@/lib/workflows'

import {
  activeIds,
  assignModeOf,
  canAssign,
  entryOf,
  inactiveNames,
  isAgentMember,
  leftNotice,
  mergeIds,
  notMemberNotice,
  notMovedLeftNotice,
  resolveMembers,
  roleSummary,
  savedAssignableKeys,
  viewedIds,
} from './assignmentModel'

const u = (id: number, name: string, active = true): AssignmentUser => ({ id, username: name, name, active })

describe('assignmentModel', () => {
  it('안내 문구가 정해진 꼴이다', () => {
    expect(leftNotice(['김', '이'])).toBe('나간 사람 2명(김, 이)은 지정에서 빠졌습니다')
    expect(leftNotice([])).toBeNull()
    expect(notMovedLeftNotice(['김'])).toBe('1명(김)은 프로젝트를 나가 옮기지 않았습니다')
    expect(notMemberNotice(['x'])).toBe('1명(x)은 프로젝트 구성원이 아니라 옮기지 않았습니다')
    expect(notMemberNotice([])).toBeNull()
  })

  it('resolveMembers 는 대소문자 무시·중복 제거·없는 사람 분리', () => {
    expect(resolveMembers(['Alice', 'alice', 'ghost'], [{ userId: 1, username: 'alice' }])).toEqual({ ids: [1], missing: ['ghost'] })
  })

  it('activeIds·inactiveNames 는 나간 사람을 가른다', () => {
    const users = [u(1, '가'), u(2, '나', false)]
    expect(activeIds(users)).toEqual([1])
    expect(inactiveNames(users)).toEqual(['나'])
  })

  it('viewedIds 는 화면이 본 담당 — 나간 사람도 포함하고 줄이 없으면 빈 목록(WP-3639)', () => {
    const view: WorkflowAssignments = {
      roles: [{ key: 'dev', name: '개발', users: [u(1, '가'), u(2, '나', false)], unused: false }],
      nodes: [{ key: 'plain', name: '정리', users: [u(3, '다')], unused: false }],
      warnings: [],
    }
    expect(viewedIds(view, 'ROLE', 'dev')).toEqual([1, 2])
    expect(viewedIds(view, 'NODE', 'plain')).toEqual([3])
    expect(viewedIds(view, 'ROLE', 'plain')).toEqual([])
    expect(viewedIds(undefined, 'ROLE', 'dev')).toEqual([])
  })

  it('roleSummary', () => {
    expect(roleSummary([])).toBe('지정 없음')
    expect(roleSummary([u(1, '가')])).toBe('가')
    expect(roleSummary([u(1, '가'), u(2, '나', false), u(3, '다')])).toBe('구성원 3명')
  })

  it('savedAssignableKeys·canAssign', () => {
    const saved = savedAssignableKeys('roles:\n  a: { name: A }\nnodes:\n  n1:\n    type: human_task\n    assign: direct\n  n2:\n    type: human_task\n    role: a\n')
    expect([...saved.roles]).toEqual(['a'])
    expect([...saved.nodes]).toEqual(['n1'])
    expect(savedAssignableKeys(undefined).roles.size).toBe(0)
    expect(savedAssignableKeys('a: [').nodes.size).toBe(0)
    expect(canAssign('ROLE', 'a', saved, undefined)).toBe(true)
    expect(canAssign('ROLE', 'b', saved, undefined)).toBe(false)
    const view: WorkflowAssignments = { roles: [{ key: 'b', name: null, users: [], unused: false }], nodes: [], warnings: [] }
    expect(canAssign('ROLE', 'b', saved, view)).toBe(true)
    expect(entryOf(view, 'ROLE', 'b')?.key).toBe('b')
    expect(entryOf(view, 'NODE', 'b')).toBeUndefined()
  })
})

describe('assignModeOf', () => {
  it('assign direct 가 우선이다 — 역할이 함께 있어도 직접 지정', () => {
    expect(assignModeOf({ role: 'dev', assign: 'direct' })).toBe('direct')
    expect(assignModeOf({ role: null, assign: 'direct' })).toBe('direct')
  })
  it('역할이 있으면 role, 둘 다 없으면 none', () => {
    expect(assignModeOf({ role: 'dev' })).toBe('role')
    expect(assignModeOf({ role: null })).toBe('none')
    expect(assignModeOf({})).toBe('none')
  })
})

describe('mergeIds·isAgentMember', () => {
  it('mergeIds 는 순서를 유지하고 중복을 없앤다', () => {
    expect(mergeIds([1, 2], [2, 3, 1, 4])).toEqual([1, 2, 3, 4])
    expect(mergeIds([], [])).toEqual([])
  })
  it('isAgentMember 는 kind AGENT 인 구성원만 true, 목록이 없으면 false', () => {
    const members = [{ userId: 1, kind: 'USER' }, { userId: 2, kind: 'AGENT' }]
    expect(isAgentMember(members, 2)).toBe(true)
    expect(isAgentMember(members, 1)).toBe(false)
    expect(isAgentMember(undefined, 2)).toBe(false)
  })
})
