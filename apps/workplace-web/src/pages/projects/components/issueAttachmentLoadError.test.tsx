// 이슈 첨부 조회 실패·끊김 안내(WP-3565) — 받지 못한 목록을 「없는 파일」로 알리지 않고, 안내와 다시 시도를 보인다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { clickRetryAndExpectErrorKept, gate, showElementsWithin } from '@/test/loadErrorRetry'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { IssueAttachment } from '@/types/attachment'
import type { OpenDriveLink } from '@/types/drive'

import { IssueAttachmentStrip } from './IssueAttachmentStrip'

const BASE = '/api/v1/projects/WP/issues/1'
const UPLOAD_TITLE = '첨부를 불러오지 못했습니다'
const DRIVE_TITLE = '드라이브 링크를 불러오지 못했습니다'

// 미지원 형식·휴지통 상태 — 뷰어가 본문이나 요약 같은 부가 조회를 하지 않고 이름만 그린다.
const attachment: IssueAttachment = {
  fileId: 5,
  issueId: 1,
  originalName: '설계.zip',
  mimeType: 'application/zip',
  sizeBytes: 10,
  attachedById: 1,
  attachedByName: '홍길동',
  attachedAt: '2026-01-01T00:00:00Z',
}
const link: OpenDriveLink = {
  linkId: 7,
  createdById: 1,
  createdAt: '2026-01-01T00:00:00Z',
  locked: false,
  driveFileId: 42,
  fileId: 1042,
  name: '계획.zip',
  mimeType: 'application/zip',
  sizeBytes: 10,
  hasThumbnail: false,
  spaceId: 3,
  spaceName: '팀',
  availability: 'TRASHED',
}

/** 두 목록 조회의 응답 — fail 을 끄면 다음 요청부터 성공하고, calls 로 요청 수를 센다. hold 는 두 응답을, holdDrive 는 드라이브 링크 응답만 붙잡는다. */
function server(init: { uploadFails?: boolean; driveFails?: boolean } = {}) {
  const state = {
    uploadFails: false,
    driveFails: false,
    uploadCalls: 0,
    driveCalls: 0,
    hold: null as Promise<void> | null,
    holdDrive: null as Promise<void> | null,
    ...init,
  }
  const handlers = [
    http.get(`${BASE}/attachments`, async () => {
      state.uploadCalls += 1
      await state.hold
      return state.uploadFails ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([attachment])
    }),
    http.get(`${BASE}/drive-links`, async () => {
      state.driveCalls += 1
      await state.hold
      await state.holdDrive
      return state.driveFails ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([link])
    }),
  ]
  return { state, handlers }
}

function renderStrip(handlers: ReturnType<typeof server>['handlers'], preview?: string, canEditContent = false) {
  return renderScreen(
    <IssueAttachmentStrip
      projectKey="WP"
      number={1}
      attachmentCount={1}
      currentUserId={1}
      isOwner={false}
      canEditContent={canEditContent}
    />,
    // 편집 권한이 있으면 「드라이브에서 링크」 단추가 스페이스 목록을 읽는다.
    { path: preview ? `/?preview=${preview}` : '/', handlers: [...handlers, http.get('/api/v1/drive/spaces', () => HttpResponse.json([]))] },
  )
}

const notice = () => screen.findByTestId('issue-attachments-error')
const retryIn = (el: HTMLElement) => within(el).getByRole('button', { name: /다시 시도/ })

