/**
 * 읽기 전용 파싱 캐시(readRootCached) 회귀 테스트 — WP-2812.
 * 개요 서랍의 「역할」 절이 마운트마다 같은 YAML 을 3~4회 다시 파싱하던 것을 한 번으로 줄였는지,
 * 그리고 공유 캐시 때문에 호출자의 변이가 다음 호출에 새지 않는지 지킨다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDocument } from 'yaml'

import { savedAssignableKeys } from './assignmentModel'
import { readRoles, roleUsages } from './graphYaml'

// parseDocument 호출 수를 세기 위해 원래 구현을 감싼다
vi.mock('yaml', async (importOriginal) => {
  const m = await importOriginal<typeof import('yaml')>()
  return { ...m, parseDocument: vi.fn(m.parseDocument) }
})

// 캐시가 테스트 사이에 이어지지 않게 파일·테스트마다 겹치지 않는 원문을 쓴다
const Y = `# 캐시 테스트 원문
roles:
  dev: { name: 개발자, members: [a@x] }
  lead: {}
nodes:
  work:
    type: agent_task
    name: 작업하기
    role: dev
  direct1:
    type: human_task
    assign: direct
start:
  - when: { assigneeRole: lead }
    to: work
`

// Y 에 역할 하나(ops)를 더한 원문
const Y2 = Y.replace('roles:\n', 'roles:\n  ops: { name: 운영 }\n')

describe('읽기 전용 파싱 캐시', () => {
  beforeEach(() => {
    vi.mocked(parseDocument).mockClear()
  })

  it('같은 원문은 readRoles·roleUsages 를 섞어 불러도 한 번만 파싱한다', () => {
    const src = `${Y}# 첫 케이스\n`
    readRoles(src)
    roleUsages(src)
    readRoles(src)
    expect(vi.mocked(parseDocument)).toHaveBeenCalledTimes(1)
  })

  it('호출자가 결과를 고쳐도 다음 호출에는 새지 않는다', () => {
    const src = `${Y}# 변이 격리\n`
    readRoles(src)[0].members.push('z')
    expect(readRoles(src)[0].members).toEqual(['a@x'])

    roleUsages(src).get('dev')!.nodes.push('x')
    expect(roleUsages(src).get('dev')!.nodes).toEqual(['작업하기'])
  })

  it('원문이 바뀌면 새 결과를 만든다', () => {
    const a = `${Y}# 원문 A\n`
    const b = `${Y2}# 원문 B\n`
    const ra = readRoles(a)
    const rb = readRoles(b)
    expect(rb).not.toEqual(ra)
    expect(rb.map((r) => r.key)).toContain('ops')
    expect(vi.mocked(parseDocument)).toHaveBeenCalledTimes(2)
  })

  it('파싱 오류 YAML 은 빈 결과이고 두 번 불러도 한 번만 파싱한다', () => {
    const bad = 'a: ['
    expect(readRoles(bad)).toEqual([])
    expect(roleUsages(bad).size).toBe(0)
    expect(vi.mocked(parseDocument)).toHaveBeenCalledTimes(1)
  })

  it('savedAssignableKeys 는 같은 원문을 두 번 불러도 같은 키를 돌려준다', () => {
    const empty = savedAssignableKeys(undefined)
    expect(empty.roles.size).toBe(0)
    expect(empty.nodes.size).toBe(0)
    const src = `${Y}# 지정 가능 키\n`
    const first = savedAssignableKeys(src)
    const second = savedAssignableKeys(src)
    expect([...first.roles]).toEqual(['dev', 'lead'])
    expect([...first.nodes]).toEqual(['direct1'])
    // 같은 초안은 다시 파싱하지 않는다
    expect(vi.mocked(parseDocument)).toHaveBeenCalledTimes(1)
    expect([...second.roles]).toEqual([...first.roles])
    expect([...second.nodes]).toEqual([...first.nodes])
  })
})
