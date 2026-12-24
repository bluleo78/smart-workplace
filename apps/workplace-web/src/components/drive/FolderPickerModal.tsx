import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderOpen, Info } from 'lucide-react'
import { useState } from 'react'

import { extractApiError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { pausedWithoutData, showsLoadError } from '@/lib/queryFailure'

import { driveApi } from '../../api/drive'
import { driveKeys } from '../../hooks/queries/driveKeys'
import { useDriveItems } from '../../hooks/queries/useDriveItems'
import {
  driveTransferNotice,
  isDriveSpaceReadOnly,
  type SaveTargetSpaces,
  spaceDisplayName,
} from '../../lib/driveSpaces'
import type { BulkSelection, DriveSpace, DriveSpaceType } from '../../types/drive'
import { DriveThumbnail } from './DriveThumbnail'
import { type FolderPickerSpaceGroup, type FolderPickerSubject, FolderPickerView } from './FolderPickerView'
import { useFolderPickerPath } from './useFolderPickerPath'

export type { FolderPickerSubject }

/** 저장 모드(WP-1526) props — 저장할 파일, 고를 수 있는 공간 후보, 처음 열 폴더 경로. */
export interface FolderPickerSaveProps {
  fileName: string
  mimeType: string
  spaces: SaveTargetSpaces
  initialTrail?: { id: number; name: string }[]
}

/** 이동·복사에서 다른 공간을 고를 때(WP-3318) — 후보 공간(transferTargetSpaces 결과)과 옮기거나 복사할 항목. */
export interface FolderPickerTransfer {
  spaces: DriveSpace[]
  items: BulkSelection
}

/** 이동·복사 창의 묶음 이름 — 적은 순서대로 보인다. */
const TRANSFER_GROUPS: [DriveSpaceType, string][] = [
  ['PERSONAL', '개인'],
  ['TEAM', '팀 스페이스'],
  ['CHANNEL', '채널'],
]

interface Props {
  /** 대상이 놓인 원본 공간 — transfer·save 가 있으면 처음 고른 공간이기도 하다. */
  spaceId: number
  /** 있으면 이동·복사에서 다른 공간을 고를 수 있다(WP-3318). 저장·파일 고르기 모드에서는 무시한다. */
  transfer?: FolderPickerTransfer
  /** 제목 아래에 보일 대상 — 저장 모드는 save 의 파일을 보이므로 무시한다. */
  subject?: FolderPickerSubject
  /** 확정 단추의 동작(WP-3315) — 생략하면 이동. 'move' 는 지금 위치(currentFolderId)를 고르면 꺼진다. */
  action?: 'move' | 'copy'
  /**
   * 이동·복사 창을 처음 열 폴더 경로 — 마운트할 때의 값을 쓴다. 단 pathStatus 를 주고 연 창은 pathStatus 가 없어질 때의 값을 한 번 더 쓴다.
   * 저장 모드는 save.initialTrail 을 쓴다.
   */
  initialTrail?: { id: number; name: string }[]
  /**
   * 처음 경로를 아직 모름(WP-3315) — 'loading' 은 받는 중, 'failed' 는 받지 못함. 생략하면 initialTrail 이 확정된 것.
   * 모르는 동안은 사용자가 위치를 직접 고르기 전까지 확정·새 폴더를 끈다(화면의 루트는 고른 위치가 아니다).
   */
  pathStatus?: 'loading' | 'failed'
  /** 확정한 요청을 처리하는 중(WP-3315) — 확정 단추를 초점은 둔 채 잠근다(aria-disabled, WP-3373). 닫기는 그대로 둔다. */
  submitting?: boolean
  /** 대상이 지금 놓인 폴더(null=루트) — 생략하면 위치 때문에 끄지 않는다. */
  currentFolderId?: number | null
  /** 이동·복사·파일 고르기 모드의 첫 경로 이름(지금 보는 공간 이름) — 호출부가 넘긴다. 없으면 「루트」. 저장 모드·transfer 는 spaces 에서 찾는다. */
  rootLabel?: string
  title: string
  /** 선택 모드: 'folder'(기본) = 폴더 탐색 후 대상 확정, 'file' = 파일 클릭으로 즉시 선택 */
  mode?: 'folder' | 'file'
  /**
   * 「새 폴더」 버튼을 보일지(WP-1527) — 생략하면 저장 모드(save)만 true, 이동·복사는 false(쓰기 권한을 호출부가 알려야 켠다).
   * 보기 전용·보관된 공간처럼 만들 수 없는 곳은 호출부가 false 로 넘긴다. mode='file' 에서는 값과 상관없이 숨긴다.
   */
  canCreateFolder?: boolean
  // 비활성화할 폴더들(이동·복사 중인 폴더 자신, 일괄 이동은 고른 폴더 전부) — 진입·선택 불가. 들어갈 수 없으니 하위 폴더도 고를 수 없다.
  disabledFolderIds?: readonly number[]
  /**
   * mode='folder' 일 때 확정 콜백 — spaceId 는 확정한 공간(저장 모드·transfer 는 창 안에서 바꿀 수 있다),
   * path 는 루트 → 대상 폴더까지의 폴더 이름(루트면 빈 배열). 저장 위치 안내에 쓴다(WP-1525).
   */
  onConfirm?: (targetId: number | null, spaceId: number, path: string[]) => void
  /**
   * 저장 모드(WP-1526) — 파일을 드라이브에 새로 저장할 위치를 고른다. spaces 는 호출부가 saveTargetSpaces 로 걸러 개인·팀으로 나눠 넘긴다.
   * spaceId 는 처음 공간이고 창 안에서 바꾼 공간은 내부 상태 — 확정 때 onConfirm 두 번째 인자로 알린다.
   * 저장 모드의 spaceId 는 초기값일 뿐 — 이후 prop 변경은 무시하므로 호출부는 창을 마운트/언마운트해 초기화한다.
   */
  save?: FolderPickerSaveProps
  /** mode='file' 일 때 파일 선택 콜백 */
  onPickFile?: (driveFileId: number, name: string) => void
  onClose: () => void
}

/** 공간 목록 → 공간 상자 선택지 묶음. */
function spaceGroup(label: string, spaces: DriveSpace[]): FolderPickerSpaceGroup {
  return { label, options: spaces.map((s) => ({ value: String(s.id), label: spaceDisplayName(s) })) }
}

/** 저장 후보는 개인·팀 두 묶음 — 채널은 후보에 없다. */
function saveGroups({ personal, team }: SaveTargetSpaces): FolderPickerSpaceGroup[] {
  return [spaceGroup('개인', personal), spaceGroup('팀 스페이스', team)]
}

/** 저장 모드 푸터의 저장될 위치 요약 — 「공간 › 폴더 › …」. */
function SaveLocationSummary({ names }: { names: string[] }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="folder-picker-location">
      <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {/* WP-2740: 말줄임으로 잘린 저장 위치 경로를 호버 title 로 전체 읽게 한다(WP-2736·2739 와 같은 방식). */}
      <span className="min-w-0 truncate" title={names.join(' › ')}>{names.join(' › ')}</span>
    </p>
  )
}

