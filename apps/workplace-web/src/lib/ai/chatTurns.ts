// 챗 transcript 순수 변환(WP-190) — 라이브 스트림 이벤트와 복원 메시지를 ChatTurn[] 으로 바꾼다.
// 원래 useChatSession 안의 setTurns 콜백이었다. 대화별 스트림 저장소(chatStreams)가 칸마다 같은 규칙을 적용하도록 분리했다.
import { isVisibleStep, visibleSteps, widgetTypeFromToolName } from '@/lib/aiToolLabels';
import { insertMemoryBlocks, pushMemoriesBlock, pushTextBlock, pushToolsBlock, pushWidgetBlock, reconcileBlocks } from '@/lib/chatBlocks';
import { toTurnAttachments } from '@/lib/homeChatAttachments';
import type {
  ActionOutcome,
  ChatTurn,
  HomeMessage,
  MemoryBlock,
  MemoryEventDto,
  MessageTurn,
  PendingAction,
  ProposalCard,
  SharedMemoryEventDto,
  ToolEventDto,
  ToolStep,
  WebSource,
  WidgetSpec,
  WidgetType,
} from '@/types/home';

/** 첫 토큰 전 정지 시 빈 말풍선 대신 보일 문구. */
export const STOPPED_EMPTY = '응답을 중단했습니다.';
/** 첫 토큰 전 서버 시간 초과로 끝났을 때 빈 말풍선 대신 보일 문구 — 사용자가 멈춘 것이 아님을 알린다. */
export const TIMEOUT_EMPTY = '시간 초과로 중단됨';
/** 첫 토큰 전 오류 시 빈 말풍선 대신 보일 문구. */
export const FAILED_EMPTY = '응답 생성에 실패했습니다. 다시 시도해 주세요.';

/** #843: 서버 제안 → 화면 카드(대기 상태). */
export const toCards = (actions: PendingAction[]): ProposalCard[] =>
  actions.map((a) => ({ ...a, phase: 'pending' as const }));

/** #843: ACTION_* 역할 → 결과 종류. */
const OUTCOME_BY_ROLE: Partial<Record<HomeMessage['role'], ActionOutcome>> = {
  ACTION_DONE: 'done',
  ACTION_FAILED: 'failed',
  ACTION_REJECTED: 'rejected',
};

/** WP-190: 저장된 종결 상태 → 화면 표시. COMPLETE 는 표시 없음. */
const INTERRUPTED_BY_STATUS: Partial<Record<NonNullable<HomeMessage['status']>, MessageTurn['interrupted']>> = {
  STOPPED: 'stopped',
  FAILED: 'failed',
};

/**
 * WP-386: 그릴 수 있는 결과 줄인가 — 공용 줄은 양의 changeId·memoryId 와 공간 이름·내용을 갖춰야 한다(서버 ChatBlockRecorder.SharedMemory.from 과
 * 같은 규칙; 손상·구 데이터 방어). 목록에서 빼지 않고 그릴 때만 거른다 — 빼면 뒤 줄의 순번이 밀려 되돌리기 blockIndex 가 다른 줄을 가리킨다.
 * 개인 줄은 늘 그린다.
 */
export function isRenderableMemoryBlock(b: MemoryBlock): boolean {
  if (b.action !== 'shared') return true;
  const isPositiveInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  return isPositiveInt(b.changeId) && isPositiveInt(b.memoryId) && !!b.spaceName?.trim() && !!b.content?.trim();
}

/**
 * 영속 메시지 → 화면 턴. 스트리밍 결과·세션 복원이 같은 규칙을 쓴다. WP-234: 첨부 복원.
 * #843: ACTION_* 는 결과 줄(role='action'). WP-158: 영속 블록 순서가 있으면 위젯 목록으로 재조정. WP-190: 중단 상태 표시.
 */
