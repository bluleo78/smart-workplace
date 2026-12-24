// 위키 멘션 피커의 USER 후보 행 — 이름 없는 이메일형 사용자는 label·sublabel 이 같아 sublabel 을 뺀다(WP-1880 리뷰 후속).
// 통합 검색의 실패 판정과 목록에 넘기는 결과 묶음(WP-3412).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchMeIssues } from '../../api/meIssues'
import { membersApi } from '../../api/members'
import { wikiApi } from '../../api/wiki'
import { toMentionResult } from '../../components/wiki/wikiMentionSuggestion'
import { userMentionCandidate, useWikiEntitySearch, type WikiEntityCandidate } from './useWikiEntitySearch'

vi.mock('../../api/meIssues', () => ({ fetchMeIssues: vi.fn() }))
vi.mock('../../api/members', () => ({ membersApi: { getMembers: vi.fn() } }))
vi.mock('../../api/wiki', () => ({ wikiApi: { search: vi.fn() } }))

describe('userMentionCandidate', () => {
  it('이름이 있으면 label=이름, sublabel=@아이디', () => {
    expect(userMentionCandidate({ userId: 1, name: '김민수', username: 'minsu' })).toEqual({
      mtype: 'USER',
      id: 1,
      label: '김민수',
      sublabel: '@minsu',
    })
  })

  it('이름이 있고 이메일형 아이디면 sublabel 은 @ 없이 아이디', () => {
    expect(userMentionCandidate({ userId: 2, name: '관리자', username: 'admin@work-loop.local' }).sublabel).toBe(
      'admin@work-loop.local',
    )
  })

  it('이름 없는 이메일형 사용자는 같은 글자가 두 번 보이지 않게 sublabel 을 뺀다', () => {
    const c = userMentionCandidate({ userId: 3, name: '', username: 'admin@work-loop.local' })
    expect(c.label).toBe('admin@work-loop.local')
    expect(c.sublabel).toBeUndefined()
  })

  it('이름이 아이디 핸들과 같아도 이름이 있으면 아이디 행을 남긴다', () => {
    expect(userMentionCandidate({ userId: 5, name: '@jay', username: 'jay' }).sublabel).toBe('@jay')
  })

  it('공백만인 이름은 없는 것으로 보고 아이디를 라벨로 쓴다(서버 멘션 라벨과 같은 규칙, WP-1897)', () => {
    const c = userMentionCandidate({ userId: 6, name: '   ', username: 'admin@work-loop.local' })
    expect(c.label).toBe('admin@work-loop.local')
    expect(c.sublabel).toBeUndefined()
  })

  it('이름 없는 일반 아이디는 label=아이디, sublabel=@아이디(서로 달라 둘 다 둔다)', () => {
    const c = userMentionCandidate({ userId: 4, name: '', username: 'jay' })
    expect(c.label).toBe('jay')
    expect(c.sublabel).toBe('@jay')
  })
})

