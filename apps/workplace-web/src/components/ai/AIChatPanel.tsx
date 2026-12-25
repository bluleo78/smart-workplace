// src/components/ai/AIChatPanel.tsx
// AI 어시스턴트 공유 채팅 본문 — 세션 스위처 헤더 + 메시지 이력 + 입력바.
// side(AISidePanel) / fullscreen(AIFullscreen) 모두 재사용. 컨테이너(폭/포지션)는 호출측 책임.
import { ArrowUp, ChevronDown, CircleAlert, Loader2, MessageSquare, Plus, Square } from 'lucide-react';
import { Fragment, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ActionResultLine } from '@/components/ai/ActionResultLine';
import { useAssistant } from '@/components/ai/AIAssistantContext';
import { AiLabel } from '@/components/ai/AiLabel';
import { AISessionItems } from '@/components/ai/AISessionList';
import { AiStatusDot } from '@/components/ai/AiStatusDot';
import { DeleteSessionDialog } from '@/components/ai/DeleteSessionDialog';
import { useHelpAnswerActions } from '@/components/ai/helpAnswer/useHelpAnswerActions';
import { HomeMessageImage } from '@/components/ai/HomeMessageImage';
import { MarkdownMessage } from '@/components/ai/MarkdownMessage';
import { MemoryResultLine } from '@/components/ai/MemoryResultLine';
import { useAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { ScreenContextChip } from '@/components/ai/ScreenContextChip';
import { SuggestionList } from '@/components/ai/SuggestionList';
import { ToolStepList } from '@/components/ai/ToolStepList';
import { TurnWebSources } from '@/components/ai/WebSourceList';
import { ChatAttachmentViewerHost } from '@/components/chat/ChatAttachmentViewer';
import { ComposerAttachmentChips } from '@/components/chat/ComposerAttachmentChips';
import { ComposerAttachMenu } from '@/components/chat/ComposerAttachMenu';
import { ComposerDropOverlay } from '@/components/chat/ComposerDropOverlay';
import { MessageAttachmentList } from '@/components/chat/MessageAttachmentList';
import { useOptionalHelpPanel } from '@/components/help/HelpPanelContext';
import { getChatWidget } from '@/components/home/widgets/chatWidgetRegistry';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { findHomeChatBundle, homeChatBundle } from '@/components/viewer/viewerItems';
import { useUndoAiMemory } from '@/hooks/queries/useAiMemories';
import { useAiPreferences } from '@/hooks/queries/useAiPreferences';
import type { AssistantChat } from '@/hooks/useAssistantChat';
import { useComposerFileDrop } from '@/hooks/useComposerFileDrop';
import { useHomeChatAttachments } from '@/hooks/useHomeChatAttachments';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useStarterSuggestions } from '@/hooks/useStarterSuggestions';
import { useStickToBottom } from '@/hooks/useStickToBottom';
import { sessionListLabel } from '@/lib/ai/aiActivity';
import { isRenderableMemoryBlock, memoryLinesBelow } from '@/lib/ai/chatTurns';
import { applyPromptSeed, withCarriedHelp } from '@/lib/ai/promptSeed';
import { carriedIdentity, contextIdentity } from '@/lib/aiScreenContext/common';
import { visibleSteps } from '@/lib/aiToolLabels';
import { sliceRange } from '@/lib/chatBlocks';
import { filesFromPaste } from '@/lib/clipboardFiles';
import { countSessionAttachments } from '@/lib/homeChatAttachments';
import { keepFocusProps } from '@/lib/keepFocus';
import { aiShortcutLabel } from '@/lib/platform';
import { spaceOfScreenContext } from '@/lib/sharedAiMemory';
import { isSubmitEnter } from '@/lib/submitEnter';
import { cn } from '@/lib/utils';
import type { AiHelpContext } from '@/types/aiScreenContext';
import type { MemoryBlock, MessageTurn } from '@/types/home';

import { AiIcon } from './AiIcon';

/** 홈 AI 대화 본문 상한 — 서버 HomeChatRequest.QUERY_MAX·ai-agent chatSchema 와 같은 값(WP-674). */
export const HOME_CHAT_QUERY_MAX = 10000;

// 사용자 말풍선 — whitespace-pre-wrap 로 공백/개행 보존 + [overflow-wrap:anywhere] 로 URL·토큰 등 무공백 긴 문자열도
// 강제 줄바꿈해 말풍선이 폭 상한을 넘어 가로 오버플로하지 않도록 한다(#202).
const USER_BUBBLE = 'whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl bg-ai-accent px-3 py-1.5 text-sm text-ai-accent-foreground';

// AI 보라 단색 단추(승인·AI에게 수정 요청·모두 승인·보내기) — Button default variant 의 hover:bg-primary/90 을
// 같은 90% 규칙의 hover:bg-ai-accent/90 로 덮어써 hover 때 테마 파랑으로 바뀌지 않게 한다(WP-2472). button.tsx 는 shadcn 프리미티브라 고치지 않는다.
const AI_SOLID_BUTTON = 'bg-ai-accent text-ai-accent-foreground hover:bg-ai-accent/90';

interface Props extends AssistantChat {
  /** 헤더 세션 스위처 표시 여부(기본 true). 풀스크린은 좌측 목록이 대신하므로 false. */
  showSessionSwitcher?: boolean;
  /** 마운트 시 입력에 포커스(패널 열림과 함께 호출). */
  autoFocus?: boolean;
  /** WP-190: 상한 안내의 [대화 목록 보기] — 사이드 패널은 헤더 드롭다운을 직접 연다, 풀스크린은 목록이 늘 보여 생략. */
  onShowSessions?: () => void;
}

/** WP-190: 중단된 답변 아래 라벨 — 시간 초과는 라이브 종결에서만 온다(저장된 STOPPED 는 다시 열면 "중단됨"). */
const INTERRUPTED_LABEL: Record<NonNullable<MessageTurn['interrupted']>, string> = {
  stopped: '중단됨',
  failed: '오류로 중단됨',
  timeout: '시간 초과로 중단됨',
};

const BUSY_NOTICE_ID = 'chat-busy-notice';
const LIMIT_NOTICE_ID = 'chat-limit-notice';
/** 메인 AI 채팅 첨부 뷰어 열림 router state 키(WP-279) — AI 채팅은 모든 화면 위에 떠 있어 ?preview(드라이브·이슈·메일 호스트 쿼리)를 쓰지 않는다. */
const HOME_CHAT_PREVIEW_KEY = 'homeChatPreview';

