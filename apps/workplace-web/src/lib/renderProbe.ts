// 화면 일부의 다시 그리기를 세는 구멍(WP-2882) — 컴포넌트가 자기 안에 <RenderProbe id />(components/RenderProbe)를 두면
// 그 컴포넌트가 다시 그려질 때 여기 등록한 듣는 쪽에 id 가 간다. 데이터 훅을 vi.mock 하지 않고 화면 테스트에서 다시 그리기를 센다.
import type { ProfilerOnRenderCallback } from 'react'

/** 테스트(vitest, MODE=test)에서만 켠다 — 쓰는 쪽이 `{RENDER_PROBE_ENABLED && <RenderProbe />}` 로 두면 개발·운영 빌드에서는 자리 자체가 빠진다. */
export const RENDER_PROBE_ENABLED = import.meta.env.MODE === 'test'

const listeners = new Set<(id: string) => void>()

/** Profiler onRender — 듣는 쪽마다 Profiler id 를 넘긴다. */
export const onRenderProbe: ProfilerOnRenderCallback = (id) => {
  for (const fn of listeners) fn(id)
}

/** 다시 그리기를 듣는다. 돌려준 함수로 그만 듣는다. */
export function listenRenderProbe(fn: (id: string) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
