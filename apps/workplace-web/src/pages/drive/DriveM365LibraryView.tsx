// 드라이브 「Microsoft 365」 라이브러리 화면(WP-2992) — OneDrive(WP-3354)·SharePoint·Teams 문서 라이브러리를 오가고 지금 폴더에 파일을 올린다(WP-3310).
// 새 폴더·이름 변경·삭제(WP-3356)와 라이브러리 안에서의 이동·다른 라이브러리로도 되는 복사(WP-3357)도 여기서 한다.
// 폴더를 여는 것은 push 라 뒤로 가기가 위 폴더다.
// Office 파일은 Office 웹을 새 창으로 열어 편집한다(WP-3355) — 저장은 Microsoft 쪽이라 Works 서버를 거치지 않는다.
// 목록 줄은 권한을 주지 않는다 — 볼 수 있는지는 늘 서버가 사용자의 Microsoft 권한으로 다시 판정한다.

import { Copy, Download, ExternalLink, Folder, FolderInput, MoreHorizontal, Pencil, SquarePen, Trash2, Upload } from 'lucide-react'
import { type ChangeEvent, type DragEvent, useCallback, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { m365ViewerItem } from '@/api/m365Drive'
import { ActionMenuItems } from '@/components/ActionMenuItems'
import { ChatEmptyState } from '@/components/chat/ChatEmptyState'
import { FileTypeIcon } from '@/components/drive/FileTypeIcon'
import { uploadPanelPadding, useDriveUploadFloatingPanelHeight } from '@/components/drive/upload/driveUploadContext'
import { Breadcrumb, type BreadcrumbItem } from '@/components/layout/Breadcrumb'
import { useHeaderDensity } from '@/components/layout/HeaderDensityContext'
import { Page, pageGutterClass } from '@/components/layout/Page'
import type { MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { rowLinkActions } from '@/components/share/shareSheetActions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AttachmentViewer } from '@/components/viewer/AttachmentViewer'
import { downloadViewerItem } from '@/components/viewer/downloadViewerItem'
import { useViewerBundle } from '@/components/viewer/useViewerBundle'
import { ViewerNotFound } from '@/components/viewer/ViewerNotFound'
import { useM365Children, useM365Item, useM365Libraries } from '@/hooks/queries/useM365Drive'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useM365Connect } from '@/hooks/useM365Connect'
import { useNarrowWidth } from '@/hooks/useNarrowWidth'
import { useWindowReturn } from '@/hooks/useWindowReturn'
import { appUrl } from '@/lib/appUrl'
import { droppedFilesWithoutFolders, isFileDrag } from '@/lib/clipboardFiles'
import { ROW_ICON_BUTTON } from '@/lib/driveRecent'
import { formatDateOnly } from '@/lib/formatters'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import {
  isMyOneDrive,
  M365_VIEWER_KEY_PREFIX,
  m365FilePath,
  m365FolderPath,
  m365LibraryName,
  m365LibraryPath,
  m365MetaLine,
  m365ParentFolderId,
  m365SizeLabel,
  m365TruncatedNotice,
  officeEditUrl,
  parseAccount,
} from '@/lib/m365Drive'
import { useUnavailableWithoutData } from '@/lib/queryFailure'
import { cn } from '@/lib/utils'
import type { SharePointItem } from '@/types/m365Drive'

import { DriveHeaderButton } from './DriveHeaderButton'
import { M365EditDialogs, type M365EditDialogsHandle } from './m365/M365EditDialogs'
import { M365QueryState } from './m365/M365QueryState'
import { M365TransferDialog, type M365TransferDialogHandle } from './m365/M365TransferDialog'
import { M365UploadConflictDialog } from './m365/M365UploadConflictDialog'
import { M365WriteConsentNotice } from './m365/M365WriteConsentNotice'
import { useM365Upload } from './m365/useM365Upload'

/**
 * 표 열 — 이름(남는 폭) · 수정한 사람 · 수정한 날 · 크기 · 메뉴. 좁은 폭은 이름 칸(메타 한 줄 포함)과 메뉴 칸만 둔다.
 * 어느 쪽인지는 창 폭이 아니라 목록 폭(목록의 @container)으로 정한다 — 넓은 창이라도 AI 옆 패널을 열면 고정 폭 열이 이름을 밀어내기 때문.
 * 52rem 은 고정 폭(열 30rem + 사이 3rem)과 좌우 여백 2rem 을 빼고 이름에 17rem 이 남는 폭이다.
 * lg 부터 마지막 칸은 「편집」 단추까지 담는 6rem(WP-3355) — 행마다 따로 그리드라 auto 면 머리 줄과 어긋난다.
 */
const ROW_GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 @min-[52rem]:grid-cols-[minmax(0,1fr)_10rem_8rem_6rem_2rem] @min-[52rem]:gap-3 lg:@min-[52rem]:grid-cols-[minmax(0,1fr)_10rem_8rem_6rem_6rem]'

/** 원본 서비스별 화면 문구(WP-3354) — 화면이 어느 쪽인지 한 번 정하고 배지·단추·안내·표 이름·행 메뉴가 함께 쓴다. */
const SOURCE_COPY = {
  OneDrive: {
    open: 'OneDrive에서 열기',
    truncated: m365TruncatedNotice('OneDrive'),
    table: 'OneDrive 파일',
  },
  SharePoint: {
    open: 'SharePoint에서 열기',
    truncated: m365TruncatedNotice('SharePoint'),
    table: 'SharePoint 파일',
  },
} as const

/**
 * 머리 줄이 이보다 좁으면(px) 아이콘으로 줄인 「업로드」도 ⋯ 안으로 옮긴다(WP-3429) — AI 패널을 600px 로 넓힌 1024px 창(221px)에서는 들어갈 자리가 없다.
 * 좌우 여백 32 + 좌측 묶음 사이 8 + AI·검색·「?」 112 + 액션 앞 16 + ⋯ 44 + 사이 8 + 아이콘 단추 32 = 252px 에, 폴더 이름이 읽힐 40px 를 더한 값.
 */
const UPLOAD_IN_MENU_WIDTH = 292

/** 원본 서비스 배지 — 헤더 경로 뒤(데스크톱)와 본문 첫 줄(모바일)이 같은 모양을 쓴다. */
function SourceBadge({ name }: { name: string }) {
  return (
    <Badge variant="outline" data-testid="drive-m365-badge" className="text-[11px] text-muted-foreground">
      {name}
    </Badge>
  )
}

/** 라이브러리 화면(/drive/m365/drives/:driveId[/items/:itemId]). */
export function DriveM365LibraryView() {
  const { driveId = '', itemId } = useParams<{ driveId: string; itemId?: string }>()
  const [searchParams] = useSearchParams()
  const account = parseAccount(searchParams.get('account'))
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  // 헤더가 가장 좁은 단계(상단 단추까지 헤더로 넣음)인지 — 아래 경로의 배지를 숨기는 데 쓴다.
  const { docked } = useHeaderDensity()
  const libs = useM365Libraries()
  const query = useM365Children(driveId, itemId ?? null, account)
  const data = query.data

  const path = data?.path ?? []
  const atRoot = path.length === 0
  // 원본 서비스 — 응답 전·실패에는 전에 받은 종류나 사이드바 목록으로만 정하고, 모르면 null(남의 OneDrive 를 SharePoint 라 부르지 않게).
  const listedName = m365LibraryName(libs.data, driveId)
  const answered = data?.oneDrive || isMyOneDrive(libs.data, driveId) ? 'OneDrive' : data ? 'SharePoint' : null
  // 렌더 중 보정 — 폴더를 옮기는 동안에도 같은 드라이브의 종류를 기억한다.
  const [known, setKnown] = useState<{ driveId: string; source: keyof typeof SOURCE_COPY } | null>(null)
  if (answered && (known?.driveId !== driveId || known.source !== answered)) setKnown({ driveId, source: answered })
  const source = answered ?? (known?.driveId === driveId ? known.source : listedName ? 'SharePoint' : null)
  // 문구는 목록을 받은 뒤에만 쓰이고 그때는 source 가 늘 정해져 있다.
  const copy = SOURCE_COPY[source ?? 'SharePoint']
  // 하위 폴더에서는 응답이 라이브러리 이름을 주지 않는다 — 사이드바 캐시 이름 → OneDrive 면 「OneDrive」
  // (루트 폴더 이름은 서버가 준 드라이브 이름이라 쓰지 않는다) → 루트에서 본 폴더 이름 → 「SharePoint」 → 원본을 모르면 「Microsoft 365」 순.
  const libraryName =
    listedName ?? (source === 'SharePoint' && data && atRoot ? data.folder.name : (source ?? 'Microsoft 365'))
  const currentName = data && !atRoot ? data.folder.name : libraryName
  // 원본을 모르면 이름이 곧 「Microsoft 365」라 제목에 두 번 넣지 않는다.
  useDocumentTitle([source && currentName, 'Microsoft 365', '드라이브'])

  // 경로 — 라이브러리 루트에서 시작해 path 각 칸(마지막은 지금 폴더라 to 없음).
  const crumbs: BreadcrumbItem[] = [
    {
      key: 'root',
      label: libraryName,
      title: libraryName,
      ...(!atRoot ? { to: m365LibraryPath(driveId, account) } : {}),
      testId: 'drive-m365-crumb-root',
    },
    ...path.map((seg, i) => ({
      key: `f-${seg.id}`,
      label: seg.name,
      title: seg.name,
      ...(i < path.length - 1 ? { to: m365FolderPath(driveId, seg.id, account) } : {}),
      testId: `drive-m365-crumb-${seg.id}`,
    })),
  ]
  const crumbProps = { items: crumbs, 'aria-label': '폴더 경로', 'data-testid': 'drive-m365-breadcrumb' } as const

  const openFolder = (item: SharePointItem) => navigate(m365FolderPath(driveId, item.id, account))

  // 보기 창 — 폴더를 뺀 파일만 묶음으로 둔다. 파일 키는 'm365:{id}' 이고 ?preview 에는 접두어 없는 id 를 쓴다.
  const previewParam = useHistoryParam('preview')
  const viewerAccountId = data?.accountId ?? 0
  const listed = useMemo(() => (data?.items ?? []).filter((it) => !it.folder), [data])
  const preview = previewParam.value
  // 서버는 폴더 목록을 1000개에서 자르므로, 잘린 목록에 없는 파일(파일 링크로 온 뒤쪽 파일)은 항목 조회로 따로 받아 묶음에 넣는다.
  // 잘리지 않은 목록에 없으면 정말 없는 파일이라 조회하지 않고 그대로 「찾을 수 없습니다」로 둔다.
  // 한 번 받은 항목은 이 폴더 화면이 떠 있는 동안 기억한다 — 이전·다음으로 목록 파일로 갔다 돌아와도 묶음에 남게(폴더가 바뀌면 버린다).
  // 기억한 파일을 보는 동안에도 조회는 켜 둔다(WP-3355) — 창으로 돌아와 다시 읽은 새 수정 시각을 받아야 한다.
  const keptScope = `${driveId}|${itemId ?? ''}`
  const [kept, setKept] = useState<{ scope: string; item: SharePointItem } | null>(null)
  const keptItem = kept && kept.scope === keptScope ? kept.item : null
  const needsItem = !!preview && !!data?.truncated && !listed.some((it) => it.id === preview)
  const itemQuery = useM365Item(driveId, preview ?? '', account, needsItem)
  // 항목 조회의 끊김·실패 안내는 그 조회가 필요할 때만 뜻이 있다. 끊김은 다시 받는 동안에도 잇는다(WP-3565).
  const itemScope = `${driveId}|${preview ?? ''}|${account ?? ''}`
  const itemNotReceived = useUnavailableWithoutData(itemQuery, itemScope)
  const itemUnavailable = needsItem && itemNotReceived
  // 받은 항목은 지금 폴더의 파일일 때만 쓴다 — 부모(path 끝에서 두 번째, 없으면 루트)가 지금 폴더와 다르면 다른 폴더 파일을 엿보게 되므로 없는 파일로 본다.
  const fetched = needsItem ? itemQuery.data : undefined
  const fetchedItem =
    fetched && !fetched.item.folder && (m365ParentFolderId(fetched.path) ?? undefined) === itemId ? fetched.item : null
  // 렌더 중 보정 — 받은 항목을 기억한다. 다시 읽어 내용이 바뀌면 객체가 달라지고, 같은 객체면 다시 set 하지 않아 수렴한다.
  if (fetchedItem && (kept?.scope !== keptScope || kept.item !== fetchedItem)) setKept({ scope: keptScope, item: fetchedItem })
  // 기억한 파일이 다시 읽은 목록 안에 들어왔으면 목록 것을 쓴다 — 묶음에 두 번 넣지 않는다.
  const remembered = fetchedItem ?? keptItem
  const extra = remembered && !listed.some((it) => it.id === remembered.id) ? remembered : null
  // 잘린 목록 뒤 파일은 목록 끝에 붙인다(원래 목록 순서 밖이라 「다음」 끝에 온다).
  const files = useMemo(() => (extra ? [...listed, extra] : listed), [listed, extra])
  const toItem = useCallback((it: SharePointItem) => m365ViewerItem(driveId, viewerAccountId, it), [driveId, viewerAccountId])
  const viewer = useViewerBundle({
    list: files,
    toItem,
    currentKey: preview ? M365_VIEWER_KEY_PREFIX + preview : null,
    // 「찾을 수 없습니다」는 목록(필요하면 추가 항목도)을 받은 뒤에만 — 실패·끊김은 없는 파일의 근거가 아니다(WP-3565).
    ready: data !== undefined && (!needsItem || itemQuery.data !== undefined),
    openKey: (k) => previewParam.open(k.slice(M365_VIEWER_KEY_PREFIX.length)),
  })

  // ── 돌아왔을 때 새로 읽기(WP-3355) ── Office 에서 고치고 온 것을 30초(staleTime)를 기다리지 않고 보인다.
  // 받은 적이 있는 것만 다시 읽는다(오류 화면은 그대로). cancelRefetch:false 라 두 복귀 이벤트가 겹쳐도 요청은 하나다.
  useWindowReturn(() => {
    if (query.data) void query.refetch({ cancelRefetch: false })
    // refetch 는 enabled 를 보지 않으므로 잘린 목록 뒤 파일을 보고 있을 때만 부른다. 조회 캐시가 비었어도 기억한 파일을 보이는 중이면 다시 읽는다.
    if (needsItem && (itemQuery.data || keptItem?.id === preview)) void itemQuery.refetch({ cancelRefetch: false })
  })

  // ── 올리기(WP-3310) ── 목록을 받은 뒤에만 — 어느 계정으로 올릴지(data.accountId)가 그때 정해진다.
  // 쓰기 동의가 없다고 확인된 계정들 — 올리기·정리가 함께 쓴다. 계정마다 따로 두어, 늦게 온 다른 계정의 결과가 지금 안내를 걷거나 덮지 않게.
  const [consentAccountIds, setConsentAccountIds] = useState<readonly number[]>([])
  const requireConsent = (accountId: number) => setConsentAccountIds((ids) => (ids.includes(accountId) ? ids : [...ids, accountId]))
  const clearConsentOf = (accountId: number) => setConsentAccountIds((ids) => (ids.includes(accountId) ? ids.filter((id) => id !== accountId) : ids))
  const upload = useM365Upload({ onConsentRequired: requireConsent, onConsentOk: clearConsentOf })
  // 권한 요청 팝업의 결과는 화면이 받는다 — 안내는 폴더를 옮겨 목록을 읽는 동안 내려가므로, 훅이 그 안에 있으면 연결 결과를 놓친다.
  const writeConsent = useM365Connect({ onConnected: () => setConsentAccountIds([]) })
  const fileInput = useRef<HTMLInputElement>(null)
  const uploadButton = useRef<HTMLButtonElement>(null)
  const newFolderButton = useRef<HTMLButtonElement>(null)
  const dropzone = useRef<HTMLDivElement>(null)
  // 놓는 곳은 머리 줄 바로 아래 같은 칸이라 그 폭으로 「업로드」를 ⋯ 로 옮길지 정한다. 단추를 옮겨도 폭이 바뀌지 않아 판정이 오가지 않는다.
  // 스크롤바가 자리를 차지하면 그만큼(15px 안팎) 좁게 재어 조금 일찍 옮긴다 — 잘리지 않는 쪽이라 그대로 둔다.
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const setDropzone = useCallback((el: HTMLDivElement | null) => {
    dropzone.current = el
    setListEl(el)
  }, [])
  const uploadInMenu = useNarrowWidth(listEl, UPLOAD_IN_MENU_WIDTH) === true && !isMobile
  const [dragOver, setDragOver] = useState(false)
  const panelHeight = useDriveUploadFloatingPanelHeight()
  const startUpload = (picked: File[]) => {
    if (data) void upload.pick(picked, { driveId, itemId: itemId ?? null, accountId: data.accountId })
  }
  const onFilesPicked = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? [])
    // 같은 파일을 다시 골라도 change 가 오게 비운다.
    e.target.value = ''
    startUpload(picked)
  }
  /** 파일을 끄는 동안만 놓기를 받는다 — 막지 않으면 브라우저가 파일을 열어 버린다. */
  const onDragOver = (e: DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    if (data) setDragOver(true)
    else e.dataTransfer.dropEffect = 'none'
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    if (!data) return
    const { files: dropped, skippedFolder } = droppedFilesWithoutFolders(e.dataTransfer)
    if (skippedFolder) toast.message('폴더는 올릴 수 없습니다')
    startUpload(dropped)
  }
  /** 창이 닫힌 뒤 초점 — 연 머리 줄 단추, 받지 못하면(꺼졌거나 모바일 메뉴 안) 목록 영역. */
  const focusButtonOrList = (button: HTMLButtonElement | null) => {
    button?.focus()
    if (document.activeElement !== button) dropzone.current?.focus()
  }

  // ── 정리(WP-3356) ── 창이 여는 순간의 자리·항목을 붙잡는다.
  // ref 대신 state — 행 메뉴 빌더가 렌더 중 불린다(DrivePage 의 폴더 이름 창과 같은 이유).
  const [editDialogs, setEditDialogs] = useState<M365EditDialogsHandle | null>(null)
  const [transferDialog, setTransferDialog] = useState<M365TransferDialogHandle | null>(null)
  /** 지운·옮긴 파일은 기억에서도 뺀다 — 잘린 목록 뒤 파일이 묶음에 남지 않게. */
  const forgetItem = (id: string) => setKept((k) => (k?.item.id === id ? null : k))
  /** 지금 보는 곳 — 목록을 받은 뒤에만 있다(계정이 그때 정해진다). */
  const place = data ? { driveId, itemId: itemId ?? null, accountId: data.accountId } : null

  /** 행 ⋯ 메뉴 — 링크는 공유용이라 계정 쿼리 없는 주소를 쓴다. */
  function rowActions(item: SharePointItem): MobileSheetAction[] {
    const links = rowLinkActions({
      kind: item.folder ? 'folder' : 'file',
      url: appUrl(item.folder ? m365FolderPath(driveId, item.id) : m365FilePath(driveId, item.id)),
      title: item.name,
    })
    const actions: MobileSheetAction[] = []
    const editUrl = officeEditUrl(item)
    if (editUrl) {
      actions.push({
        key: 'edit-office',
        label: 'Office에서 편집',
        icon: <SquarePen />,
        // 클릭과 같은 틱에 연다(팝업 차단 방지). noopener 면 반환값이 늘 null 이라 차단으로 보지 않는다.
        onSelect: () => void window.open(editUrl, '_blank', 'noopener'),
      })
    }
    if (!item.folder) {
      actions.push({
        key: 'download',
        label: '다운로드',
        icon: <Download />,
        // 뷰어 다운로드와 같은 경로 — 실패 토스트·연타 방지를 함께 쓴다(조용한 실패·처리되지 않은 거부 방지).
        onSelect: () => void downloadViewerItem(toItem(item)),
      })
    }
    actions.push(...links)
    if (place) actions.push({ key: 'rename', label: '이름 변경', icon: <Pencil />, onSelect: () => editDialogs?.rename(place, item) })
    if (place) {
      const from = { ...place, path, libraryName }
      actions.push({ key: 'move', label: '이동', icon: <FolderInput />, onSelect: () => transferDialog?.open('move', from, item) })
      actions.push({ key: 'copy', label: '복사', icon: <Copy />, onSelect: () => transferDialog?.open('copy', from, item) })
    }
    const webUrl = item.webUrl
    if (webUrl) {
      actions.push({
        key: 'open-sharepoint',
        label: copy.open,
        icon: <ExternalLink />,
        onSelect: () => void window.open(webUrl, '_blank', 'noopener'),
      })
    }
    if (place) {
      actions.push({ key: 'delete', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: () => editDialogs?.remove(place, item, source ?? 'SharePoint') })
    }
    return actions
  }

  let body
  // 실패·로딩 안내는 파일 링크 화면과 같은 컴포넌트가 그린다.
  if (!data) {
    body = <M365QueryState query={query} scope={`${driveId}|${itemId ?? ''}|${account ?? ''}`} />
  } else {
    body = (
      <>
        <p className={cn('py-2 text-xs text-muted-foreground', pageGutterClass)} data-testid="drive-m365-notice">
          내 Microsoft 권한으로 볼 수 있는 파일만 보입니다
        </p>
        {data.items.length === 0 ? (
          <div data-testid="drive-m365-empty">
            <ChatEmptyState icon={<Folder className="h-10 w-10" />} title="이 폴더는 비어 있습니다" description="" />
          </div>
        ) : (
          <div role="table" aria-label={copy.table} className="@container" data-testid="drive-m365-list">
            <div role="row" className={cn(ROW_GRID, 'hidden border-b py-2 text-xs text-muted-foreground @min-[52rem]:grid', pageGutterClass)}>
              <span role="columnheader">이름</span>
              <span role="columnheader">수정한 사람</span>
              <span role="columnheader">수정한 날</span>
              <span role="columnheader">크기</span>
              <span role="columnheader" className="sr-only">
                메뉴
              </span>
            </div>
            {data.items.map((item) => (
              <M365Row
                key={item.id}
                item={item}
                actions={() => rowActions(item)}
                onOpen={() => (item.folder ? openFolder(item) : viewer.open(item))}
              />
            ))}
          </div>
        )}
        {data.truncated && (
          <p className={cn('py-3 text-xs text-muted-foreground', pageGutterClass)} data-testid="drive-m365-truncated">
            {copy.truncated}
          </p>
        )}
      </>
    )
  }

  // ── 머리 줄 단추(WP-3429) ── 셋을 모두 actions 에 두면 AI 옆 패널을 연 좁은 화면에서 잘린다. 보조 단추(새 폴더·원본 열기)는
  // auxiliaryActions 로 넘겨 제목 자리가 모자랄 때 ⋯ 로 접고, 주 단추 「업로드」는 아이콘으로 줄여 남긴다. 그 자리도 없으면 ⋯ 안으로 옮긴다.
  // data-keep-menu — 원본 주소가 없어 보조 단추가 「새 폴더」 하나뿐이어도 접히면 헤더 글자 단추가 아니라 ⋯ 안에 둔다.
  const newFolderAction = data && (
    <Button
      ref={newFolderButton}
      type="button"
      variant="outline"
      size="sm"
      onClick={() => place && editDialogs?.createFolder(place)}
      data-testid="drive-m365-new-folder"
      data-keep-menu
    >
      새 폴더
    </Button>
  )
  const uploadBusy = upload.busy || upload.checking
  const uploadLabel = upload.busy ? '업로드 중…' : upload.checking ? '확인 중…' : '업로드'
  const uploadProps = {
    ref: uploadButton,
    disabled: uploadBusy,
    onClick: () => fileInput.current?.click(),
    'data-testid': 'drive-m365-upload',
  }
  // ⋯ 메뉴 항목 — 줄어드는 단추(DriveHeaderButton)는 머리 줄 안의 메뉴에서도 아이콘이 되므로 글자 단추를 쓴다.
  const uploadMenuItem = (
    <Button type="button" size="sm" {...uploadProps}>
      {uploadLabel}
    </Button>
  )
  const uploadAction = data && (
    <>
      {!uploadInMenu && <DriveHeaderButton icon={Upload} label={uploadLabel} busy={uploadBusy} {...uploadProps} />}
      {/* 입력은 단추가 ⋯ 로 옮겨 가도 늘 머리 줄 쪽에 둔다 — 접고 펼 때 다시 마운트되면 고르던 파일이 사라진다. 모바일 ⋯ 메뉴는 패널을 늘 마운트해 둔다. */}
      <input ref={fileInput} type="file" multiple hidden onChange={onFilesPicked} data-testid="drive-m365-file-input" />
    </>
  )
  const openAction = data?.folder.webUrl ? (
    <Button asChild variant="outline" size="sm" data-testid="drive-m365-open-sharepoint">
      <a href={data.folder.webUrl} target="_blank" rel="noopener noreferrer">
        {copy.open}
      </a>
    </Button>
  ) : null

  return (
    <Page data-testid="drive-m365-view">
      <Page.Header
        srTitle={source ? `Microsoft 365 — ${currentName}` : currentName}
        title={isMobile ? currentName : undefined}
        // 머리 줄이 좁으면 「업로드」가 아이콘으로 줄어드는 기준(DriveHeaderButton). 모바일은 ⋯ 메뉴의 글자를 그대로 둔다.
        className={isMobile ? undefined : '@container/drive-header'}
        leadingGrow
        // 가장 좁은 단계에서는 줄지 않는 배지가 자리를 다 차지해 폴더 이름이 사라진다 — 배지를 숨기고 이름을 남긴다(WP-3429).
        leading={<Breadcrumb {...crumbProps} trailing={!docked && source ? <SourceBadge name={source} /> : undefined} />}
        actions={uploadAction}
        // 목록을 받기 전에는 빈 조각이 아니라 undefined — 헤더는 != null 로 접을 것이 있는지 본다.
        auxiliaryActions={
          data ? (
            <>
              {newFolderAction}
              {uploadInMenu && uploadMenuItem}
              {openAction}
            </>
          ) : undefined
        }
        // 휴대폰 ⋯ 메뉴는 새 폴더 · 업로드 · 원본 열기 순서.
        mobileActions={
          data ? (
            <>
              {newFolderAction}
              {uploadAction}
              {openAction}
            </>
          ) : undefined
        }
      />
      {/* 빈 폴더에서도 화면 전체가 놓는 곳이 되게 Body 의 스크롤 칸을 직접 둔다. */}
      <Page.Body padded={false}>
        <div
          ref={setDropzone}
          tabIndex={-1}
          className="min-w-0 flex-1 overflow-y-auto outline-none"
          data-testid="drive-m365-dropzone"
          onDragOver={onDragOver}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          style={{
            // 업로드 패널이 마지막 줄을 가리지 않게 — 드라이브 공간과 같은 셈.
            ...(panelHeight > 0 ? { paddingBottom: uploadPanelPadding(panelHeight, isMobile) } : null),
            ...(dragOver ? { outline: '2px solid var(--color-primary)', outlineOffset: '-2px', borderRadius: '0.375rem' } : null),
          }}
        >
          {/* 모바일 — 헤더의 leading 은 그리지 않으므로 본문 첫 줄에 경로와 배지를 둔다. */}
          {isMobile && (
            <div className={cn('flex min-w-0 items-center gap-2 py-2', pageGutterClass)}>
              <Breadcrumb {...crumbProps} />
              {source && <SourceBadge name={source} />}
            </div>
          )}
          {data && consentAccountIds.includes(data.accountId) && (
            <M365WriteConsentNotice phase={writeConsent.phase} onRequest={() => writeConsent.start({ sharepointWrite: true })} />
          )}
          {body}
        </div>
      </Page.Body>
      {/* 끌어다 놓기 영역 밖에 둔다 — 포털의 이벤트도 React 트리를 따라 올라오기 때문. */}
      {upload.pending && (
        <M365UploadConflictDialog
          rows={upload.pending.rows}
          totalCount={upload.pending.files.length}
          onConfirm={upload.confirm}
          onCancel={upload.cancel}
          returnFocus={() => focusButtonOrList(uploadButton.current)}
        />
      )}
      <M365EditDialogs
        ref={setEditDialogs}
        onConsentRequired={requireConsent}
        onConsentOk={clearConsentOf}
        onDeleted={forgetItem}
        returnFocus={() => dropzone.current?.focus()}
        returnFolderFocus={() => focusButtonOrList(newFolderButton.current)}
      />
      <M365TransferDialog
        ref={setTransferDialog}
        libraries={libs.data}
        onConsentRequired={requireConsent}
        onConsentOk={clearConsentOf}
        onDeleted={forgetItem}
        returnFocus={() => dropzone.current?.focus()}
      />
      {viewer.bundle && (
        <AttachmentViewer
          items={viewer.bundle.items}
          index={viewer.bundle.index}
          onIndexChange={viewer.onIndexChange}
          onClose={previewParam.close}
          linkPath={viewer.current ? m365FilePath(driveId, viewer.current.id) : undefined}
        />
      )}
      {viewer.missing && <ViewerNotFound onClose={previewParam.close} />}
      {/* 항목 조회가 실패·끊겼으면 파일 링크 화면과 같은 안내(WP-3565). */}
      {!viewer.bundle && itemUnavailable && <M365QueryState query={itemQuery} scope={itemScope} failedTitle="파일을 불러오지 못했습니다" />}
    </Page>
  )
}

