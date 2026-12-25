// HTML 문서 제목 입력 훅 테스트(WP-3575) — 저장이 끝날 때까지 친 제목을 쥐고, 실패를 알리고 다시 보낼 수 있는지.
import { act, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useHtmlTitleEdit } from './useHtmlTitleEdit'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

/** 손으로 푸는 promise 를 차례로 돌려주는 save — 응답 순서를 테스트가 정한다. */
function deferredSave() {
  const calls: { resolve: () => void; reject: (e: unknown) => void }[] = []
  const save = vi.fn<(title: string) => Promise<void>>(
    () =>
      new Promise<void>((resolve, reject) => {
        calls.push({ resolve, reject })
      }),
  )
  return { save, calls }
}

function setup() {
  const { save, calls } = deferredSave()
  const hook = renderHook((props: { serverTitle: string; readOnly: boolean }) => useHtmlTitleEdit({ ...props, save }), {
    initialProps: { serverTitle: '옛 제목', readOnly: false },
    wrapper: StrictMode,
  })
  const change = (value: string) => act(() => hook.result.current.change(value))
  const commit = () => act(() => hook.result.current.commit())
  const submit = () => act(() => hook.result.current.submit())
  const succeed = (i: number) => act(async () => calls[i].resolve())
  const fail = (i: number) => act(async () => calls[i].reject(new Error('boom')))
  return { ...hook, save, change, commit, submit, succeed, fail }
}

/** 제목 아래 안내의 까닭 — 서버 문구가 없는 실패. */
const REASON = '잠시 뒤 다시 시도해 주세요'

