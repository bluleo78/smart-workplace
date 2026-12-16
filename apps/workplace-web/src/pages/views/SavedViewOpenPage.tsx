// 저장 뷰 열기(/saved-views/:id, WP-2319) — 홈 위젯이 뷰 id 만 알아도 열 수 있게, 볼 수 있는 뷰 목록에서 찾아 실제 주소로 보낸다.
// 프로젝트 뷰/모든 이슈 뷰가 주소 모양이 달라(프로젝트 키 유무) 이 한 곳이 판단한다. 목록에 없으면(삭제·공유 해제) 안내한다.
import { useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { PageLoader } from '@/components/layout/PageLoader'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { useAccessibleSavedViews } from '@/hooks/queries/useSavedViews'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { showsLoadError } from '@/lib/queryFailure'
import { savedViewOpenPath } from '@/lib/savedViewPath'
import type { SavedViewLinkState } from '@/lib/savedViewQuery'

export default function SavedViewOpenPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const query = useAccessibleSavedViews()
  useDocumentTitle(['저장된 뷰'])

  // 목록에서 이 뷰를 찾는다 — 숫자가 아닌 id 는 없는 뷰로 본다.
  const view = query.data?.find((v) => String(v.id) === id)

  // 찾으면 replace 로 이동 — 뒤로 가기가 이 중계 화면에 다시 걸리지 않게.
  useEffect(() => {
    // 사이드바 고정 뷰 링크와 같은 state(WP-1022) — 도착 화면이 이 뷰를 선택된 것으로 표시한다.
    if (view) navigate(savedViewOpenPath(view), { replace: true, state: { savedViewId: view.id } satisfies SavedViewLinkState })
  }, [view, navigate])

  // 뷰를 찾았으면 이동 중이므로 목록 재조회 실패는 보이지 않는다 — 찾지 못했을 때만 오류를 보인다.
  if (!view && showsLoadError(query)) {
    return (
      <LoadErrorState
        title="뷰를 불러오지 못했습니다"
        queries={[query]}
        testId="saved-view-open-error"
      />
    )
  }
  if (!query.data || view) return <PageLoader />

  return (
    <div className="flex min-h-[60vh] flex-1 items-center justify-center p-6">
      <EmptyState
        title="뷰를 찾을 수 없음"
        description="삭제되었거나 더 이상 공유되지 않는 뷰입니다."
        action={
          <Button asChild className="mt-2">
            <Link to="/">홈으로</Link>
          </Button>
        }
      />
    </div>
  )
}
