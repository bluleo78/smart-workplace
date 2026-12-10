// WP-1868 회귀 테스트 — 이슈 챗 입력창은 전송이 끝나면 "보낸 첨부만" 초안에서 빼야 한다.
// 전송이 대기 중인 동안 붙인 첨부까지 reset() 으로 지워지던 결함을 고정한다.
// WP-2431: 빈/공백 입력 비활성(#197)·전송 직후 비움(#197 stale)·전송 실패 시 입력 보존·재시도(#123)·입력 중 onTyping 호출도 여기서 본다 —
// E2E(chat.spec)에서 옮겼다. TipTap 입력은 jsdom 에서도 user.type 으로 된다(아래 기존 테스트가 이미 그렇게 쓴다).
// 업로드(chatApi.uploadAttachments)는 모듈 mock 으로 대체하고, 개인 스페이스 조회 훅은 네트워크 없이 빈 결과로 끊는다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { chatApi } from '@/api/chat'
import type { PendingFile } from '@/hooks/useAttachmentDraft'
import { renderWithProviders } from '@/test/renderWithProviders'

import { ChatComposer } from './ChatComposer'

vi.mock('@/hooks/queries/useDriveSpaces', () => ({
  useDriveSpaces: () => ({ data: undefined, isSuccess: false, isError: false }),
}))

vi.mock('@/api/chat', () => ({
  chatApi: { uploadAttachments: vi.fn() },
}))

/** 파일 이름마다 고유 fileId 를 주는 업로드 이중 — 즉시 완료한다. */
function mockUpload() {
  const ids: Record<string, number> = { 'a.txt': 101, 'b.txt': 102 }
  vi.mocked(chatApi.uploadAttachments).mockImplementation((async (_threadId: number, files: File[]) => ({
    data: files.map(
      (f): PendingFile => ({ fileId: ids[f.name], originalName: f.name, mimeType: 'text/plain', sizeBytes: 1 }),
    ),
  })) as never)
}

/** 숨은 파일 입력으로 파일을 붙인다(＋ 메뉴 경로와 같은 onFiles). */
function attach(name: string) {
  const input = screen.getByTestId('chat-composer-file-input')
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'text/plain' })] } })
}

describe('ChatComposer 첨부 초안 정리', () => {
  beforeEach(() => {
    mockUpload()
  })

  it('전송 중 붙인 첨부는 전송이 끝나도 남는다', async () => {
    let resolveSubmit: () => void = () => {}
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { resolveSubmit = resolve }))
    renderWithProviders(<ChatComposer threadId={1} members={[]} onSubmit={onSubmit} />)

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')
    fireEvent.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]).toEqual(['', [101], []])

    // 전송이 아직 풀리지 않은 사이에 B 를 붙인다.
    attach('b.txt')
    await screen.findByLabelText('b.txt 첨부 제거')

    resolveSubmit()
    await waitFor(() => expect(screen.queryByLabelText('a.txt 첨부 제거')).toBeNull())
    expect(screen.getByLabelText('b.txt 첨부 제거')).toBeTruthy()
  })

  it('전송 실패면 초안이 그대로 남는다', async () => {
    const onSubmit = vi.fn(() => Promise.reject(new Error('fail')))
    renderWithProviders(<ChatComposer threadId={1} members={[]} onSubmit={onSubmit} />)

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')
    fireEvent.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    // 거절이 처리될 마이크로태스크를 비운 뒤에도 칩이 남아야 한다(고정 대기 없이 결정적으로).
    await act(async () => {})
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeTruthy()
  })

  it('본문만 보낸 전송 중 붙인 첨부도 전송이 끝나도 남는다', async () => {
    let resolveSubmit: () => void = () => {}
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { resolveSubmit = resolve }))
    renderWithProviders(<ChatComposer threadId={1} members={[]} onSubmit={onSubmit} />)

    const user = userEvent.setup()
    await user.type(screen.getByTestId('chat-composer-input'), 'hello')
    fireEvent.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]).toEqual(['hello', [], []])

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')

    await act(async () => { resolveSubmit() })
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeTruthy()
  })
})

