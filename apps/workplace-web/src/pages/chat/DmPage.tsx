// DM 메시지 뷰 — 기존 메시지 컴포넌트 재사용(DM 채널 id). 헤더는 참여자 기반.
// 스레드도 채널처럼 URL ?thread 로 우측 칸(모바일 전체폭)에 연다 — 스레드 인박스의 DM 스레드가 여기로 온다(WP-1083).
// #345: DM 도 채널이므로 백엔드가 AI 진행 progress 를 fan-out 한다 → ChannelPage 와 동일하게
// onMessagingProgress 를 구독해 작업 중 유령 버블을 렌더(dm.id 기준).
import { useMutationState } from '@tanstack/react-query'
import { MessageSquare } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { AiWorkingBubble } from '@/components/chat/AiWorkingBubble'
import { CatchupSummarizeButton } from '@/components/chat/CatchupSummarizeButton'
import { ChannelCatchupCard } from '@/components/chat/ChannelCatchupCard'
import { ChatEmptyActionButton } from '@/components/chat/ChatEmptyActionButton'
import { ChatEmptyState } from '@/components/chat/ChatEmptyState'
import { DmHeader } from '@/components/chat/DmHeader'
import { MessageComposer } from '@/components/chat/MessageComposer'
import { MessageList } from '@/components/chat/MessageList'
import { MessageScrollArea } from '@/components/chat/MessageScrollArea'
import { ThreadPanel } from '@/components/chat/ThreadPanel'
import { useComposerFocus } from '@/components/chat/useComposerFocus'
import { emptyStateIconClass } from '@/components/layout/empty-state'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import type { MentionCandidate } from '@/components/mentions/types'
import { Button } from '@/components/ui/button'
import { messagingKeys } from '@/hooks/queries/messagingKeys'
import { useChannelCatchup } from '@/hooks/queries/useChannelCatchup'
import { useChannelDetail } from '@/hooks/queries/useChannelDetail'
import { useChannelMessages } from '@/hooks/queries/useChannelMessages'
import { useChannelReadStates } from '@/hooks/queries/useChannelReadStates'
import { useCreateMessage } from '@/hooks/queries/useCreateMessage'
import { useMarkMessageRead } from '@/hooks/queries/useMarkMessageRead'
import { useMyDms } from '@/hooks/queries/useMyDms'
import { useAiAvailable } from '@/hooks/useAiAvailable'
import { useAiWorkingBubbles } from '@/hooks/useAiWorkingBubbles'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useEntryMaxMessageId } from '@/hooks/useEntryMaxMessageId'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useConversationLinkJump } from '@/hooks/useMessageLinkJump'
import { onChannelProgress } from '@/hooks/useMessageStream'
import { useOpenThread } from '@/hooks/useOpenThread'
import { buildDmContext } from '@/lib/aiScreenContext/builders/messaging'
import { shouldAutoShowCatchup } from '@/lib/catchupGate'
import { catchupWatermark } from '@/lib/catchupWatermark'
import { dmEmptyAction } from '@/lib/chatEmptyAction'
import { chatEntryAnchor } from '@/lib/chatEntryAnchor'
import { dmDisplayName, isDmRecipientInactive } from '@/lib/dm'
import { channelMentionCandidates } from '@/lib/mentionCandidates'
import { failedWithoutData } from '@/lib/queryFailure'
import { firstUnreadMessageId, unreadFromOthersCount } from '@/lib/unreadBoundary'
import { cn } from '@/lib/utils'
import type { DmResponse, UserKind } from '@/types/messaging'

// DM 빈 상태 설명 — self/1:1/그룹 분기.
function dmEmptyDescription(dm: DmResponse, myId: number): string {
  const others = dm.participants.filter((p) => p.userId !== myId)
  if (others.length === 0) return '나에게만 보이는 공간입니다. 메모·링크·할 일을 남겨보세요.'
  if (others.length === 1) return `${others[0].name} 님과의 메시지 시작입니다.`
  // 그룹은 쉼표로 묶인 이름 리스트라 "님" 경어 대신 자연스러운 그룹 문구로.
  return `${others.map((p) => p.name).join(', ')} 님과 함께하는 그룹 대화의 시작입니다.`
}

