// 이슈 첨부 미리보기의 잠김 회수(WP-3411) — 열어 둔 드라이브 링크가 잠긴 채 다시 읽히면 이름·내용을 거둔다.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'
import type { DriveLink, OpenDriveLink } from '@/types/drive'

import { useIssueAttachmentViewer } from './useIssueAttachmentViewer'

// 목록 조회 두 개만 끊는다 — 뷰어는 실제로 그린다. 값을 바꾸고 다시 그리면 재조회 결과가 된다.
let links: DriveLink[] = []
vi.mock('@/hooks/queries/useIssueAttachments', () => ({ useIssueAttachments: () => ({ data: [], isSuccess: true, isError: false }) }))
vi.mock('@/hooks/queries/useIssueDriveLinks', () => ({ useIssueDriveLinks: () => ({ data: links, isSuccess: true, isError: false }) }))

// 미지원 형식 — 본문을 받지 않고 이름과 안내만 그린다. 휴지통 상태라 요약 같은 부가 조회도 없다.
const open: OpenDriveLink = {
  linkId: 7,
  createdById: 1,
  createdAt: '2026-01-01T00:00:00Z',
  locked: false,
  driveFileId: 42,
  fileId: 1042,
  name: '비밀계획.zip',
  mimeType: 'application/zip',
  sizeBytes: 10,
  hasThumbnail: false,
  spaceId: 3,
  spaceName: '팀',
  availability: 'TRASHED',
}

function Host() {
  const { onPreview, viewerNode } = useIssueAttachmentViewer('WP', 1)
  return (
    <>
      <button type="button" onClick={() => onPreview('drive:42')}>
        열기
      </button>
      {viewerNode}
    </>
  )
}

/** 링크 미리보기를 연 상태까지 만든다. */
async function openPreview() {
  const view = renderWithProviders(<Host />)
  await userEvent.click(screen.getByRole('button', { name: '열기' }))
  expect(await screen.findByTestId('attachment-viewer')).toHaveTextContent('비밀계획.zip')
  return view
}

describe('useIssueAttachmentViewer — 잠긴 링크 회수', () => {
  beforeEach(() => {
    links = [open]
  })

  it('열어 둔 링크가 잠긴 채 다시 읽히면 파일 이름을 거두고 볼 권한이 없다고 안내한다', async () => {
    const { rerender } = await openPreview()
    links = [{ linkId: 7, createdById: 1, createdAt: open.createdAt, locked: true }]
    rerender(<Host />)
    expect(await screen.findByTestId('preview-not-found')).toHaveTextContent('볼 권한이 없는 파일입니다.')
    expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('비밀계획.zip')
  })

  it('링크가 목록에서 빠지기만 하면(잠김 아님) 미리보기를 유지한다', async () => {
    const { rerender } = await openPreview()
    links = []
    rerender(<Host />)
    expect(screen.getByTestId('attachment-viewer')).toHaveTextContent('비밀계획.zip')
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
  })
})