export function messageToTurn(m: HomeMessage): ChatTurn {
  // WP-234: 첨부만 보낸 USER 메시지는 content 가 비어(null) 올 수 있다 — 화면 턴은 항상 문자열로 맞춘다
  // (AIChatPanel 이 content.length·slice 를 바로 쓴다).
  const content = m.content ?? '';
  const outcome = OUTCOME_BY_ROLE[m.role];
  if (outcome) return { role: 'action', outcome, content };
  const interrupted = m.status ? INTERRUPTED_BY_STATUS[m.status] : undefined;
  // WP-55: 텍스트 전에 끝났지만 메모리 결과 줄 때문에 저장된 답(빈 본문)은 라이브 markInterrupted 처럼 빈 말풍선·라벨 대신 안내 문구로 보인다.
  // 보이는 도구 단계가 있으면 빈 답이 아니다(패널이 단계 목록을 그린다) — 표시 블록이 없어도(null 폴백) 중단됨·실패 라벨을 그대로 둔다.
  const hasVisibleBody =
    content !== '' || !!m.widgets?.length || !!m.contentBlocks?.length || visibleSteps(m.toolCalls ?? []).length > 0;
  const emptyInterrupted = interrupted && !hasVisibleBody ? interrupted : undefined;
  return {
    role: m.role === 'ASSISTANT' ? 'assistant' : 'user',
    content: emptyInterrupted ? EMPTY_BY_KIND[emptyInterrupted] : content,
    // WP-234: 새로고침·대화 복원 후에도 말풍선에 첨부를 다시 그린다.
    attachments: toTurnAttachments(m),
    widgets: m.widgets ?? undefined,
    steps: m.toolCalls ?? undefined,
    // 메모리 결과 줄은 서버가 남긴 자리(at)에 끼운 뒤 위젯을 재조정한다(위젯이 빠져도 결과 줄 자리가 같이 움직인다).
    contentBlocks: m.contentBlocks
      ? reconcileBlocks(insertMemoryBlocks(m.contentBlocks, m.memoryBlocks ?? []), m.widgets ?? [])
      : undefined,
    // WP-55: 메모리 결과 줄 — 서버가 영속 순서대로 따로 보낸다(순번 = 되돌리기 blockIndex).
    ...(m.memoryBlocks?.length ? { memoryBlocks: m.memoryBlocks } : {}),
    ...(interrupted && !emptyInterrupted ? { interrupted } : {}),
    // WP-139: 다시 열어도 마지막 답의 후속 질문이 보이게(표시 조건은 패널이 판단).
    ...(m.role === 'ASSISTANT' && m.followups?.length ? { followups: m.followups } : {}),
    // WP-55: 결과 줄 되돌리기가 이 id 로 서버 블록을 찾는다.
    ...(m.role === 'ASSISTANT' ? { messageId: m.id } : {}),
  };
}

/** 마지막 어시스턴트 턴만 바꾼다 — 마지막이 어시스턴트가 아니면(리셋·결과 줄 등) 원본을 그대로 돌려준다. */
function updateLastAssistant(turns: ChatTurn[], f: (t: MessageTurn) => MessageTurn): ChatTurn[] {
  const last = turns[turns.length - 1];
  if (!last || last.role !== 'assistant') return turns;
  const next = turns.slice();
  next[next.length - 1] = f(last);
  return next;
}

/** delta — content 에 이어 붙이고(steps·widgets 보존, #449), 직전 블록이 text 가 아니면 텍스트 블록을 연다(#463). */
export const appendDelta = (turns: ChatTurn[], text: string): ChatTurn[] =>
  updateLastAssistant(turns, (last) => ({
    ...last,
    content: last.content + text,
    contentBlocks: pushTextBlock(last.contentBlocks ?? [], last.content.length),
  }));

/** progress — 위임 라벨을 delegation 단계로 추가하고 도착 위치에 도구 그룹 블록(WP-157). */
export const appendProgress = (turns: ChatTurn[], label: string): ChatTurn[] =>
  updateLastAssistant(turns, (last) => {
    const prev = last.steps ?? [];
    return {
      ...last,
      steps: [...prev, { kind: 'delegation' as const, label }],
      contentBlocks: pushToolsBlock(last.contentBlocks ?? [], prev.length),
    };
  });

