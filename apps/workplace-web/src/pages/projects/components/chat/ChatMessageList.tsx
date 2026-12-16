// chat 메시지 스크롤 리스트.
// 최신이 아래(Slack 스타일). 위로 스크롤 시 fetchNextPage.
// 마지막 메시지가 viewport 진입하면 onMarkRead(lastId) 호출 — debounce 는 부모에서 처리.

import { Fragment, useCallback, useEffect, useMemo, useRef } from 'react';

import { ChatAttachmentViewerHost } from '@/components/chat/ChatAttachmentViewer';
import { MessageActionSheet } from '@/components/chat/MessageActionSheet';
import {
  buildMessageSheetActions,
  hasMessageSheetActions,
  messagePreview,
  type MessageSheetHandlers,
} from '@/components/chat/messageSheetActions';
import { findChatBundle, issueChatBundle } from '@/components/viewer/viewerItems';
import { useIsTouchShell } from '@/hooks/useIsTouchShell';
import { useListFocusRescue } from '@/hooks/useListFocusRescue';
import { useMessageListLongPress } from '@/hooks/useMessageListLongPress';
import { useCloseSheetWhenUnopenable, useMessageSheet } from '@/hooks/useMessageSheet';

import { DateDivider } from '../../../../components/chat/DateDivider';
import { Button } from '../../../../components/ui/button';
import { startsNewDay } from '../../../../lib/messageGrouping';
import type { ChatMessageResponse } from '../../../../types/chat';
import { ChatMessageRow } from './ChatMessageRow';
import { questionStates, type QuestionWorks } from './questionState';

/** 이슈 채팅 첨부 뷰어 열림 router state 키(WP-279) — 팀 채팅·메인 AI 채팅 키와 나눈다(이슈 상세의 ?preview 첨부 뷰어와도 별개). */
const ISSUE_CHAT_PREVIEW_KEY = 'issueChatPreview';

interface ChatMessageListProps {
  messages: ChatMessageResponse[];
  currentUserId: number;
  hasMore: boolean;
  isFetchingMore: boolean;
  onLoadMore: () => void;
  onEdit: (id: number) => void;
  onDelete: (id: number) => void;
  onMarkRead: (lastMessageId: number) => void;
  editingMessageId: number | null;
  renderEditor: (message: ChatMessageResponse) => React.ReactNode;
  /** true 면 고정 높이 대신 부모 높이를 채운다(드로워 등 flex 컨테이너 내부). */
  fill?: boolean;
  /** true 면 빈 상태를 낮게(py-6) — 카드 없는 모바일 개인 작업 채팅 섹션용(WP-221). */
  compact?: boolean;
  /** 질문 열림/답변됨 판정 재료(questionState.ts) — 이슈 받는 중·조회 실패·AI 작업 맵. */
  questionWorks: QuestionWorks;
  /** 질문의 「빠른 답변」 선택지를 눌렀을 때(WP-1569) — 질문 글 id 와 고른 문구. */
  onPickOption?: (messageId: number, text: string) => void;
  /** 그 질문의 선택지를 비활성으로 그릴지(WP-1569) — 쓸 수 없는 사용자이거나 그 질문의 답을 보내는 중·보낸 뒤. */
  isOptionsDisabled?: (messageId: number) => boolean;
}

