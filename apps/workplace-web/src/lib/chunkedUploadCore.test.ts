// 나눠 올리기 핵심(WP-3310) — 어댑터가 「끝난 실패」(isFinal)로 판정하면 재시도·409 맞추기 없이 한 번에 실패하고 세션 키를 지우는지 지킨다.
import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import { type ChunkedAdapter, type ChunkedCoreDeps, runChunkedUpload } from './chunkedUploadCore'

/** 상태·오류 코드가 있는 axios 오류. */
function httpError(status: number, code: string): AxiosError {
  return new AxiosError('x', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data: { errors: { code } } } as AxiosResponse)
}

/** 메모리 저장소와 기다리지 않는 타이머. */
function setup() {
  const map = new Map<string, string>()
  const sleep = vi.fn(async () => {})
  const deps: ChunkedCoreDeps = {
    storage: () => ({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    }),
    sleep,
    waitForOnline: async () => {},
  }
  return { map, deps, sleep }
}

const file = new File([new Uint8Array(10)], 'a.bin')
const isFinal = (err: unknown) => (err as AxiosError<{ errors: { code: string } }>).response?.data.errors.code.startsWith('SHAREPOINT_') === true

/** 한 조각으로 끝나는 어댑터 — put·complete 를 테스트가 바꿔 끼운다. */
function adapter(over: Partial<ChunkedAdapter<string, string>> = {}) {
  return {
    open: vi.fn(async () => ({ id: 't-1', chunkSize: 10, receivedBytes: 0, size: 10 })),
    // 다 받았다고 답해, isFinal 을 무시하는 코드라면 조용히 맞추기로 빠지는 것이 드러난다.
    status: vi.fn(async () => ({ receivedBytes: 10 })),
    put: vi.fn(async () => ({ receivedBytes: 10 })),
    complete: vi.fn(async () => 'ok'),
    isFinal,
    ...over,
  }
}

describe('runChunkedUpload — isFinal', () => {
  it('complete 의 이름 충돌 409 는 상태 조회·재전송 없이 한 번에 실패하고 키를 지운다', async () => {
    const conflict = httpError(409, 'SHAREPOINT_NAME_CONFLICT')
    const a = adapter({ complete: vi.fn(async () => Promise.reject(conflict)) })
    const { map, deps } = setup()
    await expect(runChunkedUpload(file, 'k', a, {}, deps)).rejects.toBe(conflict)
    expect(a.complete).toHaveBeenCalledTimes(1)
    expect(a.status).not.toHaveBeenCalled()
    expect(a.put).toHaveBeenCalledTimes(1)
    expect(map.has('k')).toBe(false)
  })

  it('조각의 끝난 409 도 위치를 맞추지 않고 바로 던지고 키를 지운다', async () => {
    const conflict = httpError(409, 'SHAREPOINT_NAME_CONFLICT')
    const a = adapter({ put: vi.fn(async () => Promise.reject(conflict)) })
    const { map, deps } = setup()
    await expect(runChunkedUpload(file, 'k', a, {}, deps)).rejects.toBe(conflict)
    expect(a.put).toHaveBeenCalledTimes(1)
    expect(a.status).not.toHaveBeenCalled()
    expect(map.has('k')).toBe(false)
  })

  it('끝난 507(용량 부족)은 재시도하지 않고 키를 지운다', async () => {
    const quota = httpError(507, 'SHAREPOINT_QUOTA_EXCEEDED')
    const a = adapter({ put: vi.fn(async () => Promise.reject(quota)) })
    const { map, deps, sleep } = setup()
    await expect(runChunkedUpload(file, 'k', a, {}, deps)).rejects.toBe(quota)
    expect(a.put).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(map.has('k')).toBe(false)
  })

  it('끝난 실패가 아닌 502 는 지금처럼 같은 조각을 다시 보낸다', async () => {
    const put = vi.fn(async () => ({ receivedBytes: 10 })).mockRejectedValueOnce(httpError(502, 'BAD_GATEWAY'))
    const { deps } = setup()
    await expect(runChunkedUpload(file, 'k', adapter({ put }), {}, deps)).resolves.toBe('ok')
    expect(put).toHaveBeenCalledTimes(2)
  })
})
