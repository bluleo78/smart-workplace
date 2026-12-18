// Microsoft 365 드라이브 조회 훅(WP-2992).
import { useQuery } from '@tanstack/react-query'

import { m365DriveApi } from '@/api/m365Drive'

import { m365DriveKeys } from './m365DriveKeys'

/** 연결된 계정의 팀·사이트 라이브러리 — 사이드바가 늘 부르므로 5분은 새로 받지 않는다(연결·동의 뒤에는 무효화된다). */
export function useM365Libraries() {
  return useQuery({
    queryKey: m365DriveKeys.libraries(),
    queryFn: () => m365DriveApi.libraries(),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })
}

/** 폴더 목록 — 오류 코드로 안내를 가르는 4xx 라 재시도하지 않는다. */
export function useM365Children(driveId: string, itemId: string | null, accountId: number | null) {
  return useQuery({
    queryKey: m365DriveKeys.children(driveId, itemId, accountId),
    queryFn: () => m365DriveApi.children(driveId, itemId, accountId),
    retry: false,
    staleTime: 30_000,
  })
}

/** 항목 하나(파일 링크 이동·잘린 목록 뒤 파일 보기) — 재시도하지 않는다. enabled=false 면 부르지 않는다. */
export function useM365Item(driveId: string, itemId: string, accountId: number | null, enabled = true) {
  return useQuery({
    queryKey: m365DriveKeys.item(driveId, itemId, accountId),
    queryFn: () => m365DriveApi.item(driveId, itemId, accountId),
    enabled,
    retry: false,
    staleTime: 30_000,
  })
}
