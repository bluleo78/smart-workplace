// useStagedGraphMount 단위 테스트(WP-2815) — 큰 그래프 첫 진입을 파싱·배치·마운트 세 task 로 나누는 신호.
import { act, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parseWorkflowGraph } from './graphYaml'
import { StagedGraphMount } from './StagedGraphMount'
import { useStagedGraphMount } from './useStagedGraphMount'

// placeNodes 만 spy 로 바꾸고 나머지(parseWorkflowGraph 등)는 실제 구현을 쓴다
const placeNodesMock = vi.hoisted(() => vi.fn())
vi.mock('./graphYaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./graphYaml')>()
  return { ...actual, placeNodes: placeNodesMock }
})

/** 시작 → n1 → … → n{count} → 끝 체인 YAML — 노드는 count + 2 개 */
function chainYaml(count: number): string {
  const keys = Array.from({ length: count }, (_, i) => `n${i + 1}`)
  return [
    'schema: genia/workflow@1',
    'name: 긴 흐름',
    'roles:',
    '  lead: { name: 팀장 }',
    'nodes:',
    '  start: { type: start }',
    ...keys.flatMap((key, i) => [
      `  ${key}:`,
      '    type: agent_task',
      `    name: 단계 ${i + 1}`,
      '    role: lead',
      '    outcomes:',
      `      done: { to: ${i + 1 < count ? keys[i + 1] : 'finish'} }`,
    ]),
    '  finish: { type: end }',
    'start:',
    `  - { when: { assigneeRole: lead }, to: ${keys[0]} }`,
    '',
  ].join('\n')
}

/** 노드가 정확히 total 개인 파싱 결과 */
function parsedWithTotal(total: number) {
  const parsed = parseWorkflowGraph(chainYaml(total - 2))
  if (!('graph' in parsed)) throw new Error('픽스처 YAML 파싱 실패')
  expect(parsed.graph.nodes).toHaveLength(total)
  return parsed
}

beforeEach(() => {
  vi.useFakeTimers()
  placeNodesMock.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useStagedGraphMount', () => {
  it('큰 그래프는 첫 렌더 false, 타이머 뒤 true 이고 배치를 한 번 미리 계산한다', () => {
    const parsed = parsedWithTotal(40)
    const { result } = renderHook(() => useStagedGraphMount(parsed))
    expect(result.current).toBe(false)
    expect(placeNodesMock).not.toHaveBeenCalled()
    act(() => { vi.runAllTimers() })
    expect(result.current).toBe(true)
    expect(placeNodesMock).toHaveBeenCalledTimes(1)
    expect(placeNodesMock).toHaveBeenCalledWith(parsed.graph, { showAsk: false })
  })

  it('노드 39개는 처음부터 true 이고 배치를 미리 계산하지 않는다', () => {
    const parsed = parsedWithTotal(39)
    const { result } = renderHook(() => useStagedGraphMount(parsed))
    expect(result.current).toBe(true)
    act(() => { vi.runAllTimers() })
    expect(result.current).toBe(true)
    expect(placeNodesMock).not.toHaveBeenCalled()
  })

  it('타이머 전에 unmount 하면 배치를 계산하지 않는다', () => {
    const parsed = parsedWithTotal(40)
    const { unmount } = renderHook(() => useStagedGraphMount(parsed))
    unmount()
    act(() => { vi.runAllTimers() })
    expect(placeNodesMock).not.toHaveBeenCalled()
  })

  it('파싱 오류는 처음부터 true', () => {
    const { result } = renderHook(() => useStagedGraphMount({ error: '읽을 수 없습니다' }))
    expect(result.current).toBe(true)
    act(() => { vi.runAllTimers() })
    expect(result.current).toBe(true)
    expect(placeNodesMock).not.toHaveBeenCalled()
  })

  it('placeNodes 가 throw 해도 true 로 넘어간다', () => {
    placeNodesMock.mockImplementation(() => { throw new Error('dagre 실패') })
    const parsed = parsedWithTotal(40)
    const { result } = renderHook(() => useStagedGraphMount(parsed))
    expect(result.current).toBe(false)
    act(() => { vi.runAllTimers() })
    expect(result.current).toBe(true)
    expect(placeNodesMock).toHaveBeenCalledTimes(1)
  })
})

describe('StagedGraphMount', () => {
  it('큰 그래프는 스켈레톤을 먼저 보이고 타이머 뒤 children 으로 바꾼다', () => {
    const parsed = parsedWithTotal(40)
    render(<StagedGraphMount parsed={parsed} skeleton={<div>스켈레톤</div>}><div>편집기</div></StagedGraphMount>)
    expect(screen.getByText('스켈레톤')).toBeTruthy()
    expect(screen.queryByText('편집기')).toBeNull()
    act(() => { vi.runAllTimers() })
    expect(screen.getByText('편집기')).toBeTruthy()
    expect(screen.queryByText('스켈레톤')).toBeNull()
  })

  it('나중에 마운트돼도(보기 전환) 큰 그래프면 그때 다시 쪼갠다', () => {
    const parsed = parsedWithTotal(40)
    const first = render(<StagedGraphMount parsed={parsed} skeleton={<div>스켈레톤</div>}><div>편집기</div></StagedGraphMount>)
    act(() => { vi.runAllTimers() })
    first.unmount()
    render(<StagedGraphMount parsed={parsed} skeleton={<div>스켈레톤</div>}><div>편집기</div></StagedGraphMount>)
    expect(screen.getByText('스켈레톤')).toBeTruthy()
  })

  it('작은 그래프는 바로 children 을 보인다', () => {
    render(<StagedGraphMount parsed={parsedWithTotal(10)} skeleton={<div>스켈레톤</div>}><div>편집기</div></StagedGraphMount>)
    expect(screen.getByText('편집기')).toBeTruthy()
  })
})