describe('useHtmlTitleEdit', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear()
  })

  it('저장이 끝날 때까지 친 제목을 보이고, 성공하면 서버 제목을 따른다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    expect(t.save.mock.calls).toEqual([['새 제목']])
    expect(t.result.current.title).toBe('새 제목')

    await t.succeed(0)
    t.rerender({ serverTitle: '새 제목', readOnly: false })
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    expect(t.result.current.title).toBe('남이 바꾼 제목')
  })

  it('개행은 공백으로 담고, 앞뒤 공백은 떼고 보낸다', () => {
    const t = setup()
    t.change(' 두\r\n줄 ')
    expect(t.result.current.title).toBe(' 두 줄 ')
    t.commit()
    expect(t.save.mock.calls).toEqual([['두 줄']])
  })

  it('실패하면 알리고 친 제목을 남기며, Enter 로 다시 보내는 동안 안내를 거둔다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    await t.fail(0)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('제목을 저장하지 못했습니다')
    expect(t.result.current.error).toBe(REASON)
    expect(t.result.current.title).toBe('새 제목')

    t.submit()
    expect(t.save.mock.calls).toEqual([['새 제목'], ['새 제목']])
    expect(t.result.current.error).toBeNull()
    await t.succeed(1)
    expect(t.result.current.error).toBeNull()
  })

  it('실패한 뒤 글자를 고치면 안내를 거두고, 서버 제목으로 되돌리면 보내지 않는다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    await t.fail(0)

    t.change('새 제목!')
    expect(t.result.current.error).toBeNull()

    t.change('옛 제목')
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
    // 입력을 비웠으므로 그 뒤의 서버 제목을 따른다.
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    expect(t.result.current.title).toBe('남이 바꾼 제목')
    expect(t.result.current.error).toBeNull()
  })

  it('응답을 기다리는 사이 더 고친 글자는 앞 저장이 성공해도 남는다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('새 제목 더')
    await t.succeed(0)
    t.rerender({ serverTitle: '새 제목', readOnly: false })
    expect(t.result.current.title).toBe('새 제목 더')
  })

  it('같은 제목이 응답을 기다리는 중이면 다시 보내지 않는다', () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
  })

  it('응답을 기다리는 중에 서버 제목으로 되돌리면 되돌린 제목도 보낸다', () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('옛 제목')
    t.commit()
    expect(t.save.mock.calls).toEqual([['새 제목'], ['옛 제목']])
  })

  it('뒤에 보낸 제목이 있으면 앞 요청의 실패는 알리지 않는다', async () => {
    const t = setup()
    t.change('첫 제목')
    t.commit()
    t.change('둘째 제목')
    t.commit()
    await t.succeed(1)
    await t.fail(0)
    expect(toast.error).not.toHaveBeenCalled()
    expect(t.result.current.error).toBeNull()
  })

  it('뒤에 보낸 제목이 있으면 앞 요청의 성공은 입력과 실패 안내를 건드리지 않는다', async () => {
    const t = setup()
    t.change('첫 제목')
    t.commit()
    t.change('둘째 제목')
    t.commit()
    // 다시 첫 제목을 친 상태 — 아직 보내지 않았으니 앞 요청이 성공해도 남아야 한다.
    t.change('첫 제목')
    await t.succeed(0)
    t.rerender({ serverTitle: '둘째 제목', readOnly: false })
    expect(t.result.current.title).toBe('첫 제목')

    // 서버에는 앞 제목만 남은 상태 — 둘째 제목이 서버 제목이면 실패를 알리지 않는다.
    t.rerender({ serverTitle: '첫 제목', readOnly: false })
    t.change('둘째 제목')
    await t.fail(1)
    expect(t.result.current.error).toBe(REASON)
  })

  it('실패한 제목은 칸을 벗어나는 것만으로는 다시 보내지 않는다 — 그사이 남이 바꾼 제목을 덮지 않게', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    await t.fail(0)
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
    expect(t.result.current.title).toBe('새 제목')
    expect(t.result.current.error).toBe(REASON)
  })

  it('읽기 전용이 된 뒤에는 이미 실패한 제목을 다시 보내지 않고, 풀리면 다시 보낸다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    await t.fail(0)

    t.rerender({ serverTitle: '옛 제목', readOnly: true })
    t.submit()
    expect(t.save).toHaveBeenCalledTimes(1)
    expect(t.result.current.title).toBe('새 제목')

    t.rerender({ serverTitle: '옛 제목', readOnly: false })
    t.submit()
    expect(t.save).toHaveBeenCalledTimes(2)
  })

  it('응답을 기다리는 사이 앞뒤 공백만 더해도 실패를 알리고, 읽기 전용에서는 다시 보내지 않는다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('새 제목 ')
    await t.fail(0)
    expect(t.result.current.error).toBe(REASON)
    expect(t.result.current.title).toBe('새 제목 ')

    t.rerender({ serverTitle: '옛 제목', readOnly: true })
    t.submit()
    expect(t.save).toHaveBeenCalledTimes(1)
  })

  it('저장 중에 공백만 고치고 칸을 벗어났으면 성공한 뒤 입력을 비워, 남이 바꾼 제목을 덮지 않는다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('새 제목 ')
    t.commit()
    await t.succeed(0)
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    expect(t.result.current.title).toBe('남이 바꾼 제목')
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
  })

  it('저장 중에 공백을 치는 중이면 성공해도 남기고, 그대로 칸을 벗어나면 보내지 않고 비운다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('새 제목 ')
    await t.succeed(0)
    expect(t.result.current.title).toBe('새 제목 ')

    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
    expect(t.result.current.title).toBe('남이 바꾼 제목')
  })

  it('저장에 성공한 뒤 다시 고쳐 친 제목은 앞서 저장한 값이어도 보낸다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.change('새 제목 ')
    await t.succeed(0)
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    t.change('새 제목')
    t.commit()
    expect(t.save.mock.calls).toEqual([['새 제목'], ['새 제목']])
  })

  it('실패로 알린 제목이 서버 제목이 되면(응답 유실·남이 같은 제목 저장) 안내를 거두고 그 뒤의 서버 제목을 따른다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    await t.fail(0)
    t.rerender({ serverTitle: '새 제목', readOnly: false })
    expect(t.result.current.error).toBeNull()
    t.rerender({ serverTitle: '남이 바꾼 제목', readOnly: false })
    expect(t.result.current.title).toBe('남이 바꾼 제목')
    t.commit()
    expect(t.save).toHaveBeenCalledTimes(1)
  })

  it('앞 요청이 아직 가는 중이면 뒤 요청이 실패한 뒤 서버 제목으로 되돌린 것도 보낸다', async () => {
    const t = setup()
    t.change('첫 제목')
    t.commit()
    t.change('둘째 제목')
    t.commit()
    await t.fail(1)
    t.change('옛 제목')
    t.commit()
    expect(t.save.mock.calls).toEqual([['첫 제목'], ['둘째 제목'], ['옛 제목']])
  })

  it('응답 전에 화면을 떠나도 실패를 알린다', async () => {
    const t = setup()
    t.change('새 제목')
    t.commit()
    t.unmount()
    await t.fail(0)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
