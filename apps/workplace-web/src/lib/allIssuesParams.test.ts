// 「모든 이슈」 주소·서버 파라미터 규칙(WP-2316) — project CSV 정규화·왕복과 프로젝트 목록과 같은 기본 범위.
import { describe, expect, test } from 'vitest'

import { issueFilterParams } from '../api/issues'
import type { IssueFilterOptions } from '../types/issue'
import type { ProjectResponse } from '../types/project'
import {
  allIssuesServerParams,
  isFilterableName,
  isFilterableStatusName,
  listScopeProjects,
  needsFilterOptions,
  parseNameFilters,
  parseProjectKeys,
  splitVisibleProjectKeys,
  withNameFilters,
  withProjectKeys,
} from './allIssuesParams'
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

// WP-2317 — 이름 필터 주소 왕복·서버 파라미터.
describe('parseNameFilters / withNameFilters (WP-2317)', () => {
  test('CSV·반복 파라미터를 trim·빈 값·중복 제거로 읽고 대소문자는 보존한다', () => {
    const f = parseNameFilters(new URLSearchParams('label=Bug, ,Bug&label=UX&type=Task,Epic,Task&statusName=진행 중,'))
    expect(f).toEqual({ labels: ['Bug', 'UX'], types: ['Task', 'Epic'], statuses: ['진행 중'] })
  })
  test('왕복 — label 은 이름마다 파라미터, 빈 목록이면 지운다', () => {
    const base = new URLSearchParams('label=old&type=x&statusName=y&priority=HIGH')
    const next = withNameFilters(base, { labels: ['a', 'b'], types: [], statuses: ['진행 중'] })
    expect(next.getAll('label')).toEqual(['a', 'b'])
    expect(next.has('type')).toBe(false)
    expect(next.get('statusName')).toBe('진행 중')
    expect(next.get('priority')).toBe('HIGH')
    expect(parseNameFilters(next)).toEqual({ labels: ['a', 'b'], types: [], statuses: ['진행 중'] })
    expect(base.get('type')).toBe('x')
  })
  test('숫자만인 label·type 토큰(id 필터)은 이름으로 읽지 않는다', () => {
    const f = parseNameFilters(new URLSearchParams('label=12,버그&type=7'))
    expect(f).toEqual({ labels: ['버그'], types: [], statuses: [] })
    expect(needsFilterOptions(parseNameFilters(new URLSearchParams('label=12&type=3,4')))).toBe(false)
  })
  test('withNameFilters 는 기존 id 토큰을 지키며 이름만 바꾼다', () => {
    const next = withNameFilters(new URLSearchParams('label=12&type=7'), { labels: ['버그'], types: ['Task'], statuses: [] })
    expect(next.getAll('label')).toEqual(['12', '버그'])
    expect(next.get('type')).toBe('7,Task')
    const cleared = withNameFilters(next, { labels: [], types: [], statuses: [] })
    expect(cleared.getAll('label')).toEqual(['12'])
    expect(cleared.get('type')).toBe('7')
  })
  test('needsFilterOptions', () => {
    expect(needsFilterOptions({ labels: [], types: [], statuses: [] })).toBe(false)
    expect(needsFilterOptions({ labels: [], types: ['Task'], statuses: [] })).toBe(true)
  })
})

