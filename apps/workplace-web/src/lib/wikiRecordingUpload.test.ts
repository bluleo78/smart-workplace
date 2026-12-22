// @vitest-environment jsdom
// 노트 회의 녹음 나눠 올리기(WP-3232) — 실제 wikiRecordingApi·axios 를 MSW 로 받아 조각·이어 올리기·409 맞추기·취소·신원 바뀜·모듈 저장소를 본다.
import { act, render } from '@testing-library/react'
import { CanceledError } from 'axios'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { createElement } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Recording } from '@/types/wikiRecording'

import { emitIdentityChange } from './auth/identityChange'
import {
  __resetRecordingUploadsForTest,
  cancelRecordingUpload,
  getRecordingUploads,
  recordingSessionKey,
  startRecordingUpload,
  useRecordingUploads,
} from './wikiRecordingUpload'

// 재시도 대기는 즉시 끝낸다 — 지수 대기(1·2·4·8·16초)를 실제로 기다리지 않게.
vi.mock('./abortableWait', () => ({
  sleep: async () => {},
  waitForOnline: async () => {},
}))

const PAGE = 7
const REC_ID = 31
const CHUNK = 4

/** 10바이트 소리 파일 — 조각 4바이트로 0·4·8 세 번에 나뉜다. */
function audioFile(name = 'meeting.m4a'): File {
  return new File([new Uint8Array(10)], name, { type: 'audio/mp4', lastModified: 1700000000000 })
}

const recording = { id: REC_ID, status: 'CONVERTING' } as Recording

/** 바깥에서 풀어 주는 약속 — 조각 요청을 붙잡아 두고 진행 중 상태를 본다. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

/**
 * 서버처럼 받은 바이트를 기억하는 가짜 녹음 API. puts 에 보낸 조각 offset 을, 그 밖의 호출 수를 calls 에 모은다.
 * hold(offset) 를 주면 그 offset 의 PUT 을 풀어 줄 때까지 붙잡는다.
 */
