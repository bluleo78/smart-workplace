// chat 메시지 1건.
// AGENT 행은 좌측 보더(보라) + Bot 아이콘 + AgentBadge.
// #884: 본인 메시지는 우측 말풍선(아바타·이름 없음), 타인·AGENT 는 좌측. 팀 채팅(MessageList)과 같은 규칙.
// 본인 메시지(canEdit) 의 수정/삭제 toolbar 는 시각 줄에서 시각 왼쪽에 뜬다 — 핸들러는 부모 ChatMessageList 가 주입.
// deleted=true 면 행이 직접 '(삭제됨)' 플레이스홀더를 렌더한다 — SSE 로 도착한 삭제 이벤트는
// body 를 마스킹하지 않으므로(원본 body 가 그대로 남음) 소스(REST/SSE)와 무관하게 일관 표시.

import { Pencil, Trash2 } from 'lucide-react';
import { useCallback, useMemo } from 'react';

import { MarkdownMessage } from '@/components/ai/MarkdownMessage';
import { SuggestionList } from '@/components/ai/SuggestionList';
import { ChatAvatar } from '@/components/chat/ChatAvatar';
import { ChatMarkdownText } from '@/components/chat/ChatMarkdownText';
import { LinkPreviewList } from '@/components/chat/LinkPreviewCard';
import { MessageActionsButton } from '@/components/chat/MessageActionsButton';
import { MessageAttachmentList } from '@/components/chat/MessageAttachmentList';
import {
  MESSAGE_TOOLBAR_CLASS,
  OWN_ATTACHMENTS_CLASS,
  TOOLBAR_POSITION,
  TOUCH_NO_SELECT_CLASS,
} from '@/components/chat/messageToolbar';
import { renderIssueKeyRef } from '@/components/issues/renderIssueKeyRef';
import { stripChatMarkdown } from '@/components/mentions/chatMarkdown';
import { messagePlainText, type RenderMention } from '@/components/mentions/parseMessageSegments';
import { PersonCardTrigger } from '@/components/users/personCard/PersonCardTrigger';
import { issueChatBundle } from '@/components/viewer/viewerItems';
import { useAppHosts } from '@/hooks/queries/useAppLinks';
import { useIsTouchShell } from '@/hooks/useIsTouchShell';
import { useToolbarReveal } from '@/hooks/useToolbarReveal';
import { visibleAppLinks } from '@/lib/appLinks';
import { BODY_TEXT_CLASS } from '@/lib/bodyFontSize';
import { itemActionLabel } from '@/lib/itemActionLabel'

import { Button } from '../../../../components/ui/button';
import { AgentBadge } from '../../../../components/users/AgentBadge';
import type { ChatMessageResponse } from '../../../../types/chat';
import { ChatMessageImage } from './ChatMessageImage';
import { formatChatTimestamp } from './formatChatTimestamp';
import { openQuestionOptions, type QuestionState } from './questionState';

/** 질문 태그 모양 — 열린 질문은 주황 「질문」, 답변된 질문은 초록 「질문 ✓ 답변됨」(WP-373), 이슈를 못 받아 모를 때는 무채색 「질문」(WP-391). */
const QUESTION_TAG: Record<QuestionState, { className: string; label: string }> = {
  open: {
    className: 'rounded-full border border-caution/60 bg-background px-1.5 text-[11px] font-semibold leading-4 text-caution-text',
    label: '질문',
  },
  answered: {
    className: 'rounded-full bg-success-subtle px-1.5 text-[11px] font-medium leading-4 text-success-text',
    label: '질문 ✓ 답변됨',
  },
  unknown: {
    className: 'rounded-full border border-border bg-background px-1.5 text-[11px] font-medium leading-4 text-muted-foreground',
    label: '질문',
  },
};