// DM 탭 제목 이름 — 상대 이름(본인 제외, self-DM 이면 본인). 헤더·AI 컨텍스트와 같은 기준.
function dmTitleOf(dm: DmResponse, myId: number | undefined): string {
  const others = dm.participants.filter((p) => p.userId !== myId)
  return (others.length > 0 ? others : dm.participants).map((p) => p.name).join(', ')
}

/**
 * 이 화면을 연 뒤 이 DM 을 숨기거나 나가는 중이거나 그렇게 끝냈는지(WP-1677).
 * 숨기기·나가기가 성공하면 DmHeader 가 /chat 으로 가는데, 라우터(BrowserRouter)는 이동을 startTransition 으로 그려 새 화면이 커밋되기
 * 전까지 이 화면이 남는다. 그 사이 무효화·SSE(dm/updated)로 다시 받은 DM 목록(이 DM 이 빠진)이 오면 급한 업데이트라 전환을 앞질러
 * 이 화면을 다시 그리므로, 이것이 참이면 「대화를 찾을 수 없습니다」 대신 마지막으로 본 대화를 그대로 그린다.
 * 화면을 연 뒤에 보낸 요청만 본다 — 예전에 숨긴/나간 DM 을 다시 연 경우(정말 없는 대화)는 그대로 「대화 없음」이다.
 * 실패(400·500)는 보지 않는다 — 토스트를 띄우고 이 화면에 머무는 흐름은 그대로다.
 */
function useDepartingDm(dmId: number | undefined): boolean {
  // KeyedByParam 이 DM 마다 다시 마운트하므로 이 값은 「이 DM 화면을 연 시각」이다.
  const [enteredAt] = useState(() => Date.now())
  const departures = useMutationState({
    filters: {
      mutationKey: messagingKeys.dmDeparture(),
      predicate: (m) =>
        dmId != null &&
        m.state.variables === dmId &&
        m.state.submittedAt >= enteredAt &&
        (m.state.status === 'pending' || m.state.status === 'success'),
    },
    select: (m) => m.mutationId,
  })
  return departures.length > 0
}