/** AI 어시스턴트 채팅 본문(controlled). 컨테이너에 맞춰 h-full 로 채운다. */
export function AIChatPanel({
  turns,
  pending,
  onSubmit,
  onStop,
  sessions,
  currentSessionId,
  newSessionNonce,
  attachmentResetNonce,
  onNewSession,
  onSelectSession,
  onDeleteSession,
  otherActivity,
  sessionStatus,
  isGenerating,
  sendBlocked,
  busyElsewhere,
  reconnected,
  limit,
  atLimit,
  pendingActions,
  onConfirmActionItem,
  onConfirmAllActionItems,
  onDismissActionItem,
  onRequestProposalFix,
  showSessionSwitcher = true,
  autoFocus = false,
  onShowSessions,
}: Props) {
  const current = sessions.find((s) => s.id === currentSessionId);
  const [input, setInput] = useState('');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  // 모바일 입력 영역 분기(플레이스홀더·포커스 링·원형 전송 버튼) — 데스크톱 DOM 은 그대로.
  const isMobile = useIsMobile();
  // WP-384: 답 안 다른 화면 링크 — 전체 화면(모바일 시트 포함)이 이동한 화면을 덮지 않게 내린다. 앱 레일 이동(#454)과 같은 규칙:
  // 히스토리를 건드리지 않는 dismiss(데스크톱은 사이드로, 모바일은 닫기). close() 는 history.go(-1) 로 방금 한 이동을 되돌린다.
  const helpAnswerActions = useHelpAnswerActions();
  const { mode: aiMode, dismiss: dismissAi, promptSeed, consumePromptSeed } = useAssistant();
  const onPageLink = useCallback(() => {
    if (aiMode === 'fullscreen') dismissAi(isMobile ? 'closed' : 'side');
  }, [aiMode, dismissAi, isMobile]);
  // WP-1511: 도움말 답 표식(출처·화면 문구·창 단추)을 눌렀을 때의 동작 — 답 말풍선 3곳이 같은 값을 쓰도록 한 번만 만든다.
  const helpAnswer = useMemo(() => ({ actions: helpAnswerActions }), [helpAnswerActions]);
  // 세션 스위처 드롭다운 open 상태(#451) — 세션 항목이 DropdownMenuItem 이 아닌 일반 button 이라
  // Radix 자동 닫힘이 동작하지 않으므로, controlled 로 두고 선택 직후 명시적으로 닫는다.
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // WP-190: [대화 목록 보기] — 헤더 스위처가 있으면 그 드롭다운을, 없으면(모바일 시트) 호출측이 넘긴 동작을 쓴다.
  const showSessions = showSessionSwitcher ? () => setSessionMenuOpen(true) : onShowSessions;

  // 자동 하단 스크롤(#452) — 전송/스트리밍 델타/도구 단계/확인 카드 변화를 depKey 로 묶어,
  // 사용자가 하단 근처를 보고 있을 때만 새 내용으로 따라 내려간다(useStickToBottom 정책).
  // resetKey=currentSessionId — 세션 전환은 의도적 전환이므로 위로 올려둔 상태여도
  // 무조건 최신 메시지(하단)로 내려가게 한다(#455).
  const last = turns[turns.length - 1];
  // #843: 카드가 실패로 바뀌면 사유 줄만큼 높이가 늘어나므로 phase 도 depKey 에 포함한다.
  const cardDep = pendingActions.map((c) => c.phase).join(',');
  // WP-139: 후속 질문 목록이 생기면 바닥 근처일 때만 따라 내려간다(같은 depKey 규칙).
  const followupCount = last?.role === 'assistant' ? (last.followups?.length ?? 0) : 0;
  const scrollDep = `${turns.length}:${last?.content.length ?? 0}:${last?.role === 'action' ? 0 : (last?.steps?.length ?? 0)}:${cardDep}:${followupCount}`;
  // #843: 한 카드라도 전송 중이면 카드 전체 버튼을 잠근다(중복 클릭·"모두 승인" 동시 실행 방지).
  const cardsBusy = pendingActions.some((c) => c.phase === 'submitting');
  const pendingCount = pendingActions.filter((c) => c.phase === 'pending').length;
  const scrollRef = useStickToBottom(scrollDep, currentSessionId);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // '새 대화' 전이 시 미전송 입력 초안을 비운다(#204). side·fullscreen 의 '새 대화' 버튼은
  // 서로 다른 위치(헤더 스위처 / 풀스크린 좌측 목록)에 있지만, 둘 다 onNewSession 을 거쳐
  // newSessionNonce 를 증가시키므로 이 패널 공통 effect 하나로 양쪽이 함께 초기화된다.
  // nonce 는 newSession() 에서만 증가하므로 세션 선택(restore)·전송(submit) 시엔 초안이 보존된다.
  useEffect(() => {
    if (newSessionNonce > 0) setInput('');
  }, [newSessionNonce]);

  const [caretNonce, setCaretNonce] = useState(0);
  // 채운 뒤 그리기 전에 포커스 + 커서를 끝으로 — 사용자가 바로 이어서 질문을 쓰게 한다.
  useLayoutEffect(() => {
    if (caretNonce === 0) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [caretNonce]);

  // WP-54: 현재 화면 컨텍스트 + 칩 × 상태. × 는 그 시점 화면 정체성(contextIdentity)을 기억해 다음 1회 전송만 뺀다.
  // 정체성은 건수·facts 같은 휘발 값을 제외하므로, 같은 화면에서 목록 건수가 바뀌어도 × 가 유지된다.
  const storeContext = useAiScreenContext();
  // WP-1511: 「AI에게 묻기」가 넘긴 도움말 문맥 — 도움말이 닫혀(휴대폰 시트) 스토어의 help 가 풀려도 첫 전송에 싣기 위해 들고 있는다.
  // 넘겨받은 때의 화면 정체성을 함께 기억해, 화면이 바뀌면(정체성 변화) 렌더 중에 버린다. 한 번 보내도 버린다(takeScreenContext).
  // store 는 내용이 바뀔 때만 새 참조를 주므로 참조 기준 메모로 매 렌더 직렬화를 피한다.
  const pageIdentity = useMemo(() => carriedIdentity(storeContext), [storeContext]);
  // helpOpenAtHandover: 넘겨받은 때 데스크톱 도움말 패널이 열려 있었는가. 그렇다면 이후 사용자가 패널을 닫은 것은 「보던 절을 보내지 않겠다」는 뜻이라
  // 문맥을 버린다(매뉴얼). 휴대폰은 시트가 먼저 닫힌 뒤 AI 가 열리므로 처음부터 false — 닫혀 있어도 첫 전송까지 유지한다(N1).
  const helpPanel = useOptionalHelpPanel();
  const helpOpen = helpPanel?.open ?? false;
  const [carriedHelp, setCarriedHelp] = useState<{ help: AiHelpContext; identity: string | null; helpOpenAtHandover: boolean } | null>(null);
  if (carriedHelp && (carriedHelp.identity !== pageIdentity || (carriedHelp.helpOpenAtHandover && !helpOpen))) setCarriedHelp(null);
  // 화면 참고 — 지금 화면에 help 가 없을 때만 넘겨받은 도움말을 얹는다(있으면 열린 도움말이 최신). 칩·전송이 같은 값을 쓴다.
  const screenContext = useMemo(() => withCarriedHelp(storeContext, carriedHelp?.help), [storeContext, carriedHelp]);
  // 칩 ×(1회 제외)의 정체성은 실제로 보낼 화면 참고(넘겨받은 도움말을 얹은 값)로 본다 — 화면이 없던 자리에 도움말 문맥이 생겨도 × 가 켜져 있지 않게.
  const screenIdentity = useMemo(() => contextIdentity(screenContext), [screenContext]);
  const [suppressedIdentity, setSuppressedIdentity] = useState<string | null>(null);
  // 다른 화면으로 바뀌면 × 상태를 해제 — A 에서 × → B → 다시 A 로 와도 칩이 복원되게.
  // effect 대신 렌더 중 조정("prop 변화 시 state 조정" 패턴)이라 칩이 한 프레임 깜빡이지 않는다.
  const [prevIdentity, setPrevIdentity] = useState<string | null>(screenIdentity);
  if (prevIdentity !== screenIdentity) {
    setPrevIdentity(screenIdentity);
    setSuppressedIdentity(null);
  }
  const contextActive = screenContext != null && suppressedIdentity !== screenIdentity;

  // WP-139: 추천 켜짐 — 설정 응답이 true 일 때만(로딩 중·실패 포함 그 밖에는 숨김). 끈 사용자에게 한 번도 보이지 않게(스펙 §10.6).
  // 빈 대화 추천과 후속 질문이 같이 쓴다. 설정은 5분 캐시라 두 번째 열기부터는 바로 보인다.
  // WP-55: 메모리 결과 줄 되돌리기 — 줄마다 훅(뮤테이션 관찰자·navigate)을 두지 않고 패널이 하나를 공유한다. 진행 중 표시는 줄마다 따로.
  const memoryUndo = useUndoAiMemory();
  // WP-55: 메모리 결과 줄 1개 — 답변 흐름 안(memories 블록)과 답 아래 폴백이 같이 쓴다. mi 는 memoryBlocks 원본 순번(되돌리기 blockIndex).
  const renderMemoryLine = (t: MessageTurn, b: MemoryBlock, mi: number) => (
    <MemoryResultLine
      key={`${mi}-${b.memoryId}`}
      block={b}
      // 되돌리기는 저장된 메시지 id 가 있어야 한다(답변 중엔 없다 — 회색·클릭 불가).
      messageId={t.messageId}
      blockIndex={mi}
      onUndo={memoryUndo.undo}
      pending={memoryUndo.isUndoing(t.messageId, mi)}
    />
  );
  const aiPrefs = useAiPreferences();
  const suggestionsOn = aiPrefs.data?.suggestionsEnabled === true;
  // 빈 새 대화(세션 없음·턴 없음)에만 — 기존 대화를 고르면 currentSessionId 가 먼저 정해져 이력 로딩 중에도 거짓이다.
  const showStarters = suggestionsOn && turns.length === 0 && currentSessionId == null;
  const starters = useStarterSuggestions({ ctx: contextActive ? screenContext : null, visible: showStarters });

  // WP-234: 첨부 초안 — 개수 상한(메시지 10·세션 30)·이미지 축소·25MB·로컬 미리보기는 훅이 맡는다.
  const sessionAttachmentCount = useMemo(() => countSessionAttachments(turns), [turns]);
  // WP-279: 열린 첨부 키(home:{fileId}) → 그 파일이 든 사용자 턴의 묶음. 앞으로가기·패널 전환 뒤에도 키만으로 다시 연다.
  // 답변 스트리밍은 토큰마다 turns 를 바꾸지만 첨부 구성은 그대로다 — 첨부 fileId 서명이 같으면 같은 원본·resolve 를 유지해
  // 뷰어가 열린 동안 토큰마다 턴을 다시 훑고 묶음을 새로 만들지 않게 한다.
  const attachmentSig = turns.map((t) => ('attachments' in t ? (t.attachments?.map((a) => a.fileId).join(',') ?? '') : '')).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- attachmentSig 가 turns 의 첨부 구성 서명
  const attachmentTurns = useMemo(() => turns.filter((t) => 'attachments' in t && t.attachments?.length), [attachmentSig]);
  const resolveHomeAttachment = useCallback(
    (key: string) => findHomeChatBundle(key, currentSessionId, attachmentTurns),
    [currentSessionId, attachmentTurns],
  );
  const attach = useHomeChatAttachments({ sessionAttachmentCount, resetNonce: attachmentResetNonce });
  // 입력창 영역 파일 드롭 → 사전 업로드(WP-235 부품 재사용).
  const { isDragging, dropProps } = useComposerFileDrop((files) => void attach.addFiles(files));
  // WP-674: 서버 상한(HomeChatRequest.QUERY_MAX)과 같은 기준 — 앞뒤 공백을 뺀 길이. 넘으면 카운터를 빨갛게 보이고 전송을 막는다
  // (maxLength 로 자르면 붙여 넣은 글 뒤가 말없이 잘린다 — 팀 채팅 입력창 WP-513 과 같은 방식).
  const queryLength = input.trim().length;
  const overLimit = queryLength > HOME_CHAT_QUERY_MAX;
  // 보낼 수 있는지 — 글이나 첨부가 있어야 하고, 업로드 중이거나 상한을 넘으면 막는다(늦게 끝난 파일이 빠진 채 나가지 않게).
  const canSend = (queryLength > 0 || attach.pending.length > 0) && !attach.uploading && !overLimit;

  // 입력창 위 안내 — 다른 창에서 답변 중(WP-266)이 상한(WP-190)보다 우선. 보내기 버튼의 aria-describedby 도 같은 안내를 가리킨다.
  const notice = busyElsewhere
    ? {
      id: BUSY_NOTICE_ID,
      testId: 'chat-busy-elsewhere',
      text: `${isMobile ? '다른 창에서 답변 중입니다.' : '이 대화는 다른 창에서 답변 중입니다.'} 끝나면 보낼 수 있습니다.`,
    }
    : atLimit
      ? { id: LIMIT_NOTICE_ID, testId: 'chat-limit-notice', text: `다른 대화 ${limit}개가 답변 중입니다. 하나가 끝나면 보낼 수 있습니다.` }
      : null;

  // 전송 공통 가드 — Enter 는 버튼 disabled 를 거치지 않으므로 같은 판정을 여기서도 한다. WP-190: 상한·응답 전 ■ 대기면 전송만 막는다.
  const sendOpen = () => !pending && !sendBlocked;
  // 이번 전송에 실을 화면 참고 — 1회 제외는 이번 전송으로 소진하고 다음 전송부터 다시 포함한다.
  const takeScreenContext = () => {
    setSuppressedIdentity(null);
    // 넘겨받은 도움말은 첫 전송에만 싣는다 — 이 전송 뒤에는 버린다.
    setCarriedHelp(null);
    return contextActive ? screenContext : undefined;
  };

  // WP-379: 지금 화면 앱 — 화면 참고 칩 × 와 무관하게 보낸다(화면 내용이 아니라 내 선호 범위 선택용).
  const currentApp = () => screenContext?.app ?? null;
  // WP-386: 지금 화면 공간 — app 과 같이 화면 참고 칩 × 와 무관하게 보낸다(내용이 아니라 공용 메모리 공간 선택용, 서버가 권한을 확인한다).
  const currentSpace = () => spaceOfScreenContext(screenContext);

  // WP-414: 「AI 에게 묻기」가 맡긴 문구를 입력창에 채운다 — '새 대화' 초기화 effect 뒤에 선언해야 마운트 때 nonce>0 이어도
  // 비우기가 채우기를 덮지 않는다. 마운트 전에 맡긴 값(닫힌 패널을 연 경우)과 열린 채 새로 맡긴 값 모두 seed 변화로 반영되고,
  // 쓰던 초안이 있으면 덮지 않는다(값은 항상 소비해 다음 열기·재마운트에 남지 않게).
  // WP-1511: seed.help 는 carriedHelp 로 넘겨받는다. seed.send 면 글이 있고 보낼 수 있을 때 추천 행(sendSuggestion)처럼 바로 보내되 출처는 TYPED(WP-3249)로 보내며
  // 초안·첨부는 건드리지 않는다. 답변 중·상한으로 막혀 있으면 보내지 않고 입력창에 채우기만 한다.
  // 한 번만 처리 — StrictMode(개발)는 마운트 때 effect 를 두 번 돌리는데 consumePromptSeed 의 상태 반영 전이라 같은 씨앗이 두 번 보인다.
  // 처리한 씨앗 객체를 기억해 같은 객체는 보내기·채우기를 되풀이하지 않는다(askWithPrompt 마다 새 객체라 같은 문구를 다시 물어도 처리된다).
  const handledSeed = useRef<unknown>(null);
  useEffect(() => {
    if (!promptSeed || handledSeed.current === promptSeed) return;
    handledSeed.current = promptSeed;
    const help = promptSeed.help ?? null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 위 '새 대화' 초기화 effect 뒤에 채워야 해 렌더 중 조정으로 못 옮긴다.
    if (help) setCarriedHelp({ help, identity: pageIdentity, helpOpenAtHandover: !isMobile && helpOpen });
    consumePromptSeed();
    const text = promptSeed.text.trim();
    if (promptSeed.send && text && sendOpen()) {
      // 이번 전송에는 방금 받은 도움말을 직접 얹는다(상태 반영 전이라 screenContext 에 아직 없다). 한 번 보내면 버린다.
      setCarriedHelp(null);
      setSuppressedIdentity(null);
      // 사용자가 칩 ×로 화면 참고를 뺐으면 도움말도 보내지 않는다 — 칩이 화면 참고의 유일한 동의 창구다.
      // 단, 화면 참고가 아예 없어서(휴대폰은 도움말 시트가 층을 비운 뒤 AI 가 열리고, 설정·관리자 같은 화면은 등록 자체가 없다)
      // contextActive 가 false 인 것은 × 가 아니므로 제외하지 않는다 — 넘겨받은 도움말을 그대로 싣는다.
      const userExcluded = screenContext != null && suppressedIdentity === screenIdentity;
      const ctx = userExcluded ? undefined : withCarriedHelp(storeContext, help);
      void onSubmit(text, ctx ?? undefined, undefined, currentApp(), currentSpace(), 'TYPED'); // WP-3249: 사용자가 친 글(도움말 검색어)
      return;
    }
    setInput((prev) => applyPromptSeed(prev, promptSeed.text));
    setCaretNonce((n) => n + 1);
    // 의존 배열에 seed 만 둔다 — 보낼 수 있는지·화면 참고·onSubmit 은 seed 가 보인 그 렌더의 값을 읽어야 하고,
    // 이들이 바뀔 때마다 다시 돌면 안 된다(처리한 씨앗은 handledSeed 가 막지만 새 씨앗만 반응하게 둔다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptSeed]);

  /** 입력창 전송 — 초안 글·첨부를 보내고, 거절되면 초안으로 돌려놓는다. */
  const submit = () => {
    if (!sendOpen() || !canSend) return;
    const query = input.trim();
    const ctx = takeScreenContext();
    const attachments = attach.snapshot();
    setInput('');
    void onSubmit(query, ctx, attachments, currentApp(), currentSpace()).then((accepted) => {
      // 서버가 받아들였을 때만 보낸 파일을 초안에서 뺀다(WP-234) — 거절(400)이면 칩을 남겨 사유 토스트를 보고 고칠 수 있게.
      if (accepted) {
        attach.commitSent(attachments);
        return;
      }
      // 거절(400·409·429 등) — 턴에 넘겼던 미리보기를 초안으로 돌려받는다(시트가 닫혀 초안이 없으면 해제).
      attach.releaseRejected(attachments);
      // 지운 질문도 되돌린다 — 칩과 함께 그대로 다시 보낼 수 있게. 그 사이 새로 쓴 글은 덮지 않는다(비어 있을 때만, WP-190·WP-234).
      setInput((prev) => prev || query);
    });
  };
  /** WP-139: 추천·후속 질문 행 — 문구 그대로 보낸다. 입력창 초안·첨부 초안은 건드리지 않아 거절돼도 초안을 덮지 않는다. */
  const sendSuggestion = (query: string) => {
    if (!sendOpen()) return;
    void onSubmit(query, takeScreenContext(), undefined, currentApp(), currentSpace(), 'SUGGESTION'); // WP-3249: AI 가 쓴 글
  };

  return (
    <div data-testid="chat-panel" className="flex h-full min-h-0 flex-col">
      {/* 대화 삭제 확인 — pendingDeleteId 설정 시 열림. */}
      <DeleteSessionDialog
        sessionId={pendingDeleteId}
        onConfirm={(id) => {
          onDeleteSession(id);
          setPendingDeleteId(null);
        }}
        onCancel={() => setPendingDeleteId(null)}
        isGenerating={isGenerating}
      />

      {/* 헤더 — 좌: 대화 선택 드롭다운 / 우: ＋새 대화.
          긴 제목은 말줄임으로 줄고 「새 대화」는 한 줄을 지킨다(WP-261) — 트리거 min-w-0 로 줄어들 수 있게 하고 버튼은 shrink-0·nowrap. */}
      {showSessionSwitcher && (
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
          <DropdownMenu open={sessionMenuOpen} onOpenChange={setSessionMenuOpen}>
            <DropdownMenuTrigger
              className="relative flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-sm font-medium hover:bg-muted"
              data-testid="chat-session-switcher"
              aria-label={sessionListLabel(current?.title ?? '대화 선택', otherActivity)}
            >
              <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="max-w-[16rem] min-w-0 truncate" data-testid="chat-session-title">
                {current?.title ?? '대화 선택'}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
              {/* WP-190: 다른 대화가 답변 중이거나 새 답변이 있으면 우상단 점(AiSparkle 완료 점과 같은 모양). */}
              {otherActivity !== 'idle' && (
                <AiStatusDot data-testid="chat-session-switcher-dot" className="right-0.5 top-0.5" />
              )}
            </DropdownMenuTrigger>
            {/* WP-54: body 포털이라 DOM 상 패널 밖이지만, React 이벤트가 패널 루트로 전파돼 AI 표면으로 판별된다
                (aiPanelSurface.markAiPanelEvent) — 열린 엔티티 다이얼로그가 닫히지 않음. 패널 트리 밖에서 렌더하면 안 된다. */}
            <DropdownMenuContent align="start" className="z-[80] w-72">
              <AISessionItems
                sessions={sessions}
                currentSessionId={currentSessionId}
                statusOf={sessionStatus}
                onSelect={(id) => {
                  onSelectSession(id);
                  setSessionMenuOpen(false); // 선택 후 드롭다운 닫기(#451)
                }}
                onDelete={setPendingDeleteId}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            data-testid="chat-new-session"
            onClick={onNewSession}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Plus className="h-4 w-4" /> 새 대화
          </button>
        </div>
      )}

      {/* WP-279: 사용자 턴 첨부 썸네일·카드 → 통합 뷰어. 대화 내용 분기(빈 대화·턴 목록) 바깥에 둬 새 대화·대화 전환에도 호스트가 남아
          열린 뷰어를 정상 닫기로 되돌린다(resetKey). 사이드·전체화면·모바일 시트가 같은 키를 읽어도 등록부가 하나만 그리게 한다. */}
      <ChatAttachmentViewerHost
        historyKey={HOME_CHAT_PREVIEW_KEY}
        resolve={resolveHomeAttachment}
        // 세션이 있는데 턴이 아직 없으면 이력을 읽는 중 — "못 그림"으로 판단해 열림 표식을 지우지 않는다.
        ready={!(currentSessionId && turns.length === 0)}
        resetKey={currentSessionId}
        aboveAiSheet
      >
        <div ref={scrollRef} data-testid="chat-scroll" className="flex-1 overflow-auto p-3">
          {turns.length === 0 ? (
            // safe center — 영역이 안내보다 낮아지면(키보드가 열린 모바일 시트 등) 가운데 정렬이 위쪽을 스크롤로도 못 보는 곳으로
            // 밀어내지 않고 위에서부터 놓는다. WP-398: 넘치면 이 안내 영역이 스스로 스크롤한다 — 바깥 대화 영역은 바닥 고정(useStickToBottom)이라
            // 키보드로 낮아지면 바닥으로 끌려가 추천 머리말·첫 행이 위로 숨었다. 그래서 빈 대화 분기에선 이 h-full 영역이 바깥의 유일한 자식이어야
            // 한다(형제·여백을 더하면 바깥이 다시 넘쳐 바닥 고정이 돌아온다). 키보드가 열린 동안엔 안내 글을 접어 추천이 맨 위에 보이게 한다.
            <div data-testid="ai-chat-empty-state" className="flex h-full flex-col items-center justify-center-safe gap-2 overflow-y-auto text-center">
              <div className={cn('flex flex-col items-center gap-2', showStarters && '[:root[data-keyboard-open]_&]:hidden')}>
                <AiIcon className="h-9 w-9 shrink-0 text-muted-foreground/60" />
                <p className="text-base font-medium text-foreground">AI 어시스턴트에게 물어보세요</p>
                <p className="text-sm text-muted-foreground">무엇이든 질문해 보세요</p>
              </div>
              {/* WP-398: 빈 새 대화 추천 — 안내 바로 아래, 답 뒤 후속 질문과 같은 모양. 안내와 한 덩어리로 가운데, 행은 왼쪽 정렬.
                  전송이 막히면 비활성. 꺼짐이면 목록 자체가 없다(스펙 §10.6). */}
              {showStarters && (
                <SuggestionList
                  heading={starters.heading}
                  items={starters.items}
                  holdProps={starters.holdProps}
                  disabled={pending || sendBlocked}
                  onPick={sendSuggestion}
                  testId="starter-suggestions"
                  itemTestId="starter-suggestion"
                  className="mt-4 w-full text-left [:root[data-keyboard-open]_&]:mt-0"
                />
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {turns.map((t, i) => (
                <Fragment key={i}>
                  {/* #843: 확인카드 처리 결과 — 말풍선이 아닌 시스템 기록. */}
                  {t.role === 'action' ? (
                    <li data-testid="chat-turn" className="flex">
                      <ActionResultLine outcome={t.outcome} content={t.content} />
                    </li>
                  ) :
                  // 빈 어시스턴트 턴은 아직 첫 토큰을 받지 않은 상태 — 3-dot 이 대신 렌더되므로 skip.
                  // 단, 위젯이 있으면(show_* 단독 응답) content 가 비어도 위젯을 렌더해야 하므로 skip 안 함(#431).
                  t.role === 'assistant' && t.content === '' && !t.widgets?.length && !t.contentBlocks?.length && !visibleSteps(t.steps ?? []).length ? null : (
                  <li
                    data-testid="chat-turn"
                    className={cn('flex', t.role === 'assistant' ? 'justify-start' : 'justify-end')}
                  >
                    {t.role === 'assistant' ? (
                      t.contentBlocks?.length ? (
                        // #463: 라이브 인터리브 — 블록 도착순으로 text↔widget↔도구 그룹(WP-157) 렌더.
                        // min-w-0: 가로 flex 아이템 기본 min-width:auto 가 max-w-[92%] 를 이겨, 긴 도구 설명 줄 폭만큼
                        // 넓어져 대화 영역에 가로 스크롤이 생기던 결함(WP-1050 — 일반 답변 분기의 #202 와 같은 원인).
                        <div className="flex w-full min-w-0 max-w-[92%] flex-col gap-2" data-testid="chat-widgets">
                          {t.contentBlocks.map((b, bi, blocks) => {
                            if (b.kind === 'tools') {
                              // WP-157: 도구 그룹 = steps[stepStart ~ 다음 tools 블록의 stepStart). result 이벤트는 steps 만
                              // 갱신하므로 상태 전이(실행 중→✓)가 그대로 반영된다. 표시할 단계가 없으면 ToolStepList 가 null.
                              const [from, to] = sliceRange(blocks, bi);
                              const steps = t.steps ?? [];
                              return (
                                // max-w-full: self-start 상자는 내용 폭에 맞춰 커지므로 래퍼 폭으로 막아야 설명이 … 로 잘린다(WP-1050).
                                <div key={bi} className="max-w-full self-start" data-testid="chat-block-tools">
                                  <ToolStepList
                                    steps={steps.slice(from, to)}
                                    // 메모리 결과 줄로 끊겨 이어지는 그룹은 앞 그룹의 위임 아래로 들여 쓴다(텍스트로 끊긴 그룹은 기존대로).
                                    inDelegation={blocks[bi - 1]?.kind === 'memories' && steps.slice(0, from).some((s) => s.kind === 'delegation')}
                                  />
                                </div>
                              );
                            }
                            if (b.kind === 'text') {
                              // 이 텍스트 블록의 범위 = textStart ~ 다음 text 블록의 textStart(없으면 끝까지).
                              // 위젯·도구 블록은 오프셋 공간이 달라 범위 계산에서 제외 → 사이 텍스트도 정확 분리.
                              const [from, to] = sliceRange(blocks, bi);
                              const text = t.content.slice(from, to);
                              if (!text.trim()) return null;
                              return (
                                <div key={bi} className="self-start rounded-2xl bg-muted px-3 py-1.5 text-foreground" data-testid="chat-block">
                                  <MarkdownMessage internalLinks onPageLink={onPageLink} helpAnswer={helpAnswer}>{text}</MarkdownMessage>
                                </div>
                              );
                            }
                            if (b.kind === 'memories') {
                              // 메모리 결과 줄 — 도착한 자리에 그린다. 순번(mi)은 memoryBlocks 원본 순번(되돌리기 blockIndex).
                              const [from, to] = sliceRange(blocks, bi);
                              const lines = (t.memoryBlocks ?? []).slice(from, to);
                              if (!lines.some(isRenderableMemoryBlock)) return null;
                              return (
                                <div key={bi} className="flex flex-col gap-1 pointer-coarse:gap-4" data-testid="chat-memory-results">
                                  {lines.map((m, j) => renderMemoryLine(t, m, from + j))}
                                </div>
                              );
                            }
                            const Widget = getChatWidget(b.widget.type);
                            if (!Widget) return null;
                            return (
                              <div key={bi} data-testid="chat-block">
                                <Suspense fallback={<Skeleton className="h-24 w-full" />}>
                                  <Widget params={b.widget.params} />
                                </Suspense>
                              </div>
                            );
                          })}
                        </div>
                      ) : t.widgets?.length ? (
                        // #431: 히스토리/위젯-only 폴백(기존 2-섹션). contentBlocks 없을 때 사용. min-w-0 은 위 분기와 같은 이유(WP-1050).
                        <div className="flex w-full min-w-0 max-w-[92%] flex-col gap-2" data-testid="chat-widgets">
                          {/* 도구 호출 단계 인라인 표시 — 위젯 위에 렌더. 표시 가능 step 이 있을 때만. */}
                          {t.steps && visibleSteps(t.steps).length > 0 && <ToolStepList steps={t.steps} />}
                          {t.content && (
                            <div className="self-start rounded-2xl bg-muted px-3 py-1.5 text-foreground">
                              <MarkdownMessage internalLinks onPageLink={onPageLink} helpAnswer={helpAnswer}>{t.content}</MarkdownMessage>
                            </div>
                          )}
                          {t.widgets.map((w, wi) => {
                            const Widget = getChatWidget(w.type);
                            if (!Widget) return null; // 미등록 위젯 타입은 skip.
                            return (
                              <Suspense key={wi} fallback={<Skeleton className="h-24 w-full" />}>
                                <Widget params={w.params} />
                              </Suspense>
                            );
                          })}
                        </div>
                      ) : (
                        // #356: AI 응답은 마크다운 렌더(## ** 표 등 원시 기호 노출 방지).
                        // AI 답변 블록 — AiLabel(✨ AI)로 AI 생성임을 명시(패널 자체가 AI 맥락이라 아우라 컨테이너는 생략).
                        // 폭 제약(max-w-[80%])·min-w-0 은 래퍼가 담당 — flex 아이템 기본 min-width:auto 로 무공백 긴 토큰이
                        // 80% 를 넘겨 가로 오버플로하던 회귀(#202) 방지. 내부 말풍선은 래퍼 폭을 채운다.
                        <div className="flex min-w-0 max-w-[80%] flex-col gap-0.5">
                          <AiLabel>AI</AiLabel>
                          <div className="min-w-0 rounded-2xl bg-muted px-3 py-1.5 text-foreground">
                            {/* 도구 호출 단계 인라인 표시 — 본문 위에 렌더. 표시 가능 step 이 있을 때만. */}
                            {t.steps && visibleSteps(t.steps).length > 0 && <ToolStepList steps={t.steps} />}
                            <MarkdownMessage internalLinks onPageLink={onPageLink} helpAnswer={helpAnswer}>{t.content}</MarkdownMessage>
                          </div>
                        </div>
                      )
                    ) : t.attachments?.length ? (
                      // WP-234: 첨부가 있는 사용자 턴 — 시안 5 대로 본문 말풍선을 위에, 첨부(썸네일·문서 카드)를 그 아래에 오른쪽 정렬로 쌓는다.
                      // 첨부만 보낸 턴은 본문 말풍선 없이 첨부만. 폭 제약은 래퍼가(min-w-0 로 긴 파일명도 넘치지 않게).
                      <div className="flex min-w-0 max-w-[80%] flex-col items-end gap-1" data-testid="chat-turn-attachments">
                        {t.content && (
                          <span className={cn('max-w-full', USER_BUBBLE)} data-testid="chat-user-bubble">
                            {t.content}
                          </span>
                        )}
                        <MessageAttachmentList
                          attachments={t.attachments}
                          className="max-w-full items-end"
                          // 새 대화 첫 메시지는 응답이 끝나 세션이 정해지기 전까지 원본 경로가 없어 열지 않는다(썸네일은 로컬 미리보기로 보임).
                          // 메인 AI 채팅은 드라이브 링크를 받지 않아 driveLinks 를 넘기지 않는다.
                          bundle={currentSessionId && t.attachments ? () => homeChatBundle(currentSessionId, t.attachments!) : undefined}
                          renderImage={(a, onOpen) => <HomeMessageImage sessionId={currentSessionId} attachment={a} onOpen={onOpen} />}
                        />
                      </div>
                    ) : (
                      <span className={cn('max-w-[80%]', USER_BUBBLE)} data-testid="chat-user-bubble">
                        {t.content}
                      </span>
                    )}
                  </li>
                  )}
                  {/* WP-190: 정지·오류로 끝난 답변 — 본문 아래 작은 muted 글씨. 라이브 정지·복원(STOPPED/FAILED) 공통. */}
                  {t.role === 'assistant' && t.interrupted && (
                    <li data-testid="chat-interrupted" className="-mt-1 pl-1 text-xs text-muted-foreground">
                      {INTERRUPTED_LABEL[t.interrupted]}
                    </li>
                  )}
                  {/* WP-55: 메모리 결과 줄(시안 A) — 답변 말풍선들 아래·후속 질문 위. 줄마다 따로 되돌린다. 첫 토큰 전(3-dot 중)엔 미룬다.
                      터치 기기는 줄 간격을 넓힌다 — 되돌리기의 위아래 터치 확장(8px)이 이웃 줄과 겹치지 않게(겹치면 뒤 형제가 이긴다).
                      바로 아래 후속 질문은 누를 수 없는 머리말로 시작해(WP-398) 따로 여백을 두지 않는다. */}
                  {/* WP-386: 그릴 수 있는 줄이 하나도 없으면(깨진 공용 줄뿐) 빈 래퍼(여백)도 내지 않는다. 줄 순번(mi)은 걸러내지 않은 원본 그대로. */}
                  {/* WP-581: 답변 흐름 안(memories 블록)에 그린 줄은 빼고, 앞에 블록이 없던 줄(답보다 먼저 기억)·자리를 모르는 구 이력만 여기 모은다. */}
                  {t.role === 'assistant' && memoryLinesBelow(t).some(isRenderableMemoryBlock) && !(i === turns.length - 1 && pending && t.content === '') ? (
                    <li data-testid="chat-memory-results" className="flex flex-col gap-1 pointer-coarse:gap-4">
                      {memoryLinesBelow(t).map((b, mi) => renderMemoryLine(t, b, mi))}
                    </li>
                  ) : null}
                  {/* WP-3188: 웹 출처 — 웹 검색 단계의 결과 URL 목록. 메모리 결과 줄 다음·후속 질문 위. 메모리 줄과 같은 조건 — 마지막 턴의 첫 토큰 전(3-dot 중)엔 미루고, 그 뒤엔 답이 스트리밍되는 중에도 보인다. */}
                  {t.role === 'assistant' && !(i === turns.length - 1 && pending && t.content === '') ? <TurnWebSources turn={t} /> : null}
                  {/* WP-139: 후속 질문 — 마지막 턴이고 답변 중·확인 카드가 아니며 추천을 끄지 않았을 때만. 새 질문을 보내면 마지막 턴이 아니게 되어 사라진다.
                      WP-398: 빈 대화 추천과 같은 머리말 + 행 목록. */}
                  {i === turns.length - 1 && t.role === 'assistant' && !pending && pendingActions.length === 0 && suggestionsOn && t.followups?.length ? (
                    <li>
                      <SuggestionList
                        heading="이어서 물어보기"
                        items={t.followups}
                        disabled={sendBlocked}
                        onPick={sendSuggestion}
                        testId="chat-followups"
                        itemTestId="chat-followup"
                      />
                    </li>
                  ) : null}
                </Fragment>
              ))}
              {/* #351: 일괄 확인 카드 — 항목별 승인/거부.
                  #843: 항목은 제자리에서 상태만 바뀐다 — 전송 중(스피너·잠금) / 실패(사유 인라인 + AI에게 수정 요청·닫기).
                  성공한 항목은 사라지고 결과는 위 대화 이력에 결과 줄로 남는다. 좁은 패널(≈380px)에서 긴 요약·사유와 버튼이
                  부딪치지 않도록 항목 내부를 세로로 쌓는다. */}
              {pendingActions.length > 0 && (
                <li className="flex justify-start" data-testid="pending-action-card">
                  <div className="max-w-[85%] rounded-2xl border bg-card p-3 text-sm">
                    <p className="font-medium text-foreground">확인이 필요합니다</p>
                    <ul className="mt-2 space-y-3">
                      {pendingActions.map((card) => (
                        <li
                          key={card.id}
                          className="flex flex-col gap-1.5"
                          data-testid="pending-action-item"
                          data-phase={card.phase}
                          aria-busy={card.phase === 'submitting'}
                        >
                          {/* WP-3618: 요약은 \n 으로 요약·참석자·충돌을 나눠 온다 — pre-line 으로 줄만 살리고 이어진 공백은 합친다. */}
                          <span className="min-w-0 whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{card.summary}</span>
                          {card.phase === 'failed' && (
                            // 인라인 에러(디자인시스템 06 §C-1 은 text-sm — 카드 밀도상 text-xs 로 한 단계 낮춤).
                            <p
                              role="alert"
                              className="flex items-start gap-1 text-xs text-destructive [overflow-wrap:anywhere]"
                              data-testid="pending-action-error"
                            >
                              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                              <span className="min-w-0">{card.error}</span>
                            </p>
                          )}
                          {/* 버튼 한 쌍 — 실패 카드는 같은 파라미터 재시도(반드시 재실패) 대신 AI 수정 요청·닫기로 바뀐다.
                              패널 전체가 AI 대화 영역이라 AI 마커(Sparkles)는 중첩하지 않는다. */}
                          <span className="flex flex-wrap justify-end gap-1">
                            <Button
                              size="sm"
                              className={AI_SOLID_BUTTON}
                              disabled={cardsBusy || (card.phase === 'failed' && pending)}
                              onClick={() =>
                                card.phase === 'failed' ? onRequestProposalFix(card) : onConfirmActionItem(card)
                              }
                            >
                              {card.phase === 'submitting' && <Loader2 className="animate-spin" />}
                              {card.phase === 'failed' ? 'AI에게 수정 요청' : '승인'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={cardsBusy}
                              onClick={() => onDismissActionItem(card)}
                            >
                              {card.phase === 'failed' ? '닫기' : '거부'}
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                    {pendingCount > 1 && (
                      <Button
                        size="sm"
                        className={cn('mt-3', AI_SOLID_BUTTON)}
                        disabled={cardsBusy}
                        onClick={onConfirmAllActionItems}
                        data-testid="pending-action-approve-all"
                      >
                        모두 승인
                      </Button>
                    )}
                  </div>
                </li>
              )}
              {/* WP-265: 생성 도중 연결이 다시 이어졌다 — 받은 부분은 그대로 두고, 끝나면 서버에 저장된 전체 답변으로 바뀐다. */}
              {pending && reconnected && turns[turns.length - 1]?.content !== '' && (
                <li
                  data-testid="chat-reconnected"
                  role="status"
                  className="-mt-1 flex items-center gap-1.5 pl-1 text-xs text-muted-foreground"
                >
                  <Loader2 aria-hidden className="size-3 animate-spin" />
                  <span className="min-w-0">연결이 다시 이어졌습니다 · 답변이 끝나면 전체를 불러옵니다</span>
                </li>
              )}
              {/* 3-dot 로딩 — pending 이고 아직 첫 토큰이 오지 않은 경우에만 표시.
                  첫 토큰 도착 후엔 assistant 말풍선 자체가 점진적으로 채워지므로 중복 표시 방지(#332). */}
              {pending && turns[turns.length - 1]?.content === '' && (
                <li className="flex justify-start" data-testid="chat-pending">
                  {/* 응답 작성 중 — assistant 말풍선과 동일한 정렬·형태(좌측·bg-muted·rounded-2xl)에
                      타이핑 dot 모션을 둬, 완료된 짧은 메시지가 아니라 '진행 중' 상태로 읽히게 한다(#207). */}
                  <span
                    className="flex items-center gap-1 rounded-2xl bg-muted px-3 py-2.5"
                    role="status"
                    aria-label="AI가 응답을 작성 중입니다"
                  >
                    <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.3s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.15s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" />
                  </span>
                </li>
              )}
            </ul>
          )}
        </div>
      </ChatAttachmentViewerHost>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        // WP-234: 입력창 영역 전체가 파일 드롭 영역 — 오버레이 기준점이 되도록 relative.
        className="relative border-t p-2"
        data-testid="ai-composer"
        {...dropProps}
      >
        {isDragging && <ComposerDropOverlay />}
        {/* WP-190·266: 상한·다른 창 답변 중이면 미리 알린다 — 입력은 가능, 전송만 막힌다(sendBlocked). */}
        {/* 라이브 리전은 항상 마운트해 둬야 상한 안내가 나타날 때 스크린리더가 읽는다(조건부 마운트는 낭독 누락). */}
        <div role="status" aria-live="polite">
          {notice && (
            <div
              id={notice.id}
              data-testid={notice.testId}
              className="mb-2 flex items-start gap-1.5 rounded-md bg-ai-accent-subtle px-2.5 py-1.5 text-xs text-foreground"
            >
              <AiIcon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ai-accent" />
              <span className="min-w-0 flex-1">{notice.text}</span>
              {notice.id === LIMIT_NOTICE_ID && showSessions && (
                <button
                  type="button"
                  onClick={showSessions}
                  // ::after 로 터치 영역만 44px 이상으로 확장 — 레이아웃 높이는 그대로.
                  className="relative shrink-0 rounded-sm font-medium after:absolute after:-inset-x-1.5 after:-inset-y-3.5 after:content-[''] text-ai-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  대화 목록 보기
                </button>
              )}
            </div>
          )}
        </div>
        {/* WP-54: 현재 화면 컨텍스트 칩 — 포함/제외(이번 1회) 상태 + 되돌리기. 상세는 ScreenContextChip. */}
        <ScreenContextChip
          context={screenContext}
          excluded={!contextActive}
          onExclude={() => {
            setSuppressedIdentity(screenIdentity);
            // 칩이 제외 상태로 바뀌며 × 가 사라지므로 키보드 포커스를 입력창으로 옮긴다(10-accessibility).
            inputRef.current?.focus();
          }}
          onRestore={() => {
            setSuppressedIdentity(null);
            inputRef.current?.focus();
          }}
        />
        {/* WP-234: 첨부 대기 칩(＋ 업로드 중 진행 칩) — 드라이브 링크는 받지 않으므로 드라이브 칩 props 는 넘기지 않는다. */}
        <ComposerAttachmentChips
          testIdPrefix="ai-composer"
          pending={attach.pending}
          uploadingNames={attach.uploadingNames}
          onRemoveFile={attach.removeFile}
        />
        <div className="flex items-end gap-2">
          {/* WP-234: ＋ 첨부 — 드라이브 제외(드라이브 props 를 넘기지 않으면 「드라이브에서 링크」가 없다).
              메뉴·바텀시트(딤 포함)가 AI 시트(z-[60]) 뒤로 숨지 않게 세션 스위처와 같은 z-[80] 층. */}
          <ComposerAttachMenu
            testIdPrefix="ai-composer"
            aboveAiSheet
            onFiles={(files) => void attach.addFiles(files)}
          />
          {/* 여러 줄 입력 — Enter 전송, Shift+Enter 줄바꿈(isSubmitEnter, RichInput 과 공용 규칙). */}
          <Textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (isSubmitEnter(e.nativeEvent)) {
                e.preventDefault();
                submit();
              }
            }}
            // WP-234: 클립보드 파일(스크린샷 등)은 본문 대신 첨부로. 텍스트가 함께 있으면 텍스트 붙여넣기(filesFromPaste).
            onPaste={(e) => {
              const files = filesFromPaste(e.clipboardData);
              if (files.length === 0) return;
              e.preventDefault();
              void attach.addFiles(files);
            }}
            // 모바일엔 하드웨어 키보드 단축키(⌘K)가 없으므로 힌트를 뺀다(U2-3).
            placeholder={isMobile ? 'AI에게 요청…' : `AI에게 요청…  (${aiShortcutLabel()})`}
            // 모바일: 기본 3px 링을 1px 보라 링으로 바꾼다 — 테두리와 함께 얇은 단일 링(U2-3), 색은 AI 보라 토큰(ai-accent, U3-R4). 데스크톱은 기본 링.
            className={cn(
              'field-sizing-content max-h-40 min-h-9 resize-none py-1.5',
              isMobile && 'min-h-10 rounded-2xl focus-visible:border-ai-accent focus-visible:ring-1 focus-visible:ring-ai-accent',
            )}
            data-testid="chat-input"
          />
          {/* #335: 스트리밍 중에는 '보내기'를 '중단' 버튼으로 전환 — 클릭 시 진행 중 응답을 멈춘다.
              세 버튼 모두 keepFocusProps — 탭이 입력창을 blur 해 iOS 키보드가 내려가지 않게(WP-224). */}
          {pending ? (
            <Button
              type="button"
              variant="outline"
              onClick={onStop}
              {...keepFocusProps}
              aria-label="응답 중단"
              data-testid="chat-stop"
            >
              <Square className="h-4 w-4 fill-current" /> 중단
            </Button>
          ) : isMobile ? (
            // 모바일: 40px 원형 아이콘 버튼(메신저 관례) — 접근 이름은 데스크톱과 같은 '보내기'.
            <Button
              type="submit"
              size="icon"
              {...keepFocusProps}
              aria-label="보내기"
              disabled={!canSend || sendBlocked}
              aria-describedby={notice?.id}
              data-testid="chat-send"
              className={cn('h-10 w-10 shrink-0 rounded-full', AI_SOLID_BUTTON)}
            >
              <ArrowUp className="h-5 w-5" />
            </Button>
          ) : (
            <Button
              type="submit"
              {...keepFocusProps}
              disabled={!canSend || sendBlocked}
              aria-describedby={notice?.id}
              className={AI_SOLID_BUTTON}
              data-testid="chat-send"
            >
              {attach.uploading ? '업로드 중…' : '보내기'}
            </Button>
          )}
        </div>
        {/* WP-674: 상한 80% 를 넘으면 글자 수를 보인다 — 평소엔 입력창 높이를 늘리지 않는다. */}
        {queryLength > HOME_CHAT_QUERY_MAX * 0.8 && (
          <p
            className={cn(
              'mt-1 text-right text-xs tabular-nums',
              overLimit ? 'font-medium text-destructive' : 'text-muted-foreground',
            )}
            data-testid="chat-char-count"
          >
            {queryLength} / {HOME_CHAT_QUERY_MAX}
          </p>
        )}
      </form>
    </div>
  );
}
