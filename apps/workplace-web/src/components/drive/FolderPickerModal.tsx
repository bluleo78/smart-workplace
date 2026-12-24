import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Files, Folder, FolderOpen, FolderPlus, HardDrive, Info, Loader2 } from 'lucide-react'
import type { KeyboardEvent, ReactNode } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'

import { LoadErrorState } from '@/components/LoadErrorState'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { BUSY_PRIMARY_CLASS } from '@/lib/busyControl'
import { isImeComposing } from '@/lib/imeKey'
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
import { cn } from '../../lib/utils'
import type { BulkSelection, DriveSpace, DriveSpaceType } from '../../types/drive'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog'
import { DriveThumbnail } from './DriveThumbnail'
import { FileTypeIcon } from './FileTypeIcon'

/** 저장 모드(WP-1526) props — 저장할 파일, 고를 수 있는 공간 후보, 처음 열 폴더 경로. */
export interface FolderPickerSaveProps {
  fileName: string
  mimeType: string
  spaces: SaveTargetSpaces
  initialTrail?: { id: number; name: string }[]
}

/** 이동·복사의 대상(WP-3315) — 제목 아래 종류 아이콘 + 이름 한 줄. 여러 개면 kind='many' 와 「N개 항목」. */
export interface FolderPickerSubject {
  label: string
  kind: 'file' | 'folder' | 'many'
  mimeType?: string
}

/** 이동·복사에서 다른 공간을 고를 때(WP-3318) — 후보 공간(transferTargetSpaces 결과)과 옮기거나 복사할 항목. */
export interface FolderPickerTransfer {
  spaces: DriveSpace[]
  items: BulkSelection
}

