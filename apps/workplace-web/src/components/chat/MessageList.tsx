// 메시지 목록 — 최신이 위. infinite query 의 모든 페이지를 펼쳐 시간순(오래된→최신)으로 렌더.
// 본문은 <@id> 토큰을 멘션 칩으로 렌더(chat 과 동일 스타일).
// 본인(authorId === currentUserId) · 미삭제 메시지는 hover 시 수정/삭제 toolbar 노출.
// 수정 → 인라인 RichInput 에디터(chat 의 ChatMessageEditor 미러). 삭제됨 메시지는 '(삭제됨)' 마스킹.
// Phase 5: hover toolbar 에 이모지 피커 + 답글 버튼 추가. body 아래 ReactionBar + 답글수 링크.
// Task 5(대화 Phase A): 그룹핑(Slack 패턴) — 같은 작성자·5분 이내 연속 메시지는 한 묶음.
// #884: 좌/우 분리 — 행 렌더는 MessageRow. 이 목록은 그룹핑·구분선·편집 상태·뮤테이션·읽음 처리를 맡는다.
import { type ComponentProps, Fragment, memo, type Ref, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { ChatAttachmentViewerHost } from '@/components/chat/ChatAttachmentViewer'
import { DateDivider } from '@/components/chat/DateDivider'
import { MessageActionSheet } from '@/components/chat/MessageActionSheet'
import { MessageRow } from '@/components/chat/MessageRow'
import { useScrollDistanceKeeper } from '@/components/chat/messageScrollContext'
import { buildMessageSheetActions, hasMessageSheetActions, messagePreview, type MessageSheetHandlers } from '@/components/chat/messageSheetActions'
import { UnreadDivider } from '@/components/chat/UnreadDivider'
import { messagePlainText } from '@/components/mentions/parseMessageSegments'
import type { MentionCandidate } from '@/components/mentions/types'
import { ReactorsOverlay } from '@/components/reactions/ReactorsOverlay'
import { findChatBundle, parseChatViewerKey, teamChatBundle } from '@/components/viewer/viewerItems'
import { messageReactorSource } from '@/hooks/queries/messageReactorSource'
import { useDeleteMessage } from '@/hooks/queries/useDeleteMessage'
import { useDismissLinkPreviews } from '@/hooks/queries/useDismissLinkPreviews'
import { useMarkMessageRead } from '@/hooks/queries/useMarkMessageRead'
import { useProposalActions } from '@/hooks/queries/useProposalActions'
import { useToggleReaction } from '@/hooks/queries/useToggleReaction'
import { useUpdateMessage } from '@/hooks/queries/useUpdateMessage'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsTouchShell } from '@/hooks/useIsTouchShell'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { useLinkedMessageId } from '@/hooks/useMessageLinkJump'
import { useMessageListLongPress } from '@/hooks/useMessageListLongPress'
import { useMessageRowWindow } from '@/hooks/useMessageRowWindow'
import { useCloseSheetWhenUnopenable, useMessageSheet } from '@/hooks/useMessageSheet'
import { useProgressiveRows } from '@/hooks/useProgressiveRows'
import { useRovingMessageRows } from '@/hooks/useRovingMessageRows'
import { type ToolbarRowProps, useToolbarReveal } from '@/hooks/useToolbarReveal'
import { CATCHUP_TOP_ANCHOR_ID } from '@/lib/chatEntryAnchor'
import { deleteMessageWithUndo } from '@/lib/deleteWithUndo'
import { shouldStartNewGroup, startsNewDay } from '@/lib/messageGrouping'
import { messageShareTarget } from '@/lib/messageLinkJump'
import { supportsScrollAnchoring } from '@/lib/messageRowWindow'
import { readersByMessage } from '@/lib/readReceipts'
import { ROW_WINDOW_THRESHOLD } from '@/lib/rowWindow'
import type { ShareTarget } from '@/lib/shareTarget'
import type { ChannelReadState, MessageResponse } from '@/types/messaging'

/** 팀 채팅 첨부 뷰어 열림 router state 키(WP-279) — 이슈 채팅·메인 AI 채팅 키와 나눠 서로의 열림을 자기 것으로 읽지 않게. */
const TEAM_CHAT_PREVIEW_KEY = 'teamChatPreview'

