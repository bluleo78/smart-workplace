// 이슈 상세 활동 섹션 「개발」 탭 — 페이지 테스트(WP-2341).
// 개발 정보 응답(connected·세 목록) → 탭 이름·가시성·내용·정렬이 브라우저 없이 문구·순서로 판정되므로 vitest 로 본다.
// 활동 탭 묶음(IssueBodyTabs)만 띄운다: 개발 정보는 탭 묶음이 직접 조회하고, 이력 MR 줄(WP-2340)도 같은 묶음 안에 있다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { developmentKey } from '@/hooks/queries/useIssueDevelopment'
import { renderScreen } from '@/test/renderScreen'
import type { IssueHistoryEntry } from '@/types/issue'
import type { IssueDevelopment } from '@/types/issueDevelopment'

import { createHistoryEntry, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createDevBranch, createDevCommit, createDevMergeRequest, createIssueDevelopment } from '../../../e2e/factories/issueDevelopment.factory'
import { createMember } from '../../../e2e/factories/project.factory'
import { IssueBodyTabs } from './components/IssueBodyTabs'

const KEY = 'WP'
const OWNER = createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' })
const NO_RUN = { runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }

/** 개발 정보 응답 — 기본은 연결됨 + 빈 목록. */
const dev = createIssueDevelopment
const mr = (iid: number, updatedAt: string) => createDevMergeRequest({ iid, title: `MR 제목 ${iid}`, sourceBranch: 'feat/x', pipelineStatus: null, url: null, author: null, updatedAt })
const branch = (name: string, committedAt: string) => createDevBranch({ name, url: null, committedAt })
const commit = (sha: string, committedAt: string) => createDevCommit({ sha, title: `커밋 ${sha}`, author: null, url: null, committedAt })

/** 7건(MR1·브랜치2·커밋4) — 시각이 달라 정렬 순서를 볼 수 있다. */
const SEVEN = dev({
  mergeRequests: [mr(128, '2026-12-04T00:00:00Z')],
  branches: [branch('feat/old', '2026-12-01T00:00:00Z'), branch('feat/new', '2026-12-03T00:00:00Z')],
  commits: [commit('aaaaaaa1', '2026-12-01T00:00:00Z'), commit('bbbbbbb2', '2026-12-02T00:00:00Z'), commit('ccccccc3', '2026-12-03T00:00:00Z'), commit('ddddddd4', '2026-12-04T00:00:00Z')],
})

/** 활동 섹션을 띄운다 — respond 가 개발 정보 요청에 대한 응답이다(함수라 테스트 중에 바꿀 수 있다). */
function open(respond: () => Response | Promise<Response>, history: IssueHistoryEntry[] = []) {
  const detail = createIssueDetail({ history })
  return renderScreen(
    <IssueBodyTabs projectKey={KEY} issueNumber={1} issueId={detail.summary.id} comments={detail.comments} history={detail.history} canReact />,
    {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(`/api/v1/projects/${KEY}/issues/1/development`, () => respond()),
        http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([OWNER])),
        http.get(`/api/v1/issues/${detail.summary.id}/workflow`, () => HttpResponse.json(NO_RUN)),
      ],
    },
  )
}