describe('allIssuesServerParams - 이름 필터·그룹 접두 (WP-2317)', () => {
  const filters = parseFilters(new URLSearchParams(''))
  const none = { labels: [], types: [], statuses: [] }
  const options: IssueFilterOptions = {
    labels: [{ name: 'Bug', colorToken: null }, { name: 'UX', colorToken: null }],
    statuses: [{ name: 'In Progress', category: 'IN_PROGRESS' }],
    types: [{ name: 'Task', icon: null, colorToken: null, system: true }],
    members: [],
  }
  test('선택지에 없는 이름은 빠지고 대소문자 다른 이름은 선택지 표기로 보낸다', () => {
    const p = allIssuesServerParams([], filters, null, { labels: ['bug', 'ghost'], types: ['TASK', 'nope'], statuses: ['in progress'] }, options)
    expect(p.getAll('label')).toEqual(['Bug'])
    expect(p.get('type')).toBe('Task')
    expect(p.get('statusName')).toBe('In Progress')
  })
  test('숫자만인 이름·쉼표 든 이름은 보내지 않는다', () => {
    const opts = { ...options, labels: [...options.labels, { name: '123', colorToken: null }, { name: 'a,b', colorToken: null }] }
    const p = allIssuesServerParams([], filters, null, { labels: ['123', 'a,b'], types: [], statuses: [] }, opts)
    expect(p.has('label')).toBe(false)
  })
  test('라벨 둘이면 label 파라미터 하나에 CSV(AND)', () => {
    const p = allIssuesServerParams([], filters, null, { labels: ['Bug', 'UX'], types: [], statuses: [] }, options)
    expect(p.getAll('label')).toEqual(['Bug,UX'])
  })
  test('주소의 id 토큰과 이름 라벨을 한 label 값으로 합친다', () => {
    const p = allIssuesServerParams([], { ...filters, labelIds: [12] }, null, { labels: ['Bug'], types: [], statuses: [] }, options)
    expect(p.getAll('label')).toEqual(['12,Bug'])
  })
  test('유형 이름을 고르면 에픽 기본 제외를 푼다 — 「에픽」을 골라도 0건이 되지 않게', () => {
    const opts = { ...options, types: [...options.types, { name: '에픽', icon: null, colorToken: null, system: true }] }
    expect(allIssuesServerParams([], filters, null, none, opts).get('excludeEpics')).toBe('true')
    const p = allIssuesServerParams([], filters, null, { ...none, types: ['에픽'] }, opts)
    expect(p.get('type')).toBe('에픽')
    expect(p.get('excludeEpics')).not.toBe('true')
  })
  test('상태 이름을 고르면 종료 이슈 숨김을 푼다 — 「완료」를 고르면 지난 완료분도 보이게', () => {
    const opts = { ...options, statuses: [...options.statuses, { name: '완료', category: 'DONE' as const }] }
    expect(allIssuesServerParams([], filters, null, none, opts).get('hideInactiveClosed')).toBe('true')
    const p = allIssuesServerParams([], filters, null, { ...none, statuses: ['완료'] }, opts)
    expect(p.get('statusName')).toBe('완료')
    expect(p.get('hideInactiveClosed')).not.toBe('true')
  })
  test('선택지에 없는 유형·상태 이름은 기본 범위를 풀지 않는다', () => {
    const p = allIssuesServerParams([], filters, null, { ...none, types: ['nope'], statuses: ['nope'] }, options)
    expect(p.get('excludeEpics')).toBe('true')
    expect(p.get('hideInactiveClosed')).toBe('true')
  })
  test('선택지가 아직 없으면 이름은 보내지 않는다', () => {
    const p = allIssuesServerParams([], filters, null, { labels: ['Bug'], types: [], statuses: [] }, undefined)
    expect(p.has('label')).toBe(false)
  })
  test('그룹 상태면 sort=statusName,<고른 정렬>·direction=asc,<방향>', () => {
    const sorted = parseFilters(new URLSearchParams('sort=dueDate&direction=desc'))
    const p = allIssuesServerParams([], sorted, 'status', none, options)
    expect(p.get('sort')).toBe('statusName,dueDate')
    expect(p.get('direction')).toBe('asc,desc')
    expect(allIssuesServerParams([], filters, 'status', none, options).get('sort')).toBe('statusName')
  })
  test('그룹 우선순위면 priority(asc — 매우 높음 먼저)를 앞에 붙이고 같은 키 정렬은 중복하지 않는다', () => {
    const sorted = parseFilters(new URLSearchParams('sort=priority&direction=desc'))
    const p = allIssuesServerParams([], sorted, 'priority', none, options)
    expect(p.get('sort')).toBe('priority')
    expect(p.get('direction')).toBe('asc')
  })
  test('그룹 담당자면 접두를 붙이지 않는다', () => {
    const p = allIssuesServerParams([], filters, 'assignee', none, options)
    expect(p.has('sort')).toBe(false)
  })
})

// WP-2317 리뷰 후속 — 숫자만·쉼표 든 이름은 주소에서 다른 뜻(id 토큰·두 이름)으로 읽혀 칩 선택지에서 뺀다.
describe('isFilterableName', () => {
  test('보통 이름은 고를 수 있다', () => {
    expect(isFilterableName('버그')).toBe(true)
    expect(isFilterableName('v2 release')).toBe(true)
  })
  test('숫자만인 이름(앞뒤 공백 포함)은 id 토큰으로 읽혀 뺀다', () => {
    expect(isFilterableName('2025')).toBe(false)
    expect(isFilterableName(' 42 ')).toBe(false)
  })
  test('쉼표 든 이름은 CSV 로 갈라져 뺀다', () => {
    expect(isFilterableName('a,b')).toBe(false)
  })
  test('서버 Long.parseLong 이 id 로 읽는 부호·비ASCII 숫자도 뺀다', () => {
    expect(isFilterableName('-1')).toBe(false)
    expect(isFilterableName('+3')).toBe(false)
    expect(isFilterableName('４２')).toBe(false)
    expect(isFilterableName('٤٢')).toBe(false)
  })
})

describe('isFilterableStatusName', () => {
  test('상태는 숫자 이름도 고를 수 있다(서버가 이름으로 읽음), 쉼표 든 이름만 뺀다', () => {
    expect(isFilterableStatusName('2025')).toBe(true)
    expect(isFilterableStatusName('a,b')).toBe(false)
  })
})

describe('상태 이름 필터의 숫자·정규화(WP-2317 리뷰 후속)', () => {
  const options = { labels: [], types: [], statuses: [{ name: '2025', category: 'TODO' }, { name: '검토', category: 'IN_PROGRESS' }], members: [] } as unknown as IssueFilterOptions
  test('주소의 숫자 상태 이름도 이름으로 읽어 서버로 보낸다', () => {
    const names = parseNameFilters(new URLSearchParams('statusName=2025'))
    expect(names.statuses).toEqual(['2025'])
    expect(allIssuesServerParams([], parseFilters(new URLSearchParams()), null, names, options).get('statusName')).toBe('2025')
  })
  test('NFD 로 적힌 상태 이름도 서버와 같은 키로 맞춰 보낸다', () => {
    const names = parseNameFilters(new URLSearchParams(`statusName=${encodeURIComponent('검토'.normalize('NFD'))}`))
    expect(allIssuesServerParams([], parseFilters(new URLSearchParams()), null, names, options).get('statusName')).toBe('검토')
  })
})

describe('splitVisibleProjectKeys (WP-2318)', () => {
  test('대소문자를 무시하고 볼 수 없는 키를 가르며 원래 순서를 지킨다', () => {
    expect(splitVisibleProjectKeys(['A', 'X', 'b'], ['a', 'B'])).toEqual({ visible: ['A', 'b'], hidden: ['X'] })
  })

  test('볼 수 있는 키 목록이 아직 없으면(로딩 중) 모두 보이는 것으로 둔다', () => {
    expect(splitVisibleProjectKeys(['A', 'X'], undefined)).toEqual({ visible: ['A', 'X'], hidden: [] })
  })
})
