// IssueCommentComposer — 저장 안 한 입력 경고(WP-1923)와, 등록하지 않은 코멘트를 보관했다 되살리는 초안(WP-3472).
import { act, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  beginCommentSend,
  clearCommentDrafts,
  newCommentDraftKey,
  readCommentDrafts,
  writeCommentDrafts,
} from '@/lib/issueCommentDraft'
import { editorOf } from '@/test/kits/richEditor'
import { renderWithProviders, testAuthValue } from '@/test/renderWithProviders'

import { IssueCommentComposer } from './IssueCommentComposer'

const warn = vi.hoisted(() => vi.fn())
const control = vi.hoisted(() => ({
  send: vi.fn(),
  resolve: () => {},
  reject: () => {},
  members: [] as { userId: number; username: string; name: string; kind: 'HUMAN' }[],
}))

vi.mock('../../../hooks/useUnsavedChangesWarning', () => ({ useUnsavedChangesWarning: warn }))
vi.mock('../../../hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: control.members }) }))
vi.mock('../../../hooks/queries/useIssueComments', () => ({
  useCreateComment: () => ({
    // 늘 false — 다시 마운트한 칸의 버튼은 「전송 중 표시」만으로 막혀야 한다.
    isPending: false,
    mutateAsync: (data: { body: string }) => {
      control.send(data)
      return new Promise((res, rej) => {
        control.resolve = () => res({ id: 1 })
        control.reject = () => rej(new Error('fail'))
      })
    },
  }),
}))
// 인증 이미지 요청은 끊고 고정 blob 주소를 준다.
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))

/** 기본 사용자(id 1)·워크스페이스(1)의 새 코멘트 초안 키. */
const keyOf = (issueNumber: number) => newCommentDraftKey({ userId: 1, tenantId: 1 }, 'WP', issueNumber)
const storedText = (issueNumber = 1) => readCommentDrafts(keyOf(issueNumber))[0]?.text

const composer = (issueNumber = 1) => (
  <IssueCommentComposer projectKey="WP" issueNumber={issueNumber} issueId={issueNumber} />
)
const input = () => screen.getByTestId('issue-comment-input')
const button = () => screen.getByTestId('issue-comment-submit')

/** 입력칸 끝에 글을 쓴다. */
function type(text: string) {
  act(() => {
    editorOf(input()).chain().focus('end').insertContent(text).run()
  })
}

beforeEach(() => {
  localStorage.clear()
  control.send.mockClear()
  control.members = []
  warn.mockClear()
})

// WP-2269: 코멘트 작성칸은 본문 글자 크기 설정을 따른다(채팅 입력창은 그대로 — RichInputBodyMode.test).
describe('IssueCommentComposer 글자 크기', () => {
  it('작성칸에 body-text 가 붙고 고정 text-sm 은 없다', () => {
    renderWithProviders(composer())
    expect(input()).toHaveClass('body-text')
    expect(input()).not.toHaveClass('text-sm')
  })
})

describe('IssueCommentComposer 초안 경고', () => {
  it('전송 중 이어 쓴 글자가 남으면 성공 뒤에도 초안으로 본다', async () => {
    renderWithProviders(composer())
    type('안녕')
    expect(warn).toHaveBeenLastCalledWith(true)
    fireEvent.click(button())
    type(' 더')
    await act(async () => control.resolve())
    expect(input().textContent).toBe(' 더')
    expect(warn).toHaveBeenLastCalledWith(true)
    expect(storedText()).toBe(' 더')
  })

  it('전부 보내고 비워지면 초안이 아니다', async () => {
    renderWithProviders(composer())
    type('안녕')
    fireEvent.click(button())
    await act(async () => control.resolve())
    expect(input().textContent).toBe('')
    expect(warn).toHaveBeenLastCalledWith(false)
    expect(storedText()).toBeUndefined()
  })
})