interface ChatMessageRowProps {
  message: ChatMessageResponse;
  // 작성자 본인 여부 — 우측 말풍선 레이아웃 판정.
  isOwn: boolean;
  canEdit: boolean;
  isPending?: boolean;
  onEdit?: (id: number) => void;
  onDelete?: (id: number) => void;
  // 작업 시트 열기 — 스크린리더용 "메시지 작업" 버튼(A1)이 쓴다. 터치 셸이 아니거나 허용된 작업이 없으면 미전달.
  // 길게 누르기 자체는 목록이 위임으로 판정한다(useMessageListLongPress, 행의 data-message-id — 팀 채팅과 같은 규칙).
  onOpenActions?: () => void;
  // 질문 메시지 상태(WP-373) — open: 주황 강조 + 「질문」 태그, answered: 강조 없이 「질문 ✓ 답변됨」 태그, unknown: 강조 없이 무채색 「질문」 태그(WP-391).
  questionState?: QuestionState;
  // 「빠른 답변」 선택지를 누르면 그 문구를 답으로 보낸다(WP-1569). 열린 질문이고 선택지가 2개 이상일 때만 목록이 보인다.
  onPickOption?: (text: string) => void;
  // 선택지 비활성 — 쓸 수 없는 사용자(canPost false)이거나 그 질문의 답을 보내는 중·보낸 뒤.
  optionsDisabled?: boolean;
}

