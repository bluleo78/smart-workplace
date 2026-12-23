// 근거 주소 입구(WP-3234) — /wiki/recordings/:recordingId?t=초. 본문 밖(복사한 주소·새 탭)에서 근거 링크를 열었을 때 쓴다.
import { useQuery } from '@tanstack/react-query'
import { FileQuestion } from 'lucide-react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { parseId } from '@/lib/historyParam'
import { recordingAtMs } from '@/lib/wikiRecordingLinks'

import { wikiRecordingApi } from '../../api/wikiRecording'
import { WikiPageSkeleton } from '../../components/wiki/WikiPageSkeleton'
import { wikiKeys } from '../../hooks/queries/wikiKeys'

/**
 * 근거 링크는 녹음 id 와 시각만 알고 노트는 모르므로, 서버(GET /wiki/recordings/{id})에 녹음이 놓인 노트를 물어 그 주소로 바꿔 연다.
 * 녹음과 자리는 ?recording=&t= 로 넘기고 편집기(WikiEditor)가 한 번 읽어 녹음 칸을 연다.
 */
export function WikiRecordingOpenPage() {
  const navigate = useNavigate()
  const recordingId = parseId(useParams().recordingId ?? null)
  const [params] = useSearchParams()
  const location = useQuery({
    queryKey: wikiKeys.recordingLocation(recordingId ?? 0),
    queryFn: () => wikiRecordingApi.locate(recordingId as number).then((r) => r.data),
    enabled: recordingId != null,
    retry: false,
    // 열 때마다 지금 상태로 판정한다(그사이 지워지거나 권한이 바뀔 수 있다).
    gcTime: 0,
  })

  // 지워진 녹음(404)·권한 없음(403)은 다시 해도 열리지 않는다. 그 밖의 일시적 실패(5xx·네트워크)는 「열 수 없습니다」가 아니라 다시 시도.
  if (recordingId != null && location.isError && !isNotFoundOrForbiddenError(location.error)) {
    return (
      <div data-testid="wiki-recording-load-error" className="flex flex-1 flex-col">
        <ResourceErrorState
          icon={FileQuestion}
          title="녹음을 불러오지 못했습니다"
          description="잠시 후 다시 시도해 주세요."
          actionLabel="다시 시도"
          onAction={() => void location.refetch()}
        />
      </div>
    )
  }
  if (recordingId == null || location.isError) {
    return (
      <div data-testid="wiki-recording-unavailable" className="flex flex-1 flex-col">
        <ResourceErrorState
          icon={FileQuestion}
          title="녹음을 열 수 없습니다"
          description="녹음이 지워졌거나 볼 수 있는 권한이 없습니다."
          actionLabel="노트로 가기"
          onAction={() => navigate('/wiki')}
        />
      </div>
    )
  }
  if (!location.data) return <WikiPageSkeleton testId="wiki-recording-skeleton" />
  const { spaceId, pageId } = location.data
  const seconds = recordingAtMs(params.get('t')) / 1000
  return <Navigate to={`/wiki/spaces/${spaceId}/pages/${pageId}?recording=${recordingId}&t=${seconds}`} replace />
}