export function ChatMessageList({
  messages,
  currentUserId,
  hasMore,
  isFetchingMore,
  onLoadMore,
  onEdit,
  onDelete,
  onMarkRead,
  editingMessageId,
  renderEditor,
  fill = false,
  compact = false,
  questionWorks,
  onPickOption,
  isOptionsDisabled,
}: ChatMessageListProps) {
  const lastRef = useRef<HTMLLIElement | null>(null);
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  // 모바일 터치 셸: hover 툴바 대신 길게 누르기 → 작업 시트(목록에 하나).
  const touchShell = useIsTouchShell();

  // 메시지가 createdAt 기준 오름차순이 되도록 한 번 정렬.
  const sorted = useMemo(
    () =>
      [...messages].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      ),
    [messages],
  );
  // 키보드로 지운 메시지가 「(삭제됨)」으로 다시 그려지며 삭제 버튼이 사라져 포커스가 body 로 빠졌다 — 그 메시지 행으로 잇는다(WP-832).
  const listRef = useListFocusRescue(sorted);
  // 질문 글별 상태(열림/답변됨) — 로드된 메시지와 질문한 AI 의 작업 상태에서 도출한다(questionState.ts).
  const qStates = useMemo(() => questionStates(sorted, questionWorks), [sorted, questionWorks]);
  const lastId = sorted.length > 0 ? sorted[sorted.length - 1].id : null;
  const sheet = useMessageSheet(sorted);
  // 시트 작업 — 권한·순서는 messageSheetActions 가 정한다(본인·미삭제·확정 메시지만 수정·삭제 + 복사). 이슈 채팅엔 반응·스레드가 없다.
  const sheetHandlers: MessageSheetHandlers<ChatMessageResponse> = {
    currentUserId,
    onEdit: (m) => onEdit(m.id),
    onDelete: (m) => onDelete(m.id),
  };
  // 반응 줄이 없으므로 작업 행이 하나라도 있어야 연다. 수정 중인 행은 에디터로 바뀌어 대상 표식이 없지만 한 번 더 막는다.
  const sheetOpenable = (m: ChatMessageResponse) =>
    m.id >= 0 && m.id !== editingMessageId && hasMessageSheetActions(m, sheetHandlers);
  const longPress = useMessageListLongPress(
    touchShell,
    (id) => sorted.some((m) => m.id === id && sheetOpenable(m)),
    sheet.show,
  );

  // 최신 메시지(lastId)가 바뀌면 스크롤 목록을 바닥으로 스크롤.
  // 초기 로드/새 메시지에는 lastId 가 변하므로 스크롤, '이전 메시지 더 보기'(앞쪽 prepend)는
  // lastId 가 그대로라 스크롤하지 않는다(Radix 뷰포트 때와 같은 동작 — 바닥으로 튀지 않는다).
  useEffect(() => {
    if (lastId === null) return;
    const root = scrollRootRef.current;
    if (root) root.scrollTop = root.scrollHeight;
  }, [lastId]);

  // 마지막 메시지 IO — viewport 진입 시 mark-read.
  // 탭이 다시 보일 때 마지막 메시지가 보이면 한 번 더 부른다(WP-1855) — 읽음 실패 뒤 IO 재진입이 없어 다시 보낼 계기가 없었다.
  // 채널 목록(MessageList)과 같은 「다음 확인」이고, 이미 보낸 id 는 훅이 거른다.
  useEffect(() => {
    const el = lastRef.current;
    if (!el || lastId === null || lastId < 0) return;
    let intersecting = false;
    const markIfSeen = () => {
      if (intersecting && document.visibilityState === 'visible') onMarkRead(lastId);
    };
    const io = new IntersectionObserver(
      (entries) => {
        intersecting = entries.some((e) => e.isIntersecting);
        // 진입 시 바로 읽음은 지금처럼 탭 표시 여부와 무관하다(동작을 바꾸지 않는다).
        if (intersecting) onMarkRead(lastId);
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    document.addEventListener('visibilitychange', markIfSeen);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', markIfSeen);
    };
  }, [lastId, onMarkRead]);

  const target = sheet.target;
  // 열린 시트의 대상이 실시간으로 삭제돼 열 작업이 없어지면 시트를 닫는다(WP-2716).
  useCloseSheetWhenUnopenable(sheet, sheetOpenable);
  // WP-279: 열린 첨부 키(cmsg:{메시지}:…) → 이 목록에 그린 그 메시지의 묶음(앞으로가기·드라이브에서 돌아오기 뒤에도 다시 연다).
  const resolveAttachment = useCallback(
    (key: string) => findChatBundle(key, 'cmsg', messages, (m) => issueChatBundle(m.threadId, m)),
    [messages],
  );

  if (sorted.length === 0) {
    return (
      <div
        className={`flex items-center justify-center text-sm text-muted-foreground ${
          fill ? 'h-full min-h-32' : compact ? 'py-6' : 'h-32'
        }`}
        data-testid="chat-empty"
      >
        아직 대화가 없습니다. 첫 메시지를 남겨보세요.
      </div>
    );
  }

  return (
    // WP-279: 첨부 썸네일·카드 → 통합 뷰어. 뷰어는 스크롤 목록의 형제로 그려 길게 누르기 위임 핸들러로 이벤트가 새지 않게 한다.
    <ChatAttachmentViewerHost historyKey={ISSUE_CHAT_PREVIEW_KEY} resolve={resolveAttachment}>
      {/* 일반 overflow 스크롤(WP-1749) — Radix ScrollArea 는 hover 때만 뜨는 10px 짙은 thumb 라 앱 전역 얇은 스크롤바(index.css)와 모양이 달랐다.
          가로 넘침은 숨긴다(Radix 뷰포트도 가로 스크롤바가 없으면 overflow-x:hidden 이었다 — 긴 URL 이 목록을 옆으로 넓히지 않게). */}
      <div
        ref={scrollRootRef}
        className={`overflow-y-auto overflow-x-hidden pr-2 ${fill ? 'h-full' : 'h-[min(60vh,480px)]'}`}
        data-testid="chat-message-list"
      >
        {/* 터치 셸이면 길게 누르기를 이 컨테이너가 위임으로 받는다(행은 data-message-id). 아니면 핸들러 없음. */}
        <div ref={listRef} className="flex flex-col" {...longPress}>
          {hasMore && (
            <div className="flex justify-center py-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={onLoadMore}
                disabled={isFetchingMore}
                data-testid="chat-load-more"
              >
                {isFetchingMore ? '불러오는 중...' : '이전 메시지 더 보기'}
              </Button>
            </div>
          )}
          <ul>
            {sorted.map((m, idx) => {
              const isLast = idx === sorted.length - 1;
              const isEditing = editingMessageId === m.id;
              const isPending = m.id < 0;
              const canEdit = m.authorId === currentUserId;

              // 날짜가 바뀌는 지점(또는 첫 메시지) 앞에 날짜 구분선 삽입.
              const prev = idx > 0 ? sorted[idx - 1] : null;
              const showDateDivider = startsNewDay(prev, m);

              if (isEditing) {
                return (
                  <Fragment key={m.id}>
                    {showDateDivider && <DateDivider date={m.createdAt} />}
                    <li
                      ref={isLast ? lastRef : undefined}
                      data-testid={`chat-message-${m.id}`}
                    >
                      {renderEditor(m)}
                    </li>
                  </Fragment>
                );
              }
              return (
                <Fragment key={m.id}>
                  {showDateDivider && <DateDivider date={m.createdAt} />}
                  <div ref={isLast ? (lastRef as unknown as React.Ref<HTMLDivElement>) : undefined}>
                    <ChatMessageRow
                      message={m}
                      // canEdit 은 "작성자 본인" 과 같은 조건 — 정렬(우측 말풍선)에도 같은 값을 쓴다.
                      isOwn={canEdit}
                      canEdit={canEdit}
                      isPending={isPending}
                      questionState={qStates.get(m.id)}
                      onPickOption={onPickOption ? (text) => onPickOption(m.id, text) : undefined}
                      optionsDisabled={isOptionsDisabled?.(m.id) ?? false}
                      onEdit={onEdit}
                      onDelete={onDelete}
                      // 스크린리더용 "메시지 작업" 버튼(A1) — 길게 누르기와 같은 조건일 때만.
                      onOpenActions={touchShell && sheetOpenable(m) ? () => sheet.show(m.id) : undefined}
                    />
                  </div>
                </Fragment>
              );
            })}
          </ul>
        </div>
        {touchShell && (
          <MessageActionSheet
            open={sheet.open}
            onClose={sheet.close}
            actions={target ? buildMessageSheetActions(target, sheetHandlers) : []}
            preview={target ? messagePreview(target.authorName, target.body, target.mentions) : undefined}
          />
        )}
      </div>
    </ChatAttachmentViewerHost>
  );
}