function fakeServer(opts: { received?: number; putHook?: (offset: number) => Promise<Response | undefined> | Response | undefined } = {}) {
  const state = { received: opts.received ?? 0, puts: [] as number[], starts: 0, statuses: 0, completes: 0, deletes: 0 }
  server.use(
    http.post('*/api/v1/wiki/pages/:pageId/recordings', async ({ request }) => {
      state.starts++
      expect(await request.json()).toEqual({ fileName: 'meeting.m4a', size: 10 })
      return HttpResponse.json({ id: REC_ID, chunkSize: CHUNK, receivedBytes: 0 }, { status: 201 })
    }),
    http.get('*/api/v1/wiki/recordings/:id/upload', () => {
      state.statuses++
      return HttpResponse.json({ id: REC_ID, chunkSize: CHUNK, receivedBytes: state.received, size: 10 })
    }),
    http.put('*/api/v1/wiki/recordings/:id/chunks', async ({ request }) => {
      const offset = Number(new URL(request.url).searchParams.get('offset'))
      state.puts.push(offset)
      const hooked = await opts.putHook?.(offset)
      if (hooked) return hooked
      if (offset !== state.received) {
        return HttpResponse.json(
          { status: 409, errors: { code: 'UPLOAD_OFFSET_MISMATCH', receivedBytes: String(state.received) } },
          { status: 409 },
        )
      }
      // 조각 길이는 서버 조각 크기와 파일 끝으로 정한다 — jsdom XHR 를 거친 Blob 본문은 길이를 믿을 수 없다(테스트 환경 한계).
      state.received = Math.min(offset + CHUNK, 10)
      return HttpResponse.json({ receivedBytes: state.received })
    }),
    http.post('*/api/v1/wiki/recordings/:id/complete', () => {
      state.completes++
      return HttpResponse.json(recording)
    }),
    http.delete('*/api/v1/wiki/recordings/:id', () => {
      state.deletes++
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return state
}

/** localStorage 에 남은 녹음 세션 키. */
function savedRecordingKeys(): string[] {
  return Object.keys(localStorage).filter((k) => k.startsWith('wiki-recording:'))
}

const server = setupServer()

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => localStorage.clear())
afterEach(() => {
  __resetRecordingUploadsForTest()
  server.resetHandlers()
})
afterAll(() => server.close())

describe('startRecordingUpload', () => {
  it('작은 파일도 나눠 올린다', async () => {
    const state = fakeServer()
    await expect(startRecordingUpload(PAGE, audioFile())).resolves.toEqual(recording)
    expect(state.starts).toBe(1)
    expect(state.puts).toEqual([0, 4, 8])
    expect(state.completes).toBe(1)
    expect(savedRecordingKeys()).toEqual([])
  })

  it('진행률을 페이지별로 알린다', async () => {
    const gate = deferred()
    const reached = deferred()
    fakeServer({
      putHook: async (offset) => {
        if (offset === 4) {
          reached.resolve()
          await gate.promise
        }
        return undefined
      },
    })
    const upload = startRecordingUpload(PAGE, audioFile())
    await reached.promise
    expect(getRecordingUploads()).toEqual([{ pageId: PAGE, recordingId: REC_ID, percent: 40 }])
    gate.resolve()
    await upload
    expect(getRecordingUploads()).toEqual([])
  })

  it('올리는 중 노트를 옮겨도 계속 올라간다', async () => {
    const gate = deferred()
    const reached = deferred()
    const state = fakeServer({
      putHook: async (offset) => {
        if (offset === 4) {
          reached.resolve()
          await gate.promise
        }
        return undefined
      },
    })
    /** 녹음 칸처럼 이 노트의 진행 항목 수를 그린다. */
    function Probe() {
      const uploads = useRecordingUploads(PAGE)
      return createElement('span', { 'data-testid': 'count' }, uploads.map((u) => u.percent).join(','))
    }
    const view = render(createElement(Probe))
    const upload = startRecordingUpload(PAGE, audioFile())
    await reached.promise
    expect(view.getByTestId('count').textContent).toBe('40')
    view.unmount()
    await act(async () => {
      gate.resolve()
      await upload
    })
    expect(state.puts).toEqual([0, 4, 8])
    expect(state.completes).toBe(1)
  })

  it('끊긴 뒤 같은 파일을 고르면 이어서 올린다', async () => {
    let broken = true
    const state = fakeServer({ putHook: (offset) => (broken && offset === 4 ? HttpResponse.error() : undefined) })
    // 첫 시도 — 두 번째 조각이 계속 끊겨 재시도를 다 쓰고 실패한다(세션 기억은 남는다).
    await expect(startRecordingUpload(PAGE, audioFile())).rejects.toThrow()
    expect(localStorage.getItem(recordingSessionKey(PAGE, audioFile()))).toBe(String(REC_ID))
    expect(getRecordingUploads()).toEqual([])

    broken = false
    state.puts.length = 0
    await expect(startRecordingUpload(PAGE, audioFile())).resolves.toEqual(recording)
    expect(state.starts).toBe(1)
    expect(state.statuses).toBe(1)
    expect(state.puts).toEqual([4, 8])
    expect(savedRecordingKeys()).toEqual([])
  })

  it('409 면 서버의 받은 크기로 맞춘다', async () => {
    let first = true
    const state = fakeServer({
      putHook: (offset) => {
        if (!first || offset !== 0) return undefined
        // 첫 두 조각이 서버엔 닿았는데 응답을 잃은 상황 — 서버는 이미 8바이트를 받았다.
        first = false
        state.received = 8
        return HttpResponse.json({ status: 409, errors: { code: 'UPLOAD_OFFSET_MISMATCH', receivedBytes: '8' } }, { status: 409 })
      },
    })
    await startRecordingUpload(PAGE, audioFile())
    expect(state.puts).toEqual([0, 8])
    expect(state.statuses).toBe(0)
    expect(state.completes).toBe(1)
  })

  it('취소하면 DELETE 한다', async () => {
    const reached = deferred()
    const state = fakeServer({
      putHook: async (offset) => {
        if (offset === 4) {
          reached.resolve()
          await new Promise(() => {})
        }
        return undefined
      },
    })
    const upload = startRecordingUpload(PAGE, audioFile())
    const settled = upload.catch((e: unknown) => e)
    await reached.promise
    expect(savedRecordingKeys()).toHaveLength(1)
    await cancelRecordingUpload(REC_ID)
    expect(await settled).toBeInstanceOf(CanceledError)
    expect(state.deletes).toBe(1)
    expect(state.completes).toBe(0)
    expect(getRecordingUploads()).toEqual([])
    expect(savedRecordingKeys()).toEqual([])
  })

  it('신원이 바뀌면 올리기를 끊고 비운다', async () => {
    const reached = deferred()
    const gate = deferred()
    const state = fakeServer({
      putHook: async (offset) => {
        if (offset === 4) {
          reached.resolve()
          await gate.promise
        }
        return undefined
      },
    })
    const settled = startRecordingUpload(PAGE, audioFile()).catch((e: unknown) => e)
    await reached.promise
    emitIdentityChange()
    expect(getRecordingUploads()).toEqual([])
    expect(savedRecordingKeys()).toEqual([])
    expect(await settled).toBeInstanceOf(CanceledError)
    gate.resolve()
    // 붙잡혔던 요청이 풀려도 다음 조각·완료가 나가지 않는다.
    await new Promise((r) => setTimeout(r, 20))
    expect(state.puts).toEqual([0, 4])
    expect(state.completes).toBe(0)
    expect(state.deletes).toBe(0)
    expect(getRecordingUploads()).toEqual([])
    expect(savedRecordingKeys()).toEqual([])
  })

  it('서버가 거절하면 항목을 치우고 던진다', async () => {
    server.use(
      http.post('*/api/v1/wiki/pages/:pageId/recordings', () =>
        HttpResponse.json({ status: 409, errors: { code: 'RECORDING_LIMIT' } }, { status: 409 }),
      ),
    )
    await expect(startRecordingUpload(PAGE, audioFile())).rejects.toMatchObject({ response: { status: 409 } })
    expect(getRecordingUploads()).toEqual([])
    expect(savedRecordingKeys()).toEqual([])
  })
})
