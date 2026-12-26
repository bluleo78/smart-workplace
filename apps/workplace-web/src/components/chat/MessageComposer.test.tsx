// WP-1868 회귀 테스트 — 팀 채팅 입력창은 전송이 끝나면 "보낸 첨부만" 초안에서 빼야 한다.
// 전송이 대기 중인 동안 붙인 첨부까지 reset() 으로 지워지던 결함을 고정한다.
// 업로드는 uploadFn 주입으로 대체하고, 개인 스페이스 조회 훅은 네트워크 없이 빈 결과로 끊는다.
import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PendingFile } from '@/hooks/useAttachmentDraft'
import {
  channelMessageDraftKey,
  clearCommentDrafts,
  readCommentDrafts,
  writeCommentDrafts,
} from '@/lib/issueCommentDraft'
import { editorOf } from '@/test/kits/richEditor'
import { memoryStorage } from '@/test/memoryStorage'
import { renderWithProviders } from '@/test/renderWithProviders'

import { MessageComposer } from './MessageComposer'

vi.mock('@/hooks/queries/useDriveSpaces', () => ({
  useDriveSpaces: () => ({ data: undefined, isSuccess: false, isError: false }),
}))

/** 파일 이름마다 고유 fileId 를 주는 업로드 이중 — 즉시 완료한다. */
function makeUpload() {
  const ids: Record<string, number> = { 'a.txt': 101, 'b.txt': 102 }
  return vi.fn(async (files: File[]) => ({
    data: files.map(
      (f): PendingFile => ({ fileId: ids[f.name], originalName: f.name, mimeType: 'text/plain', sizeBytes: 1 }),
    ),
  }))
}

/** 숨은 파일 입력으로 파일을 붙인다(＋ 메뉴 경로와 같은 onFiles). */
function attach(name: string) {
  const input = screen.getByTestId('composer-file-input')
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'text/plain' })] } })
}

describe('MessageComposer 채널 편집기 초기화', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('deferEditorInitialization keeps placeholder before activation', () => {
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} deferEditorInitialization />)

    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    const placeholder = screen.getByTestId('message-composer-placeholder')
    expect(placeholder).toHaveAttribute('aria-hidden', 'true')
    expect(placeholder).toHaveClass('h-11', 'lg:h-9')
    expect(screen.queryByTestId('message-composer-toolbar-placeholder')).toBeNull()
  })

  it('mounts editor after activation; default mode stays immediate', () => {
    const immediate = renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: '채팅 메시지 작성' })).toHaveAttribute('contenteditable', 'true')
    immediate.unmount()

    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} deferEditorInitialization />)
    act(() => {
      vi.advanceTimersToNextFrame()
    })
    expect(screen.queryByRole('textbox')).toBeNull()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByRole('textbox', { name: '채팅 메시지 작성' })).toHaveAttribute('contenteditable', 'true')
    expect(screen.queryByTestId('message-composer-placeholder')).toBeNull()
    expect(screen.getByRole('button', { name: '서식 도구 열기' })).toBeEnabled()
  })

  it('does not accept file drops before editor activation', async () => {
    const uploadFn = makeUpload()
    renderWithProviders(
      <MessageComposer channelId={1} members={[]} onSend={vi.fn()} uploadFn={uploadFn} deferEditorInitialization />,
    )
    const file = new File(['x'], 'a.txt', { type: 'text/plain' })
    const drag = { dataTransfer: { types: ['Files'], files: [file], dropEffect: 'copy' } }
    const placeholder = screen.getByTestId('message-composer-placeholder')
    fireEvent.dragEnter(placeholder, drag)
    const overlayShown = screen.queryByTestId('composer-drop-overlay') !== null
    const dragOver = createEvent.dragOver(placeholder, drag) as DragEvent
    fireEvent(placeholder, dragOver)
    const drop = createEvent.drop(placeholder, drag)
    await act(async () => {
      fireEvent(placeholder, drop)
    })

    expect({
      dragOverPrevented: dragOver.defaultPrevented,
      dropPrevented: drop.defaultPrevented,
      dropEffect: dragOver.dataTransfer?.dropEffect,
    }).toEqual({ dragOverPrevented: true, dropPrevented: true, dropEffect: 'none' })
    expect({ overlayShown, uploads: uploadFn.mock.calls.length }).toEqual({ overlayShown: false, uploads: 0 })

    act(() => {
      vi.advanceTimersToNextFrame()
      vi.advanceTimersByTime(1)
    })
    const composer = screen.getByTestId('message-composer')
    fireEvent.dragEnter(composer, drag)
    expect(screen.getByTestId('composer-drop-overlay')).toBeInTheDocument()
    await act(async () => {
      fireEvent.drop(composer, drag)
    })
    expect(uploadFn).toHaveBeenCalledExactlyOnceWith([file])
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeInTheDocument()
    expect(screen.queryByTestId('composer-drop-overlay')).toBeNull()
  })

  it.each(['frame', 'timer'])('cleans up pending editor activation on unmount (%s)', (phase) => {
    const { unmount } = renderWithProviders(
      <MessageComposer channelId={1} members={[]} onSend={vi.fn()} deferEditorInitialization />,
    )
    if (phase === 'timer') {
      act(() => {
        vi.advanceTimersToNextFrame()
      })
    }

    const pendingBeforeUnmount = vi.getTimerCount()
    unmount()

    expect(pendingBeforeUnmount).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('저장된 서식 도구 줄이 열려 있으면 초기 자리표시자에 그 높이도 확보한다', () => {
    localStorage.setItem('chat-format-toolbar-open', '1')
    try {
      renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} deferEditorInitialization />)

      const toolbarPlaceholder = screen.getByTestId('message-composer-toolbar-placeholder')
      expect(toolbarPlaceholder).toHaveAttribute('aria-hidden', 'true')
      expect(toolbarPlaceholder).toHaveClass('h-11', 'lg:h-8', 'mb-1')
      expect(screen.queryByRole('toolbar')).toBeNull()

      act(() => {
        vi.advanceTimersToNextFrame()
        vi.advanceTimersByTime(1)
      })
      expect(screen.queryByTestId('message-composer-toolbar-placeholder')).toBeNull()
      expect(screen.getByRole('toolbar', { name: '서식' })).toBeInTheDocument()
    } finally {
      localStorage.removeItem('chat-format-toolbar-open')
    }
  })
})

