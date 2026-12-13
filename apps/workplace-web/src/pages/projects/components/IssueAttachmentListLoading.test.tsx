// IssueAttachmentList 로딩 자리(WP-2806) — 응답 전에 개수만큼 칩 한 줄 높이를 잡아 첨부가 도착할 때 아래 내용이 밀리지 않게 한다.
// - strip(업로드): expectedCount > 0 이면 스켈레톤 한 줄, 0 이거나 모르면 아무것도 두지 않는다.
// - driveLinksOnly: 드라이브 링크 개수를 몰라 자리를 잡지 않는다 — 「로딩 중…」 줄을 없애 두 줄이 다른 시점에 사라지며 생기던 밀림을 없앤다.
import { screen } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { IssueAttachment } from '@/types/attachment'

import { IssueAttachmentList } from './IssueAttachmentList'

const API = '/api/v1'
const ATTACHMENTS = `${API}/projects/LNK/issues/1/attachments`
const DRIVE_LINKS = `${API}/projects/LNK/issues/1/drive-links`

/** 테스트용 업로드 첨부 하나. */
const attachment = (fileId: number, originalName: string): IssueAttachment => ({
  fileId,
  issueId: 1,
  originalName,
  mimeType: 'application/pdf',
  sizeBytes: 2048,
  attachedById: 1,
  attachedByName: '홍길동',
  attachedAt: '2026-01-01T00:00:00Z',
})

/** 목록을 띄운다 — 두 조회는 게이트로 응답 시점을 쥔다. */
function renderList(props: { expectedCount?: number; driveLinksOnly?: boolean }, handlers: RequestHandler[]) {
  return renderScreen(
    <IssueAttachmentList
      projectKey="LNK"
      number={1}
      currentUserId={1}
      isOwner={false}
      layout={props.driveLinksOnly ? 'list' : 'strip'}
      onPreview={vi.fn()}
      {...props}
    />,
    { path: '/projects/LNK/issues/1', handlers },
  )
}

describe('IssueAttachmentList — 로딩 자리(WP-2806)', () => {
  it('expectedCount=2 이면 응답 전에 첨부 불러오는 중 스켈레톤이 있고, 응답이 오면 사라지고 칩이 나온다', async () => {
    const { promise, release } = gate()
    renderList(
      { expectedCount: 2 },
      [
        http.get(ATTACHMENTS, async () => {
          await promise
          return HttpResponse.json([attachment(1, 'a.pdf'), attachment(2, 'b.pdf')])
        }),
        http.get(DRIVE_LINKS, () => HttpResponse.json([])),
      ],
    )
    const skeleton = await screen.findByRole('status', { name: '첨부 불러오는 중' })
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    // 글자 「로딩 중…」은 더 이상 없다.
    expect(screen.queryByText('로딩 중…')).toBeNull()
    release()
    expect(await screen.findByTestId('attachment-row-1')).toBeInTheDocument()
    expect(screen.getByTestId('attachment-row-2')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '첨부 불러오는 중' })).toBeNull()
  })

  it('expectedCount=0 이면 로딩 중에도 아무것도 그리지 않는다', async () => {
    const { promise, release } = gate()
    const { container } = renderList(
      { expectedCount: 0 },
      [
        http.get(ATTACHMENTS, async () => {
          await promise
          return HttpResponse.json([])
        }),
        http.get(DRIVE_LINKS, () => HttpResponse.json([])),
      ],
    )
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('로딩 중…')).toBeNull()
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull()
    release()
  })

  it('expectedCount 를 모르면(생략) 로딩 중에도 아무것도 그리지 않는다', async () => {
    const { promise, release } = gate()
    renderList(
      {},
      [
        http.get(ATTACHMENTS, async () => {
          await promise
          return HttpResponse.json([])
        }),
        http.get(DRIVE_LINKS, () => HttpResponse.json([])),
      ],
    )
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('로딩 중…')).toBeNull()
    release()
  })

  it('driveLinksOnly 는 로딩 중에 「로딩 중…」 글자도 스켈레톤도 없다', async () => {
    const { promise, release } = gate()
    const { container } = renderList(
      { driveLinksOnly: true, expectedCount: 3 },
      [
        http.get(DRIVE_LINKS, async () => {
          await promise
          return HttpResponse.json([])
        }),
      ],
    )
    expect(screen.queryByText('로딩 중…')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(screen.queryByTestId('attachment-list')).toBeNull()
    release()
  })
})
