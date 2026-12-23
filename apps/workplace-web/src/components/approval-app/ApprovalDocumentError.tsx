// 결재 문서를 열 수 없을 때(WP-3194) — 결재를 쓸 권한 없음(403)·찾을 수 없음(404, 숫자가 아닌 주소)·불러오기 실패. 문서 화면과 고치기 화면이 함께 쓴다.
import type { UseQueryResult } from '@tanstack/react-query'
import { FileQuestion, Lock } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { apiErrorStatus } from '@/lib/api-error'
import type { ApprovalDocument } from '@/types/approval'

interface Props {
  /** 주소의 문서 번호 — null 이면 요청 없이 잘못된 주소 안내. */
  id: number | null
  query: UseQueryResult<ApprovalDocument>
  /** 「결재함으로」가 갈 곳. */
  backPath: string
}

export function ApprovalDocumentError({ id, query, backPath }: Props) {
  const navigate = useNavigate()
  const status = apiErrorStatus(query.error)
  // 403 은 결재 자체를 쓸 권한(approval:use)이 없는 역할일 때만 온다. 결재를 쓸 수 없으면 결재함도 열리지 않으니 열 수 있는 홈으로 보낸다.
  if (status === 403) {
    return (
      <ResourceErrorState
        icon={Lock}
        title="결재를 쓸 권한이 없습니다"
        description="결재를 쓰려면 관리자에게 문의해 주세요."
        actionLabel="홈으로"
        onAction={() => navigate('/')}
        titleAs="h1"
      />
    )
  }
  // 서버는 볼 수 없는 문서도 404 로 답한다 — 문서가 있는지 밝히지 않게 두 경우를 함께 말한다(WP-3195).
  if (id == null || status === 404) {
    return (
      <ResourceErrorState
        icon={FileQuestion}
        title="결재 문서를 찾을 수 없습니다"
        description={id == null ? '주소가 잘못되었습니다. 주소를 다시 확인해 주세요.' : '삭제되었거나 볼 권한이 없는 문서입니다.'}
        actionLabel="결재함으로"
        onAction={() => navigate(backPath)}
        titleAs="h1"
      />
    )
  }
  return <LoadErrorState title="결재 문서를 불러오지 못했습니다" queries={[query]} error={query.error} testId="approval-document-error" />
}
