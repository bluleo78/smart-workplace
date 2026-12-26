// 채널 헤더 — 이름·멤버수·아카이브 뱃지. 설정 드롭다운(OWNER/ADMIN: 이름변경, OWNER·시스템 ADMIN: 아카이브/해제),
// 멤버 버튼, 시스템 ADMIN: 삭제. 권한 없는 액션은 렌더하지 않는다(1차 방어).
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Folder, Lock, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { messagingApi } from '@/api/messaging'
import { DriveSpaceDrawer } from '@/components/drive/DriveSpaceDrawer'
import { useHeaderDensity } from '@/components/layout/HeaderDensityContext'
import { Page } from '@/components/layout/Page'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  useArchiveChannel,
  useDeleteChannel,
  useUnarchiveChannel,
} from '@/hooks/queries/useChannelMutations'
import { useAuth } from '@/hooks/useAuth'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { canManageChannel } from '@/lib/channelRoles'
import { findHeaderOpener } from '@/lib/findHeaderOpener'
import { cn } from '@/lib/utils'
import type { ChannelResponse } from '@/types/messaging'

export function ChannelHeader({
  channel,
  onOpenMembers,
  onOpenRename,
  onUnarchiveNameTaken,
  onFilesFocusLost,
  className,
}: {
  channel: ChannelResponse
  onOpenMembers: () => void
  onOpenRename: () => void
  /** 보관 해제가 같은 이름의 공개 채널 때문에 거절됐을 때 — 새 이름으로 해제하는 대화창을 연다(WP-1084). */
  onUnarchiveNameTaken: () => void
  /** 파일 드로워가 닫혔는데 초점을 돌려줄 단추가 없을 때(내보내져 「파일」 단추도 사라짐, 주소로 바로 열림) — 화면이 초점 자리를 정한다. */
  onFilesFocusLost: () => void
  /** 헤더 바 추가 클래스 — 모바일 스레드 전체폭일 때 채널 헤더를 숨기는 용도(채널 컬럼과 함께 가려짐). */
  className?: string
}) {
  // 시스템 ADMIN 판정 — AdminRoute 와 동일하게 useAuth().isAdmin 사용.
  const { isAdmin } = useAuth()
  const navigate = useNavigate()
  const archive = useArchiveChannel(channel.id)
  // 보관 해제 — 이름이 겹쳐 거절되면 막다른 오류 대신 새 이름 대화창으로 잇는다(WP-1084).
  const unarchive = useUnarchiveChannel(channel.id, { onNameTaken: onUnarchiveNameTaken })
  const del = useDeleteChannel()
  // 멤버 수 단추의 접근 이름 — 모바일·데스크톱 공통, 데스크톱은 같은 문구를 툴팁(title)으로도 보인다(숫자만 보이는 단추를 「멤버 N명」으로 읽게 함, WP-2464).
  const membersLabel = `멤버 ${channel.memberCount}명`
  const [confirmDelete, setConfirmDelete] = useState(false)

  // 서버 권한과 같게 나눈다(WP-1132) — 이름 변경은 채널 OWNER/ADMIN(requireManage), 보관·보관 해제는 OWNER 또는 시스템 ADMIN(requireOwner).
  // 보관된 채널은 서버가 이름 변경을 거절한다(WP-508) — 입력창을 숨기는 것과 같은 기준으로 숨긴다(WP-843).
  const canRename = canManageChannel(channel.role) && !channel.archived
  const canArchive = channel.role === 'OWNER' || isAdmin

  // #76 → 채널 파일 드로워 — 열림 = URL ?files=1(WP-207). 시스템 뒤로가기가 드로워(와 그 안 폴더)부터 닫는다.
  // 닫을 때(콜드 진입) 드로워 안 하위 키(폴더·미리보기·휴지통)도 함께 지운다.
  const filesParam = useHistoryParam('files', { clear: ['filesFolder', 'preview', 'view'] })
  // 채널 파일(연동 드라이브 공간)은 멤버 전용 — 보관된 공개 채널을 읽는 비멤버(WP-621)에겐 버튼을 보이지 않고,
  // 드로워를 연 채 내보내지면 닫아 참여 안내를 가리지 않는다(WP-3635).
  const showFiles = channel.member
  const filesOpen = showFiles && filesParam.value === '1'
  // 멤버가 아니게 되면 주소의 열림 표시도 지운다 — 남겨 두면 다시 참여하거나 초대된 순간 드로워가 저절로 열려 대화를 가린다(WP-3635).
  const { value: filesValue, close: closeFiles } = filesParam
  useEffect(() => {
    if (!showFiles && filesValue != null) closeFiles()
  }, [showFiles, filesValue, closeFiles])
  // 연동 공간 보장(POST, 멱등) — 드로워가 열려 있을 때만. 딥링크·새로고침으로 ?files=1 이 남아 있어도 다시 보장한다.
  const filesSpace = useQuery({
    queryKey: ['drive', 'channel-space', channel.id],
    queryFn: () => messagingApi.ensureChannelDriveSpace(channel.id).then((r) => r.data.spaceId),
    enabled: filesOpen,
    staleTime: Infinity,
  })
  // 머리 줄에서 연 파일 창인지 — 주소로 바로 연 창은 돌려줄 단추가 없어 화면이 초점 자리(대화 칸)를 정한다.
  const openedFromHeader = useRef(false)
  const openFiles = () => {
    openedFromHeader.current = true
    filesParam.open('1')
  }
  // 창을 연 사이 접힘이 바뀌면 연 단추가 사라진다 — 지금 보이는 「파일」 또는 ⋯ 를 찾는다(WP-3657).
  const headerFilesOpener = () =>
    showFiles && openedFromHeader.current ? findHeaderOpener(['channel-files-button', 'mobile-header-more']) : null
  // 창이 닫힌 뒤 사용자가 아직 아무것도 누르지 않은 동안 — 이때 접힘이 바뀌어 초점이 사라지면 우리가 돌려준 단추가 없어진 것이다.
  const justClosed = useRef(false)
  const wasFilesOpen = useRef(false)
  useLayoutEffect(() => {
    const closed = wasFilesOpen.current && !filesOpen
    wasFilesOpen.current = filesOpen
    if (!closed) return
    justClosed.current = true
    const interacted = new AbortController()
    const forget = () => {
      justClosed.current = false
      interacted.abort()
    }
    // 다음에 주소로 바로 열린 창까지 「머리 줄에서 열었다」 로 남지 않게 함께 지운다. 단추로 다시 열면 이 뒤의 click 이 새로 표시한다.
    const onInput = () => {
      forget()
      openedFromHeader.current = false
    }
    const options = { capture: true, signal: interacted.signal }
    document.addEventListener('keydown', onInput, options)
    document.addEventListener('pointerdown', onInput, options)
    return forget
  }, [filesOpen])

  // 삭제 확인 다이얼로그·파일 드로워 — 데스크톱 헤더 안(기존 위치) 또는 모바일 병합 헤더 옆에 둔다.
  const overlays: ReactNode = (
    <>
      {/* 삭제 확인 다이얼로그 — 제어형 AlertDialog 사용(DeleteConfirmDialog 는 trigger 기반). */}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>채널 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {/* 연동 드라이브 공간도 함께 영구 삭제된다(WP-525) — 파일을 잃는다는 것을 미리 알린다. */}
              채널과 모든 메시지가 영구 삭제됩니다. 채널 드라이브의 파일도 함께 삭제됩니다. 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            {/* 파괴적 작업임을 시각적으로 표시 */}
            <AlertDialogAction
              variant="destructive"
              data-testid="channel-delete-confirm"
              onClick={async () => {
                await del.mutateAsync(channel.id)
                navigate('/chat')
              }}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 채널 파일 드로워 — 대화 컨텍스트를 유지한 채 연동 드라이브 공간 표시. */}
      <DriveSpaceDrawer
        open={filesOpen}
        spaceId={filesSpace.data ?? null}
        failed={filesSpace.isError}
        title={channel.name}
        onClose={filesParam.close}
        onFocusLost={() => {
          const opener = headerFilesOpener()
          if (opener) opener.focus()
          else onFilesFocusLost()
        }}
      />
    </>
  )

  const isMobile = useIsMobile()
  // 제목 자리가 모자란 판정(WP-1415)이 서면 데스크톱도 파일·설정을 ⋯ 로 접어 채널 이름 자리를 낸다(WP-3657). 모바일은 쓰지 않는다.
  const { folded } = useHeaderDensity()
  // 창이 닫힌 직후에는 머리 줄이 펴져 있다가 곧 다시 접힐 수 있다 — 방금 초점을 받은 단추가 사라지면 다시 찾아 준다.
  useLayoutEffect(() => {
    if (justClosed.current && focusLostOrDetached()) headerFilesOpener()?.focus()
    // 접힘이 바뀐 커밋에서만 본다 — headerFilesOpener 는 그 시점의 ref 와 권한만 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folded])
  // ⋯ 메뉴에 담는 평평한 항목(U1-2) — 모바일과 접힌 데스크톱이 함께 쓴다. 드롭다운 안의 드롭다운을 피하려 설정 하위 항목을 그대로 펼친다.
  // 할 수 있는 것이 없으면 null — 두 헤더 모두 ⋯ 를 두지 않는다.
  const menuItems =
    showFiles || canRename || canArchive ? (
      <>
        {showFiles && (
          // data-keep-menu: 접힌 데스크톱에서는 「파일」 하나뿐이어도 글자 단추로 내놓지 않고 ⋯ 에 둔다. 모바일은 하나면 글자 단추.
          <button type="button" data-testid="channel-files-button" data-keep-menu={isMobile ? undefined : true} onClick={openFiles}>
            <Folder className="h-4 w-4" /> 파일
          </button>
        )}
        {canRename && (
          <button type="button" data-testid="channel-rename-action" onClick={onOpenRename}>이름 변경</button>
        )}
        {canArchive &&
          (channel.archived ? (
            <button type="button" data-testid="channel-unarchive-action" onClick={() => unarchive.mutate(undefined)}>보관 해제</button>
          ) : (
            <button type="button" data-testid="channel-archive-action" onClick={() => archive.mutate()}>보관</button>
          ))}
        {isAdmin && (
          <button type="button" data-testid="channel-delete-action" className="text-destructive" onClick={() => setConfirmDelete(true)}>
            채널 삭제
          </button>
        )}
      </>
    ) : null

  if (isMobile) {
    // 모바일: 병합 상세 헤더(‹ + 채널명 + 멤버 수 + ⋯ + ✦) 한 줄(U1-1). 파일·관리 액션은 ⋯ 메뉴의 평평한 항목으로.
    return (
      <>
        <Page.Header
          data-testid="channel-header"
          className={className}
          title={
            <span className="flex min-w-0 items-center gap-1">
              {channel.visibility === 'PRIVATE' && <Lock className="h-4 w-4 shrink-0 text-muted-foreground" />}
              <span className="truncate" title={channel.name} data-testid="channel-header-name">{channel.name}</span>
              {channel.archived && (
                <Badge variant="secondary" data-testid="channel-archived-badge">보관됨</Badge>
              )}
            </span>
          }
          mobilePrimaryAction={
            <button
              type="button"
              data-testid="channel-members-btn"
              aria-label={membersLabel}
              onClick={onOpenMembers}
              className="flex h-11 shrink-0 items-center gap-1 px-2 text-sm text-muted-foreground"
            >
              <Users className="h-4 w-4" />
              <span data-testid="channel-header-membercount">{channel.memberCount}</span>
            </button>
          }
          mobileActions={menuItems}
        />
        {overlays}
      </>
    )
  }

  // 데스크톱: 페이지 표준 헤더(Page.Header) — 채널 화면 전체 폭(스레드 칸 위까지)을 덮는 h-14 바.
  // 제목 슬롯 안 span 이 말줄임 대상(block truncate) — 긴 채널명 #797 회귀 테스트가 이 요소의 넘침을 본다.
  return (
    <>
      <Page.Header
        data-testid="channel-header"
        className={className}
        leading={channel.visibility === 'PRIVATE' ? <Lock className="h-4 w-4 shrink-0 text-muted-foreground" /> : undefined}
        title={
          <span className="block truncate" title={channel.name} data-testid="channel-header-name">
            {channel.name}
          </span>
        }
        meta={
          <>
            {channel.archived && (
              <Badge variant="secondary" data-testid="channel-archived-badge">
                보관됨
              </Badge>
            )}
            {/* 같은 meta 슬롯·헤더 줄 단추 높이를 32px 로 맞춤(WP-2850) — raw button 은 20px 라 파일·설정 단추보다 낮았다. */}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              // 접힌 동안은 왼쪽 여백을 빼고 좌우 안쪽 여백을 4px 로 줄여 채널 이름 자리를 더 낸다(WP-3657). has-[>svg] 는 size="sm" 의 아이콘 여백까지 덮는다.
              className={cn('text-muted-foreground', folded ? 'px-1 has-[>svg]:px-1' : 'ml-2')}
              data-testid="channel-members-btn"
              aria-label={membersLabel}
              title={membersLabel}
              onClick={onOpenMembers}
            >
              <Users className="h-4 w-4" />
              <span data-testid="channel-header-membercount">{channel.memberCount}</span>
            </Button>
          </>
        }
        // 접을 수 있는 보조 단추로 넘긴다 — 접히면 드롭다운 대신 평평한 항목 묶음을 ⋯ 에 담는다(WP-3657).
        auxiliaryActions={
          menuItems &&
          (folded ? (
            menuItems
          ) : (
            <>
              {/* 우측 고정 그룹 — 채널명 길이와 무관하게 항상 같은 위치. 파일 버튼은 모든 멤버 노출,
                  설정 드롭다운은 관리자만(#76 파일 위치는 이슈 헤더 액션과 동일하게 우측 고정으로 통일).
                  파일 버튼도 이웃 설정 단추와 같은 Button size="sm"(32px) — 같은 슬롯의 단추는 높이를 맞춘다. */}
              {showFiles && (
                <Button type="button" size="sm" variant="ghost" data-testid="channel-files-button" onClick={openFiles}>
                  <Folder className="h-4 w-4" />
                  <span>파일</span>
                </Button>
              )}

              {/* 할 수 있는 조작이 하나라도 있을 때만 설정 드롭다운 노출(시스템 ADMIN 은 보관·삭제). */}
              {(canRename || canArchive) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost" data-testid="channel-settings-btn">
                      설정 <ChevronDown className="ml-1 h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {canRename && (
                      <DropdownMenuItem
                        data-testid="channel-rename-action"
                        onClick={onOpenRename}
                      >
                        이름 변경
                      </DropdownMenuItem>
                    )}
                    {canArchive &&
                      (channel.archived ? (
                        <DropdownMenuItem
                          data-testid="channel-unarchive-action"
                          onClick={() => unarchive.mutate(undefined)}
                        >
                          보관 해제
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          data-testid="channel-archive-action"
                          onClick={() => archive.mutate()}
                        >
                          보관
                        </DropdownMenuItem>
                      ))}
                    {/* 시스템 ADMIN 만 채널 하드 삭제 가능. */}
                    {isAdmin && (
                      <>
                        {/* 시스템 ADMIN 은 늘 보관(해제) 항목이 위에 있다. */}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          data-testid="channel-delete-action"
                          className="text-destructive"
                          onClick={() => setConfirmDelete(true)}
                        >
                          채널 삭제
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          ))
        }
      />
      {overlays}
    </>
  )
}
