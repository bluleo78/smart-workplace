// 다시 그리기 알림 자리(WP-2882) — 자식이 없는 Profiler 라 이것을 품은 컴포넌트가 다시 그려질 때만 알린다
// (안쪽 메뉴·배지가 제 상태로 다시 그려지는 것은 세지 않는다). 쓰는 쪽은 RENDER_PROBE_ENABLED 로 감싸 테스트에서만 그린다.
// 듣기는 lib/renderProbe 의 listenRenderProbe.
import { Profiler } from 'react'

import { onRenderProbe } from '@/lib/renderProbe'

/** 이 자리를 품은 컴포넌트가 다시 그려질 때 id 를 알린다. */
export function RenderProbe({ id }: { id: string }) {
  return (
    <Profiler id={id} onRender={onRenderProbe}>
      {null}
    </Profiler>
  )
}
