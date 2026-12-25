// RichInput 일반 모드(코멘트 입력창)의 원문·업로드 알림(WP-3472) — 등록하지 않은 코멘트를 바깥이 보관할 수 있게
// onBodyChange·onUploadingChange 가 본문 모드가 아니어도 불리는지 본다. 본문 모드 쪽은 RichInputBodyMode.test.tsx 가 지킨다.
import { act, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { editorOf } from '@/test/kits/richEditor'
import { renderWithProviders } from '@/test/renderWithProviders'

import { RichInput, type RichInputHandle } from './RichInput'

// 인증 이미지 요청은 끊고 고정 blob 주소를 준다.
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))

const INPUT = 'comment-input'

type Props = Partial<Parameters<typeof RichInput>[0]>

/** 일반 모드 RichInput 을 띄운다. */
function renderInput(props: Props = {}) {
  const handlers = {
    onSubmit: vi.fn<(body: string) => void | Promise<unknown>>(),
    onBodyChange: vi.fn<(body: string) => void>(),
    onUploadingChange: vi.fn<(uploading: boolean) => void>(),
  }
  const ref = createRef<RichInputHandle>()
  renderWithProviders(
    <RichInput
      members={[]}
      ariaLabel="코멘트 작성"
      inputTestId={INPUT}
      submitTestId="comment-submit"
      ref={ref}
      {...handlers}
      {...props}
    />,
  )
  const el = screen.getByTestId(INPUT)
  return { ...handlers, ref, el, editor: editorOf(el) }
}

/** 업로드를 테스트가 원할 때 끝내는 업로드 함수. */
function deferredUpload() {
  let resolve!: (v: { url: string; name: string }) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<{ url: string; name: string }>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { imageUpload: () => promise, resolve, reject }
}

const png = () => new File(['x'], 'shot.png', { type: 'image/png' })

describe('RichInput 일반 모드 — 원문 알림', () => {
  it('내용이 바뀌면 다듬지 않은 원문을 onBodyChange 로 알린다', () => {
    const { editor, onBodyChange } = renderInput()
    act(() => {
      editor.commands.insertContent('안녕')
    })
    expect(onBodyChange).toHaveBeenLastCalledWith('안녕')
    act(() => {
      editor.commands.insertContent(' ')
    })
    expect(onBodyChange).toHaveBeenLastCalledWith('안녕 ')
  })

  it('콜백 없이도 오류 없이 입력되고 onChange 는 그대로 불린다', () => {
    const onChange = vi.fn()
    const { editor } = renderInput({ onBodyChange: undefined, onUploadingChange: undefined, onChange })
    act(() => {
      editor.commands.insertContent('안녕')
    })
    expect(editor.getText()).toBe('안녕')
    expect(onChange).toHaveBeenLastCalledWith({ isEmpty: false })
  })

  it('clearOnSubmit 전송이 성공하면 onBodyChange 로 빈 원문을 알린다', async () => {
    const { editor, onBodyChange, onSubmit } = renderInput({ clearOnSubmit: true })
    onSubmit.mockResolvedValue(undefined)
    act(() => {
      editor.commands.insertContent('안녕')
    })
    act(() => {
      screen.getByTestId('comment-submit').click()
    })
    await waitFor(() => expect(onBodyChange).toHaveBeenLastCalledWith(''))
    expect(onSubmit).toHaveBeenCalledWith('안녕')
  })

  it('전송이 실패하면 빈 원문을 알리지 않는다', async () => {
    const { editor, onBodyChange, onSubmit } = renderInput({ clearOnSubmit: true })
    onSubmit.mockRejectedValue(new Error('fail'))
    act(() => {
      editor.commands.insertContent('안녕')
    })
    await act(async () => {
      screen.getByTestId('comment-submit').click()
    })
    expect(onBodyChange).toHaveBeenLastCalledWith('안녕')
  })
})

describe('RichInput 일반 모드 — 업로드 알림', () => {
  it('업로드 중 true, 끝나면 false 를 바뀔 때만 알리고 자리표시는 원문에서 빠진다', async () => {
    const upload = deferredUpload()
    const { ref, editor, onUploadingChange, onBodyChange } = renderInput({ imageUpload: upload.imageUpload })
    act(() => {
      ref.current?.insertImages([png()])
    })
    act(() => {
      editor.commands.insertContent('설명')
    })
    expect(onUploadingChange.mock.calls).toEqual([[true]])
    expect(onBodyChange.mock.lastCall?.[0]).toContain('설명')
    expect(onBodyChange.mock.lastCall?.[0]).not.toContain('![')

    await act(async () => {
      upload.resolve({ url: '/api/v1/projects/WP/issue-images/1', name: 'shot.png' })
    })
    expect(onUploadingChange.mock.calls).toEqual([[true], [false]])
    expect(onBodyChange.mock.lastCall?.[0]).toContain('![shot.png](/api/v1/projects/WP/issue-images/1)')
  })

  it('원문이 그대로인 변경(자리표시 넣기·업로드 실패)에는 onBodyChange 를 다시 부르지 않는다', async () => {
    const upload = deferredUpload()
    const { ref, onUploadingChange, onBodyChange } = renderInput({ imageUpload: upload.imageUpload })
    act(() => {
      ref.current?.insertImages([png()])
    })
    const calls = onBodyChange.mock.calls.length
    await act(async () => {
      upload.reject(new Error('fail'))
    })
    expect(onUploadingChange.mock.calls).toEqual([[true], [false]])
    expect(calls).toBeGreaterThan(0)
    expect(onBodyChange.mock.calls).toHaveLength(calls)
  })
})