describe('이슈 활동 「개발」 탭', () => {
  test('연결되고 항목이 있으면 건수가 붙은 탭이 보이고, 누르면 MR·브랜치·커밋 행이 보인다', async () => {
    const { user } = open(() => HttpResponse.json(SEVEN))
    await user.click(await screen.findByRole('tab', { name: '개발 7' }))
    expect(within(await screen.findByTestId('issue-development-mrs')).getAllByRole('listitem')).toHaveLength(1)
    expect(within(screen.getByTestId('issue-development-branches')).getAllByRole('listitem')).toHaveLength(2)
    expect(within(screen.getByTestId('issue-development-commits')).getAllByRole('listitem')).toHaveLength(4)
  })

  test('연결됐지만 목록이 모두 비면 탭 이름에 숫자가 없고 안에 빈 상태 문구가 보인다', async () => {
    const { user } = open(() => HttpResponse.json(dev()))
    await user.click(await screen.findByRole('tab', { name: '개발' }))
    expect(await screen.findByTestId('issue-development-empty')).toHaveTextContent('연결된 브랜치·커밋·MR 없음')
  })

  test('연결되지 않은 프로젝트에는 「개발」 탭이 없다', async () => {
    const { queryClient } = open(() => HttpResponse.json(dev({ connected: false, enabled: false })))
    await screen.findByRole('tab', { name: '코멘트' })
    // 개발 조회가 끝난 뒤(고정 대기 없이 쿼리 상태로 판정)에도 탭이 없어야 한다.
    await waitFor(() => expect(queryClient.getQueryState(developmentKey(KEY, 1))?.status).toBe('success'))
    expect(screen.queryByRole('tab', { name: /^개발/ })).not.toBeInTheDocument()
  })

  test('조회가 500 으로 실패하면 「개발」 탭만 없고 코멘트·이력 탭은 그대로다', async () => {
    const { queryClient } = open(() => HttpResponse.json({ message: 'boom' }, { status: 500 }))
    expect(await screen.findByRole('tab', { name: '코멘트' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '이력' })).toBeInTheDocument()
    // 개발 조회가 오류로 끝난 뒤(고정 대기 없이 쿼리 상태로 판정)에도 탭이 없어야 한다.
    await waitFor(() => expect(queryClient.getQueryState(developmentKey(KEY, 1))?.status).toBe('error'))
    expect(screen.queryByRole('tab', { name: /^개발/ })).not.toBeInTheDocument()
  })

  test('개발 탭을 보던 중 연결이 끊긴 응답으로 바뀌면 코멘트 탭 내용으로 돌아간다', async () => {
    let body: IssueDevelopment = SEVEN
    const { user, queryClient } = open(() => HttpResponse.json(body))
    await user.click(await screen.findByRole('tab', { name: '개발 7' }))
    await screen.findByTestId('issue-development-mrs')
    body = dev({ connected: false, enabled: false })
    await queryClient.invalidateQueries({ queryKey: developmentKey(KEY, 1) })
    await waitFor(() => expect(screen.queryByRole('tab', { name: /^개발/ })).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: '코멘트' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('issue-development-mrs')).not.toBeInTheDocument()
  })

  test('「최신순」을 누르면 개발 탭 목록 순서가 뒤집힌다', async () => {
    const { user } = open(() => HttpResponse.json(SEVEN))
    await user.click(await screen.findByRole('tab', { name: '개발 7' }))
    const branches = await screen.findByTestId('issue-development-branches')
    expect(within(branches).getAllByRole('listitem')[0]).toHaveTextContent('feat/old')
    await user.click(screen.getByTestId('activity-order-newest'))
    expect(within(screen.getByTestId('issue-development-branches')).getAllByRole('listitem')[0]).toHaveTextContent('feat/new')
    expect(within(screen.getByTestId('issue-development-commits')).getAllByRole('listitem')[0]).toHaveTextContent('ddddddd')
  })

  // WP-2340 이 넣은 이력 MR 줄 표시를 이 탭 묶음에서 확인한다(새로 만든 것이 아니다).
  test('이력 탭에 MR 열림·머지됨 이력이 시간순 줄로 보인다', async () => {
    const { user } = open(() => HttpResponse.json(dev({ connected: false })), [
      createHistoryEntry({ id: 1, eventType: 'MR_OPENED', fromValue: null, toValue: '{"iid":128}', createdAt: '2026-12-04T00:00:00Z' }),
      createHistoryEntry({ id: 2, eventType: 'MR_MERGED', fromValue: null, toValue: '{"iid":128}', createdAt: '2026-12-04T01:00:00Z' }),
    ])
    await user.click(await screen.findByRole('tab', { name: '이력' }))
    const items = within(await screen.findByRole('list', { name: '활동 타임라인' })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('MR !128 열림')
    expect(items[1]).toHaveTextContent('MR !128 머지됨')
  })
})
