// 라이브러리 올리기 어댑터(WP-3310) — 조각·이어 올리기·만료 뒤 새로 열기·마지막 조각의 완료·빈 파일·취소·세션 키를 가짜 API 로 검증한다.
import { AxiosError, type AxiosResponse, CanceledError } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { SharePointItem } from '../../types/m365Drive'
import { type M365UploadDeps, m365UploadSessionKey, uploadM365File } from './m365Upload'

const ROOT = { kind: 'm365', driveId: 'd1', itemId: 'F1', accountId: 7 } as const
const CHUNK = 4

const item = { id: 'I1', name: 'a.bin' } as SharePointItem

function makeFile(size = 10): File {
  return new File([new Uint8Array(size)], 'a.bin', { lastModified: 1700000000000 })
}

function httpError(status: number, code: string): AxiosError {
  return new AxiosError('x', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data: { errors: { code } } } as AxiosResponse)
}

/** 서버처럼 받은 바이트를 기억하는 가짜 API — itemOnLast 면 마지막 조각 응답에 완성 항목을 싣는다. */
function fakeApi(opts: { received?: number; itemOnLast?: boolean } = {}) {
  let received = opts.received ?? 0
  const puts: { token: string; offset: number; length: number }[] = []
  const session = (token: string, size: number) => ({ token, chunkSize: CHUNK, receivedBytes: received, size })
  return {
    puts,
    startUploadSession: vi.fn(async (_d: string, body: { size: number }) => session('new-token', body.size)),
    getUploadSession: vi.fn(async (token: string) => session(token, 10)),
    putUploadChunk: vi.fn(async (token: string, offset: number, blob: Blob) => {
      puts.push({ token, offset, length: blob.size })
      received = offset + blob.size
      return { receivedBytes: received, ...(opts.itemOnLast && received === 10 ? { item } : {}) }
    }),
    completeUploadSession: vi.fn(async () => item),
    cancelUploadSession: vi.fn(async () => {}),
    createEmptyFile: vi.fn(async () => item),
  }
}

function deps(api: ReturnType<typeof fakeApi>, initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  const d: M365UploadDeps = {
    api,
    storage: () => ({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    }),
    sleep: async () => {},
    waitForOnline: async () => {},
  }
  return { d, map }
}

const KEY = 'm365-upload:7:d1:F1:FAIL:a.bin:10:1700000000000'