describe('useWikiEntitySearch 실패 판정 (WP-3412)', () => {
  const users = vi.mocked(membersApi.getMembers)
  const pages = vi.mocked(wikiApi.search)
  const issues = vi.mocked(fetchMeIssues)
  const down = () => Promise.reject(new Error('down'))
  const noUsers = () => Promise.resolve({ data: { content: [] } }) as unknown as ReturnType<typeof membersApi.getMembers>
  const noPages = () => Promise.resolve({ data: [] }) as unknown as ReturnType<typeof wikiApi.search>
  const noIssues = () => Promise.resolve({ items: [] }) as unknown as ReturnType<typeof fetchMeIssues>

  beforeEach(() => {
    vi.resetAllMocks()
  })

  /** 앱처럼 실패를 다시 시도하는 QueryClient — 훅이 스스로 재시도를 끄는지까지 본다. */
  function search() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    return renderHook(() => useWikiEntitySearch('로그', 1), { wrapper }).result
  }

  it('세 검색이 모두 실패하면 다시 시도하지 않고 실패로 끝난다', async () => {
    users.mockImplementation(down)
    pages.mockImplementation(down)
    issues.mockImplementation(down)
    const result = search()
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
    expect(users).toHaveBeenCalledTimes(1)
    expect(pages).toHaveBeenCalledTimes(1)
    expect(issues).toHaveBeenCalledTimes(1)
  })

  it('일부만 실패하면 찾은 후보를 준다', async () => {
    users.mockImplementation(down)
    pages.mockImplementation(down)
    issues.mockResolvedValue({
      items: [{ id: 99, projectKey: 'WP', number: 12, title: '로그인 버그' }],
    } as Awaited<ReturnType<typeof fetchMeIssues>>)
    const result = search()
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.data).toEqual([{ mtype: 'ISSUE', id: 99, label: '로그인 버그', sublabel: 'WP-12' }])
    expect(result.current.isError).toBe(false)
  })

  it('하나라도 실패하고 나머지가 0건이면 빈 결과로 남기지 않고 실패로 끝난다', async () => {
    users.mockImplementation(down)
    pages.mockImplementation(noPages)
    issues.mockImplementation(noIssues)
    const result = search()
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
  })

  it('셋 다 성공하고 0건이면 빈 결과다', async () => {
    users.mockImplementation(noUsers)
    pages.mockImplementation(noPages)
    issues.mockImplementation(noIssues)
    const result = search()
    await waitFor(() => expect(result.current.data).toEqual([]))
    expect(result.current.isError).toBe(false)
  })
})

describe('toMentionResult (WP-3412)', () => {
  const found: WikiEntityCandidate[] = [{ mtype: 'PAGE', id: 1, label: '로그' }]
  const state = { data: undefined, isFetching: false, isError: false, isPaused: false }

  const previous = { query: '', items: [] }

  it('불러오는 중 + 앞 결과가 실패면 아직 어느 검색어의 결과도 아닌 것으로 바꾼다', () => {
    const before = { query: '앨', items: [], failed: true }
    expect(toMentionResult('앨', { ...state, isFetching: true }, before)).toEqual({ query: null, items: [] })
  })

  it('불러오는 중 + 앞 결과가 후보면 후보만 남기고 앞 검색어는 버린다', () => {
    const before = { query: '로', items: found }
    expect(toMentionResult('로그', { ...state, isFetching: true }, before)).toEqual({ query: null, items: found })
  })

  it.each([
    ['실패', { isError: true }],
    ['멈춤(오프라인)', { isPaused: true }],
    ['앞서 0건이다가 실패', { data: [], isError: true }],
    ['앞서 0건이다가 멈춤(오프라인)', { data: [], isPaused: true }],
  ])('후보 없이 %s 면 failed', (_, flags) => {
    expect(toMentionResult('로그', { ...state, ...flags }, previous)).toEqual({ query: '로그', items: [], failed: true })
  })

  it('앞서 0건이던 검색어를 실패한 뒤 다시 찾는 동안은 검색 중이다', () => {
    const before = { query: '로그', items: [], failed: true }
    expect(toMentionResult('로그', { ...state, data: [], isError: true, isFetching: true }, before)).toEqual({ query: null, items: [] })
  })

  it('0건으로 찾은 검색어를 다시 찾는 동안은 Enter 를 삼키지 않게 빈 결과를 둔다', () => {
    expect(toMentionResult('로그', { ...state, data: [], isFetching: true }, previous)).toEqual({ query: '로그', items: [] })
  })

  it('받은 후보가 있으면 다시 찾는 동안에도 그 후보를 준다', () => {
    expect(toMentionResult('로그', { ...state, data: found, isFetching: true }, previous)).toEqual({ query: '로그', items: found })
  })

  it('찾았는데 0건이면 빈 결과이고 실패가 아니다', () => {
    expect(toMentionResult('로그', { ...state, data: [] }, previous)).toEqual({ query: '로그', items: [] })
  })

  it('받은 후보가 있으면 재조회가 실패해도 그 후보를 준다', () => {
    expect(toMentionResult('로그', { ...state, data: found, isError: true }, previous)).toEqual({ query: '로그', items: found })
  })

  it('검색어가 없으면 빈 결과이고 실패가 아니다', () => {
    expect(toMentionResult('', state, previous)).toEqual({ query: '', items: [] })
  })
})
