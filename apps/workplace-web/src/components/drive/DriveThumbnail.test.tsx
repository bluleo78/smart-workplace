// 드라이브 썸네일 — 서버가 「곧 만들어짐」(404 + Retry-After)이라고 할 때만 다시 물어, 새로 고침 없이 나타나는지 본다(WP-3262).
import { act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { renderScreen } from '@/test/renderScreen'

import { DriveThumbnail } from './DriveThumbnail'

const URL_14 = '/api/v1/drive/files/14/thumbnail'

describe('DriveThumbnail', () => {
  /** 요청마다 순서대로 답하고(마지막 답은 되풀이) 요청 수를 센다. Retry-After 는 테스트가 기다릴 수 있게 1초로 준다. */
  function open(...answers: Array<'pending' | 'none' | 'png' | 'down'>) {
    const seen = { count: 0 }
    const handler = http.get(URL_14, () => {
      const answer = answers[Math.min(seen.count, answers.length - 1)]
      seen.count++
      if (answer === 'png') return new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
      if (answer === 'down') return new HttpResponse(null, { status: 502 })
      return new HttpResponse(null, { status: 404, headers: answer === 'pending' ? { 'Retry-After': '1' } : {} })
    })
    const io = controlIntersection()
    const { container } = renderScreen(<DriveThumbnail fileId={14} category="IMAGE" />, { handlers: [handler] })
    // 화면에 들어온 것으로 알려야 조회가 시작된다.
    io.set(() => true)
    return { seen, image: () => container.querySelector('img') }
  }

  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))

  test('곧 만들어질 썸네일은 다시 물어 나타나고, 나타난 뒤에는 더 묻지 않는다', async () => {
    const { seen, image } = open('pending', 'pending', 'png')
    await waitFor(() => expect(seen.count).toBe(1))
    expect(image()).toBeNull()
    await waitFor(() => expect(image()).not.toBeNull())
    expect(seen.count).toBe(3)
    await wait(1500)
    expect(seen.count).toBe(3)
  })

  test('썸네일이 없는 파일은 다시 묻지 않는다', async () => {
    const { seen, image } = open('none')
    await waitFor(() => expect(seen.count).toBe(1))
    await wait(1500)
    expect(seen.count).toBe(1)
    expect(image()).toBeNull()
  })

  test('기다리는 중 서버가 잠깐 끊겨도 다시 묻기를 이어 간다', async () => {
    const { seen, image } = open('pending', 'down', 'png')
    await waitFor(() => expect(image()).not.toBeNull())
    expect(seen.count).toBe(3)
  })

  test('기다리다 포기된 썸네일은 거기서 묻기를 멈춘다', async () => {
    const { seen } = open('pending', 'none')
    await waitFor(() => expect(seen.count).toBe(2))
    await wait(1500)
    expect(seen.count).toBe(2)
  })
})
