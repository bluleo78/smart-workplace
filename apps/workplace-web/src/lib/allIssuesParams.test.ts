// 「모든 이슈」 주소·서버 파라미터 규칙(WP-2316) — project CSV 정규화·왕복과 프로젝트 목록과 같은 기본 범위.
import { describe, expect, test } from 'vitest'

import { issueFilterParams } from '../api/issues'
import type { ProjectResponse } from '../types/project'
import { allIssuesServerParams, listScopeProjects, parseProjectKeys, withProjectKeys } from './allIssuesParams'
import { parseFilters, withDefaultIssueScope } from './issueFilters'

describe('parseProjectKeys', () => {
  test('쉼표로 나누고 대문자로 바꾼다', () => {
    expect(parseProjectKeys(new URLSearchParams('project=CLA,IMS'))).toEqual(['CLA', 'IMS'])
  })
  test('공백·빈 값·소문자·중복을 정리한다', () => {
    expect(parseProjectKeys(new URLSearchParams('project= cla,,IMS, CLA'))).toEqual(['CLA', 'IMS'])
  })
  test('없으면 빈 배열', () => {
    expect(parseProjectKeys(new URLSearchParams(''))).toEqual([])
  })
})

describe('withProjectKeys', () => {
  test('키가 없으면 project 를 지우고 다른 파라미터는 둔다', () => {
    const next = withProjectKeys(new URLSearchParams('project=CLA&priority=HIGH'), [])
    expect(next.has('project')).toBe(false)
    expect(next.get('priority')).toBe('HIGH')
  })
  test('키가 있으면 CSV 로 싣고 원본은 바꾸지 않는다', () => {
    const base = new URLSearchParams('priority=HIGH')
    expect(withProjectKeys(base, ['CLA', 'IMS']).get('project')).toBe('CLA,IMS')
    expect(base.has('project')).toBe(false)
  })
})

describe('allIssuesServerParams', () => {
  const filters = parseFilters(new URLSearchParams(''))
  test('project 를 CSV 로 싣고 완료 숨김 기본 범위는 프로젝트 목록과 같다', () => {
    const p = allIssuesServerParams(['CLA', 'IMS'], filters, 'project')
    expect(p.get('project')).toBe('CLA,IMS')
    const projectList = issueFilterParams(withDefaultIssueScope(filters))
    expect(p.get('hideInactiveClosed')).toBe(projectList.get('hideInactiveClosed'))
    expect(p.get('excludeEpics')).toBe('true')
  })
  test('키가 없으면 project 를 보내지 않는다', () => {
    expect(allIssuesServerParams([], filters, 'project').has('project')).toBe(false)
  })
  // WP-2316 리뷰 — 프로젝트 묶음이 쪽마다 끼어들지 않게 서버가 프로젝트 키 순으로 이어 주게 한다.
  test('그룹이 프로젝트면 정렬 맨 앞에 project(asc)를 붙인다', () => {
    const p = allIssuesServerParams([], filters, 'project')
    expect(p.get('sort')).toBe('project')
    expect(p.get('direction')).toBe('asc')
  })
  test('고른 정렬은 묶음 안 순서로 뒤에 남고 방향은 키와 자리별로 짝짓는다', () => {
    const sorted = parseFilters(new URLSearchParams('sort=dueDate&direction=desc'))
    const p = allIssuesServerParams([], sorted, 'project')
    expect(p.get('sort')).toBe('project,dueDate')
    // 방향 하나(desc)만 보내면 서버가 프로젝트 순까지 뒤집으므로 asc,desc 로 보낸다.
    expect(p.get('direction')).toBe('asc,desc')
  })
  test('그룹 없음이면 정렬을 그대로 둔다(project 를 붙이지 않는다)', () => {
    const sorted = parseFilters(new URLSearchParams('sort=dueDate&direction=desc'))
    const p = allIssuesServerParams([], sorted, null)
    expect(p.get('sort')).toBe('dueDate')
    expect(p.get('direction')).toBe('desc')
    expect(allIssuesServerParams([], filters, null).has('sort')).toBe(false)
  })
  test('그룹 없음이면 끝난 이슈를 아래로(closedLast) 보낸다', () => {
    expect(allIssuesServerParams([], filters, null).get('closedLast')).toBe('true')
    expect(allIssuesServerParams([], filters, 'project').has('closedLast')).toBe(false)
  })
})

describe('listScopeProjects', () => {
  const base = { viewerIsMember: true } as const
  const mk = (key: string, extra: Record<string, unknown>) => ({ ...base, key, ...extra }) as unknown as ProjectResponse
  test('멤버 역할이 있는 프로젝트만 남기고 ADMIN 으로만 보이는(viewerRole null) 프로젝트는 뺀다', () => {
    const list = [mk('CLA', { viewerRole: 'MEMBER' }), mk('OWN', { viewerRole: 'OWNER' }), mk('ADM', { viewerRole: null })]
    expect(listScopeProjects(list, []).map((p) => p.key)).toEqual(['CLA', 'OWN'])
  })
  test('이미 고른 키는 범위 밖이어도 남긴다(해제할 수 있게)', () => {
    expect(listScopeProjects([mk('ADM', { viewerRole: null })], ['ADM']).map((p) => p.key)).toEqual(['ADM'])
  })
  test('구버전 서버(viewerRole 없음)는 viewerIsMember 로 판정한다', () => {
    const list = [mk('A', {}), mk('B', { viewerIsMember: false })]
    expect(listScopeProjects(list, []).map((p) => p.key)).toEqual(['A'])
  })
})
