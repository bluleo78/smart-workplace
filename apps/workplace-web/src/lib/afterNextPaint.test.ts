// 화면 갱신 뒤로 작업을 미루는 도우미의 순서를 확인한다(WP-3290).
import { afterEach, expect, it, vi } from 'vitest'

import { afterNextPaint } from './afterNextPaint'

afterEach(() => vi.unstubAllGlobals())

it('afterNextPaint 는 다음 프레임 전에는 끝나지 않는다', async () => {
  // 프레임을 잡아 두고 직접 돌린다
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  let resolved = false
  const done = afterNextPaint().then(() => { resolved = true })
  expect(resolved).toBe(false)
  // 타이머만 지나서는 끝나지 않는다 — 프레임을 기다려야 한다
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(resolved).toBe(false)
  frames.forEach((frame) => frame(0))
  await done
  expect(resolved).toBe(true)
})
