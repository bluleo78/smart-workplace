// Microsoft 365 드라이브 조회의 실패·로딩 분기(WP-2992) — 라이브러리 화면과 파일 링크 이동 화면이 같은 모양을 쓴다.
import type { UseQueryResult } from '@tanstack/react-query'

import { LoadErrorState } from '@/components/LoadErrorState'
import { m365ErrorKind } from '@/lib/m365Drive'
import { failedWithoutData } from '@/lib/queryFailure'

import { M365Notice } from './M365Notice'

/**
 * 조회가 데이터 없이 실패했거나 아직 오는 중일 때 그릴 안내를 돌려준다 — 그릴 게 없으면(데이터가 있으면) null.
 * 실패를 먼저 본다: 다시 시도하면 status 가 pending 으로 돌아가 안내·초점을 잃는다(WP-881·WP-1788, lib/queryFailure).
 * 오류 코드가 정해진 것이면 M365Notice, 그 밖이면 다시 시도가 있는 LoadErrorState.
 */
export function M365QueryState({ query }: { query: UseQueryResult<unknown> }) {
  if (failedWithoutData(query)) {
    const kind = m365ErrorKind(query.error)
    return kind === 'other' ? (
      <LoadErrorState title="SharePoint 목록을 불러오지 못했습니다" queries={[query]} testId="drive-m365-error" />
    ) : (
      <M365Notice kind={kind} testId={`drive-m365-notice-${kind}`} />
    )
  }
  return <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">불러오는 중…</div>
}