describe('IssueCommentComposer 초안 보관', () => {
  it('쓰다가 떠났다 돌아오면 글이 남아 있고 바로 작성할 수 있으며 초점은 당기지 않는다', () => {
    const first = renderWithProviders(composer())
    type('쓰던 글')
    first.unmount()
    warn.mockClear()

    renderWithProviders(composer())
    expect(input().textContent).toBe('쓰던 글')
    expect(button()).toBeEnabled()
    expect(input().contains(document.activeElement)).toBe(false)
    expect(warn).toHaveBeenLastCalledWith(true)
  })

  it('다른 이슈에는 보이지 않는다 — 같은 화면에서 이슈 번호만 바뀌어도', () => {
    const view = renderWithProviders(composer(1))
    type('이슈 1 글')
    view.rerender(composer(2))
    expect(input().textContent).toBe('')
    view.rerender(composer(1))
    expect(input().textContent).toBe('이슈 1 글')
  })

  it('지운 글은 되살아나지 않는다', () => {
    const first = renderWithProviders(composer())
    type('지울 글')
    act(() => {
      editorOf(input()).commands.clearContent(true)
    })
    first.unmount()
    renderWithProviders(composer())
    expect(input().textContent).toBe('')
  })

  it('다른 사용자에게는 보이지 않는다', () => {
    const first = renderWithProviders(composer())
    type('내 글')
    first.unmount()
    renderWithProviders(composer(), { user: { ...testAuthValue.user!, id: 2 } })
    expect(input().textContent).toBe('')
  })

  it('다른 워크스페이스에는 보이지 않는다', () => {
    const first = renderWithProviders(composer())
    type('내 글')
    first.unmount()
    renderWithProviders(composer(), {
      activeTenant: { tenantId: 2, tenantName: 'Other', tenantSlug: 'other' },
    })
    expect(input().textContent).toBe('')
  })

  it('저장된 멘션은 멤버가 아직 없어도 이름으로 보이고 <@id> 로 등록된다', async () => {
    writeCommentDrafts(keyOf(1), [{ text: '<@3> 확인', mentions: [{ id: 3, name: '홍길동', kind: 'HUMAN' }] }])
    renderWithProviders(composer())
    expect(input().textContent).toContain('홍길동')
    type(' 부탁')
    expect(readCommentDrafts(keyOf(1))[0]?.mentions).toEqual([{ id: 3, name: '홍길동', kind: 'HUMAN' }])
    fireEvent.click(button())
    expect(control.send).toHaveBeenCalledWith({ body: '<@3> 확인 부탁' })
    await act(async () => control.resolve())
  })

  it('멤버가 마운트 뒤에 도착해도 멘션은 이름으로 남는다', () => {
    writeCommentDrafts(keyOf(1), [{ text: '<@3> 확인', mentions: [{ id: 3, name: '홍길동', kind: 'HUMAN' }] }])
    const view = renderWithProviders(composer())
    control.members = [{ userId: 3, username: 'hong', name: '홍길동', kind: 'HUMAN' }]
    view.rerender(composer())
    expect(input().textContent).toBe('@홍길동 확인')
  })

  it('줄바꿈과 이미지 마크다운이 그대로 왕복한다', async () => {
    const text = '첫 줄\n![a.png](/api/v1/projects/WP/issue-images/1)\n\n끝'
    writeCommentDrafts(keyOf(1), [{ text, mentions: [] }])
    renderWithProviders(composer())
    fireEvent.click(button())
    expect(control.send).toHaveBeenCalledWith({ body: text })
    await act(async () => control.resolve())
    expect(storedText()).toBeUndefined()
  })

  it('로그아웃 정리 뒤에는 떠 있는 칸에 써도 저장하지 않는다', () => {
    renderWithProviders(composer())
    type('글')
    act(() => clearCommentDrafts())
    type(' 더')
    expect(storedText()).toBeUndefined()
  })

  it('저장할 수 없어도 작성·등록은 된다', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    renderWithProviders(composer())
    type('안녕')
    fireEvent.click(button())
    expect(control.send).toHaveBeenCalledWith({ body: '안녕' })
    await act(async () => control.resolve())
    expect(input().textContent).toBe('')
    setItem.mockRestore()
  })
})

// 성공했을 때 한글 조합 중이면 RichInput 은 조합이 끝날 때까지 보낸 글을 지우지 않는다(WP-1923).
describe('IssueCommentComposer 조합 중 전송 성공', () => {
  /** 조합 상태를 켜고 끈다(RichInputBodyMode.test 와 같은 방식). */
  function setComposing(on: boolean) {
    Object.defineProperty(editorOf(input()).view, 'composing', { value: on, configurable: true })
  }

  /** 「보낸 글」을 보내고, 조합 중에 이어 쓰는 사이 성공한다. */
  async function sendWhileComposing() {
    const view = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    setComposing(true)
    type(' 이')
    await act(async () => control.resolve())
    return view
  }

  it('지워지기 전에 더 써도 보낸 글은 초안에 돌아오지 않는다', async () => {
    const first = await sendWhileComposing()
    type('어서')
    expect(input().textContent).toBe('보낸 글 이어서')
    expect(storedText()).toBe('이어서')
    first.unmount()

    renderWithProviders(composer())
    expect(input().textContent).toBe('이어서')
  })

  it('편집기가 보낸 글을 지운 뒤에는, 같은 말로 시작하는 글도 깎지 않는다', async () => {
    renderWithProviders(composer())
    type('네')
    fireEvent.click(button())
    type(' 네 알겠습니다')
    await act(async () => control.resolve())
    expect(input().textContent).toBe(' 네 알겠습니다')
    expect(storedText()).toBe(' 네 알겠습니다')
    type('!')
    expect(storedText()).toBe(' 네 알겠습니다!')
  })
})

