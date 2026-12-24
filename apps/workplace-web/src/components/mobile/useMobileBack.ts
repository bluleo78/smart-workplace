// 모바일 뒤로가기 동작 — 히스토리가 있으면 한 단계 뒤로, 없으면(딥링크) 모듈 루트로 교체 이동해 앱 밖으로 나가지 않게 한다.
// 「한 단계 뒤로」는 상위 창 기록 기준이다(goInAppHistory, WP-3454) — iframe 안 `#` 이동이 쌓은 칸은 건너뛴다.
// 뒤로가기 바(MobileBackBar)·병합 상세 헤더(MobileDetailBar)가 같은 규칙을 공유하도록 한곳에 둔다.
import { useLocation, useNavigate } from 'react-router-dom'

import { currentHistoryIdx, goInAppHistory } from '@/lib/historyParam'
import { parentPath, resolveBackTarget } from '@/lib/mobile/routes'

/**
 * fallback: 돌아갈 기록이 없을 때(딥링크) 모듈 루트 대신 갈 경로상 한 단계 위 주소.
 * 같은 경로 안에서 쿼리로 위치가 갈리는 화면(연락처 조직도 ?group=…)은 모듈 루트로 가면 상위가 아닌 첫 화면이 되므로 넘긴다(WP-977, §B-1).
 */
export function useMobileBack(fallback?: string) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return () => {
    // 상위 화면으로 교체 이동 — 기록이 없을 때와, 기록이 있다는데도 되돌아가지 못할 때 같은 곳으로 간다.
    const goUp = () => navigate(fallback ?? parentPath(pathname, search), { replace: true })
    if (resolveBackTarget(pathname, currentHistoryIdx(), search) === -1) goInAppHistory(-1, navigate, goUp)
    else goUp()
  }
}
