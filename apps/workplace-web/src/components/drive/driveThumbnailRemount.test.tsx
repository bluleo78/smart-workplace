// @vitest-environment jsdom
// 드라이브 썸네일의 다시 붙기(WP-3278) — 창 렌더링에서 행이 떨어졌다 다시 붙어도 이미 받은 썸네일이 아이콘으로 깜빡이지 않아야 한다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createRoot } from 'react-dom/client'
import { expect, onTestFinished, test } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { server } from '@/test/msw/server'

import { DriveThumbnail } from './DriveThumbnail'

/** 썸네일 요청 수를 세는 핸들러를 건다. */
function countThumbnailRequests() {
  const requests = { count: 0 }
  server.use(
    http.get('/api/v1/drive/files/7/thumbnail', () => {
      requests.count++
      return new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } })
    }),
  )
  return requests
}

function thumbnail(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <DriveThumbnail fileId={7} category="IMAGE" />
    </QueryClientProvider>
  )
}

test('화면 근처에 오기 전에는 요청하지 않고, 받은 뒤 다시 붙으면 처음부터 아이콘 없이 이미지다', async () => {
  const intersection = controlIntersection()
  const requests = countThumbnailRequests()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = render(thumbnail(queryClient))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(requests.count).toBe(0)
  expect(first.container.querySelector('img')).toBeNull()

  intersection.set(() => true)
  await waitFor(() => expect(first.container.querySelector('img')).not.toBeNull())
  expect(requests.count).toBe(1)
  first.unmount()
  intersection.set(() => false)

  // 다시 붙는 행은 첫 커밋이 그대로 화면에 칠해질 수 있다 — act 로 효과를 몰아 비우지 않고, 첫 DOM 삽입 직후의 모습을 본다.
  const container = document.createElement('div')
  const root = createRoot(container)
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  onTestFinished(() => {
    root.unmount()
    env.IS_REACT_ACT_ENVIRONMENT = previous
  })
  const firstPaint = new Promise<boolean>((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect()
      resolve(container.querySelector('img') !== null)
    })
    observer.observe(container, { childList: true, subtree: true })
  })
  root.render(thumbnail(queryClient))
  expect(await firstPaint).toBe(true)
  expect(requests.count).toBe(1)
})