/** 목록 한 줄 — 이름(행 메뉴 항목은 메뉴가 열릴 때만 만든다 — actions 는 빌더)(아이콘·이름 / 모바일 메타) · 수정한 사람 · 수정한 날 · 크기. 마지막 칸은 「편집」(lg 이상, Office 파일만)과 ⋯ 메뉴. */
function M365Row({ item, actions, onOpen }: { item: SharePointItem; actions: () => MobileSheetAction[]; onOpen: () => void }) {
  const editUrl = officeEditUrl(item)
  return (
    <div role="row" data-testid={`drive-m365-row-${item.id}`} className={cn(ROW_GRID, 'border-b py-2 text-sm hover:bg-accent/40', pageGutterClass)}>
      <div role="cell" className="flex min-w-0 items-center gap-3">
        {item.folder ? (
          <Folder className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden />
        ) : (
          <FileTypeIcon mimeType={item.mimeType ?? ''} className="h-8 w-8 shrink-0 p-1" />
        )}
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onOpen} className="block max-w-full truncate text-left font-medium hover:underline">
            {item.name}
          </button>
          <p className="truncate text-xs text-muted-foreground @min-[52rem]:hidden" data-testid={`drive-m365-meta-${item.id}`}>
            {m365MetaLine(item)}
          </p>
        </div>
      </div>
      <span role="cell" className="hidden truncate text-muted-foreground @min-[52rem]:block">
        {item.lastModifiedBy ?? ''}
      </span>
      <span role="cell" className="hidden truncate text-muted-foreground @min-[52rem]:block">
        {item.lastModifiedAt ? formatDateOnly(item.lastModifiedAt) : ''}
      </span>
      <span role="cell" className="hidden truncate text-muted-foreground @min-[52rem]:block">
        {m365SizeLabel(item)}
      </span>
      <div role="cell" className="flex items-center justify-end gap-1 pointer-coarse:gap-2.5">
        {/* lg 미만은 모바일 셸 — ⋯ 메뉴와 미리 보기로 편집한다(WP-3355). 터치에서는 ⋯ 가 사방 10px 더 눌리므로 그만큼 벌려 「편집」을 덮지 않게 한다. */}
        {editUrl && (
          <Button asChild variant="outline" size="xs" className={cn('hidden lg:inline-flex', HIT_AREA_Y_COARSE)}>
            <a href={editUrl} target="_blank" rel="noopener noreferrer" aria-label={`${item.name} 편집`} data-testid={`drive-m365-edit-${item.id}`}>
              <SquarePen />
              편집
            </a>
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`${item.name} 메뉴`} data-testid={`drive-m365-menu-${item.id}`} className={ROW_ICON_BUTTON}>
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 max-w-[calc(100vw-2rem)]">
            <ActionMenuItems actions={actions()} itemTestId={(key) => `drive-m365-action-${key}`} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