/** tool — start: running 단계 추가(show_* 는 위젯 즉시 누적, #461), result: 상태 갱신(done/error). */
export function applyTool(turns: ChatTurn[], evt: ToolEventDto): ChatTurn[] {
  return updateLastAssistant(turns, (last) => {
    const steps = [...(last.steps ?? [])];
    let widgets = last.widgets;
    let contentBlocks = last.contentBlocks ?? [];
    let memoryBlocks = last.memoryBlocks;
    if (evt.phase === 'start') {
      const step: ToolStep = { kind: 'tool', seq: evt.seq, toolName: evt.toolName, args: evt.args, status: 'running' };
      // WP-157: 표시되는 단계만 그룹 블록을 연다 — 숨김 도구가 빈 풍선을 만들거나 텍스트를 끊지 않게.
      if (isVisibleStep(step)) contentBlocks = pushToolsBlock(contentBlocks, steps.length);
      steps.push(step);
      const wtype = evt.toolName ? widgetTypeFromToolName(evt.toolName) : null;
      if (wtype) {
        const w: WidgetSpec = { type: wtype as WidgetType, params: (evt.args?.params as Record<string, unknown>) ?? {} };
        const layout = evt.args?.layout as WidgetSpec['layout'] | undefined;
        if (layout) w.layout = layout;
        widgets = [...(last.widgets ?? []), w];
        contentBlocks = pushWidgetBlock(contentBlocks, w);
      }
    } else {
      const idx = steps.findIndex((s) => s.kind === 'tool' && s.seq === evt.seq && s.status === 'running');
      if (idx !== -1) {
        // WP-3188: 웹 검색 결과 출처는 성공 결과에만 단계에 붙인다(실패는 ✗ 단계만).
        steps[idx] = {
          ...steps[idx],
          status: evt.isError ? 'error' : 'done',
          ...(!evt.isError && evt.webSources?.length ? { webSources: evt.webSources } : {}),
        };
      }
      // WP-55: 메모리 도구 성공 결과 → 결과 줄(도착순). 오류 결과는 줄을 만들지 않는다(AI 가 말로 안내).
      // WP-581: 결과 줄은 도착한 자리에 끼운다 — 뒤이은 도구 호출이 결과 줄 앞의 도구 그룹에 이어 붙지 않게.
      if (evt.memory && !evt.isError) {
        contentBlocks = pushMemoriesBlock(contentBlocks, memoryBlocks?.length ?? 0);
        memoryBlocks = [...(memoryBlocks ?? []), toMemoryBlock(evt.memory)];
      }
    }
    return { ...last, steps, widgets, contentBlocks, memoryBlocks };
  });
}

/**
 * done — 서버 위젯 목록이 있으면 authoritative 로 갈아끼우고 위젯 블록을 재조정(#463 I1).
 * 비어 있으면 라이브 tool 이벤트로 누적한 위젯을 보존한다(#461).
 */
export function applyDoneWidgets(turns: ChatTurn[], widgets?: WidgetSpec[] | null): ChatTurn[] {
  if (!widgets || widgets.length === 0) return turns;
  return updateLastAssistant(turns, (last) => ({
    ...last,
    widgets,
    contentBlocks: last.contentBlocks ? reconcileBlocks(last.contentBlocks, widgets) : last.contentBlocks,
  }));
}

/** WP-55: 종결(done·error·cancelled)의 저장 메시지 id — 결과 줄 되돌리기를 켠다. 숫자가 아니면(저장 안 함·영속 실패·구 API) 그대로. */
export function applyDoneMessageId(turns: ChatTurn[], messageId: unknown): ChatTurn[] {
  if (typeof messageId !== 'number') return turns;
  return updateLastAssistant(turns, (last) => ({ ...last, messageId }));
}

/**
 * WP-581: 답 아래에 모아 그릴 결과 줄 — 첫 memories 블록 앞의 줄(답보다 먼저 기억한 줄). 흐름 안에 끼운 줄이 없으면(구 이력 등) 전부.
 * 앞쪽 줄만 잘라 내므로 배열 순번이 그대로 되돌리기 blockIndex 다.
 */
export function memoryLinesBelow(t: MessageTurn): MemoryBlock[] {
  const first = t.contentBlocks?.find((b) => b.kind === 'memories');
  return (t.memoryBlocks ?? []).slice(0, first?.kind === 'memories' ? first.memoryStart : undefined);
}

/** WP-3188: 웹 출처 목록 최대 개수 — API 검증(10개)과 같다. */
const MAX_WEB_SOURCES = 10;

/** 열어도 되는 출처 주소인가 — http(s) 만(javascript:·data: 등 차단). */
function isHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

/**
 * WP-3188: 답 아래 「웹 출처」 — 단계들의 webSources 를 도착순으로 모아 http(s) 만, URL 중복 없이, 최대 10개.
 * API 가 이미 검증하지만 렌더 전에 한 번 더 거른다(구 데이터·손상 방어).
 */