describe('uploadM365File', () => {
  it('세션을 열어 조각으로 보내고 complete 한 뒤 키를 지운다', async () => {
    const api = fakeApi()
    const { d, map } = deps(api)
    const progress: number[] = []
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', { onProgress: (p) => progress.push(p) }, d)).resolves.toBe(item)
    expect(api.startUploadSession).toHaveBeenCalledWith(
      'd1',
      { accountId: 7, itemId: 'F1', fileName: 'a.bin', size: 10, conflict: 'FAIL' },
      undefined,
    )
    expect(api.puts.map((p) => [p.offset, p.length])).toEqual([[0, 4], [4, 4], [8, 2]])
    expect(api.completeUploadSession).toHaveBeenCalledWith('new-token', undefined)
    expect(progress.at(-1)).toBe(100)
    expect(map.size).toBe(0)
  })

  it('라이브러리 루트면 itemId 를 보내지 않고 키에는 root 를 쓴다', async () => {
    const api = fakeApi()
    await uploadM365File({ ...ROOT, itemId: null }, makeFile(), 'RENAME', {}, deps(api).d)
    expect(api.startUploadSession).toHaveBeenCalledWith('d1', { accountId: 7, fileName: 'a.bin', size: 10, conflict: 'RENAME' }, undefined)
    expect(m365UploadSessionKey({ ...ROOT, itemId: null }, 'RENAME', makeFile())).toBe(
      'm365-upload:7:d1:root:RENAME:a.bin:10:1700000000000',
    )
  })

  it('남긴 토큰이 있으면 새로 열지 않고 받은 바이트부터 잇는다', async () => {
    const api = fakeApi({ received: 4 })
    await uploadM365File(ROOT, makeFile(), 'FAIL', {}, deps(api, { [KEY]: 'old-token' }).d)
    expect(api.getUploadSession).toHaveBeenCalledWith('old-token', undefined)
    expect(api.startUploadSession).not.toHaveBeenCalled()
    expect(api.puts).toEqual([{ token: 'old-token', offset: 4, length: 4 }, { token: 'old-token', offset: 8, length: 2 }])
  })

  it('남긴 토큰의 상태 조회가 404 면 새로 연다', async () => {
    const api = fakeApi()
    api.getUploadSession.mockRejectedValueOnce(httpError(404, 'SHAREPOINT_UPLOAD_EXPIRED'))
    await uploadM365File(ROOT, makeFile(), 'FAIL', {}, deps(api, { [KEY]: 'old-token' }).d)
    expect(api.startUploadSession).toHaveBeenCalledTimes(1)
    expect(api.puts[0]).toEqual({ token: 'new-token', offset: 0, length: 4 })
  })

  it('남긴 세션의 상태 조회가 잠김으로 막히면 새로 열고, 일시 실패면 세션을 남긴 채 실패한다', async () => {
    const locked = fakeApi()
    locked.getUploadSession.mockRejectedValueOnce(httpError(423, 'SHAREPOINT_FILE_LOCKED'))
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, deps(locked, { [KEY]: 'old-token' }).d)).resolves.toBe(item)
    expect(locked.puts[0]).toEqual({ token: 'new-token', offset: 0, length: 4 })

    const down = fakeApi()
    down.getUploadSession.mockRejectedValueOnce(httpError(502, 'BAD_GATEWAY'))
    const { d, map } = deps(down, { [KEY]: 'old-token' })
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).rejects.toThrow()
    expect(map.get(KEY)).toBe('old-token')
  })

  it('마지막 조각 응답에 item 이 오면 complete 를 부르지 않고 그 항목을 돌려준다', async () => {
    const api = fakeApi({ itemOnLast: true })
    const { d, map } = deps(api)
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).resolves.toBe(item)
    expect(api.completeUploadSession).not.toHaveBeenCalled()
    expect(map.size).toBe(0)
  })

  it('0바이트 파일은 세션 없이 빈 파일 만들기로 보낸다', async () => {
    const api = fakeApi()
    await expect(uploadM365File(ROOT, makeFile(0), 'REPLACE', {}, deps(api).d)).resolves.toBe(item)
    expect(api.createEmptyFile).toHaveBeenCalledWith('d1', { accountId: 7, itemId: 'F1', fileName: 'a.bin', conflict: 'REPLACE' }, undefined)
    expect(api.startUploadSession).not.toHaveBeenCalled()
  })

  it('취소하면 서버 세션을 DELETE 하고(실패는 무시) 취소 오류를 던진다', async () => {
    const api = fakeApi()
    const controller = new AbortController()
    api.putUploadChunk.mockImplementationOnce(async () => {
      controller.abort()
      throw new CanceledError()
    })
    api.cancelUploadSession.mockRejectedValueOnce(new Error('삭제 실패'))
    const { d, map } = deps(api)
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', { signal: controller.signal }, d)).rejects.toBeInstanceOf(CanceledError)
    expect(api.cancelUploadSession).toHaveBeenCalledWith('new-token')
    expect(map.size).toBe(0)
  })

  it('SHAREPOINT_ 오류는 다시 보내지 않고 키를 지운다', async () => {
    const api = fakeApi()
    const conflict = httpError(409, 'SHAREPOINT_NAME_CONFLICT')
    api.completeUploadSession.mockRejectedValueOnce(conflict)
    const { d, map } = deps(api)
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).rejects.toBe(conflict)
    expect(api.completeUploadSession).toHaveBeenCalledTimes(1)
    expect(map.size).toBe(0)
  })

  it.each([
    [423, 'SHAREPOINT_FILE_LOCKED'],
    [507, 'SHAREPOINT_QUOTA_EXCEEDED'],
  ])('확정이 %i %s 로 실패하면 자동 재시도 없이 세션을 남기고, 다시 시도하면 조각 없이 확정부터 잇는다', async (status, code) => {
    const api = fakeApi()
    const failure = httpError(status, code)
    api.completeUploadSession.mockRejectedValueOnce(failure)
    const { d, map } = deps(api)
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).rejects.toBe(failure)
    expect(api.completeUploadSession).toHaveBeenCalledTimes(1)
    expect(map.get(KEY)).toBe('new-token')

    const sent = api.puts.length
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).resolves.toBe(item)
    expect(api.puts).toHaveLength(sent)
    expect(api.startUploadSession).toHaveBeenCalledTimes(1)
    expect(map.size).toBe(0)
  })

  it('조각이 용량 부족으로 실패해도 다시 보내지 않고 세션을 남겨 받은 곳부터 잇는다', async () => {
    const api = fakeApi({ received: 4 })
    const full = httpError(507, 'SHAREPOINT_QUOTA_EXCEEDED')
    api.putUploadChunk.mockRejectedValueOnce(full)
    const { d, map } = deps(api, { [KEY]: 'old-token' })
    await expect(uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)).rejects.toBe(full)
    expect(api.putUploadChunk).toHaveBeenCalledTimes(1)
    expect(map.get(KEY)).toBe('old-token')
    await uploadM365File(ROOT, makeFile(), 'FAIL', {}, d)
    expect(api.puts[0]).toMatchObject({ token: 'old-token', offset: 4 })
  })

  it('처리 방법이 다르면 앞선 세션을 이어 쓰지 않는다', async () => {
    const api = fakeApi()
    const { d, map } = deps(api, { [KEY]: 'old-token' })
    await uploadM365File(ROOT, makeFile(), 'REPLACE', {}, d)
    expect(api.getUploadSession).not.toHaveBeenCalled()
    expect(api.startUploadSession).toHaveBeenCalledTimes(1)
    expect(map.get(KEY)).toBe('old-token')
  })
})
