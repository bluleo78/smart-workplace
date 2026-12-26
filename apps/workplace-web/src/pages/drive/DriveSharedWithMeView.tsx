// WP-1539: 드라이브 「공유받은 항목」 — 내가 로그인한 채 처음 연 사내 공유 링크의 파일을 다시 찾는 목록(최근에 연 순).
// 목록 행은 권한을 주지 않는다 — 열기는 늘 링크 토큰으로 공개 공유 경로를 거쳐 링크 규칙(폐기·만료·비밀번호)을 서버가 다시 판정한다.
// 폴더 링크(WP-1540)는 폴더 행으로 보이고, 열면 드라이브 안 읽기 전용 폴더 화면(/drive/shared/:shareLinkId)으로 간다.

import { useQueryClient } from '@tanstack/react-query'
import { Folder, Link2, MinusCircle, MoreHorizontal, SquareArrowOutUpRight, UserRoundPlus } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { shareLandingUrl } from '@/api/drive'
import { fetchShareInfo, isShareFolderInfo } from '@/api/drivePublicShare'
import { ActionMenuItems } from '@/components/ActionMenuItems'
import { ChatEmptyState } from '@/components/chat/ChatEmptyState'
import { FileTypeIcon } from '@/components/drive/FileTypeIcon'
import { shareErrorStatus, shareViewerItem, shareViewerSource } from '@/components/drive/shareViewer'
import { emptyStateIconClass } from '@/components/layout/empty-state'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { ListPausedStatus } from '@/components/ListPausedStatus'
import { LoadErrorState } from '@/components/LoadErrorState'
import type { MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { AttachmentViewer } from '@/components/viewer/AttachmentViewer'
import type { ViewerItem } from '@/components/viewer/types'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { useHideSharedWithMe, useSharedWithMe } from '@/hooks/queries/useSharedWithMe'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { copyToClipboard } from '@/lib/copyToClipboard'
import { canOpenShared, resolveSharedTarget, SHARED_CLOSED_MESSAGE, sharedMetaLine, sharedOpenedLabel } from '@/lib/driveSharedWithMe'
import { HIT_AREA_COARSE } from '@/lib/hitArea'
import { cn } from '@/lib/utils'
import type { SharedWithMeItem } from '@/types/drive'

import { COLLECTED_HEADER, COLLECTED_NARROW_ONLY, COLLECTED_ROW_ICON, COLLECTED_WIDE_CELL } from './collectedListClasses'

/**
 * 표 열 — 이름(남는 폭) · 공유한 사람 · 마지막으로 연 날 · ⋯. 좁은 폭은 이름 칸 하나와 ⋯ 만 두고
 * 공유한 사람·날짜를 둘째 줄로 접어 가로로 넘치지 않게 한다.
 * 좁은지는 창 폭이 아니라 목록 폭(목록의 @container)으로 정한다 — 세 모아 보기 목록이 함께 접히게 「최근」(DriveRecentView)과 같은 44rem 을 쓴다(WP-3655).
 */
const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 @min-[44rem]:grid-cols-[minmax(0,1fr)_8rem_7rem_2rem]'

/** 드라이브 「공유받은 항목」 화면(/drive/shared). */
export function DriveSharedWithMeView() {
  const query = useSharedWithMe()
  const items = query.data ?? []
  const hide = useHideSharedWithMe()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // 열린 미리보기 — 공개 공유 경로로 받는 뷰어 항목 하나(목록 화면 위에 겹쳐 연다).
  const [viewerItem, setViewerItem] = useState<ViewerItem | null>(null)

  // 미리보기 중 링크가 막히면(401 — 로그인 풀림·열람 시간 지남) 뷰어를 닫고 공유 화면에서 다시 열게 한다.
  const closeViewerOnUnauthorized = useCallback(() => {
    setViewerItem(null)
    toast.error('다시 열어 주세요 — 공유 화면에서 확인이 필요합니다.')
  }, [])

  /**
   * 열기 — 비밀번호 링크는 묻지 않고 바로 공유 화면(/s/:token)으로 넘긴다(열람 토큰은 그 화면 메모리에만 두는 규칙이라
   * 여기서 정보를 물어도 결국 넘겨야 한다). 그 밖은 공유 정보 조회 한 번이 링크 규칙을 거치고(마지막으로 연 날도 갱신)
   * 뷰어에 쓸 파일 정보를 준다 — 바로 열 수 있으면 이 화면 위에 미리보기를 띄우고, 그새 확인이 필요해졌으면 공유 화면으로 넘긴다.
   * 폐기·만료(410)·없음(404)은 안내 후 목록을 다시 받는다.
   */
  async function open(item: SharedWithMeItem) {
    const target = resolveSharedTarget(item)
    if (target.kind === 'closed') return
    if (target.kind === 'password') {
      navigate(`/s/${target.token}`)
      return
    }
    // 폴더 링크 — 공유 정보를 묻지 않고 드라이브 안 읽기 전용 폴더 화면으로 간다(링크 규칙 판정은 그 화면의 정보·목록 요청이 한다).
    if (target.kind === 'folder') {
      navigate(target.path)
      return
    }
    const { token } = target
    try {
      const info = await fetchShareInfo(token, null)
      // 잠금(확인 필요)이거나 폴더 응답(WP-1538 — 이 자리 뷰어로 열 수 없다)이면 공유 화면으로 넘긴다.
      if (info.passwordRequired || info.loginRequired || isShareFolderInfo(info)) {
        navigate(`/s/${token}`)
      } else {
        setViewerItem(shareViewerItem(token, info, shareViewerSource(null, closeViewerOnUnauthorized)))
      }
    } catch (e) {
      const status = shareErrorStatus(e)
      toast.error(status === 410 || status === 404 ? SHARED_CLOSED_MESSAGE : '열지 못했습니다. 잠시 후 다시 시도하세요.')
    } finally {
      void queryClient.invalidateQueries({ queryKey: driveKeys.sharedWithMe() })
    }
  }

  /** 목록에서 빼기 — 내 목록에서만 숨긴다(링크 권한은 그대로, 다시 열면 돌아온다). */
  function remove(item: SharedWithMeItem) {
    hide.mutate(item.shareLinkId, {
      onSuccess: () => toast.success('목록에서 뺐습니다'),
      onError: () => toast.error('목록에서 빼지 못했습니다. 잠시 후 다시 시도하세요.'),
    })
  }

  /** 행 ⋯ 메뉴 — 열기 · 공유 링크 복사 · 목록에서 빼기. 열 수 없는 행은 앞의 둘을 흐리게 두고 빼기만 된다. */
  function rowActions(item: SharedWithMeItem): MobileSheetAction[] {
    const openable = canOpenShared(item)
    return [
      { key: 'open', label: '열기', icon: <SquareArrowOutUpRight />, disabled: !openable, onSelect: () => void open(item) },
      {
        key: 'copy',
        label: '공유 링크 복사',
        icon: <Link2 />,
        disabled: !openable,
        onSelect: () => {
          if (item.token) void copyToClipboard(shareLandingUrl(item.token), { success: '공유 링크를 복사했습니다' })
        },
      },
      { key: 'remove', label: '목록에서 빼기', icon: <MinusCircle />, onSelect: () => remove(item) },
    ]
  }

  // 첫 조회 실패·연결 끊김 안내 — 끊겨 멈춘 목록을 「비어 있음」·「불러오는 중…」으로 보이지 않는다(WP-3513).
  const { paused, errorProps } = useListUnavailable(query, 'shared-with-me', '공유받은 항목을 불러오지 못했습니다')

  let body
  // 실패 먼저 — 다시 시도하면 status 가 pending 으로 돌아가 안내·초점을 잃는다(WP-881·WP-1788, lib/queryFailure).
  if (errorProps) {
    body = <LoadErrorState {...errorProps} testId="drive-shared-error" />
  } else if (query.isPending) {
    body = <SharedLoading />
  } else if (items.length === 0) {
    body = (
      <div data-testid="drive-shared-empty">
        <ChatEmptyState
          icon={<UserRoundPlus className={emptyStateIconClass} />}
          title="공유받은 항목이 없습니다"
          description="사내 공유 링크를 열면 여기에 모입니다."
        />
      </div>
    )
  } else {
    body = (
      <div role="table" aria-label="공유받은 항목" data-testid="drive-shared-list" className="@container">
        {/* 머리 줄 — 넓은 폭에서만(좁은 폭은 둘째 줄로 접는다). */}
        <div role="row" className={cn(ROW_GRID, COLLECTED_HEADER, pageGutterClass)}>
          <span role="columnheader">이름</span>
          <span role="columnheader">공유한 사람</span>
          <span role="columnheader">마지막으로 연 날</span>
          <span role="columnheader" className="sr-only">
            메뉴
          </span>
        </div>
        {items.map((item) => (
          <SharedRow key={item.shareLinkId} item={item} actions={rowActions(item)} onOpen={() => void open(item)} />
        ))}
      </div>
    )
  }

  return (
    <Page data-testid="drive-shared-view">
      {/* 끊김 안내 읽기 — 본문이 바뀌어도 남는 자리(WP-3513). */}
      <ListPausedStatus paused={paused} />
      <Page.Header title="공유받은 항목" meta={<span className="hidden text-xs text-muted-foreground sm:inline">사내 공유 링크로 연 파일과 폴더</span>} />
      <Page.Body inset={false}>{body}</Page.Body>
      {viewerItem && (
        <AttachmentViewer items={[viewerItem]} index={0} onIndexChange={() => {}} onClose={() => setViewerItem(null)} shareable={false} />
      )}
    </Page>
  )
}

/** 「공유받은 항목」 화면 본문 자리의 불러오는 중 — 목록과 드라이브 안 공유 폴더 화면(진입 판정·정보 조회)이 함께 쓴다. */
export function SharedLoading() {
  return <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">불러오는 중…</div>
}

/** 목록 한 줄 — 이름(아이콘 + 이름, 둘째 줄 파일은 공간 · 크기, 폴더는 폴더 n개 · 파일 n개) · 공유한 사람 · 마지막으로 연 날 · ⋯. 열 수 없으면 흐리게 + 「열 수 없음」. */
function SharedRow({ item, actions, onOpen }: { item: SharedWithMeItem; actions: MobileSheetAction[]; onOpen: () => void }) {
  const openable = canOpenShared(item)
  const opened = sharedOpenedLabel(item.lastOpenedAt)
  const metaLine = sharedMetaLine(item)
  // 만든 사람을 찾지 못한 링크 — 칸과 접힌 줄 모두 같은 말로 알린다(날짜만 남으면 무슨 날짜인지 알 수 없다).
  const sharedBy = item.sharedBy ?? '알 수 없음'
  // 좁은 폭에서 접어 두는 줄 — 공유한 사람 · 연 날.
  const foldedLine = [sharedBy, opened].filter(Boolean).join(' · ')
  return (
    <div
      role="row"
      data-testid={`drive-shared-row-${item.shareLinkId}`}
      data-openable={openable}
      className={cn(ROW_GRID, 'border-b py-2 text-sm hover:bg-accent/40', pageGutterClass)}
    >
      <div role="cell" className="flex min-w-0 items-center gap-3">
        {item.kind === 'FOLDER' ? (
          <Folder
            data-testid={`drive-shared-folder-icon-${item.shareLinkId}`}
            aria-hidden
            className={cn(COLLECTED_ROW_ICON, 'text-muted-foreground', !openable && 'opacity-50')}
          />
        ) : (
          <FileTypeIcon mimeType={item.mimeType ?? ''} className={cn(COLLECTED_ROW_ICON, !openable && 'opacity-50')} />
        )}
        <div className="min-w-0 flex-1">
          {/* 아주 좁은 목록(20rem 미만)에서는 「열 수 없음」 배지를 다음 줄로 내린다 — 한 줄에 두면 줄지 않는 배지가 이름을 밀어낸다(「별표」와 같은 규칙). */}
          <div className="flex min-w-0 items-center gap-x-2 @max-xs:flex-wrap">
            {openable ? (
              <button type="button" onClick={onOpen} title={item.name} className="min-w-0 truncate text-left font-medium hover:underline">
                {item.name}
              </button>
            ) : (
              <span title={item.name} className="min-w-0 truncate text-muted-foreground">
                {item.name}
              </span>
            )}
            {!openable && (
              <span
                data-testid={`drive-shared-closed-${item.shareLinkId}`}
                className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                열 수 없음
              </span>
            )}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={metaLine} data-testid={`drive-shared-meta-${item.shareLinkId}`}>
            {metaLine}
          </p>
          {/* 좁은 폭 — 공유한 사람·날짜 칸이 없으니 둘째 줄 아래에 접어 둔다. */}
          <p className={cn('truncate text-xs text-muted-foreground', COLLECTED_NARROW_ONLY)} title={foldedLine}>
            {foldedLine}
          </p>
        </div>
      </div>
      <span role="cell" className={cn(COLLECTED_WIDE_CELL, !openable && 'text-muted-foreground')} title={sharedBy}>
        {sharedBy}
      </span>
      <span role="cell" className={cn(COLLECTED_WIDE_CELL, 'text-muted-foreground')}>
        {opened}
      </span>
      <div role="cell" className="flex justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${item.name} 메뉴`}
              data-testid={`drive-shared-menu-${item.shareLinkId}`}
              className={cn('rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground', HIT_AREA_COARSE)}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 max-w-[calc(100vw-2rem)]">
            <ActionMenuItems actions={actions} itemTestId={(key) => `drive-shared-action-${key}`} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
