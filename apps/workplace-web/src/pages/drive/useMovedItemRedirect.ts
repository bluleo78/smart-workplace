// 다른 곳으로 옮긴 파일·폴더의 옛 주소를 지금 위치로 바꾼다(WP-3317).
// 옛 주소는 폴더 링크 카드·앱 링크 칩·북마크에 남는다 — 화면이 항목을 못 찾았을 때만 서버에 지금 위치를 묻는다.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { driveApi } from '@/api/drive'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { isTransientRequestError } from '@/lib/api-error'
import { driveFolderPath } from '@/lib/appUrl'
import { toSearch } from '@/lib/historyParam'
import { useFailureKindWithoutData } from '@/lib/queryFailure'

/**
 * - idle: 묻지 않는다(찾았거나, 주소가 항목을 가리키지 않거나, 대상 화면이 아니다)
 * - pending: 묻는 중(또는 same 뒤 목록을 다시 부르는 중) · redirecting: 새 주소로 옮기는 중
 * - same: 서버가 아는 위치가 지금 주소다 · notFound: 지금 위치도 없다(없음·휴지통·권한 없음)
 * - error: 5xx·네트워크 실패 — 없다고 단정하지 않는다
 */
export type MovedItemStatus = 'idle' | 'pending' | 'redirecting' | 'same' | 'notFound' | 'error'

/** 주소의 폴더 id 가 서버에 물을 수 있는 값인가(`folderId=abc` 는 NaN). */
const isId = (id: number | null): id is number => id != null && Number.isSafeInteger(id) && id > 0

/**
 * @param enabled 화면이 항목을 못 찾았고 조회할 화면인가(휴지통·임베드 제외는 호출부가 판정)
 * @param fileId 주소의 ?preview — 있으면 파일 기준으로 묻는다(파일만 옮기면 folderId 가 낡는다)
 * @param containerGone 공간·폴더 자체가 안 보인다 — 파일이 없을 때 폴더 기준으로 한 번 더 묻는다
 * @param targetKey 지금 주소(공간·폴더·파일)의 식별자
 * @param recheck same 일 때 「없음」을 알리기 전에 주소마다 한 번 부르는 재조회
 */
export function useMovedItemRedirect({
  enabled,
  spaceId,
  folderId,
  fileId,
  containerGone,
  targetKey,
  recheck: refetch,
}: {
  enabled: boolean
  spaceId: number
  folderId: number | null
  fileId: number | null
  containerGone: boolean
  targetKey: string
  recheck: () => Promise<unknown>
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const from = `${spaceId}:${folderId ?? ''}`
  const active = enabled && (fileId != null || isId(folderId))

  const file = useLocate('file', fileId, from, `${from}:${fileId}`, active && fileId != null)
  const byFolder =
    isId(folderId) && (fileId == null || (containerGone && file.failure === false && !file.query.isFetching))
  const folder = useLocate('folder', folderId, from, from, active && byFolder)

  const { query, failure } = byFolder ? folder : file

  let status: MovedItemStatus = 'idle'
  let target: string | null = null
  if (active) {
    if (failure === true) status = 'error'
    else if (query.isFetching || query.isPending) status = 'pending'
    else if (failure === false || !query.data) status = 'notFound'
    else {
      const nextFolderId = query.data.folderId ?? null
      if (query.data.spaceId === spaceId && nextFolderId === folderId) status = 'same'
      else {
        status = 'redirecting'
        // preview·highlight 같은 나머지 파라미터는 두고 폴더만 바꾼다.
        const params = new URLSearchParams(location.search)
        if (nextFolderId == null) params.delete('folderId')
        else params.set('folderId', String(nextFolderId))
        target = driveFolderPath(query.data.spaceId, null) + toSearch(params)
      }
    }
  }

  // 옛 주소는 뒤로 가기에 남기지 않는다(replace). state 는 미리보기 열림 표식이라 잇는다.
  useEffect(() => {
    if (target) void navigate(target + location.hash, { replace: true, state: location.state })
  }, [target, location.hash, location.state, navigate])

  // 지금 위치가 이 주소(same)인데 못 찾았으면 목록이 낡았거나 조회에 실패한 것이라, 「없음」을 알리기 전에 목록을 한 번만 다시 부른다.
  // 상태는 주소가 바뀔 때만 비운다 — 다시 부르는 동안 위치 조회가 꺼졌다 켜져도 또 부르지 않게.
  const [rechecked, setRechecked] = useState<{ target: string; done: boolean } | null>(null)
  if (rechecked && rechecked.target !== targetKey) setRechecked(null)
  if (status === 'same' && rechecked?.target !== targetKey) setRechecked({ target: targetKey, done: false })
  const pendingRecheck = rechecked && !rechecked.done ? rechecked.target : null
  // 호출부의 재조회 함수는 렌더마다 새로 만들어져 최신 것을 ref 로 잡는다 — 효과는 대상이 바뀔 때만 돈다.
  const refetchRef = useRef(refetch)
  useEffect(() => {
    refetchRef.current = refetch
  })
  useEffect(() => {
    if (pendingRecheck == null) return
    void refetchRef.current().finally(() =>
      setRechecked((r) => (r?.target === pendingRecheck ? { target: pendingRecheck, done: true } : r)),
    )
  }, [pendingRecheck])
  if (status === 'same' && !(rechecked?.target === targetKey && rechecked.done)) status = 'pending'

  return { status, query }
}

/** 파일·폴더의 지금 위치 조회. failure 는 데이터 없는 실패의 종류(참 = 일시 실패)다. */
function useLocate(kind: 'file' | 'folder', id: number | null, from: string, failureKey: string, enabled: boolean) {
  // 위치는 언제든 바뀔 수 있어 받은 답을 캐시에서 다시 쓰지 않는다.
  const query = useQuery({
    queryKey: driveKeys.location(kind, id, from),
    queryFn: () => (kind === 'file' ? driveApi.locateFile : driveApi.locateFolder)(id as number).then((r) => r.data),
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnReconnect: false,
  })
  // 실패 종류는 다시 부르는 중에도 잇는다 — 「다시 시도」를 누르는 순간 안내가 사라지지 않게.
  const failure = useFailureKindWithoutData(query, failureKey, isTransientRequestError)
  return { query, failure }
}