// 행 하나가 부르는 목록 단위 동작 — 정체(identity)가 렌더마다 바뀌지 않는 함수 묶음이다(WP-2543).
// 최신 렌더의 동작을 ref 로 불러 낡은 값을 잡지 않으므로, 행(ListRow)이 memo 로 건너뛰어도 눌렀을 때는 늘 최신 상태로 동작한다.
interface RowHandlers {
  openThread: (messageId: number) => void
  startEdit: (messageId: number) => void
  cancelEdit: () => void
  saveEdit: (m: MessageResponse, next: string, keepFileIds?: number[]) => void
  remove: (m: MessageResponse) => void
  dismissPreviews: (m: MessageResponse) => void
  toggleReaction: (m: MessageResponse, emoji: string) => void
  openReactors: (messageId: number, emoji: string) => void
  confirmProposal: (proposalId: number, arg: ProposalConfirmArg) => void
  rejectProposal: (proposalId: number) => void
  showSheet: (messageId: number) => void
  linkTarget: (m: MessageResponse) => ShareTarget
}

// 제안 승인 인자 — MessageRow 가 받는 모양을 그대로 따른다.
type ProposalConfirmArg = Parameters<ComponentProps<typeof MessageRow>['onConfirmProposal']>[1]

interface ListRowProps {
  m: MessageResponse
  channelId: number
  currentUserId: number
  members: MentionCandidate[]
  startsGroup: boolean
  isEditing: boolean
  // 마지막(최신) 행이면 읽음 관찰 ref 를 단다.
  lastRef: Ref<HTMLDivElement> | undefined
  toolbarRowProps: (id: number) => ToolbarRowProps
  // 스크린리더용 "메시지 작업" 버튼을 둘 행인지(터치 셸 + 시트를 열 수 있는 행).
  actionable: boolean
  // 스레드 패널 안 목록이 아니면 true — 스레드 열기 동작을 행에 넘긴다.
  hasThread: boolean
  readOnly: boolean
  proposalBusy: boolean
  readers: ChannelReadState[] | undefined
  // 메시지 링크를 따는 목록이면(WP-1236) 행에 링크 대상 만들기를 넘긴다 — 메뉴를 열 때만 부른다.
  hasLinkTarget: boolean
  // 최신 행 동작을 든 고정 ref(.current 는 이벤트 처리기에서만 읽는다)
  handlers: RefObject<RowHandlers>
  // 화면에서 먼 행(WP-3282) — 주면 안쪽을 그리지 않고 이 높이만 차지한다.
  collapsedHeight: number | undefined
  // 접지 않을 행(WP-3282) — 지금 열린 스레드의 원글, 첨부 뷰어로 보고 있는 메시지.
  keepMounted: boolean
}

