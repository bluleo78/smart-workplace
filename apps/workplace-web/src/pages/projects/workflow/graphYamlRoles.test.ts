import { describe, expect, it } from 'vitest'

import { addRole, readRoles, removeRole, roleUsage, updateRole } from './graphYaml'

const BASE = `# 머리 주석
roles:
  dev: { name: 개발자, members: [a@x] } # 개발 줄
  lead: {}
nodes:
  work:
    type: agent_task
    name: 작업하기
    role: dev
  nameless:
    type: human_task
    role: dev
start:
  - when: { assigneeRole: lead }
    to: work
`

describe('readRoles', () => {
  it('키·이름·구성원을 읽고 이름이 없으면 키를 이름으로 쓴다', () => {
    expect(readRoles(BASE)).toEqual([
      { key: 'dev', name: '개발자', members: ['a@x'] },
      { key: 'lead', name: 'lead', members: [] },
    ])
  })
  it('roles 가 없거나 파싱 오류면 빈 목록', () => {
    expect(readRoles('nodes: {}\n')).toEqual([])
    expect(readRoles('a: [')).toEqual([])
  })
})

describe('roleUsage', () => {
  it('role 로 쓰는 노드 표시 이름(없으면 key)', () => {
    expect(roleUsage(BASE, 'dev')).toEqual({ nodes: ['작업하기', 'nameless'], other: 0 })
  })
  it('시작 단계 when.assigneeRole 은 other', () => {
    expect(roleUsage(BASE, 'lead')).toEqual({ nodes: [], other: 1 })
  })
  it('분기 조건·outcome·onError assignTo 도 other', () => {
    const y = `roles:
  r: { name: R, members: [] }
nodes:
  d:
    type: decision
    conditions:
      - when: { assigneeRole: r }
        to: e
  h:
    type: human_task
    outcomes:
      ok: { to: e, assignTo: r }
    onError: { to: e, assignTo: r }
`
    expect(roleUsage(y, 'r')).toEqual({ nodes: [], other: 3 })
  })
  it('ask.role 은 other 에 세고 ask 로 따로 센다', () => {
    const y = 'roles:\n  r: { members: [] }\nnodes:\n  h:\n    type: agent_task\n    role: x\n    ask: { role: r }\n'
    expect(roleUsage(y, 'r')).toEqual({ nodes: [], other: 1, ask: 1 })
  })
  it('assignTo 만 쓰는 경우 other 1', () => {
    const y = 'roles:\n  r: { members: [] }\nnodes:\n  h:\n    type: human_task\n    outcomes:\n      ok: { to: e, assignTo: r }\n'
    expect(roleUsage(y, 'r')).toEqual({ nodes: [], other: 1 })
  })
})

describe('addRole', () => {
  it('role_1, role_2 를 차례로 만들고 끝에 「새 역할」', () => {
    const a = addRole(BASE)
    expect(a.key).toBe('role_1')
    const b = addRole(a.yaml)
    expect(b.key).toBe('role_2')
    const roles = readRoles(b.yaml)
    expect(roles.at(-1)).toEqual({ key: 'role_2', name: '새 역할', members: [] })
    expect(roles).toHaveLength(4)
  })
  it('roles 가 없는 YAML 에도 만든다', () => {
    const r = addRole('nodes: {}\n')
    expect(r.key).toBe('role_1')
    expect(readRoles(r.yaml)).toEqual([{ key: 'role_1', name: '새 역할', members: [] }])
  })
})

describe('updateRole', () => {
  it('이름만 바꾸고 다른 줄·주석은 그대로', () => {
    const out = updateRole(BASE, 'dev', { name: '개발' })
    expect(readRoles(out)[0]).toEqual({ key: 'dev', name: '개발', members: ['a@x'] })
    expect(out).toContain('# 머리 주석')
    expect(out).toContain('# 개발 줄')
    expect(out).toContain('lead: {}')
    expect(out.split('\n').filter((l) => !l.includes('dev:')).join('\n')).toBe(
      BASE.split('\n').filter((l) => !l.includes('dev:')).join('\n'),
    )
  })
  it('구성원을 바꾼다', () => {
    const out = updateRole(BASE, 'dev', { members: ['a@x', 'b@x'] })
    expect(readRoles(out)[0].members).toEqual(['a@x', 'b@x'])
    expect(readRoles(out)[0].name).toBe('개발자')
  })
  it('빈 구성원 목록·없는 역할', () => {
    expect(readRoles(updateRole(BASE, 'dev', { members: [] }))[0].members).toEqual([])
    expect(updateRole(BASE, 'zzz', { name: 'x' })).toBe(BASE)
  })
})

describe('removeRole', () => {
  it('roles 에서 빠진다', () => {
    const out = removeRole(BASE, 'lead')
    expect(readRoles(out).map((r) => r.key)).toEqual(['dev'])
  })
  it('없는 역할은 그대로', () => {
    expect(removeRole(BASE, 'zzz')).toBe(BASE)
  })
})
