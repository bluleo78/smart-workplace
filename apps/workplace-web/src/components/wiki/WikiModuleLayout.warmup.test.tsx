// 노트 모듈 레이아웃의 에디터 덥히기 예약(WP-2790) — 유휴 시간에 한 번 예약하고, 떠나면 취소하고, 없는 환경에서는 건너뛴다.
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import { wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleLayout } from './WikiModuleLayout'

mockViewport()

const handlers = [
  http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, type: 'PERSONAL', name: '내 위키', role: 'OWNER' })])),
  http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([])),
  http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
]
const renderLayout = () => renderMobileModule(<WikiModuleLayout />, [['/wiki/spaces/:spaceId', <></>]], { path: '/wiki/spaces/1', handlers })

afterEach(() => {
  delete (window as { requestIdleCallback?: unknown }).requestIdleCallback
  delete (window as { cancelIdleCallback?: unknown }).cancelIdleCallback
})

test('requestIdleCallback 이 있으면 한 번 예약하고 떠날 때 취소한다', () => {
  const ric = vi.fn(() => 7)
  const cic = vi.fn()
  Object.assign(window, { requestIdleCallback: ric, cancelIdleCallback: cic })
  const view = renderLayout()
  expect(ric).toHaveBeenCalledTimes(1)
  expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 4000 })
  view.unmount()
  expect(cic).toHaveBeenCalledWith(7)
})

test('requestIdleCallback 이 없는 환경에서는 오류 없이 건너뛴다', () => {
  const view = renderLayout()
  expect(() => view.unmount()).not.toThrow()
})