export default function DmPage() {
  const { id } = useParams()
  const dmId = id ? Number(id) : undefined
  const { user } = useAuth()
  const { data: dms, isLoading, isError, refetch } = useMyDms()
  const departing = useDepartingDm(dmId)
  const messagesQuery = useChannelMessages(dmId)
  const { data } = messagesQuery
  // useMemo — 같은 조회 결과면 같은 배열(WP-2543): 읽음 표시 계산·목록 훅이 이 화면이 다시 그려질 때마다 새로 돌지 않게.
  const messages = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  // 메시지 링크(?message) — 그 메시지까지 거슬러 올라가 강조한다(WP-1236). 스레드 답글이 아니면 진입 앵커도 그 메시지다.
  // 메시지 행을 다 그렸는지(WP-2550) — 긴 대화를 열 때 행을 나눠 그리는 동안 이전 불러오기·링크 이동을 미룬다.
  // 화면은 대화마다 key 로 다시 마운트되므로(App.tsx KeyedByParam) 대화를 바꾸면 false 에서 다시 시작한다.
  const [rowsComplete, setRowsComplete] = useState(false)
  const messageAnchor = useConversationLinkJump(messagesQuery, rowsComplete)

  // 열린 스레드 = URL ?thread(ChannelPage 와 같은 useOpenThread). 인박스 카드는 루트 메시지를 navigate state 로 넘겨, 첫 페이지에
  // 없는 오래된 루트도 패널을 연다. 루트를 찾았을 때만 그리고, 그때만 모바일 대화 컬럼·탭바를 숨긴다(WP-1083).
  const { threadParam, openThreadParent, threadShown } = useOpenThread(messages)
  const isMobile = useIsMobile()

  // AI 작업 중 유령 버블 — ChannelPage 와 같은 훅(DM 채널의 channelId === dmId).
  const messagesLoaded = data !== undefined
  const working = useAiWorkingBubbles(dmId, onChannelProgress, messages, messagesLoaded)

  // 메시지 목록이 데이터 없이 실패했는지(WP-3052) — 빈 영역으로 두면 「대화가 사라졌다」로 오인한다. isError 가 아니라 failedWithoutData 로
  // 판정해 다시 시도로 부르는 중(pending)에도 안내를 유지한다(WP-881).
  const messagesFailed = failedWithoutData(messagesQuery)

  // ── 캐치업(L1) 배선 — ChannelPage 와 동일 로직, dmId 기준. DM 도 채널이므로 watermark·요약 API 재사용.
  const detail = useChannelDetail(dmId)
  // watermark = 서버 원본(null 가능) — 구분선 전용. 새 DM 은 양쪽 모두 null 이라 캐치업은 null→0 해석값을 쓴다(WP-256).
  const watermark = detail.data?.lastReadMessageId ?? null
  const catchupSince = catchupWatermark(detail.data)
  // 진입 시점 최대 메시지 id — 진입 후 도착한 라이브 메시지(내 전송·AI 답글·상대 신규)를 미읽음 경계에서 제외(#491).
  const entryMaxId = useEntryMaxMessageId(dmId, messages, messagesLoaded)
  // 미읽음 = watermark 초과 + 진입 시점 이하(라이브 제외) + 내가 보내지 않은 메시지.
  const unreadDividerBeforeId = firstUnreadMessageId(messages, watermark, user?.id, entryMaxId)
  const unreadCount = unreadFromOthersCount(messages, catchupSince, user?.id, entryMaxId)
  const [catchupManual, setCatchupManual] = useState(false)
  const [catchupDismissed, setCatchupDismissed] = useState(false)
  // 빈 DM 의 「첫 메시지 보내기」가 입력 칸으로 초점을 주기 위한 감싸개 ref.
  const { composerRef, focusComposer } = useComposerFocus()
  const showCatchupCard =
    !catchupDismissed && catchupSince != null && (shouldAutoShowCatchup(unreadCount) || catchupManual)
  const showCatchupButton =
    !catchupDismissed && !showCatchupCard && catchupSince != null && unreadCount >= 1 && unreadCount <= 4
  const catchup = useChannelCatchup(dmId, catchupSince, showCatchupCard)
  const markReadFromCatchup = useMarkMessageRead(dmId)
  // 근거/내차례 "원문 보기" → 해당 메시지로 스크롤(메시지 래퍼의 data-testid 앵커).
  const jumpToMessage = (messageId: number) => {
    document
      .querySelector(`[data-testid="message-${messageId}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  // "확인했어요 → 최신으로" = 최신까지 읽음 처리 + 카드 닫기 + 맨 아래로 점프.
  const confirmCatchup = () => {
    const latest = messages.reduce((mx, m) => (m.id > mx ? m.id : mx), 0)
    if (latest > 0) markReadFromCatchup(latest)
    setCatchupDismissed(true)
    if (latest > 0) jumpToMessage(latest)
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
          onJumpToMessage={jumpToMessage}
        />
      )
    }
    return showCatchupButton ? (
      <div className="mx-4 my-2">
        <CatchupSummarizeButton onClick={() => setCatchupManual(true)} />
      </div>
    ) : null
  }
  // 진입 앵커 — 링크 메시지 > 미읽음 구분선 > 캐치업 카드·버튼. 두 응답이 끝나야 표시할 첫 행 묶음과 스크롤 위치를 정한다(WP-2795).
  const entryAnchor = messageAnchor ?? chatEntryAnchor(unreadDividerBeforeId, showCatchupCard || showCatchupButton)
  const entryPending = detail.isPending || !messagesLoaded

  // user 가 없으면 기본값. 정상 흐름에선 ProtectedRoute 가 user 를 보장한다.
  const me = user
    ? { id: user.id, name: user.name, kind: (user.kind ?? 'HUMAN') as UserKind }
    : { id: 0, name: '', kind: 'HUMAN' as UserKind }
  const create = useCreateMessage(dmId ?? 0, me)

  const listedDm = dms?.find((d) => d.id === dmId)
  // 마지막으로 목록에서 본 이 DM — 숨기기·나가기로 목록에서 빠진 뒤 /chat 으로 옮겨 가는 동안 이 화면을 그대로 그리는 데 쓴다(WP-1677).
  // 렌더 중 상태 맞추기(이전 값 기억) 패턴 — 목록에 있을 때만 갱신한다.
  const [lastDm, setLastDm] = useState(listedDm)
  if (listedDm && listedDm !== lastDm) setLastDm(listedDm)
  // 떠나는 중이면 목록에서 빠져도 마지막 모습을 유지한다 — 「대화 없음」이 비치지 않고, 헤더(DmHeader)가 남아 이동 콜백(onSuccess → /chat)도
  // 끊기지 않는다(헤더가 언마운트되면 mutate 의 onSuccess 가 불리지 않는다). 그 밖에는 목록 기준 그대로(정말 없는 DM 은 「대화 없음」).
  const dm = listedDm ?? (departing ? lastDm : undefined)
  // DM 읽음 표시(WP-1176) — 상대들의 읽음 위치. 나·AI 를 빼는 것은 서버가 한다(나만 있는 DM 은 빈 목록) — DM 목록에 아직 없는
  // 대화(바로 연 링크 등)에서도 표시가 빠지지 않게 화면에서 거르지 않는다.
  const readStates = useChannelReadStates(dmId ?? 0).data

  // WP-54: DM 화면 컨텍스트 — 상대 이름(본인 제외, 헤더 표시와 동일 기준. self-DM 이면 본인).
  const screenContext = useMemo(() => {
    if (!dm || dmId == null) return null
    const others = dm.participants.filter((p) => p.userId !== user?.id)
    const names = (others.length > 0 ? others : dm.participants).map((p) => p.name)
    return buildDmContext({ channelId: dmId, participantNames: names })
  }, [dm, dmId, user?.id])
  useRegisterAiScreenContext(screenContext)
  // 탭 제목 — 「{상대 이름} · 대화」(WP-814).
  useDocumentTitle([dm && dmTitleOf(dm, user?.id), '대화'])
  const aiAvailable = useAiAvailable()
  // @멘션 후보 = DM 참여자(채널과 같은 조립 규칙 — 비멤버 AGENT 추가는 없음).
  // 비서 비가용(aiAvailable=false)이면 AGENT 후보 제외 — AI 와의 DM 자체는 유지, 멘션만 게이트.
  // useMemo — 같은 참여자·가용 여부면 같은 배열을 넘겨, 메시지 행(memo)이 이 화면이 다시 그려질 때마다 다시 그려지지 않게 한다(WP-2543).
  const dmParticipants = dm?.participants
  const mentionMembers: MentionCandidate[] = useMemo(
    () => channelMentionCandidates(dmParticipants, undefined, aiAvailable),
    [dmParticipants, aiAvailable],
  )

  // DM 목록 API 오류 — 로드 실패와 실제 미존재를 구분해 사용자 오해 방지.
  if (isError) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground"
        data-testid="dm-load-error"
      >
        <p className="text-sm text-destructive">대화 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          다시 시도
        </Button>
      </div>
    )
  }

  // 목록 로딩 끝났는데 해당 DM 이 없으면 비참여자/미존재 → 은닉.
  if (!isLoading && !dm) {
    return (
      <div
        className="flex h-full items-center justify-center text-muted-foreground"
        data-testid="dm-not-found"
      >
        대화를 찾을 수 없습니다.
      </div>
    )
  }
  if (!dm) {
    return <div className="p-4 text-sm text-muted-foreground">불러오는 중…</div>
  }

  // 빈 DM 의 다음 행동 — 없으면(null) 빈 상태에 action 슬롯을 넘기지 않아 빈 여백이 생기지 않는다(WP-1859).
  // 받는 사람이 모두 정지 — 입력기 대신 안내를 보이고 빈 상태 버튼도 숨긴다(한 번만 계산해 두 곳이 같은 값을 쓴다).
  const recipientInactive = isDmRecipientInactive(dm, me.id)
  const emptyAction = dmEmptyAction({ blocked: recipientInactive })
  // 모바일 스레드는 전체폭 상세 — DM 헤더·대화 컬럼을 숨기고 스레드 자체 헤더(‹)만 보인다(ChannelPage 와 같음).
  const hideConversation = isMobile && threadShown
  return (
    // 페이지 틀 — DM 헤더(Page.Header) + 자체 레이아웃 본문(메시지 스크롤·입력창이 각자 16px 축을 쓴다).
    // 본문은 [대화 컬럼 | 스레드 칸] 가로 분할(ChannelPage 와 같은 구조).
    <Page>
      <DmHeader dm={dm} currentUserId={me.id} className={cn(hideConversation && 'hidden')} />
      <Page.Body padded={false}>
        {/* min-w-0: 긴 첨부 파일명의 min-content 폭만큼 컬럼이 부모를 넘어 커지지 않게(ChannelPage 와 같음). */}
        <div
          data-testid="dm-column"
          className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col', hideConversation && 'hidden')}
        >
        <MessageScrollArea
          depKey={`${messages.length}:${messages[0]?.id ?? 0}`}
          initialAnchor={entryAnchor}
          anchorPending={entryPending}
          // 맨 위로 올리면 앞 페이지를 받아 붙인다(WP-1471) — 링크 점프(useConversationLinkJump)와 같은 무한 조회를 공유한다.
          older={messagesQuery}
          contentReady={rowsComplete}
        >
          <MessageList
            messages={entryPending ? [] : messages}
            // 상단 캐치업 앵커는 고정 래퍼가 먼저 있으므로 오래된 행부터 나눠 그린다. 중심 앵커는 즉시 찾아야 해 기존처럼 한 번에 그린다.
            progressive={entryAnchor == null || entryAnchor.align === 'start'}
            progressiveFromStart={entryAnchor?.align === 'start'}
            // 상세 조회가 실패해도 메시지는 보여 주되, 읽음 기준점 없이 최신 행을 감시하지 않는다.
            markReadReady={messagesLoaded && rowsComplete && detail.data !== undefined}
            onRowsComplete={setRowsComplete}
            linkDm
            // 첫 조회 전엔 첨부 뷰어 열림 표식을 지우지 않는다(새로고침 뒤 다시 열기, WP-279).
            ready={!entryPending}
            channelId={dm.id}
            currentUserId={me.id}
            members={mentionMembers}
            onOpenThread={(id) => threadParam.open(String(id))}
            unreadDividerBeforeId={unreadDividerBeforeId}
            renderCatchup={renderCatchup}
            readStates={readStates}
            markReadWhenVisible
            // 메시지 목록 실패(WP-3052)는 entryPending(첫 조회 전) 이어도 안내를 보인다 — 실패한 조회는 영영 loaded 가 안 되기 때문이다.
            emptyState={
              messagesFailed ? (
                <LoadErrorState title="메시지를 불러오지 못했습니다" queries={[messagesQuery]} testId="dm-messages-load-error" />
              ) : !entryPending ? (
                <ChatEmptyState
                  icon={<MessageSquare className={emptyStateIconClass} />}
                  title={dmDisplayName(dm, me.id)}
                  description={dmEmptyDescription(dm, me.id)}
                  action={emptyAction && <ChatEmptyActionButton action={emptyAction} onCompose={focusComposer} />}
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
        <div ref={composerRef} className="contents">
          <MessageComposer
            channelId={dm.id}
            members={mentionMembers}
            // 받는 사람이 모두 정지됐으면 입력창 대신 안내 — 서버도 전송을 막는다(WP-723).
            blockedNotice={
              recipientInactive ? '비활성화된 구성원이라 메시지를 보낼 수 없습니다' : undefined
            }
            onSend={(body, fileIds, driveFileIds) =>
              create.mutateAsync({
                body,
                fileIds: fileIds.length ? fileIds : undefined,
                driveFileIds: driveFileIds.length ? driveFileIds : undefined,
              })
            }
          />
        </div>
        </div>
        {/* 스레드 칸 — 루트를 찾았을 때만. 보조 표기는 # 없이 상대 이름(WP-1083). 닫기는 히스토리 닫기(WP-207). */}
        {openThreadParent && (
          <ThreadPanel
            channelId={dm.id}
            channelName={dmDisplayName(dm, me.id)}
            isDm
            parent={openThreadParent}
            members={mentionMembers}
            me={me}
            archived={false}
            // 받는 사람이 모두 정지됐으면 스레드 답글도 막는다 — 대화 입력창과 같은 안내(WP-723).
            blockedNotice={
              recipientInactive ? '비활성화된 구성원이라 메시지를 보낼 수 없습니다' : undefined
            }
            onClose={threadParam.close}
          />
        )}
      </Page.Body>
    </Page>
  )
}