export function webSourcesOf(t: MessageTurn): WebSource[] {
  const seen = new Set<string>();
  const out: WebSource[] = [];
  for (const s of t.steps ?? []) {
    for (const src of s.webSources ?? []) {
      if (out.length >= MAX_WEB_SOURCES) return out;
      if (!isHttpUrl(src?.url) || seen.has(src.url)) continue;
      seen.add(src.url);
      out.push(src);
    }
  }
  return out;
}

/** WP-55: tool result 의 memory → 결과 줄 블록(API ChatBlockRecorder.Memory 와 같은 모양). source 가 없으면 AI(서버와 같은 기본값). WP-386: shared 는 공용 블록. */
export function toMemoryBlock(m: MemoryEventDto | SharedMemoryEventDto): MemoryBlock {
  if (m.action === 'shared') {
    return { kind: 'memory', action: 'shared', changeId: m.changeId, memoryId: m.memoryId, spaceName: m.spaceName, content: m.content, undone: false };
  }
  return {
    kind: 'memory',
    action: m.action,
    memoryId: m.memoryId,
    memoryKind: m.kind,
    content: m.content,
    ...(m.previousContent !== undefined ? { previousContent: m.previousContent } : {}),
    ...(m.previousKind !== undefined ? { previousKind: m.previousKind } : {}),
    // WP-379: 범위는 앱일 때만(null = 공통 → 키 없음) — 서버 블록(NON_NULL)과 같은 모양이라 이력 복원과 라이브가 같다.
    ...(m.scope ? { scope: m.scope } : {}),
    ...(m.previousScope ? { previousScope: m.previousScope } : {}),
    // WP-380: 기한도 있을 때만(null = 없음 → 키 없음).
    ...(m.expiresOn ? { expiresOn: m.expiresOn } : {}),
    ...(m.previousExpiresOn ? { previousExpiresOn: m.previousExpiresOn } : {}),
    source: m.source ?? 'AI',
    undone: false,
  };
}

/**
 * WP-55: 되돌리기 성공 — messageId 턴의 blockIndex 번째 결과 줄을 되돌림으로(memoryBlocks 순번 = 서버 순번).
 * 못 찾거나 이미 되돌렸으면 원본을 그대로 돌려준다(구독자 통지 생략용).
 */
export function markMemoryUndone(turns: ChatTurn[], messageId: number, blockIndex: number): ChatTurn[] {
  const ti = turns.findIndex((t) => t.role === 'assistant' && t.messageId === messageId);
  if (ti === -1) return turns;
  const turn = turns[ti] as MessageTurn;
  const blocks = turn.memoryBlocks ?? [];
  const target = blocks[blockIndex];
  if (!target || target.undone) return turns;
  const memoryBlocks = blocks.slice();
  memoryBlocks[blockIndex] = { ...target, undone: true };
  const next = turns.slice();
  next[ti] = { ...turn, memoryBlocks };
  return next;
}

/** 종결 종류별 첫 토큰 전 안내 문구. */
const EMPTY_BY_KIND: Record<NonNullable<MessageTurn['interrupted']>, string> = {
  stopped: STOPPED_EMPTY,
  failed: FAILED_EMPTY,
  timeout: TIMEOUT_EMPTY,
};

/**
 * WP-2175 리뷰: `home.chat.error` 에 실린 `message` 가 앱이 만든 사용자용 실패 사유인지 가리는 화이트리스트 — 모든 오류의 원문을 그대로 화면에 쓰지 않는다.
 * 서버는 예외 메시지(`e.getMessage()`)도 같은 칸에 실어 보낼 수 있어, 원문이 말풍선에 그대로 노출되면 내부 사정이 사용자에게 새어 나간다.
 * 여기 들지 않는 문구는 `FAILED_EMPTY` 로 떨어진다.
 */
