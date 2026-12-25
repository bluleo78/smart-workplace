// 메일 화면의 끊김을 읽기 도구에 알리는 status(WP-3473) — 본문의 목록과 사이드바의 계정 목록을 한 노드가 한 번만 읽는다.
import { LiveStatus } from '@/components/ui/live-status'
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { pausedWithoutData } from '@/lib/queryFailure'

import { useMailAccounts } from '../../hooks/queries/useMailAccounts'

/**
 * 메일 본문마다 하나씩, 내용이 바뀌어도 남는 자리에 둔다 — 사이드바의 끊김 안내는 읽지 않으므로(silent) 이 노드가 없으면 계정 목록의 끊김을 아무도 읽지 않는다.
 * paused 는 이 본문이 받는 목록(받은편지함은 연 메일 상세도)이 받은 적 없이 멈춰 있는지, 또는 재조회 실패 배너의 다시 시도가 멈춰 있는지(WP-3491)다. 실제로 멈춘 동안만 읽는다.
 */
export function MailPausedStatus({ paused = false }: { paused?: boolean }) {
  const accountsPaused = pausedWithoutData(useMailAccounts())
  // 문구를 담은 채 붙은 live region 은 읽지 않는 리더가 많다 — 끊긴 채 처음 열어도 읽히게 붙은 뒤에 채운다.
  const mounted = useMountAfterPaint(true)
  return <LiveStatus>{mounted && (paused || accountsPaused) ? LIST_PAUSED_LABEL : ''}</LiveStatus>
}
