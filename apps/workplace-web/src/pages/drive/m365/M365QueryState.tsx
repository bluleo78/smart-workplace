// Microsoft 365 드라이브 조회의 실패·끊김·로딩 분기(WP-2992) — 라이브러리 화면과 파일 링크 이동 화면이 같은 모양을 쓴다.
import type { UseQueryResult } from '@tanstack/react-query'

import { ListPausedStatus } from '@/components/ListPausedStatus'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useListUnavailableKind } from '@/hooks/useListUnavailable'
import { m365ErrorKind } from '@/lib/m365Drive'

import { M365Notice } from './M365Notice'

/**
 * 조회가 데이터 없이 실패했거나 끊겼거나 아직 오는 중일 때 그릴 안내 — 데이터가 없을 때만 그린다.
 * 실패·끊김을 먼저 본다: 다시 시도하면 status 가 pending 으로 돌아가 안내·초점을 잃는다(WP-881·WP-1788, lib/queryFailure).
 * 끊김(WP-3565)과 그 밖의 실패는 다시 시도가 있는 LoadErrorState, 오류 코드가 정해진 것은 M365Notice.
 * scope 는 보고 있는 대상 — 바뀌면 앞 대상의 끊김·실패 종류를 잇지 않는다.
 * failedTitle 은 실패 안내의 제목 — 목록이 아니라 파일 하나를 부르는 곳은 파일이라고 알린다(WP-3565).
 */
export function M365QueryState({
  query,
  scope,
  failedTitle = '목록을 불러오지 못했습니다',
}: {
  query: UseQueryResult<unknown>
  scope: string
  failedTitle?: string
}) {
  const { paused, errorProps, kind: failureKind } = useListUnavailableKind(query, scope, failedTitle, m365ErrorKind)
  let body
  if (!errorProps) {
    body = <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">불러오는 중…</div>
  } else {
    const kind = failureKind ?? 'other'
    body =
      kind === 'other' ? (
        <LoadErrorState {...errorProps} testId="drive-m365-error" />
      ) : (
        <M365Notice kind={kind} testId={`drive-m365-notice-${kind}`} />
      )
  }
  return (
    <>
      {body}
      {/* 끊김 안내 읽기(WP-3565) — 다시 시도 뒤 초점을 옮길 기준(안내의 앞 형제)이 되지 않게 안내 뒤에 둔다. */}
      <ListPausedStatus paused={paused} />
    </>
  )
}