/**
 * 폴더 트리를 탐색해 이동/복사 대상 폴더(또는 루트)를 고르는 모달 — transfer 를 주면 다른 공간도 고른다(WP-3318). 이동·복사·저장·파일 고르기가 한 틀을 쓴다(WP-3315).
 * mode='file' 시 파일 행도 렌더하고 클릭 시 onPickFile 호출 (footer 확정 버튼 숨김).
 * shadcn Dialog로 래핑하여 Esc 닫기·오버레이 클릭 닫기·포커스 트랩을 Radix가 자동 처리.
 */
export function FolderPickerModal({
  spaceId,
  transfer: transferProp,
  subject,
  action,
  initialTrail,
  pathStatus,
  submitting,
  currentFolderId,
  rootLabel: rootLabelProp,
  title,
  mode = 'folder',
  canCreateFolder,
  disabledFolderIds = [],
  onConfirm,
  onPickFile,
  save,
  onClose,
}: Props) {
  // 저장 모드와 transfer(이동·복사)만 창 안에서 공간을 바꾸므로 내부 상태(처음 값은 spaceId) — 다른 모드는 spaceId prop 을 그대로 따른다(파생값).
  const transfer = !save && mode === 'folder' ? transferProp : undefined
  const [pickedSpaceId, setPickedSpaceId] = useState(spaceId)
  const activeSpaceId = save || transfer ? pickedSpaceId : spaceId
  // 원본이 아닌 공간을 고른 상태(WP-3318) — 원본 기준의 위치·폴더 제한은 적용하지 않고 안내를 보인다.
  const isOtherSpace = Boolean(transfer) && activeSpaceId !== spaceId
  const blockedFolderIds = isOtherSpace ? [] : disabledFolderIds
  const queryClient = useQueryClient()
  // 위치·새 폴더 입력 상태(WP-530·1527) — 저장 모드는 마지막에 저장한 폴더, 이동·복사는 지금 폴더 안에서 열 수 있게 initialTrail 로 시작한다.
  const picker = useFolderPickerPath<number>({
    initialTrail: save?.initialTrail ?? initialTrail ?? [],
    initiallySettled: pathStatus === undefined,
    create: async (parentId, name) => {
      const { data: folder } = await driveApi.createFolder(activeSpaceId, parentId, name)
      void queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(activeSpaceId) })
      return folder
    },
    describeError: (e) => extractApiError(e, '폴더를 만들지 못했습니다.'),
  })
  const { trail, current, settled, newBusy, setTrail, setSettled, resetToRoot, go } = picker
  // 늦게 온 처음 경로 — 사용자가 직접 고르기 전이면 그 자리로 옮긴다.
  if (!settled && pathStatus === undefined) {
    setSettled(true)
    setTrail(initialTrail ?? [])
  }
  // WP-63: 현재 탐색 폴더의 내용 — DrivePage 와 같은 ['drive','items',spaceId,folderId] 키로 캐시를 공유해
  // resource.changed 무효화 시 함께 갱신된다. 폴더·파일은 응답에서 그대로 분리해 쓴다(미로드 시 빈 목록).
  const itemsQuery = useDriveItems(activeSpaceId, current ?? undefined)
  const { data, isLoading, isError, error } = itemsQuery
  // 실패했거나(다시 부르는 동안 포함) 오프라인이라 첫 조회가 멈췄다 — 「없음」으로 보이면 폴더가 사라진 줄 안다(WP-3373).
  const loadFailed = showsLoadError(itemsQuery) || pausedWithoutData(itemsQuery)
  const folders = data?.folders ?? []
  const files = data?.files ?? []
  // 공간 이름·권한: 저장 모드와 transfer 는 넘겨받은 후보에서 고른 공간을 찾는다.
  const activeSpace = (save?.spaces.all ?? transfer?.spaces)?.find((s) => s.id === activeSpaceId)
  // 폴더 고르기 모드에서만, 호출부가 막지 않았을 때만 만들 수 있다.
  // canCreateFolder 는 원본 공간 기준이라 다른 공간에서는 그 공간의 쓰기 가능 여부를 본다(WP-3318).
  const canCreate =
    mode === 'folder' &&
    (isOtherSpace ? Boolean(activeSpace) && !isDriveSpaceReadOnly(activeSpace) : (canCreateFolder ?? Boolean(save)))

  // 다른 공간으로 옮기면 끊기는 공유 링크 수(WP-3318) — 복사는 원본 링크가 그대로라 묻지 않는다.
  // 사용자가 이 수를 보고 확정하므로 공간을 고를 때마다 새로 센다 — 요청 내용은 대상과 무관하지만 키에 대상 공간을 넣어야
  // 다른 공간끼리 바로 갈아탈 때도 다시 센다. staleTime 0 은 앱 기본 30초를 끄고, gcTime 0 은 더 보지 않는 결과를 버린다.
  const needsLinkCount = isOtherSpace && action !== 'copy'
  const fileIds = transfer?.items.fileIds ?? []
  const folderIds = transfer?.items.folderIds ?? []
  const linkCount = useQuery({
    queryKey: driveKeys.linkCount(spaceId, fileIds, folderIds, activeSpaceId),
    queryFn: () => driveApi.linkCount(spaceId, { fileIds, folderIds }),
    enabled: needsLinkCount,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // 오프라인에서도 멈춰 두지 않고 바로 보내 실패 안내로 끝낸다 — 멈추면 확정 단추가 계속 꺼진다.
    networkMode: 'always',
  })
  // 다시 세는 동안(isFetching)도 세는 중이다. 셀 필요가 없는 때(원본 공간·복사)는 확정을 막지 않게 needsLinkCount 와 함께 본다.
  const countingLinks = needsLinkCount && linkCount.isFetching
  const noticeLines =
    isOtherSpace && activeSpace
      ? driveTransferNotice({
          action: action ?? 'move',
          target: activeSpace,
          // 세는 동안은 처음 조회 전처럼 비운다 — 옛 수나 앞선 실패 안내를 지금 것처럼 보이지 않게.
          links: countingLinks ? undefined : linkCount.isError ? 'failed' : linkCount.data,
        })
      : []

  const hasNotice = noticeLines.length > 0

  // 확정 단추의 잠금은 둘로 나눈다. 처리 중(요청·링크 세기)은 방금 누른 초점을 지키게 aria-disabled 로,
  // 누를 수 없는 사유(위치 모름·새 폴더 요청·막힌 폴더·지금 위치)는 disabled 로 끈다(WP-3373).
  // 링크 수를 읽는 동안에도 잠근다 — 수를 보고 누르게(WP-3318).
  const confirmBusy = Boolean(submitting) || countingLinks
  // 이동은 고른 곳이 지금 위치(원본 공간의 지금 폴더)면 할 일이 없어 끈다 — 복사는 서버가 판단한다(같은 이름 거절).
  const confirmOff =
    !settled ||
    newBusy ||
    (current != null && blockedFolderIds.includes(current)) ||
    (!isOtherSpace && action !== 'copy' && current === currentFolderId)

  // 고른 다른 공간이 후보에서 빠지면(권한 회수·보관) 원본 공간의 처음 위치로 돌아간다(WP-3318) — 원본 이름을 보인 채
  // 다른 공간을 가리키지 않게. 루트가 아니라 처음 위치라 이동 단추는 꺼진 채다. 처음 경로는 위의 늦은 경로 처리가 되살린다.
  const spaceGone = isOtherSpace && !activeSpace
  if (!newBusy && spaceGone) {
    setPickedSpaceId(spaceId)
    setSettled(false)
    // 처음 경로가 아직 안 왔거나 실패한 때에도 빠진 공간의 폴더 이름·id 가 남지 않게 비운다.
    resetToRoot('고른 공간을 더는 쓸 수 없어 처음 위치로 돌아왔습니다')
  }
  // 저장 모드: 기억한 폴더가 지워졌거나 못 읽으면(조회 오류) 루트로 돌아간다 — 렌더 중 state 조정.
  // 이동·복사·파일 고르기: 404·403(들어간 폴더가 지워졌거나 볼 수 없음, WP-2576)일 때만 루트로, 그 밖의 오류는 예전처럼 경로를 유지한다.
  const gone = isError && isNotFoundOrForbiddenError(error)
  // 새 폴더를 만드는 중(newBusy)에는 건너뛴다 — 끝났을 때 옛 경로와 어긋나지 않게 요청이 끝난 뒤 다시 판단한다.
  // 공간이 빠진 렌더의 조회 오류는 위에서 처리한다.
  if (!newBusy && !spaceGone && trail.length > 0 && ((save && isError) || gone)) {
    resetToRoot(save ? undefined : '폴더가 지워졌거나 볼 수 없어 처음으로 돌아왔습니다')
  }

  // 공간 이름: 후보에서 찾으면 그 이름, 아니면 호출부가 넘긴 rootLabel(저장 모드 제외), 둘 다 없으면 「루트」.
  const spaceName = activeSpace ? spaceDisplayName(activeSpace) : ((save ? undefined : rootLabelProp) ?? '루트')
  const spaceGroups = save
    ? saveGroups(save.spaces)
    : transfer && TRANSFER_GROUPS.map(([type, label]) => spaceGroup(label, transfer.spaces.filter((s) => s.type === type)))
  const spaceBoxLabel = save ? '저장할 공간' : action === 'copy' ? '복사할 공간' : '옮길 공간'

  /** 공간을 바꾸면 경로를 비운다 — 새 공간 루트에서 시작. */
  const changeSpace = (value: string) => {
    // go 의 요청 중 가드보다 먼저 공간 state 를 바꾸므로 여기서도 막는다(아니면 요청 중에 공간만 바뀐다).
    if (newBusy) return
    setPickedSpaceId(Number(value))
    go([])
  }

  // 제목 아래 한 줄 — 저장 모드는 저장할 파일, 이동·복사는 호출부가 넘긴 대상.
  const shown: FolderPickerSubject | undefined = save ? { label: save.fileName, kind: 'file', mimeType: save.mimeType } : subject
  // 파일 고르기에서 폴더만 있어도 「파일 없음」은 보인다(모양은 FolderPickerView 가 보일 줄 수로 가른다).
  const listEmpty = mode === 'folder' ? folders.length === 0 : files.length === 0
  const emptyText = mode === 'file' ? '파일 없음' : '폴더 없음'

  return (
    <FolderPickerView
      title={title}
      subject={shown}
      picker={picker}
      spaceName={spaceName}
      spaceGroups={spaceGroups}
      spaceValue={String(activeSpaceId)}
      spaceLabel={spaceBoxLabel}
      onSpaceChange={changeSpace}
      canCreate={canCreate}
      pathNotice={
        !settled &&
        pathStatus && (
          <p
            role="status"
            className="text-xs text-muted-foreground"
            data-testid={pathStatus === 'failed' ? 'folder-picker-path-failed' : undefined}
          >
            {pathStatus === 'loading'
              ? '위치를 불러오는 중…'
              : '지금 폴더 위치를 불러오지 못했습니다. 공간 이름이나 폴더를 눌러 위치를 골라 주세요'}
          </p>
        )
      }
      folders={folders}
      disabledFolderIds={blockedFolderIds}
      // file 모드: 파일 행도 렌더. 클릭 시 onPickFile 즉시 호출
      files={
        mode === 'file'
          ? files.map((f) => ({
              key: f.id,
              name: f.name,
              icon: <DriveThumbnail fileId={f.fileId} category={f.category} mimeType={f.mimeType} name={f.name} />,
              testId: `file-picker-file-${f.id}`,
              onClick: () => onPickFile?.(f.id, f.name),
            }))
          : undefined
      }
      // WP-63: 첫 조회 중엔 빈 목록 문구를 숨긴다 — 폴더 이동 직후 거짓 "없음" 깜빡임 방지
      emptyText={!isLoading && !loadFailed && listEmpty ? emptyText : null}
      loadError={
        loadFailed && listEmpty
          ? {
              title: mode === 'file' ? '파일 목록을 불러오지 못했습니다' : '폴더 목록을 불러오지 못했습니다',
              queries: [itemsQuery],
              error,
            }
          : null
      }
      notice={
        // 다른 공간을 골랐을 때만 — 누가 보게 되는지와 끊기는 공유 링크(WP-3318).
        // 알림 영역은 내용보다 먼저 있어야 화면 읽기 도구가 첫 문구를 읽는다. 비었을 때는 sr-only 라 배치에 끼지 않는다.
        // 역할(status)은 달지 않는다 — 경로를 불러오는 알림과 status 가 둘이 된다.
        transfer && (
          <div
            aria-live="polite"
            aria-atomic="true"
            className={hasNotice ? 'flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground' : 'sr-only'}
            data-testid={hasNotice ? 'drive-transfer-notice' : undefined}
          >
            {hasNotice && (
              <>
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <div className="min-w-0 break-words">
                  {noticeLines.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              </>
            )}
          </div>
        )
      }
      footerStart={save && <SaveLocationSummary names={[spaceName, ...trail.map((t) => t.name)]} />}
      // folder 모드에서만 확정 버튼 표시
      confirm={
        mode === 'folder'
          ? {
              label: save ? '여기에 저장' : action === 'copy' ? '여기로 복사' : '여기로 이동',
              disabled: confirmOff,
              busy: confirmBusy,
              submitting: Boolean(submitting),
              focusCancelWhenOff: true,
              onClick: () => onConfirm?.(current, activeSpaceId, trail.map((s) => s.name)),
            }
          : undefined
      }
      onClose={onClose}
    />
  )
}