const USER_FACING_FAIL_REASONS = [
  // 개인 비서 Gen:iA 로그인 만료(WP-2175) — HomeChatService.LOGIN_EXPIRED_MESSAGE 와 같은 값.
  'Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
  // 일반 실패 — AiAgentChatClient.GENERIC_ERROR 와 같은 값.
  'AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.',
  // 턴이 끝나지 않고 끝났을 때 — HomeChatService·AiAgentChatClient 의 안내 문구.
  'AI 응답이 완료되지 않았습니다. 잠시 후 다시 시도해주세요.',
  // 예외 메시지가 없을 때의 기본 문구 — HomeChatService 의 fallback.
  '채팅 처리 중 오류가 발생했습니다',
  // 홈 컴포저 미설정(503) — AiAgentChatClient 가 주는 유일한 안내성 문구다. 재시도가 아니라 관리자 문의가 안내라서
  // 화이트리스트에서 빠지면 「다시 시도해 주세요」 로 바뀌어 잘못된 지시가 된다.
  'AI 홈 컴포저가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.',
  // 배포 사이 옛 서버가 아직 보내는 해요체 문구(WP-2948·WP-2952) — 위 로그인 만료·턴 미완료·일반 실패·홈 컴포저 미설정의 옛 글자다. 이 변경이 담긴 릴리스 다음 릴리스에서 이 네 줄을 지운다.
  'AI 구성 요청에 실패했어요. 잠시 후 다시 시도해주세요.',
  'AI 홈 컴포저가 아직 설정되지 않았어요. 관리자에게 문의해주세요.',
  'Gen:iA 로그인이 만료됐어요 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
  'AI 응답이 완료되지 않았어요. 잠시 후 다시 시도해주세요.',
];

/**
 * 서버가 만든 사용 한도 문구 앞부분 — 남은 시간이 붙어 매번 다르므로 시작 문자열로 가린다(AssistantLimitWaitService.waitingMessage).
 * 앞의 것이 현재 서버 문구(합니다체)이고, 뒤의 해요체 문구는 배포 사이에 아직 옛 서버가 내려 주는 응답을 위해 잠시 함께 받는다.
 * 옛 해요체 앞머리는 WP-2945 가 담긴 릴리스가 운영에 나간 다음 릴리스에서 지운다(그때는 옛 서버 응답이 남지 않는다).
 */
const LIMIT_FAIL_REASON_PREFIXES = ['사용 한도에 걸렸습니다(', '사용 한도에 걸렸어요('];

/**
 * WP-2175 리뷰: 사용자용 실패 사유일 때만 문구를 그대로 돌려준다 — 프로바이더 원문·내부 예외 메시지는 undefined 로 봐서 화면에 쓰지 않는다.
 * `undefined` 면 `markInterrupted` 가 `FAILED_EMPTY` 를 쓴다.
 */
export function userFacingFailReason(message?: string | null): string | undefined {
  const m = message?.trim();
  if (!m) return undefined;
  if (USER_FACING_FAIL_REASONS.includes(m)) return m;
  if (LIMIT_FAIL_REASON_PREFIXES.some((p) => m.startsWith(p))) return m;
  return undefined;
}

/**
 * WP-190: 정지·오류·시간 초과 종결 — 본문이 있으면 "중단됨" 류 표시, 첫 토큰 전이면 빈 말풍선 대신 안내 문구(문구가 이미 상태를 말하므로 라벨 없음).
 *
 * <p>WP-2175: `message` 를 받으면 빈 말풍선을 그 문구로 채운다 — 서버가 home.chat.error 에 싣는 실패 사유(개인 비서 Gen:iA 로그인 만료,
 * 한도, 공통 오류 문구)를 화면에 보여 주기 위해서다. 비어 있지 않은 본문에는 그대로 두어 지금처럼 "오류로 중단됨" 를 남긴다.
 * 호출부는 {@link userFacingFailReason} 로 거른 문구만 넘긴다(WP-2175 리뷰 — 모든 오류의 원문을 그대로 쓰지 않는다).
 */
export function markInterrupted(turns: ChatTurn[], kind: NonNullable<MessageTurn['interrupted']>, message?: string): ChatTurn[] {
  return updateLastAssistant(turns, (last) => {
    const empty = last.content === '' && !last.widgets?.length && !last.contentBlocks?.length;
    // WP-55: 안내 문구로 바꿀 때도 메모리 결과 줄은 남긴다(변경은 이미 반영됐다 — 되돌릴 수 있어야 한다).
    if (empty)
      return {
        role: 'assistant',
        content: message && message.trim() !== '' ? message : EMPTY_BY_KIND[kind],
        ...(last.memoryBlocks ? { memoryBlocks: last.memoryBlocks } : {}),
      };
    return { ...last, interrupted: kind };
  });
}
