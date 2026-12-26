// 채널 메시지 뷰 — 헤더 + 히스토리 + 실시간 + optimistic 전송. 비공개 비멤버는 404 → 채널 없음.
// Phase 5: 우측 스레드 패널(ThreadPanel) — URL ?thread 로 토글(WP-207, 모바일은 전체폭).
// A9: AI 에이전트 작업 중 유령 버블 — onMessagingProgress 구독으로 채널별 진행 상태 렌더.
import { Hash } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { AiWorkingBubble } from '@/components/chat/AiWorkingBubble'
import { CatchupSummarizeButton } from '@/components/chat/CatchupSummarizeButton'
import { ChannelCatchupCard } from '@/components/chat/ChannelCatchupCard'
import { ChannelHeader } from '@/components/chat/ChannelHeader'
import { ChannelJoinNotice } from '@/components/chat/ChannelJoinNotice'
import { ChannelMembersPanel } from '@/components/chat/ChannelMembersPanel'
import { ChannelMessageComposer } from '@/components/chat/ChannelMessageComposer'
import { ChatEmptyActionButton } from '@/components/chat/ChatEmptyActionButton'
import { ChatEmptyState } from '@/components/chat/ChatEmptyState'
import { MessageList } from '@/components/chat/MessageList'
import { MessageScrollArea } from '@/components/chat/MessageScrollArea'
import { RenameChannelModal } from '@/components/chat/RenameChannelModal'
import { ThreadPanel } from '@/components/chat/ThreadPanel'
import { useComposerFocus } from '@/components/chat/useComposerFocus'
import { emptyStateIconClass } from '@/components/layout/empty-state'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import type { MentionCandidate } from '@/components/mentions/types'
import { Button } from '@/components/ui/button'
import { useChannelCatchup } from '@/hooks/queries/useChannelCatchup'
import { useChannelDetail } from '@/hooks/queries/useChannelDetail'
import { useChannelMembers } from '@/hooks/queries/useChannelMembers'
import { useChannelMessages } from '@/hooks/queries/useChannelMessages'
import { useCreateMessage } from '@/hooks/queries/useCreateMessage'
import { useMarkMessageRead } from '@/hooks/queries/useMarkMessageRead'
import { useMentionAgents } from '@/hooks/queries/useMentionAgents'
import { useAiAvailable } from '@/hooks/useAiAvailable'
import { useAiWorkingBubbles } from '@/hooks/useAiWorkingBubbles'
import { useAuth } from '@/hooks/useAuth'
import { useDepartingConversation } from '@/hooks/useDepartingConversation'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useEntryMaxMessageId } from '@/hooks/useEntryMaxMessageId'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusRow } from '@/hooks/useListFocusRescue'
import { useConversationLinkJump } from '@/hooks/useMessageLinkJump'
import { onChannelProgress } from '@/hooks/useMessageStream'
import { useOpenThread } from '@/hooks/useOpenThread'
import { useReadBaselineDetail } from '@/hooks/useReadBaselineDetail'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { buildChannelContext } from '@/lib/aiScreenContext/builders/messaging'
import { shouldAutoShowCatchup } from '@/lib/catchupGate'
import { catchupWatermark } from '@/lib/catchupWatermark'
import { useChannelDetailView } from '@/lib/channelDetailState'
import { channelHashName } from '@/lib/channelHashName'
import { canJoinChannel } from '@/lib/channelRoles'
import { channelEmptyAction } from '@/lib/chatEmptyAction'
import { chatEntryAnchor } from '@/lib/chatEntryAnchor'
import { channelMentionCandidates } from '@/lib/mentionCandidates'
import { failedWithoutData } from '@/lib/queryFailure'
import { revealMessageById } from '@/lib/revealMessageRow'
import { firstUnreadMessageId, unreadFromOthersCount } from '@/lib/unreadBoundary'
import { cn } from '@/lib/utils'
import type { ChannelResponse, MessageResponse, UserKind } from '@/types/messaging'

