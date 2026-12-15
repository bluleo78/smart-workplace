import { useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import {
  Copy,
  Download,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderX,
  History,
  Link2,
  MoreVertical,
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
import { Page, pageGutterClass } from '@/components/layout/Page'
import { type ResourceErrorAction, ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MobileActionSheet, type MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { TOUCH_ROW_TRIGGER, TouchRowActionsMenu } from '@/components/mobile/TouchRowActionsMenu'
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
import { RenameDialog } from '@/components/ui/rename-dialog'
import { StatusBadge } from '@/components/ui/status-badge'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'
import { useIsMobile } from '@/hooks/useIsMobile'
import { buildDriveContext } from '@/lib/aiScreenContext/builders/drive'
import { extractApiError, extractApiErrorCode, handleApiError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { appUrl, driveFolderPath } from '@/lib/appUrl'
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
import { isDriveSpaceReadOnly,spaceDisplayName } from '@/lib/driveSpaces'
import { fileStemLength } from '@/lib/fileName'
import { formatDateOnly, formatDateShort, formatFileSize } from '@/lib/formatters'
import { parseId } from '@/lib/historyParam'
import { failedWithoutData, useFailureKindWithoutData } from '@/lib/queryFailure'
import { MULTI_SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import type { ShareTarget } from '@/lib/shareTarget'
import { cn, objectParticle } from '@/lib/utils'

import { driveApi, type ShareTargetRef } from '../../api/drive'
import { DriveCrumbCurrent, DriveCrumbDropButton, DriveDndProvider } from '../../components/drive/DriveDnd'
import { DriveFolderNameDialog, type DriveFolderNameDialogHandle } from '../../components/drive/DriveFolderNameDialog'
import { DrivePressRow } from '../../components/drive/DrivePressRow'
import { DriveThumbnail } from '../../components/drive/DriveThumbnail'
import { FolderPickerModal } from '../../components/drive/FolderPickerModal'
import { RowOverflowMenu } from '../../components/drive/RowOverflowMenu'
import { ShareLinkModal } from '../../components/drive/ShareLinkModal'
import { useDriveUpload, useDriveUploadFloatingPanelHeight, useDriveUploadPanelLift } from '../../components/drive/upload/driveUploadContext'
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
import { useDriveItems } from '../../hooks/queries/useDriveItems'
import { useDriveSpace } from '../../hooks/queries/useDriveSpace'
import { useSetDriveStar } from '../../hooks/queries/useDriveStars'
import { useDriveTrash } from '../../hooks/queries/useDriveTrash'
import type { DriveFile, DriveFolder, DriveFolderPathSegment, DriveItemList, DriveTrashItem } from '../../types/drive'
import { readDroppedTree } from './folderUpload'
import { DRIVE_UPLOAD_LIMIT_TEXT } from './uploadLimit'
import { DRIVE_ROW_HIGHLIGHT_CLASS, useDriveRowHighlight } from './useDriveRowHighlight'
import { useFolderNavigation } from './useFolderNavigation'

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

// 데스크톱 행 hover 액션 묶음(폴더·파일 공용) — 평소엔 숨기고 hover·키보드 포커스(group-kbd)일 때만 보인다.
// ⋯ 메뉴가 열린 동안에도 보인다(has-data-[state=open]) — 메뉴가 열리면 바깥 포인터가 막혀 hover 가 풀리는데,
// 그때 트리거가 숨으면 메뉴가 기준점을 잃고 화면 왼쪽 위로 튄다(WP-335).
// display:none 이면 Tab 순간 blur 로 group-kbd 가 풀려 묶음이 사라지고 초점이 건너뛰어진다(body 로 떨어짐).
// 그래서 숨김은 폭 0·투명·포인터 차단으로만 한다(WP-1782, GroupTree WP-844 와 같은 규칙) — 버튼이 Tab 순서에 남는다.
// -ml-2 는 행의 gap-2 를 거둬, 숨은 동안에도 이름 폭이 달라지지 않게 한다.
const ROW_HOVER_ACTIONS =
  'flex w-0 -ml-2 overflow-hidden opacity-0 pointer-events-none items-center gap-0.5 ' +
  'group-hover:w-auto group-hover:ml-0 group-hover:overflow-visible group-hover:opacity-100 group-hover:pointer-events-auto ' +
  'group-kbd:w-auto group-kbd:ml-0 group-kbd:overflow-visible group-kbd:opacity-100 group-kbd:pointer-events-auto ' +
  'has-data-[state=open]:w-auto has-data-[state=open]:ml-0 has-data-[state=open]:overflow-visible has-data-[state=open]:opacity-100 has-data-[state=open]:pointer-events-auto'

/** 행 작업 대상 — 파일 또는 폴더 행. */
type RowTarget = { kind: 'file'; item: DriveFile } | { kind: 'folder'; item: DriveFolder }

// WP-363: 데스크톱 hover 묶음에 버튼으로 꺼내 둘 작업(rowActionsFor 의 key) — 나머지는 ⋯ 메뉴로 간다. label 은 인라인용 짧은 이름.
const ROW_INLINE_ACTIONS: Record<RowTarget['kind'], { key: string; label: string; testId?: string }[]> = {
  folder: [{ key: 'move', label: '이동' }],
  file: [
    { key: 'download', label: '다운로드' },
    { key: 'share', label: '공유', testId: 'share-link-btn' },
  ],
}

// WP-2522: 되돌리기 때 서버가 「그사이 항목이 다른 곳으로 옮겨짐」으로 거절하는 오류 코드.
const DRIVE_MOVE_SOURCE_CHANGED = 'DRIVE_MOVE_SOURCE_CHANGED'

// 「드라이브 전체에서 찾기」를 보일 거르기 글자 수(앞뒤 공백 제외) — 상단 검색 드라이브 탭이 이보다 짧으면 찾지 않는다(WP-1356).
const MIN_SEARCH_ALL_LEN = 2

// WP-63: 폴더 목록 미로드(조회 전·실패) 시 쓰는 빈 목록 — 매 렌더 새 객체를 만들지 않도록 모듈 상수로 둔다.
const EMPTY_ITEMS: DriveItemList = { folders: [], files: [] }

// WP-216: 모바일 행 둘째 줄 — 경로(또는 '폴더')·크기·수정일 중 있는 것만 ' · ' 로 잇는다(폴더는 크기 없음).
function metaLine(folderPath: string | null | undefined, sizeBytes: number | null, updatedAt: string): string {
  return [folderPath, sizeBytes == null ? null : formatFileSize(sizeBytes), formatDateOnly(updatedAt)]
    .filter(Boolean)
    .join(' · ')
}

// WP-1356: 이 폴더 거르기 — 이름에 거르기 글자가 들어간 폴더·파일만 남긴다(대소문자 무시 부분 일치). 빈 글자면 그대로 돌려준다.
function filterByName(list: DriveItemList, term: string): DriveItemList {
  if (!term) return list
  const t = term.toLowerCase()
  return {
    folders: list.folders.filter((f) => f.name.toLowerCase().includes(t)),
    files: list.files.filter((f) => f.name.toLowerCase().includes(t)),
  }
}

// 원소가 같으면 이전 Set 인스턴스를 그대로 돌려준다 — 거르기 입력마다 새 Set 이 만들어져 행 묶음(rowsJsx) 의존성이 바뀌는 것을 막는다.
function useSameMembers(next: Set<number>): Set<number> {
  // 렌더 중 state 조정 — ref 를 렌더에서 쓰지 않고, 원소가 달라졌을 때만 보관한 Set 을 바꾼다.
  const [kept, setKept] = useState(next)
  if (kept === next || (kept.size === next.size && [...next].every((id) => kept.has(id)))) return kept
  setKept(next)
  return next
}

// breadcrumb 접기 — 4개 초과면 [첫, null(…), 마지막2개]. null 은 생략 표식.
function collapseCrumbs(
  crumbs: DriveFolderPathSegment[],
): (DriveFolderPathSegment | null)[] {
  if (crumbs.length <= 4) return crumbs
  return [crumbs[0], null, crumbs[crumbs.length - 2], crumbs[crumbs.length - 1]]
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

// 목록 행(폴더·파일 공통)의 화면 밖 건너뛰기 — 화면 밖 행의 스타일·레이아웃·페인트 생략(모달이 열릴 때 문서 전체 계산에서 제외, WP-2533 선례).
// 추정 높이는 padding·border 를 뺀 내용 높이다(py-2 16px 은 따로 더해짐 — 데스크톱 아이콘 32px, 모바일 min-h-14 56px 에서 40px) — 크게 잡으면 그린 행이 줄어 「드라이브에서 열기」 스크롤 목표가 어긋난다(WP-1732). 포커스 윤곽이 잘리지 않게 clip 여유 4px.
const DRIVE_ROW_VISIBILITY_CLASS =
  '[content-visibility:auto] [contain-intrinsic-size:auto_32px] max-lg:[contain-intrinsic-size:auto_40px] [overflow-clip-margin:4px]'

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
  // 탭 제목 — 「{공간} · 드라이브」(WP-814).
  useDocumentTitle([space?.name, '드라이브'])
  // WP-602: 팀 공간 VIEWER — 쓰기 버튼(새 폴더·업로드·이동·삭제·공유 링크 등)을 감추고 읽기 동작만 둔다. 눌러도 서버가 403 이다.
  const readOnlyRole = isDriveViewer(space)
  // WP-529: 없는 공간·멤버가 아닌 공간(서버는 존재 은닉으로 404, 역할 미달 403)·숫자가 아닌 주소 — 빈 폴더 + 켜진 업로드로 보이면 안 된다.
  // 일시적 오류(네트워크·5xx)는 「접근 권한 없음」이 아니므로 기존 화면을 유지한다.
  const spaceStatus = axios.isAxiosError(spaceQuery.error) ? spaceQuery.error.response?.status : undefined
  const spaceUnavailable = spaceStatus === 404 || spaceStatus === 403 || validSid === undefined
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
  // 찾을 수 없음 안내의 길 — 하위 폴더면 공간 처음으로, 공간 처음 목록이면 드라이브로. 채널 서랍(embedded)의 공간 처음은
  // /drive 로 가면 채널 화면을 떠나므로 단추를 두지 않는다(WP-2569).
  const goneAction: ResourceErrorAction =
    folderId != null
      ? { actionLabel: '공간 처음으로', onAction: () => goRoot() }
      : embedded
        ? {}
        : { actionLabel: '드라이브로', onAction: () => navigate('/drive') }
  const items = listFailed ? EMPTY_ITEMS : (itemsQuery.data ?? EMPTY_ITEMS)
  // 선택 판정·빈 폴더 판정은 placeholder(이전 폴더) 가 아니라 실제 현재 폴더 데이터만 기준으로 한다.
  const actualItems = itemsQuery.isPlaceholderData ? EMPTY_ITEMS : items
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState<
    { mode: 'move' | 'copy'; kind: 'file' | 'folder'; id: number; name: string } | null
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
  // 폴더를 보고 있는지 — 휴지통 화면이 아니다. 경로 줄·거르기·만들기·놓기가 이 값 하나를 본다.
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
  const uploadingHere = uploadQueue.busy && batchRoot?.sid === sid && batchRoot.folderId === (folderId ?? null)

  const [dragOver, setDragOver] = useState(false)

  // #82: 멀티셀렉트 상태 — 선택된 파일/폴더 id 집합 + 벌크 이동 picker 가시성.
  const [selFiles, setSelFiles] = useState<Set<number>>(new Set())
  const [selFolders, setSelFolders] = useState<Set<number>>(new Set())
  const [bulkPicker, setBulkPicker] = useState(false)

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

  // 스페이스 전환은 사이드바 링크가 search 를 새로 써 ?view 가 함께 빠진다 — 휴지통이 다른 공간으로 따라가지 않는다(WP-208).

  // 화면에 그리는 목록 — 거르기가 있으면 이름이 맞는 항목만(WP-1356). 폴더 전환 중 placeholder(이전 폴더)도 같은 기준으로 거른다.
  const shownItems = useMemo(() => filterByName(items, filterTerm), [items, filterTerm])
  // WP-2792: 행 묶음(rowsJsx)이 그리는 목록만 한 박자 늦게 따라가게 한다. 폴더 6 + 파일 151 행을 한 번에 그리면 행당 훅·hover 묶음(⋯ 메뉴 Radix 루트)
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
  // 「드라이브에서 열기」 도착 강조(WP-1732) — ?highlight=<파일 id> 행을 잠시 강조하고 스크롤한 뒤 주소에서 지운다(뷰어는 열지 않는다).
  // 판정은 화면에 실제로 그린 행(거르기 뒤)으로, 캐시된 목록이면 재조회가 끝난 뒤에 한다(낡은 목록에 방금 옮긴 파일이 없을 수 있다).
  // 임베드(채널 파일 드로워)는 주소 규칙이 달라 판정하지 않는다(ready 거짓).
  const highlightedFileId = useDriveRowHighlight({
    // 강조 행으로 스크롤하려면 그 행이 DOM 에 있어야 하므로 행이 따라잡은 뒤(rowsSettled)에 판정한다.
    ready: !embedded && listSettled && rowsSettled,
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
    ready: listSettled,
    // 묶음 키는 언제나 driveFileItem 이 만든 `drive:{id}` — URL 에는 숫자 id 만 쓴다.
    openKey: (key) => {
      const parsed = parseViewerKey(key)
      if (parsed?.kind === 'drive') previewParam.open(String(parsed.id))
    },
  })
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
  const [rowSheet, setRowSheet] = useState<RowTarget | null>(
    null,
  )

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

  // WP-216: 모바일 행의 길게 누르기·탭 핸들러. 길게 누르면 그 항목을 선택(선택 모드 진입), 선택 모드 중엔 탭도 선택 토글.
  // 데스크톱은 빈 객체 — DrivePressRow 가 핸들러 없는 평범한 <li> 가 된다.
  function rowPress(kind: 'file' | 'folder', id: number) {
    if (!isMobile) return {}
    const toggle = () =>
      kind === 'file' ? setSelFiles((s) => toggleSel(s, id)) : setSelFolders((s) => toggleSel(s, id))
    return { onLongPress: toggle, onTap: mobileSelecting ? toggle : undefined }
  }

  // 행 체크박스 — 데스크톱은 항상, 모바일은 선택 모드에서만. 모바일은 탭을 받지 않고(pointer-events-none) 행 탭(rowPress)으로
  // 일원화한다: 체크박스 클릭을 행이 캡처에서 취소하면 브라우저가 checked 를 되돌려 표시와 상태가 어긋난다.
  function renderRowCheck(kind: 'file' | 'folder', id: number, name: string) {
    if (isMobile && !mobileSelecting) return null
    const selected = kind === 'file' ? visibleSelFiles : visibleSelFolders
    const setSel = kind === 'file' ? setSelFiles : setSelFolders
    return (
      <input
        type="checkbox"
        checked={selected.has(id)}
        onChange={() => setSel((s) => toggleSel(s, id))}
        // 체크박스에서 시작한 포인터가 행 끌어 옮기기(WP-364)로 이어지지 않게 한다(IssueListRow 와 동일).
        onPointerDown={(e) => e.stopPropagation()}
        data-testid={`select-${kind}-${id}`}
        aria-label={`${name} 선택`}
        className={cn('h-4 w-4 shrink-0', isMobile && 'pointer-events-none h-5 w-5')}
      />
    )
  }

  // 모바일 행 공통 클래스 — 길게 누를 때 iOS 텍스트 선택·콜아웃 억제, 선택 모드에서 선택된 행 강조(이슈 목록 선택 모드와 같은 MULTI_SELECTED_ROW_CLASS).
  function rowSelectedClass(kind: 'file' | 'folder', id: number) {
    if (!isMobile) return undefined
    const selected = (kind === 'file' ? visibleSelFiles : visibleSelFolders).has(id)
    return cn('select-none [-webkit-touch-callout:none]', mobileSelecting && selected && MULTI_SELECTED_ROW_CLASS)
  }

  // 모바일 행 둘째 줄 — 고정폭 크기·수정일 열 대신 이름 아래에 둔다. 보조 정보라 버튼의 접근 이름(=항목 이름)에서 뺀다.
  function renderMetaLine(text: string) {
    if (!isMobile) return null
    return (
      <span aria-hidden className="block truncate text-xs text-muted-foreground">
        {text}
      </span>
    )
  }

  // 파괴적 작업 확인 AlertDialog — 삭제/영구삭제/휴지통 비우기. window.confirm 대체 (#135).
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    description: string
    actionLabel: string
    action: () => Promise<void>
  } | null>(null)

  // breadcrumb 경로(루트→현재 폴더). folderId 가 있을 때 서버에서 폴더명 경로를 로드.
  const [crumbs, setCrumbs] = useState<DriveFolderPathSegment[]>([])

  // WP-63: 사용자 액션 후 목록 갱신 — 이 공간의 폴더 목록 캐시를 무효화한다.
  // 활성 쿼리의 재조회가 끝나야 resolve 하므로 호출측의 await 이후엔 기존처럼 최신 목록이 반영돼 있다.
  // 선택 해제는 여기서 하지 않는다(원격 무효화 재조회에서는 선택을 유지) — 액션 핸들러가 clearSel() 을 호출.
  // 「별표」 목록(WP-1698)은 여기서 무효화하지 않는다 — 내 변경도 resource.changed(drive) 가 나에게 돌아와 그 규칙이 함께 무효화한다.
  async function reload() {
    await queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(sid) })
  }

  // 사용자 액션 성공 후 공통 마무리 — 목록 재조회 완료를 기다린 뒤 선택을 비운다.
  async function reloadAndClear() {
    await reload()
    clearSel()
  }

  // 폴더 진입 시 조상 경로(폴더명) 로드. 루트(null)면 비움. 실패 시 빈 경로로 폴백.
  useEffect(() => {
    if (folderId == null) {
      setCrumbs([])
      return
    }
    let alive = true
    void driveApi
      .getFolderPath(folderId)
      .then(({ data }) => {
        if (alive) setCrumbs(data)
      })
      .catch(() => {
        if (alive) setCrumbs([])
      })
    return () => {
      alive = false
    }
  }, [folderId])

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
    counts:
      itemsQuery.data && !itemsQuery.isPlaceholderData && !listFailed
        ? { folders: itemsQuery.data.folders.length, files: itemsQuery.data.files.length }
        : null,
  })

  // WP-1234 지금 보는 폴더 — 데스크톱 🔗·모바일 ⬆︎·⇧⌘, 가 폴더 링크를 쓴다. 채널 서랍(embedded)은 채널 화면이 주인이라,
  // 휴지통은 폴더가 아니라 두지 않는다. 미리보기가 열리면 뷰어가 파일을 overlay 층으로 등록해 폴더(page)보다 이긴다.
  const folderTitle = crumbs.at(-1)?.name ?? space?.name
  const folderShareTarget = useMemo<ShareTarget | null>(
    () =>
      // WP-2569 지워졌거나 볼 수 없는 폴더는 링크 복사·공유 대상에서 뺀다 — 죽은 폴더 주소를 내놓지 않는다.
      !embedded && validSid != null && folderTitle != null && !trashOpen && !listGone
        ? { kind: 'folder', url: appUrl(driveFolderPath(validSid, folderId ?? null)), title: folderTitle }
        : null,
    [embedded, validSid, folderTitle, trashOpen, folderId, listGone],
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

  // 올리는 중에 또 올리려 하면 — 첫 배치의 컨트롤러를 덮어쓰지 않도록 막고 끝난 뒤 다시 하라고 알린다(Review Focus 1).
  // 끌고 있는 동안 여러 번 와도 토스트는 하나만 남게 id 를 고정한다.
  function notifyUploadBusy() {
    toast.message('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.', { id: 'drive-upload-busy' })
  }

  // WP-1531: 배치를 시작한다 — 자리는 지금 공간·폴더. 이미 올리는 중이면 큐가 거절한다.
  function startUpload(targets: Array<{ file: File; path: string[] }>) {
    if (targets.length === 0) return
    if (!uploadQueue.start(targets, { sid, folderId: folderId ?? null })) notifyUploadBusy()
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
        data-mobile
        className={cn(
          'flex shrink-0 items-center gap-1 border-t bg-background px-2 py-1.5 text-sm shadow-[0_-2px_8px_rgb(0_0_0/0.06)]',
          embedded && 'pb-[calc(0.375rem+env(safe-area-inset-bottom))]',
        )}
      >
        <button
          type="button"
          data-testid="bulk-clear"
          onClick={clearSel}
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
            onClick={() => setBulkPicker(true)}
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

  // WP-216: 모바일 행 ⋮ 버튼 — 44px 터치 영역. 선택 모드에선 체크박스가 대신하므로 호출처가 숨긴다.
  function renderRowMore(name: string, testKey: string, onOpen: () => void) {
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${name} 더보기`}
        data-testid={`drive-row-more-${testKey}`}
        className={cn('-my-1', TOUCH_ROW_TRIGGER)}
      >
        <MoreVertical className="size-5" aria-hidden />
      </button>
    )
  }

  // WP-237: 터치 태블릿 행 ⋯ — 휴대폰 ⋮ 와 같은 testid·같은 작업 목록을 드롭다운으로 연다.
  function renderTabletRowMenu(name: string, testKey: string, actions: MobileSheetAction[]) {
    return (
      <TouchRowActionsMenu
        title={name}
        testId={`drive-row-more-${testKey}`}
        itemTestId={(key) => `drive-row-action-${key}`}
        triggerClassName="-my-1"
        actions={actions}
      />
    )
  }

  // 데스크톱 행 hover 묶음 — rowActionsFor 목록을 인라인 버튼(ROW_INLINE_ACTIONS)과 ⋯ 메뉴로 나눠 그린다.
  // 같은 목록에서 나누므로 비활성 조건이 한곳에만 있고, 삭제는 ⋯ 맨 아래 구분선 밑에 놓인다(WP-363).
  // 호버 또는 키보드 포커스(focus-visible)일 때만 노출 — focus-within 이면 터치 탭으로도 열려 좁은 폭에서 이름 버튼이 접힌다(WP-207/208).
  function renderHoverActions(target: RowTarget) {
    const name = target.item.name
    const actions = liveRowActions(target)
    // VIEWER 의 폴더처럼 할 수 있는 작업이 없으면 묶음 자체를 그리지 않는다(WP-602).
    if (actions.length === 0) return null
    const inline = ROW_INLINE_ACTIONS[target.kind]
    const overflow = actions.filter((a) => !inline.some((i) => i.key === a.key))
    return (
      <div
        className={ROW_HOVER_ACTIONS}
        {...(target.kind === 'file' ? { 'data-file-actions': '' } : { 'data-folder-actions': '' })}
      >
        {inline.map(({ key, label, testId }) => {
          const a = actions.find((x) => x.key === key)
          return a && (
            <Button
              key={key}
              variant="ghost"
              size="xs"
              onClick={a.onSelect}
              disabled={a.disabled}
              aria-label={`${name} ${a.label}`}
              data-testid={testId}
            >
              {label}
            </Button>
          )
        })}
        {overflow.length > 0 && <RowOverflowMenu triggerAriaLabel={`${name} 더보기`} items={overflow} />}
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
        { key: 'move', label: '이동', icon: <FolderInput />, onSelect: () => setPicker({ mode: 'move', kind: 'folder', id: f.id, name: f.name }), disabled: off.move },
        { key: 'copy', label: '복사', icon: <Copy />, onSelect: () => setPicker({ mode: 'copy', kind: 'folder', id: f.id, name: f.name }), disabled: off.copy },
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
      { key: 'move', label: '이동', icon: <FolderInput />, onSelect: () => setPicker({ mode: 'move', kind: 'file', id: f.id, name: f.name }), disabled: off.move },
      { key: 'copy', label: '복사', icon: <Copy />, onSelect: () => setPicker({ mode: 'copy', kind: 'file', id: f.id, name: f.name }), disabled: off.copy },
      { key: 'versions', label: '버전 이력', icon: <History />, onSelect: () => setVersionFile(f), disabled: off.versions },
      { key: 'delete', label: '삭제', icon: <Trash2 />, onSelect: () => onDeleteFile(f.id), disabled: off.delete, destructive: true },
    ], readOnlyRole)
  }

  function onRenameFolder(id: number, current: string) {
    nameDialogHandle?.open({ mode: 'rename', folderId: id }, current)
  }
  function onDeleteFolder(id: number) {
    setConfirmDialog({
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
    setConfirmDialog({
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

  // WP-2536: 행 이벤트가 `누를 때의 최신 함수`를 부르게 하는 다리 — 행 묶음을 useMemo 로 감싸도 낡은 클로저(옛 space·선택·뷰어)를 부르지 않는다.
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
  // 행이 따라잡은 뒤(rowsSettled)에만 판정한다 — 그 전엔 이동한 행이 아직 있어 포커스가 트리거에 남아 있다. 못 한 요청은 pending 으로 남겨 아래 효과가 잇는다.
  const focusRestorePending = useRef(false)
  const rowsSettledRef = useRef(true)
  // 확인 창이 아직 닫히는 동안 판정을 다시 미루는 최대 횟수(WP-2868) — 8회 × 50ms ≈ 400ms, Radix 종료 애니메이션(~300ms) 안에서 끝난다.
  const FOCUS_RESTORE_MAX_TRIES = 8
  const focusRestoreTries = useRef(0)
  // 판정 체인은 하나만 — 커밋이 잦을 때마다 타이머를 새로 걸면 횟수 기준 상한을 일찍 소진한다(WP-2868).
  const focusRestoreTimer = useRef<number | null>(null)
  function focusListIfLost() {
    const region = listRegionRef.current
    const active = document.activeElement
    if (region == null || (active != null && active !== document.body)) return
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
  // 초점이 아직 본문이 아니면(확인 창 단추·행 단추가 아직 살아 있으면) 마감까지 판정을 미룬다 — 그 시점에 판정하면 가드에 막혀
  // 패딩이 지워지고 곧 본문으로 떨어지는 순간을 놓친다(WP-2868: 영구삭제·휴지통 비우기). 초점이 다른 곳에 있으면 끝까지 안 건드린다.
  function flushFocusRestore() {
    if (!focusRestorePending.current || !rowsSettledRef.current) return
    const active = document.activeElement
    if (active != null && active !== document.body) {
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

  // 창에서 고른 대상 폴더 이름 — 경로 끝 폴더, 루트면 공간 이름.
  function pickedTargetName(path: string[]) {
    return path[path.length - 1] ?? pickerRootLabel ?? '드라이브'
  }

  async function onPickTarget(targetId: number | null, _spaceId: number, path: string[]) {
    if (!picker) return
    const { mode, kind, id } = picker
    let ok = false
    try {
      if (kind === 'file') {
        if (mode === 'move') await driveApi.moveFile(id, targetId)
        else await driveApi.copyFile(id, targetId)
      } else {
        if (mode === 'move') await driveApi.moveFolder(id, targetId)
        else await driveApi.copyFolder(id, targetId)
      }
      ok = true
      // WP-2519: 창으로 옮긴 항목이 남은 끌어 옮기기 토스트의 항목과 겹치면 그 토스트를 닫는다(이유는 DRAG_MOVE_TOAST_ID 주석).
      // 복사는 원본이 그대로라 되돌리기가 여전히 맞아 닫지 않고, 실패하면 항목이 그대로라 catch 로 가 여기까지 오지 않는다.
      if (mode === 'move' && dragMoveOverlaps({ fileIds: kind === 'file' ? [id] : [], folderIds: kind === 'folder' ? [id] : [] })) {
        toast.dismiss(DRAG_MOVE_TOAST_ID)
      }
      // 재조회를 기다리지 않고 바로 알린다 — 느리거나 실패한 재조회가 성공 안내를 늦추거나 삼키지 않게(끌어 옮기기와 같다).
      // 성공했을 때만 완료를 상태 영역(토스트)에 알린다 — 실패는 아래에서 오류 토스트로 알린다.
      const name = pickedTargetName(path)
      toast.success(mode === 'move' ? moveToastMessage(1, name) : copyToastMessage(1, name))
    } catch (e) {
      // 표준 토스트로 통일(기존 window.alert 대체) — 다른 mutation 과 피드백 일관성 확보.
      handleApiError(e, '이동/복사할 수 없는 위치입니다.')
    } finally {
      setPicker(null)
      await reloadAndClear()
      if (ok) restoreFocusToList()
    }
  }

  // #82: 벌크 작업 공통 선택 body 생성.
  function selectionBody() {
    return { fileIds: [...visibleSelFiles], folderIds: [...visibleSelFolders] }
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
    setConfirmDialog({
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

  // 일괄 이동 공통 — 벌크 picker·끌어 옮기기·되돌리기가 함께 쓴다. 실패는 표준 토스트로 알리고 false.
  // 목록 재조회는 호출측이 정한다(picker 는 선택 해제까지, 끌기는 토스트 먼저).
  // expectedSource(WP-2522)를 주면 서버가 항목이 아직 그 폴더에 있을 때만 옮기고, 아니면 거절 사유를 따로 알린다.
  async function moveItems(
    body: { fileIds: number[]; folderIds: number[] },
    targetFolderId: number | null,
    errorMessage = '이동할 수 없는 위치입니다.',
    expectedSource?: { folderId: number | null },
  ): Promise<boolean> {
    try {
      await driveApi.bulkMove(sid, { ...body, targetFolderId, expectedSource })
      return true
    } catch (e) {
      if (extractApiErrorCode(e) === DRIVE_MOVE_SOURCE_CHANGED) toast.error('그사이 다른 곳으로 옮겨져 되돌리지 않았습니다')
      else handleApiError(e, errorMessage)
      return false
    }
  }

  async function onBulkMoveTarget(targetId: number | null, _spaceId: number, path: string[]) {
    // 개수는 호출 시점 선택 수 — 재조회 뒤엔 옮겨진 항목이 선택에서 빠져 0 이 된다.
    const count = selCount
    const body = selectionBody()
    const ok = await moveItems(body, targetId)
    // 재조회를 기다리지 않고 바로 알린다(단건·끌어 옮기기와 같다).
    // WP-2519: 일괄 이동한 항목이 남은 끌어 옮기기 토스트의 항목과 겹치면 그 토스트를 닫는다(이유는 DRAG_MOVE_TOAST_ID 주석). 실패하면 그대로 둔다.
    if (ok) {
      if (dragMoveOverlaps(body)) toast.dismiss(DRAG_MOVE_TOAST_ID)
      toast.success(moveToastMessage(count, pickedTargetName(path)))
    }
    setBulkPicker(false)
    await reloadAndClear()
    if (ok) restoreFocusToList()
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
    if (await moveItems(body, target.folderId)) {
      // WP-2519: 이 토스트가 가리키는 묶음을 기억해 창·일괄 이동이 겹치는 항목을 옮길 때만 닫게 한다.
      rememberDragMove(body)
      // 재조회를 기다리지 않고 바로 알린다 — 느린 재조회 동안 결과·되돌리기가 늦게 뜨지 않게.
      toast.success(moveToastMessage(dragged.length, target.name), {
        // 고정 id — 새 이동 토스트가 이전 것을 대체한다. 이전 토스트의 되돌리기가 남아 있으면 그 뒤에 다시 옮긴 항목을
        // 옛 폴더로 되돌려 최신 이동을 조용히 잃는다(에픽 이동의 「이후에 다시 옮겨져 되돌릴 수 없습니다」와 같은 보호).
        id: DRAG_MOVE_TOAST_ID,
        action: {
          label: '되돌리기',
          onClick: () => {
            // WP-2522: 옮긴 뒤 다른 곳으로 또 옮겨진 항목을 옛 폴더로 덮어쓰지 않도록 「아직 target 에 있어야」 한다는 기대를 보낸다.
            void moveItems(body, from, '되돌리지 못했습니다.', { folderId: target.folderId }).then((ok) => {
              if (ok) toast.success('되돌렸습니다')
              return reload()
            })
          },
        },
      })
    }
    await reload()
    setDragMoving(false)
  }

  async function openTrash() {
    // WP-63: 열 때마다 새로 조회(기존 동작) — staleTime 안의 캐시가 있으면 enabled 전환만으론
    // 재조회되지 않아 목록 화면에서 삭제한 항목이 빠진 옛 휴지통이 보이므로 먼저 리셋한다.
    // 조회에 성공했을 때만 휴지통 뷰로 전환한다 — 실패 후 trashOpen 이 남으면 이후 재조회(포커스·원격 무효화) 성공 시
    // 사용자 의도 없이 휴지통 뷰로 바뀌므로, fetchQuery(staleTime 0 = 항상 새로 조회)로 먼저 확인한 뒤 연다.
    try {
      await queryClient.fetchQuery({
        queryKey: driveKeys.trash(sid),
        queryFn: () => driveApi.listTrash(sid).then((r) => r.data),
        staleTime: 0,
      })
      trashParam.open('trash')
    } catch (e) {
      handleApiError(e, '휴지통을 불러오지 못했습니다.')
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
    setConfirmDialog({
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
  function onEmptyTrash() {
    setConfirmDialog({
      title: '휴지통 비우기',
      description: '모든 항목이 영구 삭제됩니다. 되돌릴 수 없습니다.',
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
  const pathItems: BreadcrumbItem[] =
    trash != null
      ? [{ key: 'root', label: spaceLabel, title: spaceLabel, onSelect: closeTrash, testId: 'drive-root' }, { key: 'mode', label: '휴지통', testId: 'drive-breadcrumb-mode' }]
      : [
          { key: 'root', label: spaceLabel, title: spaceLabel, onSelect: goRoot, testId: 'drive-root' },
          ...crumbs.map((c) => ({ key: `f-${c.id}`, label: c.name, title: c.name, onSelect: () => openFolder(c.id), testId: `drive-crumb-${c.id}` })),
        ]
  // 폴더 단계(공간·상위 폴더)는 끌어 놓을 곳이라 드롭 버튼으로, 현재 폴더는 드래그 중 흐려지는 글자로 그린다(WP-364). 모드 단계는 기본 모양.
  const renderPathItem: BreadcrumbRenderItem = (item, { current, className }) => {
    if (item.key === 'mode') return null
    const id = item.key === 'root' ? null : Number(String(item.key).slice(2))
    // 루트에 있을 때의 공간 단계는 예전처럼 드롭 버튼으로 둔다 — 루트에서 끌면 「놓을 수 없음」으로 흐려진다.
    if (current && id != null) {
      return (
        <DriveCrumbCurrent aria-current="page" title={item.title} data-testid={item.testId} className={className}>
          {item.label}
        </DriveCrumbCurrent>
      )
    }
    // 휴지통의 공간 단계는 모드를 나가는 동작이라 놓을 곳이 아니다 — 기본 버튼으로 둔다.
    if (!browsing) return null
    return (
      <DriveCrumbDropButton
        folderId={id}
        name={String(item.title ?? '')}
        onClick={item.onSelect}
        aria-current={current ? 'page' : undefined}
        data-testid={item.testId}
        title={item.title}
        className={className}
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
        className="mb-2 flex items-center gap-2 rounded bg-muted px-3 py-2 text-sm"
      >
        <span>선택 {selCount}개</span>
        {!readOnlyRole && (
          <button
            type="button"
            data-testid="bulk-move"
            onClick={() => setBulkPicker(true)}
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
          onClick={clearSel}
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
        <span className="w-20 shrink-0 text-right">크기</span>
        <span className="w-24 shrink-0 text-right">수정일</span>
      </div>
    )
  }

  // WP-2536: 행 묶음 메모 — 미리보기를 열면 ?preview URL 만 바뀌어 DrivePage 가 다시 그려지는데, 행 수백 개를 매번 다시 만들면 클릭이 느리다.
  // 의존성에는 행 출력을 바꾸는 값만 둔다. 행 안 이벤트·작업 메뉴는 rowLive 로 누를 때의 최신 함수를 부르므로 렌더 함수(매 렌더 새 클로저)는 뺀다.
  const rowsJsx = useMemo(
    () => (
      <>
        {rowItems.folders.map((f) => (
          <DrivePressRow
            key={`folder-${f.id}`}
            {...rowPress('folder', f.id)}
            dragItem={driveDragItem('folder', f)}
            data-testid={`drive-row-folder-${f.id}`}
            className={cn(
              // 파일 행·열 헤더(px-1)와 같은 안쪽 여백 — 이름 칸이 같은 x 에서 시작하고 모바일 아이콘·⋮ 세로줄도 맞는다.
              'group flex items-center gap-2 px-1 py-2 max-lg:min-h-14',
              DRIVE_ROW_VISIBILITY_CLASS,
              rowSelectedClass('folder', f.id),
            )}
          >
            {/* #82: 폴더 행 체크박스 — 멀티셀렉트용. 모바일은 선택 모드에서만 보인다(WP-216). */}
            {renderRowCheck('folder', f.id, f.name)}
            {/* 폴더 아이콘 — lucide Folder SVG로 파일 아이콘(DriveThumbnail)과 일관성 유지 */}
            <Folder className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden />
            <button
              type="button"
              onClick={() => rowLive.current?.openFolder(f.id)}
              className="min-w-0 flex-1 text-left text-sm hover:underline"
            >
              {/* WP-2736: 말줄임으로 잘린 이름을 호버 title 로 전체 읽게 한다(홈·이슈·프로젝트 목록 WP-2727·2728·2731 과 같은 방식). */}
              <span className="block truncate" title={f.name}>{f.name}</span>
              {renderMetaLine(metaLine('폴더', null, f.updatedAt))}
            </button>
            {f.starred && <StarredMark testId={`drive-row-starred-folder-${f.id}`} />}
            {/* #799: 폴더 행 — 크기 없음, 수정일만 표시. */}
            <span className="w-20 shrink-0 text-right text-xs text-muted-foreground max-lg:hidden">—</span>
            <span className="w-24 shrink-0 text-right text-xs text-muted-foreground max-lg:hidden">
              {formatDateOnly(f.updatedAt)}
            </span>
            {isMobile ? (
              // VIEWER 도 폴더 링크 작업(링크 복사·채팅·이슈로 보내기, WP-1236)이 있어 ⋮/⋯ 를 그린다(쓰기 작업은 rowActionsFor 가 뺀다).
              !mobileSelecting && renderRowMore(f.name, `folder-${f.id}`, () => setRowSheet({ kind: 'folder', item: f }))
            ) : tabletRowMenu ? (
              renderTabletRowMenu(f.name, `folder-${f.id}`, liveRowActions({ kind: 'folder', item: f }))
            ) : (
              renderHoverActions({ kind: 'folder', item: f })
            )}
          </DrivePressRow>
        ))}
        {rowItems.files.map((f) => (
          <DrivePressRow
            key={`file-${f.id}`}
            {...rowPress('file', f.id)}
            dragItem={driveDragItem('file', f)}
            data-testid={`drive-row-file-${f.id}`}
            data-highlighted={highlightedFileId === f.id ? 'true' : undefined}
            className={cn(
              'group flex items-center gap-2 rounded px-1 py-2 hover:bg-accent/40 max-lg:min-h-14',
              DRIVE_ROW_VISIBILITY_CLASS,
              // 도착 강조(WP-1732) — data-highlighted="true" 동안만 켜지는 키프레임(움직임 줄이기면 고정 배경).
              DRIVE_ROW_HIGHLIGHT_CLASS,
              rowSelectedClass('file', f.id),
            )}
          >
            {/* #82: 파일 행 체크박스 — 멀티셀렉트용. 모바일은 선택 모드에서만 보인다(WP-216). */}
            {renderRowCheck('file', f.id, f.name)}
            <DriveThumbnail fileId={f.id} category={f.category} mimeType={f.mimeType} name={f.name} available={!isDriveOriginalMissing(f)} />
            <button
              type="button"
              onClick={() => rowLive.current?.openFile(f)}
              className={cn(
                'min-w-0 flex-1 text-left text-sm',
                isDriveOriginalMissing(f) ? 'text-muted-foreground' : 'hover:underline',
              )}
            >
              {/* WP-2736: 파일 행도 같은 이유로 이름에 title 을 단다(원본 유실 행 포함). */}
              <span className="block truncate" title={f.name}>{f.name}</span>
              {renderMetaLine(metaLine(null, f.sizeBytes, f.updatedAt))}
            </button>
            {f.starred && <StarredMark testId={`drive-row-starred-file-${f.id}`} />}
            {/* #739: 원본 유실 배지 — 중립 경고 스타일(StatusBadge warning), AI 마커 계열(AiSignalBadge) 아님. */}
            {isDriveOriginalMissing(f) && (
              <StatusBadge type="warning" data-testid="missing-blob-badge" className="shrink-0">
                원본 유실
              </StatusBadge>
            )}
            {/* 버전 뱃지 — 버전이 2개 이상일 때만 표시(#79) */}
            {f.versionCount > 1 && (
              <span
                className="rounded bg-muted px-1 text-xs text-muted-foreground"
                data-testid="version-badge"
              >
                v{f.versionCount}
              </span>
            )}
            {/* #799: 3열 — 크기/수정일. 모바일은 이름 아래 둘째 줄로 대신한다. */}
            <span className="w-20 shrink-0 text-right text-xs text-muted-foreground max-lg:hidden">
              {formatFileSize(f.sizeBytes)}
            </span>
            <span className="w-24 shrink-0 text-right text-xs text-muted-foreground max-lg:hidden">
              {formatDateOnly(f.updatedAt)}
            </span>
            {/* 행 액션 — 휴대폰은 ⋮ 시트(WP-216), 터치 태블릿은 ⋯ 드롭다운(WP-237), 데스크톱은 hover 묶음(WP-363). */}
            {isMobile ? (
              !mobileSelecting && renderRowMore(f.name, `file-${f.id}`, () => setRowSheet({ kind: 'file', item: f }))
            ) : tabletRowMenu ? (
              renderTabletRowMenu(f.name, `file-${f.id}`, liveRowActions({ kind: 'file', item: f }))
            ) : (
              renderHoverActions({ kind: 'file', item: f })
            )}
          </DrivePressRow>
        ))}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 렌더 함수는 rowLive 로 최신을 부르는 다리라 의존성이 아니다(WP-2536).
    [rowItems, isMobile, mobileSelecting, tabletRowMenu, visibleSelFiles, visibleSelFolders, highlightedFileId, space, readOnlyRole, validSid],
  )

  // WP-529: 공간을 열 수 없으면 목록·업로드 대신 「찾을 수 없음」 상태 — 프로젝트·노트와 같은 ResourceErrorState.
  // 모든 훅 호출 뒤에서 분기한다(훅 순서 유지). 헤더는 남겨 모바일에서도 사이드바 시트로 다른 공간에 갈 수 있게 한다.
  if (spaceUnavailable) {
    return (
      <Page data-testid="drive-page">
        <Page.Header />
        <ResourceErrorState
          icon={FolderX}
          title="드라이브 공간을 불러올 수 없습니다"
          titleAs="h1"
          description="요청한 공간이 존재하지 않거나 접근 권한이 없습니다."
          actionLabel="드라이브로"
          onAction={() => navigate('/drive')}
        />
      </Page>
    )
  }

  return (
    // 페이지 틀 — 헤더는 Page.Header, 본문(브레드크럼·드롭존 스크롤)은 화면이 소유하는 자체 레이아웃(padded=false).
    <Page data-testid="drive-page">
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
        srTitle={space?.name ? `드라이브 — ${space.name}` : '드라이브'}
        // 데스크톱 풀페이지는 경로를 제목 자리에(§B-1 「위치」, WP-979). 모바일·채널 서랍은 아래 경로 줄을 쓴다.
        leadingGrow={headerPath}
        leading={headerPath ? <Breadcrumb items={pathItems} renderItem={renderPathItem} aria-label="폴더 경로" data-testid="drive-breadcrumb" /> : undefined}
        // WP-1234 모바일 ⬆︎ — 폴더 링크. actions 는 모바일에서 ⋯ 메뉴가 되므로 🔗 는 데스크톱일 때만 actions 에 둔다.
        mobileShare={folderShareTarget && <ShareSheetButton target={folderShareTarget} />}
        actions={
          <>
            {!isMobile && folderShareTarget && <CopyLinkButton target={folderShareTarget} />}
            {canCreateHere && (
              <button
                type="button"
                onClick={onNewFolder}
                data-testid="drive-new-folder"
                disabled={!!space?.archived}
                className="rounded border px-2 py-1 text-sm hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                새 폴더
              </button>
            )}
            {/* 업로드 중엔 휴지통 화면이어도 진행 표시를 남긴다 — 패널의 「취소」가 무엇을 취소하는지 보이게(WP-1101). 올리는 중이라 눌리지 않는다.
                진행률·취소는 오른쪽 아래 업로드 패널이 맡는다(WP-1531). */}
            {(canCreateHere || uploadQueue.busy) && (
              <button
                type="button"
                onClick={openUploadPicker}
                data-testid="drive-upload"
                disabled={uploadQueue.busy || !!space?.archived}
                className="rounded bg-primary px-2 py-1 text-sm text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {uploadQueue.busy ? '업로드 중…' : '업로드'}
              </button>
            )}
            <input ref={fileInput} type="file" multiple hidden onChange={onUpload} data-testid="file-input" />
            <button
              type="button"
              onClick={trash != null ? closeTrash : openTrash}
              className="rounded border px-2 py-1 text-sm hover:bg-accent/50"
              data-testid="trash-toggle"
            >
              {trash != null ? '← 드라이브' : '휴지통'}
            </button>
          </>
        }
      />
      {/* breadcrumb 행 — 브라우즈 모드(휴지통 아님)에서만. 폴더명 경로, 깊으면 … 접기.
          한 줄 고정(whitespace-nowrap+overflow-hidden) — 긴 폴더명이 줄바꿈되면 h-9 를 넘쳐 위 헤더 밑으로
          잘린다(좁은 드로워·모바일). 넘치면 세그먼트가 min-w-0·truncate 로 말줄임된다. */}
      {/* 본문 — 브레드크럼 줄 + 드롭존 스크롤. 행 여백은 페이지 여백(pageGutterClass) 축. */}
      <Page.Body padded={false} className="flex-col">
      {!headerPath && browsing && (
        <nav
          aria-label="폴더 경로"
          className={cn('flex h-11 min-w-0 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap border-b text-sm lg:h-9', pageGutterClass)}
          data-testid="drive-breadcrumb"
        >
          <DriveCrumbDropButton
            folderId={null}
            name="드라이브"
            onClick={goRoot}
            data-testid="drive-root"
            className={cn('shrink-0 self-stretch', folderId == null ? 'font-semibold' : 'text-primary hover:underline')}
          >
            드라이브
          </DriveCrumbDropButton>
          {collapseCrumbs(crumbs).map((c, i, arr) =>
            c == null ? (
              <span key="ellipsis" className="flex shrink-0 items-center gap-1 text-muted-foreground">
                <span>/</span>
                <span>…</span>
              </span>
            ) : i === arr.length - 1 ? (
              // 현재 폴더 — 조상(shrink-[4])보다 덜 줄어들어(shrink 1) 이름을 최대한 지킨다. 전체 이름은 title 로.
              <span key={c.id} className="flex min-w-0 items-center gap-1">
                <span className="shrink-0 text-muted-foreground">/</span>
                <DriveCrumbCurrent className="truncate font-semibold" title={c.name} data-testid={`drive-crumb-${c.id}`}>
                  {c.name}
                </DriveCrumbCurrent>
              </span>
            ) : (
              // 조상 폴더 — 먼저 줄어들고 모바일에선 최대 폭(max-w-40)도 제한해 현재 폴더에 자리를 양보한다(데스크톱은 넘칠 때만 줄어듦).
              <span key={c.id} className="flex min-w-0 max-w-40 shrink-[4] items-center gap-1 self-stretch lg:max-w-none">
                <span className="shrink-0 text-muted-foreground">/</span>
                <DriveCrumbDropButton
                  folderId={c.id}
                  name={c.name}
                  onClick={() => openFolder(c.id)}
                  data-testid={`drive-crumb-${c.id}`}
                  title={c.name}
                  className="self-stretch truncate text-primary hover:underline"
                >
                  {c.name}
                </DriveCrumbDropButton>
              </span>
            ),
          )}
        </nav>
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
            // WP-2567: 목록 조회가 실패하면 「0개 중 0개」로 빈 폴더처럼 보이지 않게 건수를 숨긴다.
            filterTerm && !listFailed ? (
              <span role="status" className="text-sm text-muted-foreground" data-testid="drive-filter-count">
                {items.folders.length + items.files.length}개 중 {shownItems.folders.length + shownItems.files.length}개
              </span>
            ) : undefined
          }
        />
      )}
      <div
        ref={listRegionRef}
        // 이동·복사 뒤 포커스를 돌려받는 자리(restoreFocusToList 가 그때만 tabindex 를 단다, WP-2517).
        // 돌려받은 포커스가 키보드 사용자에게 보이도록 기본 outline 대신 focus-visible 링을 둔다(WCAG 2.4.7) — 스크롤 영역 안쪽에 그리려 inset.
        className={cn(
          'min-h-0 flex-1 overflow-y-auto py-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40',
          pageGutterClass,
        )}
        // 업로드 패널이 떠 있는 동안 맨 아래 공간 = 패널 높이 + 패널이 스크롤 영역 아래 끝에서 뜬 거리(데스크톱 bottom-4 16px,
        // 모바일 8px — 모바일 스크롤 영역은 이미 탭바·선택 막대 위에서 끝나 패널과의 거리는 늘 8px) + 숨 쉴 틈 8px.
        style={{
          ...(uploadQueue.batch && floatingPanelHeight > 0 ? { paddingBottom: floatingPanelHeight + (isMobile ? 8 : 16) + 8 } : null),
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
              <span className="text-sm text-muted-foreground">휴지통 ({trash.length})</span>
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
            <ul className="divide-y divide-border">
              {trash.map((it) => (
                <li key={`trash-${it.type}-${it.id}`} className="flex items-center gap-2 py-2">
                  <span className="flex flex-1 items-center gap-1.5 truncate text-sm">
                    {it.type === 'FOLDER' ? (
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    {it.name}
                    {it.originalPath && (
                      <span className="ml-2 text-xs text-muted-foreground">{it.originalPath}</span>
                    )}
                    {/* autoPurgeAt이 null이면 날짜 표시 생략(서버가 미설정한 경우) */}
                    {it.autoPurgeAt && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {formatDateShort(it.autoPurgeAt)} 삭제 예정
                      </span>
                    )}
                  </span>
                  {/* 복원·영구삭제는 EDITOR 이상(WP-602) — VIEWER 는 목록만 본다. */}
                  {!readOnlyRole && (
                    <>
                      {/* 보관 공간(편집자)은 보이되 막는다(WP-582) — 서버도 거부한다. */}
                      <button
                        type="button"
                        onClick={() => onRestore(it)}
                        disabled={readOnly}
                        className="text-xs text-primary disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        복원
                      </button>
                      <button
                        type="button"
                        onClick={() => onPurge(it)}
                        disabled={readOnly}
                        className="text-xs text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        영구삭제
                      </button>
                    </>
                  )}
                </li>
              ))}
              {trash.length === 0 && (
                <li className="py-8 text-center text-sm text-muted-foreground">휴지통이 비어 있습니다</li>
              )}
            </ul>
          </div>
        ) : (
          <>
            {/* #82/#588: 벌크 툴바 + 전체선택 — 전체선택은 거르기로 보이는 항목만 고른다(WP-1356, 숨은 항목이 일괄 작업에 섞이지 않게).
                목록 조회 실패면 항목이 비어(EMPTY_ITEMS) 둘 다 스스로 그리지 않는다. */}
            {renderBulkToolbar()}
            {renderSelectAll(
              viewItems.folders.map((f) => f.id),
              viewItems.files.map((f) => f.id),
            )}
            {/* #799: 3열(이름/크기/수정일) 헤더 — 비인터랙티브 레이블(정렬 없음). 찾을 수 없는 폴더(listGone)면 다시 볼 행이 없으니
                그리지 않는다(WP-2569). 다시 시도할 수 있는 실패(WP-2567)는 그대로 둔다 — 다시 시도 뒤 초점 이동이
                오류 안내 앞 형제(이 헤더)를 기준으로 첫 행을 고른다. */}
            {!listGone && renderColumnHeader()}
            {/* WP-2567: 목록 조회 실패(데이터 없음)는 빈 폴더 대신 오류와 다시 시도로 보인다. 목록(ul) 밖 바로 앞에 두어
                다시 시도가 성공하면 초점이 불러온 목록의 첫 행으로 간다(li 로 감싸면 함께 떨어져 초점을 잃는다). */}
            {listGone ? (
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
              listFailed && (
                <LoadErrorState title="폴더 목록을 불러오지 못했습니다" queries={[itemsQuery]} testId="drive-items-error" />
              )
            )}
          <ul className="divide-y divide-border">
            {rowsJsx}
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
                WP-2567: 조회가 실패했으면(listFailed) 빈 폴더가 아니라 목록 앞 오류 안내를 보인다. */}
            {!uploadingHere && !listFailed && !itemsQuery.isLoading && !itemsQuery.isPlaceholderData && items.folders.length === 0 && items.files.length === 0 && (
              // 빈 폴더 empty state — DS §2.5: 아이콘+제목+설명+CTA 4요소. 이 폴더에 올리는 동안엔 곧 파일이 생길 폴더라 그리지 않는다(WP-1531).
              <li
                className="flex flex-col items-center gap-2 px-4 py-12 text-center"
                data-testid="drive-empty-folder"
              >
                <FolderOpen className={emptyStateIconClass} />
                <p className={emptyStateTitleClass}>이 폴더는 비어 있어요</p>
                {readOnlyRole && <p className={emptyStateDescriptionClass}>이 공간은 보기 권한만 있어요</p>}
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
          </ul>
          </>
        )}

        {picker && (
          <FolderPickerModal
            spaceId={sid}
            rootLabel={pickerRootLabel}
            title={`${picker.name} ${picker.mode === 'move' ? '이동' : '복사'}`}
            disabledFolderId={picker.kind === 'folder' ? picker.id : undefined}
            canCreateFolder={!readOnly}
            onConfirm={onPickTarget}
            onClose={() => setPicker(null)}
          />
        )}
        {/* #82: 벌크 이동 picker — 선택 항목을 대상 폴더로 일괄 이동. */}
        {bulkPicker && (
          <FolderPickerModal
            spaceId={sid}
            rootLabel={pickerRootLabel}
            title={`${selCount}개 항목 이동`}
            canCreateFolder={!readOnly}
            onConfirm={onBulkMoveTarget}
            onClose={() => setBulkPicker(false)}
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
        {viewer.missing && <ViewerNotFound onClose={previewParam.close} />}
        {/* WP-216: 모바일 행 ⋮ 액션 시트 — 작업을 고르면 시트가 먼저 닫히고 기존 다이얼로그(이름 변경·이동·공유·삭제 확인)가 열린다. */}
        <MobileActionSheet
          open={rowSheet != null}
          onClose={() => setRowSheet(null)}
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
      {renderMobileBulkBar()}

      {/* 폴더 이름 입력 다이얼로그 — 상태는 컴포넌트 안에 둔다(WP-2537: 열고 입력할 때 목록을 다시 그리지 않게). */}
      <DriveFolderNameDialog ref={setNameDialogHandle} sid={sid} folderId={folderId} onDone={() => void reloadAndClear()} />

      {/* 파괴적 작업 확인 AlertDialog — 삭제/영구삭제/휴지통 비우기. window.confirm 대체 (#135). */}
      <AlertDialog
        open={confirmDialog != null}
        onOpenChange={(open) => {
          if (!open) setConfirmDialog(null)
        }}
      >
        <AlertDialogContent data-testid="drive-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmDialog?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="drive-confirm-cancel">취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const action = confirmDialog?.action
                void action?.()
              }}
              data-testid="drive-confirm-confirm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {confirmDialog?.actionLabel ?? '확인'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  )
}

/** 별표한 행 이름 옆 작은 별(WP-1698) — 장식이지만 화면낭독기에도 「별표함」으로 읽힌다. */
function StarredMark({ testId }: { testId: string }) {
  return (
    <Star role="img" aria-label="별표함" data-testid={testId} className="h-3.5 w-3.5 shrink-0 fill-current text-primary" />
  )
}
