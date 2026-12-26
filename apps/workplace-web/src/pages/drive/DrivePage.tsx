import { useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import {
  ArrowLeft,
  Copy,
  Download,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderX,
  History,
  Link2,
  Pencil,
  SearchX,
  Star,
  StarOff,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { emptyStateDescriptionClass, emptyStateIconClass, emptyStateTitleClass } from '@/components/layout/empty-state'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { type ResourceErrorAction, ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { ListPausedStatus } from '@/components/ListPausedStatus'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MobileActionSheet, type MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { ResultStatus } from '@/components/ResultStatus'
import { SelectAllCheckbox } from '@/components/SelectAllCheckbox'
import { CopyLinkButton } from '@/components/share/CopyLinkButton'
import { rowLinkActions as linkActionsFor } from '@/components/share/shareSheetActions'
import { ShareSheetButton } from '@/components/share/ShareSheetButton'
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { RenameDialog } from '@/components/ui/rename-dialog'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useLatestLayout } from '@/hooks/useLatest'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { focusLost } from '@/hooks/useRestoreFocusOnExit'
import { buildDriveContext } from '@/lib/aiScreenContext/builders/drive'
import { extractApiError, extractApiErrorCode, handleApiError, isNotFoundError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { appUrl, driveFolderPath } from '@/lib/appUrl'
import { bulkSelectionAnnouncement } from '@/lib/bulkSelectionAnnouncement'
import {
  copyToastMessage,
  DRAG_MOVE_TOAST_ID,
  dragItemsFor,
  dragMoveOverlaps,
  type DriveDragItem,
  driveDragItem,
  type DriveDropData,
  moveToastMessage,
  rememberDragMove,
} from '@/lib/driveDnd'
import {
  DRIVE_MISSING_ORIGINAL_MESSAGE,
  driveFileActionDisabled,
  driveFolderActionDisabled,
  isDriveOriginalMissing,
  isDriveViewer,
  visibleDriveRowActions,
} from '@/lib/driveRowActions'
import { isDriveSpaceReadOnly, spaceDisplayName, transferTargetSpaces } from '@/lib/driveSpaces'
import { fileStemLength } from '@/lib/fileName'
import { parseId } from '@/lib/historyParam'
import { failedWithoutData, showsLoadError, useFailureKindWithoutData, useInterruptedWithoutData } from '@/lib/queryFailure'
import type { ShareTarget } from '@/lib/shareTarget'
import { cn, objectParticle } from '@/lib/utils'

import { driveApi, type ShareTargetRef } from '../../api/drive'
import { DriveCrumbDropButton, DriveDndProvider } from '../../components/drive/DriveDnd'
import { DriveFolderNameDialog, type DriveFolderNameDialogHandle } from '../../components/drive/DriveFolderNameDialog'
import { FolderPickerModal } from '../../components/drive/FolderPickerModal'
import { ShareLinkModal } from '../../components/drive/ShareLinkModal'
import { uploadPanelPadding, useDriveUpload, useDriveUploadFloatingPanelHeight, useDriveUploadPanelLift } from '../../components/drive/upload/driveUploadContext'
import { VersionHistoryModal } from '../../components/drive/VersionHistoryModal'
import { FilterLine } from '../../components/filter/FilterLine'
import { Breadcrumb, type BreadcrumbItem, type BreadcrumbRenderItem } from '../../components/layout/Breadcrumb'
import { openSearchPalette } from '../../components/search/searchPaletteStore'
import { FilterInput } from '../../components/ui/filter-input'
import { AttachmentViewer } from '../../components/viewer/AttachmentViewer'
import { driveFilePath } from '../../components/viewer/driveOpen'
import type { ViewerItem } from '../../components/viewer/types'
import { useViewerBundle } from '../../components/viewer/useViewerBundle'
import { driveFileItem, driveViewerKey, parseViewerKey } from '../../components/viewer/viewerItems'
import { ViewerNotFound } from '../../components/viewer/ViewerNotFound'
import type { ViewerStar } from '../../components/viewer/ViewerStarButton'
import { driveKeys } from '../../hooks/queries/driveKeys'
import { folderPathQueryOptions } from '../../hooks/queries/folderPathQuery'
import { driveItemsQueryOptions, useDriveItems } from '../../hooks/queries/useDriveItems'
import { useDriveSpace } from '../../hooks/queries/useDriveSpace'
import { useDriveSpaces } from '../../hooks/queries/useDriveSpaces'
import { useSetDriveStar } from '../../hooks/queries/useDriveStars'
import { useDriveTrash } from '../../hooks/queries/useDriveTrash'
import type { BulkMoveBody, BulkSelection, DriveFile, DriveFolderPathSegment, DriveItemList, DriveTrashItem } from '../../types/drive'
import { DriveHeaderButton } from './DriveHeaderButton'
import type { DriveRowEnv, RowTarget } from './DriveListRows'
import { DriveRowList } from './DriveRowList'
import { DriveTrashList } from './DriveTrashList'
import { readDroppedTree } from './folderUpload'
import { notifyUploadBusy } from './uploadBusyToast'
import { DRIVE_UPLOAD_LIMIT_TEXT } from './uploadLimit'
import { useDialogSubmit } from './useDialogSubmit'
import { useDriveRowHighlight } from './useDriveRowHighlight'
import { useFolderNavigation } from './useFolderNavigation'
import { useMovedItemRedirect } from './useMovedItemRedirect'
import { type PickerOrigin, usePickerPath } from './usePickerPath'

// 모바일 선택 막대(renderMobileBulkBar) 높이 — 위 테두리 1px + 위아래 여백 py-1.5(0.75rem) + 단추 min-h-11·size-11(2.75rem).
// 업로드 패널(fixed)이 이 막대를 가리지 않게 그만큼 올리는 데 쓴다(WP-1531). 막대의 높이 클래스를 바꾸면 이 값도 함께 바꾼다.
// 재지 않고 상수로 둔 까닭: 막대는 한 줄 고정 높이라 값이 변하지 않고, 측정(ResizeObserver)은 첫 그리기 뒤에야 값이 와 패널이 한 번 튄다.
// 드로워(embedded)는 막대가 하단 안전 영역만큼 더 길지만, 패널의 기본 bottom 이 이미 안전 영역을 비켜 있어 따로 더하지 않는다.
const MOBILE_BULK_BAR_H = 'calc(3.5rem + 1px)'
// WP-2737: 데스크톱 선택 도구막대 버튼의 최소 타겟(24×24, WCAG 2.5.8·디자인 시스템). 글자만 있는 링크형 버튼이 20px 였다.
// 박스만 min-h-6/min-w-6 로 키우고 -my-0.5/-mx-1 + px-1 로 상쇄해 글자 위치·버튼 간격·도구막대 높이는 그대로 둔다.
// WP-2751: 비활성 버튼(보관된 공간의 이동·삭제)이 호버하면 밑줄이 생겨 누를 수 있는 것처럼 보였다 — 밑줄은 enabled: 로만 걸고 커서는 not-allowed.
const BULK_TOOLBAR_BTN =
  'inline-flex min-h-6 min-w-6 items-center justify-center -my-0.5 -mx-1 rounded px-1 enabled:hover:underline disabled:cursor-not-allowed'

// WP-2522: 이동·되돌리기 때 서버가 「그사이 항목이 다른 곳으로 옮겨짐」으로 거절하는 오류 코드.
const DRIVE_MOVE_SOURCE_CHANGED = 'DRIVE_MOVE_SOURCE_CHANGED'
// 이동(행 메뉴·일괄·끌기)이 위 코드로 거절됐을 때의 안내 — 되돌리기는 다른 문구를 쓴다.
const MOVE_SOURCE_CHANGED_MESSAGE = '그사이 다른 곳으로 옮겨진 항목이 있어 옮기지 않았습니다'
// 다른 공간 이동에서 공유 링크가 끊겼을 때 토스트에 덧붙이는 설명(WP-3318) — 되돌려도 링크는 살아나지 않는다.
const REVOKED_LINKS_NOTICE = '끊긴 공유 링크는 되돌아오지 않습니다.'

// 옛 주소의 지금 위치를 묻는 동안의 안내(WP-3317) — 「찾을 수 없음」을 먼저 보였다가 옮겨 가지 않게.
const LOCATING_NOTICE = (
  <p role="status" className="py-16 text-center text-sm text-muted-foreground">
    지금 위치를 확인하는 중…
  </p>
)
const LOCATE_FAILED_TITLE = '지금 위치를 확인하지 못했습니다'

// 「드라이브 전체에서 찾기」를 보일 거르기 글자 수(앞뒤 공백 제외) — 상단 검색 드라이브 탭이 이보다 짧으면 찾지 않는다(WP-1356).
const MIN_SEARCH_ALL_LEN = 2

// WP-63: 폴더 목록 미로드(조회 전·실패) 시 쓰는 빈 목록 — 매 렌더 새 객체를 만들지 않도록 모듈 상수로 둔다.
const EMPTY_ITEMS: DriveItemList = { folders: [], files: [] }
/** 폴더 경로가 없을 때(공간 처음·조회 전·실패)의 값 — 참조가 같아야 화면 컨텍스트가 다시 등록되지 않는다. */
const EMPTY_CRUMBS: DriveFolderPathSegment[] = []

const MOVE_ITEMS_GONE_MESSAGE = '옮길 항목이 이미 삭제되었거나 다른 곳으로 옮겨졌습니다.'

// 항목 하나를 이동 본문의 선택 모양으로.
function itemSelection(kind: 'file' | 'folder', id: number): BulkSelection {
  return { fileIds: kind === 'file' ? [id] : [], folderIds: kind === 'folder' ? [id] : [] }
}

// 일괄 이동 본문의 항목 수.
function countMoveItems(body: BulkSelection) {
  return body.fileIds.length + body.folderIds.length
}

// 일괄 이동 본문에서 목록에 있는 항목만 남긴다.
function keepListed(body: BulkSelection, listing: DriveItemList) {
  const liveFiles = new Set(listing.files.map((f) => f.id))
  const liveFolders = new Set(listing.folders.map((f) => f.id))
  return {
    fileIds: body.fileIds.filter((id) => liveFiles.has(id)),
    folderIds: body.folderIds.filter((id) => liveFolders.has(id)),
  }
}

// WP-1356: 이 폴더 거르기 — 이름에 거르기 글자가 들어간 폴더·파일만 남긴다(대소문자 무시 부분 일치). 빈 글자면 그대로 돌려준다.
function filterByName(list: DriveItemList, term: string): DriveItemList {
  if (!term) return list
  return { folders: keepNamed(list.folders, term), files: keepNamed(list.files, term) }
}

// 이름에 거르기 글자가 들어간 항목만 남긴다 — 폴더 목록과 휴지통이 같은 기준을 쓴다. 빈 글자면 같은 배열을 돌려줘 행 목록의 메모가 깨지지 않는다.
function keepNamed<T extends { name: string }>(items: T[], term: string): T[] {
  if (!term) return items
  const t = term.toLowerCase()
  return items.filter((it) => it.name.toLowerCase().includes(t))
}

// 원소가 같으면 이전 Set 인스턴스를 그대로 돌려준다 — 거르기 입력마다 새 Set 이 만들어져 행 목록(DriveRowList)의 행 메모가 깨지는 것을 막는다.
function useSameMembers(next: Set<number>): Set<number> {
  // 렌더 중 state 조정 — ref 를 렌더에서 쓰지 않고, 원소가 달라졌을 때만 보관한 Set 을 바꾼다.
  const [kept, setKept] = useState(next)
  if (kept === next || (kept.size === next.size && [...next].every((id) => kept.has(id)))) return kept
  setKept(next)
  return next
}

// WP-54: 드라이브 화면 컨텍스트 등록 — React Compiler 메모이제이션 보존을 위해 원시값 deps 로 모듈 훅에 둔다.
// embedded(채널 서랍 안)는 채널 화면이 주인이므로 등록하지 않는다.
// 미로드 데이터는 보내지 않는다: 폴더 경로(crumbs)가 현재 폴더와 맞지 않으면 경로 세그먼트만 생략,
// 폴더·파일 개수는 목록 조회가 끝난 뒤에만 싣는다(placeholder 도 제외).
// 미리 보는 파일은 여기서 넣지 않는다 — 첨부 뷰어가 overlay 로 얹는다(WP-1261, 메일·이슈·채팅 미리 보기와 같은 경로).
function useDriveScreenContext(input: {
  embedded: boolean
  spaceId: number | undefined
  spaceName: string | undefined
  folderId: number | null
  crumbs: DriveFolderPathSegment[]
  q: string
  counts: { folders: number; files: number } | null
}) {
  const { embedded, spaceId, spaceName, folderId, crumbs, q, counts } = input
  const folderCount = counts?.folders ?? null
  const fileCount = counts?.files ?? null
  const ctx = useMemo(() => {
    if (embedded || spaceId == null) return null
    // 폴더 안인데 경로가 아직 로드 전·실패·이전 폴더 것이면 경로 세그먼트만 비운다(잘못된 경로 미전송).
    // spaceId/parentId 는 URL·state 기준이라 확실하므로 컨텍스트는 유지한다.
    const pathReady = folderId != null && crumbs[crumbs.length - 1]?.id === folderId
    return buildDriveContext({
      spaceId,
      spaceName: spaceName ?? null,
      folderId,
      folderPath: pathReady ? crumbs.map((c) => c.name) : [],
      q,
      folderCount,
      fileCount,
    })
  }, [embedded, spaceId, spaceName, folderId, crumbs, q, folderCount, fileCount])
  useRegisterAiScreenContext(ctx)
}

/** 폴더 브라우저 — 브레드크럼 + 이 폴더 거르기(WP-1356) + 폴더·파일 목록 + 업로드/새폴더/이름변경/삭제/미리보기/다운로드.
 *  spaceId prop 이 오면 임베드(드로워) 모드 — 폴더 탐색은 드로워 안 `?filesFolder` 키(풀페이지 folderId 와 별도, push)로 보관한다(WP-207).
 *  미지정 시 URL(useParams/useSearchParams) 로 구동하는 풀페이지 모드. */
export function DrivePage({ spaceId: spaceIdProp }: { spaceId?: number } = {}) {
  const params = useParams()
  // #820: 업로드/삭제/롤백 등 쿼터 변경 액션 성공 시 사이드바 사용량 쿼리를 무효화 —
  // DriveSidebar 는 이 페이지와 별도 컴포넌트라 리마운트 없이 재조회되게 하려면 공유 쿼리 키가 필요하다.
  const queryClient = useQueryClient()
  function invalidateQuota() {
    void queryClient.invalidateQueries({ queryKey: driveKeys.quota })
  }
  const sid = spaceIdProp ?? Number(params.spaceId)
  const embedded = spaceIdProp != null
  const folderNav = useFolderNavigation(embedded ? { key: 'filesFolder' } : 'url')
  const folderId = folderNav.folderId

  // WP-63: 쿼리 훅에 넘길 공간 id — URL 파라미터가 숫자가 아니면(NaN) 조회 비활성.
  // typeof NaN === 'number' 라 훅의 enabled 판정을 통과하므로 여기서 undefined 로 바꾼다.
  const validSid = Number.isNaN(sid) ? undefined : sid

  // #76: 공간 메타데이터 — archived·내 역할로 읽기 전용 배너·액션 버튼 비활성 결정(WP-582).
  // WP-63: useQuery 전환 — 실패 시 data 가 없어 배너 미표시로 폴백(기존 동작 유지).
  const spaceQuery = useDriveSpace(validSid)
  const space = spaceQuery.data ?? null
  // 이동·복사 창 첫 경로 이름 — 지금 보고 있는 공간(개인은 「내 드라이브」). 공간을 아직 모르면 창이 예전 「루트」로 보인다.
  const pickerRootLabel = space ? spaceDisplayName(space) : undefined
  // WP-602: 팀 공간 VIEWER — 쓰기 버튼(새 폴더·업로드·이동·삭제·공유 링크 등)을 감추고 읽기 동작만 둔다. 눌러도 서버가 403 이다.
  const readOnlyRole = isDriveViewer(space)
  // WP-529: 없는 공간·멤버가 아닌 공간(서버는 존재 은닉으로 404, 역할 미달 403)·숫자가 아닌 주소 — 빈 폴더 + 켜진 업로드로 보이면 안 된다.
  // 일시적 오류(네트워크·5xx)는 「접근 권한 없음」이 아니므로 기존 화면을 유지한다.
  const spaceStatus = axios.isAxiosError(spaceQuery.error) ? spaceQuery.error.response?.status : undefined
  const spaceGone = spaceStatus === 404 || spaceStatus === 403
  const spaceUnavailable = spaceGone || validSid === undefined
  // WP-582: 쓰기 동작을 막을지 — 보관된 채널 공간이거나 내 역할이 보기 전용이면 읽기 전용. 서버도 막지만 누르기 전에 흐리게 둔다.
  const readOnly = isDriveSpaceReadOnly(space)
  const navigate = useNavigate()
  // WP-63: 폴더 내용 — DriveWidget 과 같은 키(['drive','items',sid,folderId])로 캐시를 공유한다.
  // resource.changed 무효화나 사용자 액션 후 reload() 가 이 키를 재조회한다.
  const itemsQuery = useDriveItems(validSid, folderId ?? undefined, { keepPrevious: true })
  // 폴더 전환 중엔 새 목록이 올 때까지 이전 폴더 목록을 그대로 보여준다(placeholder). 화면 표시용.
  // WP-2567: 이 폴더 목록 조회가 실패해 데이터가 없다(placeholder 로 앞 폴더 목록만 남은 경우 포함) — 빈 폴더로 오인하지 않게 오류를 보이고,
  // 앞 폴더 행이 이 폴더 것처럼 남지 않게 목록은 비운다. 실제 데이터가 있는 재조회 실패는 false 라 목록을 유지한다.
  // WP-2576: 보던 폴더를 다른 사람이 지워 재조회가 404·403 이 되면 캐시(data)가 있어도 목록 줄이 남아 지워진 폴더가 멀쩡해 보였다 —
  // 데이터가 있어도 현재 상태가 404·403 실패(placeholder 아님)면 실패로 본다. 5xx 같은 일시 오류의 재조회 실패는 기존대로 목록을 유지한다.
  const listFailed = failedWithoutData(itemsQuery)
    || (itemsQuery.isError && !itemsQuery.isPlaceholderData && isNotFoundOrForbiddenError(itemsQuery.error))
  // WP-2569: 그 실패가 404·403(폴더가 지워졌거나 볼 수 없음)인가 — 다시 시도해도 같은 4xx 라 「다시 시도」 대신 찾을 수 없음 안내를 보인다.
  // 다시 부르는 동안에도 안내가 바뀌지 않게 공간·폴더(key)와 함께 마지막 실패 종류를 잇는다 — 공간을 바꿔도 페이지가 그대로라
  // 앞 공간 처음 목록의 404 가 다른 공간 처음 목록으로 넘어오지 않게 공간 id 도 key 에 넣는다. 훅이라 early return 앞에 둔다.
  // 데이터가 있는 재조회 실패라도 404·403 이면 listFailed 가 참이라 함께 찾을 수 없음으로 본다(WP-2576). 5xx 는 목록 유지 — listGone 도 거짓.
  const listGoneKind = useFailureKindWithoutData(itemsQuery, `${validSid ?? ''}:${folderId ?? ''}`, isNotFoundOrForbiddenError)
  const listGone = listFailed && listGoneKind === true
  // WP-3513: 받은 적 없는 목록이 끊겨 멈추면 실패(listFailed)가 아니어도 빈 폴더·앞 폴더 목록이 아니라 안내를 보인다.
  // listGone·미리보기 안내 판정은 실패만 본다 — 끊김은 「찾을 수 없음」의 근거가 아니다.
  const { paused: listPaused, errorProps: listErrorProps } = useListUnavailable(
    itemsQuery, `${validSid ?? ''}:${folderId ?? ''}`, '폴더 목록을 불러오지 못했습니다',
  )
  const listUnavailable = listFailed || listErrorProps != null
  // 찾을 수 없음 안내의 길 — 하위 폴더면 공간 처음으로, 공간 처음 목록이면 드라이브로. 채널 서랍(embedded)의 공간 처음은
  // /drive 로 가면 채널 화면을 떠나므로 단추를 두지 않는다(WP-2569).
  const goneAction: ResourceErrorAction =
    folderId != null
      ? { actionLabel: '공간 처음으로', onAction: () => goRoot() }
      : embedded
        ? {}
        : { actionLabel: '드라이브로', onAction: () => navigate('/drive') }
  const items = listUnavailable ? EMPTY_ITEMS : (itemsQuery.data ?? EMPTY_ITEMS)
  // 선택 판정·빈 폴더 판정은 placeholder(이전 폴더) 가 아니라 실제 현재 폴더 데이터만 기준으로 한다.
  const actualItems = itemsQuery.isPlaceholderData ? EMPTY_ITEMS : items
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState<
    (PickerOrigin & { mode: 'move' | 'copy'; kind: 'file' | 'folder'; id: number; name: string; mimeType?: string }) | null
  >(null)
  // 미리보기 = URL ?preview=<드라이브 파일 id>(시스템 뒤로가기로 닫힘, WP-208). 단건 조회 API 가 없어
  // 현재 폴더 목록에서 찾고, 재조회·placeholder 로 잠깐 빠져도 깜빡이지 않게 마지막으로 연 파일을 기억한다.
  const previewParam = useHistoryParam('preview')
  // 공유 링크 모달 대상 파일 — null 이면 닫힘.
  const [shareTarget, setShareTarget] = useState<ShareTargetRef | null>(null)
  // 이름 변경 대상 파일(WP-335) — null 이면 다이얼로그 닫힘.
  const [renameFile, setRenameFile] = useState<DriveFile | null>(null)
  // 버전 이력 모달 대상 파일 — null 이면 닫힘.
  const [versionFile, setVersionFile] = useState<DriveFile | null>(null)

  // 이 폴더 거르기(WP-1356) — 지금 폴더 바로 아래 항목(폴더·파일)을 이름으로 화면에서 좁힌다(받은 목록을 거름, 하위 폴더 안은 보지 않음).
  // 서버로 보내지 않고 URL 에도 두지 않는다 — 폴더를 옮기면 비우는 일회성 입력이다(아래 위치 변경 블록).
  const [nameFilter, setNameFilter] = useState('')
  const filterTerm = nameFilter.trim()

  // 휴지통 뷰 — trash != null 이면 휴지통 모드.
  // WP-63: 열림 여부만 state 로 두고 목록은 useQuery 로 조회. 기존처럼 첫 응답이 올 때까지는
  // 휴지통 뷰로 전환하지 않도록 data 가 있을 때만 trash 를 채운다.
  // 휴지통 뷰 = URL ?view=trash(뷰 전환이라 push — 시스템 뒤로가기로 일반 뷰 복귀, WP-208).
  const trashParam = useHistoryParam('view')
  const trashOpen = trashParam.value === 'trash'
  const trashQuery = useDriveTrash(validSid, trashOpen)
  const trash: DriveTrashItem[] | null = trashOpen && trashQuery.data ? trashQuery.data.items : null
  // 탭 제목 — 「{공간} · 드라이브」(WP-814), 휴지통 화면은 「휴지통 · {공간} · 드라이브」(WP-3258).
  // 공간 이름을 남겨 두는 것은 여러 공간의 휴지통 탭과 채널 서랍의 채널 구분을 위해서다.
  // trashOpen 이 아니라 trash 를 본다 — 조회 전·실패 시 화면은 아직 폴더 보기라 제목도 거기에 맞춘다.
  useDocumentTitle([trash != null ? '휴지통' : null, space?.name, '드라이브'])
  // 숨은 h1 의 위치 부분 — 「{공간}」, 휴지통 화면은 「{공간} 휴지통」(WP-3258).
  const srSuffix = [space?.name, trash != null && '휴지통'].filter(Boolean).join(' ')
  // 휴지통 거르기(WP-3676) — 100건을 넘으면 화면 밖 행이 DOM 에 없어 브라우저 찾기로 찾을 수 없다. 폴더 거르기와 값을 나눈다 —
  // 폴더 거르기는 휴지통에 다녀와도 남고, 휴지통에서 친 글자가 폴더 목록·AI 화면 정보에 섞이지 않는다. 휴지통을 나가면 비운다(아래 viewLocation).
  const [trashFilter, setTrashFilter] = useState('')
  // 서버는 이름을 NFC 로 저장한다 — macOS 에서 복사한 이름(NFD)을 붙여 넣어도 맞게 한다.
  const trashFilterTerm = trashFilter.trim().normalize('NFC')
  const trashFilterRef = useRef<HTMLInputElement>(null)
  // 휴지통이 비면(비우기·마지막 항목 복원·다른 곳에서 비움) 옛 거르기를 지운다 — 남으면 뒤에 버린 항목이 가려진다. 거를 것이 없으니 입력 줄도 그리지 않는다.
  if (trash?.length === 0 && trashFilter !== '') setTrashFilter('')
  const shownTrash = useMemo(() => keepNamed(trash ?? [], trashFilterTerm), [trash, trashFilterTerm])
  const trashCountText = trash != null && trashFilterTerm ? `${trash.length}개 중 ${shownTrash.length}개` : ''
  // 폴더를 보고 있는지 — 휴지통 화면이 아니다. 경로 줄·이 폴더 거르기·만들기·놓기가 이 값 하나를 본다.
  const browsing = trash == null
  // 새 폴더·업로드·파일 놓기는 폴더 보기에서만 — 휴지통 화면에선 만든 항목이 보이지 않는 지금 폴더에 알림 없이 생겼다(WP-1082, WP-1101).
  // 거르기 중에도 막지 않는다 — 같은 폴더라 올린 항목은 이름이 맞으면 보이고, 거르기를 지우면 보인다.
  // WP-2569 지워졌거나 볼 수 없는 폴더(listGone)에는 넣을 곳이 없다 — 새 폴더·업로드·놓기를 막는다(5xx 오류일 땐 폴더가 있을 수 있어 그대로 둔다).
  const canAddHere = browsing && !listGone
  const canCreateHere = !readOnlyRole && canAddHere
  const canDropHere = !readOnly && canAddHere

  // 폴더 이름 입력 다이얼로그 핸들 — 상태는 DriveFolderNameDialog 안에 있다(WP-2537).
  // useRef 대신 콜백 ref + state — 행 메뉴 빌더가 렌더 중 불려 ref.current 접근이 React 컴파일러 규칙(react-hooks/refs)에 걸린다. 핸들은 마운트 때 한 번만 채워진다.
  const [nameDialogHandle, setNameDialogHandle] = useState<DriveFolderNameDialogHandle | null>(null)

  // WP-1534: 큐·패널은 앱 전역(DriveUploadProvider·셸 호스트), 이 화면은 구독만 한다.
  // 다른 메뉴로 갔다 돌아와도 진행 중 배치가 이어 보이고, 끝난 뒤 캐시 무효화는 Provider 의 onSettled 가 한다.
  const uploadQueue = useDriveUpload()
  // 떠 있는 패널의 배치 — 높이로 목록 아래 여백을 둔다. 안쪽 호스트(채널 파일 드로워)가 패널을 흐름 안에 그리는 동안은
  // 이 화면 위에 떠 있는 패널이 없으니 여백도 두지 않는다.
  // 높이 하나만 구독해(안쪽 호스트가 있으면 0) 모바일 비킴 값이 바뀌어도 이 화면이 다시 그려지지 않는다.
  const floatingPanelHeight = useDriveUploadFloatingPanelHeight()
  // 지금 보는 곳이 올리고 있는 그 폴더인지 — 빈 폴더 안내는 여기서만 숨긴다(곧 파일이 생길 폴더). 다른 빈 폴더는 평소처럼 안내한다.
  const batchRoot = uploadQueue.batch?.root
  const uploadingHere =
    uploadQueue.busy && batchRoot?.kind === 'space' && batchRoot.sid === sid && batchRoot.folderId === (folderId ?? null)

  const [dragOver, setDragOver] = useState(false)

  // #82: 멀티셀렉트 상태 — 선택된 파일/폴더 id 집합 + 벌크 이동 picker 가시성.
  const [selFiles, setSelFiles] = useState<Set<number>>(new Set())
  const [selFolders, setSelFolders] = useState<Set<number>>(new Set())
  const [bulkPicker, setBulkPicker] = useState<
    // 요청 본문은 창을 연 시점의 선택 — 창이 열린 채 뒤로 가면 선택이 비워지므로 함께 담는다(WP-3315).
    (PickerOrigin & { body: ReturnType<typeof selectionBody> }) | null
  >(null)
  // 이동·복사 창에서 고를 수 있는 공간(WP-3318) — 창을 열었을 때만 읽는다.
  // 조회 실패 토스트도 창이 열렸을 때만 — 꺼 둔 쿼리도 공유 캐시의 실패를 isError 로 본다.
  const pickerOpen = picker != null || bulkPicker != null
  const spacesQuery = useDriveSpaces({ enabled: pickerOpen, errorToast: pickerOpen })
  const transferSpaces = useMemo(() => transferTargetSpaces(spacesQuery.data ?? [], sid), [spacesQuery.data, sid])
  // 창의 처음 경로 — 연 시점에 몰랐으면 늦게 도착한다. 창 상태 객체에는 섞지 않는다(완료 때 같은 객체인지로 닫는다).
  const pickerPath = usePickerPath(picker)
  const bulkPickerPath = usePickerPath(bulkPicker)
  // 창 확정의 중복 제출 막기(WP-3315).
  const pickerSubmit = useDialogSubmit()
  // 지금 열린 일괄 이동 창 — 비동기 정리가 끝났을 때 그 창이 아직 그대로인지 본다(닫힘·새 창·화면 이탈).
  const openBulkPickerRef = useRef<typeof bulkPicker>(null)
  useLayoutEffect(() => {
    openBulkPickerRef.current = bulkPicker
    return () => {
      openBulkPickerRef.current = null
    }
  }, [bulkPicker])
  // 지금 열린 행 메뉴 이동·복사 창 — 쓰임은 위와 같다.
  const openPickerRef = useRef<typeof picker>(null)
  useLayoutEffect(() => {
    openPickerRef.current = picker
    return () => {
      openPickerRef.current = null
    }
  }, [picker])

  // 폴더/공간 변경 시 선택 초기화 — stale 선택이 벌크 작업에 섞이지 않도록(기존 reload effect 의 동작 유지).
  // effect 대신 렌더 중 state 조정 패턴으로 이전 위치와 비교해 바뀌었을 때만 비운다.
  const selLocation = `${sid}:${folderId ?? ''}`
  const [prevSelLocation, setPrevSelLocation] = useState(selLocation)
  if (prevSelLocation !== selLocation) {
    setPrevSelLocation(selLocation)
    setSelFiles(new Set())
    setSelFolders(new Set())
    // 거르기도 지금 폴더에 대한 것이라 폴더·공간을 옮기면 비운다(WP-1356).
    setNameFilter('')
  }

  // 이동·복사 창은 연 공간의 항목 id 를 들고 있다 — 페이지는 공간별 key 가 없어 창이 남으면(뒤로 가기) 다른 공간의
  // 이름·요청으로 앞 공간 항목을 옮기게 되므로, 공간이 바뀌면 닫는다(WP-3315). sid 는 NaN 일 수 있어 validSid 로 비교한다.
  const [pickerSpaceId, setPickerSpaceId] = useState(validSid)
  if (pickerSpaceId !== validSid) {
    setPickerSpaceId(validSid)
    setPicker(null)
    setBulkPicker(null)
  }

  // 파괴적 작업 확인 AlertDialog — 삭제/영구삭제/휴지통 비우기. window.confirm 대체 (#135).
  // WP-3466: 대상과 열림을 나눈다 — 닫을 때 대상을 비우면 닫히는 애니메이션 동안 문구가 사라진다.
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    description: string
    actionLabel: string
    action: () => Promise<void>
  } | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  function askConfirm(next: NonNullable<typeof confirmDialog>) {
    setConfirmDialog(next)
    setConfirmOpen(true)
  }
  // 모바일 행 동작 시트(WP-216)도 대상과 열림을 나눈다 — 내려가는 동안 제목과 동작이 사라지지 않게(WP-3466).
  const [rowSheet, setRowSheet] = useState<RowTarget | null>(null)
  const [rowSheetOpen, setRowSheetOpen] = useState(false)
  // 확인 창과 행 시트는 연 화면의 항목을 다룬다 — 뒤로 가기로 공간·폴더·휴지통이 바뀌면 닫아, 보이지 않는 앞 화면의 항목이 지워지지 않게 한다(WP-3466).
  const viewLocation = `${selLocation}:${trashOpen}`
  const [prevViewLocation, setPrevViewLocation] = useState(viewLocation)
  if (prevViewLocation !== viewLocation) {
    setPrevViewLocation(viewLocation)
    setConfirmOpen(false)
    setRowSheetOpen(false)
    // 휴지통 거르기는 그 휴지통에 대한 것이라 나가거나 공간을 옮기면 비운다(WP-3676).
    setTrashFilter('')
  }

  // 스페이스 전환은 사이드바 링크가 search 를 새로 써 ?view 가 함께 빠진다 — 휴지통이 다른 공간으로 따라가지 않는다(WP-208).

  // 화면에 그리는 목록 — 거르기가 있으면 이름이 맞는 항목만(WP-1356). 폴더 전환 중 placeholder(이전 폴더)도 같은 기준으로 거른다.
  const shownItems = useMemo(() => filterByName(items, filterTerm), [items, filterTerm])
  // WP-2792: 행 목록(DriveRowList)이 그리는 목록만 한 박자 늦게 따라가게 한다. 폴더 6 + 파일 151 행을 한 번에 그리면 행당 훅·hover 묶음(⋯ 메뉴 Radix 루트)
  // 렌더가 한 작업으로 ~100ms @4× 메인 스레드를 막는다. 비긴급 값으로 두면 데이터 도착·거르기 입력 같은 긴급 렌더는 가볍게 끝나고,
  // 행 렌더는 React 가 5ms 마다 양보하며 시간을 나눠 한다. 건수 표시·빈 목록 안내·선택·강조·전체선택 판정은 즉시 값(shownItems·viewItems)을 그대로 쓴다.
  const rowItems = useDeferredValue(shownItems)
  // 행 DOM 이 shownItems 를 따라잡았는가 — 행이 그려진 뒤에야 할 수 있는 일(도착 강조 스크롤·포커스 복구)이 이 값을 기다린다.
  const rowsSettled = rowItems === shownItems
  // WP-63: 선택은 재조회(원격 무효화 등)로 지워지지 않으므로, 현재 보이는 목록에서 사라진 항목은
  // 선택 집합과 현재 뷰(거르기가 있으면 거른 목록) id 의 교집합으로 걸러 쓴다.
  // 선택 수·벌크 작업 body·전체선택 판정·체크 상태 모두 이 걸러진 집합을 기준으로 한다 — 거르기로 숨은 항목이 일괄 이동·삭제에 섞이지 않게.
  const viewItems = useMemo(() => filterByName(actualItems, filterTerm), [actualItems, filterTerm])
  const previewId = parseId(previewParam.value)
  // 지금 폴더 목록 조회가 끝났는가(실패 포함, placeholder 아님) — 미리보기 딥링크·도착 강조가 「목록에 없음」을 이 뒤에만 판정한다.
  const listSettled = !itemsQuery.isPlaceholderData && (itemsQuery.isSuccess || itemsQuery.isError)
  // 지금 폴더의 행이 화면에 그려졌는가 — 도착 강조와 「맨 위로」(DriveRowList)가 이 뒤에만 움직인다(WP-3293).
  const rowsReady = listSettled && rowsSettled
  // 목록 스크롤 영역 — 창 렌더링(DriveRowList)이 붙는 즉시 스크롤을 구독하게 상태로 든다(WP-3278).
  // 도착 강조도 이것을 기다린다: 캐시된 폴더로 새로 들어오면 첫 커밋에 강조 스크롤이 나고, 영역이 붙은 뒤의 「맨 위로」가 덮는다(WP-3293).
  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null)
  // 「드라이브에서 열기」 도착 강조(WP-1732) — ?highlight=<파일 id> 행을 잠시 강조하고 스크롤한 뒤 주소에서 지운다(뷰어는 열지 않는다).
  // 판정은 화면에 실제로 그린 행(거르기 뒤)으로, 캐시된 목록이면 재조회가 끝난 뒤에 한다(낡은 목록에 방금 옮긴 파일이 없을 수 있다).
  // 임베드(채널 파일 드로워)는 주소 규칙이 달라 판정하지 않는다(ready 거짓).
  const highlightedFileId = useDriveRowHighlight({
    // 강조 행으로 스크롤하려면 그 행이 DOM 에 있어야 하므로 행이 따라잡은 뒤(rowsReady)에 판정한다.
    // 찾을 수 없는 폴더(listGone)에는 강조할 행이 없다 — 옮긴 폴더의 새 주소까지 highlight 를 남긴다(WP-3317).
    ready: !embedded && listScrollEl != null && rowsReady && !listGone,
    query: itemsQuery,
    files: viewItems.files,
    scope: selLocation,
  })
  // 묶음 = 지금 폴더의 파일(거르기 전) — 거르기로 숨은 파일의 ?preview 딥링크가 「찾을 수 없음」이 되지 않게. 열린 동안 재조회로 빠져도 스냅숏으로 유지(useViewerBundle).
  // URL 값은 기존대로 숫자 id(`?preview=70`) — 다른 화면(검색·홈 위젯·백링크·앱 링크 카드)이 만드는 딥링크와 호환.
  // 뷰어의 「드라이브에서 열기」는 뷰어 대신 ?highlight 로 목록 행을 강조한다(WP-1732, useDriveRowHighlight).
  // 묶음 키는 `drive:{id}` 이므로 읽을 때·쓸 때 변환한다. 목록이 실제로 로드됐는데도 없으면 not-found(missing).
  const viewer = useViewerBundle({
    list: actualItems.files,
    toItem: driveFileItem,
    currentKey: previewId != null ? driveViewerKey(previewId) : null,
    // 조회가 끝나면(실패 포함) 판정한다 — 실패 시 영영 판정하지 않으면 뷰어도 안내도 없이 낡은 ?preview 만 남는다.
    // 데이터 없이 실패한 목록은 다시 받는 동안에도 판정을 유지한다 — 안내가 사라졌다 다시 뜨며 초점을 잃지 않게(WP-3513).
    ready: listSettled || listFailed,
    // 묶음 키는 언제나 driveFileItem 이 만든 `drive:{id}` — URL 에는 숫자 id 만 쓴다.
    openKey: (key) => {
      const parsed = parseViewerKey(key)
      if (parsed?.kind === 'drive') previewParam.open(String(parsed.id))
    },
  })
  // 열려는 파일이 지금 목록에 없다 — 캐시에만 없는 것일 수 있어 첫 판정은 재조회가 끝난 뒤에 한다(WP-3317).
  // 한 번 판정한 뒤의 배경 재조회에는 안내가 닫혔다 다시 열리지 않는다.
  // 재조회가 끊겨 멈춘(paused) 동안에도 판정하지 않는다 — 낡은 목록에 없는 새 파일을 「없는 파일」로 알리지 않게(WP-3513).
  const missingKey = viewer.missing ? `${selLocation}:${previewId}` : null
  const [judgedMissingKey, setJudgedMissingKey] = useState<string | null>(null)
  const previewMissing = missingKey != null && (judgedMissingKey === missingKey || itemsQuery.fetchStatus === 'idle')
  if (previewMissing && judgedMissingKey !== missingKey) setJudgedMissingKey(missingKey)
  // WP-3317: 다른 곳으로 옮긴 파일·폴더의 옛 주소 — 못 찾았을 때만 지금 위치를 물어 새 주소로 바꾼다.
  // 휴지통 화면과 채널 파일 탭(임베드, 주소가 채널의 것)에서는 하지 않는다. 옛 공간 비구성원은 여기서만 새 위치를 알 수 있어
  // spaceUnavailable 조기 반환보다 앞에 둔다.
  const moved = useMovedItemRedirect({
    enabled: !embedded && !trashOpen && (spaceGone || listGone || previewMissing),
    spaceId: sid,
    folderId,
    fileId: previewId,
    containerGone: spaceGone || listGone,
    targetKey: `${selLocation}:${previewId ?? ''}`,
    // 공간 조회가 404·403 이었던 경우엔 목록만 다시 불러서는 안내가 그대로라 공간도 다시 부른다.
    recheck: () => Promise.all([itemsQuery.refetch(), spaceGone ? spaceQuery.refetch() : null]),
  })
  const locating = moved.status === 'pending' || moved.status === 'redirecting'
  // 옮겨지지 않았거나(same) 위치를 묻지 않았는데(idle) 목록 조회가 실패 상태다(404·403 은 「찾을 수 없음」이 맞으므로 뺀다).
  // 위치를 묻지 않는 화면(채널 파일 탭·휴지통, idle)에서도 목록 조회 실패는 「없는 파일」의 근거가 아니다(WP-3513).
  const previewListError =
    (moved.status === 'same' || moved.status === 'idle') && !listGone && showsLoadError(itemsQuery)
  // WP-3317: 미리보기 대상을 못 찾았는데 「없음」으로 단정할 수 없을 때의 다시 시도 안내.
  // 위치 확인 실패(폴더까지 안 보이면 목록 자리가 맡는다) 또는 캐시된 목록이 남은 채 재조회 실패(데이터가 없으면 목록 자리가 맡는다).
  // 휴지통 화면에는 목록 자리가 없어 데이터가 없어도 이 안내가 맡는다(WP-3513).
  const previewNotice = !previewMissing
    ? null
    : !listGone && moved.status === 'error'
      ? {
          heading: '파일 위치',
          description: '파일의 지금 위치 조회에 실패했습니다.',
          title: LOCATE_FAILED_TITLE,
          query: moved.query,
          testId: 'drive-location-error',
        }
      : previewListError && !(browsing && listFailed)
        ? {
            heading: '폴더 목록',
            description: '폴더 목록 조회에 실패했습니다.',
            title: '폴더 목록을 불러오지 못했습니다',
            query: itemsQuery,
            testId: 'drive-preview-list-error',
          }
        : null
  // 미리보기 대상(AI 화면 컨텍스트용) — 뷰어 묶음이 해석한 현재 원본(목록 → 스냅숏)을 그대로 쓴다.
  const preview: DriveFile | null = viewer.current
  // 별표(WP-1698) — 행 메뉴·보기 창 단추가 같은 뮤테이션을 쓴다.
  const setDriveStar = useSetDriveStar()
  // 이 폴더 목록의 파일(id → 행) — 보기 창 별표 단추가 렌더마다 목록을 훑지 않고 한 번에 찾는다.
  const listedFiles = useMemo(() => new Map(actualItems.files.map((f) => [f.id, f] as const)), [actualItems.files])
  // 이 화면에서 바꾼 파일 별표(파일 id → 바꾼 뒤 상태). 보기 창이 목록 밖 스냅숏(preview)을 보일 때는 뮤테이션이 그 스냅숏을 고치지 않아
  // 단추가 옛 상태로 남으므로, 바꾼 값을 여기 따로 두고 스냅숏보다 먼저 본다(실패하면 되돌린다).
  const [starOverrides, setStarOverrides] = useState<ReadonlyMap<number, boolean>>(() => new Map())
  // 보기 창 별표 단추 — 지금 항목을 이 폴더 목록(별표 여부가 실린 행, 훅이 낙관적으로 고친다)에서 찾고,
  // 목록에서 빠진 스냅숏이면 이 화면에서 바꾼 값 → 스냅숏 값 순으로 쓴다. 별표는 볼 수 있으면 되므로 역할·보관과 상관없이 단다.
  function previewStar(vi: ViewerItem): ViewerStar | null {
    const parsed = parseViewerKey(vi.key)
    if (parsed?.kind !== 'drive') return null
    const listed = listedFiles.get(parsed.id)
    const f = listed ?? (preview?.id === parsed.id ? preview : null)
    if (!f) return null
    const starred = listed ? listed.starred === true : (starOverrides.get(f.id) ?? f.starred === true)
    return { starred, onToggle: () => void setStar('FILE', f.id, !starred) }
  }
  // 렌더마다 Set 을 새로 만들지 않도록 입력(뷰 목록·선택 집합)이 바뀔 때만 다시 계산한다.
  const visibleSelFiles = useSameMembers(
    useMemo(() => {
      const ids = new Set(viewItems.files.map((f) => f.id))
      return new Set([...selFiles].filter((id) => ids.has(id)))
    }, [viewItems.files, selFiles]),
  )
  const visibleSelFolders = useSameMembers(
    useMemo(() => {
      const ids = new Set(viewItems.folders.map((f) => f.id))
      return new Set([...selFolders].filter((id) => ids.has(id)))
    }, [viewItems.folders, selFolders]),
  )
  const selCount = visibleSelFiles.size + visibleSelFolders.size
  // WP-3417 사용자가 고른 항목(거르기와 무관) — 선택 안내의 키. 개수가 같아도 항목이 바뀌면 키가 달라진다. 보이는 수(selCount)는 바 글자·안내 문구에 쓴다.
  // 파일·폴더는 번호가 겹칠 수 있어 따로 담고, 고른 순서만 다른 같은 묶음은 같은 키가 되도록 정렬한다.
  const pickedKey = useMemo(
    () => JSON.stringify([selFiles, selFolders].map((ids) => [...ids].sort((a, b) => a - b))),
    [selFiles, selFolders],
  )

  // WP-216: 모바일(<lg) 행 액션 — 행마다 ⋮ 로 여는 액션 시트 + 길게 누르기로 들어가는 다중 선택 모드.
  // 데스크톱의 호버 액션(group-hover/group-kbd)은 터치로 열 수 없어 모바일에선 이 경로가 유일한 진입점이다.
  const isMobile = useIsMobile()
  // 선택이 하나라도 있으면 선택 모드 — 체크박스·하단 일괄 작업 바가 보이고, 행 탭은 열기 대신 선택 토글.
  const mobileSelecting = isMobile && selCount > 0
  // WP-237: 손가락 포인터(≥1024 터치 태블릿)는 hover 묶음을 열 수 없으므로 같은 행 액션 목록을 ⋯ 드롭다운(TouchRowActionsMenu)으로 연다.
  // 휴대폰 폭은 기존 ⋮ → 액션 시트(WP-216) 그대로. 길게 누르기 다중선택·선택 모드는 폭 기준(isMobile) 그대로 둔다 —
  // 태블릿은 데스크톱처럼 체크박스가 상시 보여 선택 진입 경로가 이미 있고, 두 경로가 겹치면 탭 의미가 흔들린다.
  const isCoarse = useIsCoarsePointer()
  const tabletRowMenu = !isMobile && isCoarse

  // 토글 헬퍼 — 집합에 id 가 있으면 제거, 없으면 추가해 새 집합 반환.
  function toggleSel(set: Set<number>, id: number): Set<number> {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }

  // 선택 초기화 — 폴더/아이템 변경 시 호출.
  function clearSel() {
    setSelFiles(new Set())
    setSelFolders(new Set())
  }

  // WP-2576: 보던 폴더가 사라져(listGone) 줄이 비면 선택도 비운다 — 안 비우면 숨은 선택이 남았다가 목록이 되살아날 때 일괄 막대가 다시 뜬다.
  // 선택이 있을 때만 상태를 바꾸므로 반복 렌더로 이어지지 않는다(렌더 중 자기 상태 보정).
  if (listGone && (selFiles.size > 0 || selFolders.size > 0)) clearSel()

  // breadcrumb 경로(루트→현재 폴더). folderId 가 있을 때 서버에서 폴더명 경로를 로드.
  // 쿼리라서 끊긴 채 들어온 폴더의 경로도 다시 연결되면 받는다(WP-3513).
  // 폴더에서 폴더로 바로 옮길 때만 새 경로가 올 때까지 앞 경로를 둔다 — 다른 공간의 경로는 두지 않는다(query 의 meta 로 가른다).
  const pathQuery = useQuery({
    ...folderPathQueryOptions(folderId),
    // 공간 처음은 부르지 않고 빈 경로다 — 값으로 두어야 처음을 거쳐 간 폴더에 그 전 폴더의 경로가 남지 않는다.
    initialData: folderId == null ? EMPTY_CRUMBS : undefined,
    placeholderData: (prev, prevQuery) => (prevQuery?.meta?.spaceId === sid ? prev : undefined),
    meta: { spaceId: sid },
  })
  // 끊겨 멈췄거나 실패한 뒤(다시 받는 중에도)에는 앞 폴더의 경로를 이 폴더 것처럼 두지 않는다.
  const pathInterrupted = useInterruptedWithoutData(pathQuery, folderId)
  const loadedPath = pathInterrupted || failedWithoutData(pathQuery) ? EMPTY_CRUMBS : (pathQuery.data ?? EMPTY_CRUMBS)
  // 상위 폴더로 옮긴 직후에는 받아 둔 경로에 지금 폴더가 있다 — 거기까지 잘라 새 경로를 기다리지 않고 보인다(WP-3589).
  const crumbs = useMemo(() => {
    const end = loadedPath.findIndex((c) => c.id === folderId) + 1
    return end > 0 ? loadedPath.slice(0, end) : loadedPath
  }, [loadedPath, folderId])

  // WP-63: 사용자 액션 후 목록 갱신 — 이 공간의 폴더 목록 캐시를 무효화한다.
  // 활성 쿼리의 재조회가 끝나야 resolve 하므로 호출측의 await 이후엔 기존처럼 최신 목록이 반영돼 있다.
  // 선택 해제는 여기서 하지 않는다(원격 무효화 재조회에서는 선택을 유지) — 액션 핸들러가 clearSel() 을 호출.
  // 「별표」 목록(WP-1698)은 여기서 무효화하지 않는다 — 내 변경도 resource.changed(drive) 가 나에게 돌아와 그 규칙이 함께 무효화한다.
  async function reload() {
    await invalidateSpaceItems(sid)
  }

  // 사용자 액션 성공 후 공통 마무리 — 목록 재조회 완료를 기다린 뒤 선택을 비운다.
  async function reloadAndClear() {
    await reload()
    clearSel()
  }

  // 창을 연 시점의 위치(WP-3315) — 창이 열린 채 폴더가 바뀌어도(뒤로 가기) 처음 경로와 「지금 위치」 판정이 어긋나지 않게 상태에 함께 담는다.
  // 위치는 대상 항목이 놓인 폴더(parentId)다 — 폴더 전환 중에는 이전 폴더의 행이 남아 주소의 folderId 와 다를 수 있다.
  // 조상 경로는 그 폴더의 것일 때만 쓴다 — 로드 전·다른 폴더 것이면 비워 두고 usePickerPath 가 창 몫으로 받는다.
  const pickerOriginOf = (parentId: number | null): PickerOrigin => ({
    folderId: parentId,
    trail: crumbs.at(-1)?.id === parentId ? crumbs : [],
  })

  // WP-54: 드라이브 화면 컨텍스트 등록(early return 전 — 훅 순서 보장).
  useDriveScreenContext({
    embedded,
    spaceId: validSid,
    spaceName: space?.name,
    folderId: folderId ?? null,
    crumbs,
    // 거르기 중이면 화면 목록이 폴더 전체와 달라 거르기 글자를 싣는다(builder 가 이때 개수 fact 를 뺀다).
    q: filterTerm,
    // 재조회가 404·403 으로 실패하면(listFailed) 캐시 데이터가 남아 있어도 화면은 찾을 수 없음이라 옛 개수를 AI 에 싣지 않는다(WP-2576).
    // 끊겨 받지 못한 폴더(listUnavailable)도 개수를 싣지 않는다(WP-3513).
    counts:
      itemsQuery.data && !itemsQuery.isPlaceholderData && !listUnavailable
        ? { folders: itemsQuery.data.folders.length, files: itemsQuery.data.files.length }
        : null,
  })

  // WP-1234 지금 보는 폴더 — 데스크톱 🔗·모바일 ⬆︎·⇧⌘, 가 폴더 링크를 쓴다. 채널 서랍(embedded)은 채널 화면이 주인이라,
  // 휴지통은 폴더가 아니라 두지 않는다. 미리보기가 열리면 뷰어가 파일을 overlay 층으로 등록해 폴더(page)보다 이긴다.
  // 공간 이름은 공간 처음에서만, 폴더 이름은 경로 끝이 지금 폴더일 때만 쓴다 — 옮긴 직후·조회 실패에 새 폴더 링크에 앞 폴더·공간 이름이 붙지 않게(WP-3589).
  // 이름을 몰라도 링크는 맞으므로 공유는 막지 않고 「폴더」로 부른다.
  const lastCrumb = crumbs.at(-1)
  const currentCrumb = lastCrumb?.id === folderId ? lastCrumb : undefined
  const folderTitle = folderId == null ? space?.name : (currentCrumb?.name ?? '폴더')
  const folderShareTarget = useMemo<ShareTarget | null>(
    () =>
      // WP-2569 지워졌거나 볼 수 없는 폴더는 링크 복사·공유 대상에서 뺀다 — 죽은 폴더 주소를 내놓지 않는다.
      !embedded && validSid != null && folderTitle != null && !trashOpen && !listGone && !spaceUnavailable
        ? { kind: 'folder', url: appUrl(driveFolderPath(validSid, folderId ?? null)), title: folderTitle }
        : null,
    [embedded, validSid, folderTitle, trashOpen, folderId, listGone, spaceUnavailable],
  )
  useRegisterShareTarget(folderShareTarget)
  // 체크한 줄이 하나면 ⇧⌘, 가 그 파일·폴더 링크를 복사한다(WP-1236) — 지금 폴더(page)보다 이기는 selection 층. 휴지통·채널 서랍은 두지 않는다.
  const selectedOneFile = selCount === 1 && visibleSelFiles.size === 1 ? viewItems.files.find((f) => visibleSelFiles.has(f.id)) : undefined
  const selectedOneFolder = selCount === 1 && visibleSelFolders.size === 1 ? viewItems.folders.find((f) => visibleSelFolders.has(f.id)) : undefined
  const selectionShareTarget = useMemo<ShareTarget | null>(() => {
    if (embedded || trashOpen || validSid == null) return null
    if (selectedOneFile) {
      return { kind: 'file', url: appUrl(driveFilePath(validSid, selectedOneFile.folderId, selectedOneFile.id)), title: selectedOneFile.name }
    }
    if (selectedOneFolder) return { kind: 'folder', url: appUrl(driveFolderPath(validSid, selectedOneFolder.id)), title: selectedOneFolder.name }
    return null
  }, [embedded, trashOpen, validSid, selectedOneFile, selectedOneFolder])
  useRegisterShareTarget(selectionShareTarget, 'selection')
  // 미리보기 파일의 링크·외부 공유(WP-1234) — 링크는 그 파일의 폴더 기준 ?preview(검색 결과에서 연 파일도 제 폴더로 열린다).
  // 「외부 공유 링크…」는 행 메뉴의 「공유 링크」와 같은 조건(보기 전용·보관·원본 유실이면 없음)에서만 둔다.
  const previewLinkPath = preview && validSid != null ? driveFilePath(validSid, preview.folderId, preview.id) : undefined
  // 뷰어의 shareTarget memo 가 렌더마다 흔들리지 않게 콜백은 preview 가 바뀔 때만 새로 만든다.
  const canSharePreview =
    preview != null && !readOnlyRole && !driveFileActionDisabled({ space, missing: isDriveOriginalMissing(preview) }).share
  const sharePreview = useCallback(() => {
    if (preview) setShareTarget({ kind: 'file', id: preview.id, name: preview.name })
  }, [preview, setShareTarget])
  const openPreviewShare = canSharePreview ? sharePreview : undefined

  // #739: 원본 blob 유실 파일 클릭 시 — 미리보기 대신 안내 토스트로 복구 불가를 명시(「별표」 화면과 같은 문구).
  function onUnavailableClick() {
    toast.message(DRIVE_MISSING_ORIGINAL_MESSAGE)
  }

  function openFolder(id: number) {
    folderNav.openFolder(id)
  }
  function goRoot() {
    folderNav.goRoot()
  }

  // WP-1531: 배치를 시작한다 — 자리는 지금 공간·폴더. 이미 올리는 중이면 첫 배치의 컨트롤러를 덮어쓰지 않게 큐가 거절한다.
  function startUpload(targets: Array<{ file: File; path: string[] }>) {
    if (targets.length === 0) return
    if (!uploadQueue.start(targets, { kind: 'space', sid, folderId: folderId ?? null })) notifyUploadBusy()
  }

  // 만들기·업로드·놓기의 마지막 관문 — 단추를 숨기는 것과 별개로 핸들러에서 한 번 더 본다. 새 진입점이 생겨도
  // 휴지통 화면에서 보이지 않는 지금 폴더에 알림 없이 만들지 않고, 왜 안 되는지 알린다(WP-1167).
  function guardAddHere(): boolean {
    if (canAddHere) return true
    // 끌고 있는 동안 dragover 가 계속 와도 토스트는 하나만 남게 id 를 고정한다.
    // WP-2569: 지워졌거나 볼 수 없는 폴더라 막힌 것이면 휴지통 문구 대신 그 이유를 알린다.
    toast.message(
      listGone
        ? '찾을 수 없는 폴더에는 올리거나 만들 수 없어요.'
        : '휴지통 화면에서는 올리거나 만들 수 없어요. 폴더 보기로 돌아가 주세요.',
      { id: 'drive-add-blocked' },
    )
    return false
  }

  async function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    if (readOnly || !guardAddHere()) return
    // 올리는 중이면 트리를 읽기 전에 막는다 — 큰 폴더를 다 읽고 나서야 거절하지 않게.
    if (uploadQueue.busy) {
      notifyUploadBusy()
      return
    }
    const dropped = await readDroppedTree(e.dataTransfer.items)
    startUpload(dropped.map((d) => ({ file: d.file, path: d.relativePath })))
  }

  function onNewFolder() {
    if (!guardAddHere()) return
    nameDialogHandle?.open({ mode: 'create' })
  }
  // 업로드 파일 고르기 — 머리·빈 폴더 단추가 함께 쓴다.
  function openUploadPicker() {
    if (!guardAddHere()) return
    fileInput.current?.click()
  }
  // #589: 업로드 버튼으로 고른 파일(하나·여럿)도 끌어 놓기와 같은 큐로 올린다 — 진행·실패·취소는 모두 패널에 보인다(WP-1531).
  // 크기 초과도 큐가 요청 없이 그 파일의 실패 행으로 둔다(예전의 「파일 크기가 … 초과합니다」 토스트 대신).
  function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    startUpload(files.map((file) => ({ file, path: [] })))
  }

  // WP-216: 모바일 선택 모드 하단 일괄 작업 바 — 스크롤 영역 밖(페이지 맨 아래)에 둬 목록을 내려도 항상 보인다.
  // 셸은 탭바 위까지만 페이지를 그리므로 탭바와 겹치지 않는다. 드로워(embedded)는 셸 밖 전체폭 시트라 하단 안전영역을 직접 띄운다.
  // testid 는 데스크톱 툴바와 같다(둘 중 하나만 렌더).
  // 선택 막대가 떠 있는지 — 막대 그리기와 업로드 패널 위치(막대 위로 비키기)가 같은 조건을 쓴다.
  const mobileBulkBarShown = mobileSelecting && trash == null
  // 선택 막대가 떠 있으면 전역 업로드 패널을 그 위로 비킨다(언마운트 때 원복).
  useDriveUploadPanelLift(mobileBulkBarShown ? MOBILE_BULK_BAR_H : undefined)
  function renderMobileBulkBar() {
    if (!mobileBulkBarShown) return null
    const btn = 'flex min-h-11 items-center gap-1.5 rounded-md px-3 active:bg-accent disabled:opacity-50 [&_svg]:size-4'
    return (
      <div
        data-testid="bulk-toolbar"
        // WP-3161: 바에 이름을 줘 스크린리더가 어떤 묶음인지 읽게 한다(Tab 이동 바라 toolbar 가 아닌 group).
        role="group"
        aria-label="일괄 작업"
        data-mobile
        className={cn(
          'flex shrink-0 items-center gap-1 border-t bg-background px-2 py-1.5 text-sm shadow-[0_-2px_8px_rgb(0_0_0/0.06)]',
          embedded && 'pb-[calc(0.375rem+env(safe-area-inset-bottom))]',
        )}
      >
        <button
          type="button"
          data-testid="bulk-clear"
          onClick={onClearSelection}
          aria-label="선택 해제"
          className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground active:bg-accent"
        >
          <X className="size-5" aria-hidden />
        </button>
        <span className="px-1 font-medium">{selCount}개 선택</span>
        {!readOnlyRole && (
          <button
            type="button"
            data-testid="bulk-move"
            onClick={openBulkPicker}
            disabled={!!space?.archived}
            className={cn(btn, 'ml-auto')}
          >
            <FolderInput aria-hidden />
            이동
          </button>
        )}
        <button type="button" data-testid="bulk-zip" onClick={onBulkZip} className={btn}>
          <Download aria-hidden />
          ZIP
        </button>
        {!readOnlyRole && (
          <button
            type="button"
            data-testid="bulk-delete"
            onClick={onBulkDelete}
            disabled={!!space?.archived}
            className={cn(btn, 'text-destructive')}
          >
            <Trash2 aria-hidden />
            삭제
          </button>
        )}
      </div>
    )
  }

  // 줄 링크 작업(WP-1236) — 구성원용 앱 링크 복사(토스트에 「채팅으로 보내기」)와 앱 안으로 보내기. 외부 공유 링크(share)와 다르다.
  // 공간 주소를 아직 못 읽었으면(validSid 없음) 링크를 만들 수 없어 두지 않는다.
  function rowLinkActions(kind: 'file' | 'folder', path: (sid: number) => string, title: string): MobileSheetAction[] {
    if (validSid == null) return []
    const target: ShareTarget = { kind, url: appUrl(path(validSid)), title }
    return linkActionsFor(target)
  }

  // 별표 넣기·빼기(WP-1698) — 행 메뉴와 보기 창 단추가 함께 쓴다. 캐시는 훅이 낙관적으로 고치고 실패 토스트도 훅이 낸다.
  // 여기서는 보기 창 스냅숏용 값만 실패 때 되돌린다.
  async function setStar(kind: 'FILE' | 'FOLDER', id: number, starred: boolean) {
    if (validSid == null) return
    if (kind === 'FILE') setStarOverrides((m) => new Map(m).set(id, starred))
    const ok = await setDriveStar({ target: { kind, id }, spaceId: validSid, starred })
    if (!ok && kind === 'FILE') setStarOverrides((m) => new Map(m).set(id, !starred))
  }

  // 행 메뉴의 별표 항목(WP-1698) — 행의 starred 로 「별표」/「별표 빼기」를 고른다. 볼 수 있으면 누구나 쓴다(VIEWER·보관 공간 포함).
  function starAction(kind: 'FILE' | 'FOLDER', id: number, starred: boolean | undefined): MobileSheetAction {
    return starred
      ? { key: 'star', label: '별표 빼기', icon: <StarOff />, onSelect: () => void setStar(kind, id, false) }
      : { key: 'star', label: '별표', icon: <Star />, onSelect: () => void setStar(kind, id, true) }
  }

  // 행 작업 목록 — 휴대폰 ⋮ 시트(WP-216)·터치 태블릿 ⋯(WP-237)·데스크톱 hover 묶음(WP-363)이 모두 이 목록 하나를 쓴다.
  // 읽기 전용 공간(보관·보기 전용, WP-582)은 쓰기 작업, 원본 유실 파일은 바이트가 필요한 작업(다운로드·공유·복사)을 막는다.
  // 주의(WP-2880): 메모된 행은 rowEnv 가 새로 만들어질 때만 이 목록(라벨·비활성)을 다시 읽는다 — 여기서 새 화면 상태를 읽게 되면 rowEnv 의존성에도 더한다.
  function rowActionsFor(target: RowTarget): MobileSheetAction[] {
    // 폴더는 읽기 전용 여부 하나로 모두 막힌다. 파일 비활성 판정은 driveRowActions 순수 함수가 맡는다(단위 테스트로 지킴, WP-413).
    if (target.kind === 'folder') {
      const f = target.item
      // 공유 링크(WP-1538)는 파일과 같은 규칙 — VIEWER 는 visibleDriveRowActions 가 감추고, 보관 공간은 열어 둔다(모달이 안내).
      const off = driveFolderActionDisabled({ space })
      return visibleDriveRowActions([
        ...rowLinkActions('folder', (sid) => driveFolderPath(sid, f.id), f.name),
        starAction('FOLDER', f.id, f.starred),
        { key: 'share', label: '공유 링크', icon: <Link2 />, onSelect: () => setShareTarget({ kind: 'folder', id: f.id, name: f.name }), disabled: off.share },
        { key: 'rename', label: '이름 변경', icon: <Pencil />, onSelect: () => onRenameFolder(f.id, f.name), disabled: off.rename },
        { key: 'move', label: '이동', icon: <FolderInput />, onSelect: () => setPicker({ ...pickerOriginOf(f.parentId), mode: 'move', kind: 'folder', id: f.id, name: f.name }), disabled: off.move },
        { key: 'copy', label: '복사', icon: <Copy />, onSelect: () => setPicker({ ...pickerOriginOf(f.parentId), mode: 'copy', kind: 'folder', id: f.id, name: f.name }), disabled: off.copy },
        { key: 'delete', label: '삭제', icon: <Trash2 />, onSelect: () => onDeleteFolder(f.id), disabled: off.delete, destructive: true },
      ], readOnlyRole)
    }
    const f = target.item
    const off = driveFileActionDisabled({ space, missing: isDriveOriginalMissing(f) })
    // VIEWER 는 다운로드·버전 이력만(WP-602) — 순수 함수 visibleDriveRowActions 가 고른다.
    return visibleDriveRowActions([
      { key: 'download', label: '다운로드', icon: <Download />, onSelect: () => driveApi.downloadFile(f.id, f.name), disabled: off.download },
      ...rowLinkActions('file', (sid) => driveFilePath(sid, f.folderId, f.id), f.name),
      starAction('FILE', f.id, f.starred),
      { key: 'share', label: '공유 링크', icon: <Link2 />, onSelect: () => setShareTarget({ kind: 'file', id: f.id, name: f.name }), disabled: off.share },
      { key: 'rename', label: '이름 변경', icon: <Pencil />, onSelect: () => setRenameFile(f), disabled: off.rename },
      { key: 'move', label: '이동', icon: <FolderInput />, onSelect: () => setPicker({ ...pickerOriginOf(f.folderId), mode: 'move', kind: 'file', id: f.id, name: f.name, mimeType: f.mimeType }), disabled: off.move },
      { key: 'copy', label: '복사', icon: <Copy />, onSelect: () => setPicker({ ...pickerOriginOf(f.folderId), mode: 'copy', kind: 'file', id: f.id, name: f.name, mimeType: f.mimeType }), disabled: off.copy },
      { key: 'versions', label: '버전 이력', icon: <History />, onSelect: () => setVersionFile(f), disabled: off.versions },
      { key: 'delete', label: '삭제', icon: <Trash2 />, onSelect: () => onDeleteFile(f.id), disabled: off.delete, destructive: true },
    ], readOnlyRole)
  }

  function onRenameFolder(id: number, current: string) {
    nameDialogHandle?.open({ mode: 'rename', folderId: id }, current)
  }
  function onDeleteFolder(id: number) {
    askConfirm({
      title: '폴더 삭제',
      description: '폴더를 휴지통으로 보낼까요? 30일 후 자동 삭제됩니다.',
      actionLabel: '삭제',
      action: async () => {
        try {
          await driveApi.deleteFolder(id)
          invalidateQuota()
          await reloadAndClear()
          // 삭제도 이동·복사처럼 성공을 상태 영역(토스트)에 알리고, 트리거가 사라져 목록으로 초점을 돌린다(WP-2868).
          toast.success('폴더를 휴지통으로 보냈습니다')
          restoreFocusToList()
        } catch (e) {
          handleApiError(e, '폴더를 삭제하지 못했습니다.')
        }
      },
    })
  }
  function onDeleteFile(id: number) {
    askConfirm({
      title: '파일 삭제',
      description: '파일을 휴지통으로 보낼까요? 30일 후 자동 삭제됩니다.',
      actionLabel: '삭제',
      action: async () => {
        try {
          await driveApi.deleteFile(id)
          invalidateQuota()
          await reloadAndClear()
          // 삭제도 이동·복사처럼 성공을 상태 영역(토스트)에 알리고, 트리거가 사라져 목록으로 초점을 돌린다(WP-2868).
          toast.success('파일을 휴지통으로 보냈습니다')
          restoreFocusToList()
        } catch (e) {
          handleApiError(e, '파일을 삭제하지 못했습니다.')
        }
      },
    })
  }

  // WP-2536: 행 이벤트가 `누를 때의 최신 함수`를 부르게 하는 다리 — 행을 메모해도 낡은 클로저(옛 space·선택·뷰어)를 부르지 않는다.
  // ref 는 레이아웃 effect 에서 고친다 — 화면에 그려지기 전에 바뀌므로, 새로 그린 행을 누르는 순간 늘 그 렌더의 함수다.
  // (useLatest 의 일반 effect 는 그림 뒤에 돌아, 메모된 행이 다시 그려진 직후 그 틈에 누르면 직전 렌더 함수를 부를 수 있다.)
  const rowLive = useRef<{ openFile: (f: DriveFile) => void; openFolder: typeof openFolder; rowActionsFor: typeof rowActionsFor } | null>(null)
  useLayoutEffect(() => {
    rowLive.current = {
      openFile: (f: DriveFile) => (isDriveOriginalMissing(f) ? onUnavailableClick() : viewer.open(f)),
      openFolder,
      rowActionsFor,
    }
  })
  // 행 작업 목록 — 라벨·아이콘·비활성은 그대로 두고 onSelect 만 누를 때 최신 rowActionsFor 의 같은 key 작업을 부르게 바꾼다.
  function liveRowActions(target: RowTarget): MobileSheetAction[] {
    return rowActionsFor(target).map((a) => ({
      ...a,
      onSelect: () => rowLive.current?.rowActionsFor(target).find((x) => x.key === a.key)?.onSelect(),
    }))
  }

  // WP-2517: 이동·복사에 성공해 창을 닫고 목록을 다시 불러온 뒤 포커스를 잃었으면(행 ⋯ 메뉴의 행이 사라져 body 로 떨어짐) 목록 영역으로 돌린다.
  // 이미 다른 곳(대화상자·입력창 등)에 포커스가 있으면 건드리지 않는다.
  // 창이 닫히며 Radix 가 포커스를 트리거로 되돌리는 일(타이머)이 끝난 뒤 판정해야 하므로 한 틱 미룬다.
  // 목록 영역은 평소 포커스를 받지 않는다 — 돌려받는 순간에만 tabindex=-1 을 달고 포커스를 잃으면 뗀다
  // (늘 달아 두면 빈 곳 클릭이 body 대신 이 영역을 활성 요소로 만들어 body 를 「포커스 없음」으로 보는 다른 복구 로직을 어긋나게 한다).
  const listRegionRef = useRef<HTMLDivElement>(null)
  const setListRegion = useCallback((el: HTMLDivElement | null) => {
    listRegionRef.current = el
    setListScrollEl(el)
  }, [setListScrollEl])
  // 행이 따라잡은 뒤(rowsSettled)에만 판정한다 — 그 전엔 이동한 행이 아직 있어 포커스가 트리거에 남아 있다. 못 한 요청은 pending 으로 남겨 아래 효과가 잇는다.
  const focusRestorePending = useRef(false)
  const rowsSettledRef = useRef(true)
  // 확인 창이 아직 닫히는 동안 판정을 다시 미루는 최대 횟수(WP-2868) — 8회 × 50ms ≈ 400ms, Radix 종료 애니메이션(~300ms) 안에서 끝난다.
  const FOCUS_RESTORE_MAX_TRIES = 8
  const focusRestoreTries = useRef(0)
  // 판정 체인은 하나만 — 커밋이 잦을 때마다 타이머를 새로 걸면 횟수 기준 상한을 일찍 소진한다(WP-2868).
  const focusRestoreTimer = useRef<number | null>(null)
  // 초점을 잃었는지 — 본문이거나, 채널 「파일」 서랍처럼 대화상자 안에 그린 화면이면 그 대화상자 상자 자체일 때(WP-3557).
  // 초점을 가진 요소가 사라지면 Radix 가 초점을 대화상자 상자로 가져간다. 대화상자 안의 단추·입력에 있으면 사용자가 옮긴 것이라 잃은 것이 아니다.
  function isFocusLost() {
    return focusLost() || document.activeElement === listRegionRef.current?.closest('[role="dialog"]')
  }
  function focusListIfLost() {
    const region = listRegionRef.current
    if (region == null || !isFocusLost()) return
    region.setAttribute('tabindex', '-1')
    region.addEventListener('blur', () => region.removeAttribute('tabindex'), { once: true })
    region.focus()
  }
  // 이미 예약된 판정이 있으면 두 번째 체인을 만들지 않는다 — 기다리는 동안의 커밋은 이 체인 하나로 이어진다.
  function scheduleFocusFlush(delay: number) {
    if (focusRestoreTimer.current != null) return
    focusRestoreTimer.current = window.setTimeout(() => {
      focusRestoreTimer.current = null
      flushFocusRestore()
    }, delay)
  }
  // 기다리는 요청이 있고 행이 따라잡았을 때만 요청을 거두고 판정한다. 행이 낡았으면 요청을 남겨 따라잡는 커밋의 효과가 이어받는다.
  // 초점을 아직 잃지 않았으면(확인 창 단추·행 단추가 아직 살아 있으면) 마감까지 판정을 미룬다 — 그 시점에 판정하면 가드에 막혀
  // 패딩이 지워지고 곧 본문으로 떨어지는 순간을 놓친다(WP-2868: 영구삭제·휴지통 비우기). 초점이 다른 곳에 있으면 끝까지 안 건드린다.
  function flushFocusRestore() {
    if (!focusRestorePending.current || !rowsSettledRef.current) return
    if (!isFocusLost()) {
      if (focusRestoreTries.current < FOCUS_RESTORE_MAX_TRIES) {
        focusRestoreTries.current += 1
        scheduleFocusFlush(50)
      } else {
        focusRestorePending.current = false
      }
      return
    }
    focusRestorePending.current = false
    focusRestoreTries.current = 0
    focusListIfLost()
  }
  function restoreFocusToList() {
    focusRestorePending.current = true
    focusRestoreTries.current = 0
    scheduleFocusFlush(0)
  }
  // 선택 해제 — 막대가 사라지며 눌린 단추와 함께 초점이 body 로 떨어지므로, 목록 영역으로 돌려 키보드 사용자가 이어서 쓰게 한다(WP-3557).
  // 데스크톱의 「전체 선택」 체크 상자로 푸는 길은 누른 체크 상자가 남아 되돌릴 일이 없다.
  function onClearSelection() {
    clearSel()
    restoreFocusToList()
  }
  // 매 커밋 뒤 최신 따라잡음 여부를 기록하고, 기다리던 복구가 있으면 행이 따라잡은 이 커밋 뒤에 한 틱 미뤄 판정한다(Radix 포커스 복귀 타이머 뒤).
  useEffect(() => {
    rowsSettledRef.current = rowsSettled
    if (rowsSettled && focusRestorePending.current) scheduleFocusFlush(0)
  })
  // 화면이 사라지면 예약해 둔 판정 타이머를 끊는다 — 언마운트 뒤에 도는 판정은 아무것도 못하고 타이머만 남는다.
  useEffect(
    () => () => {
      if (focusRestoreTimer.current != null) window.clearTimeout(focusRestoreTimer.current)
    },
    [],
  )

  // 창에서 고른 위치 이름 — 다른 공간이면 그 공간 이름(WP-3318), 같은 공간이면 경로 끝 폴더, 루트면 공간 이름.
  function pickedTargetName(spaceId: number, path: string[]) {
    const other = spaceId === sid ? undefined : transferSpaces.find((s) => s.id === spaceId)
    if (other) return spaceDisplayName(other)
    return path[path.length - 1] ?? pickerRootLabel ?? '드라이브'
  }

  async function onPickTarget(targetId: number | null, spaceId: number, path: string[]) {
    if (!picker) return
    const { mode, kind, id } = picker
    // 같은 공간이면 대상 공간을 싣지 않는다.
    const targetSpaceId = spaceId === sid ? undefined : spaceId
    const items = itemSelection(kind, id)
    const name = pickedTargetName(spaceId, path)
    if (mode === 'move') {
      // 단건도 일괄 이동 API 로 — 창을 연 시점의 폴더에 아직 있을 때만 옮긴다(WP-3318).
      const moved = await moveItems(sid, { ...items, targetFolderId: targetId, targetSpaceId, expectedSource: { folderId: picker.folderId } })
      if (!moved.ok) {
        // 원래 위치가 바뀌었으면 같은 창으로는 다시 해도 실패하므로 닫고, 그 밖에는 다른 위치를 고를 수 있게 둔다.
        if (moved.sourceChanged) {
          setPicker((p) => (p === picker ? null : p))
          await reload()
          restoreFocusToList()
          return
        }
        refreshAfterFailedMove(targetSpaceId)
        // 정리를 기다리지 않아야 확정 잠금이 바로 풀린다(WP-3373). reload 를 먼저 불러야 정리의 조회가 진행 중인 재조회에 합류한다.
        void reload()
        void closeGonePicker(picker, items)
        return
      }
      // WP-2519: 창으로 옮긴 항목이 남은 끌어 옮기기 토스트의 항목과 겹치면 그 토스트를 닫는다(이유는 DRAG_MOVE_TOAST_ID 주석).
      // 복사는 원본이 그대로라 되돌리기가 여전히 맞아 닫지 않고, 실패하면 항목이 그대로라 여기까지 오지 않는다.
      if (dragMoveOverlaps(items)) toast.dismiss(DRAG_MOVE_TOAST_ID)
      // 재조회를 기다리지 않고 바로 알린다 — 느리거나 실패한 재조회가 성공 안내를 늦추거나 삼키지 않게(끌어 옮기기와 같다).
      notifyMoved({ items, name, originId: picker.folderId, targetId, targetSpaceId, revoked: moved.revoked })
    } else {
      try {
        // 복사는 같은 공간이어도 고른 공간을 싣는다(WP-3318) — 창을 연 사이 원본이 다른 공간으로 옮겨졌으면
        // 생략한 복사는 그 공간에 만들어져 완료 안내의 위치와 어긋난다.
        if (kind === 'file') await driveApi.copyFile(id, targetId, spaceId)
        else await driveApi.copyFolder(id, targetId, spaceId)
        // 성공했을 때만 완료를 상태 영역(토스트)에 알린다 — 실패는 아래에서 오류 토스트로 알린다.
        toast.success(copyToastMessage(1, name))
      } catch (e) {
        // 표준 토스트로 통일(기존 window.alert 대체) — 다른 mutation 과 피드백 일관성 확보.
        handleApiError(e, '이동/복사할 수 없는 위치입니다.')
        refreshSpacesIfDenied(e, targetSpaceId)
        // 실패하면 창을 둬 다른 위치를 고를 수 있게 하고, 목록만 다시 불러온다(선택 유지).
        // 기다리지 않아야 확정 잠금이 바로 풀린다(WP-3373).
        void reload()
        return
      } finally {
        // 다른 공간의 목록은 성공·실패 모두 다시 읽는다.
        void invalidateSpaceItems(targetSpaceId)
      }
    }
    // 요청 중에 닫고 새로 연 창은 닫지 않는다.
    setPicker((p) => (p === picker ? null : p))
    await reloadAndClear()
    restoreFocusToList()
  }

  // #82: 벌크 작업 공통 선택 body 생성.
  function selectionBody() {
    return { fileIds: [...visibleSelFiles], folderIds: [...visibleSelFolders] }
  }

  // 일괄 이동 창 열기 — 위치·본문을 지금 선택으로 굳힌다.
  function openBulkPicker() {
    setBulkPicker({ ...pickerOriginOf(folderId ?? null), body: selectionBody() })
  }

  async function onBulkZip() {
    try {
      await driveApi.downloadZip(sid, selectionBody())
    } catch (e) {
      handleApiError(e, 'ZIP 다운로드에 실패했습니다.')
    }
  }

  function onBulkDelete() {
    // window.confirm 대신 기존 단건 삭제와 동일한 confirmDialog AlertDialog 패턴으로 통일 (#82 폴리시).
    const body = selectionBody()
    const count = selCount
    askConfirm({
      title: '벌크 삭제',
      description: `선택한 ${count}개 항목을 휴지통으로 보낼까요? 30일 후 자동 삭제됩니다.`,
      actionLabel: '삭제',
      action: async () => {
        try {
          await driveApi.bulkDelete(sid, body)
          invalidateQuota()
          await reloadAndClear()
          // 삭제도 이동·복사처럼 성공을 상태 영역(토스트)에 알리고, 선택 바(트리거)가 사라져 목록으로 초점을 돌린다(WP-2868).
          toast.success(`${count}개 항목을 휴지통으로 보냈습니다`)
          restoreFocusToList()
        } catch (e) {
          handleApiError(e, '삭제에 실패했습니다.')
        }
      },
    })
  }

  // 이동 공통(WP-3318) — 행 메뉴·벌크 picker·끌어 옮기기·되돌리기가 함께 쓴다. 실패는 표준 토스트로 알린다.
  // expectedSource(WP-2522)는 꼭 보낸다 — 서버가 항목이 아직 그 폴더에 있을 때만 옮기고, 아니면 sourceChangedMessage 로 따로 알린다.
  // 목록 재조회는 호출측이 정한다(picker 는 선택 해제까지, 끌기는 토스트 먼저). revoked 는 끊긴 공유 링크 수(같은 공간은 0).
  async function moveItems(
    fromSpaceId: number,
    body: BulkMoveBody & { expectedSource: { folderId: number | null } },
    {
      errorMessage = '이동할 수 없는 위치입니다.',
      sourceChangedMessage = MOVE_SOURCE_CHANGED_MESSAGE,
      notFoundMessage,
    }: { errorMessage?: string; sourceChangedMessage?: string; notFoundMessage?: string } = {},
  ): Promise<{ ok: true; revoked: number } | { ok: false; sourceChanged: boolean }> {
    try {
      const result = await driveApi.bulkMove(fromSpaceId, body)
      return { ok: true, revoked: (result?.revokedExternalLinks ?? 0) + (result?.revokedInternalLinks ?? 0) }
    } catch (e) {
      const sourceChanged = extractApiErrorCode(e) === DRIVE_MOVE_SOURCE_CHANGED
      if (sourceChanged) toast.error(sourceChangedMessage)
      else if (notFoundMessage && isNotFoundError(e)) toast.error(notFoundMessage)
      else handleApiError(e, errorMessage)
      refreshSpacesIfDenied(e, body.targetSpaceId)
      return { ok: false, sourceChanged }
    }
  }

  // 다른 공간으로의 요청이 403·404 면 그 공간의 권한을 잃었을 수 있다(WP-3318) — 공간 목록을 다시 읽어 창의 후보에서 빠지게 한다.
  function refreshSpacesIfDenied(e: unknown, targetSpaceId: number | undefined) {
    if (targetSpaceId != null && isNotFoundOrForbiddenError(e)) void queryClient.invalidateQueries({ queryKey: driveKeys.spaces() })
  }

  // 창으로 옮기기가 실패해 창이 남을 때(행 메뉴·일괄 공통) 창이 보는 것을 다시 읽는다(WP-3318).
  // 다른 공간의 목록은 대상 폴더가 지워진 것을 알아채게, 공유 링크 수는 그사이 바뀌었을 수 있어서다.
  function refreshAfterFailedMove(targetSpaceId: number | undefined) {
    void invalidateSpaceItems(targetSpaceId)
    void queryClient.invalidateQueries({ queryKey: driveKeys.linkCountAll() })
  }

  // 공간의 목록 캐시 무효화(WP-3318) — reload() 는 지금 공간만이라 다른 공간은 따로 부른다. 대상이 없으면(같은 공간) 할 일 없음.
  async function invalidateSpaceItems(spaceId: number | undefined) {
    if (spaceId == null) return
    await queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(spaceId) })
  }

  // 되돌리기(끌기·다른 공간 이동 공통) — 옮긴 뒤 또 옮겨진 항목을 옛 폴더로 덮어쓰지 않게 expectedSource 를 보낸다(WP-2522).
  async function undoMove(fromSpaceId: number, body: Parameters<typeof moveItems>[1]) {
    const undone = await moveItems(fromSpaceId, body, {
      errorMessage: '되돌리지 못했습니다.',
      sourceChangedMessage: '그사이 다른 곳으로 옮겨져 되돌리지 않았습니다',
      // 다른 공간으로 가 버린 항목과 지워진 원래 폴더가 모두 404 라 둘을 함께 말한다.
      notFoundMessage: '그사이 옮겨졌거나 삭제되어 되돌리지 못했습니다',
    })
    // 되돌리기도 다른 공간 이동이면 그사이 새로 만든 공유 링크가 끊긴다 — 옮길 때와 같이 알린다.
    if (undone.ok) toast.success('되돌렸습니다', { description: undone.revoked > 0 ? REVOKED_LINKS_NOTICE : undefined })
    await Promise.all([reload(), invalidateSpaceItems(fromSpaceId === sid ? undefined : fromSpaceId)])
  }

  // 창(행 메뉴·일괄)으로 옮긴 뒤의 안내 — 다른 공간이면 「되돌리기」와, 공유 링크가 끊겼을 때 설명 줄을 붙인다(WP-3318).
  function notifyMoved(moved: {
    items: BulkSelection
    name: string
    originId: number | null
    targetId: number | null
    targetSpaceId: number | undefined
    revoked: number
  }) {
    const { items, name, originId, targetId, targetSpaceId, revoked } = moved
    const message = moveToastMessage(countMoveItems(items), name)
    if (targetSpaceId == null) {
      toast.success(message)
      return
    }
    void invalidateSpaceItems(targetSpaceId)
    toast.success(message, {
      description: revoked > 0 ? REVOKED_LINKS_NOTICE : undefined,
      action: {
        label: '되돌리기',
        onClick: () =>
          void undoMove(targetSpaceId, {
            ...items,
            targetFolderId: originId,
            targetSpaceId: sid,
            expectedSource: { folderId: targetId },
          }),
      },
    })
  }

  // 이동 실패 뒤 연 폴더를 새로 읽어 아직 있는 항목만 남긴다. 뒤로 가 다른 폴더를 보고 있을 수 있어 지금 목록이 아니라
  // 연 폴더를 읽는다. 판정할 수 없으면 null.
  async function stillListed(origin: number | null, body: BulkSelection) {
    let listing = EMPTY_ITEMS
    try {
      listing = await queryClient.fetchQuery({ ...driveItemsQueryOptions(sid, origin), staleTime: 0 })
    } catch (e) {
      // 연 폴더 자체가 없어졌으면 남은 항목이 없다. 그 밖의 조회 실패는 판정할 수 없다.
      if (origin == null || !isNotFoundOrForbiddenError(e)) return null
    }
    return keepListed(body, listing)
  }

  // 행 메뉴 이동 실패 뒤 — 항목이 연 폴더에서 사라졌으면 같은 창으로는 다시 해도 실패하므로 알리고 닫는다.
  async function closeGonePicker(opened: NonNullable<typeof picker>, items: BulkSelection) {
    const body = await stillListed(opened.folderId, items)
    // 그사이 같은 창에서 다시 확정했으면 그 요청의 결과에 맡긴다 — 성공할 이동을 「사라졌다」고 닫지 않는다(WP-3373).
    if (pickerSubmit.isLocked(opened)) return
    // 조회하는 사이 창을 닫았거나 새로 열었으면 이 창의 안내·초점 이동은 하지 않는다.
    if (!body || openPickerRef.current !== opened || countMoveItems(body) > 0) return
    // 연달아 실패한 두 정리가 같은 조회로 함께 끝나도 안내는 하나다.
    toast.message(MOVE_ITEMS_GONE_MESSAGE, { id: 'drive-move-items-gone' })
    setPicker(null)
    restoreFocusToList()
  }

  // 일괄 이동 실패 뒤 — 지워지거나 옮겨진 항목을 창에서 뺀다. 남겨 두면 다시 확정할 때마다 같은 실패가 난다. 남는 항목이 없으면 창을 닫는다.
  async function pruneBulkPicker(opened: NonNullable<typeof bulkPicker>) {
    const body = await stillListed(opened.folderId, opened.body)
    // 조회하는 사이 창을 닫았거나 새로 열었으면 이 창의 안내·초점 이동은 하지 않는다.
    if (!body || openBulkPickerRef.current !== opened) return
    const count = countMoveItems(body)
    if (count === countMoveItems(opened.body)) return
    if (count === 0) {
      toast.message(MOVE_ITEMS_GONE_MESSAGE)
      setBulkPicker(null)
      restoreFocusToList()
      return
    }
    setBulkPicker({ ...opened, body })
  }

  async function onBulkMoveTarget(targetId: number | null, spaceId: number, path: string[]) {
    if (!bulkPicker) return
    // 본문은 창을 연 시점의 선택 — 그사이 뒤로 가기로 화면 선택이 비어도 그대로 옮긴다.
    let { body } = bulkPicker
    // 연 폴더를 그대로 보고 있고 지금 목록을 믿을 수 있으면, 그사이 지워졌거나 옮겨진 항목은 뺀다 — 남겨 두면
    // 이동 전체가 실패하거나 다른 폴더에서 항목을 끌어온다. 전환 중·미로드 목록으로는 판정하지 않는다.
    if ((folderId ?? null) === bulkPicker.folderId && itemsQuery.data && !itemsQuery.isPlaceholderData) {
      body = keepListed(body, actualItems)
    }
    const count = countMoveItems(body)
    if (count === 0) {
      toast.message(MOVE_ITEMS_GONE_MESSAGE)
    } else {
      // 창이 열린 사이 다른 곳으로 옮겨진 항목을 끌어오지 않게, 아직 연 폴더에 있을 때만 옮기라고 보낸다.
      const targetSpaceId = spaceId === sid ? undefined : spaceId
      const moved = await moveItems(sid, {
        ...body,
        targetFolderId: targetId,
        targetSpaceId,
        expectedSource: { folderId: bulkPicker.folderId },
      })
      // 실패하면 창과 선택을 두고 목록을 다시 불러오며, 연 폴더에서 사라진 항목을 창에서 뺀다.
      // reload 를 먼저 불러야 정리의 조회가 진행 중인 재조회에 합류한다.
      if (!moved.ok) {
        refreshAfterFailedMove(targetSpaceId)
        await Promise.all([reload(), pruneBulkPicker(bulkPicker)])
        return
      }
      // 재조회를 기다리지 않고 바로 알린다(단건·끌어 옮기기와 같다).
      // WP-2519: 일괄 이동한 항목이 남은 끌어 옮기기 토스트의 항목과 겹치면 그 토스트를 닫는다(이유는 DRAG_MOVE_TOAST_ID 주석).
      if (dragMoveOverlaps(body)) toast.dismiss(DRAG_MOVE_TOAST_ID)
      notifyMoved({
        items: body,
        name: pickedTargetName(spaceId, path),
        originId: bulkPicker.folderId,
        targetId,
        targetSpaceId,
        revoked: moved.revoked,
      })
    }
    setBulkPicker((p) => (p === bulkPicker ? null : p))
    await reloadAndClear()
    restoreFocusToList()
  }

  // WP-364: 끌어 옮기기 묶음 — 잡은 행이 선택돼 있으면 보이는 선택 전체(폴더 먼저), 아니면 그 항목 하나.
  function resolveDragItems(lead: DriveDragItem): DriveDragItem[] {
    const selected: DriveDragItem[] = [
      ...viewItems.folders.filter((f) => visibleSelFolders.has(f.id)).map((f) => driveDragItem('folder', f)),
      ...viewItems.files.filter((f) => visibleSelFiles.has(f.id)).map((f) => driveDragItem('file', f)),
    ]
    return dragItemsFor(lead, selected)
  }

  // WP-364: 끌어 놓은 항목을 bulkMove 한 번으로 옮긴다(서버가 검증·전체 롤백). 성공하면 에픽 연결과 같은 결의 토스트 + 되돌리기.
  // 선택은 지우지 않는다 — 옮겨진 항목은 보이는 선택(visibleSel*)에서 저절로 빠지고, 선택 밖 행을 끌었을 땐 기존 선택을 지키는 게 맞다.
  // 끌어 옮기기 요청~재조회 동안 true — 그 사이 옛 행을 다시 끌어 두 이동이 경쟁하지 않도록 끌기를 잠시 끈다.
  const [dragMoving, setDragMoving] = useState(false)
  async function onDragMove(dragged: DriveDragItem[], target: DriveDropData) {
    const body = {
      fileIds: dragged.filter((i) => i.kind === 'file').map((i) => i.id),
      folderIds: dragged.filter((i) => i.kind === 'folder').map((i) => i.id),
    }
    // 되돌리기 목적지 — 끈 항목은 모두 지금 보고 있는 폴더에 있다(placeholder 목록은 끌 수 없게 막았다).
    const from = folderId ?? null
    setDragMoving(true)
    if ((await moveItems(sid, { ...body, targetFolderId: target.folderId, expectedSource: { folderId: from } })).ok) {
      // WP-2519: 이 토스트가 가리키는 묶음을 기억해 창·일괄 이동이 겹치는 항목을 옮길 때만 닫게 한다.
      rememberDragMove(body)
      // 재조회를 기다리지 않고 바로 알린다 — 느린 재조회 동안 결과·되돌리기가 늦게 뜨지 않게.
      toast.success(moveToastMessage(dragged.length, target.name), {
        // 고정 id — 새 이동 토스트가 이전 것을 대체한다. 이전 토스트의 되돌리기가 남아 있으면 그 뒤에 다시 옮긴 항목을
        // 옛 폴더로 되돌려 최신 이동을 조용히 잃는다(에픽 이동의 「이후에 다시 옮겨져 되돌릴 수 없습니다」와 같은 보호).
        id: DRAG_MOVE_TOAST_ID,
        action: {
          label: '되돌리기',
          // WP-2522: 「아직 target 에 있어야」 한다는 기대를 보낸다.
          onClick: () => void undoMove(sid, { ...body, targetFolderId: from, expectedSource: { folderId: target.folderId } }),
        },
      })
    }
    await reload()
    setDragMoving(false)
  }

  // 휴지통을 여는 중인 요청(WP-3513) — 응답을 기다리는 사이 폴더·공간을 옮기거나 화면을 떠나면 버린다(뒤늦게 그 화면이 휴지통으로 바뀌지 않게).
  const trashRequestRef = useRef<symbol | null>(null)
  useEffect(() => () => { trashRequestRef.current = null }, [selLocation])
  async function openTrash() {
    const request = Symbol('trash')
    trashRequestRef.current = request
    // WP-63: 열 때마다 새로 조회(기존 동작) — staleTime 안의 캐시가 있으면 enabled 전환만으론
    // 재조회되지 않아 목록 화면에서 삭제한 항목이 빠진 옛 휴지통이 보이므로 먼저 리셋한다.
    // 조회에 성공했을 때만 휴지통 뷰로 전환한다 — 실패 후 trashOpen 이 남으면 이후 재조회(포커스·원격 무효화) 성공 시
    // 사용자 의도 없이 휴지통 뷰로 바뀌므로, fetchQuery(staleTime 0 = 항상 새로 조회)로 먼저 확인한 뒤 연다.
    try {
      await queryClient.fetchQuery({
        queryKey: driveKeys.trash(sid),
        queryFn: () => driveApi.listTrash(sid).then((r) => r.data),
        staleTime: 0,
        // 끊긴 채로도 바로 보내고 다시 시도 없이 실패로 끝낸다 — 멈춰 두거나 미루면 다시 연결될 때 갑자기 휴지통이 열린다(WP-3513).
        networkMode: 'always',
        retry: false,
      })
      if (trashRequestRef.current === request) trashParam.open('trash')
    } catch (e) {
      if (trashRequestRef.current === request) handleApiError(e, '휴지통을 불러오지 못했습니다.')
    }
  }
  // WP-63: 휴지통 액션 후 갱신 — 휴지통 쿼리를 무효화(재조회 완료까지 대기).
  // 되살리기가 「별표」 목록(WP-1698)에 행을 되돌리는 것은 resource.changed(drive) 규칙이 맞춘다(내 변경도 나에게 온다).
  async function reloadTrash() {
    await queryClient.invalidateQueries({ queryKey: driveKeys.trash(sid) })
  }
  function closeTrash() {
    trashParam.close()
    void reloadAndClear()
  }
  // 복원 실패 시 사용자에게 오류 피드백 제공 (try/catch 추가)
  async function onRestore(it: DriveTrashItem) {
    try {
      if (it.type === 'FOLDER') await driveApi.restoreFolder(it.id)
      else await driveApi.restoreFile(it.id)
      // 복원(untrash) 은 삭제의 역방향 — 쿼터 집계(TRASHED_AT IS NULL)에 다시 잡히므로
      // 사용량이 늘어난다. 삭제와 대칭으로 여기서도 무효화한다.
      invalidateQuota()
      await reloadTrash()
      // 복원도 이동·복사처럼 성공을 상태 영역(토스트)에 알리고, 행이 즉시 제거돼 목록으로 초점을 돌린다(WP-2868).
      toast.success(`${it.name}${objectParticle(it.name)} 휴지통에서 복원했습니다`)
      restoreFocusToList()
    } catch (e) {
      handleApiError(e, '복원하지 못했습니다.')
    }
  }
  function onPurge(it: DriveTrashItem) {
    askConfirm({
      title: '영구 삭제',
      description: `'${it.name}'${objectParticle(it.name)} 영구 삭제할까요? 되돌릴 수 없습니다.`,
      actionLabel: '영구삭제',
      action: async () => {
        try {
          if (it.type === 'FOLDER') await driveApi.purgeFolder(it.id)
          else await driveApi.purgeFile(it.id)
          await reloadTrash()
          // 삭제·복원처럼 성공을 상태 영역(토스트)에 알리고, 트리거(확인 창)가 사라져 목록으로 초점을 돌린다(WP-2868).
          toast.success(`${it.name}${objectParticle(it.name)} 영구 삭제했습니다`)
          restoreFocusToList()
        } catch (e) {
          handleApiError(e, '영구 삭제하지 못했습니다.')
        }
      },
    })
  }
  // WP-3676: 휴지통 행 단추도 rowLive 와 같은 방식의 다리를 쓴다 — 메모한 휴지통 목록(DriveTrashList)에 넘길 콜백은 참조가 고정이어야 하고,
  // 누를 때는 지금 공간의 함수를 불러야 한다(다른 공간의 휴지통으로 옮긴 뒤 복원하면 그 공간을 다시 불러온다).
  const trashActionsRef = useLatestLayout({ onRestore, onPurge })
  const restoreTrashItem = useCallback((it: DriveTrashItem) => void trashActionsRef.current.onRestore(it), [trashActionsRef])
  const purgeTrashItem = useCallback((it: DriveTrashItem) => trashActionsRef.current.onPurge(it), [trashActionsRef])
  function onEmptyTrash() {
    askConfirm({
      title: '휴지통 비우기',
      // 거르는 중에는 보이는 항목만 지우는 것으로 읽힐 수 있어, 가려진 것까지 모두 지운다고 알린다(WP-3676).
      description: `${trashFilterTerm ? '필터에 맞는 항목만이 아니라 휴지통의 ' : ''}모든 항목이 영구 삭제됩니다. 되돌릴 수 없습니다.`,
      actionLabel: '비우기',
      action: async () => {
        try {
          await driveApi.emptyTrash(sid)
          await reloadTrash()
          // 삭제·복원처럼 성공을 상태 영역(토스트)에 알리고, 트리거(확인 창)가 사라져 목록으로 초점을 돌린다(WP-2868).
          toast.success('휴지통을 비웠습니다')
          restoreFocusToList()
        } catch (e) {
          handleApiError(e, '휴지통을 비우지 못했습니다.')
        }
      },
    })
  }

  // 헤더 경로(§B-1, WP-979) — 데스크톱 풀페이지에서만 제목 자리에 둔다. 시작점은 공간(앱 이름 「드라이브」는 넣지 않는다).
  // 휴지통에서도 숨기지 않고 「공간 › 휴지통」으로 보인다.
  const headerPath = !isMobile && !embedded
  const spaceLabel = space?.name ?? '드라이브'
  // 본문 경로 줄(모바일·채널 서랍)은 시작점을 공간 이름이 아니라 「드라이브」로 보인다(헤더·서랍 제목이 공간을 이미 알려 준다).
  const rootLabel = headerPath ? spaceLabel : '드라이브'
  const pathItems: BreadcrumbItem[] =
    trash != null
      ? [{ key: 'root', label: spaceLabel, title: spaceLabel, onSelect: closeTrash, testId: 'drive-root' }, { key: 'mode', label: '휴지통', testId: 'drive-breadcrumb-mode' }]
      : [
          { key: 'root', label: rootLabel, title: rootLabel, onSelect: goRoot, testId: 'drive-root' },
          ...crumbs.map((c) => ({ key: `f-${c.id}`, label: c.name, title: c.name, onSelect: () => openFolder(c.id), testId: `drive-crumb-${c.id}` })),
        ]
  // 폴더 안인데 경로 끝이 지금 폴더가 아니면(옮긴 직후·조회 실패) 마지막 단계도 상위 단계다 — 지금 위치로 보이지 않는다(WP-3536·WP-3589).
  const pathMissing = browsing && folderId != null && currentCrumb == null
  // 폴더 단계는 끌어 놓을 곳이라 드롭 버튼으로 그린다(WP-364). 모드 단계는 기본 모양.
  // 현재 폴더도 같은 버튼이다 — 상위 폴더를 키보드로 눌러 지금 위치가 될 때 요소가 바뀌면 초점을 잃는다(WP-3589). 끌 때는 「놓을 수 없음」으로 흐려진다.
  const renderPathItem: BreadcrumbRenderItem = (item, { current, className }) => {
    if (item.key === 'mode') return null
    const id = item.key === 'root' ? null : Number(String(item.key).slice(2))
    // 휴지통의 공간 단계는 모드를 나가는 동작이라 놓을 곳이 아니다 — 기본 버튼으로 둔다.
    if (!browsing) return null
    return (
      <DriveCrumbDropButton
        folderId={id}
        name={String(item.title ?? '')}
        // 지금 위치를 다시 눌러 같은 주소가 이력에 쌓이지 않게 한다.
        // 휴지통을 받지 못한 동안(주소는 휴지통)에는 공간 단계가 휴지통을 나가는 단추라 남긴다.
        onClick={current && !trashOpen ? undefined : item.onSelect}
        aria-current={current ? 'page' : undefined}
        data-testid={item.testId}
        title={item.title}
        // 현재 자리의 모양은 글자 한 줄 높이라, 단추로 그릴 때는 줄 높이를 채워 누를 자리를 지킨다.
        // 줄 끝에서 말줄임되는 현재 자리는 드롭 버튼의 오른쪽 여유(4px)가 줄 밖으로 나가지 않게 뺀다.
        className={cn(className, 'self-stretch', current && 'mr-0 pr-0')}
      >
        {item.label}
      </DriveCrumbDropButton>
    )
  }

  // #588: 벌크 툴바 렌더 헬퍼.
  // 1개 이상 선택 시 표시. 모바일은 목록 위 인라인 대신 화면 하단 고정 바(renderMobileBulkBar)를 쓴다(WP-216).
  function renderBulkToolbar() {
    if (selCount === 0 || isMobile) return null
    return (
      <div
        data-testid="bulk-toolbar"
        // WP-3161: 모바일 바와 같은 이름의 묶음.
        role="group"
        aria-label="일괄 작업"
        className="mb-2 flex items-center gap-2 rounded bg-muted px-3 py-2 text-sm"
      >
        <span>선택 {selCount}개</span>
        {!readOnlyRole && (
          <button
            type="button"
            data-testid="bulk-move"
            onClick={openBulkPicker}
            disabled={!!space?.archived}
            className={cn(BULK_TOOLBAR_BTN, 'text-muted-foreground disabled:opacity-50')}
          >
            이동
          </button>
        )}
        <button
          type="button"
          data-testid="bulk-zip"
          onClick={onBulkZip}
          className={cn(BULK_TOOLBAR_BTN, 'text-primary')}
        >
          ZIP 다운로드
        </button>
        {!readOnlyRole && (
          <button
            type="button"
            data-testid="bulk-delete"
            onClick={onBulkDelete}
            disabled={!!space?.archived}
            className={cn(BULK_TOOLBAR_BTN, 'text-destructive disabled:opacity-50')}
          >
            삭제
          </button>
        )}
        <button
          type="button"
          data-testid="bulk-clear"
          onClick={onClearSelection}
          className={cn(BULK_TOOLBAR_BTN, 'ml-auto text-muted-foreground')}
        >
          선택 해제
        </button>
      </div>
    )
  }

  // #588: 전체선택 체크박스 렌더 헬퍼.
  // 대상 폴더/파일 id 목록을 인자로 받아 현재 뷰(거르기가 있으면 거른 폴더 목록) 기준으로 동작.
  function renderSelectAll(folderIds: number[], fileIds: number[]) {
    const total = folderIds.length + fileIds.length
    // 모바일은 체크박스를 선택 모드에서만 보이므로 전체선택도 그때만(WP-216).
    if (total === 0 || (isMobile && !mobileSelecting)) return null
    const allSelected = selCount > 0 && selCount === total
    return (
      // WP-2846: 행·열 머리와 같은 안쪽 여백(px-1)을 써야 전체선택 체크박스 x 가 행 체크박스와 맞는다.
      // WP-2873: 머리 줄(체크박스+「전체선택」 글자) 전체가 눌림 영역 — 컨테이너가 div 였어 label
      // 연결이 없어 글자를 눌러도 토글되지 않았다(글자 span 은 aria-hidden). min-h-6 −mt-0.5 ·mb-0.5
      // 로 박스만 24px(WCAG 2.2 최소 타깃)로 키우고 줄 높이·글자 세로 가운데는 그대로(WP-2737 방식).
      // w-fit: 목록 폭 전체를 먹지 않게 — 오른쪽 빈 곳을 눌러도 토글되면 안 된다(리뷰 후속).
      // select-none: 글자 더블클릭 때 선택 하이라이트가 남지게(리뷰 후속).
      <label className="mb-0.5 flex w-fit min-h-6 -mt-0.5 cursor-pointer select-none items-center gap-2 px-1 text-sm text-muted-foreground">
        <SelectAllCheckbox
          checked={allSelected}
          // 일부만 고르면 「일부 선택」(WP-1071) — 누르면 전체를 고른다
          indeterminate={selCount > 0 && !allSelected}
          onChange={() => {
            if (allSelected) {
              clearSel()
            } else {
              setSelFolders(new Set(folderIds))
              setSelFiles(new Set(fileIds))
            }
          }}
          data-testid="select-all"
          // 옆의 "전체선택" 텍스트가 label 로 연결되어 있지 않아 accessible name 이 비어있었다 (#800).
          aria-label={allSelected ? '전체 선택 해제' : '전체 선택'}
          // 모바일 크기(20px)는 renderRowCheck 행 체크박스와 같은 값 — 한쪽만 바꾸면 머리·행이 어긋난다.
          className={cn('h-4 w-4 shrink-0', isMobile && 'h-5 w-5')}
        />
        <span aria-hidden="true">전체선택</span>
      </label>
    )
  }

  // #799: 이름/크기/수정일 컬럼 헤더 — 탐색 목적 목록(공간 파일 목록)에만 적용.
  // 정렬 기능이 없으므로(스코프 밖) 순수 레이블 <span>만 사용 — 버튼/클릭 어포던스 금지.
  // 행의 값에는 DriveListRows 의 ColumnValue 가 같은 열 이름을 sr-only 로 붙인다 — 문구를 바꾸면 함께 바꾼다(WP-3160).
  function renderColumnHeader() {
    return (
      <div
        // 모바일은 크기·수정일을 이름 아래 둘째 줄로 내려 열 헤더가 맞지 않는다(WP-216).
        className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground max-lg:hidden"
        data-testid="drive-column-header"
      >
        <span className="w-4 shrink-0" aria-hidden="true" />
        <span className="w-8 shrink-0" aria-hidden="true" />
        <span className="flex-1">이름</span>
        {/* WP-3508: 목록이 좁으면 행의 크기·수정일 칸과 함께 숨긴다. */}
        <span className="w-20 shrink-0 text-right @max-md:hidden">크기</span>
        <span className="w-24 shrink-0 text-right @max-md:hidden">수정일</span>
      </div>
    )
  }

  // WP-2880: 행이 쓰는 화면 상태·동작 묶음 — 선택·강조는 빼고(껍데기 props) 행 출력을 바꾸는 값만 의존성에 둬, 선택이 바뀌어도 행 본문 메모가 산다.
  // 모바일 선택 모드 진입(mobileSelecting)에는 ⋮ 단추가 숨고 체크박스가 나타나야 하므로 의존성에 둔다.
  // 동작은 rowLive 로 누를 때의 최신 함수를 부르므로 렌더 함수(매 렌더 새 클로저)는 의존성에서 뺀다(WP-2536).
  const rowEnv = useMemo<DriveRowEnv>(
    () => ({
      isMobile,
      mobileSelecting,
      tabletRowMenu,
      toggleSel: (kind, id) =>
        kind === 'file' ? setSelFiles((s) => toggleSel(s, id)) : setSelFolders((s) => toggleSel(s, id)),
      openFolder: (id) => rowLive.current?.openFolder(id),
      openFile: (f) => rowLive.current?.openFile(f),
      rowActions: liveRowActions,
      openSheet: (target) => {
        setRowSheet(target)
        setRowSheetOpen(true)
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 렌더 함수는 rowLive 로 최신을 부르는 다리라 의존성이 아니다(WP-2536). space·readOnlyRole·validSid 는 작업 목록(rowActionsFor)을 바꾼다.
    [isMobile, mobileSelecting, tabletRowMenu, space, readOnlyRole, validSid],
  )

  // WP-529: 공간을 열 수 없으면 목록·업로드 대신 「찾을 수 없음」 상태 — 프로젝트·노트와 같은 ResourceErrorState.
  // 모든 훅 호출 뒤에서 분기한다(훅 순서 유지). 헤더는 남겨 모바일에서도 사이드바 시트로 다른 공간에 갈 수 있게 한다.
  if (spaceUnavailable) {
    return (
      <Page data-testid="drive-page">
        <Page.Header />
        {/* WP-3317: 주소가 파일·폴더를 가리키면 공간이 아니라 그 항목을 기준으로 알린다 — 다른 공간으로 옮겼을 수 있다. */}
        {locating ? (
          LOCATING_NOTICE
        ) : moved.status === 'error' ? (
          <LoadErrorState title={LOCATE_FAILED_TITLE} titleAs="h1" queries={[moved.query]} testId="drive-location-error" />
        ) : moved.status === 'notFound' ? (
          <ResourceErrorState
            icon={FolderX}
            title={previewId != null ? '파일을 찾을 수 없습니다' : '폴더를 찾을 수 없습니다'}
            titleAs="h1"
            description={`${previewId != null ? '파일이' : '폴더가'} 지워졌거나 볼 수 있는 권한이 없습니다.`}
            actionLabel="드라이브로"
            onAction={() => navigate('/drive')}
          />
        ) : (
          <ResourceErrorState
            icon={FolderX}
            title="드라이브 공간을 불러올 수 없습니다"
            titleAs="h1"
            description="요청한 공간이 존재하지 않거나 접근 권한이 없습니다."
            actionLabel="드라이브로"
            onAction={() => navigate('/drive')}
          />
        )}
      </Page>
    )
  }

  return (
    // 페이지 틀 — 헤더는 Page.Header, 본문(브레드크럼·드롭존 스크롤)은 화면이 소유하는 자체 레이아웃(padded=false).
    <Page data-testid="drive-page">
      {/* WP-3513: 끊김 안내 읽기 — 본문이 바뀌어도 남는 자리. 휴지통 화면·찾을 수 없는 폴더에서는 폴더 목록 안내가 없어 읽지 않는다. */}
      <ListPausedStatus paused={browsing && !listGone && listPaused} />
      {/* 보이는 제목 대신 브레드크럼이라, 스크린리더 제목 이동용 화면 이름을 숨은 h1 로 둔다(WP-816). */}
      {/* WP-364: 끌어 옮기기 — 헤더 경로·경로 줄과 목록이 같은 DndContext 안이어야 행을 경로로 끌어 놓을 수 있다(WP-979 — 헤더까지 감싼다).
          데스크톱(마우스)·쓰기 가능한 공간에서만. 모바일·터치 태블릿은 ⋯/시트의 「이동」을 쓴다(스크롤 제스처와 충돌). */}
      <DriveDndProvider
        // 공간 정보가 오기 전(null)엔 보관 여부를 몰라 켜지 않는다. 폴더 전환 중 이전 폴더 목록(placeholder)·이동 처리 중에도 끈다 —
        // 옛 행을 끌면 현재 폴더 기준의 판정·되돌리기 목적지가 어긋난다.
        enabled={!isMobile && !isCoarse && space != null && !space.archived && !readOnlyRole && !itemsQuery.isPlaceholderData && !dragMoving && !listGone}
        currentFolderId={folderId ?? null}
        resolveItems={resolveDragItems}
        onMove={(dragged, target) => void onDragMove(dragged, target)}
      >
      <Page.Header
        // 휴지통 화면은 숨은 h1 도 휴지통을 알린다(WP-3258) — 탭 제목과 같은 판정(trash).
        srTitle={srSuffix ? `드라이브 — ${srSuffix}` : '드라이브'}
        // WP-3514: 데스크톱 풀페이지 머리 줄은 이름 있는 컨테이너 — 480px 보다 좁으면 DriveHeaderButton 이 아이콘으로 줄어든다.
        // 모바일·채널 서랍에는 컨테이너가 없어 ⋯ 메뉴의 글자가 그대로 보인다.
        className={headerPath ? '@container/drive-header' : undefined}
        // 데스크톱 풀페이지는 경로를 제목 자리에(§B-1 「위치」, WP-979). 모바일·채널 서랍은 아래 경로 줄을 쓴다.
        leadingGrow={headerPath}
        leading={headerPath ? <Breadcrumb items={pathItems} currentMissing={pathMissing} renderItem={renderPathItem} aria-label="폴더 경로" data-testid="drive-breadcrumb" /> : undefined}
        // WP-1234 모바일 ⬆︎ — 폴더 링크. actions 는 모바일에서 ⋯ 메뉴가 되므로 🔗 는 데스크톱일 때만 actions 에 둔다.
        mobileShare={folderShareTarget && <ShareSheetButton target={folderShareTarget} />}
        actions={
          <>
            {/* WP-3100 헤더 단추 높이 통일 — 링크 복사는 className size-8 이 twMerge 로 기본 size-9(36px) 를 덮고, 새 폴더·업로드·휴지통은 원시 button(30·28px) 대신
                공용 Button(sm)=h-8(32px) 를 감싼 DriveHeaderButton 을 쓴다(WP-3514 — 좁으면 아이콘 단추). 업로드만 variant 를 넘기지 않아 기본 유색(bg-primary) 을 유지한다. */}
            {!isMobile && folderShareTarget && <CopyLinkButton target={folderShareTarget} className="size-8" />}
            {canCreateHere && (
              <DriveHeaderButton
                icon={FolderPlus}
                label="새 폴더"
                variant="outline"
                onClick={onNewFolder}
                data-testid="drive-new-folder"
                disabled={!!space?.archived}
              />
            )}
            {/* 업로드 중엔 휴지통 화면이어도 진행 표시를 남긴다 — 패널의 「취소」가 무엇을 취소하는지 보이게(WP-1101). 올리는 중이라 눌리지 않는다.
                진행률·취소는 오른쪽 아래 업로드 패널이 맡는다(WP-1531). */}
            {(canCreateHere || uploadQueue.busy) && (
              <DriveHeaderButton
                icon={Upload}
                label={uploadQueue.busy ? '업로드 중…' : '업로드'}
                busy={uploadQueue.busy}
                onClick={openUploadPicker}
                data-testid="drive-upload"
                disabled={uploadQueue.busy || !!space?.archived}
              />
            )}
            <input ref={fileInput} type="file" multiple hidden onChange={onUpload} data-testid="file-input" />
            <DriveHeaderButton
              icon={trash != null ? ArrowLeft : Trash2}
              label={trash != null ? '← 드라이브' : '휴지통'}
              variant="outline"
              onClick={trash != null ? closeTrash : openTrash}
              data-testid="trash-toggle"
            />
          </>
        }
      />
      {/* 본문 — 경로 줄 + 거르기 + 드롭존 스크롤. 행 여백은 페이지 여백(pageGutterClass) 축.
          경로 줄은 헤더에 경로가 없을 때(모바일·채널 서랍)의 브라우즈 모드에서만 — 항목이 많거나 폭이 모자라면 중간 폴더를
          「…」 메뉴로 접는다(WP-3536, 규칙은 헤더 경로와 같은 공용 Breadcrumb). */}
      <Page.Body padded={false} className="flex-col">
      {!headerPath && browsing && (
        // 여백·테두리는 바깥 줄에 둔다 — Breadcrumb 는 nav 폭으로 접기를 정한다. 높이도 이 줄이 정한다.
        <div className={cn('flex h-11 min-w-0 shrink-0 items-center border-b lg:h-9', pageGutterClass)}>
          <Breadcrumb
            variant="row"
            aria-label="폴더 경로"
            data-testid="drive-breadcrumb"
            items={pathItems}
            currentMissing={pathMissing}
            renderItem={renderPathItem}
          />
        </div>
      )}
      {/* WP-1356: 이 폴더 거르기 — 경로 줄 아래·목록 바로 위(데스크톱 풀페이지는 경로가 헤더에 있어 본문 첫 줄). 모바일도 같은 자리에 늘 보인다.
          남은 수는 거르기 글자가 있을 때만 오른쪽 끝에 「N개 중 M개」로, 바뀌면 role=status 로 읽힌다(디자인 시스템 05 「필터 줄」). */}
      {browsing && (
        <FilterLine
          data-testid="drive-filter-line"
          className={cn('shrink-0 border-b py-2', pageGutterClass)}
          keyword={
            <FilterInput
              placeholder="이름"
              aria-label="이 폴더 거르기"
              value={nameFilter}
              onChange={setNameFilter}
              inputTestId="drive-filter-input"
            />
          }
          end={
            // WP-2567·WP-3513: 목록을 불러오지 못했으면(실패·끊김) 「0개 중 0개」로 빈 폴더처럼 보이지 않게 건수를 숨긴다.
            filterTerm && !listUnavailable ? (
              <span role="status" className="text-sm text-muted-foreground" data-testid="drive-filter-count">
                {items.folders.length + items.files.length}개 중 {shownItems.folders.length + shownItems.files.length}개
              </span>
            ) : undefined
          }
        />
      )}
      {/* 휴지통 거르기(WP-3676) — 폴더 거르기와 같은 자리·모양. 목록은 이미 모두 받아 두어 화면에서 거른다. */}
      {trash != null && trash.length > 0 && (
        <FilterLine
          data-testid="drive-trash-filter-line"
          className={cn('shrink-0 border-b py-2', pageGutterClass)}
          keyword={
            <FilterInput
              placeholder="이름"
              aria-label="휴지통 거르기"
              value={trashFilter}
              onChange={setTrashFilter}
              inputRef={trashFilterRef}
              inputTestId="drive-trash-filter-input"
            />
          }
          end={
            trashCountText ? (
              // 낭독은 늘 떠 있는 아래 ResultStatus 가 맡는다 — 글자와 함께 생긴 live region 은 읽히지 않는다.
              <span className="text-sm text-muted-foreground" data-testid="drive-trash-filter-count">
                {trashCountText}
              </span>
            ) : undefined
          }
        />
      )}
      <div
        ref={setListRegion}
        // 이동·복사·선택 해제 뒤 포커스를 돌려받는 자리(restoreFocusToList 가 그때만 tabindex 를 단다, WP-2517·WP-3557).
        // 돌려받은 포커스가 키보드 사용자에게 보이도록 기본 outline 대신 focus-visible 링을 둔다(WCAG 2.4.7) — 스크롤 영역 안쪽에 그리려 inset.
        className={cn(
          'min-h-0 flex-1 overflow-y-auto py-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          pageGutterClass,
        )}
        style={{
          ...(uploadQueue.batch && floatingPanelHeight > 0 ? { paddingBottom: uploadPanelPadding(floatingPanelHeight, isMobile) } : null),
          ...(dragOver ? { outline: '2px solid var(--color-primary)', borderRadius: '0.375rem' } : null),
        }}
        data-testid="drive-dropzone"
        onDragOver={(e) => {
          e.preventDefault()
          // 놓아도 올리지 않는 곳(읽기 전용·휴지통 화면)이면 놓기 표시(테두리·커서)도 하지 않는다.
          if (!canDropHere) {
            e.dataTransfer.dropEffect = 'none'
            // 쓸 수 있는 공간인데 휴지통 화면이라 막히면 커서만 바뀌지 않게 이유를 알린다(WP-1167).
            if (!readOnly) guardAddHere()
            return
          }
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {/* #76: 보관된 채널에 연동된 공간 — 읽기 전용 배너. */}
        {space?.archived && (
          <div
            data-testid="drive-readonly-banner"
            className="mb-2 rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
          >
            보관된 채널의 공간입니다 — 읽기 전용입니다.
          </div>
        )}
        {/* WP-602: 보기 권한(VIEWER)만 있는 공간 — 쓰기 버튼이 없는 이유를 알린다. */}
        {!space?.archived && readOnlyRole && (
          <div
            data-testid="drive-viewer-banner"
            className="mb-2 rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
          >
            이 공간은 보기 권한만 있어 내려받기만 할 수 있습니다.
          </div>
        )}
        {trash != null ? (
          <div data-testid="trash-view">
            <div className="mb-2 flex items-center justify-between">
              {/* 구역 머리는 level 2 헤딩 — 화면 낭독기의 제목 이동으로 찾게 한다(WP-3258). 전역 h2 스타일은 없어(preflight 초기화) 모양은 className 그대로다. */}
              <h2 className="text-sm text-muted-foreground">휴지통 ({trash.length})</h2>
              {/* 휴지통 비우기는 EDITOR 이상(WP-602) — VIEWER 는 감추고, 보관 공간(편집자)은 보이되 막는다(WP-582). */}
              {trash.length > 0 && !readOnlyRole && (
                <button
                  type="button"
                  onClick={onEmptyTrash}
                  disabled={readOnly}
                  className="text-xs text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                  data-testid="empty-trash"
                >
                  휴지통 비우기
                </button>
              )}
            </div>
            {trash.length > 0 && shownTrash.length === 0 ? (
              // 거르기에 맞는 항목이 없음 — 휴지통은 비어 있지 않다. 상단 검색은 휴지통을 찾지 않아 「드라이브 전체에서 찾기」는 두지 않는다.
              <EmptyState
                icon={SearchX}
                title="조건에 맞는 항목이 없습니다"
                className="gap-2 px-4 py-12"
                testId="drive-trash-filter-empty"
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-1"
                    onClick={() => {
                      setTrashFilter('')
                      // 이 단추가 사라지며 초점이 body 로 떨어지지 않게 입력으로 잇는다(WP-2786 과 같은 규칙).
                      trashFilterRef.current?.focus()
                    }}
                    data-testid="drive-trash-filter-clear"
                  >
                    필터 지우기
                  </Button>
                }
              />
            ) : (
              <DriveTrashList
                items={shownTrash}
                canEdit={!readOnlyRole}
                readOnly={readOnly}
                // 채널 서랍은 데스크톱에서도 좁아 휴대폰처럼 두 줄로 그린다.
                stacked={isMobile || embedded}
                scrollEl={listScrollEl}
                // 거르기 글자도 위치에 넣는다 — 내려간 채 거르면 앞쪽 결과가 위에 가려지므로 맨 위부터 보인다.
                location={`${validSid}:trash:${trashFilterTerm}`}
                onRestore={restoreTrashItem}
                onPurge={purgeTrashItem}
              />
            )}
          </div>
        ) : (
          <>
            {/* #82/#588: 벌크 툴바 + 전체선택 — 전체선택은 거르기로 보이는 항목만 고른다(WP-1356, 숨은 항목이 일괄 작업에 섞이지 않게).
                목록을 불러오지 못했으면(실패·끊김) 항목이 비어(EMPTY_ITEMS) 둘 다 스스로 그리지 않는다. */}
            {renderBulkToolbar()}
            {renderSelectAll(
              viewItems.folders.map((f) => f.id),
              viewItems.files.map((f) => f.id),
            )}
            {/* WP-3508: 목록 폭 기준(@container) — 옆 패널이 열려 좁아지면 뷰포트와 무관하게 칸·인라인 단추를 접는다. */}
            <div className="@container" data-testid="drive-list-frame">
              {/* #799: 3열(이름/크기/수정일) 헤더 — 비인터랙티브 레이블(정렬 없음). 찾을 수 없는 폴더(listGone)면 다시 볼 행이 없으니
                  그리지 않는다(WP-2569). 다시 시도할 수 있는 실패(WP-2567)는 그대로 둔다 — 다시 시도 뒤 초점 이동이
                  오류 안내 앞 형제(이 헤더)를 기준으로 첫 행을 고른다. */}
              {!listGone && renderColumnHeader()}
              {/* WP-2567: 목록 조회 실패(데이터 없음)는 빈 폴더 대신 오류와 다시 시도로 보인다. 목록(ul) 밖 바로 앞에 두어
                  다시 시도가 성공하면 초점이 불러온 목록의 첫 행으로 간다(li 로 감싸면 함께 떨어져 초점을 잃는다). */}
              {listGone && locating ? (
                LOCATING_NOTICE
              ) : listGone && moved.status === 'error' ? (
                <LoadErrorState title={LOCATE_FAILED_TITLE} queries={[moved.query]} testId="drive-location-error" />
              ) : listGone ? (
                /* WP-2569: 404·403 은 다시 시도해도 같다 — 하위 폴더면 공간 처음으로, 공간 처음 목록이면 드라이브로 길을 낸다.
                   상위 폴더로는 보내지 않는다(그 폴더도 같이 지워졌는지 경로 조회도 404 라 알 수 없다). 길은 goneAction. */
                <div data-testid="drive-folder-not-found">
                  <ResourceErrorState
                    icon={FolderX}
                    title="폴더를 찾을 수 없습니다"
                    description="폴더가 지워졌거나 볼 수 있는 권한이 없습니다."
                    {...goneAction}
                  />
                </div>
              ) : (
                // WP-3513: 첫 조회 실패와 연결 끊김이 같은 안내다.
                listErrorProps && <LoadErrorState {...listErrorProps} testId="drive-items-error" />
              )}
              <DriveRowList
                items={rowItems}
                selectedFolders={visibleSelFolders}
                selectedFiles={visibleSelFiles}
                highlightedFileId={highlightedFileId}
                env={rowEnv}
                scrollEl={listScrollEl}
                location={selLocation}
                refreshing={!rowsReady}
              >
                {/* WP-1356: 거르기에 맞는 항목이 없음 — 폴더는 비어 있지 않다. 거르기를 풀거나, 하위 폴더·다른 공간까지 상단 검색(드라이브 탭)으로 찾는다.
                    「드라이브 전체에서 찾기」는 상단 검색이 찾을 수 있는 길이(MIN_SEARCH_ALL_LEN)일 때만 — 짧으면 팔레트가 아무것도 찾지 않는다. */}
                {filterTerm !== '' && !itemsQuery.isPlaceholderData && items.folders.length + items.files.length > 0 && shownItems.folders.length + shownItems.files.length === 0 && (
                  <li className="flex flex-col items-center gap-2 px-4 py-12 text-center" data-testid="drive-filter-empty">
                    <SearchX className={emptyStateIconClass} aria-hidden="true" />
                    <p className={emptyStateTitleClass}>조건에 맞는 항목이 없습니다</p>
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-3">
                      <Button variant="outline" size="sm" onClick={() => setNameFilter('')} data-testid="drive-filter-clear">
                        필터 지우기
                      </Button>
                      {filterTerm.length >= MIN_SEARCH_ALL_LEN && (
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => openSearchPalette({ q: filterTerm, app: 'drive' })}
                          data-testid="drive-search-all"
                        >
                          드라이브 전체에서 찾기
                        </Button>
                      )}
                    </div>
                  </li>
                )}
                {/* WP-63: 첫 조회 중(isLoading)엔 빈 폴더 문구를 숨긴다 — 폴더 이동 직후 거짓 "빈 폴더" 깜빡임 방지.
                    WP-2567·WP-3513: 조회가 실패했거나 끊겨 받지 못했으면(listUnavailable) 빈 폴더가 아니라 목록 앞 안내를 보인다. */}
                {!uploadingHere && !listUnavailable && !itemsQuery.isLoading && !itemsQuery.isPlaceholderData && items.folders.length === 0 && items.files.length === 0 && (
                  // 빈 폴더 empty state — DS §2.5: 아이콘+제목+설명+CTA 4요소. 이 폴더에 올리는 동안엔 곧 파일이 생길 폴더라 그리지 않는다(WP-1531).
                  <li
                    className="flex flex-col items-center gap-2 px-4 py-12 text-center"
                    data-testid="drive-empty-folder"
                  >
                    <FolderOpen className={emptyStateIconClass} />
                    <p className={emptyStateTitleClass}>이 폴더는 비어 있습니다</p>
                    {readOnlyRole && <p className={emptyStateDescriptionClass}>이 공간은 보기 권한만 있습니다</p>}
                    {/* WP-582: 읽기 전용 공간(보관·보기 전용)엔 올릴 수 없으니 업로드 권유(설명·CTA)를 뺀다. */}
                    {canDropHere && (
                      <>
                        <p className={emptyStateDescriptionClass}>파일을 업로드하거나 새 폴더를 만들어보세요</p>
                        {/* WP-2600: 올리기 전에 파일당 상한을 알린다. */}
                        <p className={emptyStateDescriptionClass} data-testid="drive-empty-upload-limit">{DRIVE_UPLOAD_LIMIT_TEXT}</p>
                        <Button type="button" variant="outline" size="sm" className="mt-1" onClick={openUploadPicker} data-testid="drive-empty-upload">
                          {/* 다른 빈 상태 CTA 와 같은 Button outline sm 로 맞춘다 — 아이콘은 Button 기본(size-4)이라 예전 평범한 버튼의 14px 보다 16px 로 커졌다. */}
                          <Upload />
                          업로드
                        </Button>
                      </>
                    )}
                  </li>
                )}
              </DriveRowList>
            </div>
          </>
        )}

        {picker && (
          <FolderPickerModal
            spaceId={sid}
            rootLabel={pickerRootLabel}
            title={picker.mode === 'move' ? '이동' : '복사'}
            subject={{ label: picker.name, kind: picker.kind, mimeType: picker.mimeType }}
            transfer={{
              spaces: transferSpaces,
              items: itemSelection(picker.kind, picker.id),
            }}
            action={picker.mode}
            {...pickerPath}
            currentFolderId={picker.folderId}
            disabledFolderIds={picker.kind === 'folder' ? [picker.id] : undefined}
            canCreateFolder={!readOnly}
            submitting={pickerSubmit.isSubmitting(picker)}
            onConfirm={(...args) => void pickerSubmit.submit(picker, () => onPickTarget(...args))}
            onClose={() => setPicker(null)}
          />
        )}
        {/* #82: 벌크 이동 picker — 선택 항목을 대상 폴더로 일괄 이동. */}
        {bulkPicker && (
          <FolderPickerModal
            spaceId={sid}
            rootLabel={pickerRootLabel}
            title="이동"
            subject={{ label: `${countMoveItems(bulkPicker.body)}개 항목`, kind: 'many' }}
            transfer={{ spaces: transferSpaces, items: bulkPicker.body }}
            action="move"
            {...bulkPickerPath}
            currentFolderId={bulkPicker.folderId}
            disabledFolderIds={bulkPicker.body.folderIds}
            canCreateFolder={!readOnly}
            submitting={pickerSubmit.isSubmitting(bulkPicker)}
            onConfirm={(...args) => void pickerSubmit.submit(bulkPicker, () => onBulkMoveTarget(...args))}
            onClose={() => setBulkPicker(null)}
          />
        )}
        {viewer.bundle && (
          <AttachmentViewer
            items={viewer.bundle.items}
            index={viewer.bundle.index}
            // 열린 상태의 open 은 replace 라 넘김이 히스토리를 쌓지 않는다.
            onIndexChange={viewer.onIndexChange}
            onClose={previewParam.close}
            defaultPanelOpen
            linkPath={previewLinkPath}
            onExternalShare={openPreviewShare}
            star={previewStar}
          />
        )}
        {/* 삭제·이동된 파일 딥링크 — 조용히 URL 을 고치지 않고 안내 후 닫기로 되돌린다(WP-208). */}
        {previewMissing && !locating && moved.status !== 'error' && !previewListError && (
          <ViewerNotFound onClose={previewParam.close} />
        )}
        {previewNotice && (
          <Dialog open onOpenChange={(open) => { if (!open) previewParam.close() }}>
            <DialogContent>
              <DialogTitle className="sr-only">{previewNotice.heading}</DialogTitle>
              <DialogDescription className="sr-only">{previewNotice.description}</DialogDescription>
              <LoadErrorState title={previewNotice.title} queries={[previewNotice.query]} testId={previewNotice.testId} />
            </DialogContent>
          </Dialog>
        )}
        {/* WP-216: 모바일 행 ⋮ 액션 시트 — 작업을 고르면 시트가 먼저 닫히고 기존 다이얼로그(이름 변경·이동·공유·삭제 확인)가 열린다. */}
        <MobileActionSheet
          open={rowSheetOpen}
          onClose={() => setRowSheetOpen(false)}
          title={rowSheet?.item.name ?? ''}
          actions={rowSheet ? rowActionsFor(rowSheet) : []}
          testId="drive-row-sheet"
        />
        {shareTarget && (
          <ShareLinkModal target={shareTarget} archived={!!space?.archived} onClose={() => setShareTarget(null)} />
        )}
        {/* 파일 이름 변경(WP-335) — 확장자 앞까지만 선택해 바로 타이핑하면 이름만 바뀐다(확장자도 직접 고칠 수 있음).
            실패(이름 중복 409 등)는 다이얼로그를 유지한 채 인라인으로 보인다. */}
        <RenameDialog
          open={renameFile != null}
          title="파일 이름 변경"
          inputLabel="파일 이름"
          description="파일의 새 이름을 입력하세요"
          initialValue={renameFile?.name ?? ''}
          confirmLabel="이름 변경"
          maxLength={255}
          initialSelection={(v) => [0, fileStemLength(v)]}
          onConfirm={async (name) => {
            if (!renameFile || name === renameFile.name) return
            await driveApi.renameFile(renameFile.id, name)
            // 목록 재조회는 기다리지 않는다 — 이름은 이미 바뀌었으니 재조회 실패를 이름 변경 실패로 보이지 않게(선택도 유지).
            void reload()
          }}
          onClose={() => setRenameFile(null)}
          extractError={(e) => extractApiError(e, '파일 이름을 변경하지 못했습니다.')}
        />
        {versionFile && (
          <VersionHistoryModal
            file={versionFile}
            open={!!versionFile}
            readOnly={readOnly}
            onClose={() => setVersionFile(null)}
            onChanged={() => {
              // 롤백은 새 버전을 만들어 파일 크기가 바뀔 수 있으므로 사용량도 함께 무효화 (#820).
              invalidateQuota()
              void reload()
            }}
          />
        )}
      </div>
      </Page.Body>
      </DriveDndProvider>
      {/* WP-3161: 선택 개수 안내 — 바와 무관하게 늘 마운트(같이 생긴 live region 은 읽히지 않는다). 고른 항목이 바뀌면 읽고(WP-3417), 거르기로 보이는 수만 바뀌면 다시 읽지 않고 문구만 소리 없이 맞춘다(WP-3395). */}
      <ResultStatus conditionKey={pickedKey} ready text={bulkSelectionAnnouncement(selCount)} testId="drive-bulk-status" />
      {/* 휴지통 거르기의 남은 수 안내(WP-3676) — 거르기 글자가 바뀌면 읽는다. */}
      <ResultStatus conditionKey={trashFilterTerm} ready text={trashCountText} testId="drive-trash-filter-status" />
      {renderMobileBulkBar()}

      {/* 폴더 이름 입력 다이얼로그 — 상태는 컴포넌트 안에 둔다(WP-2537: 열고 입력할 때 목록을 다시 그리지 않게). */}
      <DriveFolderNameDialog
        ref={setNameDialogHandle}
        submit={async (dialog, name) => {
          if (dialog.mode === 'create') await driveApi.createFolder(sid, folderId ?? null, name)
          else if (dialog.folderId != null) await driveApi.renameFolder(dialog.folderId, name)
        }}
        onDone={() => void reloadAndClear()}
      />

      {/* 파괴적 작업 확인 AlertDialog — 삭제/영구삭제/휴지통 비우기. window.confirm 대체 (#135). */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent data-testid="drive-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmDialog?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="drive-confirm-cancel">취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                // 대상이 남아 있으므로 닫히는 창을 다시 눌러도 실행하지 않는다(WP-3466).
                if (confirmOpen) void confirmDialog?.action()
              }}
              data-testid="drive-confirm-confirm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {confirmDialog?.actionLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  )
}
