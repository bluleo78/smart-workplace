import { act } from '@testing-library/react'

import { sleep } from '@/lib/abortableWait'
import { afterNextPaint } from '@/lib/afterNextPaint'

/** 「자동 정렬」이 미뤄 둔 작업(화면 갱신 뒤 계산·반영)이 모두 끝날 때까지 기다린다(WP-3290). */
export async function flushAutoLayout() {
  await act(async () => {
    await afterNextPaint()
    await sleep(0)
    await sleep(0)
    await sleep(0)
  })
}