describe('MessageComposer 첨부 초안 정리', () => {
  it('전송 중 붙인 첨부는 전송이 끝나도 남는다', async () => {
    let resolveSend: () => void = () => {}
    const onSend = vi.fn(() => new Promise<void>((resolve) => { resolveSend = resolve }))
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={onSend} uploadFn={makeUpload()} />)

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')
    fireEvent.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0]).toEqual(['', [101], []])

    // 전송이 아직 풀리지 않은 사이에 B 를 붙인다.
    attach('b.txt')
    await screen.findByLabelText('b.txt 첨부 제거')

    resolveSend()
    await waitFor(() => expect(screen.queryByLabelText('a.txt 첨부 제거')).toBeNull())
    expect(screen.getByLabelText('b.txt 첨부 제거')).toBeTruthy()
  })

  it('전송 실패면 초안이 그대로 남는다', async () => {
    const onSend = vi.fn(() => Promise.reject(new Error('fail')))
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={onSend} uploadFn={makeUpload()} />)

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')
    fireEvent.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    // 거절이 처리될 마이크로태스크를 비운 뒤에도 칩이 남아야 한다(고정 대기 없이 결정적으로).
    await act(async () => {})
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeTruthy()
  })

  it('본문만 보낸 전송 중 붙인 첨부도 전송이 끝나도 남는다', async () => {
    let resolveSend: () => void = () => {}
    const onSend = vi.fn(() => new Promise<void>((resolve) => { resolveSend = resolve }))
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={onSend} uploadFn={makeUpload()} />)

    const user = userEvent.setup()
    await user.type(screen.getByTestId('message-composer-input'), 'hello')
    fireEvent.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0]).toEqual(['hello', [], []])

    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')

    await act(async () => { resolveSend() })
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeTruthy()
  })

  it('ariaLabel 을 넘기면 입력칸 이름이 그 값이다(WP-2518)', () => {
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} uploadFn={makeUpload()} ariaLabel="스레드 답글 작성" />)
    expect(screen.getByTestId('message-composer-input')).toHaveAccessibleName('스레드 답글 작성')
  })

  it('ariaLabel 을 생략하면 기본 이름 「채팅 메시지 작성」이다', () => {
    renderWithProviders(<MessageComposer channelId={1} members={[]} onSend={vi.fn()} uploadFn={makeUpload()} />)
    expect(screen.getByTestId('message-composer-input')).toHaveAccessibleName('채팅 메시지 작성')
  })
})