export function ChatMessageRow({
  message,
  isOwn,
  canEdit,
  isPending = false,
  onEdit,
  onDelete,
  onOpenActions,
  questionState,
  onPickOption,
  optionsDisabled = false,
}: ChatMessageRowProps) {
  const isAgent = message.authorKind === 'AGENT';
  // 사람 카드(WP-1767)가 가리키는 작성자 — 「일 맡기기」는 화면이 깐 컨텍스트가 있을 때만(이슈 상세) 보인다.
  // 아이디를 함께 넘긴다 — 프로필 요청이 실패해도 카드가 아이디를 보이고 「일정 잡기」가 참석자로 넘길 수 있게(구 API 응답엔 없을 수 있다).
  const author = { id: message.authorId, name: message.authorName, kind: message.authorKind, username: message.authorUsername };
  // WP-1569: 열린 질문의 답 선택지 — 보낼 처리기가 없으면(질문을 그리지 않는 곳) 목록도 없다.
  const quickAnswers = onPickOption ? openQuestionOptions(message, questionState) : null;
  // 모바일 터치 셸 — hover 툴바를 그리지 않고, 길게 누르면 목록이 가진 작업 시트가 열린다.
  const touchShell = useIsTouchShell();
  // 터치 셸에선 툴바를 그리지 않는다 — 수정·삭제는 길게 누르기 시트가 맡는다.
  const showToolbar = canEdit && !message.deleted && !isPending && !touchShell;
  // aria-label 은 <@id> 토큰 대신 사람이 읽을 수 있는 형태(@이름)로 노출.
  const plainBody = message.deleted ? '(삭제됨)' : messagePlainText(message.body, message.mentions);
  // 터치 기기: 행을 탭하면 툴바 노출. 행마다 독립 상태라 다른 행을 탭하면 이 행은 닫힌다.
  // 드러날 때 스크롤 영역 위 끝에 잘리면 툴바를 아래로 뒤집는다.
  // 훅은 조건 없이 호출하되(훅 규칙), 툴바가 있는 본인 행에만 props 를 펼친다.
  const toolbarRowProps = useToolbarReveal()(message.id);
  // 첨부만 있고 본문이 빈 본인 메시지는 빈 말풍선을 그리지 않는다.
  const hasBody = message.deleted || message.body.trim() !== '';
  // 우리 앱 링크 카드(WP-896) — 이슈 채팅엔 외부 링크 미리보기·지우기가 없어 앱 카드만 그린다. 미확정 메시지엔 없고, 그 밖은 팀 채팅과
  // 같은 규칙(visibleAppLinks — 삭제 메시지엔 없음)을 쓴다.
  const appHosts = useAppHosts();
  const appLinks = useMemo(
    () => (isPending ? [] : visibleAppLinks({ body: message.body, deleted: message.deleted }, appHosts)),
    [message.body, message.deleted, isPending, appHosts],
  );

  // 수정/삭제 툴바 — 본인 메시지 전용. 시각 줄 안에서 시각의 왼쪽에 떠 말풍선·윗 메시지를 가리지 않는다.
  // hidden 토글이 아니라 opacity 토글(MESSAGE_TOOLBAR_CLASS)이라 키보드 포커스로도 도달한다(#809 와 같은 규칙).
  const toolbar = showToolbar && (
    <div
      data-testid={`chat-message-toolbar-${message.id}`}
      data-message-toolbar=""
      className={`${TOOLBAR_POSITION.ownHeader} ${MESSAGE_TOOLBAR_CLASS}`}
    >
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6"
        aria-label={itemActionLabel(stripChatMarkdown(message.body), '메시지', '수정')}
        data-testid={`chat-message-edit-${message.id}`}
        onClick={() => onEdit?.(message.id)}
      >
        <Pencil className="h-3 w-3" />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6"
        aria-label={itemActionLabel(stripChatMarkdown(message.body), '메시지', '삭제')}
        data-testid={`chat-message-delete-${message.id}`}
        onClick={() => onDelete?.(message.id)}
      >
        <Trash2 className="h-3 w-3" />
      </Button>
    </div>
  );

  // 멘션 칩 — 사람 글·AI 글이 같은 모양을 쓴다(WP-1009).
  // useCallback: MarkdownMessage 가 칩 렌더러로 components 를 만들므로, 매 렌더 새 함수면 칩·링크가 다시 마운트된다.
  const renderMention = useCallback<RenderMention>(
    (seg, key) => (
      <span
        key={key}
        data-testid={`chat-mention-chip-${seg.id}`}
        // #208: AGENT 멘션칩은 ai-accent 토큰으로 통일(배지/아바타와 동일 색).
        // 사람(HUMAN) 칩은 중립 시맨틱 토큰으로 AGENT 칩과 구분하면서 다크모드도 자동 대응.
        // 본인 말풍선(bg-primary/10) 안에서는 기존 칩 배경이 말풍선에 묻혀 사라지므로
        // bg-background 로 대비를 확보한다(타인 메시지는 기존 클래스 유지).
        className={`rounded px-1 font-medium ${
          // 본인 말풍선은 wrap-anywhere 라 칩이 '@' 와 이름 사이에서 끊길 수 있어 한 덩어리로 유지한다.
          isOwn ? 'whitespace-nowrap ' : ''
        }${
          seg.kind === 'AGENT'
            ? `${isOwn ? 'bg-background' : 'bg-ai-accent-subtle'} text-ai-accent`
            : `${isOwn ? 'bg-background' : 'bg-muted'} text-foreground`
        }`}
      >
        @{seg.name}
      </span>
    ),
    [isOwn],
  );

  const body = (
    <div
      // 글자 크기는 개인 설정 본문 글자 크기(BODY_TEXT_CLASS, WP-2269) — 고정 text-sm 이 아니다.
      className={`${BODY_TEXT_CLASS} break-words whitespace-pre-wrap ${
        // 본인: 말풍선. 삭제된 메시지는 색 없는 점선 테두리로 자리를 유지한다.
        isOwn ? `wrap-anywhere max-w-full rounded-2xl px-3 py-1.5 ${message.deleted ? 'border border-dashed' : 'bg-primary/10'}` : ''
      } ${message.deleted ? 'italic text-muted-foreground' : ''}`}
      data-testid={`chat-message-body-${message.id}`}
    >
      {message.deleted ? (
        '(삭제됨)'
      ) : isAgent ? (
        // #356: AI(에이전트) 메시지는 마크다운 렌더. 멘션은 사람 글과 같은 칩(WP-1009).
        <MarkdownMessage bodyText mentions={message.mentions} renderMention={renderMention} renderIssueRef={renderIssueKeyRef}>{message.body}</MarkdownMessage>
      ) : (
        // 사람 메시지 — 채팅 마크다운 부분집합(굵게·목록·코드 등, WP-101). 서식 없는 예전 평문은 예전과 같게 보인다.
        // 본문 URL 은 새 탭 링크(WP-874), 멘션 토큰은 칩, 평문 이슈 키는 이슈 링크 + 미리보기(WP-1237).
        <ChatMarkdownText
          body={message.body}
          mentions={message.mentions}
          linkTestId="chat-link"
          renderMention={renderMention}
          renderIssueRef={renderIssueKeyRef}
        />
      )}
      <LinkPreviewList messageId={message.id} previews={[]} appLinks={appLinks} />
    </div>
  );

  // #358: 삭제되지 않은 메시지의 첨부·드라이브 링크 렌더 — 이미지는 ChatMessageImage 위임.
  // WP-279: 썸네일·카드 → 통합 뷰어(이슈 채팅 어댑터). 미확정 메시지는 서버 경로가 없어 열지 않는다.
  const attachments = !message.deleted &&
    ((message.attachments?.length ?? 0) > 0 || (message.driveLinks?.length ?? 0) > 0) && (
      <MessageAttachmentList
        attachments={message.attachments}
        driveLinks={message.driveLinks}
        bundle={isPending ? undefined : () => issueChatBundle(message.threadId, message)}
        renderImage={(att, onOpen) => <ChatMessageImage threadId={message.threadId} attachment={att} onOpen={onOpen} />}
      />
    );

  return (
    <li
      role="article"
      aria-label={`${message.authorName}: ${plainBody.slice(0, 40)}`}
      data-testid={`chat-message-${message.id}`}
      data-agent={isAgent ? 'true' : undefined}
      data-pending={isPending ? 'true' : undefined}
      data-own={isOwn ? 'true' : 'false'}
      // 목록 위임 길게 누르기의 대상 표식(수정 중인 행은 이 컴포넌트 대신 에디터가 렌더돼 표식이 없다).
      data-message-id={message.id}
      {...(isOwn ? toolbarRowProps : {})}
      data-question={questionState}
      className={`group relative flex gap-2 px-3 py-2 ${
        // 열린 질문은 주황(왼쪽 테두리 + 옅은 배경)이 AGENT 보라보다 우선.
        questionState === 'open'
          ? 'border-l-2 border-caution bg-caution-subtle'
          : isAgent
            ? 'border-l-2 border-ai-accent'
            : ''
      } ${isPending ? 'opacity-60' : ''} ${isOwn ? 'justify-end' : ''} ${
        // 터치 셸: 선택·콜아웃 억제(이유는 TOUCH_NO_SELECT_CLASS 주석).
        touchShell ? TOUCH_NO_SELECT_CLASS : ''
      }`}
    >
      {isOwn ? (
        // 본인 — 우측 정렬, 말풍선 최대 폭 75%(모바일 85%, L1). 아바타·이름은 그리지 않는다.
        // 이슈 채팅은 그룹핑이 없어 모든 본인 메시지가 시각 줄을 가진다.
        <div className="flex min-w-0 max-w-[75%] max-lg:max-w-[85%] flex-col items-end">
          <div className="relative flex items-center gap-2 text-xs text-muted-foreground">
            {toolbar}
            <span>{formatChatTimestamp(message.createdAt)}</span>
            {message.editedAt && (
              // whitespace-nowrap: 좁은 시각 줄에서 "(수정됨)" 이 단어 중간에 끊기지 않게 한다.
              <span className="whitespace-nowrap" aria-label="수정됨">
                (수정됨)
              </span>
            )}
          </div>
          {hasBody && body}
          {/* 본인 컬럼 폭(75%)에 묶는 첨부 래퍼 — 이유는 OWN_ATTACHMENTS_CLASS 주석 참조. */}
          {attachments && <div className={OWN_ATTACHMENTS_CLASS}>{attachments}</div>}
        </div>
      ) : (
        <>
          {/* 팀 채팅(MessageList)과 동일한 ChatAvatar — 이니셜+결정적 색상+AGENT 뱃지 */}
          <ChatAvatar
            userId={message.authorId}
            name={message.authorName}
            kind={message.authorKind}
            className="size-6 mt-0.5"
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs">
              {/* 이름을 누르면 사람 카드(WP-1767). 아바타는 장식(aria-hidden)이라 이름 하나만 트리거로 둔다 — 탭 정지점이 둘 생기지 않게. */}
              <PersonCardTrigger person={author} className="font-medium hover:underline">
                {message.authorName}
              </PersonCardTrigger>
              {isAgent && <AgentBadge size="xs" />}
              {questionState && (
                <span
                  className={QUESTION_TAG[questionState].className}
                  data-testid={`chat-message-question-${message.id}`}
                >
                  {QUESTION_TAG[questionState].label}
                </span>
              )}
              <span className="text-muted-foreground">{formatChatTimestamp(message.createdAt)}</span>
              {message.editedAt && (
                <span className="text-muted-foreground" aria-label="수정됨">
                  (수정됨)
                </span>
              )}
            </div>
            {body}
            {attachments}
            {/* WP-1569: 질문 바로 아래 「빠른 답변」 — 누르면 그 문구가 내 답으로 바로 간다(입력창 초안은 그대로). */}
            {quickAnswers && onPickOption && (
              <SuggestionList
                heading="빠른 답변"
                items={quickAnswers}
                disabled={optionsDisabled}
                onPick={onPickOption}
                testId="chat-question-options"
                itemTestId="chat-question-option"
                className="-ml-2 mt-1.5"
              />
            )}
          </div>
        </>
      )}
      {onOpenActions && <MessageActionsButton onOpen={onOpenActions} />}
    </li>
  );
}
