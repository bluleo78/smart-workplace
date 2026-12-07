// 「보고자」 facet(WP-2320, 후보 WP-2493) — 「나」는 멤버가 아니어도 맨 위, 서버 후보는 나 제외·중복 제거, AI 보고자도 포함.
import { act, render, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { summarizeFacet } from '@/components/filter/facetSummary'

import type { IssueReporterOption } from '../../../api/issueReporters'
import { buildReporterFacet, buildReporterOptions, useReporterFacet } from './reporterFacet'

// 훅 테스트용 — 후보(검색 결과)는 비어 있고, 선택된 id 조회만 이름을 준다(후보 밖 선택값).
const optionsState = vi.hoisted(() => ({ data: [] as unknown[], pending: false }))
vi.mock('../../../hooks/queries/useIssueReporterOptions', () => ({
  REPORTER_OPTION_SIZE: 50,
  useIssueReporterOptions: () => optionsState,
  useIssueReporterNames: (_key: string, ids: readonly number[]) => ({ data: ids.includes(9) ? [{ userId: 9, username: 'choi', name: '최', kind: 'HUMAN' }] : [] }),
}))
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 2, username: 'lee', name: '이' } }) }))

const cand = (userId: number, name: string, kind: 'HUMAN' | 'AGENT' = 'HUMAN'): IssueReporterOption => ({ userId, username: name, name, kind })
const me = { id: 2, username: 'lee', name: '이' }

describe('buildReporterOptions', () => {
  it('「나 (이름)」이 맨 위, 서버 후보 순서 유지 — 후보에 나가 있어도 한 줄만', () => {
    const opts = buildReporterOptions(me, [cand(1, '김'), cand(2, '이'), cand(3, '박')])
    expect(opts.map((o) => o.value)).toEqual([2, 1, 3])
    expect(opts[0].label).toBe('나 (이)')
  })

  it('나가 후보(멤버·보고자)에 없어도 「나」가 나온다', () => {
    const opts = buildReporterOptions(me, [cand(1, '김')])
    expect(opts.map((o) => o.value)).toEqual([2, 1])
  })

  it('로그인 정보가 없으면 「나」 없이 후보만, 중복 id 는 한 번만', () => {
    const opts = buildReporterOptions(null, [cand(1, '김'), cand(1, '김'), cand(7, '봇', 'AGENT')])
    expect(opts.map((o) => o.value)).toEqual([1, 7])
    expect(opts.every((o) => o.render)).toBe(true)
  })
})