describe('MessageComposer 쓰던 글 남기기', () => {
  /** 기본 사용자(id 1)·워크스페이스(1)의 채널 초안 키. */
  const keyOf = (channelId: number) => channelMessageDraftKey({ userId: 1, tenantId: 1 }, channelId)
  const storedText = (channelId = 1) => readCommentDrafts(keyOf(channelId))[0]?.text

  // 전송은 테스트가 바깥에서 끝낸다. 전송 중 표시는 모듈에 남으므로 테스트마다 모두 끝내야 다음 테스트가 잠기지 않는다.
  const pending: { resolve: () => void; reject: () => void }[] = []
  const onSend = vi.fn<(body: string, fileIds: number[], driveFileIds: number[]) => Promise<void>>(
    () =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject: () => reject(new Error('fail')) })
      }),
  )

  beforeEach(() => {
    localStorage.clear()
    onSend.mockClear()
  })

  afterEach(async () => {
    await act(async () => {
      pending.splice(0).forEach((send) => send.resolve())
    })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const composer = (props: Partial<Parameters<typeof MessageComposer>[0]> = {}) => (
    <MessageComposer channelId={1} members={[]} onSend={onSend} uploadFn={makeUpload()} keepDraft {...props} />
  )
  const input = () => screen.getByTestId('message-composer-input')
  const button = () => screen.getByTestId('message-composer-submit')

  /** 입력칸 끝에 글(또는 노드)을 넣는다. */
  function type(content: Parameters<ReturnType<typeof editorOf>['commands']['insertContent']>[0]) {
    act(() => {
      editorOf(input()).chain().focus('end').insertContent(content).run()
    })
  }

  /** 마지막으로 보낸 전송을 성공·실패로 끝낸다. */
  async function settle(how: 'resolve' | 'reject' = 'resolve') {
    await act(async () => pending.shift()![how]())
  }

  it('떠났다 돌아오면 쓰던 글이 있고 초점은 당기지 않는다', () => {
    const first = renderWithProviders(composer())
    type('쓰던 글')
    first.unmount()

    renderWithProviders(composer())
    expect(input().textContent).toBe('쓰던 글')
    expect(button()).toBeEnabled()
    expect(input().contains(document.activeElement)).toBe(false)
  })

  it('편집기가 늦게 떠도 되살린다', async () => {
    const first = renderWithProviders(composer())
    type('늦게 뜨는 글')
    first.unmount()

    renderWithProviders(composer({ deferEditorInitialization: true }))
    expect(screen.getByTestId('message-composer-placeholder')).toBeInTheDocument()
    expect(await screen.findByTestId('message-composer-input')).toHaveTextContent('늦게 뜨는 글')
  })

  it('대화가 바뀌면 글도 붙인 파일도 넘어가지 않는다', async () => {
    const view = renderWithProviders(composer({ channelId: 1 }))
    type('1번 글')
    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')

    view.rerender(composer({ channelId: 2 }))
    expect(input().textContent).toBe('')
    expect(screen.queryByLabelText('a.txt 첨부 제거')).toBeNull()

    view.rerender(composer({ channelId: 1 }))
    expect(input().textContent).toBe('1번 글')
  })

  it('모두 지운 글은 되살아나지 않는다', () => {
    const first = renderWithProviders(composer())
    type('지울 글')
    act(() => {
      editorOf(input()).commands.clearContent(true)
    })
    first.unmount()

    renderWithProviders(composer())
    expect(input().textContent).toBe('')
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('보낸 글은 남지 않는다', async () => {
    const first = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    await settle()
    expect(localStorage.getItem(keyOf(1))).toBeNull()
    first.unmount()

    renderWithProviders(composer())
    expect(input().textContent).toBe('')
  })

  it('보내는 중에 떠나도 성공하면 남지 않는다', async () => {
    const first = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    first.unmount()
    await settle()
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('실패하면 남는다', async () => {
    const first = renderWithProviders(composer())
    type('실패할 글')
    fireEvent.click(button())
    first.unmount()
    await settle('reject')

    renderWithProviders(composer())
    expect(input().textContent).toBe('실패할 글')
  })

  it('보내는 중에 돌아온 칸은 끝날 때까지 잠기고 비워진다', async () => {
    const first = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    first.unmount()

    renderWithProviders(composer())
    expect(screen.getByTestId('message-composer-body')).toHaveAttribute('inert')
    await settle()
    expect(screen.getByTestId('message-composer-body')).not.toHaveAttribute('inert')
    expect(input().textContent).toBe('')
  })

  it('잠긴 동안 놓은 파일은 붙이지도 브라우저에 넘기지도 않는다', () => {
    const uploadFn = makeUpload()
    const first = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    first.unmount()

    renderWithProviders(composer({ uploadFn }))
    const root = screen.getByTestId('message-composer')
    // inert 인 칸은 드롭을 받지 못하므로 바깥 칸은 잠그지 않는다.
    expect(root).not.toHaveAttribute('inert')
    const drop = createEvent.drop(root, {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'a.txt', { type: 'text/plain' })] },
    })
    fireEvent(root, drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(uploadFn).not.toHaveBeenCalled()
  })

  it('안내가 나왔다 사라지면 보낸 글이 아니라 쓰던 글과 붙인 파일이 있다', async () => {
    writeCommentDrafts(keyOf(1), [{ text: '남은 글', mentions: [] }])
    const view = renderWithProviders(composer())
    fireEvent.click(button())
    await settle()
    type('새로 쓰던 글')
    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')

    view.rerender(composer({ blockedNotice: '보낼 수 없습니다' }))
    expect(screen.getByTestId('composer-blocked-notice')).toBeInTheDocument()
    view.rerender(composer())
    expect(input().textContent).toBe('새로 쓰던 글')
    expect(screen.getByLabelText('a.txt 첨부 제거')).toBeInTheDocument()
  })

  // 편집기가 뜨기 전에 앞 전송이 끝나면 입력칸에 멘션을 물어볼 수 없다 — 초안에서 읽은 멘션 이름으로 되살려야 한다.
  it('편집기가 뜨기 전에 앞 전송이 끝나도 남은 글의 멘션 이름이 보인다', async () => {
    const first = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    type([{ type: 'text', text: ' ' }, { type: 'mention', attrs: { id: 7, label: '홍길동' } }, { type: 'text', text: ' 이어서' }])
    first.unmount()

    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
    renderWithProviders(composer({ deferEditorInitialization: true }))
    await settle()
    expect(screen.getByTestId('message-composer-placeholder')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersToNextFrame()
      vi.advanceTimersByTime(1)
    })
    expect(input().textContent).toBe('@홍길동 이어서')
    expect(storedText()).toBe('<@7> 이어서')
  })

  // 되살린 글은 편집기를 거치며 같은 뜻의 다른 표기로 바뀔 수 있다(`* a` → `- a`).
  it('보낼 때 서식 표기가 바뀌어도 보낸 글은 남지 않는다', async () => {
    writeCommentDrafts(keyOf(1), [{ text: '* a', mentions: [] }])
    const first = renderWithProviders(composer())
    fireEvent.click(button())
    expect(onSend).toHaveBeenCalledWith('- a', [], [])
    first.unmount()
    await settle()
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('파일만 보내는 동안 쓴 글은 남는다', async () => {
    renderWithProviders(composer())
    attach('a.txt')
    await screen.findByLabelText('a.txt 첨부 제거')
    fireEvent.click(button())
    expect(onSend).toHaveBeenCalledWith('', [101], [])
    type('그 사이 쓴 글')
    await settle()
    expect(input().textContent).toBe('그 사이 쓴 글')
    expect(storedText()).toBe('그 사이 쓴 글')
  })

  it('평문 @이름을 보내도 초안이 지워진다', async () => {
    const first = renderWithProviders(composer({ members: [{ userId: 7, username: 'hong', name: '홍길동', kind: 'AGENT' }] }))
    type('@홍길동 안녕')
    fireEvent.click(button())
    expect(onSend).toHaveBeenCalledWith('<@7> 안녕', [], [])
    first.unmount()
    await settle()
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('멘션과 줄바꿈이 되살아난다', () => {
    writeCommentDrafts(keyOf(1), [{ text: '<@7> 안녕\n둘째', mentions: [{ id: 7, name: '홍길동', kind: 'HUMAN' }] }])
    renderWithProviders(composer())
    expect(input().textContent).toContain('@홍길동 안녕')
    expect(input().textContent).toContain('둘째')
    fireEvent.click(button())
    expect(onSend).toHaveBeenCalledWith('<@7> 안녕\n둘째', [], [])
  })

  it('로그아웃 정리 뒤에는 저장하지 않는다', () => {
    renderWithProviders(composer())
    type('글')
    expect(storedText()).toBe('글')
    act(() => clearCommentDrafts())
    type(' 더')
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('저장할 수 없어도 작성·전송은 된다', async () => {
    const setItem = vi.fn(() => {
      throw new Error('quota')
    })
    vi.stubGlobal('localStorage', Object.assign(memoryStorage(), { setItem }))
    renderWithProviders(composer())
    type('안녕')
    expect(setItem).toHaveBeenCalled()
    fireEvent.click(button())
    expect(onSend).toHaveBeenCalledWith('안녕', [], [])
    await settle()
    expect(input().textContent).toBe('')
  })

  it('keepDraft 가 없으면 저장하지도 읽지도 않는다', () => {
    writeCommentDrafts(keyOf(1), [{ text: '남은 글', mentions: [] }])
    renderWithProviders(composer({ keepDraft: false }))
    expect(input().textContent).toBe('')
    localStorage.clear()
    type('새 글')
    expect(localStorage.getItem(keyOf(1))).toBeNull()
  })

  it('keepDraft 가 없으면 대화가 바뀌어도 입력칸을 다시 만들지 않는다', () => {
    const view = renderWithProviders(composer({ keepDraft: false, channelId: 1 }))
    const before = input()
    view.rerender(composer({ keepDraft: false, channelId: 2 }))
    expect(input()).toBe(before)
  })
})