describe('IssueCommentComposer 전송 중 이동', () => {
  /** 글을 쓰고 「작성」을 누른 뒤 화면을 떠난다. */
  function sendAndLeave(text: string) {
    const view = renderWithProviders(composer())
    type(text)
    fireEvent.click(button())
    view.unmount()
  }

  it('떠난 뒤 성공하면 초안이 남지 않는다', async () => {
    sendAndLeave('보낸 글')
    await act(async () => control.resolve())
    expect(storedText()).toBeUndefined()
  })

  it('실패하면 초안이 남는다', async () => {
    sendAndLeave('보낸 글')
    await act(async () => control.reject())
    expect(storedText()).toBe('보낸 글')
  })

  it('돌아온 칸은 결과가 올 때까지 다시 보낼 수 없고, 성공하면 비워진다', async () => {
    sendAndLeave('보낸 글')
    renderWithProviders(composer())
    expect(input().textContent).toBe('보낸 글')
    expect(button()).toBeDisabled()
    fireEvent.click(button())
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(control.send).toHaveBeenCalledTimes(1)

    await act(async () => control.resolve())
    expect(input().textContent).toBe('')
    expect(storedText()).toBeUndefined()
    expect(warn).toHaveBeenLastCalledWith(false)
  })

  it('떠나기 전에 이어 쓴 글은 돌아온 칸에서 성공 뒤 그 부분만 남는다', async () => {
    const view = renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    type(' 이어서')
    view.unmount()
    renderWithProviders(composer())
    await act(async () => control.resolve())
    expect(input().textContent).toBe('이어서')
    expect(storedText()).toBe('이어서')
    expect(button()).toBeEnabled()
  })

  // 잠그지 않으면 성공 때 칸을 다시 만들며 조합 중 글자·올리던 이미지를 잃거나 새 글의 앞부분을 깎는다.
  it('돌아온 칸은 결과가 올 때까지 통째로 잠기고 끝나면 풀린다', async () => {
    sendAndLeave('보낸 글')
    renderWithProviders(composer())
    expect(input().closest('[inert]')).not.toBeNull()
    await act(async () => control.resolve())
    expect(input().closest('[inert]')).toBeNull()
  })

  it('돌아온 칸도 앞 전송이 끝난 뒤 자기가 보내는 중에는 잠기지 않는다', async () => {
    sendAndLeave('보낸 글')
    renderWithProviders(composer())
    await act(async () => control.resolve())
    type('다음 글')
    fireEvent.click(button())
    expect(control.send).toHaveBeenCalledTimes(2)
    // 전송 시작은 알림이 없어(앱에서는 isPending 이 다시 그린다) 편집기를 비워 다시 그리게 한다.
    act(() => {
      editorOf(input()).commands.clearContent(true)
    })
    expect(input().closest('[inert]')).toBeNull()
    // 전송 중 표시는 모듈에 남는다 — 다음 테스트가 「전송 중」으로 시작하지 않게 끝낸다.
    await act(async () => control.resolve())
  })

  it('자기가 보내는 중에는 잠기지 않는다', () => {
    renderWithProviders(composer())
    type('보낸 글')
    fireEvent.click(button())
    expect(input().closest('[inert]')).toBeNull()
  })

  it('되살린 칸이 구독하기 전에 전송이 끝나도 보낸 글이 남지 않는다', () => {
    writeCommentDrafts(keyOf(1), [{ text: '보낸 글', mentions: [] }])
    const end = beginCommentSend(keyOf(1), '보낸 글', Symbol())
    // 작성칸보다 뒤 형제 — 작성칸이 그려진 뒤, 효과(구독)가 붙기 전에 앞 전송이 성공으로 끝난다.
    function Settle() {
      useState(() => {
        writeCommentDrafts(keyOf(1), [])
        end(true)
      })
      return null
    }
    renderWithProviders(
      <>
        {composer()}
        <Settle />
      </>,
    )
    expect(input().textContent).toBe('')
    expect(button()).toBeDisabled()
    expect(warn).toHaveBeenLastCalledWith(false)
  })

  it('돌아온 칸에서 실패하면 글을 두고 다시 보낼 수 있다', async () => {
    sendAndLeave('보낸 글')
    renderWithProviders(composer())
    await act(async () => control.reject())
    expect(input().textContent).toBe('보낸 글')
    expect(button()).toBeEnabled()
  })
})
