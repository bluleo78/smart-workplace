import { queryOptions } from '@tanstack/react-query'

import { driveApi } from '../../api/drive'
import type { DriveFolderPathSegment } from '../../types/drive'
import { driveKeys } from './driveKeys'

/** 폴더의 조상 경로 조회 — 드라이브 화면의 경로 줄과 이동·복사 창(usePickerPath)이 같은 캐시를 같은 규칙으로 쓰게 한 곳에 둔다. 폴더가 없으면(null) 부르지 않는다. */
export const folderPathQueryOptions = (folderId: number | null) =>
  queryOptions<DriveFolderPathSegment[]>({
    queryKey: driveKeys.folderPath(folderId),
    queryFn: () => driveApi.getFolderPath(folderId as number).then((r) => r.data),
    enabled: folderId != null,
    // 폴더를 떠나거나 창이 닫히면 버린다 — 다음에 열 때 옛 폴더 이름을 쓰지 않게.
    gcTime: 0,
    retry: false,
  })
