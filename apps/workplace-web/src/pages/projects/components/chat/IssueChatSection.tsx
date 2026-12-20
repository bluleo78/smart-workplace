// 이슈 상세 inline chat section.
// thread lazy fetch → messages infinite query (recentMessages seed). 실시간은 SSE(useChatStream).
// 타이핑: 입력 시 typing 송신 + 다른 멤버 typing 표시. mark-read 디바운스는 useMarkChatRead 가 맡는다.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { AiWorkingBubble } from '@/components/chat/AiWorkingBubble';
import { finePointerStore } from '@/lib/mobile/mediaQueryStore';

import { chatApi } from '../../../../api/chat';
import { LoadErrorState } from '../../../../components/LoadErrorState';
import { Button } from '../../../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../components/ui/card';
import { Skeleton } from '../../../../components/ui/skeleton';
import { useChatMessages } from '../../../../hooks/queries/useChatMessages';
import { useChatThread } from '../../../../hooks/queries/useChatThread';
import { useCreateChatMessage } from '../../../../hooks/queries/useCreateChatMessage';
import { useDeleteChatMessage } from '../../../../hooks/queries/useDeleteChatMessage';
import { useIssue } from '../../../../hooks/queries/useIssue';
import { useMarkChatRead } from '../../../../hooks/queries/useMarkChatRead';
import { useProjectMembers } from '../../../../hooks/queries/useProjectMembers';
import { useProject } from '../../../../hooks/queries/useProjects';
import { useUpdateChatMessage } from '../../../../hooks/queries/useUpdateChatMessage';
import { useAiWorkingBubbles } from '../../../../hooks/useAiWorkingBubbles';
import { useAuth } from '../../../../hooks/useAuth';
import { onChatTyping, onThreadProgress } from '../../../../hooks/useChatStream';
import { useIsTouchShell } from '../../../../hooks/useIsTouchShell';
import { agentQuestionWorks } from '../../../../lib/agentWork';
import { deleteMessageWithUndo } from '../../../../lib/deleteWithUndo';
import { isViewerOnly, viewerLockCopy } from '../../../../lib/projectPermissions';
import { failedWithoutData } from '../../../../lib/queryFailure';
import { ChatComposer } from './ChatComposer';
import { ChatMessageEditor } from './ChatMessageEditor';
import { ChatMessageList } from './ChatMessageList';
import { externalAgentHint, implicitAgentHint } from './composerHint';
import { issueChatMentionCandidates } from './issueChatMentionCandidates';
import type { QuestionWorks } from './questionState';

interface IssueChatSectionProps {
  projectKey: string;
  issueNumber: number;
  /** true 면 카드 크롬·헤더 없이 부모(드로워) 높이를 채운다. 메시지 영역 flex-1, 컴포저 하단 고정. */
  embedded?: boolean;
  /**
   * 주어지면 footer(타이핑·AI 작업 버블·입력창)를 이 요소로 포털한다 — 모바일 개인 작업 상세가 입력줄을 화면 하단 in-flow 줄에
   * 붙여 키보드 바로 위에 두기 위해(WP-221). null = 대상이 아직 마운트 전이라 렌더 보류. 미지정 = 기존 위치(카드/드로워 안).
   */
  footerContainer?: HTMLElement | null;
  /** true 면 카드·헤더 크롬 없이 「채팅」 소제목 + 목록만(모바일 개인 작업 상세 — 메모와 같은 급, WP-221 디자인 리뷰 R2). */
  plain?: boolean;
  /**
   * 입력칸 포커스 요청 번호(WP-1372) — 0 보다 크면 입력칸에 포커스하고 onFocusRequestDone 을 부른다(부모가 0 으로 돌려 한 번만 쓴다).
   * 입력칸이 아직 없으면(스레드 로딩·모바일 포털 대상 마운트 전) 입력칸이 붙을 때 포커스한다. 개인 작업 상세의 「채팅으로 이동」이 쓴다(팀 드로워는 autoFocus).
   */
  focusRequest?: number;
  onFocusRequestDone?: () => void;
  /** 글을 올리는 데 성공했다(본문) — 이슈 상세의 워크플로우 배너가 「방금 쓴 글을 답으로 보내기」에 쓴다(WP-1989). */
  onPosted?: (body: string) => void;
}

/**
 * 이슈 채팅 섹션 — 이슈(projectKey/issueNumber)마다 본문을 새로 마운트한다(WP-418).
 * 부모(이슈 상세 드로워·개인 작업 상세)가 이슈를 바꿔도 같은 자리에 재사용하므로, key 가 없으면 AI 유령 버블·편집 중 메시지·
 * 읽음 디바운스 같은 스레드별 상태가 다음 이슈로 넘어간다. 부모 세 곳에 key 를 기억시키는 대신 여기 한 곳에서 보장한다.
 */
