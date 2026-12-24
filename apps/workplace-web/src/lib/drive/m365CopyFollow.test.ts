// 복사 결과 추적(WP-3357) — 확인 간격·끝맺음·토스트를 가짜 타이머로 본다.
import { AxiosError, AxiosHeaders, CanceledError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { m365DriveApi } from '../../api/m365Drive'
import { emitIdentityChange } from '../auth/identityChange'
import { followM365Copy } from './m365CopyFollow'

const toasts = vi.hoisted(() => {
  let seq = 0
  return { loading: vi.fn(() => `toast-${++seq}`), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
})
vi.mock('sonner', () => ({ toast: toasts }))

const UNKNOWN = '"문서.docx" 복사 결과를 확인하지 못했습니다. 복사한 곳의 목록을 확인하세요'

/** HTTP 실패 — status 가 없으면 응답 없는 네트워크 오류. */
function failure(status?: number): AxiosError {
  const config = { headers: new AxiosHeaders() }
  if (status == null) return new AxiosError('Network Error', 'ERR_NETWORK', config)
  return new AxiosError('fail', 'ERR', config, undefined, { status, statusText: '', headers: {}, config, data: {} })
}

const running = { status: 'IN_PROGRESS' as const }
const completed = { status: 'COMPLETED' as const }

const status = () => vi.spyOn(m365DriveApi, 'copyStatus')
const follow = (itemName = '문서.docx', token = 'tok') => {
  const onSettled = vi.fn()
  const done = followM365Copy({ token, itemName, onSettled })
  return { done, onSettled }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  toasts.loading.mockClear()
  toasts.success.mockClear()
  toasts.error.mockClear()
  toasts.dismiss.mockClear()
})

describe('followM365Copy', () => {
  it('접수 즉시 알리고 1·2·3초 뒤부터는 5초마다 묻는다', async () => {
    const poll = status().mockResolvedValue(running)
    follow()
    expect(toasts.loading).toHaveBeenCalledWith('"문서.docx" 복사하는 중…')
    expect(poll).not.toHaveBeenCalled()

    for (const [wait, calls] of [[1000, 1], [2000, 2], [3000, 3], [5000, 4], [5000, 5]]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(poll).toHaveBeenCalledTimes(calls - 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(poll).toHaveBeenCalledTimes(calls)
    }
    expect(poll).toHaveBeenCalledWith('tok', expect.any(AbortSignal))
    // 끝내 두어 다음 테스트에 타이머가 남지 않게 한다.
    poll.mockResolvedValue(completed)
    await vi.advanceTimersByTimeAsync(5000)
  })

  it('완료 — 같은 토스트가 성공이 되고 한 번만 마무리한다', async () => {
    const poll = status().mockResolvedValue(completed)
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    const id = toasts.loading.mock.results[0].value
    expect(toasts.success).toHaveBeenCalledWith('"문서.docx" 복사했습니다', { id })
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(poll).toHaveBeenCalledTimes(1)
  })

  it('실패 — 파일 이름과 서버 이유를 알리고 더 묻지 않는다', async () => {
    const poll = status().mockResolvedValue({
      status: 'FAILED',
      code: 'SHAREPOINT_QUOTA_EXCEEDED',
      message: 'Microsoft 365 저장 공간이 부족합니다',
    })
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    const id = toasts.loading.mock.results[0].value
    expect(toasts.error).toHaveBeenCalledWith('"문서.docx" 복사하지 못했습니다 — Microsoft 365 저장 공간이 부족합니다', { id })
    expect(poll).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it.each<[string, { code?: string; message?: string }, string]>([
    ['이유가 복사 실패 자체', { code: 'SHAREPOINT_COPY_FAILED', message: '복사하지 못했습니다' }, '"문서.docx" 복사하지 못했습니다'],
    ['이유 없음', {}, '"문서.docx" 복사하지 못했습니다'],
    [
      '없어짐',
      { code: 'SHAREPOINT_NOT_FOUND', message: 'SharePoint 항목을 찾을 수 없습니다' },
      '"문서.docx" 복사하지 못했습니다 — 찾을 수 없습니다',
    ],
  ])('늦은 실패(%s)의 문구', async (_, failed, shown) => {
    status().mockResolvedValue({ status: 'FAILED', ...failed })
    follow()
    await vi.advanceTimersByTimeAsync(1000)
    expect(toasts.error).toHaveBeenCalledWith(shown, expect.anything())
  })

  it.each([
    ['502', 502],
    ['500', 500],
    ['429', 429],
    ['응답 없음', undefined],
  ])('일시 오류(%s)는 알리지 않고 다시 묻는다', async (_, code) => {
    const poll = status().mockRejectedValueOnce(failure(code)).mockResolvedValue(completed)
    follow()
    await vi.advanceTimersByTimeAsync(1000)
    expect(toasts.error).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(toasts.success).toHaveBeenCalledTimes(1)
  })

  it.each([404, 400, 403])('%s — 결과를 확인하지 못했다고 알리고 멈춘다', async (code) => {
    const poll = status().mockRejectedValue(failure(code))
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    expect(toasts.error).toHaveBeenCalledWith(UNKNOWN, { id: toasts.loading.mock.results[0].value })
    expect(poll).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('30분이 지나면 포기하고 알린다', async () => {
    const poll = status().mockResolvedValue(running)
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1000)
    expect(toasts.error).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    await done
    expect(toasts.error).toHaveBeenCalledWith(UNKNOWN, { id: toasts.loading.mock.results[0].value })
    expect(onSettled).toHaveBeenCalledTimes(1)
    const calls = poll.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(poll).toHaveBeenCalledTimes(calls)
  })

  it('시간 초과는 일시 오류라 다시 묻는다', async () => {
    const timeout = new AxiosError('timeout', 'ECONNABORTED', { headers: new AxiosHeaders() })
    const poll = status().mockRejectedValueOnce(timeout).mockResolvedValue(completed)
    follow()
    await vi.advanceTimersByTimeAsync(3000)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(toasts.error).not.toHaveBeenCalled()
    expect(toasts.success).toHaveBeenCalledTimes(1)
  })

  it('타이머가 밀려 상한을 넘겼어도 한 번은 확인한다 — 끝난 복사는 완료로 알린다', async () => {
    status().mockResolvedValue(completed)
    const { done } = follow()
    vi.setSystemTime(Date.now() + 31 * 60_000)
    await vi.advanceTimersByTimeAsync(1000)
    await done
    expect(toasts.success).toHaveBeenCalledTimes(1)
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it.each<[string, () => Promise<typeof running>]>([
    ['진행 중', async () => running],
    ['일시 오류', async () => Promise.reject(failure(502))],
  ])('상한을 넘긴 마지막 확인이 %s이면 한 번만 묻고 포기한다', async (_, answer) => {
    const poll = status().mockImplementation(answer)
    const { done } = follow()
    vi.setSystemTime(Date.now() + 31 * 60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    expect(poll).toHaveBeenCalledTimes(1)
    expect(toasts.error).toHaveBeenCalledWith(UNKNOWN, expect.anything())
  })

  it('대기 중 신원이 바뀌면 토스트를 바로 닫고 더 묻지 않는다', async () => {
    const poll = status().mockResolvedValue(running)
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(1500)
    emitIdentityChange()
    expect(toasts.dismiss).toHaveBeenCalledWith(toasts.loading.mock.results[0].value)
    await expect(done).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(poll).toHaveBeenCalledTimes(1)
    expect(onSettled).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it.each(['늦은 완료', '취소 오류'])('요청 중 신원이 바뀌면 요청을 끊고 %s 는 알리지 않는다', async (kind) => {
    let finish = () => {}
    const poll = status().mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = () => (kind === '늦은 완료' ? resolve(completed) : reject(new CanceledError()))
        }),
    )
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(1000)
    emitIdentityChange()
    expect(poll.mock.calls[0][1]?.aborted).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    expect(poll).toHaveBeenCalledTimes(1)
    expect(toasts.success).not.toHaveBeenCalled()
    expect(toasts.error).not.toHaveBeenCalled()
    expect(onSettled).not.toHaveBeenCalled()
  })

  it('끝난 추적은 구독을 해지한다', async () => {
    status().mockResolvedValue(completed)
    const { done } = follow()
    await vi.advanceTimersByTimeAsync(1000)
    await done
    emitIdentityChange()
    expect(toasts.dismiss).not.toHaveBeenCalled()
  })

  it('401(로그아웃)은 토스트를 닫고 멈춘다', async () => {
    const poll = status().mockRejectedValue(failure(401))
    const { done, onSettled } = follow()
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    expect(toasts.dismiss).toHaveBeenCalledWith(toasts.loading.mock.results[0].value)
    expect(toasts.error).not.toHaveBeenCalled()
    expect(toasts.success).not.toHaveBeenCalled()
    expect(poll).toHaveBeenCalledTimes(1)
    expect(onSettled).not.toHaveBeenCalled()
  })

  it('두 복사의 토스트가 섞이지 않는다', async () => {
    status().mockImplementation(async (token) =>
      token === 'a' ? completed : { status: 'FAILED' },
    )
    follow('가.docx', 'a')
    follow('나.docx', 'b')
    await vi.advanceTimersByTimeAsync(1000)
    const [first, second] = toasts.loading.mock.results.map((r) => r.value)
    expect(first).not.toBe(second)
    expect(toasts.success).toHaveBeenCalledWith('"가.docx" 복사했습니다', { id: first })
    expect(toasts.error).toHaveBeenCalledWith('"나.docx" 복사하지 못했습니다', { id: second })
  })
})
