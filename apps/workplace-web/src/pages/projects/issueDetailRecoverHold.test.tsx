// 이슈 상세에서 다른 이슈로 옮길 때 조치 창 유지 상태가 따라가지 않는지(WP-2442).
// 이슈 상세 라우트(projects/:key/issues/:number)에는 key 가 없어 페이지가 그대로 남고, 이미 캐시된 이슈로 옮기면 로딩 틀 없이 바로 그려진다.
// 배너·레일 카드가 다시 마운트되지 않으면 A 에서 보낸 조치 창(useRecoverDialogHold)이 B 에 그대로 떠 있다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

const KEY = 'PROJ'
const suspendedView = {
  runId: 5, status: 'SUSPENDED', revision: 3, workflowId: 3, versionNo: 2,
  currentNode: {
    key: 'dev', name: '개발', type: 'task', roleKey: null, assignees: [], enteredAt: new Date().toISOString(), nodeRunStatus: 'BLOCKED', instructions: null,
    suspendReason: { rule: 'UNRESPONSIVE', message: '30분 동안 작업을 시작하지 않았습니다' },
  },
  outcomes: [], path: [], remainingNodeKeys: [], context: {},
}
const detailA = createIssueDetail({ summary: createIssue({ projectKey: KEY, id: 100, number: 1, title: '이슈 A' }) })
const detailB = createIssueDetail({ summary: createIssue({ projectKey: KEY, id: 200, number: 2, title: '이슈 B' }) })

/** 앱 안 이동 — BrowserRouter 가 popstate 로 새 주소를 읽는다. */
function goTo(path: string) {
  act(() => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
}

/** B 를 먼저 열어 캐시에 두고, A 로 옮겨 조치를 실패시킨 뒤(보낸 창이 남음) 캐시된 B 로 옮겨 그 창이 따라오지 않는지 본다. */
async function expectSentDialogOnADoesNotFollowToCachedB(openFrom: 'banner' | 'card') {
  const recovers: string[] = []
  const { user } = await openIssueDetail({
    key: KEY,
    detail: detailB,
    handlers: [
      ...issueDetailSubHandlers({ key: KEY, detail: detailA }),
      http.get('/api/v1/issues/:id/workflow', () => HttpResponse.json(suspendedView)),
      http.get('/api/v1/projects/1/workflows', () =>
        HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
      http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
      http.post('/api/v1/issues/:id/workflow/recover', ({ params }) => {
        recovers.push(String(params.id))
        return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
      }),
    ],
  })
  // B 가 캐시에 들어갔다(첫 방문). 이제 A 로.
  expect(screen.getByTestId('issue-title-heading')).toHaveTextContent('이슈 B')
  goTo(`/projects/${KEY}/issues/1`)
  await waitFor(() => expect(screen.getByTestId('issue-title-heading')).toHaveTextContent('이슈 A'))
  const scope = await screen.findByTestId(openFrom === 'banner' ? 'issue-workflow-suspended-banner' : 'issue-workflow-card')
  await user.click(await within(scope).findByRole('button', { name: '조치' }))
  await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
  await user.click(screen.getByRole('button', { name: '확인' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
  expect(recovers).toEqual(['100'])
  // 캐시된 B 로 — act 가 이동을 그려 낸 같은 커밋에 B 제목이 이미 있어야 한다(로딩 틀을 거쳐 다시 마운트됐다면 아직 B 가 없다). 이 시나리오의 전제다.
  goTo(`/projects/${KEY}/issues/2`)
  expect(screen.getByTestId('issue-title-heading')).toHaveTextContent('이슈 B')
  // A 의 보낸 창(실패 오류 포함)이 B 로 따라오지 않는다.
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText('조치에 실패했습니다')).not.toBeInTheDocument()
}

describe('조치 창 유지 상태는 이슈마다 새로 시작한다 (WP-2442)', () => {
  test('issueDetail_recoverDialogSentOnA_doesNotFollowToCachedB', async () => {
    await expectSentDialogOnADoesNotFollowToCachedB('banner')
  })

  test('issueDetail_cardRecoverDialogSentOnA_doesNotFollowToCachedB', async () => {
    await expectSentDialogOnADoesNotFollowToCachedB('card')
  })
})