/** 읽은 사람 목록이 내용으로 같은지 — 목록이 다시 그려질 때마다 읽음 계산이 새 배열을 만들어도 같은 사람·같은 시각이면 같은 것으로 본다. */
function sameReaders(a: ChannelReadState[] | undefined, b: ChannelReadState[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((r, i) => r.userId === b[i].userId && r.readAt === b[i].readAt && r.name === b[i].name)
}

/** 행 입력 비교 — 얕은 비교(Object.is)에 읽은 사람 목록만 내용 비교를 더한다. */
function sameRowProps(prev: ListRowProps, next: ListRowProps): boolean {
  return (
    sameReaders(prev.readers, next.readers) &&
    (Object.keys(next) as (keyof ListRowProps)[]).every((key) => key === 'readers' || Object.is(prev[key], next[key]))
  )
}

/**
 * 메시지 한 행(MessageRow)을 감싸는 memo — 목록이 다시 그려져도 이 행의 입력이 그대로면 건너뛴다(WP-2543).
 * 대화를 열면 메시지·상세·읽음 위치·미읽음 경계가 차례로 도착해 목록이 3~6번 다시 그려졌고, 그때마다 50행을 전부 다시 그려
 * 첫 표시가 2초, 메인 스레드가 1초 가까이 멈췄다. 행 입력은 원시값·안정된 참조(메시지·묶음 핸들러)와 읽은 사람 목록뿐이다.
 * 터치 탭으로 펼친 행이 바뀌면(toolbarRowProps 정체가 바뀐다) 행 전체가 한 번 다시 그려진다 — 터치 전용이고 탭마다 한 번이라 둔다.
 */
const ListRow = memo(function ListRow({
  m,
  channelId,
  currentUserId,
  members,
  startsGroup,
  isEditing,
  lastRef,
  toolbarRowProps,
  actionable,
  hasThread,
  readOnly,
  proposalBusy,
  readers,
  hasLinkTarget,
  handlers,
  collapsedHeight,
  keepMounted,
}: ListRowProps) {
  return (
    <MessageRow
      collapsedHeight={collapsedHeight}
      keepMounted={keepMounted}
      message={m}
      channelId={channelId}
      currentUserId={currentUserId}
      members={members}
      startsGroup={startsGroup}
      isEditing={isEditing}
      rowRef={lastRef}
      rowProps={toolbarRowProps(m.id)}
      // 스크린리더용 "메시지 작업" 버튼(A1) — 길게 누르기와 같은 조건일 때만.
      onOpenActions={actionable ? () => handlers.current.showSheet(m.id) : undefined}
      onOpenThread={hasThread ? (messageId) => handlers.current.openThread(messageId) : undefined}
      onStartEdit={() => handlers.current.startEdit(m.id)}
      onCancelEdit={() => handlers.current.cancelEdit()}
      // #124 수정: 성공 시에만 에디터 닫기(목록의 saveEdit). 실패 시 에디터는 입력 내용을 유지한 채 열려 있다.
      // keepFileIds(WP-1679): 에디터가 칩 × 결과로 넘긴 남길 첨부 — 없으면 본문만 수정.
      onSaveEdit={(next, keepFileIds) => handlers.current.saveEdit(m, next, keepFileIds)}
      onDelete={() => handlers.current.remove(m)}
      onDismissPreviews={() => handlers.current.dismissPreviews(m)}
      onToggleReaction={(emoji) => handlers.current.toggleReaction(m, emoji)}
      onOpenReactors={(emoji) => handlers.current.openReactors(m.id, emoji)}
      proposalBusy={proposalBusy}
      onConfirmProposal={(proposalId, arg) => handlers.current.confirmProposal(proposalId, arg)}
      onRejectProposal={(proposalId) => handlers.current.rejectProposal(proposalId)}
      readOnly={readOnly}
      readers={readers}
      // 대상은 메뉴를 열 때 만든다(MessageRow) — 렌더마다 행 50개의 본문을 풀지 않게.
      linkTarget={hasLinkTarget ? () => handlers.current.linkTarget(m) : undefined}
    />
  )
}, sameRowProps)

/**
 * 최신 렌더의 동작 묶음을 담은 고정 ref — 행(ListRow)이 memo 로 건너뛰어도 눌렀을 때는 이 렌더의 최신 상태로 동작하게 한다.
 * ref 는 커밋 직후(레이아웃 효과)에 맞추므로 동작은 이벤트 처리기에서만 부를 것 — 렌더 중이나 같은 커밋의 레이아웃 효과·ref 콜백에서 부르면 앞 렌더의 동작이 불린다.
 */
function useLatestRef<T>(latest: T) {
  const ref = useRef(latest)
  useLayoutEffect(() => {
    ref.current = latest
  })
  return ref
}

interface MessageListProps {
  messages: MessageResponse[]
  channelId: number
  // 키보드 초점 행의 기억을 버리는 기준(WP-3165) — 생략하면 channelId. 같은 목록이 다른 스레드로 재사용되는 스레드 패널이 부모 id 를 준다.
  rovingKey?: number
  currentUserId: number
  // @멘션 후보(인라인 수정 에디터의 RichInput 용). 멘션 칩 표시는 본문에 이미 포함.
  members: MentionCandidate[]
  // 스레드 패널 오픈 콜백(부모 메시지 클릭/답글 버튼). 스레드 패널 내부 렌더 시엔 미전달(undefined).
  onOpenThread?: (messageId: number) => void
  // 스레드 패널처럼 답글/부모를 재렌더할 때 mark-read 를 끈다(답글 id 로 채널 watermark 가 잘못 전진하는 것 방지).
  disableMarkRead?: boolean
  // 메시지 0건일 때 보여줄 빈 상태(부모가 맥락 문구를 조립해 전달). 미전달 시 빈 화면 유지.
  emptyState?: React.ReactNode
  // 이 메시지 id 바로 앞에 "여기까지 읽음" 구분선을 그린다. null/미전달이면 안 그림.
  unreadDividerBeforeId?: number | null
  // 구분선 옆이나 목록 상단의 캐치업 슬롯을 현재 행 완료 상태로 그린다. 대상 행이 붙은 뒤 원문 이동을 허용한다.
  renderCatchup?: (rowsDone: boolean) => React.ReactNode
  // 메시지 첫 조회가 끝났는지(WP-279) — 거짓이면 첨부 뷰어 호스트가 "그 메시지가 없다"로 판단해 열림 표식을 지우지 않는다.
  // 미전달 = 이미 받은 목록(스레드 부모 단건 등).
  ready?: boolean
  // 보관된 채널 — 메시지 작업(리액션·수정·삭제)을 숨긴다(WP-508).
  readOnly?: boolean
  // DM 읽음 표시(WP-1176) — 대화 상대들의 읽은 위치·시각. 주면 각 사람이 읽은 내 마지막 메시지 아래에 얼굴을 붙인다(DM 만 준다).
  readStates?: ChannelReadState[]
  // 진입 앵커 판단과 행 렌더가 끝났을 때만 마지막 메시지 읽음 감시를 시작한다(WP-2795).
  markReadReady?: boolean
  // 탭이 보일 때만 읽음 처리(WP-1176) — 상대 화면에 읽음이 뜨는 DM 이 켠다. 백그라운드 탭에 쌓인 메시지를 읽은 것으로 치지 않는다.
  markReadWhenVisible?: boolean
  // 메시지 링크를 딸 대화의 종류(WP-1236) — 주면 메시지마다 「링크 복사·채팅·이슈로 보내기」(⋯·우클릭·길게 누르기)가 생긴다. true 면 /chat/dms 주소.
  linkDm?: boolean
  // 긴 대화 행을 나눠 그린다(WP-2550) — 채널·DM 화면에서만 켜고 기본 false(스레드 칸 등은 그대로 전부 그린다).
  progressive?: boolean
  // 상단 진입 앵커일 때 오래된 행부터 나눠 그린다 — 최신 미읽음 행을 먼저 노출하지 않는다(WP-2795).
  progressiveFromStart?: boolean
  // 나눠 그리기가 끝났는지 알린다(WP-2550) — complete 가 바뀔 때마다, 처음 값도 한 번. 부모가 스크롤 보정 시점을 잡는 데 쓴다.
  onRowsComplete?: (complete: boolean) => void
  // 화면에서 먼 행의 안쪽을 그리지 않는다(WP-3282) — 채널·DM 화면에서만 켜고, 메시지가 ROW_WINDOW_THRESHOLD 를 넘을 때 동작한다.
  windowed?: boolean
  // 지금 열린 스레드의 원글 id(WP-3282) — 그 행은 접지 않는다(칸을 닫을 때 초점이 돌아갈 단추가 있다).
  openThreadId?: number | null
  // 목록의 접근 이름(WP-3164) — 스레드 패널은 부모 목록과 답글 목록이 함께 있어 서로 다른 이름을 준다.
  listLabel?: string
}

export function MessageList({ messages, channelId, rovingKey, currentUserId, members, onOpenThread, disableMarkRead, emptyState, unreadDividerBeforeId, renderCatchup, ready = true, readOnly = false, readStates, markReadReady = true, markReadWhenVisible = false, linkDm, progressive = false, progressiveFromStart = false, onRowsComplete, windowed = false, openThreadId = null, listLabel = '메시지 목록' }: MessageListProps) {
  // 페이지는 DESC 로 쌓이므로 화면에는 ASC(오래된 위)로 뒤집어 보여준다.
  const ordered = useMemo(() => [...messages].reverse(), [messages])
  // 묶음 시작·날짜 구분선 자리 — 먼 행을 접고 펼치는 동안(WP-3282) 목록이 프레임마다 다시 그려져도 날짜를 다시 풀지 않게 한 번만 계산한다.
  const boundaries = useMemo(
    () =>
      ordered.map((m, i) => {
        const prev = i > 0 ? ordered[i - 1] : null
        // 날짜가 바뀌는 지점(또는 첫 메시지) 앞에 날짜 구분선을 넣는다.
        return { startsGroup: shouldStartNewGroup(prev, m), showDateDivider: startsNewDay(prev, m) }
      }),
    [ordered],
  )
  // WP-2550: progressive 면 선택한 방향의 hidden 행은 아직 마운트하지 않는다. 다른 경로는 계속 전체 ordered 를 쓴다.
  // 묶음이 위에 붙어도 보던 위치를 지킨다(WP-2550 리뷰 후속, 까닭은 messageScrollContext.ts) — 묶음 setState 직전에 재고(save),
  // 묶음이 붙은 이 커밋의 레이아웃 이펙트(페인트 전)에서 되돌린다(restore). 재 두지 않은 커밋이면 restore 는 아무것도 하지 않는다.
  const scrollKeeper = useScrollDistanceKeeper()
  // 목록 DOM 노드 — 영역과 같은 커밋에 마운트될 때 영역 ref 가 비어 있어도 underfilled 가 조상에서 영역을 찾게 넘긴다(WP-3214).
  // 내 ref 는 내 레이아웃 이펙트보다 먼저 붙는다.
  const listNodeRef = useRef<HTMLElement | null>(null)
  const { hidden, complete, fromStart } = useProgressiveRows(ordered.length, progressive, {
    beforeChunk: scrollKeeper.save,
    needsMore: () => scrollKeeper.underfilled(listNodeRef.current),
    fromStart: progressiveFromStart,
  })
  const visibleRows = fromStart ? ordered.slice(0, ordered.length - hidden) : ordered.slice(hidden)
  useLayoutEffect(() => {
    scrollKeeper.restore()
  }, [hidden, scrollKeeper])
  const linkedMessageId = useLinkedMessageId()
  // 먼 행은 접는다(WP-3282). 처음 열 때는 먼저 그리는 쪽과 미읽음 구분선·링크 대상 주변만 펼친 채 시작한다.
  const collapsedRows = useMessageRowWindow({
    rows: ordered,
    enabled: windowed && ordered.length > ROW_WINDOW_THRESHOLD && supportsScrollAnchoring(),
    fromStart: progressiveFromStart,
    around: [unreadDividerBeforeId, linkedMessageId].filter((id) => id != null),
    drawnKey: hidden,
    listRef: listNodeRef,
    keeper: scrollKeeper,
  })
  // 콜백은 ref 로 들고 complete 에만 반응한다 — 부모가 매 렌더 새 함수를 줘도 알림이 다시 나가지 않게(WP-2550).
  const onRowsCompleteRef = useLatestRef(onRowsComplete)
  // 조회가 끝나기 전엔 완료로 알리지 않는다(WP-2550) — 로딩 중엔 행이 0개라 complete 가 true 인데, 그대로 알리면 메시지가 도착하는
  // 렌더에 부모의 sentinel·링크 이동이 15행만 그려진 채 켜진다. 조회가 끝난 빈 대화는 곧바로 true(스레드 링크가 「없음」을 알리게).
  const rowsDone = ready && complete
  const catchupSlot = renderCatchup?.(rowsDone)
  useEffect(() => {
    onRowsCompleteRef.current?.(rowsDone)
  }, [onRowsCompleteRef, rowsDone])
  // WP-279: 열린 첨부 키(msg:{메시지}:…) → 이 목록에 그린 그 메시지의 묶음. 앞으로가기·드라이브에서 돌아오기 뒤에도 키만으로 다시 연다.
  const resolveAttachment = useCallback(
    (key: string) => findChatBundle(key, 'msg', messages, (m) => teamChatBundle(channelId, m)),
    [messages, channelId],
  )
  // 첨부 뷰어로 보고 있는 메시지(WP-3282) — 닫으면 초점이 돌아갈 썸네일이 있는 행이라 접지 않는다.
  const viewed = parseChatViewerKey(useHistoryParam(TEAM_CHAT_PREVIEW_KEY, { mode: 'state' }).value)
  const viewedMessageId = viewed?.surface === 'msg' ? viewed.messageId : null
  // 현재 인라인 수정 중인 메시지 id (한 번에 하나).
  const [editingId, setEditingId] = useState<number | null>(null)

  const update = useUpdateMessage(channelId)
  const remove = useDeleteMessage(channelId)
  // 링크 미리보기 지우기(WP-874) — 낙관적으로 숨기고 실패하면 되돌린다.
  const dismissPreviews = useDismissLinkPreviews(channelId)
  const toggleReaction = useToggleReaction(channelId)
  // L3 위임 제안 승인/거부 뮤테이션 — 성공 시 이 채널 메시지 목록 무효화.
  const proposalActions = useProposalActions(channelId)
  // 터치 기기: 행을 탭하면 툴바 노출(hover 가 없으므로). 바깥을 탭하면 닫힌다.
  // 드러날 때마다 스크롤 영역 위 끝에 잘리는지 재서 툴바를 아래로 뒤집는다.
  const toolbarRowProps = useToolbarReveal()
  // 모바일 터치 셸: hover 툴바 대신 길게 누르기 → 작업 시트(목록에 하나).
  const touchShell = useIsTouchShell()
  const sheet = useMessageSheet(ordered)
  // 반응자 전체 보기(WP-106) — 목록당 하나. 대상은 id 로만 들고 최신 목록에서 찾는다(열린 동안 개수 실시간 반영).
  // 호버 카드(모두 보기)는 누르는 순간 닫혀 언마운트되므로 상태를 카드가 아니라 목록이 가진다. 닫을 때 대상은 남겨
  // 닫힘 애니메이션 동안 내용이 비지 않게 한다.
  const [reactorsTarget, setReactorsTarget] = useState<{ id: number; emoji: string; open: boolean } | null>(null)
  // 길게 누르기는 작업 시트 게이트(수정 중 제외)를 건너뛰므로, 목록에 있는 메시지인지는 여기서 확인한다.
  const openReactors = useCallback(
    (id: number, emoji: string) => {
      if (ordered.some((m) => m.id === id)) setReactorsTarget({ id, emoji, open: true })
    },
    [ordered, setReactorsTarget],
  )
  const reactorsMessage = reactorsTarget ? ordered.find((m) => m.id === reactorsTarget.id) : undefined
  // 반응이 모두 사라지거나 메시지가 목록을 떠나 오버레이가 자동으로 숨겨지면 open 도 같이 내린다 — onOpenChange 가 불리지 않아
  // 그대로 두면 나중에 같은 메시지에 다시 반응이 달릴 때 사용자 조작 없이 저절로 다시 열린다. 대상은 남겨 닫힘 애니메이션을 유지한다.
  // 렌더 중 상태 조정(React 권장 패턴) — 효과로 미루면 한 프레임 동안 다시 열린 상태가 그려질 수 있다.
  if (reactorsTarget?.open && !reactorsMessage?.reactions.length) {
    setReactorsTarget({ ...reactorsTarget, open: false })
  }
  // 내 이름 — 채널 멤버 목록에서 찾고, 없으면 "나".
  const meName = members.find((mb) => mb.userId === currentUserId)?.name ?? '나'

  // 마지막(최신) 메시지가 viewport 진입하면 읽음 처리(mark-read). 중복 억제는 훅 내부 ref 가 담당.
  const markRead = useMarkMessageRead(channelId)
  const lastRef = useRef<HTMLDivElement | null>(null)
  const lastId = ordered.length > 0 ? ordered[ordered.length - 1].id : null

  useEffect(() => {
    const el = lastRef.current
    // 완료 콜백이 부모를 갱신하기 전에도 현재 행 묶음이 다 붙었는지 직접 확인한다.
    if (disableMarkRead || !markReadReady || !rowsDone || !el || lastId === null || lastId < 0) return
    // markReadWhenVisible 이면 탭이 보일 때만 읽음 처리하고, 마지막 메시지가 화면에 걸친 채 탭이 다시 보이면 그때 읽음 처리한다.
    // 채널은 지금처럼 보이면 바로 읽음이다.
    let intersecting = false
    const markIfSeen = () => {
      if (intersecting && (!markReadWhenVisible || document.visibilityState === 'visible')) markRead(lastId)
    }
    const io = new IntersectionObserver(
      (entries) => {
        intersecting = entries.some((e) => e.isIntersecting)
        markIfSeen()
      },
      { threshold: 0.5 },
    )
    io.observe(el)
    document.addEventListener('visibilitychange', markIfSeen)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', markIfSeen)
    }
  }, [lastId, markRead, disableMarkRead, markReadReady, markReadWhenVisible, rowsDone])

  const startDelete = (m: MessageResponse) => deleteMessageWithUndo(() => remove.mutate(m.id))
  // 키보드로 지운 메시지가 「(삭제됨)」으로 다시 그려지며 삭제 버튼이 사라져 포커스가 body 로 빠졌다 — 그 메시지 행으로 잇는다(WP-832).
  const rescueRef = useListFocusRescue(ordered)
  // 목록은 Tab 정지점 하나(WP-3165) — 방향키로 행을 옮긴다. 터치 셸은 tabindex 를 건드리지 않는다.
  const rovingRef = useRovingMessageRows({ enabled: !touchShell, resetKey: rovingKey ?? channelId })
  const listRef = useCallback(
    (node: HTMLElement | null) => {
      listNodeRef.current = node
      rescueRef(node)
      rovingRef(node)
    },
    [rescueRef, rovingRef],
  )
  const toggle = (m: MessageResponse, emoji: string) => toggleReaction.mutate({ message: m, emoji })

  // 메시지 링크 대상(WP-1236) — 대화를 받았을 때만. 툴바 ⋯·우클릭(MessageRow)과 시트가 같은 대상을 쓴다.
  const linkTargetFor = linkDm != null
    ? (m: MessageResponse) =>
        messageShareTarget(
          { channelId, dm: linkDm },
          { id: m.id, parentMessageId: m.parentMessageId, plainText: messagePlainText(m.body, m.mentions) },
        )
    : undefined
  // 시트 작업 — 권한·순서는 messageSheetActions 가 정한다(툴바와 같은 규칙 + 복사).
  const sheetHandlers: MessageSheetHandlers<MessageResponse> = {
    currentUserId,
    onThread: onOpenThread ? (m) => onOpenThread(m.id) : undefined,
    onEdit: (m) => setEditingId(m.id),
    onDelete: startDelete,
    onDismissPreviews: (m) => dismissPreviews.mutate(m),
    readOnly,
    linkTarget: linkTargetFor,
  }
  // 반응 가능 — 쓰기 가능·확정·미삭제 메시지만(삭제된 메시지엔 서버가 새 리액션을 거절한다, WP-665).
  // 시트의 이모지 줄과 시트를 열 수 있는지 판정이 같은 규칙을 쓰게 한곳에 둔다(WP-2716).
  const canReact = (m: MessageResponse) => !readOnly && m.id >= 0 && !m.deleted
  // 시트는 반응 줄이 있거나 열 작업이 하나라도 있을 때만 연다.
  // 삭제된 메시지는 둘 다 없을 수 있어 빈 시트가 열리던 것을 막는다(WP-2716). 수정 중인 행은 제외(C2 — 에디터의 선택·붙여넣기 메뉴 유지).
  // 미전송(음수 id) 행은 위임 훅이 먼저 걸러낸다.
  const sheetOpenable = (m: MessageResponse) =>
    m.id >= 0 && m.id !== editingId && (canReact(m) || hasMessageSheetActions(m, sheetHandlers))
  const longPress = useMessageListLongPress(
    touchShell,
    (id) => ordered.some((m) => m.id === id && sheetOpenable(m)),
    sheet.show,
    openReactors,
  )
  const target = sheet.target
  // 열린 시트의 대상이 실시간으로 삭제돼 열 작업이 없어지면 시트를 닫는다(WP-2716).
  useCloseSheetWhenUnopenable(sheet, sheetOpenable)
  // 읽은 사람 얼굴을 붙일 자리(메시지 id → 사람들) — 사람마다 그 사람이 읽은 내 마지막 메시지 한 곳(WP-1176).
  // 툴바 hover·시트 상태로 자주 다시 그리므로 메시지·읽음 위치가 바뀔 때만 다시 계산한다.
  const readers = useMemo(
    () => (readStates ? readersByMessage(messages, readStates, currentUserId) : null),
    [messages, readStates, currentUserId],
  )

  // 행 동작 묶음(정체 고정) — 행이 memo 로 건너뛰어도 눌렀을 때는 이 렌더의 최신 상태로 동작한다(WP-2543).
  const rowHandlers = useLatestRef<RowHandlers>({
    openThread: (messageId) => onOpenThread?.(messageId),
    startEdit: (messageId) => setEditingId(messageId),
    cancelEdit: () => setEditingId(null),
    // #124 수정: 성공 시에만 에디터 닫기. 실패 시 에디터는 입력 내용을 유지한 채 열려 있다.
    saveEdit: (m, next, keepFileIds) =>
      update.mutate({ messageId: m.id, body: next, keepFileIds }, { onSuccess: () => setEditingId(null) }),
    remove: startDelete,
    dismissPreviews: (m) => dismissPreviews.mutate(m),
    toggleReaction: toggle,
    openReactors,
    confirmProposal: (proposalId, arg) => proposalActions.confirm.mutate({ proposalId, arg }),
    rejectProposal: (proposalId) => proposalActions.reject.mutate(proposalId),
    showSheet: (messageId) => sheet.show(messageId),
    linkTarget: (m) => linkTargetFor!(m),
  })
  const proposalBusy = proposalActions.confirm.isPending || proposalActions.reject.isPending
  // 메시지가 있을 때만 이름 있는 목록·항목 역할을 둔다(WP-3164) — 목록·캐치업 래퍼가 같은 조건을 쓴다.
  const hasMessages = ordered.length > 0

  return (
    // WP-279: 첨부 썸네일·카드 → 통합 뷰어. 호스트가 목록 div 바깥(형제)에 뷰어를 그려 길게 누르기 위임 핸들러로 이벤트가 새지 않는다.
    // 채널·DM·스레드 패널(두 목록)이 같은 키를 읽어도 클릭한 목록의 호스트만 묶음을 들고 있어 뷰어는 하나다.
    <ChatAttachmentViewerHost historyKey={TEAM_CHAT_PREVIEW_KEY} resolve={resolveAttachment} ready={ready}>
      {/* 모바일(lg 미만)은 좌우 여백을 줄여 말풍선·본문 폭을 확보한다(L1).
          터치 셸이면 길게 누르기를 목록 하나가 위임으로 받는다(행은 data-message-id 만 단다). 아니면 핸들러 없음. */}
      {/* WP-3164: 메시지가 있을 때만 이름 있는 목록으로 읽힌다 — 빈 상태 안내가 빈 목록으로 읽히지 않게. 직계 자식(행·날짜선·미읽음선·캐치업)은 모두 listitem.
          WP-3165 의 키보드 이동(행 사이 방향키)도 이 목록에 붙는다 — 이동 대상은 [data-message-id] 행만이라 구분선 항목은 건너뛴다. */}
      <div
        ref={listRef}
        className="flex flex-col gap-2 p-4 max-lg:px-3"
        data-testid="message-list"
        role={hasMessages ? 'list' : undefined}
        aria-label={hasMessages ? listLabel : undefined}
        {...longPress}
      >
        {ordered.length === 0 && emptyState}
        {/* 구분선이 로드된 메시지 범위 밖(전부 미읽음)일 땐 카드를 목록 상단에 렌더.
            래퍼 id 는 진입 스크롤 앵커(start 정렬) — 바닥에서 시작하면 카드가 화면 밖이 된다(WP-256). */}
        {catchupSlot != null && unreadDividerBeforeId == null && (
          // 메시지가 없어 목록 역할이 빠진 동안에는 항목 역할도 빼 부모 없는 listitem 이 생기지 않게 한다(WP-3164 리뷰).
          <div id={CATCHUP_TOP_ANCHOR_ID} role={hasMessages ? 'listitem' : undefined}>
            {catchupSlot}
          </div>
        )}
        {visibleRows.map((m, i) => {
          // 전체 ordered 기준 인덱스 — isLast·startsGroup·날짜 구분선이 숨긴 행 때문에 달라지지 않게(처음 보이는 행도 연속 행 레이아웃 유지).
          const idx = fromStart ? i : i + hidden
          const isLast = idx === ordered.length - 1
          const { startsGroup, showDateDivider } = boundaries[idx]

          return (
            <Fragment key={m.id}>
              {showDateDivider && <DateDivider date={m.createdAt} listItem />}
              {unreadDividerBeforeId != null && m.id === unreadDividerBeforeId && (
                <>
                  <UnreadDivider />
                  {catchupSlot != null && <div role="listitem">{catchupSlot}</div>}
                </>
              )}
              <ListRow
                m={m}
                channelId={channelId}
                currentUserId={currentUserId}
                members={members}
                startsGroup={startsGroup}
                isEditing={editingId === m.id}
                lastRef={isLast ? lastRef : undefined}
                toolbarRowProps={toolbarRowProps}
                actionable={touchShell && sheetOpenable(m)}
                hasThread={onOpenThread != null}
                readOnly={readOnly}
                proposalBusy={proposalBusy}
                readers={readers?.get(m.id)}
                hasLinkTarget={linkTargetFor != null}
                handlers={rowHandlers}
                collapsedHeight={collapsedRows.get(m.id)}
                keepMounted={m.id === openThreadId || m.id === viewedMessageId}
              />
            </Fragment>
          )
        })}
        {touchShell && (
          <MessageActionSheet
            open={sheet.open}
            onClose={sheet.close}
            // 삭제된 메시지엔 새 리액션을 달 수 없다(서버 400, WP-665) — 이모지 줄을 숨긴다.
            onReact={target && canReact(target) ? (emoji) => toggle(target, emoji) : undefined}
            actions={target ? buildMessageSheetActions(target, sheetHandlers) : []}
            preview={target ? messagePreview(target.authorName, target.body, target.mentions) : undefined}
          />
        )}
        <ReactorsOverlay
          target={reactorsMessage}
          // 대상 메시지가 없으면 패널을 그리지 않아 조회도 없다 — id 0 은 자리 채움.
          source={messageReactorSource(reactorsTarget?.id ?? 0)}
          initialEmoji={reactorsTarget?.emoji ?? ''}
          open={!!reactorsTarget?.open}
          onClose={() => setReactorsTarget((t) => (t ? { ...t, open: false } : t))}
          touch={touchShell}
          currentUserId={currentUserId}
          meName={meName}
        />
      </div>
    </ChatAttachmentViewerHost>
  )
}
