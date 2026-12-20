// 「권한 없음」 안내(WP-3108) — 설정 관리 화면 주소로 들어왔지만 그 화면을 열 권한이 없을 때 AdminRoute 가 보인다.
// 홈으로 조용히 돌려보내면 사용자는 왜 못 들어갔는지 알 수 없어, 무엇이 필요한지와 돌아갈 곳(설정)을 알려 준다.
// 구조는 불러오기 실패 안내(ResourceErrorState)와 같다 — 아이콘·제목·설명·액션, 시맨틱 색 토큰만.
import { ShieldAlert } from 'lucide-react'
import { Link } from 'react-router-dom'

import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext'
import { Button } from '@/components/ui/button'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { ADMIN_ONLY_LABEL } from '@/lib/adminAccess'

/**
 * @param requiredLabel 화면을 열려면 필요한 것 — `requiredPermissionLabel()` 결과를 그대로 넘긴다.
 */
export function PermissionDenied({ requiredLabel }: { requiredLabel: string }) {
  // 화면 대표 제목을 h1 로 두므로 모바일 머리띠의 제목 중복을 막는다(ResourceErrorState 의 titleAs='h1' 과 같다).
  useRegisterMobilePageHeading(true)
  useDocumentTitle(['권한 없음'])
  return (
    <div className="flex min-h-[60vh] flex-1 flex-col items-center justify-center gap-4 p-6 text-center" data-testid="permission-denied">
      <ShieldAlert className="h-12 w-12 text-muted-foreground" aria-hidden="true" />
      <div role="alert" className="space-y-2">
        <h1 className="text-lg font-semibold">권한 없음</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          {requiredLabel === ADMIN_ONLY_LABEL ? requiredLabel : `필요한 권한: ${requiredLabel}`}
        </p>
      </div>
      <Button asChild variant="outline">
        <Link to="/settings">설정으로</Link>
      </Button>
    </div>
  )
}