/** 공간 상자의 선택지 묶음 하나. */
interface SpaceGroup {
  label: string
  spaces: DriveSpace[]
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

/**
 * 경로 막대의 공간 상자 — 아이콘 + 공간 이름 단계(rootLabel). 모든 모드가 같은 모양이고(WP-3315),
 * 저장 모드·이동·복사(WP-3318)에서 후보(groups 합계)가 둘 이상일 때만 ▾ 를 붙인다.
 * 값 글자는 옆 공간 이름 단추가 대신하므로 트리거는 ▾ 만 보이고 스크린리더에는 현재 공간 이름을 읽어 준다.
 */
function SpaceBox({
  groups = [],
  ariaLabel,
  activeSpaceId,
  rootLabel,
  onChange,
}: {
  groups?: SpaceGroup[]
  ariaLabel: string
  activeSpaceId: number
  rootLabel: ReactNode
  onChange: (value: string) => void
}) {
  return (
    <span className="flex min-w-0 items-stretch overflow-hidden rounded-md border">
      <span className="flex min-w-0 items-center gap-1.5 px-2 py-1">
        <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {rootLabel}
      </span>
      {groups.reduce((n, g) => n + g.spaces.length, 0) > 1 && (
        <Select value={String(activeSpaceId)} onValueChange={onChange}>
          <SelectTrigger
            className="h-auto w-auto shrink-0 rounded-none border-0 border-l px-1.5 py-1 shadow-none focus-visible:ring-inset data-[size=default]:h-auto"
            aria-label={ariaLabel}
            data-testid="folder-picker-space-select"
          >
            {/* 공간 이름은 왼쪽에 이미 보이므로 ▾ 안의 값은 화면 읽기 프로그램에만 읽힌다.
                SelectValue 에 직접 sr-only 를 주면 트리거의 값 칸 클래스(block truncate)가 display 를 덮어 보이게 되어 span 으로 감싼다. */}
            <span className="sr-only">
              <SelectValue />
            </span>
          </SelectTrigger>
          {/* 긴 공간 이름이 좁은 화면 밖으로 나가지 않게 폭을 막고 이름은 줄바꿈한다. */}
          <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
            {groups.map(
              (group) =>
                group.spaces.length > 0 && (
                  <SelectGroup key={group.label}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {group.spaces.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 break-all whitespace-normal">{spaceDisplayName(s)}</span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ),
            )}
          </SelectContent>
        </Select>
      )}
    </span>
  )
}

/** 저장 후보는 개인·팀 두 묶음 — 채널은 후보에 없다. */
function saveGroups({ personal, team }: SaveTargetSpaces): SpaceGroup[] {
  return [
    { label: '개인', spaces: personal },
    { label: '팀 스페이스', spaces: team },
  ]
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
  // 루트부터 지금 폴더까지 들어온 경로(이름 포함) — 경로 표시와 중간 단계로 돌아가기에 쓴다(WP-530).
  // 저장 모드는 마지막에 저장한 폴더, 이동·복사는 지금 폴더 안에서 열 수 있게 initialTrail 로 시작한다.
  const [trail, setTrail] = useState<{ id: number; name: string }[]>(save?.initialTrail ?? initialTrail ?? [])
  const current = trail.at(-1)?.id ?? null
  // 지금 위치가 정해졌는가 — 늦은 경로가 도착했거나 사용자가 직접 고르면 참. 한 번 참이면 늦은 경로로 옮기지 않는다.
  const [settled, setSettled] = useState(pathStatus === undefined)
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
  const listRef = useRef<HTMLUListElement>(null)
  const folders = data?.folders ?? []
  const files = data?.files ?? []
  const queryClient = useQueryClient()
  // 새 폴더 입력 줄 상태(WP-1527) — draft 가 null 이면 닫힘, 아니면 열려 있고 이름·서버 오류를 든다. newBusy 는 요청 중.
  const [draft, setDraft] = useState<{ name: string; error: string | null } | null>(null)
  const [newBusy, setNewBusy] = useState(false)
  // 폴더나 고른 공간이 없어져 위치를 되돌렸다는 안내(WP-2576·3318) — 사용자가 다른 폴더로 이동하면 사라진다.
  const [goneNotice, setGoneNotice] = useState<string | null>(null)
  const { handleEnter, onCompositionEnd } = useSingleLineEnter()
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
  const confirmBusy = submitting || countingLinks
  // 이동은 고른 곳이 지금 위치(원본 공간의 지금 폴더)면 할 일이 없어 끈다 — 복사는 서버가 판단한다(같은 이름 거절).
  const confirmOff =
    !settled ||
    newBusy ||
    (current != null && blockedFolderIds.includes(current)) ||
    (!isOtherSpace && action !== 'copy' && current === currentFolderId)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // 확정 단추의 초점을 「취소」로 옮기는 때 — 단추가 꺼지면 초점이 본문으로 빠지고, 고른 위치가 없어져 창이 되돌아오면
  // 이어 누른 Enter 가 고르지 않은 위치로 옮기거나 복사한다.
  // 브라우저는 단추가 꺼지는 순간 초점을 본문으로 빼서 이 효과가 돌 때는 이미 늦다 — React 는 그 blur 를 알리지 않으므로
  // 단추에 초점이 있었는지를 따로 기억해 가른다.
  const confirmFocused = useRef(false)
  useLayoutEffect(() => {
    if (!(confirmOff || goneNotice) || !confirmFocused.current) return
    confirmFocused.current = false
    const active = document.activeElement
    if (!active || active === document.body || active === confirmRef.current) cancelRef.current?.focus()
  }, [confirmOff, goneNotice])

  /** 입력 줄을 닫고 비운다 — Esc·위치가 바뀔 때. */
  const closeNew = () => setDraft(null)
  // 고른 다른 공간이 후보에서 빠지면(권한 회수·보관) 원본 공간의 처음 위치로 돌아간다(WP-3318) — 원본 이름을 보인 채
  // 다른 공간을 가리키지 않게. 루트가 아니라 처음 위치라 이동 단추는 꺼진 채다. 처음 경로는 위의 늦은 경로 처리가 되살린다.
  const spaceGone = isOtherSpace && !activeSpace
  if (!newBusy && spaceGone) {
    closeNew()
    setPickedSpaceId(spaceId)
    setSettled(false)
    // 처음 경로가 아직 안 왔거나 실패한 때에도 빠진 공간의 폴더 이름·id 가 남지 않게 비운다.
    setTrail([])
    setGoneNotice('고른 공간을 더는 쓸 수 없어 처음 위치로 돌아왔습니다')
  }
  // 저장 모드: 기억한 폴더가 지워졌거나 못 읽으면(조회 오류) 루트로 돌아간다 — 렌더 중 state 조정.
  // 이동·복사·파일 고르기: 404·403(들어간 폴더가 지워졌거나 볼 수 없음, WP-2576)일 때만 루트로, 그 밖의 오류는 예전처럼 경로를 유지한다.
  const gone = isError && isNotFoundOrForbiddenError(error)
  // 새 폴더를 만드는 중(newBusy)에는 건너뛴다 — 끝났을 때 옛 경로와 어긋나지 않게 요청이 끝난 뒤 다시 판단한다.
  // 공간이 빠진 렌더의 조회 오류는 위에서 처리한다.
  if (!newBusy && !spaceGone && trail.length > 0 && ((save && isError) || gone)) {
    closeNew()
    setTrail([])
    if (!save) setGoneNotice('폴더가 지워졌거나 볼 수 없어 처음으로 돌아왔습니다')
  }

  // 공간 이름: 후보에서 찾으면 그 이름, 아니면 호출부가 넘긴 rootLabel(저장 모드 제외), 둘 다 없으면 「루트」.
  const spaceName = activeSpace ? spaceDisplayName(activeSpace) : ((save ? undefined : rootLabelProp) ?? '루트')
  const spaceGroups = save
    ? saveGroups(save.spaces)
    : transfer && TRANSFER_GROUPS.map(([type, label]) => ({ label, spaces: transfer.spaces.filter((s) => s.type === type) }))
  const spaceBoxLabel = save ? '저장할 공간' : action === 'copy' ? '복사할 공간' : '옮길 공간'

  /**
   * 사용자가 경로를 바꾼다 — 열린 입력 줄은 이전 위치 기준이라 함께 닫는다. 사용자 이동은 모두 이 함수를 지난다(성공 이동은 submitNew 가 직접).
   * 만들기 요청 중에는 무시한다 — 끝났을 때 옛 경로에 새 폴더를 붙이거나 닫힌 입력 줄에 오류가 남는 것을 막는다.
   */
  const go = (next: { id: number; name: string }[]) => {
    if (newBusy) return
    closeNew()
    setGoneNotice(null)
    setSettled(true)
    setTrail(next)
  }

  /** 지금 위치에 폴더를 만들고 그 안으로 들어간다. 서버 오류(같은 이름 등)는 입력 줄 아래에 보이고 입력은 남긴다. */
  const submitNew = async () => {
    // 요청 중 중복은 요청하지 않는다(newBusy 로 Enter 연타 방지).
    if (newBusy || !draft) return
    const name = draft.name.trim()
    // 빈 이름은 요청하지 않고 DrivePage 새 폴더 대화상자와 같은 문구로 알린다.
    if (!name) {
      setDraft({ ...draft, error: '폴더 이름을 입력해 주세요.' })
      return
    }
    setNewBusy(true)
    try {
      const { data: folder } = await driveApi.createFolder(activeSpaceId, current, name)
      void queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(activeSpaceId) })
      // newBusy 가 아직 true 라 go 가 막으므로 직접 닫고 이동한다.
      closeNew()
      // 새 폴더로 들어가면 루트 복귀 안내(WP-2576)도 걷는다 — go 를 거치지 않는 이동이라 여기서 끈다.
      setGoneNotice(null)
      setTrail([...trail, { id: folder.id, name: folder.name }])
    } catch (e) {
      setDraft({ name, error: extractApiError(e, '폴더를 만들지 못했습니다.') })
    } finally {
      setNewBusy(false)
    }
  }
  /** Enter 로 만든다 — 한글 조합 Enter·macOS Chrome 꼬리 Enter 는 공용 훅이 걸러 반쪽 이름이 만들어지지 않게 한다. */
  const onNewKey = (e: KeyboardEvent<HTMLInputElement>) => handleEnter(e, () => void submitNew())

  /** 공간을 바꾸면 경로를 비운다 — 새 공간 루트에서 시작. */
  const changeSpace = (value: string) => {
    // go 의 요청 중 가드보다 먼저 공간 state 를 바꾸므로 여기서도 막는다(아니면 요청 중에 공간만 바뀐다).
    if (newBusy) return
    setPickedSpaceId(Number(value))
    go([])
  }

  /** 경로 첫 단계(공간 이름) 글자 — SpaceBox 안에 놓인다. 지금 위치가 아니면 눌러 루트로 돌아간다. */
  const rootLabel =
    // 위치가 정해지기 전에는 루트도 눌러서 골라야 한다.
    trail.length > 0 || !settled ? (
      <button
        type="button"
        onClick={() => go([])}
        className="truncate text-primary hover:underline"
        title={spaceName}
        data-testid="folder-picker-space-root"
      >
        {spaceName}
      </button>
    ) : (
      <span aria-current="location" className="truncate font-medium" title={spaceName} data-testid="folder-picker-space-root">
        {spaceName}
      </span>
    )

  // 제목 아래 한 줄 — 저장 모드는 저장할 파일, 이동·복사는 호출부가 넘긴 대상.
  const shown: FolderPickerSubject | undefined = save ? { label: save.fileName, kind: 'file', mimeType: save.mimeType } : subject
  // 경로 줄은 늘 한 줄(창 높이 고정) — 단계는 줄어들며 말줄임하고 구분 기호·`…` 는 줄지 않는다.
  // 폴더가 3단계를 넘으면 마지막 두 단계만 보이고 앞은 `…` 하나로 접는다(WP-3315).
  const hidden = trail.length > 3 ? trail.slice(0, -2) : []
  const hiddenNames = hidden.map((t) => t.name).join(' › ')
  const separator = <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
  // 목록에 보일 줄이 하나도 없으면 가운데 빈 상태, 파일 고르기에서 폴더만 있으면 폴더 아래 짧게 「파일 없음」.
  const listEmpty = mode === 'folder' ? folders.length === 0 : files.length === 0
  const noRows = folders.length === 0 && listEmpty
  const emptyText = mode === 'file' ? '파일 없음' : '폴더 없음'
  // 새 폴더 입력 줄이 열려 있으면 입력 줄이 먼저다.
  const showLoadError = loadFailed && listEmpty && !draft
  const loadErrorProps = {
    title: mode === 'file' ? '파일 목록을 불러오지 못했습니다' : '폴더 목록을 불러오지 못했습니다',
    variant: 'inline' as const,
    queries: [itemsQuery],
    error,
    testId: 'folder-picker-load-error',
  }
  // 목록 행 공통 — 높이 36px, 배경 호버, 초점 링은 스크롤 상자에 잘리지 않게 안쪽에 그린다.
  const rowClass =
    'flex h-9 w-full items-center gap-2 px-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden'

  return (
    // open 고정 true — 부모가 마운트/언마운트로 열기·닫기 제어함
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="folder-picker"
        // 입력 줄이 열려 있으면 Esc 는 창을 닫지 않는다.
        // 요청 중·IME 조합 중(조합 취소용)이면 입력 줄도 두고, 그 밖에는 입력 줄만 닫는다.
        onEscapeKeyDown={(e) => {
          if (!draft) return
          e.preventDefault()
          if (!newBusy && !isImeComposing(e)) closeNew()
        }}
      >
        {/* 좁은 폭에서도 제목은 아래 이름 줄과 함께 왼쪽 정렬(WP-3315) — 오른쪽 여백(닫기 단추 자리)은 남긴다. */}
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle className="pl-0">{title}</DialogTitle>
          {shown ? (
            // 대상(저장할 파일·옮길 항목) — 스크린리더용 설명을 겸한다.
            <DialogDescription className="flex min-w-0 items-center gap-2" data-testid="folder-picker-file">
              {shown.kind === 'file' ? (
                <FileTypeIcon mimeType={shown.mimeType ?? ''} />
              ) : shown.kind === 'folder' ? (
                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <Files className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate" title={shown.label}>{shown.label}</span>
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>
        {/* 경로 줄·안내·목록은 한 묶음 — 경로와 목록 사이는 16px. */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* 경로 막대 + 「새 폴더」 — 버튼은 같은 줄 오른쪽 끝(WP-1527) */}
          <div className="flex min-w-0 items-center gap-2">
            <nav aria-label="폴더 경로" className="flex min-w-0 flex-1 items-center gap-x-1 text-sm" data-testid="folder-picker-path">
              <SpaceBox
                groups={spaceGroups}
                ariaLabel={spaceBoxLabel}
                activeSpaceId={activeSpaceId}
                rootLabel={rootLabel}
                onChange={changeSpace}
              />
              {hidden.length > 0 && (
                <span className="relative flex shrink-0 items-center gap-1">
                  {separator}
                  <span className="text-muted-foreground" title={hiddenNames} aria-hidden>…</span>
                  {/* 접힌 폴더 이름은 화면 읽기 프로그램에 그대로 읽어 준다. */}
                  <span className="sr-only">{hiddenNames}</span>
                </span>
              )}
              {trail.slice(hidden.length).map((step, shownIndex) => {
                // 접힌 만큼 밀어 원래 경로의 자리를 쓴다 — 중간 단계로 돌아갈 때 이 자리까지 자른다.
                const i = hidden.length + shownIndex
                return (
                  <span key={step.id} className="flex min-w-0 items-center gap-1">
                    {separator}
                    {i < trail.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => go(trail.slice(0, i + 1))}
                        className="max-w-40 truncate text-primary hover:underline"
                        title={step.name}
                      >
                        {step.name}
                      </button>
                    ) : (
                      <span aria-current="location" className="max-w-40 truncate font-medium" title={step.name}>
                        {step.name}
                      </span>
                    )}
                  </span>
                )
              })}
            </nav>
            {canCreate && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="새 폴더"
                onClick={() => {
                  // 열 때마다 빈 입력·오류 없음으로 시작한다.
                  setDraft({ name: '', error: null })
                }}
                disabled={draft !== null || !settled}
                className="shrink-0 text-muted-foreground"
                data-testid="folder-picker-new"
              >
                <FolderPlus aria-hidden />
                {/* 좁은 폭은 아이콘만 — 접근 이름은 aria-label 이 지킨다. */}
                <span className="hidden sm:inline">새 폴더</span>
              </Button>
            )}
          </div>
          {!settled && pathStatus && (
            <p
              role="status"
              className="text-xs text-muted-foreground"
              data-testid={pathStatus === 'failed' ? 'folder-picker-path-failed' : undefined}
            >
              {pathStatus === 'loading'
                ? '위치를 불러오는 중…'
                : '지금 폴더 위치를 불러오지 못했습니다. 공간 이름이나 폴더를 눌러 위치를 골라 주세요'}
            </p>
          )}
          {goneNotice && (
            <p role="status" className="text-xs text-muted-foreground" data-testid="folder-picker-gone-notice">
              {goneNotice}
            </p>
          )}
          {/* 보일 줄이 없이 실패했으면 목록 자리에 안내를 놓는다 — 다시 시도 뒤 초점을 LoadErrorState 가 이 자리에서 찾는다. */}
          {showLoadError && noRows ? (
            <LoadErrorState {...loadErrorProps} className="h-60 justify-center overflow-auto rounded-md border" />
          ) : (
            <ul ref={listRef} className="h-60 overflow-auto rounded-md border p-1">
              {draft && (
                <li className="px-2 py-1">
                  <div className="flex items-center gap-2">
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <Input
                      autoFocus
                      value={draft.name}
                      onChange={(e) => setDraft({ name: e.target.value, error: null })}
                      onKeyDown={onNewKey}
                      onCompositionEnd={onCompositionEnd}
                      placeholder="새 폴더 이름"
                      aria-label="새 폴더 이름"
                      aria-invalid={draft.error ? true : undefined}
                      readOnly={newBusy}
                      aria-busy={newBusy || undefined}
                      className="h-8 text-sm"
                      data-testid="folder-picker-new-input"
                    />
                  </div>
                  {draft.error && (
                    <p role="alert" className="mt-1 pl-6 text-xs text-destructive" data-testid="folder-picker-new-error">
                      {draft.error}
                    </p>
                  )}
                </li>
              )}
              {folders.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    disabled={blockedFolderIds.includes(f.id)}
                    onClick={() => go([...trail, { id: f.id, name: f.name }])}
                    className={cn(rowClass, 'disabled:opacity-40 disabled:hover:bg-transparent')}
                  >
                    {/* 폴더 아이콘 — lucide Folder SVG, DrivePage와 일관성 유지 */}
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    {/* WP-2739: 말줄임으로 잘린 폴더 이름을 호버 title 로 전체 읽게 한다(WP-2736 과 같은 방식). */}
                    <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </li>
              ))}
              {/* file 모드: 파일 행도 렌더. 클릭 시 onPickFile 즉시 호출 */}
              {mode === 'file' &&
                files.map((f) => (
                  <li key={`file-${f.id}`}>
                    <button
                      type="button"
                      onClick={() => onPickFile?.(f.id, f.name)}
                      className={rowClass}
                      data-testid={`file-picker-file-${f.id}`}
                    >
                      <DriveThumbnail fileId={f.fileId} category={f.category} mimeType={f.mimeType} name={f.name} />
                      <span className="truncate" title={f.name}>{f.name}</span>
                    </button>
                  </li>
                ))}
              {/* 파일 고르기에서 폴더 행이 남은 채 실패 — 폴더 행은 두고 「파일 없음」 자리에 알린다. */}
              {/* 줄은 늘 둔다 — 안내와 함께 사라지면 대화상자가 초점을 창으로 먼저 가져가 다음 초점을 고르지 못한다. */}
              {mode === 'file' && (
                <li className="empty:hidden">
                  {showLoadError && (
                    <LoadErrorState
                      {...loadErrorProps}
                      focusAfterRetry={() => listRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])') ?? null}
                    />
                  )}
                </li>
              )}
              {/* WP-63: 첫 조회 중엔 빈 목록 문구를 숨긴다 — 폴더 이동 직후 거짓 "없음" 깜빡임 방지 */}
              {!isLoading && !loadFailed && !draft && listEmpty && (
                <li
                  className={cn(
                    'text-center text-xs text-muted-foreground',
                    noRows ? 'flex h-full flex-col items-center justify-center gap-1' : 'py-2',
                  )}
                >
                  {noRows && <FolderOpen className="h-5 w-5" aria-hidden />}
                  {emptyText}
                </li>
              )}
            </ul>
          )}
          {/* 다른 공간을 골랐을 때만 — 누가 보게 되는지와 끊기는 공유 링크(WP-3318).
              알림 영역은 내용보다 먼저 있어야 화면 읽기 도구가 첫 문구를 읽는다. 비었을 때는 sr-only 라 배치에 끼지 않는다.
              역할(status)은 달지 않는다 — 경로를 불러오는 알림과 status 가 둘이 된다. */}
          {transfer && (
            <div
              aria-live="polite"
              aria-atomic="true"
              className={
                hasNotice
                  ? 'flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground'
                  : 'sr-only'
              }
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
          )}
        </div>
        <DialogFooter className={cn(save && 'flex-col items-stretch sm:flex-row sm:items-center sm:justify-between')}>
          {save && <SaveLocationSummary names={[spaceName, ...trail.map((t) => t.name)]} />}
          {/* 좁은 폭에서는 단추가 반반 — flex-1 은 테두리 있는 「취소」만 2px 넓어져 같은 폭의 격자 열을 쓴다. */}
          <div className="grid w-full auto-cols-fr grid-flow-col gap-2 sm:flex sm:w-auto">
            <Button ref={cancelRef} type="button" variant="outline" onClick={onClose}>
              취소
            </Button>
            {/* folder 모드에서만 확정 버튼 표시 */}
            {mode === 'folder' && (
              <Button
                ref={confirmRef}
                type="button"
                disabled={confirmOff}
                onFocus={() => { confirmFocused.current = true }}
                onBlur={() => { confirmFocused.current = false }}
                // 링크 수를 읽는 동안에도 잠근다 — 수를 보고 누르게(WP-3318). aria-disabled 는 누르기를 막지 않아 onClick 에서 무시한다.
                aria-disabled={confirmBusy || undefined}
                aria-busy={confirmBusy || undefined}
                className={cn(confirmBusy && ['cursor-progress', BUSY_PRIMARY_CLASS])}
                onClick={() => {
                  if (confirmBusy) return
                  onConfirm?.(current, activeSpaceId, trail.map((s) => s.name))
                }}
                data-testid="folder-picker-confirm"
              >
                {submitting && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {save ? '여기에 저장' : action === 'copy' ? '여기로 복사' : '여기로 이동'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
