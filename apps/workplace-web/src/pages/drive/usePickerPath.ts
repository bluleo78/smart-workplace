import { useQuery } from '@tanstack/react-query'

import { driveApi } from '../../api/drive'
import { driveKeys } from '../../hooks/queries/driveKeys'
import type { DriveFolderPathSegment } from '../../types/drive'

/** 이동·복사 창을 연 시점의 위치 — trail 은 그때 이미 알고 있던 조상 경로(모르면 빈 배열). */
export type PickerOrigin = { folderId: number | null; trail: DriveFolderPathSegment[] }

/**
 * 이동·복사 창에 넘길 처음 경로와 그 상태(WP-3315). 창을 열 때 하위 폴더의 경로를 몰랐으면(조회 전·실패·다른 폴더의 남은 행)
 * 창 몫으로 다시 받는다 — 페이지의 경로는 뒤로 가기를 하면 버려지므로 쓰지 않는다. 그러지 않으면 창이 루트에서 열려 「여기로 복사」가 루트에 복사한다.
 */
export function usePickerPath(origin: PickerOrigin | null) {
  // 따로 받아야 하는 폴더 — 루트이거나 경로를 이미 알면 null.
  const missing = origin != null && origin.folderId != null && origin.trail.length === 0 ? origin.folderId : null
  const query = useQuery({
    queryKey: driveKeys.folderPath(missing),
    queryFn: () => driveApi.getFolderPath(missing as number).then((r) => r.data),
    enabled: missing != null,
    // 창이 닫히면 버린다 — 다음에 열 때 옛 폴더 이름을 쓰지 않게.
    gcTime: 0,
    retry: false,
  })
  if (missing == null) return { initialTrail: origin?.trail, pathStatus: undefined }
  // 경로 끝이 그 폴더가 아니면(빈 응답 등) 받지 못한 것으로 본다.
  if (query.data?.at(-1)?.id === missing) return { initialTrail: query.data, pathStatus: undefined }
  return { initialTrail: undefined, pathStatus: query.isPending ? ('loading' as const) : ('failed' as const) }
}