describe('ChatComposer 입력·전송 상태 (WP-2431, E2E 에서 이관)', () => {
  const input = () => screen.getByTestId('chat-composer-input')
  const submit = () => screen.getByTestId('chat-composer-submit')
  /** 작성기를 띄우고 userEvent 를 돌려준다 — props 를 덮어 쓸 수 있다. */
  function setup(props: Partial<ComponentProps<typeof ChatComposer>> = {}) {
    renderWithProviders(<ChatComposer threadId={1} members={[]} onSubmit={vi.fn()} {...props} />)
    return userEvent.setup()
  }

  // 회귀(#197) — 빈/공백 입력에서 보내기가 비활성이어야 하고, 눌러도 전송이 나가지 않는다.
  it('빈·공백 입력이면 보내기가 비활성이고 눌러도 전송하지 않으며, 글자를 넣으면 활성이 된다', async () => {
    const onSubmit = vi.fn(() => Promise.resolve())
    const user = setup({ onSubmit })

    expect(input()).toHaveAccessibleName('채팅 메시지 작성')
    expect(submit()).toBeDisabled()

    await user.type(input(), '   ')
    expect(submit()).toBeDisabled()
    await user.click(submit())
    expect(onSubmit).not.toHaveBeenCalled()

    await user.type(input(), '안녕')
    expect(submit()).toBeEnabled()
    await user.click(submit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    // 앞 공백은 trim 되어 본문만 나간다.
    expect(onSubmit).toHaveBeenCalledWith('안녕', [], [])
  })

  // 회귀(#197 재발) — clearContent(false) 면 isEmpty 가 직전 false 로 stale 이라 전송 뒤 빈 입력인데 보내기가 활성으로 남는다.
  it('전송이 끝나면 입력이 비고 보내기가 다시 비활성이며, 다시 입력하면 활성이 된다', async () => {
    const onSubmit = vi.fn(() => Promise.resolve())
    const user = setup({ onSubmit })

    await user.type(input(), '첫 메시지')
    expect(submit()).toBeEnabled()
    await user.click(submit())

    await waitFor(() => expect(input()).toHaveTextContent(''))
    await waitFor(() => expect(submit()).toBeDisabled())
    // 비활성 버튼을 눌러도 추가 전송이 없다.
    await user.click(submit())
    expect(onSubmit).toHaveBeenCalledTimes(1)

    await user.type(input(), '두 번째')
    expect(submit()).toBeEnabled()
  })

  // 회귀(#123) — 전송 실패면 입력이 비워지지 않고 그대로 다시 보낼 수 있어야 한다.
  it('전송이 실패하면 입력 텍스트를 보존하고, 다시 보내 성공하면 비운다', async () => {
    const onSubmit = vi.fn<(body: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('서버 오류'))
      .mockResolvedValue(undefined)
    const user = setup({ onSubmit })

    await user.type(input(), '전송실패될메시지XYZ')
    await user.click(submit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    // 거절이 처리될 마이크로태스크를 비운 뒤에도 입력이 남고 보내기가 다시 활성이다.
    await act(async () => {})
    expect(input()).toHaveTextContent('전송실패될메시지XYZ')
    await waitFor(() => expect(submit()).toBeEnabled())

    await user.click(submit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(onSubmit.mock.calls.map((c) => c[0])).toEqual(['전송실패될메시지XYZ', '전송실패될메시지XYZ'])
    await waitFor(() => expect(input()).toHaveTextContent(''))
  })

  it('글자를 입력하면 onTyping 이 호출된다(typing 송신의 출발점)', async () => {
    const onTyping = vi.fn()
    const user = setup({ onTyping })
    expect(onTyping).not.toHaveBeenCalled()
    await user.type(input(), '타이핑')
    expect(onTyping).toHaveBeenCalled()
  })
})

// WP-2597 — 전송 결과를 화면 낭독기에 알리는 공지 영역(role=status / role=alert)이 작성기에 연결돼 있는지 본다.
describe('ChatComposer 전송 결과 공지 (WP-2597)', () => {
  const input = () => screen.getByTestId('chat-composer-input')
  const submit = () => screen.getByTestId('chat-composer-submit')
  const statusRegion = () => screen.getByTestId('chat-composer-status-live')
  const alertRegion = () => screen.getByTestId('chat-composer-alert-live')
  function setup(props: Partial<ComponentProps<typeof ChatComposer>> = {}) {
    renderWithProviders(<ChatComposer threadId={1} members={[]} onSubmit={vi.fn()} {...props} />)
    return userEvent.setup()
  }

  it('전송에 성공하면 status 영역이 알리고 입력칸 초점은 유지된다', async () => {
    const user = setup({ onSubmit: vi.fn(() => Promise.resolve()) })
    await user.type(input(), 'hello')
    await user.click(submit())
    await waitFor(() => expect(statusRegion()).toHaveTextContent('메시지를 보냈습니다'))
    expect(alertRegion()).toHaveTextContent('')
    // 공지가 초점을 가져가면 안 된다 — 입력칸이 초점을 품고 있어야 한다.
    expect(input().contains(document.activeElement)).toBe(true)
  })

  it('전송에 실패하면 alert 영역이 알리고 status 는 비어 있다', async () => {
    const user = setup({ onSubmit: vi.fn(() => Promise.reject(new Error('fail'))) })
    await user.type(input(), 'hello')
    await user.click(submit())
    await waitFor(() => expect(alertRegion()).toHaveTextContent('메시지를 보내지 못했습니다'))
    expect(statusRegion()).toHaveTextContent('')
  })

  it('실패 뒤 다시 성공하면 alert 는 비고 status 가 알린다', async () => {
    const onSubmit = vi.fn<(body: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('fail'))
      .mockResolvedValue(undefined)
    const user = setup({ onSubmit })
    await user.type(input(), 'hello')
    await user.click(submit())
    await waitFor(() => expect(alertRegion()).toHaveTextContent('메시지를 보내지 못했습니다'))
    await waitFor(() => expect(submit()).toBeEnabled())
    await user.click(submit())
    await waitFor(() => expect(statusRegion()).toHaveTextContent('메시지를 보냈습니다'))
    expect(alertRegion()).toHaveTextContent('')
  })

  it('공백만 넣고 Enter 하면 전송하지 않고 어느 영역도 알리지 않는다', async () => {
    const onSubmit = vi.fn(() => Promise.resolve())
    const user = setup({ onSubmit })
    await user.type(input(), '   {Enter}')
    await act(async () => {})
    expect(onSubmit).not.toHaveBeenCalled()
    expect(statusRegion()).toHaveTextContent('')
    expect(alertRegion()).toHaveTextContent('')
  })
})
