// 채널 사이드바 — 내 채널만 노출. 상단 "+ 채널"(생성), "탐색"(브라우저) 액션. 비공개엔 자물쇠.
// 하단엔 DM 섹션(내 DM 목록 + 새 메시지 버튼).
import { Hash, Inbox, Lock, MessageSquare, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'

import { useSidebarAttention } from '@/components/layout/sidebar/sidebarContext'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { AgentBadge } from '@/components/users/AgentBadge'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useMyChannels } from '@/hooks/queries/useMyChannels'
import { useMyDms } from '@/hooks/queries/useMyDms'
import { useThreadsInboxUnreadCount } from '@/hooks/queries/useThreadsInboxUnreadCount'
import { useAuth } from '@/hooks/useAuth'
import { useIsMobile } from '@/hooks/useIsMobile'
import { channelBareName } from '@/lib/channelHashName'
import { previewLine } from '@/lib/conversationPreview'
import { dmAvatarPeople, dmDisplayName, isSelfDm } from '@/lib/dm'
import { failedWithoutData } from '@/lib/queryFailure'
import { SELECTED_NAV_CLASS, SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { ChannelBrowser } from './ChannelBrowser'
import { CreateChannelModal } from './CreateChannelModal'
import { DmAvatar } from './DmAvatar'
import { MobileConversationRow } from './MobileConversationRow'

// 미읽음 숫자 배지 — 데스크톱·모바일 행 공용(testid·99+ 상한 동일).
function UnreadBadge({ testId, count }: { testId: string; count: number }) {
  return (
    <span
      data-testid={testId}
      className="ml-auto flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-none text-destructive-foreground"
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

export function ChannelSidebar() {
  const { id } = useParams()
  const activeId = id ? Number(id) : undefined
  // 채널·DM 라우트가 같은 :id param 을 공유 → 활성 하이라이트가 교차로 켜지지 않도록 경로로 분기.
  const location = useLocation()
  const isDmRoute = location.pathname.startsWith('/chat/dms/')
  const isThreadsRoute = location.pathname === '/chat/threads/inbox'
  const channelsQuery = useMyChannels()
  const { data: channels, isLoading } = channelsQuery
  const { data: threadUnread = 0 } = useThreadsInboxUnreadCount()
  const { data: dms } = useMyDms()
  // 메뉴를 숨긴 동안 여는 버튼에 점을 띄운다 — 채널·DM·스레드에 안 읽은 것이 있을 때(WP-3398).
  useSidebarAttention(
    threadUnread > 0 ||
      !!channels?.some((c) => c.unreadCount > 0 || c.hasUnreadThreads) ||
      !!dms?.some((dm) => dm.unreadCount > 0),
  )
  const { user } = useAuth()
  const myId = user?.id ?? 0
  const isMobile = useIsMobile()
  // 셀프 DM(참여자가 나뿐) — 모바일 행 미리보기용
  const selfDm = dms?.find((dm) => isSelfDm(dm, myId))
  // self-DM 행 이름 — 모바일·데스크톱 칸 글과 데스크톱 호버 title(WP-2748)이 같은 값을 쓰게 한 곳에서 만든다.
  const selfName = user?.name ? `${user.name} (나)` : '나'
  // 행별 "지금 열린 대화" 판정 — 선택 표시(className)와 보조기기 aria-current 가 같은 값을 쓰게 한 곳에 둔다(WP-368).
  // 셀프 DM 은 /chat/dms/self 가 실제 DM id 로 리다이렉트하므로 그 id 로 열려 있어도 활성이다.
  const channelActive = (cid: number) => !isDmRoute && activeId === cid
  const dmActive = (dmId: number) => isDmRoute && activeId === dmId
  const selfActive = location.pathname === '/chat/dms/self' || (selfDm != null && dmActive(selfDm.id))
  const [createOpen, setCreateOpen] = useState(false)
  const [browseOpen, setBrowseOpen] = useState(false)

  return (
    <aside
      aria-label="대화 사이드바"
      className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40"
      data-testid="channel-sidebar"
    >
      {/* 앱 타이틀 헤더 — 레일과 동일한 아이콘 + 이름으로 "대화" 앱임을 명시(Slack 모델) */}
      <SidebarTitle icon={<MessageSquare className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>대화</SidebarTitle>

      {/* 상단 전역 진입: 스레드 인박스(크로스채널 미읽음). Slack Threads 위치. */}
      <div className="px-3 pt-2">
        <Link
          to="/chat/threads/inbox"
          data-testid="sidebar-threads-link"
          aria-current={isThreadsRoute ? 'page' : undefined}
          className={cn(
            'flex items-center gap-2 rounded-md px-3 py-1.5 text-sm',
            isThreadsRoute ? SELECTED_NAV_CLASS : 'text-muted-foreground hover:bg-accent/50',
          )}
        >
          <Inbox className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span>스레드</span>
          {threadUnread > 0 && (
            <span
              data-testid="sidebar-threads-badge"
              className="ml-auto flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-none text-destructive-foreground"
            >
              {threadUnread > 99 ? '99+' : threadUnread}
            </span>
          )}
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {/* 채널 섹션 헤더 — 탐색/생성 액션을 섹션 헤더에 배치(표준 사이드바 패턴).
            단추는 주 동작이라 최소 32px(icon-sm) — WP-2851 */}
        <div className="flex items-center justify-between px-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            채널
          </span>
          <div className="flex gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              data-testid="channel-browse-btn"
              aria-label="채널 탐색"
              onClick={() => setBrowseOpen(true)}
            >
              <Search className="h-4 w-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              data-testid="channel-create-btn"
              aria-label="채널 만들기"
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>
        {/* 첫 조회 실패는 다시 부르는 동안에도 안내를 그대로 둔다 — 「불러오는 중…」으로 바뀌면 다시 시도의 초점이 사라진다(WP-881). */}
        {isLoading && !failedWithoutData(channelsQuery) && <div className="px-3 text-sm text-muted-foreground">불러오는 중…</div>}
        {/* 첫 조회 실패는 채널 없는 화면과 구분해 안내 + 다시 시도(WP-865) */}
        {failedWithoutData(channelsQuery) && (
          <LoadErrorState
            variant="inline"
            title="채널 목록을 불러오지 못했습니다"
            queries={[channelsQuery]}
            testId="channel-list-error"
          />
        )}
        {/* WP-1774: 채널이 1건 이상일 때만 「채널 목록」 랜드마크를 낸다 — 0건·조회 실패에 빈 nav 가 남지 않게. */}
        {channels && channels.length > 0 && (
          <nav aria-label="채널 목록" className="mt-2 space-y-1">
            {channels.map((c) =>
              isMobile ? (
                <MobileConversationRow
                  key={c.id}
                  to={`/chat/channels/${c.id}`}
                  testId={`channel-link-${c.id}`}
                  testKey={String(c.id)}
                  active={channelActive(c.id)}
                  icon={
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      {c.visibility === 'PRIVATE' ? (
                        <Lock className="h-[18px] w-[18px]" data-testid={`channel-lock-${c.id}`} />
                      ) : (
                        <Hash className="h-[18px] w-[18px]" />
                      )}
                    </span>
                  }
                  name={c.visibility === 'PRIVATE' ? c.name : channelBareName(c.name)}
                  preview={previewLine(c.lastMessage, { meId: myId, isOneToOneDm: false })}
                  empty={!c.lastMessage}
                  at={c.lastMessage?.createdAt}
                  unread={c.unreadCount > 0}
                  badge={
                    c.unreadCount > 0 ? (
                      <UnreadBadge testId={`channel-unread-${c.id}`} count={c.unreadCount} />
                    ) : c.hasUnreadThreads ? (
                      <span
                        data-testid={`channel-unread-threads-${c.id}`}
                        className="h-2 w-2 rounded-full bg-muted-foreground"
                        aria-label="미읽은 스레드 있음"
                      />
                    ) : null
                  }
                />
              ) : (
              <Link
                key={c.id}
                to={`/chat/channels/${c.id}`}
                data-testid={`channel-link-${c.id}`}
                aria-current={channelActive(c.id) ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
                  channelActive(c.id)
                    ? SELECTED_NAV_CLASS
                    : 'text-muted-foreground hover:bg-accent/50',
                )}
              >
                {c.visibility === 'PRIVATE' ? (
                  <Lock className="h-4 w-4 shrink-0" data-testid={`channel-lock-${c.id}`} />
                ) : (
                  <Hash className="h-4 w-4 shrink-0" />
                )}
                {/* WP-2743: 말줄임으로 잘린 채널 이름을 호버 title 로 전체 읽게 한다(채널 헤더 제목·드라이브·이슈 목록과 같은 방식). */}
                <span className="truncate" title={c.visibility === 'PRIVATE' ? c.name : channelBareName(c.name)}>
                  {c.visibility === 'PRIVATE' ? c.name : channelBareName(c.name)}
                </span>
                {c.unreadCount > 0 && <UnreadBadge testId={`channel-unread-${c.id}`} count={c.unreadCount} />}
                {/* 채널 미읽음 없고 팔로우 중인 미읽음 스레드가 있으면 점 표시(숫자 뱃지보다 낮은 우선순위). */}
                {c.unreadCount === 0 && c.hasUnreadThreads && (
                  <span
                    data-testid={`channel-unread-threads-${c.id}`}
                    className="ml-auto h-2 w-2 shrink-0 rounded-full bg-muted-foreground"
                    aria-label="미읽은 스레드 있음"
                  />
                )}
              </Link>
              ),
            )}
          </nav>
        )}

        {/* DM 섹션 헤더 — 내 DM 목록 + 새 메시지 버튼(주 동작이라 최소 32px icon-sm — WP-2851). */}
        <div className="mt-5 flex items-center justify-between px-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            메시지
          </span>
          <Button
            size="icon-sm"
            variant="ghost"
            data-testid="dm-new-btn"
            aria-label="새 메시지"
            asChild
          >
            <Link to="/chat/new">
              <Plus className="h-4 w-4" />
            </Link>
          </Button>
        </div>
        <nav aria-label="메시지 목록" className="mt-2 space-y-1" data-testid="dm-list">
          {/* self-DM("나") 고정 항목 — 항상 맨 위. 클릭 시 find-or-create 후 진입. */}
          {isMobile ? (
            <MobileConversationRow
              to="/chat/dms/self"
              testId="dm-self-link"
              testKey="self"
              active={selfActive}
              icon={<UserAvatar user={{ id: myId, username: user?.username ?? '', name: user?.name ?? '나' }} size="lg" />}
              name={selfName}
              preview={previewLine(selfDm?.lastMessage, { meId: myId, isOneToOneDm: true })}
              empty={!selfDm?.lastMessage}
              at={selfDm?.lastMessage?.createdAt}
              unread={false}
            />
          ) : (
          <Link
            to="/chat/dms/self"
            data-testid="dm-self-link"
            aria-current={selfActive ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
              selfActive
                ? SELECTED_ROW_CLASS
                : 'text-muted-foreground hover:bg-accent/50',
            )}
          >
            {/* self-DM 아이콘 — 본인 이니셜 아바타로 다른 DM 과 시각 구분. */}
            <UserAvatar
              user={{ id: myId, username: user?.username ?? '', name: user?.name ?? '나' }}
              size="xs"
            />
            {/* WP-2748: 이름이 말줄임으로 잘려도 호버 title 로 전체를 읽게 한다 — 칸 글과 같은 값(selfName)을 쓴다. */}
            <span className="truncate" title={selfName}>{selfName}</span>
          </Link>
          )}
          {dms
            ?.filter((dm) => dm.participants.some((p) => p.userId !== myId))
            .map((dm) => {
              // 1:1 은 상대 아바타, 그룹은 앞의 두 상대를 반씩 나눈 아바타로 DM 을 시각 구분(WP-1466 — 첫 상대만 그리면 그 사람과의 1:1 방과 같아 보였다).
              const people = dmAvatarPeople(dm, myId)
              // 행 이름 — 칸 글과 호버 title(WP-2748)이 같은 값이 되도록 한 번만 계산한다.
              const name = dmDisplayName(dm, myId)
              if (isMobile) {
                return (
                  <MobileConversationRow
                    key={dm.id}
                    to={`/chat/dms/${dm.id}`}
                    testId={`dm-link-${dm.id}`}
                    testKey={String(dm.id)}
                    active={dmActive(dm.id)}
                    icon={people.length > 0 ? <DmAvatar people={people} size="lg" /> : <MessageSquare className="h-5 w-5" />}
                    name={name}
                    nameAdornment={
                      dm.participants.some((p) => p.kind === 'AGENT' && p.userId !== myId) ? <AgentBadge size="xs" /> : undefined
                    }
                    preview={previewLine(dm.lastMessage, {
                      meId: myId,
                      isOneToOneDm: dm.participants.filter((p) => p.userId !== myId).length === 1,
                    })}
                    empty={!dm.lastMessage}
                    at={dm.lastMessage?.createdAt}
                    unread={dm.unreadCount > 0}
                    badge={dm.unreadCount > 0 ? <UnreadBadge testId={`dm-unread-${dm.id}`} count={dm.unreadCount} /> : null}
                  />
                )
              }
              return (
              <Link
                key={dm.id}
                to={`/chat/dms/${dm.id}`}
                data-testid={`dm-link-${dm.id}`}
                aria-current={dmActive(dm.id) ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
                  dmActive(dm.id)
                    ? SELECTED_ROW_CLASS
                    : 'text-muted-foreground hover:bg-accent/50',
                )}
              >
                {people.length > 0 ? (
                  <DmAvatar people={people} size="xs" />
                ) : (
                  <MessageSquare className="h-4 w-4 shrink-0" />
                )}
                {/* min-w-0 — flex item 기본값(min-width:auto)만으로는 truncate가 실제로 축소되지 않음(#711) */}
                {/* WP-2748: 말줄임으로 잘린 DM 이름을 호버 title 로 전체 표시 — 칸 글과 같은 값(name)을 쓴다. */}
                <span className="min-w-0 truncate" title={name}>{name}</span>
                {/* 상대 중 AGENT 가 있으면 보라색 봇 배지 표시 */}
                {dm.participants.some((p) => p.kind === 'AGENT' && p.userId !== myId) && (
                  <AgentBadge size="xs" />
                )}
                {dm.unreadCount > 0 && <UnreadBadge testId={`dm-unread-${dm.id}`} count={dm.unreadCount} />}
              </Link>
              )
            })}
        </nav>
      </div>

      <CreateChannelModal open={createOpen} onOpenChange={setCreateOpen} />
      <ChannelBrowser open={browseOpen} onOpenChange={setBrowseOpen} />
    </aside>
  )
}
