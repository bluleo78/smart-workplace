// 결재 문서를 열 수 없을 때(WP-3194) — 볼 수 없음(403)·없음(404, 숫자가 아닌 주소)·불러오기 실패. 문서 화면과 고치기 화면이 함께 쓴다.
import type { UseQueryResult } from '@tanstack/react-query'
import { FileQuestion, Lock } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { apiErrorStatus } from '@/lib/api-error'
import type { ApprovalDocument } from '@/types/approval'

interface Props {
  /** 주소의 문서 번호 — null 이면 요청 없이 없는 문서. */
  id: number | null
  query: UseQueryResult<ApprovalDocument>
  /** 「결재함으로」가 갈 곳. */
  backPath: string
}

export function ApprovalDocumentError({ id, query, backPath }: Props) {
  const navigate = useNavigate()
  const status = id == null ? 404 : apiErrorStatus(query.error)
  if (status === 403 || status === 404) {
    const forbidden = status === 403
    return (
      <ResourceErrorState
        icon={forbidden ? Lock : FileQuestion}
        title={forbidden ? '볼 수 없는 결재 문서입니다' : '없는 결재 문서입니다'}
        description={forbidden ? '이 문서의 기안자·결재자·참조자가 아닙니다.' : '삭제되었거나 주소가 잘못되었습니다.'}
        actionLabel="결재함으로"
        onAction={() => navigate(backPath)}
        titleAs="h1"
      />
    )
  }
  return <LoadErrorState title="결재 문서를 불러오지 못했습니다" queries={[query]} error={query.error} testId="approval-document-error" />
}
