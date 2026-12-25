// 목록의 끊김을 읽기 도구에 알리는 status(WP-3473·WP-3513) — 끊김 안내(LoadErrorState muted)는 alert 로 읽지 않아 이 노드가 읽는다.
import { LiveStatus } from '@/components/ui/live-status'
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'

/** 본문이 바뀌어도 남는 자리에 둔다. paused 는 목록이 받은 적 없이 멈춰 있는지 — 실제로 멈춘 동안만 읽는다. label 은 보이는 안내 문구가 다를 때 맞춘다. */
export function ListPausedStatus({ paused, label = LIST_PAUSED_LABEL }: { paused: boolean; label?: string }) {
  // 문구를 담은 채 붙은 live region 은 읽지 않는 리더가 많다 — 끊긴 채 처음 열어도 읽히게 붙은 뒤에 채운다.
  const mounted = useMountAfterPaint(true)
  return <LiveStatus>{mounted && paused ? label : ''}</LiveStatus>
}