export function IssueChatSection(props: IssueChatSectionProps) {
  return <IssueChatSectionBody key={`${props.projectKey}/${props.issueNumber}`} {...props} />;
}

function IssueChatSectionBody({
  projectKey,
  issueNumber,
  embedded = false,
  footerContainer,
  plain = false,
  focusRequest = 0,
  onFocusRequestDone,
  onPosted,
}: IssueChatSectionProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const auth = useAuth();
  const me = auth.user;

  const threadQ = useChatThread(projectKey, issueNumber);

  // 질문 「답변됨」 판정용 — 이슈의 AI 작업(답변 대기 여부·마지막 갱신 시각). 이슈 상세와 같은 쿼리 키라 캐시를 공유하고,
  // AI 작업 상태가 바뀌면 서버의 issue 변경 알림이 상세를 무효화해 다시 불러온다. 받는 중이면 'loading'(대기 중으로 간주),
  // 마지막 조회가 실패했으면 'failed' — 실패한 리페치 뒤에도 쿼리는 이전 데이터를 들고 있어, 그 사이 답이 달린 질문을 옛 상태로 단정하게 되므로(WP-391).
  const issueQ = useIssue(projectKey, issueNumber);
  // 쿼리의 구조 공유로 내용이 같으면 agentWork 참조가 그대로라, 리페치돼도 질문 상태를 다시 계산하지 않는다.
  const issueFailed = issueQ.isError;
  const hasIssue = issueQ.data !== undefined;
  const agentWork = issueQ.data?.summary.agentWork;
  const questionWorks = useMemo<QuestionWorks>(
    () => (issueFailed ? 'failed' : hasIssue ? agentQuestionWorks(agentWork) : 'loading'),
    [issueFailed, hasIssue, agentWork],
  );

  // 스레드 응답의 최근 메시지를 다음 페이지 정보와 함께 첫 페이지로 시드한다(WP-365·WP-3064 리뷰).
  // recentMessages 가 빈 목록이어도 시드한다 — 빈 페이지 자리표시자여야 열자마자 빈 대화 안내가 바로 보인다.
  // 목록 조회 실패 판정은 이 시드가 아니라 useChatMessages 의 오류 횟수 + 오류 뒤 시드 막기가 잡으므로
  // 시드(빈 페이지 포함)가 실패 안내를 덮지 않는다.
  const initialFirstPage = useMemo(
    () =>
      threadQ.data
        ? {
            items: threadQ.data.recentMessages,
            nextCursor: threadQ.data.recentNextCursor ?? null,
            hasMore: threadQ.data.recentHasMore ?? false,
          }
        : undefined,
    [threadQ.data],
  );

  const messagesQ = useChatMessages({
    threadId: threadQ.data?.threadId,
    initialFirstPage,
  });

  const messages = useMemo(
    () => (messagesQ.data?.pages ?? []).flatMap((p) => p.items),
    [messagesQ.data],
  );
  // WP-3064: 메시지 목록이 첫 조회에 실패하면 빈 대화 안내 대신 실패 안내(다시 시도)를 본다 —
  // 전송이 있어도 합성 캐시를 만들지 않았으니 messages 가 비어 있다.
  const messagesFailed = failedWithoutData(messagesQ);

  // WP-3064 리뷰: 목록이 실패한 채로 보낸 글은 합성 행이 막혀 목록에 남지 않고 성공 토스트도 없다 —
  // 보낸 사실만 안내로 남기고, 목록이 살아나면(실패가 풀리면) 없앤다. 없애기는 렌더 중 상태 고치기로 한다
  // (효과 없이 같은 트리에서 다시 그리는 React 권장 패턴 — set-state-in-effect 를 피하기 위해).
  const [sentUnconfirmed, setSentUnconfirmed] = useState(false);
  if (sentUnconfirmed && !messagesFailed) setSentUnconfirmed(false);

  // WP-1492: @ 후보 = 스레드 참여자 + 이 프로젝트의 AI 구성원 — 아직 대화에 없는 AI 도 멘션하면 서버가 스레드에 넣고 깨운다.
  // 프로젝트 멤버는 이슈 상세와 같은 쿼리 키라 캐시를 공유한다. 받기 전·실패면 참여자만 후보다.
  const projectMembersQ = useProjectMembers(projectKey);
  // 보기 전용 멤버(WP-3066)면 글쓰기 불가 안내를 전용 문구로 바꾼다 — 프로젝트는 이슈 상세와 같은 쿼리 키라 캐시를 공유한다.
  const viewerOnly = isViewerOnly(useProject(projectKey).data);
  const threadMembers = threadQ.data?.members;
  const projectMembers = projectMembersQ.data;
  const meId = me?.id ?? 0;
  const mentionCandidates = useMemo(
    () => issueChatMentionCandidates(threadMembers ?? [], projectMembers, meId),
    [threadMembers, projectMembers, meId],
  );

  const threadId = threadQ.data?.threadId ?? 0;
  const createMutation = useCreateChatMessage(
    threadId,
    {
      id: me?.id ?? 0,
      name: me?.name ?? me?.username ?? '나',
      kind: 'HUMAN',
    },
    mentionCandidates,
    // 캐시가 아직 없을 때(첫 조회 진행 중) 낙관 행의 바닥이 되는 시드 첫 페이지 — 시드 메시지가 전송 중 사라지지 않게(WP-3064 리뷰).
    initialFirstPage,
  );
  const updateMutation = useUpdateChatMessage(threadId);
  const deleteMutation = useDeleteChatMessage(threadId);
  // 읽음 표시 — 1초 디바운스·중복 억제·언마운트 시 남은 읽음 flush 는 훅이 맡는다. 성공하면 훅이 이 스레드 캐시의 내 읽음 워터마크를 올려
  // 채팅 버튼(IssueChatButton)의 읽지 않은 수가 읽은 메시지를 다시 세지 않게 한다(WP-1372).
  const markRead = useMarkChatRead(threadId, { projectKey, issueNumber, userId: me?.id ?? 0 });


  const [editingId, setEditingId] = useState<number | null>(null);

  // WP-1569: 「빠른 답변」으로 답을 보냈거나 보내는 중인 질문 글 id. 서버가 AI 를 재개하고 이슈(작업 상태)를 다시 받기까지 1~2초 질문이 열린 채라,
  // 그 사이 같은 질문의 선택지를 또 눌러 답이 두 번 가지 않게 막는다. 같은 틱의 연속 클릭도 막도록 ref 로 먼저 판정한다. 실패하면 다시 누를 수 있게 뺀다.
  const pickedRef = useRef<Set<number>>(new Set());
  const [pickedIds, setPickedIds] = useState<ReadonlySet<number>>(new Set());
  // ref 를 고친 뒤 화면용 상태에 새 Set 사본으로 옮긴다(같은 Set 객체면 React 가 바뀐 줄 모른다).
  const syncPicked = () => setPickedIds(new Set(pickedRef.current));
  const pickOption = (messageId: number, text: string) => {
    if (pickedRef.current.has(messageId)) return;
    pickedRef.current.add(messageId);
    syncPicked();
    // 서버가 사람 글로 답변 대기 중인 AI 를 자동으로 재개하므로 멘션은 붙이지 않는다. 실패 토스트는 전송 훅(onError)이 띄운다.
    createMutation.mutateAsync({ body: text }).catch(() => {
      pickedRef.current.delete(messageId);
      syncPicked();
    });
  };

  // 다른 멤버의 타이핑 표시 (SSE typing 버스 구독, 4초 TTL). 본인 이벤트는 무시.
  const [typingNames, setTypingNames] = useState<Map<number, { name: string; at: number }>>(
    new Map(),
  );
  useEffect(() => {
    const unsub = onChatTyping((e) => {
      if (e.threadId !== threadId || e.userId === (me?.id ?? 0)) return;
      setTypingNames((prev) => {
        const next = new Map(prev);
        next.set(e.userId, { name: e.name, at: Date.now() });
        return next;
      });
    });
    const ttl = setInterval(() => {
      setTypingNames((prev) => {
        const now = Date.now();
        const next = new Map([...prev].filter(([, v]) => now - v.at < 4000));
        return next.size === prev.size ? prev : next;
      });
    }, 1000);
    return () => {
      unsub();
      clearInterval(ttl);
    };
  }, [threadId, me?.id]);

  // AI 작업 중 유령 버블 — 진행 이벤트·새 AGENT 메시지·TTL·종료 스트림 부활 차단 규칙은 채널/DM 과 같은 useAiWorkingBubbles(WP-418).
  // 키는 스레드 로드 전 undefined(구독 안 함). 이슈가 바뀌면 바깥 IssueChatSection 이 key 로 리마운트해 상태가 비워진다.
  const messagesLoaded = messagesQ.data !== undefined;
  const working = useAiWorkingBubbles(threadQ.data?.threadId, onThreadProgress, messages, messagesLoaded);

  // 멘션 없이도 답하는 AI 의 작성창 안내 — 외부 실행 AI(WP-373)와 담당 AI(WP-1377) 모두 같은 형식(짧은 placeholder,
  // WP-1499) 하나만 낸다. 둘 다 있으면 외부 실행 AI 안내가 우선이다(외부 실행 AI 가 실제로 이어 답하는 경로).
  // 담당 AI 의 AFTER_AI_REPLY 는 마지막 글 작성자로 판정하므로 렌더마다 messages(SSE·낙관적 추가 포함)로 다시 계산한다(한 번 훑기라 메모하지 않는다).
  // RichInput 이 placeholder 변경을 장식에 다시 반영하므로 컴포저를 다시 마운트할 필요는 없다.
  // 터치 셸은 Shift+Enter 안내를 빼야 해 ChatComposer 와 같은 기준(useIsTouchShell)을 넘긴다.
  const touchShell = useIsTouchShell();
  const hint =
    externalAgentHint(threadQ.data?.externalAgent?.name, touchShell) ??
    implicitAgentHint(threadQ.data?.implicitAgent, messages, touchShell);

  // 입력 중 3초 throttle 로 typing 송신.
  const lastTypingRef = useRef(0);
  const handleTyping = () => {
    const now = Date.now();
    if (threadId > 0 && now - lastTypingRef.current > 3000) {
      lastTypingRef.current = now;
      chatApi.sendTyping(threadId).catch(() => {});
    }
  };

  if (threadQ.isLoading) {
    if (embedded) {
      return (
        <div
          ref={rootRef as React.Ref<HTMLDivElement>}
          data-testid="chat-section"
          className="flex min-h-0 flex-1 flex-col p-4"
        >
          <Skeleton className="h-32 w-full" />
        </div>
      );
    }
    return (
      <Card ref={rootRef as React.Ref<HTMLDivElement>} data-testid="chat-section">
        <CardHeader>
          <CardTitle className="text-base">이슈 채팅</CardTitle>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (threadQ.isError || !threadQ.data) {
    const errorBody = (
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>채팅을 불러오지 못했습니다.</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => threadQ.refetch()}
          data-testid="chat-thread-retry"
        >
          다시 시도
        </Button>
      </div>
    );
    if (embedded) {
      return (
        <div
          ref={rootRef as React.Ref<HTMLDivElement>}
          data-testid="chat-section"
          className="flex min-h-0 flex-1 flex-col p-4"
        >
          {errorBody}
        </div>
      );
    }
    return (
      <Card ref={rootRef as React.Ref<HTMLDivElement>} data-testid="chat-section">
        <CardHeader>
          <CardTitle className="text-base">이슈 채팅</CardTitle>
        </CardHeader>
        <CardContent>{errorBody}</CardContent>
      </Card>
    );
  }

  const thread = threadQ.data;

  // 메시지 목록 — embedded 면 부모 높이를 채움(fill). 목록 조회가 데이터 없이 실패하면 실패 안내가 목록 자리에 선다(WP-3064).
  const messageList = messagesFailed ? (
    <LoadErrorState
      variant="inline"
      title="메시지를 불러오지 못했습니다"
      queries={[messagesQ]}
      testId="issue-chat-messages-error"
    />
  ) : (
    <ChatMessageList
      messages={messages}
      currentUserId={me?.id ?? 0}
      hasMore={messagesQ.hasNextPage ?? false}
      isFetchingMore={messagesQ.isFetchingNextPage}
      onLoadMore={() => messagesQ.fetchNextPage()}
      onEdit={(id) => setEditingId(id)}
      onDelete={(id) => deleteMessageWithUndo(() => deleteMutation.mutate(id))}
      onMarkRead={markRead}
      editingMessageId={editingId}
      fill={embedded}
      compact={plain}
      questionWorks={questionWorks}
      onPickOption={pickOption}
      // 쓸 수 없는 사용자(canPost false)는 선택지를 보되 누를 수 없다 — 입력창 자리의 안내와 같은 조건.
      isOptionsDisabled={(id) => thread.canPost === false || pickedIds.has(id)}
      renderEditor={(m) => (
        <ChatMessageEditor
          message={m}
          members={thread.members}
          onSave={(body, keepFileIds) => {
            // 성공 시에만 에디터를 닫는다(#123). onSettled 는 실패에도 닫혀 수정 내용이
            // 소실됐다 — useUpdateChatMessage 가 onError 에서 캐시를 보존하는 의도(재시도 가능)와
            // 일치시키기 위해 onSuccess 로 전환. 실패 시 에디터는 입력 내용을 유지한 채 열려 있다.
            updateMutation.mutate(
              { messageId: m.id, payload: { body, keepFileIds } },
              { onSuccess: () => setEditingId(null) },
            );
          }}
          onCancel={() => setEditingId(null)}
        />
      )}
    />
  );
  // 타이핑/AI 작업/컴포저 — 하단 고정 영역.
  const footer = (
    <>
      {typingNames.size > 0 && (
        <div className="px-4 pb-1 text-xs text-muted-foreground" data-testid="chat-typing">
          {[...typingNames.values()].map((v) => v.name).join(', ')} 입력 중…
        </div>
      )}
      {/* AI 작업 중 유령 버블 — progress 이벤트 발생 시 typing 표시 아래에 렌더 */}
      {working.size > 0 &&
        [...working.values()].map((w) => (
          <ul key={w.streamId} className="px-4">
            <AiWorkingBubble agentName={w.agentName} steps={w.steps} />
          </ul>
        ))}
      {/* WP-213: 쓸 수 없는 사용자(공개 프로젝트 열람자 등)는 보내기 후 403 대신 입력창 자리에 안내를 본다.
          canPost 가 없는 구 API 응답은 쓸 수 있는 것으로 본다(=== false 일 때만 숨김). */}
      {thread.canPost === false ? (
        <p
          className="border-t p-3 text-sm text-muted-foreground"
          data-testid="chat-composer-readonly"
        >
          {viewerOnly ? viewerLockCopy.chat : '이 대화는 프로젝트 멤버와 이슈를 등록한 사람만 쓸 수 있습니다.'}
        </p>
      ) : (
        <>
          {/* 실패한 채로 보낸 글 — 목록에 남지 않으므로 보낸 사실만 알린다. 목록이 살아나면 렌더 중 상태 고치기로 없어진다(WP-3064 리뷰). */}
          {sentUnconfirmed && (
            <p
              className="px-4 pb-1 text-xs text-muted-foreground"
              data-testid="chat-send-unconfirmed"
            >
              보냈지만 목록을 새로 받지 못했습니다 — 목록을 다시 받으면 확인할 수 있습니다.
            </p>
          )}
          <ChatComposer
            threadId={threadId}
            members={mentionCandidates}
            onSubmit={(body, fileIds, driveFileIds) =>
              createMutation.mutateAsync({ body, fileIds, driveFileIds }).then((r) => {
                onPosted?.(body)
                // 목록이 실패한 채로 보냈으면 목록에 남지 않는다(합성 행 막기) — 보낸 사실만 안내한다(WP-3064 리뷰).
                if (messagesFailed) setSentUnconfirmed(true)
                return r
              })
            }
            onTyping={handleTyping}
            // 드로워(embedded)로 열면 바로 입력할 수 있게 컴포저에 포커스. 터치 기기는 가상 키보드가
            // 드로워 절반을 덮으므로 정밀 포인터(마우스·트랙패드)일 때만 한다.
            autoFocus={embedded && finePointerStore.get()}
            focusRequest={focusRequest}
            onFocusRequestDone={onFocusRequestDone}
            // 외부 실행 AI(WP-373) 또는 지금 답할 차례인 담당 AI(WP-1377)에게 보내는 짧은 안내(WP-1499). 없으면 기본 안내.
            placeholder={hint?.placeholder}
          />
        </>
      )}
    </>
  );
  // 포털 대상이 있으면 그리로, null(대상 마운트 전)이면 보류, 미지정이면 제자리(데스크톱·드로워 DOM 불변).
  const footerNode =
    footerContainer === undefined ? footer : footerContainer ? createPortal(footer, footerContainer) : null;

  // embedded — 카드/헤더 없이 부모 높이 채움. 메시지 영역 flex-1 스크롤, footer 하단 고정.
  if (embedded) {
    return (
      <div
        ref={rootRef as React.Ref<HTMLDivElement>}
        data-testid="chat-section"
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="min-h-0 flex-1">{messageList}</div>
        {footerNode}
      </div>
    );
  }

  if (plain) {
    return (
      <section ref={rootRef as React.Ref<HTMLElement>} data-testid="chat-section" aria-label="채팅" className="space-y-1">
        <h2 className="text-xs font-medium text-muted-foreground">채팅</h2>
        {messageList}
        {footerNode}
      </section>
    );
  }

  return (
    <Card ref={rootRef as React.Ref<HTMLDivElement>} data-testid="chat-section">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          이슈 채팅
          <span className="text-xs text-muted-foreground">
            멤버 {thread.members.length}명
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {messageList}
        {footerNode}
      </CardContent>
    </Card>
  );
}
