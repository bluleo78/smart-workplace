// IssueBodyTabs — 코멘트 목록·작성칸을 첫 페인트 뒤에 마운트한다(WP-2803).
// 이슈 상세 첫 진입의 한 덩어리 render 를 쪼개려고, 코멘트가 있으면 스켈레톤을 먼저 커밋하고 목록은 transition 으로 올린다.
// RTL render 는 act 가 effect·transition 까지 flush 해 「첫 커밋」을 직접 볼 수 없다 — 그래서 목록이 처음 render 되는 순간
// DOM 에 이미 커밋돼 있던 것(스켈레톤)을 목 안에서 기록해 순서를 판정한다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { createComment, createHistoryEntry, createIssueDetail } from '../../../../e2e/factories/issue.factory'
import { NOT_CONNECTED_DEVELOPMENT } from '../../../../e2e/factories/issueDevelopment.factory'
import { createMember } from '../../../../e2e/factories/project.factory'
import { IssueBodyTabs } from './IssueBodyTabs'

const KEY = 'WP'
const OWNER = createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' })
const NO_RUN = { runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }

// 목록 마운트 기록 — 마운트 횟수, 처음 render 될 때 DOM 에 스켈레톤이 이미 있었는지.
const listProbe = vi.hoisted(() => ({ mounts: 0, firstRenderSawSkeleton: [] as boolean[] }))
vi.mock('./IssueCommentList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./IssueCommentList')>()
  const { createElement, useEffect, useRef } = await import('react')
  return {
    ...actual,
    IssueCommentList: (props: Parameters<typeof actual.IssueCommentList>[0]) => {
      const seen = useRef(false)
      if (!seen.current) {
        seen.current = true
        listProbe.firstRenderSawSkeleton.push(!!document.querySelector('[role="status"][aria-label="코멘트 불러오는 중"]'))
      }
      useEffect(() => {
        listProbe.mounts += 1
      }, [])
      return createElement(actual.IssueCommentList, props)
    },
  }
})

beforeEach(() => {
  listProbe.mounts = 0
  listProbe.firstRenderSawSkeleton = []
})
afterEach(() => vi.restoreAllMocks())

function open(
  comments: ReturnType<typeof createComment>[],
  extra: Partial<React.ComponentProps<typeof IssueBodyTabs>> = {},
) {
  const detail = createIssueDetail({ comments, history: [createHistoryEntry()] })
  return renderScreen(
    <IssueBodyTabs projectKey={KEY} issueNumber={1} issueId={detail.summary.id} comments={comments} history={detail.history} canReact {...extra} />,
    {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([OWNER])),
        http.get(`/api/v1/projects/${KEY}/issues/1/development`, () => HttpResponse.json(NOT_CONNECTED_DEVELOPMENT)),
        http.get(`/api/v1/issues/${detail.summary.id}/workflow`, () => HttpResponse.json(NO_RUN)),
      ],
    },
  )
}

const THREE = [
  createComment({ id: 11, body: '첫째 코멘트' }),
  createComment({ id: 12, body: '둘째 코멘트' }),
  createComment({ id: 13, body: '셋째 코멘트' }),
]

describe('IssueBodyTabs — 코멘트 지연 마운트', () => {
  it('첫_렌더에는_스켈레톤_뒤에_목록', async () => {
    open(THREE)
    // 목록이 그려진 뒤 본문이 보인다.
    expect(await screen.findByText('둘째 코멘트')).toBeInTheDocument()
    // 목록이 처음 render 될 때 스켈레톤이 이미 커밋돼 있었다 = 첫 커밋은 스켈레톤이었다.
    expect(listProbe.firstRenderSawSkeleton).toEqual([true])
    // 목록이 올라온 뒤에는 스켈레톤이 없다.
    expect(screen.queryByRole('status', { name: '코멘트 불러오는 중' })).not.toBeInTheDocument()
  })

  it('코멘트_0개면_즉시_빈상태와_작성칸', async () => {
    open([])
    // 지연할 이유가 없다 — 스켈레톤 없이 목록(빈 상태·작성칸)이 곧바로 마운트된다.
    expect(await screen.findByRole('textbox')).toBeInTheDocument()
    expect(listProbe.firstRenderSawSkeleton).toEqual([false])
    expect(screen.queryByRole('status', { name: '코멘트 불러오는 중' })).not.toBeInTheDocument()
  })

  it('linkedCommentId_로_열어도_늦게_마운트된_뒤_그_코멘트로_스크롤', async () => {
    const scrolled: Element[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    const onHandled = vi.fn()
    open(THREE, { linkedCommentId: 12, onLinkedCommentHandled: onHandled })
    await waitFor(() => expect(onHandled).toHaveBeenCalled())
    // 스크롤 대상은 링크가 가리킨 코멘트 행이다.
    expect(scrolled.some((el) => el.getAttribute('data-message-id') === '12')).toBe(true)
  })

  it('이력탭_갔다와도_목록은_한번만_마운트', async () => {
    const { user } = open(THREE)
    expect(await screen.findByText('첫째 코멘트')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /이력/ }))
    await screen.findByRole('list', { name: '활동 타임라인' })
    await user.click(screen.getByRole('tab', { name: '코멘트' }))
    expect(screen.getByText('첫째 코멘트')).toBeVisible()
    expect(listProbe.mounts).toBe(1)
  })
})
