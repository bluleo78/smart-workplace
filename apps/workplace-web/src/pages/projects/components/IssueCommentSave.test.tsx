// 코멘트 수정 저장 직후·저장 중의 「수정」(WP-3472 리뷰 후속) — 저장 전 글로 다시 시작해 방금 고친 내용을 되돌리지 않는지 실제 훅으로 본다.
import { useQuery } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'

import { issueKeys } from '@/hooks/queries/useIssues'
import { setRichText } from '@/test/kits/projects/issueDetailRef'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { createComment } from '../../../../e2e/factories/issue.factory'
import type { IssueCommentResponse } from '../../../types/issue'
import { IssueCommentList } from './IssueCommentList'

const before = createComment({ id: 1, authorKind: 'HUMAN', authorId: 1, body: '고치기 전' })

/** 상세 캐시의 코멘트를 목록에 그대로 넘긴다 — 다시 받기는 끝나지 않게 해, 저장 응답만으로 화면이 바뀌는지 본다. */
function Comments() {
  const { data } = useQuery({
    queryKey: issueKeys.detail('WP', 1),
    queryFn: () => new Promise<{ comments: IssueCommentResponse[] }>(() => {}),
    initialData: { comments: [before] },
    staleTime: Infinity,
  })
  return <IssueCommentList projectKey="WP" issueNumber={1} issueId={100} comments={data.comments} canReact={false} hideComposer />
}

/** PATCH 를 release 까지 붙잡는다. */
function holdSave() {
  const { promise, release } = gate()
  const sent: unknown[] = []
  server.use(
    http.get('/api/v1/projects/WP/members', () => HttpResponse.json([])),
    http.patch('/api/v1/issues/100/comments/1', async ({ request }) => {
      sent.push(await request.json())
      await promise
      return HttpResponse.json({ ...before, body: '고친 뒤' })
    }),
  )
  return { release, sent }
}

const editButton = () => screen.getByRole('button', { name: '코멘트 수정' })
const editInput = () => screen.getByTestId('issue-comment-edit-input')

/** 「수정」을 열어 새 글로 바꾸고 저장을 누른다. */
async function saveEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(editButton())
  setRichText(editInput(), '고친 뒤')
  await user.click(screen.getByTestId('issue-comment-edit-save'))
}

beforeEach(() => localStorage.clear())

describe('코멘트 수정 저장 (WP-3472)', () => {
  it('저장 직후 다시 「수정」을 열면, 상세를 다시 받기 전에도 고친 글로 시작한다', async () => {
    const { release, sent } = holdSave()
    const user = userEvent.setup()
    renderWithProviders(<Comments />)
    await saveEdit(user)
    release()
    await waitFor(() => expect(screen.queryByTestId('issue-comment-edit-input')).toBeNull())
    expect(sent).toEqual([{ body: '고친 뒤' }])

    await user.click(editButton())
    expect(editInput()).toHaveTextContent('고친 뒤')
  })

  it('응답이 오기 전에 Esc 로 닫으면 끝날 때까지 다시 열리지 않는다', async () => {
    const { release } = holdSave()
    const user = userEvent.setup()
    renderWithProviders(<Comments />)
    await saveEdit(user)
    await user.click(screen.getByTestId('issue-comment-edit-cancel'))

    expect(editButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(editButton())
    expect(screen.queryByTestId('issue-comment-edit-input')).toBeNull()

    release()
    await waitFor(() => expect(editButton()).not.toHaveAttribute('aria-disabled'))
    await user.click(editButton())
    expect(editInput()).toHaveTextContent('고친 뒤')
  })
})