describe('buildReporterOptions — 검색어·선택값', () => {
  it('검색어가 없으면 나는 항상 맨 위', () => {
    expect(buildReporterOptions(me, [cand(1, '김')], { query: '  ' }).map((o) => o.value)).toEqual([2, 1])
  })

  it('검색어가 나(이름·username, 대소문자 무시)에 맞으면 보이고 안 맞으면 숨는다', () => {
    expect(buildReporterOptions(me, [], { query: '이' }).map((o) => o.value)).toEqual([2])
    expect(buildReporterOptions(me, [], { query: 'LEE' }).map((o) => o.value)).toEqual([2])
    expect(buildReporterOptions(me, [cand(1, '김')], { query: '김' }).map((o) => o.value)).toEqual([1])
    expect(buildReporterOptions(me, [], { query: '박' })).toEqual([])
  })

  it('내 이메일로 검색해 서버가 나를 돌려주면 「나」가 맨 위 한 줄로 보인다', () => {
    const opts = buildReporterOptions(me, [cand(2, '이'), cand(1, '김')], { query: 'lee@example.com' })
    expect(opts.map((o) => o.value)).toEqual([2, 1])
    expect(opts[0].label).toBe('나 (이)')
  })

  it('검색어가 안 맞고 서버 결과에도 내가 없으면 「나」는 숨는다', () => {
    expect(buildReporterOptions(me, [cand(1, '김')], { query: 'zzz@example.com' }).map((o) => o.value)).toEqual([1])
  })

  it('서버 결과에 내가 있어도 한 줄만', () => {
    expect(buildReporterOptions(me, [cand(2, '이')], { query: '이' }).map((o) => o.value)).toEqual([2])
  })

  it('결과에 없는 선택값은 이름을 알면 나 다음에 남고, 이름을 모르면 옵션에 두지 않는다(칩이 「알 수 없음」으로 표시)', () => {
    const opts = buildReporterOptions(me, [cand(1, '김')], { selected: [9, 8], names: new Map([[9, '최']]) })
    expect(opts.map((o) => o.value)).toEqual([2, 9, 1])
    expect(opts.map((o) => o.label)).toEqual(['나 (이)', '최', '김'])
  })

  it('후보 밖 선택값도 조회된 사용자 정보로 후보와 같은 아바타·AI 표식 행으로 그린다', () => {
    const users = new Map([[9, cand(9, '봇', 'AGENT')]])
    const opts = buildReporterOptions(me, [], { selected: [9], names: new Map([[9, '봇']]), users })
    const plain = buildReporterOptions(me, [cand(9, '봇', 'AGENT')])
    const html = (n: unknown) => render(<>{n as never}</>).container.innerHTML
    expect(html(opts[1].render)).toBe(html(plain[1].render))
  })

  it('이름을 모르는 선택값은 facet 요약에서 미해결로 본다', () => {
    const facet = buildReporterFacet(me, [cand(1, '김')], {}, { selected: [8] })
    expect(summarizeFacet(facet, [8]).isUnresolved).toBe(true)
  })

  it('검색 중에도 선택값은 유지되고, 선택된 나는 검색어와 무관하게 남는다', () => {
    const opts = buildReporterOptions(me, [], { query: '박', selected: [9, 2], names: new Map([[9, '최']]) })
    expect(opts.map((o) => o.value)).toEqual([2, 9])
  })

  it('선택값이 서버 결과에 있으면 중복 없이 한 번만', () => {
    expect(buildReporterOptions(null, [cand(1, '김')], { selected: [1] }).map((o) => o.value)).toEqual([1])
  })
})

describe('buildReporterFacet', () => {
  it('보고자 facet 메타 — 「미지정」 없음, remoteSearch·valueLabel 을 그대로 싣는다', () => {
    const remoteSearch = { onQueryChange: () => {} }
    const valueLabel = () => '김'
    const facet = buildReporterFacet(me, [cand(1, '김')], { remoteSearch, valueLabel })
    expect(facet.key).toBe('reporter')
    expect(facet.label).toBe('보고자')
    expect(facet.countUnit).toBe('명')
    expect(facet.remoteSearch).toBe(remoteSearch)
    expect(facet.options.map((o) => o.value)).not.toContain('none')
  })
})

describe('useReporterFacet', () => {
  it('후보 밖 선택값도 ids 조회로 이름이 나오고, 「나」는 로그인 사용자로 맨 위', () => {
    const { result } = renderHook(() => useReporterFacet('WP', true, [9]))
    expect(result.current.options.map((o) => o.label)).toEqual(['나 (이)', '최'])
    expect(result.current.valueLabel?.(9)).toBe('최')
  })

  it('검색어를 바꾼 직후(pending)에는 이전 검색의 후보를 이름으로 좁히고, 응답이 오면 서버 결과를 그대로 쓴다', () => {
    optionsState.data = [cand(1, '김'), cand(3, '박')]
    optionsState.pending = true
    const { result, rerender } = renderHook(() => useReporterFacet('WP', true))
    act(() => result.current.remoteSearch?.onQueryChange('박'))
    expect(result.current.options.map((o) => o.value)).toEqual([3])
    // 서버 응답이 도착하면(pending 해제) 서버가 돌려준 후보를 그대로 보인다(이메일 등 이름 밖 일치 포함).
    optionsState.pending = false
    rerender()
    expect(result.current.options.map((o) => o.value)).toEqual([1, 3])
    optionsState.data = []
  })

  it('서버 후보가 상한(50)만큼 오면 hasMore, 아니면 아니다', () => {
    optionsState.data = Array.from({ length: 50 }, (_, i) => cand(100 + i, `사람${i}`))
    const { result, rerender } = renderHook(() => useReporterFacet('WP', true))
    expect(result.current.remoteSearch?.hasMore).toBe(true)
    optionsState.data = [cand(1, '김')]
    rerender()
    expect(result.current.remoteSearch?.hasMore).toBe(false)
    optionsState.data = []
  })
})
