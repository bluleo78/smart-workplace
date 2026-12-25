import { File, Folder, HardDrive } from 'lucide-react'
import { Link } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Skeleton } from '@/components/ui/skeleton'
import { useDriveItems } from '@/hooks/queries/useDriveItems'
import { useDriveSpaces } from '@/hooks/queries/useDriveSpaces'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { driveSpaceTypeLabel } from '@/lib/driveSpaces'
import { showsLoadError, useFailureKindWithoutData } from '@/lib/queryFailure'
import type { DriveSpace } from '@/types/drive'

import { WidgetError } from './WidgetError'
import { WidgetFrame } from './WidgetFrame'

/**
 * #460: 드라이브 위젯 — show_drive 지시를 받아 스페이스 목록 또는 폴더 내 파일/폴더 목록을 표시한다.
 * params.spaceId 미지정 → 스페이스 목록, 지정 → 해당 스페이스(선택적 folderId) 내 아이템 목록.
 * 클릭 시 /drive 로 딥링크.
 */
export default function DriveWidget({
  params,
  previewData,
}: {
  params?: Record<string, unknown>
  previewData?: DriveSpace[]
}) {
  const spaceId = typeof params?.spaceId === 'number' ? (params.spaceId as number) : undefined
  const folderId = typeof params?.folderId === 'number' ? (params.folderId as number) : undefined

  // 두 훅 항상 호출 — enabled 로 제어(React hooks 규칙 준수).
  const spaces = useDriveSpaces({ enabled: !previewData })
  const items = useDriveItems(spaceId, folderId)

  // 폴더가 지워졌거나 볼 수 없어 404·403 이면 다시 시도로 풀리지 않으므로 안내만 보인다(WP-2576).
  // 다시 부르는 동안 안내가 바뀌지 않게 훅으로 판정을 잇는다 — 훅이라 early return 앞에 둔다.
  const folderGone = useFailureKindWithoutData(items, `${spaceId ?? ''}:${folderId ?? ''}`, isNotFoundOrForbiddenError) === true

  // spaceId 존재 여부에 따라 사용할 쿼리 결과 선택.
  const isSpaceMode = spaceId === undefined
  const active = isSpaceMode ? spaces : items

  // 지금 모드의 목록을 받은 적 없이 실패했거나 끊겼으면 빈 상태 대신 안내한다(WP-3565) — 훅이라 early return 앞에 둔다.
  const { errorProps } = useListUnavailable(
    active,
    isSpaceMode ? 'spaces' : `${spaceId}:${folderId ?? ''}`,
    '불러오지 못했습니다',
  )

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  // 미리보기 데이터로 그리는 공간 목록과, 다시 시도로 풀리지 않는 없는 폴더(folderGone)는 아래에서 따로 그린다.
  if (!(isSpaceMode && previewData) && !folderGone && (errorProps != null || showsLoadError(active))) {
    return (
      <WidgetFrame title="드라이브">
        <WidgetError
          message={errorProps?.title}
          paused={errorProps?.paused}
          muted={errorProps?.muted}
          onRetry={() => active.refetch()}
          retrying={active.isFetching}
          testId="drive-error"
        />
      </WidgetFrame>
    )
  }

  if (isSpaceMode) {
    // 스페이스 목록 모드.
    if (!previewData && spaces.isLoading) {
      return (
        <WidgetFrame title="드라이브">
          <Skeleton className="h-24 w-full" />
        </WidgetFrame>
      )
    }

    const spaceList = previewData ?? spaces.data ?? []
    return (
      <WidgetFrame title="드라이브">
        {spaceList.length > 0 ? (
          <ul className="divide-y" data-testid="drive-items">
            {spaceList.map((space) => (
              <li key={space.id}>
                {/* 드라이브 메인 페이지(/drive)로 딥링크. */}
                <Link
                  to="/drive"
                  aria-label={`드라이브 스페이스: ${space.name}`}
                  className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
                >
                  <HardDrive className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  {/* 말줄임으로 잘린 이름을 호버로 끝까지 읽게 title 을 단다(WP-2754). */}
                  <span className="flex-1 truncate font-medium" title={space.name}>{space.name}</span>
                  {/* 스페이스 유형 표식 — 영문 enum 대신 한국어(WP-522). */}
                  <span className="shrink-0 text-xs text-muted-foreground">{driveSpaceTypeLabel(space.type)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={HardDrive}
            title="드라이브가 없습니다"
            description="아직 접근 가능한 드라이브 스페이스가 없습니다."
            testId="drive-empty"
            variant="widget"
          />
        )}
      </WidgetFrame>
    )
  }

  // 아이템 목록 모드(spaceId 지정).
  if (folderGone) {
    return (
      <WidgetFrame title="드라이브">
        <p className="py-4 text-center text-sm text-muted-foreground" data-testid="drive-folder-gone">
          폴더를 찾을 수 없습니다
        </p>
      </WidgetFrame>
    )
  }
  if (items.isLoading) {
    return (
      <WidgetFrame title="드라이브">
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    )
  }

  const folders = items.data?.folders ?? []
  const files = items.data?.files ?? []
  const totalCount = folders.length + files.length

  return (
    <WidgetFrame title="드라이브">
      {totalCount > 0 ? (
        <ul className="divide-y" data-testid="drive-items">
          {/* 폴더 먼저 */}
          {folders.map((folder) => (
            <li key={`folder-${folder.id}`}>
              <Link
                to="/drive"
                aria-label={`폴더: ${folder.name}`}
                className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
              >
                <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {/* 잘린 폴더명 호버 title(WP-2754). */}
                <span className="flex-1 truncate font-medium" title={folder.name}>{folder.name}</span>
              </Link>
            </li>
          ))}
          {/* 파일 */}
          {files.map((file) => (
            <li key={`file-${file.id}`}>
              <Link
                to="/drive"
                aria-label={`파일: ${file.name}`}
                className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
              >
                <File className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {/* 잘린 파일명 호버 title(WP-2754). */}
                <span className="flex-1 truncate font-medium" title={file.name}>{file.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={HardDrive}
          title="파일이 없습니다"
          description="이 폴더에 표시할 파일이 없습니다."
          testId="drive-empty"
          variant="widget"
        />
      )}
    </WidgetFrame>
  )
}