describe('이슈 첨부 조회 실패(WP-3565)', () => {
  it('첨부 조회가 실패하면 없는 파일이 아니라 안내를 보이고, 다시 시도가 성공하면 연다', async () => {
    const { state, handlers } = server({ uploadFails: true })
    const { user, location } = renderStrip(handlers, 'file:5')
    expect(await notice()).toHaveTextContent(UPLOAD_TITLE)
    // 다른 조회(드라이브 링크)가 끝난 뒤에도 「없는 파일」로 판정하지 않는다.
    await screen.findByText('계획.zip')
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
    expect(location()).toContain('preview=file')

    state.uploadFails = false
    await user.click(retryIn(await notice()))
    expect(await screen.findByTestId('attachment-viewer')).toHaveTextContent('설계.zip')
    expect(screen.queryByTestId('issue-attachments-error')).not.toBeInTheDocument()
  })

  it('드라이브 링크 조회만 실패하면 그 안내를 보이고, 다시 시도가 성공하면 연다', async () => {
    const { state, handlers } = server({ driveFails: true })
    const { user, location } = renderStrip(handlers, 'drive:42')
    expect(await notice()).toHaveTextContent(DRIVE_TITLE)
    await screen.findByText('설계.zip')
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()
    expect(location()).toContain('preview=drive')

    state.driveFails = false
    await user.click(retryIn(await notice()))
    expect(await screen.findByTestId('attachment-viewer')).toHaveTextContent('계획.zip')
    expect(screen.queryByTestId('issue-attachments-error')).not.toBeInTheDocument()
  })

  it('드라이브 링크만 실패해도 업로드 목록에 없는 파일은 없다고 알린다', async () => {
    const { handlers } = server({ driveFails: true })
    renderStrip(handlers, 'file:999')
    expect(await screen.findByTestId('preview-not-found')).toBeInTheDocument()
  })

  it('둘 다 받았는데 없는 파일이면 없다고 알리고 안내는 없다', async () => {
    const { handlers } = server()
    renderStrip(handlers, 'file:999')
    expect(await screen.findByTestId('preview-not-found')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-attachments-error')).not.toBeInTheDocument()
  })

  it('둘 다 실패하면 안내는 하나이고 다시 시도가 두 조회를 모두 부른다', async () => {
    const { state, handlers } = server({ uploadFails: true, driveFails: true })
    const { user, queryClient } = renderStrip(handlers)
    // 요청이 닿은 것이 아니라 두 조회가 실패로 끝난 뒤에 누른다 — 부르는 중이면 단추가 잠겨 있다.
    await waitFor(() => {
      expect(queryClient.getQueryState(['attachments', 'WP', 1])?.status).toBe('error')
      expect(queryClient.getQueryState(['issue-drive-links', 'WP', 1])?.status).toBe('error')
    })
    expect(await notice()).toHaveTextContent(UPLOAD_TITLE)
    expect(screen.getAllByTestId('issue-attachments-error')).toHaveLength(1)
    expect(screen.queryByText(DRIVE_TITLE)).not.toBeInTheDocument()

    await user.click(retryIn(await notice()))
    await waitFor(() => {
      expect(state.uploadCalls).toBe(2)
      expect(state.driveCalls).toBe(2)
    })
  })

  it('다시 부르는 동안에는 안내만 남고 칩 뼈대를 함께 보이지 않는다', async () => {
    const { state, handlers } = server({ uploadFails: true })
    const { user } = renderStrip(handlers)
    await notice()
    const held = gate()
    state.hold = held.promise
    await clickRetryAndExpectErrorKept(user, 'issue-attachments-error', () => state.uploadCalls)
    expect(screen.queryByTestId('attachment-list-skeleton')).not.toBeInTheDocument()
    held.release()
  })
})

describe('이슈 첨부를 끊긴 채 열기(WP-3565)', () => {
  const net = controlOnline()

  it('끊김 안내 하나를 보이고, 다시 연결돼 받는 동안에도 남았다가 첨부 칩이 뜬다', async () => {
    const { state, handlers } = server()
    const held = gate()
    state.hold = held.promise
    net.goOffline()
    renderStrip(handlers, 'file:5')
    expect(await notice()).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.getAllByTestId('issue-attachments-error')).toHaveLength(1)
    expect(screen.queryByTestId('preview-not-found')).not.toBeInTheDocument()

    net.goOnline()
    await waitFor(() => expect(state.uploadCalls).toBe(1))
    expect(screen.getByTestId('issue-attachments-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.queryByTestId('attachment-list-skeleton')).not.toBeInTheDocument()

    held.release()
    expect(await screen.findByTestId('attachment-viewer')).toHaveTextContent('설계.zip')
    expect(screen.getByTestId('attachment-row-5')).toHaveTextContent('설계.zip')
    await waitFor(() => expect(screen.queryByTestId('issue-attachments-error')).not.toBeInTheDocument())
  })

  it('한쪽은 끊기고 다른 쪽은 실패했으면 끊김 안내 하나를 보이고 다시 시도는 잠그지 않는다', async () => {
    const { handlers } = server({ uploadFails: true, driveFails: true })
    const { queryClient } = renderStrip(handlers)
    const uploadState = () => queryClient.getQueryState(['attachments', 'WP', 1])
    const driveState = () => queryClient.getQueryState(['issue-drive-links', 'WP', 1])
    await waitFor(() => {
      expect(uploadState()?.status).toBe('error')
      expect(driveState()?.status).toBe('error')
    })
    // 끊은 뒤 드라이브 링크만 다시 부른다 — 그 조회는 멈추고 업로드 첨부는 실패로 남는다. 멈춘 조회는 끝나지 않아 기다리지 않는다.
    net.goOffline()
    void queryClient.refetchQueries({ queryKey: ['issue-drive-links', 'WP', 1] })
    await waitFor(() => expect(screen.getByTestId('issue-attachments-error')).toHaveTextContent(LIST_PAUSED_LABEL))
    expect(driveState()?.fetchStatus).toBe('paused')
    expect(uploadState()?.status).toBe('error')
    expect(screen.getAllByTestId('issue-attachments-error')).toHaveLength(1)
    expect(retryIn(await notice())).not.toHaveAttribute('aria-disabled', 'true')
  })
})

describe('이슈 첨부 다시 시도 뒤 초점(WP-3565)', () => {
  /** 편집 권한이 있는 스트립 — 안내 뒤에 드롭존이 있다. jsdom 에서도 초점 대상이 보이게 둔다. */
  async function retryAsEditor(init: Parameters<typeof server>[0]) {
    showElementsWithin('[data-testid="issue-attachment-strip"]')
    const { state, handlers } = server(init)
    const view = renderStrip(handlers, undefined, true)
    await waitFor(() => {
      expect(view.queryClient.getQueryState(['attachments', 'WP', 1])?.status).toBe(init?.uploadFails ? 'error' : 'success')
      expect(view.queryClient.getQueryState(['issue-drive-links', 'WP', 1])?.status).toBe(init?.driveFails ? 'error' : 'success')
    })
    state.uploadFails = false
    state.driveFails = false
    return { state, retry: async () => view.user.click(retryIn(await notice())) }
  }
  const focused = (name: string) => waitFor(() => expect(screen.getByRole('button', { name: `${name} 미리보기` })).toHaveFocus())

  it('첨부를 다시 불러오면 초점이 첨부 칩으로 간다', async () => {
    const { retry } = await retryAsEditor({ uploadFails: true })
    await retry()
    await focused('설계.zip')
  })

  it('드라이브 링크를 다시 불러오면 초점이 드라이브 링크로 간다', async () => {
    const { retry } = await retryAsEditor({ driveFails: true })
    await retry()
    await focused('계획.zip')
  })

  it('둘 다 다시 불러오는데 드라이브 링크가 늦어도 초점이 첨부 칩으로 간다', async () => {
    const { state, retry } = await retryAsEditor({ uploadFails: true, driveFails: true })
    const held = gate()
    state.holdDrive = held.promise
    await retry()
    await screen.findByTestId('attachment-row-5')
    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-attachments-error')).not.toBeInTheDocument())
    await focused('설계.zip')
  })
})