// WP-54: 채널 화면 컨텍스트 등록 훅. 채널 상세 로드 전/오류 시 null(미등록).
// 메모 의존성은 원시값만 사용 — 메시지 캐시 배열 참조가 바뀌어도 내용이 같으면 재등록하지 않는다.
// (컴포넌트 밖 훅으로 분리: React Compiler 가 본문 내 수동 메모의 보존 불가를 지적하는 것을 피한다.)
function useChannelScreenContext(
  channelId: number | undefined,
  detail: ChannelResponse | undefined,
  threadParent: MessageResponse | null,
) {
  const threadId = threadParent?.id
  const threadAuthor = threadParent?.authorName ?? ''
  const threadBody = threadParent?.body ?? ''
  const threadReplies = threadParent?.replyCount ?? 0
  const name = detail?.name
  const memberCount = detail?.memberCount
  const archived = detail?.archived
  const ctx = useMemo(
    () =>
      name != null && memberCount != null && archived != null && channelId != null
        ? buildChannelContext({
            channelId,
            name,
            memberCount,
            archived,
            thread:
              threadId != null
                ? { id: threadId, authorName: threadAuthor, body: threadBody, replyCount: threadReplies }
                : null,
          })
        : null,
    [channelId, name, memberCount, archived, threadId, threadAuthor, threadBody, threadReplies],
  )
  useRegisterAiScreenContext(ctx)
}

