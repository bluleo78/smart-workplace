// 읽기 화면용 앱 링크 칩 앵커(WP-3174) — 카드에 따라 칩과 원래 링크 중 무엇을 그리는지 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type AppLinkCard, appLinksApi } from '@/api/appLinks'
import { driveFilePath } from '@/components/viewer/driveOpen'
import { driveFolderPath } from '@/lib/appUrl'
import { renderWithProviders } from '@/test/renderWithProviders'

import { AppLinkAnchor } from './AppLinkAnchor'

const HOST = window.location.origin
const ISSUE_URL = `${HOST}/projects/DEMO/issues/1`
const SHARE_URL = `${HOST}/s/sl_abc123`
const ISSUE_CARD: AppLinkCard = { kind: 'ISSUE', title: '비밀 제목', issueKey: 'DEMO-1' }

afterEach(() => vi.restoreAllMocks())

const httpError = (status: number) => new AxiosError('x', undefined, undefined, undefined, { status } as AxiosResponse)

/** card 가 숫자면 그 HTTP 상태의 오류로 답한다. 캐시를 다시 읽게 할 수 있게 QueryClient 를 돌려준다. */
function show(href: string, card: AppLinkCard | number, onParentClick?: () => void) {
  const spy = vi.spyOn(appLinksApi, 'card').mockImplementation(async () => {
    if (typeof card === 'number') throw httpError(card)
    return card
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderWithProviders(
    <QueryClientProvider client={client}>
      {/* 테스트 DOM 이 링크를 실제로 따라가지 않게 캡처에서 막는다. */}
      <div onClick={onParentClick} onClickCapture={(e) => e.preventDefault()}>
        <AppLinkAnchor href={href} className="underline" testId="fallback">
          원래 링크
        </AppLinkAnchor>
      </div>
    </QueryClientProvider>,
  )
  return { spy, client }
}

describe('AppLinkAnchor', () => {
  it('카드를 받으면 자물쇠 없는 칩을 새 창 링크로 보인다', async () => {
    const onParentClick = vi.fn()
    show(ISSUE_URL, ISSUE_CARD, onParentClick)
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip).toHaveTextContent(/^이슈\s*DEMO-1\s*비밀 제목$/)
    expect(chip).toHaveAttribute('href', ISSUE_URL)
    expect(chip).toHaveAttribute('target', '_blank')
    expect(chip).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByTestId('fallback')).toBeNull()
    // 누름이 감싼 요소(메시지 행 등)로 번지지 않는다.
    fireEvent.click(chip)
    expect(onParentClick).not.toHaveBeenCalled()
  })

  it('카드가 와도 같은 링크 요소라 키보드 초점이 남는다', async () => {
    show(ISSUE_URL, ISSUE_CARD)
    const link = screen.getByTestId('fallback')
    link.focus()
    expect(await screen.findByTestId('app-link-chip')).toBe(link)
    expect(link).toHaveFocus()
  })

  it('볼 수 없는 대상(404)은 원래 링크다', async () => {
    const { spy, client } = show(ISSUE_URL, 404)
    await waitFor(() => expect(spy).toHaveBeenCalled())
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.getByTestId('fallback')).toBeInTheDocument()
    expect(screen.queryByTestId('app-link-chip')).toBeNull()
  })

  it('외부 주소는 원래 링크이고 카드를 묻지 않는다', () => {
    const { spy } = show('https://external.example.org/projects/DEMO/issues/1', ISSUE_CARD)
    expect(screen.getByTestId('fallback')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  it('받은 뒤 볼 수 없게 되면 제목을 거둔다', async () => {
    const { spy, client } = show(ISSUE_URL, ISSUE_CARD)
    await screen.findByTestId('app-link-chip')
    spy.mockRejectedValue(httpError(404))
    await act(() => client.refetchQueries())
    expect(await screen.findByTestId('fallback')).toBeInTheDocument()
    expect(screen.queryByText('비밀 제목')).toBeNull()
  })

  it('폴더 공유 링크는 폴더 아이콘·이름이다', async () => {
    show(SHARE_URL, { kind: 'SHARE', title: '설계', shareState: 'OPEN', shareTarget: 'FOLDER' })
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip.querySelector('.lucide-folder')).not.toBeNull()
    expect(screen.getByTitle('폴더 설계')).toBeInTheDocument()
  })

  it.each<[string, Partial<AppLinkCard>, string]>([
    ['파일', { shareTarget: 'FILE', driveSpaceId: 3, driveFolderId: 20, driveFileId: 7 }, driveFilePath(3, 20, 7)],
    ['폴더', { shareTarget: 'FOLDER', driveSpaceId: 3, driveFolderId: 20 }, driveFolderPath(3, 20)],
  ])('공간 구성원의 %s 공유 링크 칩은 드라이브로 간다', async (_name, fields, path) => {
    show(SHARE_URL, { kind: 'SHARE', title: '설계', shareState: 'MEMBER', ...fields })
    expect(await screen.findByTestId('app-link-chip')).toHaveAttribute('href', path)
  })

  it('구성원이 아니면 공유 링크 주소 그대로다', async () => {
    show(SHARE_URL, { kind: 'SHARE', title: '설계', shareState: 'OPEN', shareTarget: 'FILE' })
    expect(await screen.findByTestId('app-link-chip')).toHaveAttribute('href', SHARE_URL)
  })
})
