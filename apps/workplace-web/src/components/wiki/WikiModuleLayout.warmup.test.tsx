// 노트 모듈 레이아웃의 에디터 덥히기 예약(WP-2790) — 유휴 시간에 한 번 예약하고, 떠나면 취소하고, 없는 환경에서는 건너뛴다.
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

const warm = vi.hoisted(() => vi.fn())
vi.mock('./wikiEditorWarmup', () => ({ warmWikiEditor: warm }))

import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import { wikiSpace } from '../../../e2e/factories/wiki.factory'
import { markEditorWarm, resetEditorWarmForTest } from './wikiEditorWarmState'
import { WikiModuleLayout } from './WikiModuleLayout'

mockViewport()

const handlers = [
  http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, type: 'PERSONAL', name: '내 위키', role: 'OWNER' })])),
  http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([])),
  http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
]
const renderLayout = () => renderMobileModule(<WikiModuleLayout />, [['/wiki/spaces/:spaceId', <></>]], { path: '/wiki/spaces/1', handlers })

const idle = (ms: number) => ({ didTimeout: false, timeRemaining: () => ms }) as IdleDeadline

afterEach(() => {
  resetEditorWarmForTest()
  delete (window as { requestIdleCallback?: unknown }).requestIdleCallback
  delete (window as { cancelIdleCallback?: unknown }).cancelIdleCallback
})

test('requestIdleCallback 이 있으면 한 번 예약하고 떠날 때 취소한다', () => {
  const ric = vi.fn(() => 7)
  const cic = vi.fn()
  Object.assign(window, { requestIdleCallback: ric, cancelIdleCallback: cic })
  const view = renderLayout()
  expect(ric).toHaveBeenCalledTimes(1)
  // timeout 없이 한가할 때만 — 바빠도 강제로 도는 긴 작업을 만들지 않는다.
  expect(ric).toHaveBeenCalledWith(expect.any(Function))
  view.unmount()
  expect(cic).toHaveBeenCalledWith(7)
})

test('requestIdleCallback 이 없는 환경에서는 오류 없이 건너뛴다', () => {
  const view = renderLayout()
  expect(() => view.unmount()).not.toThrow()
})

test('예약 콜백이 불리면 덥히기를 한다', async () => {
  let cb: ((d: IdleDeadline) => void) | undefined
  Object.assign(window, { requestIdleCallback: (f: (d: IdleDeadline) => void) => ((cb = f), 1), cancelIdleCallback: vi.fn() })
  warm.mockClear()
  const view = renderLayout()
  cb?.(idle(50))
  await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(1))
  view.unmount()
})

test('콜백이 불린 뒤라도 import 가 끝나기 전에 화면을 떠나면 덥히지 않는다', async () => {
  let cb: ((d: IdleDeadline) => void) | undefined
  Object.assign(window, { requestIdleCallback: (f: (d: IdleDeadline) => void) => ((cb = f), 1), cancelIdleCallback: vi.fn() })
  warm.mockClear()
  const view = renderLayout()
  cb?.(idle(50))
  view.unmount()
  await new Promise((r) => setTimeout(r, 50))
  expect(warm).not.toHaveBeenCalled()
})

test('이미 데워졌으면(실제 에디터가 떠 있음 포함) 덥히지 않는다', async () => {
  let cb: ((d: IdleDeadline) => void) | undefined
  Object.assign(window, { requestIdleCallback: (f: (d: IdleDeadline) => void) => ((cb = f), 1), cancelIdleCallback: vi.fn() })
  warm.mockClear()
  const view = renderLayout()
  markEditorWarm()
  cb?.(idle(50))
  await new Promise((r) => setTimeout(r, 50))
  expect(warm).not.toHaveBeenCalled()
  view.unmount()
})

test('남은 한가한 시간이 모자라면 덥히지 않고 다음 한가한 때로 미룬다', async () => {
  const calls: Array<(d: IdleDeadline) => void> = []
  Object.assign(window, { requestIdleCallback: (f: (d: IdleDeadline) => void) => (calls.push(f), calls.length), cancelIdleCallback: vi.fn() })
  warm.mockClear()
  const view = renderLayout()
  expect(calls).toHaveLength(1)
  calls[0](idle(5))
  expect(calls).toHaveLength(2)
  await new Promise((r) => setTimeout(r, 30))
  expect(warm).not.toHaveBeenCalled()
  calls[1](idle(50))
  await vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(1))
  view.unmount()
})