export default function ChannelPage() {
  const { id } = useParams()
  const channelId = id ? Number(id) : undefined
  const { user } = useAuth()
  const detail = useChannelDetail(channelId)
  // 주소의 채널 번호가 1 이상의 정수가 아니면(/chat/channels/abc) 조회가 시작되지 않아 「불러오는 중…」에 멈췄다(WP-925).
  // 없는 채널과 같게 안내하되, 다시 해도 소용없으니 「다시 시도」는 두지 않는다.
  const validChannelId = Number.isInteger(channelId) && (channelId ?? 0) > 0
  // 화면 갈래(WP-2456) — 404 등 영구 오류는 존재 은닉(채널 없음), 첫 조회의 일시 오류는 불러오기 실패 안내(다시 시도 중에도 유지),
  // 받아 둔 상세 + 일시 오류는 화면 유지(WP-2455). 훅이라 조기 return 보다 위에 둔다.
  const view = useChannelDetailView(detail, validChannelId, channelId)
  // 탭 제목 — 「# {채널} · 대화」(WP-814).
  useDocumentTitle([detail.data && channelHashName(detail.data.name, ' '), '대화'])
  // 구성원이 아닌 공개 채널(WP-3635) — 메시지·입력창 대신 참여 안내를 보이고 조회를 끈다. 보던 중 내보내져도 상세 무효화로 여기에 걸린다.
  // 데이터 유무가 아니라 구성원 여부로 가른다(캐시 비우기는 effect 라 한 번은 옛 메시지가 남는다). DM 은 비공개라 해당 없다.
  // 스스로 나가는 중에는 구성원이던 마지막 상세로 그린다 — /chat 으로 옮기기 전에 상세가 먼저 비구성원으로 바뀌어도 참여 안내나
  // 멤버 창의 「채널 참여」가 비치거나 「파일」 단추가 사라지지 않게(DmPage 의 lastDm 과 같은 방식 — 렌더 중 상태 맞추기).
  const departing = useDepartingConversation(channelId)
  const [lastJoined, setLastJoined] = useState<ChannelResponse>()
  if (detail.data?.member && detail.data !== lastJoined) setLastJoined(detail.data)
  const shown = departing && lastJoined ? lastJoined : detail.data
  const needsJoin = shown != null && canJoinChannel(shown)
  // 상세를 받기 전에는 메시지를 함께 받는다(구성원의 첫 진입을 늦추지 않는다).
  const messagesQuery = useChannelMessages(channelId, !needsJoin)
  const { data } = messagesQuery
  // 메시지 목록이 데이터 없이 실패했는지(WP-3052) — 빈 영역으로 두면 「대화가 사라졌다」로 오인한다. isError 가 아니라 failedWithoutData 로
  // 판정해 다시 시도로 부르는 중(pending)에도 안내를 유지한다(WP-881).
  const messagesFailed = failedWithoutData(messagesQuery)
  // useMemo — 같은 조회 결과면 같은 배열(WP-2543): 목록 훅이 이 화면이 다시 그려질 때마다 새로 돌지 않게.
  const messages = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  // 메시지 링크(?message) — 그 메시지까지 거슬러 올라가 강조한다(WP-1236). 스레드 답글이 아니면 진입 앵커도 그 메시지다.
  // 메시지 행을 다 그렸는지(WP-2550) — 긴 대화를 열 때 행을 나눠 그리는 동안 이전 불러오기·링크 이동을 미룬다.
  // 화면은 대화마다 key 로 다시 마운트되므로(App.tsx KeyedByParam) 대화를 바꾸면 false 에서 다시 시작한다.
  const [rowsComplete, setRowsComplete] = useState(false)
  const messageAnchor = useConversationLinkJump(messagesQuery, rowsComplete)
  const { data: channelMembers } = useChannelMembers(channelId)
  const { data: agentCandidates } = useMentionAgents()
  const aiAvailable = useAiAvailable()
  // @멘션 후보 = 채널 멤버 ∪ 워크스페이스 AGENT, 비서 비가용이면 AGENT 제외(게이트).
  // useMemo — 같은 멤버·가용 여부면 같은 배열을 넘겨, 메시지 행(memo)이 이 화면이 다시 그려질 때마다 다시 그려지지 않게 한다(WP-2543).
  const mentionMembers: MentionCandidate[] = useMemo(
    () => channelMentionCandidates(channelMembers, agentCandidates, aiAvailable),
    [channelMembers, agentCandidates, aiAvailable],
  )
  const [membersOpen, setMembersOpen] = useState(false)
  // 빈 채널의 「첫 메시지 보내기」가 입력 칸으로 초점을 주기 위한 감싸개 ref.
  const { composerRef, focusComposer } = useComposerFocus()
  const [renameOpen, setRenameOpen] = useState(false)
  // 이름 대화창의 용도 — 이름 변경, 또는 이름이 겹쳐 거절된 보관 해제를 새 이름으로 다시 하기(WP-1084).
  const [renameMode, setRenameMode] = useState<'rename' | 'unarchive'>('rename')

  // 열린 스레드(?thread) — 판정·모바일 탭바 숨김은 DmPage 와 공용(useOpenThread, WP-207·WP-1083).
  const location = useLocation()
  const { threadParam, openThreadParent, threadShown } = useOpenThread(messages, !needsJoin)
  const isMobile = useIsMobile()

  // WP-54: 채널 화면 컨텍스트 등록 — 채널 + 열린 스레드(루트 메시지).
  useChannelScreenContext(channelId, detail.data, openThreadParent)

  // AI 작업 중 유령 버블 — 진행 이벤트·새 AGENT 메시지·TTL 규칙은 useAiWorkingBubbles(DmPage 와 공용).
  const messagesLoaded = data !== undefined
  const working = useAiWorkingBubbles(channelId, onChannelProgress, messages, messagesLoaded)

  // 읽음 기준점 상세 — 평소엔 지금 상세, 방문 중 멤버 창·참여 안내에서 참여했을 때만 참여 직전 상세를 얼린다(WP-2453).
  // watermark = 서버 원본(null 가능: 빈 채널 가입·비멤버) — 구분선 전용. 캐치업은 catchupSince 를 쓴다(WP-256).
  // freezeReadBaseline = 이 화면의 멤버 창이나 참여 안내에서 참여에 성공했을 때 부른다.
  const { markSource, freeze: freezeReadBaseline } = useReadBaselineDetail(shown)
  const watermark = markSource?.lastReadMessageId ?? null
  const catchupSince = catchupWatermark(markSource)
  // 진입 시점 최대 메시지 id — 진입 후 도착한 라이브 메시지(내 전송·AI 답글·남의 신규)를 미읽음 경계에서 제외(#491).
  const entryMaxId = useEntryMaxMessageId(channelId, messages, messagesLoaded)
  // 미읽음 = watermark 초과 + 진입 시점 이하(라이브 제외) + 내가 보내지 않은 메시지.
  const unreadDividerBeforeId = firstUnreadMessageId(messages, watermark, user?.id, entryMaxId)

  // 참여 안내와 대화가 서로 바뀌면 초점을 쥔 단추·입력창이 사라진다(WP-3635) — 다음 Tab 이 화면 맨 위부터 시작하지 않게 대화 칸으로 옮긴다.
  // 입력창은 늦게 불러오는 데다(ChannelMessageComposer) 휴대폰에서는 키보드가 올라와 쓰지 않는다. 초점이 다른 곳에 있으면 건드리지 않는다.
  const columnRef = useRef<HTMLDivElement>(null)
  // 지금 그린 갈래 — 상세를 받기 전은 null 이라, 채널을 처음 열 때는 초점을 옮기지 않는다.
  const branch = shown ? needsJoin : null
  const shownBranch = useRef(branch)
  useEffect(() => {
    const switched = shownBranch.current != null && shownBranch.current !== branch
    shownBranch.current = branch
    if (switched && columnRef.current && focusLostOrDetached()) focusRow(columnRef.current)
  }, [branch])
  const focusColumn = () => {
    if (columnRef.current) focusRow(columnRef.current)
  }

  // 캐치업 카드 — 진입 시 미읽음을 AI가 요약. 진입-고정 기준점(null→0 해석) + 진입 스냅샷 사용.
  // 자동 임계 게이트용 미읽음 카운트(첫 페이지로 ≥5 판별 충분).
  const unreadCount = unreadFromOthersCount(messages, catchupSince, user?.id, entryMaxId)
  const [catchupManual, setCatchupManual] = useState(false)
  const [catchupDismissed, setCatchupDismissed] = useState(false)

  const showCatchupCard =
    !catchupDismissed && catchupSince != null && (shouldAutoShowCatchup(unreadCount) || catchupManual)
  const showCatchupButton =
    !catchupDismissed && !showCatchupCard && catchupSince != null && unreadCount >= 1 && unreadCount <= 4
  const catchup = useChannelCatchup(channelId, catchupSince, showCatchupCard)
  const markReadFromCatchup = useMarkMessageRead(channelId)

  // "확인했어요 → 최신으로" = 최신까지 읽음 처리 + 카드 닫기 + 맨 아래로 점프.
  const confirmCatchup = () => {
    const latest = messages.reduce((mx, m) => (m.id > mx ? m.id : mx), 0)
    if (latest > 0) markReadFromCatchup(latest)
    setCatchupDismissed(true)
    if (latest > 0) revealMessageById(latest)
  }

  // 목록에 현재 보이는 행 묶음을 기준으로 원문 이동과 확인을 활성화한다.
  const renderCatchup = (rowsDone: boolean) => {
    if (showCatchupCard) {
      return (
        <ChannelCatchupCard
          data={catchup.data}
          isLoading={catchup.isLoading}
          isError={catchup.isError}
          actionsDisabled={!rowsDone}
          onConfirm={confirmCatchup}
          onClose={() => setCatchupDismissed(true)}
          onJumpToMessage={revealMessageById}
        />
      )
    }
    return showCatchupButton ? (
      <div className="mx-4 my-2">
        <CatchupSummarizeButton onClick={() => setCatchupManual(true)} />
      </div>
    ) : null
  }
  // 진입 앵커(WP-2550) — 링크 메시지 > 미읽음 구분선 > 캐치업 카드·버튼. 앵커가 있으면 그 행을 바로 찾아가야 하고 최신 행이 먼저 보이면
  // 안 되므로(최신 행이 보이면 자동 읽음 처리돼 캐치업이 무의미해진다, WP-256) 스크롤 앵커와 나눠 그리기 끄기가 같은 값을 쓴다.
  const entryAnchor = messageAnchor ?? chatEntryAnchor(unreadDividerBeforeId, showCatchupCard || showCatchupButton)

  // user 가 없으면 작성 비활성 대비 기본값. 정상 흐름에선 ProtectedRoute 가 user 를 보장한다.
  const me = user
    ? { id: user.id, name: user.name, kind: (user.kind ?? 'HUMAN') as UserKind }
    : { id: 0, name: '', kind: 'HUMAN' as UserKind }
  const create = useCreateMessage(channelId ?? 0, me)

  if (view === 'not-found') {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground"
        data-testid="channel-not-found"
      >
        <p className="text-sm text-destructive">채널을 찾을 수 없습니다.</p>
        {validChannelId && (
          <Button variant="outline" size="sm" onClick={() => detail.refetch()}>다시 시도</Button>
        )}
      </div>
    )
  }

  if (view === 'load-error') {
    return <LoadErrorState title="채널을 불러오지 못했습니다" queries={[detail]} testId="channel-load-error" />
  }

  if (!shown) {
    return <div className="p-4 text-sm text-muted-foreground">불러오는 중…</div>
  }

  // DM 은 채널 화면이 아니라 DM 화면에서 연다 — 이름이 없고(null) 헤더·이름 바꾸기·멤버 관리가 채널 전용이다. 스레드 인박스·첨부·드라이브
  // 백링크처럼 채널 주소로 들어온 DM 은 같은 ?thread 와 넘겨받은 state(스레드 루트)를 그대로 들고 DM 화면으로 바꿔 간다(WP-1083).
  if (shown.kind === 'DM') {
    return <Navigate to={`/chat/dms/${shown.id}${location.search}${location.hash}`} replace state={location.state} />
  }

  const channel = shown
  // 빈 채널의 다음 행동 — 없으면(null) 빈 상태에 action 슬롯을 넘기지 않아 빈 여백이 생기지 않는다(WP-1859).
  const emptyAction = channelEmptyAction(channel)
  // 모바일 스레드는 전체폭 상세 — 채널 헤더·채널 컬럼을 함께 숨기고 스레드 자체 헤더(‹)만 보인다(WP-207).
  const hideChannel = isMobile && threadShown
  return (
    // 페이지 틀 — 채널 헤더는 전체 폭(스레드 칸 위까지), 그 아래 본문이 [채널 컬럼 | 스레드 칸] 으로 나뉜다.
    // 스레드 칸이 헤더 옆 화면 맨 위까지 올라가 앱 사이드 패널처럼 보이지 않게 헤더를 가로 분할 밖으로 꺼냈다.
    <Page>
      <ChannelHeader
        channel={channel}
        onOpenMembers={() => setMembersOpen(true)}
        onOpenRename={() => {
          setRenameMode('rename')
          setRenameOpen(true)
        }}
        onUnarchiveNameTaken={() => {
          setRenameMode('unarchive')
          setRenameOpen(true)
        }}
        onFilesFocusLost={focusColumn}
        className={cn(hideChannel && 'hidden')}
      />
      <Page.Body padded={false}>
        {/* 채널 본문 컬럼 — 스레드 칸과 가로 분할.
            min-w-0: flex 자식의 기본 min-width:auto 때문에 긴 첨부 파일명의 min-content 폭만큼 컬럼이 부모를 넘어 커지는 것을 막는다. */}
        <div
          ref={columnRef}
          data-testid="channel-column"
          className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col outline-none', hideChannel && 'hidden')}
        >
          {/* 여기까지 왔다면 isError 는 받아 둔 상세 + 일시 오류뿐이다 — 화면은 두고 배너로 알린다(WP-2455). */}
          {detail.isError && (
            <LoadErrorState variant="banner" title="채널 정보를 새로 받지 못했습니다" queries={[detail]} testId="channel-detail-refetch-error" />
          )}
          {needsJoin ? (
            <ChannelJoinNotice channelId={channel.id} onJoined={freezeReadBaseline} />
          ) : (
            <>
              <MessageScrollArea
                depKey={`${messages.length}:${messages[0]?.id ?? 0}`}
                initialAnchor={entryAnchor}
                anchorPending={!messagesLoaded}
                // 맨 위로 올리면 앞 페이지를 받아 붙인다(WP-1471) — 링크 점프(useConversationLinkJump)와 같은 무한 조회를 공유한다.
                older={messagesQuery}
                contentReady={rowsComplete}
              >
                <MessageList
                  messages={messages}
                  // 상단 캐치업 앵커는 고정 래퍼가 먼저 있으므로 오래된 행부터 나눠 그린다. 중심 앵커는 즉시 찾아야 해 기존처럼 한 번에 그린다.
                  progressive={entryAnchor == null || entryAnchor.align === 'start'}
                  progressiveFromStart={entryAnchor?.align === 'start'}
                  markReadReady={messagesLoaded && rowsComplete && !detail.isPending}
                  onRowsComplete={setRowsComplete}
                  linkDm={false}
                  // 긴 대화는 화면에서 먼 행의 안쪽을 내린다(WP-3282).
                  windowed
                  openThreadId={openThreadParent?.id}
                  // 첫 조회 전엔 첨부 뷰어 열림 표식을 지우지 않는다(새로고침 뒤 다시 열기, WP-279).
                  ready={messagesLoaded}
                  channelId={channel.id}
                  currentUserId={me.id}
                  members={mentionMembers}
                  onOpenThread={(id) => threadParam.open(String(id))}
                  readOnly={channel.archived}
                  // 멤버가 아닌 열람자(보관된 공개 채널, WP-621)는 읽음 상태가 없다 — 읽음 표시 요청을 보내지 않는다.
                  disableMarkRead={!channel.member}
                  unreadDividerBeforeId={unreadDividerBeforeId}
                  renderCatchup={renderCatchup}
                  emptyState={
                    messagesFailed ? (
                      <LoadErrorState title="메시지를 불러오지 못했습니다" queries={[messagesQuery]} testId="channel-messages-load-error" />
                    ) : data ? (
                      <ChatEmptyState
                        icon={<Hash className={emptyStateIconClass} />}
                        title={channelHashName(channel.name)}
                        description={`이것은 ${channelHashName(channel.name)} 채널의 시작입니다.`}
                        action={
                          emptyAction && (
                            <ChatEmptyActionButton
                              action={emptyAction}
                              onInvite={() => setMembersOpen(true)}
                              onCompose={focusComposer}
                            />
                          )
                        }
                      />
                    ) : undefined
                  }
                />
              </MessageScrollArea>
              {/* AI 작업 중 유령 버블 — progress 이벤트 발생 시 메시지 목록 하단에 렌더 */}
              {working.size > 0 && (
                <ul className={cn(pageGutterClass, 'pb-1')}>
                  {[...working.values()].map((w) => (
                    <AiWorkingBubble key={w.streamId} agentName={w.agentName} steps={w.steps} />
                  ))}
                </ul>
              )}
              {/* 아카이브 채널이면 composer 비활성. */}
              <div ref={composerRef} className="contents">
                <ChannelMessageComposer
                  keepDraft
                  channelId={channel.id}
                  members={mentionMembers}
                  archived={channel.archived}
                  onSend={(body, fileIds, driveFileIds) =>
                    create.mutateAsync({
                      body,
                      fileIds: fileIds.length ? fileIds : undefined,
                      driveFileIds: driveFileIds.length ? driveFileIds : undefined,
                    })
                  }
                />
              </div>
            </>
          )}
        </div>
        {/* 스레드 칸 — 루트를 찾았을 때만 렌더(헤더 아래 본문 안 보조 칸). 닫기(✕·‹)는 히스토리 닫기 하나로 통일(WP-207). */}
        {openThreadParent && (
          <ThreadPanel
            channelId={channel.id}
            channelName={channel.name}
            parent={openThreadParent}
            members={mentionMembers}
            me={me}
            archived={channel.archived}
            canMarkRead={channel.member}
            onClose={threadParam.close}
          />
        )}
      </Page.Body>
      <RenameChannelModal
        channelId={channel.id}
        currentName={channel.name}
        mode={renameMode}
        open={renameOpen}
        onOpenChange={setRenameOpen}
      />
      <ChannelMembersPanel
        channelId={channel.id}
        myRole={channel.role}
        visibility={channel.visibility}
        member={channel.member}
        archived={channel.archived}
        open={membersOpen}
        onOpenChange={setMembersOpen}
        onJoined={freezeReadBaseline}
      />
    </Page>
  )
}
