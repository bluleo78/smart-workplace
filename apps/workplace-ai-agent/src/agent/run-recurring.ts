// WP-989: 반복 개인 작업의 회차 실행 — issue.recurring_run 이벤트를 받아 반복에 등록된 비서(actingAgentId)의 LLM 자격으로,
// 도구는 API 가 정한 신원(ownerUserId — 개인 비서면 주인 대행, 그 밖의 AI 는 자기 자신, WP-1314) 권한으로 실행을 돌리고(WP-1311 부터 쓰기도
// 확인 카드 없이 바로 한다), 최종 답변을 API 내부 보고(POST /internal/issue-recurrence/{issueId}/runs)로 돌려준다. 결과 글은 API 가
// 그 AI 이름으로 이슈 챗에 남긴다. 실패도 사유와 함께 보고해야 API 가 연속 실패를 세고 작업 상태를 되돌린다.
// WP-1312: 회차가 남긴 질문에 반복을 저장한 사람이 답하면 API 가 같은 이벤트를 followUp(질문·답)과 함께 보낸다 — 이 함수가 그대로 같은 신원·권한·프로필로
// 돌리고 지시문만 이어 처리용(buildRecurringRunMessage 가 고른다)이다. 보고는 이벤트의 runId(이어 처리 id)로 같은 경로에 보낸다.
// WP-1313: 「지금 실행」(테스트 실행, issue.recurring_test_run)과 그 질문의 이어 처리도 이 함수가 돌린다 — recurring-test 프로필로 되돌릴 수
// 없는 쓰기를 멈추고(도구 래퍼가 호스트 브리지로 멈춘 쓰기를 알린다), 하나라도 멈췄으면 결과를 질문으로 보고하면서 멈춘 쓰기 목록을 함께 보낸다.
// WP-3626: 답하면 보낸 목록이 모두 허락되므로, 질문을 AI 가 써도 코드가 만든 목록을 늘 앞에 둔다(AI 가 일부만 적으면 안 적은 쓰기까지 허락된다). 이어
// 처리는 답을 받은 테스트 질문이 멈춘 쓰기(followUp.permittedActions)만 실행을 허락받는다.
// WP-3613: 허락은 그 답에만 유효하다 — 다시 물을 때 앞 허락은 넘기지 않고 이번에 멈춘 쓰기만 넘긴다. 없으면 허락 없음 표지를 넘겨 계속 막는다.
// WP-1407: 반복 실행은 대화형(5분·30턴)과 따로의 상한(기본 30분·60턴)을 쓴다 — 이슈 수십 개를 고치는 회차가 5분에 끊겨 연속 실패로 멈췄다.
// 같은 AI 의 회차는 API 가 줄 세워 하나씩 보내므로 여기서는 기다리지 않고 받은 대로 바로 돌린다. 실행 기록(모델 호출·도구 호출·마지막 단계)을
// 러너 이벤트 스트림에서 모아(run-trace) 끝날 때 로그 한 줄로 남기고, 실패 글에 원인·걸린 시간·줄 대기·요약을 붙인다.
import { isDeepStrictEqual } from 'node:util';
import axios from 'axios';
import { normalizeTimezone } from '@smart-workplace/mcp-tools-shared';
import { RECURRING_QUESTION_MARKER, RECURRING_RUN_SYSTEM_PROMPT, RECURRING_TEST_RUN_SYSTEM_PROMPT } from './system-prompt.js';
import { clipQuestion, hasDecisionSection } from './decision-section.js';
import { buildRecurringRunMessage, formatKst, isGatedRecurringRun, LEFT_OUT_NOTICE, TEST_GATED_LABELS } from './user-message.js';
import { defaultSleep } from './sleep.js';
import { clip, oneLine, stripHiddenChars } from './text-format.js';
import { withSharedMemory } from './shared-memory-block.js';
import { fetchAgentInstructions, withAgentInstructions } from './agent-instructions.js';
import { runnerFor, type ProviderCredential } from './agent-runner.js';
import { DEFAULT_MODEL } from './model-defaults.js';
import { answerChunks, finalText, lastAnswerText, resultOk, type RunnerEvent } from './runner-events.js';
import { RunnerLimitError } from './runner-limit.js';
import { RunTraceRecorder, formatDuration, formatLimit, summaryLine, type TraceSnapshot } from './run-trace.js';
import { log } from '../logger.js';
import type { IssueRecurringRunPayload } from '../types/issue-events.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import { DELETE_SCOPE_NOTICE, RECURRING_TEST_GATED_TOOLS, type HostBridge } from '../mcp/tools.js';
import { checksTarget, hasOccurrence, NO_PERMIT, revokedPermits, takePermit } from '../mcp/recurring-permits.js';

// WP-1407: 반복 실행 상한 — 대화형 실행(WORKPLACE_AI_TIMEOUT_MS 5분·WORKPLACE_AI_MAX_TURNS 30)과 따로 둔다. 정기 회차·이어 처리·테스트
// 실행 모두 이 값이다. 시간 상한을 바꾸면 API 의 결과 대기(WORKPLACE_RECURRENCE_PENDING_TIMEOUT, 기본 40분)를 (이 값 + 약 5분) 이상으로 맞춘다.
export const DEFAULT_RECURRING_TIMEOUT_MS = 30 * 60_000;
// 이슈 수십 개를 고치는 회차는 이슈당 읽기+쓰기 2턴이라 30턴에 닿는다.
export const DEFAULT_RECURRING_MAX_TURNS = 60;

// 양의 정수 환경 변수 — 없거나 숫자가 아니거나 0 이하면 기본값(빈 문자열이 Number('') = 0 으로 상한 0 이 되지 않게).
function envPositive(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** 반복 실행 상한(WP-1407) — 시간(ms)·최대 턴. */
export function recurringLimits(): { timeoutMs: number; maxTurns: number } {
  return {
    timeoutMs: envPositive('WORKPLACE_AI_RECURRING_TIMEOUT_MS', DEFAULT_RECURRING_TIMEOUT_MS),
    maxTurns: envPositive('WORKPLACE_AI_RECURRING_MAX_TURNS', DEFAULT_RECURRING_MAX_TURNS),
  };
}

// 보고 글 길이 상한 — API 가 챗 글 한도(4000자)로 다시 자르므로 여기서는 전송량만 묶는다.
const REPORT_MAX_CHARS = 8000;
// API 챗 글 한도 — 넘으면 API 가 뒤를 자른다.
const CHAT_BODY_MAX = 4000;
// WP-3621: 멈춘 쓰기를 허락받는 질문 글의 상한 — API 챗 글 한도 4000자에서 앞에 붙는 「**[지금 실행]** 」 여유 100자를 뺐다.
// 넘으면 API 가 뒤를 잘라, 누른 사람이 보지 못한 쓰기까지 답 한 번에 허락된다.
const QUESTION_MAX_CHARS = CHAT_BODY_MAX - 100;
// WP-3631: 「지금 실행」 질문 앞에 API 가 붙이는 머리말 — API(IssueRecurrenceService.TEST_LABEL)와 같은 글이어야 한다. 확인하지 못한 쓰기 안내가
// 없는 질문의 상한을 이 길이만큼 줄인다.
const TEST_LABEL = '**[지금 실행]** ';
// WP-3631: 「정해 주세요」 절 제목이 첫 줄일 때 머리말과 제목 사이에 두는 줄 — API 가 보고 글 앞 공백을 지우므로 빈 줄로는 떼어 놓지 못한다.
const TEST_LEAD_LINE = '확인해 주세요.\n';
// WP-3621: 모델이 쓴 질문을 쓰기 목록 뒤에 보일 때 모델 글에 적어도 남기는 길이 — 목록이 짧으면 남는 자리를 모두 쓴다.
// WP-3626: 목록을 늘 붙이므로 짧게 둔다 — 길게 잡으면 참고용 글 때문에 물을 수 있는 쓰기가 질문에서 빠진다.
const MODEL_QUESTION_MIN_CHARS = 600;

// 결과 보고를 다시 보내기 전 기다림(WP-1118) — 처음 보낸 뒤 실패하면 이 간격으로 다시 보낸다(합 약 4분, 최대 7번). API 재시작·롤링
// 배포(수십 초)를 넘기고, 결과 대기 시간 초과(API 기본 40분 — 반복 상한 30분 + 이 재시도)보다는 짧다. 같은 runId 를 다시 보내도 API 가 한 번만 반영한다(멱등).
export const REPORT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000];
// 간격마다 더하는 흔들림 비율 — 같은 장애에 실패한 여러 회차가 같은 순간 몰려 다시 보내지 않게 한다.
const RETRY_JITTER = 0.2;

export interface RunRecurringDeps {
  client: WorkplaceApiClient;
  /** 결과 보고 재시도 대기 — 테스트가 실제로 기다리지 않게 바꾼다(run-ai-chat 의 deps.sleep 과 같은 방식). */
  sleep?: (ms: number) => Promise<void>;
  /** 흔들림에 쓸 난수(0 이상 1 미만) — 테스트가 고정한다. */
  random?: () => number;
}

// 다시 보내면 나을 수 있는 실패인가 — 응답 없이 끝난 요청(연결 끊김·거절·시간 초과)이거나 5xx·408·429. 그 밖의 4xx(권한·잘못된
// 요청)와 axios 가 아닌 오류(코드 결함)는 다시 보내도 같다.
function isTransient(e: unknown): boolean {
  if (!axios.isAxiosError(e)) return false;
  const status = e.response?.status;
  return status == null || status >= 500 || status === 408 || status === 429;
}

// 사유 문구를 한 줄·짧게 — 이슈 챗에 「이번 회차를 실행하지 못했습니다: <사유>」로 그대로 보인다.
function reason(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const line = msg.split('\n')[0]?.trim() ?? '';
  return line ? line.slice(0, 300) : fallback;
}

// WP-1313: 멈춘 쓰기 보고 상한 — API 도 상한(20개)으로 자르지만 전송량을 묶는다.
const PAUSED_ACTIONS_MAX = 20;

/** 테스트 실행이 멈춘 되돌릴 수 없는 쓰기 하나 — 도구 래퍼가 기록한 도구 이름·인자. */
export interface PausedAction {
  tool: string;
  args?: Record<string, unknown>;
}

/** 질문에 보일 쓰기·뺀 수·앞에 붙는 글(삭제 범위)의 길이로 글을 만든다(WP-3621). */
type QuestionBuilder = (shown: PausedAction[], left: number, used: number) => string;

export async function runRecurring(
  p: IssueRecurringRunPayload,
  deps: RunRecurringDeps,
  opts: { test?: boolean } = {},
): Promise<void> {
  const test = opts.test === true;
  // WP-2291: 직접 실행(FREQ=MANUAL) 일정의 「지금 실행」은 정기 회차와 같게 돈다 — 쓰기를 멈추는 테스트 규칙(프로필·프롬프트·브리지·허락)은
  // 일정이 있는 반복의 「미리 돌려 보기」(gated)에만 쓴다. 로그 태그·trace·보고는 test 그대로(서버가 test_run_id 로 받는다).
  // 단, followUp.rrule 은 답할 때의 일정이다 — 일정 있는 「지금 실행」이 물은 뒤 일정을 직접 실행으로 바꾸고 답하면 확인받지 않은 쓰기까지 막힘 없이
  // 돌게 된다. 그래서 막힌 실행의 질문에서 이어진 실행(허락 목록이 하나 이상 — 멈춘 쓰기 또는 허락 없음 표지, WP-3613)은 규칙과 상관없이 계속 막는다.
  // 반대(직접 실행 질문 뒤 일정 있는 것으로 바꿈)는 막히는 쪽이라 안전해 그대로 둔다.
  // WP-2293: 직접 실행이라도 맡긴 사람이 아닌 구성원이 누른 「지금 실행」은 막는다 — 판정식·fail-closed 설명은 isGatedRecurringRun(지시문과 같은 식).
  const gated = isGatedRecurringRun(p, test);
  const agentId = p.actingAgentId;
  const ownerId = p.ownerUserId;
  const logTag = `agent:issue.recurring_${test ? 'test_' : ''}run${p.followUp ? ':follow_up' : ''}:${p.issueKey}:${agentId}`;
  // 테넌트가 오면 X-On-Behalf-Of-Tenant 를 싣는 스코프 클라이언트로 — 소유자 대행 도구 호출과 결과 보고가 이 테넌트로만 간다(run-ai-chat 과 같은 규칙).
  // LLM 자격 조회는 비서 전역 계정이라 스코프 없이(run-ai-chat 과 같다).
  const scoped = p.tenantId != null ? deps.client.withOnBehalfOfTenant(p.tenantId) : deps.client;

  // 결과 보고 — 일시 오류면 짧게 쉬며 다시 보낸다(WP-1118). 한 번만 보내면 API 재시작·네트워크 끊김에 결과가 사라져, 성공한 회차가 30분 뒤
  // 「결과를 받지 못했습니다」 실패로 세졌다. 끝내 실패해도 던지지 않는다 — 그때는 API 의 결과 대기 시간 초과가 실패로 센다.
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  // WP-3621: message 가 함수면 「보일 쓰기·뺀 수」로 글을 만든다 — 전체 글이 한도에 들 때까지 뒤 쓰기부터 빼고, 글에 보인 것만 허락 목록으로 보낸다.
  const report = async (
    ok: boolean,
    message: string | QuestionBuilder,
    question = false,
    pausedActions: PausedAction[] = [],
  ) => {
    const capped = pausedActions.slice(0, PAUSED_ACTIONS_MAX);
    // WP-3602: 제목 조회는 다시 보내기 고리 밖에서 한 번. 도구와 같은 신원(ownerId)으로 읽는다 — 그 신원이 볼 수 없는 일정의 제목은 새지 않는다.
    // 사람을 대행하는 실행을 다른 구성원이 눌렀으면(모르는 경우 포함) 읽지 않는다 — 대행받는 사람의 개인 일정 제목이 이슈 챗에 저절로 실린다.
    const mayShowTitles = ownerId === agentId || p.runByOwner === true;
    const scopeLines = await deleteScopeLines(capped, async (eventId) => (mayShowTitles ? scoped.toolClient(ownerId).getEvent(eventId) : undefined));
    // WP-3596: 답하면 허락되는 쓰기에 일정 지우기가 있으면 그 범위를 앞에 적는다.
    const compose = (n: number) => {
      const scope = deleteScopeNote(scopeLines.slice(0, n));
      return scope + (typeof message === 'function' ? message(capped.slice(0, n), pausedActions.length - n, scope.length) : message);
    };
    let count = capped.length;
    let textToSend = compose(count);
    while (typeof message === 'function' && count > 0 && textToSend.length > QUESTION_MAX_CHARS) textToSend = compose(--count);
    // WP-3613: 막힌 실행의 질문은 멈춘 쓰기가 없어도 허락 없음 표지를 보낸다 — 목록이 비면, 일정을 직접 실행으로 바꾼 뒤의 이어 처리가 막힘 없이
    // 돌고(isGatedRecurringRun) 답이 거절한 쓰기까지 할 수 있다.
    const kept = gated && question && count === 0 ? [{ tool: NO_PERMIT.tool }] : capped.slice(0, count);
    const body = {
      runId: p.runId,
      ok,
      message: textToSend.slice(0, REPORT_MAX_CHARS),
      ...(question ? { question } : {}),
      ...(kept.length ? { pausedActions: kept } : {}),
    };
    for (let attempt = 0; ; attempt++) {
      try {
        // 결과 보고는 AI(agentId) 대행 — API 가 그 AI 이름으로 이슈 챗에 글을 남긴다.
        await scoped.reportRecurringRun(agentId, p.issueId, body);
        return;
      } catch (e) {
        const transient = isTransient(e);
        const retry = transient && attempt < REPORT_RETRY_DELAYS_MS.length;
        // 다시 보내지 않는 거절(권한·잘못된 요청·코드 결함)은 설정·결함이라 일시 오류와 구분해 남긴다.
        console.error(transient ? '[run-recurring] 결과 보고 실패' : '[run-recurring] 결과 보고 거절 — 다시 보내지 않음', {
          issueKey: p.issueKey,
          runId: p.runId,
          attempt: attempt + 1,
          status: axios.isAxiosError(e) ? e.response?.status : undefined,
          willRetry: retry,
          error: reason(e, ''),
        });
        if (!retry) return;
        const base = REPORT_RETRY_DELAYS_MS[attempt];
        await sleep(Math.round(base * (1 + RETRY_JITTER * (2 * random() - 1))));
      }
    }
  };

  // WP-1368: 이 AI(actingAgentId)의 지시 — 실행마다 한 번 읽어 시스템 프롬프트 맨 뒤에 붙인다. 자격증명 요청과 함께 내보내 실행 시작을 늦추지 않는다.
  // 구성원 조회는 테넌트 범위라 도구 호출·결과 보고와 같은 스코프 클라이언트로 부른다(조회 대상은 늘 실행 AI 자신).
  // 실패해도 reject 하지 않고 null(지시 없이 진행)이라, 자격증명이 실패해 실행을 생략할 때는 기다리지 않고 버려도 된다.
  const instructionsPromise = fetchAgentInstructions(scoped, agentId, logTag);

  let credential: ProviderCredential;
  try {
    credential = await deps.client.getProviderCredential(agentId);
  } catch (e) {
    console.error('[run-recurring] provider credential fetch 실패', { issueKey: p.issueKey, agentId, error: reason(e, '') });
    await report(false, 'AI 비서의 연결 정보를 가져오지 못했습니다');
    return;
  }
  const instructions = await instructionsPromise;

  const model = credential.model ?? process.env.WORKPLACE_AI_MODEL ?? DEFAULT_MODEL;
  // WP-1407: 대화형 상한(WORKPLACE_AI_MAX_TURNS·WORKPLACE_AI_TIMEOUT_MS)이 아니라 반복 상한.
  const { maxTurns, timeoutMs } = recurringLimits();
  // 이슈 이벤트와 같이 공용 메모리(조직 + 그 프로젝트) 블록을 맨 앞에 — 개인 프로젝트라 API 는 조직 몫만 싣는다.
  const userMessage = withSharedMemory(p, buildRecurringRunMessage(p, { test }));

  // WP-1313: 테스트 실행이 멈춘 되돌릴 수 없는 쓰기 — recurring-test 도구 래퍼가 onProposal 로 알린다(opencode 는 HTTP 브리지 경유).
  // 카드·답 제출·담당 해제는 이 실행에 없어 무시한다.
  const paused: PausedAction[] = [];
  // WP-3613: 앞 질문에서 확인을 받으려던 쓰기와 이번에 성공한 쓰기 — 이어 처리가 중간에 끝나거나 답이 비면 남은 것을 글에 적는다(허락은 되살리지 않는다).
  const asked = (gated ? (p.followUp?.permittedActions ?? []) : [])
    .filter((a) => RECURRING_TEST_GATED_TOOLS.has(a.tool))
    .map((a) => ({ tool: a.tool, args: a.args ?? undefined }));
  const done: PausedAction[] = [];
  const note = () => unconfirmedNote(asked, done);
  // WP-3622: 앞 질문 뒤에 다른 실행이 돌아 허락을 거둔 이어 처리가 쓰기를 다시 물을 때 앞에 붙이는 까닭 — 까닭이 없으면 사람이 같은 질문이 되풀이된 줄
  // 알고 허락해 같은 쓰기가 또 나간다. 모델이 쓴 질문에도 붙인다(모델이 빠뜨릴 수 있다). WP-3626: 확인하지 못한 쓰기 안내(note)도 같다.
  const askedAgain = revokedPermits(p.followUp?.permittedActions ?? []) ? LATER_RUN_NOTE : '';
  const hostBridge: HostBridge | undefined = gated
    ? {
        onProposal: (x) => {
          paused.push({ tool: x.actionType, args: x.params });
        },
        onPermitUsed: (x) => {
          done.push({ tool: x.tool, args: x.params });
        },
        onSubmitResponse: () => {},
        onUnassignResult: () => {},
      }
    : undefined;
  // 테스트 질문의 이어 처리면 그 질문이 멈춘 쓰기만 실행을 허락한다(하나당 한 번 — 도구 래퍼가 센다).
  // WP-3602: 인자까지 넘긴다 — 일정 지우기는 래퍼가 일정·범위를 대조한다.
  const recurringPermits = gated ? (p.followUp?.permittedActions ?? []) : undefined;

  // WP-1407: 실행 기록 — 러너 호출 직전부터 잰다. 줄 대기는 정기 회차만(API 가 보낸 시각 - 회차 시각), 이어 처리·테스트 실행은 회차 시각이 없다.
  const trace = new RunTraceRecorder();
  const regular = !test && !p.followUp;
  const waitMs = regular ? queueWaitMs(p.occurredAt, p.runAt) : null;
  // 같은 AI 동시 실행 — 이 실행이 도는 동안 이 파드에서 같은 AI 로 함께 돈 반복 실행 수의 최댓값(자기 제외).
  const concurrent = enterAgent(agentId);

  // 끝날 때 한 번 남기는 기록 로그 — 성공·질문은 info, 실패는 warn. 도구 인자·결과·모델 텍스트·자격증명은 싣지 않는다(숫자·이름·시각만).
  const logTrace = (outcome: TraceOutcome, snap: TraceSnapshot) => {
    const fields = {
      issueKey: p.issueKey,
      runId: p.runId,
      agentId,
      test,
      followUp: !!p.followUp,
      outcome,
      timeoutMs,
      maxTurns,
      waitMs,
      // 이 파드에서 본 수 — 다른 파드(롤링 배포 중)의 같은 AI 실행은 보이지 않는다(범위는 늘 이 파드라 따로 필드로 남기지 않는다).
      concurrentSameAgent: concurrent.others(),
      ...snap,
      // 마지막 단계가 도구가 아니면 스냅샷에 lastTool 이 없다 — 로그 필드 모양을 일정하게 null 로 남긴다.
      lastTool: snap.lastTool ?? null,
    };
    if (outcome === 'ok' || outcome === 'question') log.info('run-recurring', 'recurring_run_trace', fields);
    else log.warn('run-recurring', 'recurring_run_trace', fields);
  };

  // 실패 사유 — 첫 줄 원인 · 걸린 시간/한도 · 줄 대기, 둘째 줄 실행 기록 요약. 함께 돈 같은 AI 실행 수는 로그(concurrentSameAgent)에만 남긴다
  // — API 줄(WP-1407)이 같은 AI 의 회차가 겹치지 않게 막아 사용자에게는 잡음이다.
  const failureText = (cause: string, snap: TraceSnapshot): string => {
    const head = [
      `${cause} — 걸린 시간 ${formatDuration(snap.elapsedMs)} / 한도 ${formatLimit(timeoutMs)}`,
      ...(waitMs != null ? [`줄 대기 ${formatDuration(waitMs)}`] : []),
    ].join(' · ');
    return `${head}\n${summaryLine(snap)}`;
  };

  // 실행이 비정상으로 끝났을 때(최대 턴·시간 초과·오류)의 보고. WP-1313: 테스트 실행이 그 전에 되돌릴 수 없는 쓰기를 멈췄으면 실패가 아니라
  // 질문으로 — 멈춘 쓰기 목록을 함께 보내 누른 사람이 답으로 허락할 수 있게 한다(실패로 보고하면 멈춘 쓰기가 사라져 다시 실행해야 한다).
  // WP-1407: 사유에 원인·걸린 시간·실행 기록 요약이 함께 들어간다 — 질문 글에도 같은 사유가 보인다.
  const reportFailure = async (outcome: TraceOutcome, cause: string) => {
    const snap = trace.snapshot(Date.now());
    logTrace(outcome, snap);
    const why = failureText(cause, snap);
    // 안내는 질문 앞에 — 긴 글은 API 가 뒤를 자르고, 「진행해도 될까요?」 뒤에 두면 그 답에 포함된 것처럼 읽힌다.
    const head = (paused.length > 0 ? askedAgain : '') + note();
    if (paused.length > 0) await report(true, (shown, left) => head + endedEarlyQuestion(why, shown, left), true, paused);
    else await report(false, head + why);
  };

  let text: string;
  // WP-1408(리뷰): 질문 판정에 쓸 글 — 표지·「정해 주세요」 절이 든 마지막 조각(없으면 결과 글).
  let asking: string;
  let snap: TraceSnapshot;
  try {
    trace.start(Date.now());
    // collect 대신 stream — 시간 초과로 reject 돼도 그때까지의 이벤트가 기록에 남는다(Claude collect 는 끝나야 라인을 준다).
    // stream 이 동기로 throw 해도 같은 catch 로 간다.
    const events: RunnerEvent[] = [];
    const handle = runnerFor(credential).stream({
      userMessage,
      // WP-2290: 「지금 실행」이면 그 전용 프롬프트 — 모델이 지시문을 읽어 가리지 않게 여기서 고른다.
      systemPrompt: withAgentInstructions(gated ? RECURRING_TEST_RUN_SYSTEM_PROMPT : RECURRING_RUN_SYSTEM_PROMPT, instructions),
      model,
      maxTurns,
      credential,
      agentId,
      userId: ownerId,
      timeoutMs,
      logTag,
      // 도구는 ownerId 대행 — 개인 비서면 홈 AI 채팅처럼 주인의 메일·일정·노트 등을, 그 밖의 AI 면 자기 권한으로 다루고, 본문이 시킨 쓰기를
      // 확인 카드 없이 한다(WP-1311·WP-1314).
      // WP-1313: 테스트 실행은 recurring-test — 같은 도구에서 되돌릴 수 없는 쓰기만 멈춘다.
      mcp: {
        client: scoped,
        onBehalfOfId: ownerId,
        profile: gated ? 'recurring-test' : 'recurring',
        onBehalfOfTenantId: p.tenantId ?? undefined, // opencode stdio MCP 도 같은 테넌트로 호출
        // WP-1816: 도구 신원이 AI 자신(ownerId === agentId)일 때만 add_issue_chat 을 싣는다. 개인 비서(주인 대행)면 그 글이 사람 글이 되어
        // 반복의 대기 질문을 사람의 답으로 소비하거나 예약 AI 를 깨우고 멘션한 서버 AI 를 깨울 수 있어 읽기(get_issue_chat)만 싣는다.
        recurringSelfIdentity: ownerId === agentId,
        ...(hostBridge ? { hostBridge, recurringPermits } : {}),
      },
    }, (ev) => {
      events.push(ev);
      trace.on(ev, Date.now());
    });
    await handle.done;
    if (!resultOk(events)) {
      await reportFailure('not_ok', 'AI 실행이 정상적으로 끝나지 않았습니다');
      return;
    }
    // WP-1408: 결과 글은 마지막 도구 호출 뒤의 답만 — 도구 사이 중간 말(「먼저 조회합니다」)·빈 줄은 이슈 챗에 남기지 않고 실행 기록(로그)에만 남긴다.
    text = lastAnswerText(events);
    // 모델이 질문(표지·「정해 주세요」 절)을 쓴 뒤 도구를 또 부르고 「이상입니다.」 같은 맺음으로 끝내면 마지막 조각에는 질문이 없다 — 그 질문 조각을 찾는다.
    asking = questionChunk(answerChunks(events)) ?? text;
    // 모델 출력(사용자 데이터)은 로그에 남기지 않는다 — 덜어 낸 분량(글자 수)만 남긴다.
    const whole = finalText(events);
    if (whole !== text) {
      log.info('run-recurring', 'recurring_run_answer_trimmed', {
        issueKey: p.issueKey,
        runId: p.runId,
        wholeChars: whole.length,
        answerChars: text.length,
      });
    }
    snap = trace.snapshot(Date.now());
  } catch (e) {
    console.error('[run-recurring] 실행 실패', { issueKey: p.issueKey, runId: p.runId, error: reason(e, '') });
    // 시간·턴 한도는 내부 문구(<logTag> timeout after Nms) 대신 사람 말로.
    const limit = e instanceof RunnerLimitError ? e.kind : null;
    await reportFailure(
      limit ?? 'error',
      limit === 'timeout'
        ? '실행 시간 한도를 넘겼습니다'
        : limit === 'max_turns'
          ? `최대 턴(${maxTurns})에 닿았습니다`
          : stripLogTag(reason(e, 'AI 실행 중 오류가 났습니다'), logTag),
    );
    return;
  } finally {
    concurrent.leave();
  }

  // WP-1313: 테스트 실행이 되돌릴 수 없는 쓰기를 멈췄으면 모델이 표지를 빠뜨렸거나 답을 비워도 질문으로 남긴다 — 멈춘 쓰기를 아무도 확인하지
  // 않은 채 「끝났다」로 보이지 않게. 멈춘 쓰기 목록을 함께 보내 답을 받으면 그 쓰기만 허락한다.
  if (paused.length > 0) {
    logTrace('question', snap);
    const question = asking ? (splitQuestion(asking) ?? asking) : '';
    // WP-3622·WP-3626: 다시 묻는 까닭(askedAgain)과 확인하지 못한 쓰기 안내(note)는 코드가 만든 질문에도 모델 질문에도 맨 앞에 둔다.
    // WP-3621: 그 길이도 앞에 쓴 글(used)로 세어 한도를 넘지 않게 한다.
    const head = askedAgain + note();
    const ask: QuestionBuilder = question ? modelQuestion(question) : pausedQuestion;
    await report(true, (shown, left, used) => head + ask(shown, left, used + head.length), true, paused);
    return;
  }
  if (!text) {
    logTrace('no_text', snap);
    await report(false, `${note()}AI가 결과를 만들지 못했습니다`);
    return;
  }
  // WP-1311: 본문이 확인을 받으라고 해 쓰기를 멈춘 회차 — 표지를 떼고 질문으로 보고해 이슈 챗에 답변 대기 글로 남긴다.
  // WP-1408(리뷰): 표지·「정해 주세요」 절은 그 질문 조각에서 본다(뒤에 짧은 맺음이 와도 질문을 잃지 않게). 질문이면 그 조각을 결과 글로 보고한다.
  const question = splitQuestion(asking);
  // WP-1408: 표지 없이 진행 여부를 묻는 결과(아래 처리)도 질문 — 실행 기록의 결말도 question 으로 남긴다.
  // 표지 없는 물음은 마지막 조각(text)만 본다 — 앞 조각의 물음은 모델이 스스로 묻고 이어서 일을 한 서술일 수 있다.
  const decision = hasDecisionSection(asking);
  const unmarked = question == null && !decision && looksLikeUnmarkedQuestion(text);
  logTrace(question != null || decision || unmarked ? 'question' : 'ok', snap);
  // WP-3626: 모델이 쓴 질문에도 확인하지 못한 쓰기 안내를 앞에 붙인다 — 아래 세 질문 경로가 함께 쓴다.
  // WP-3631: 안내가 없는 질문도 챗 글 한도에 맞춘다 — 테스트 실행은 API 가 앞에 붙이는 머리말까지 계산한다.
  const reportQuestion = (body: string) => report(true, withNote(note(), body, test ? TEST_LABEL : ''), true);
  if (question != null) {
    await reportQuestion(question || asking);
    return;
  }
  // WP-1408: 모델이 표지 없이 진행 여부를 물은 회차 — 질문으로 보고하지 않으면 사람의 답(「진행」)이 이어 처리(쓰기 도구 있음)가 아니라
  // 이슈 챗 AI(쓰기 도구 없음)로 간다. 첫 줄에 표지를 붙인 것과 같게 질문으로 보고한다(표지는 어차피 떼고 보고하므로 원문 그대로 question 으로).
  // 「정해 주세요」 절이 있는 결과는 아래 그 경로로 같은 질문이 된다.
  if (unmarked) {
    console.warn('[run-recurring] 표지 없이 진행 여부를 묻는 결과 — 질문으로 보고합니다', { issueKey: p.issueKey, runId: p.runId });
    await reportQuestion(text);
    return;
  }
  // WP-1376: 사용자가 정해야 할 항목을 결과 맨 끝 「정해 주세요」 절에 적은 회차 — 결과 전체를 그대로 질문으로 보고한다(같은 질문 경로로 답을 받아
  // 이어 처리가 답이 고른 항목만 처리한다). 이어 처리 결과도 같은 규칙이라, 다시 물으면 질문으로 다시 남고 절이 없으면 질문이 닫힌 채로 끝난다.
  if (decision) await reportQuestion(asking);
  else await report(true, text);
}

// WP-1408(리뷰): 표지(`[확인 필요]`)나 「정해 주세요」 절이 든 마지막 조각 — 없으면 undefined(호출부가 결과 글을 쓴다).
function questionChunk(chunks: string[]): string | undefined {
  for (let k = chunks.length - 1; k >= 0; k--) {
    if (splitQuestion(chunks[k]) != null || hasDecisionSection(chunks[k])) return chunks[k];
  }
  return undefined;
}

// WP-1407: 실행 기록 로그의 결말 — 성공(ok)·질문(question)·시간 초과·최대 턴·비정상 종료(not_ok)·오류·답 없음(no_text).
type TraceOutcome = 'ok' | 'question' | 'timeout' | 'max_turns' | 'not_ok' | 'error' | 'no_text';

// WP-1407: 줄 대기 — API 가 회차를 보낸 시각(occurredAt) - 회차 시각(runAt). 둘 다 API 시계라 파드 시계 차이와 무관하다. 읽을 수 없으면 null, 음수는 0.
export function queueWaitMs(occurredAt: string, runAt: string): number | null {
  const sent = Date.parse(occurredAt);
  const due = Date.parse(runAt);
  if (!Number.isFinite(sent) || !Number.isFinite(due)) return null;
  return Math.max(0, sent - due);
}

// WP-1407: 이 파드에서 지금 도는 반복 실행 — AI 별 동시 실행 수를 센다. 각 실행은 도는 동안 본 같은 AI 동시 실행 수의 최댓값(peak)을 갖는다.
interface ActiveRun {
  agentId: number;
  peak: number;
}
const activeRuns = new Set<ActiveRun>();

// 같은 AI 동시 실행 카운터에 들어간다 — 들어올 때 이 AI 로 도는 실행 모두(먼저 시작한 쪽 포함)의 최댓값을 올린다. others() = peak - 1(자기 제외).
function enterAgent(agentId: number): { others: () => number; leave: () => void } {
  const entry: ActiveRun = { agentId, peak: 0 };
  activeRuns.add(entry);
  const same = [...activeRuns].filter((r) => r.agentId === agentId);
  for (const r of same) r.peak = Math.max(r.peak, same.length);
  return {
    others: () => Math.max(0, entry.peak - 1),
    leave: () => {
      activeRuns.delete(entry);
    },
  };
}

// WP-1407: 오류 문구 앞의 내부 로그 태그(agent:issue.recurring_run:<key>:<id>)를 뗀다 — 이슈 챗에 사람이 읽는 사유만 남게.
function stripLogTag(msg: string, logTag: string): string {
  return msg.startsWith(logTag) ? msg.slice(logTag.length).trim() || msg : msg;
}

// 최종 답변 첫 줄이 질문 표지로 시작하면 표지를 뗀 나머지를 돌려준다(아니면 null). 표지 뒤가 비면 빈 문자열 — 호출부가 원문을 쓴다.
// 모델이 표지를 굵게·제목·코드로 감싸도(`**[확인 필요]**`, `# [확인 필요]`) 질문으로 본다 — 놓치면 멈춘 쓰기를 아무도 확인하지 않는다.
export function splitQuestion(text: string): string | null {
  const [first = '', ...rest] = text.trimStart().split('\n');
  const head = first.replace(/^[#>*_`\s]+/, '');
  if (!head.startsWith(RECURRING_QUESTION_MARKER)) return null;
  const tail = head.slice(RECURRING_QUESTION_MARKER.length).replace(/^[*_`\s]+/, '');
  return [tail, ...rest].join('\n').trim();
}

// WP-1408: 받침 글자의 종성 번호(가=0 … ㄹ=8, ㅄ=18, ㅆ=20). 한글 음절이 아니면 -1.
function jong(ch: string | undefined): number {
  const code = (ch ?? '').charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? code % 28 : -1;
}

// WP-1408: 진행 확인 어미 — 「-ㄹ까요」(진행해도 될까요·진행할까요·넣을까요·올릴까요·괜찮을까요 등 받침 ㄹ 글자 + 까요)와 「원하시나요」.
// 「될까요·할까요」만 보면 「사이클에 넣을까요?」 같은 꼴의 물음을 놓친다.
function hasConfirmEnding(s: string): boolean {
  if (s.includes('원하시나요')) return true;
  for (let i = s.indexOf('까요'); i > 0; i = s.indexOf('까요', i + 1)) {
    if (jong(s[i - 1]) === 8) return true;
  }
  return false;
}

// WP-1408(리뷰): 진행 확인이 아닌 「-ㄹ까요」 — 권유(어떨까요)·이유 물음(왜 …까요)·추측(…일까요, 있을까요·없을까요, 했을까요처럼 과거 받침 ㅆ + 을까요).
function isRhetorical(sentence: string): boolean {
  if (/왜|어떨까요|어떠할까요|어떠실까요|일까요/.test(sentence)) return true;
  for (let i = sentence.indexOf('을까요'); i > 0; i = sentence.indexOf('을까요', i + 1)) {
    const j = jong(sentence[i - 1]);
    if (j === 20 || j === 18) return true;
  }
  return false;
}

// 끝에 붙은 닫는 괄호·따옴표·마침표·느낌표·마크다운 강조·이모지·공백 — 물음표를 보기 전에 걷어 낸다.
const TRAILING_NOISE = /[\s)）」』"'”’.。!！*_`\p{Extended_Pictographic}️‍]+$/u;

// 결과의 마지막 절 제목이 「제안」인가 — 제안 절은 참고용이라 질문이 아니다(시스템 프롬프트). 절 제목은 마크다운 제목(#)이나 한 줄 굵은 글씨.
function endsInSuggestionSection(text: string): boolean {
  // 굵은 줄이 물음표로 끝나면(「**이 제안대로 … 넣을까요?**」) 제목이 아니라 물음이다.
  const headings = text
    .split('\n')
    .filter((l) => /^\s*(?:#{1,6}\s+\S|\*\*[^*]+\*\*\s*:?\s*$)/.test(l))
    .filter((l) => /^\s*#/.test(l) || !/[?？]\s*\**\s*:?\s*$/.test(l));
  return /제안/.test(headings.at(-1) ?? '');
}

// WP-1408: 표지(`[확인 필요]`) 없이 사람에게 진행 여부를 묻는 결과인가. 오탐을 줄이려 마지막 문단이 물음표로 끝나고, 그 마지막 문장이 진행 확인
// 어미이며 권유·이유·추측 물음이 아닐 때만 질문으로 본다. 마지막 절이 「제안」이면 질문이 아니다. 본문 속(인용 등) 물음표는 보지 않는다.
export function looksLikeUnmarkedQuestion(text: string): boolean {
  if (endsInSuggestionSection(text)) return false;
  const paragraphs = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const last = (paragraphs.at(-1) ?? '').replace(TRAILING_NOISE, '');
  if (!/[?？]$/.test(last)) return false;
  // 마지막 문장 — 끝 물음표 앞에서 가장 가까운 문장 끝(. ! ? 줄바꿈) 뒤.
  const body = last.slice(0, -1);
  const cut = Math.max(...['.', '!', '?', '。', '？', '！', '\n'].map((c) => body.lastIndexOf(c)));
  const sentence = last.slice(cut + 1);
  return hasConfirmEnding(sentence) && !isRhetorical(sentence);
}

// WP-3622: 허락을 거둔 질문의 쓰기를 다시 묻는 까닭.
const LATER_RUN_NOTE = '앞 질문 뒤에 다른 실행이 돌아, 그 실행이 이 일을 이미 했을 수 있습니다. 이미 했는지 확인하고 답해 주세요.\n\n';

// WP-1313·WP-3621: 코드가 만드는 질문 — 멈춘 쓰기 목록·뺀 수·진행 물음. 모델 답이 비었으면 이것만 남긴다. left 는 글 길이나 20건 상한 때문에 뺀 쓰기 수.
// 뺀 쓰기를 「처리하지 않는다」고 단정하지 않는다 — 지우기 말고는 도구 이름과 건수만 견주어 코드가 막아 주지 못한다. 다시 실행하라고도 하지
// 않는다 — 같은 앞쪽 쓰기부터 다시 물어, 이미 보낸 메일을 또 보내게 된다.
function pausedQuestion(shown: PausedAction[], left: number): string {
  const leftOut = left > 0 ? `\n- 외 ${left}건은 한 번에 다 묻지 못해 ${LEFT_OUT_NOTICE}. 필요하면 따로 처리해 주세요.` : '';
  return (
    `지금 실행이라 아래 되돌릴 수 없는 쓰기는 하지 않고 멈춰 두었습니다.\n${actionLines(shown)}${leftOut}\n\n` +
    `진행해도 될까요? 답하시면 이 쓰기만 이어서 처리합니다.`
  );
}

// WP-3621·WP-3626: 모델이 쓴 질문 — 늘 코드가 만든 목록을 앞에 두고, 모델 글은 남는 자리만큼 줄여 뒤에 참고로 붙인다. 모델이 받는 사람·대상을
// 틀리거나 빠뜨려도 코드는 글이 맞는지 판정할 수 없어, 한 건이어도 목록을 붙인다. 모델 글을 앞에 두면 잘린 마크다운(닫히지 않은 코드 블록 등)이
// 목록을 삼킬 수 있다. 모델 글에는 뺀 쓰기도 적혀 있을 수 있어 참고용이라고 밝힌다.
function modelQuestion(question: string): QuestionBuilder {
  const inert = inertText(question);
  return (shown, left, used) => {
    const head = `${pausedQuestion(shown, left)}\n\nAI 가 남긴 글(참고용 — 답하시면 처리하는 쓰기는 위 목록입니다)\n\n`;
    return head + clipQuestion(inert, Math.max(MODEL_QUESTION_MIN_CHARS, QUESTION_MAX_CHARS - used - head.length));
  };
}

// WP-3596: 멈춘 일정 지우기의 범위 — 모델이 쓴 질문에 범위가 빠져도 누른 사람이 얼마나 지워지는지 알고 답하게 멈춘 쓰기 기록에서 적는다.
// 긴 질문은 API 가 뒤를 자르므로 앞에 붙인다. 멈춘 일정 지우기가 없으면 빈 글.
function deleteScopeNote(lines: (string | undefined)[]): string {
  const shown = lines.filter((l) => l != null);
  return shown.length ? `삭제할 일정의 범위\n${shown.join('\n')}\n\n` : '';
}

// 쓰기마다의 범위 줄 — 입력과 같은 길이·순서이고, 범위를 적지 않는 쓰기는 undefined. 질문을 줄여 다시 만들 때 일정을 다시 읽지 않게 따로 만든다(WP-3621).
// WP-3602: 번호만으로는 무엇을 지우는지 알 수 없어 일정 제목을 함께 적는다. 여러 건은 함께 읽는다.
async function deleteScopeLines(
  paused: PausedAction[],
  getEvent: (eventId: number) => Promise<unknown>,
): Promise<(string | undefined)[]> {
  return Promise.all(
    paused.map(async ({ tool, args }) => {
      if (tool !== 'delete_event' || args?.scope == null) return undefined; // 인자 없는 기록(옛 기록)은 범위를 지어내지 않는다
      const at = args.occurrenceDate;
      // 회차 시작시각은 UTC 로 올 수 있어 한국 시각으로 적는다. 시간대가 없으면 실제로 지울 때와 같게 한국 시각으로 읽는다.
      const occurrence = typeof at === 'string' && hasOccurrence(at) ? ` · ${formatKst(normalizeTimezone(at))} 회차` : '';
      const notice = DELETE_SCOPE_NOTICE[args.scope as keyof typeof DELETE_SCOPE_NOTICE] || ' (이 일정 하나만 삭제됩니다)';
      const title = await shownEventTitle(args.eventId, getEvent);
      const name = title ? `「${title}」(일정 #${args.eventId})` : `일정 #${args.eventId}`;
      return `- ${name}${occurrence}${notice}`;
    }),
  );
}

// 질문에 적는 일정 제목 길이 상한.
const EVENT_TITLE_SHOWN_CHARS = 60;
// WP-3602: 제목 조회를 기다리는 상한 — 조회에는 요청 시간 상한이 없어, 응답이 없으면 결과 보고가 나가지 못한다.
const EVENT_TITLE_TIMEOUT_MS = 5_000;

// 상한 안에 끝나지 않으면 undefined. 타이머는 어느 쪽이 이기든 치우고, 늦게 온 거절은 race 가 받아 처리되지 않은 거절로 남지 않는다.
async function withinTitleTimeout(lookup: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), EVENT_TITLE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookup, expired]);
  } finally {
    clearTimeout(timer);
  }
}

// WP-3602: 질문에 적을 일정 제목 — 읽지 못하면(5초 안에 답이 없는 것 포함) 빈 글(번호만 적고 보고는 그대로 나간다). 제목은 바깥 사람(초대를 보낸 쪽)도 쓸 수 있어
// 한 줄·60자로 줄이고(낫표는 감싸는 표시와 겹쳐 뺀다), 마크다운 기호는 역슬래시로, `@` 는 전각으로 바꿔 서식·멘션이 되지 않게 한다.
// `&` 도 막는다 — 문자 참조(`https&#58;//`)로 적은 주소가 링크가 된다. 방향 제어 문자(U+202E 등)와 보이지 않는 제어 문자는 먼저 뺀다 — 뒤에
// 적는 삭제 범위가 뒤집혀 보이거나, 주소 사이에 끼어 아래 치환을 비켜 간다. 이모지를 잇는 U+200D(가족 이모지 등)는 둔다.
// 주소는 역슬래시를 푼 글에서도 링크가 되므로(remark-gfm) `://` 의 쌍점과 `www.` 의 점도 전각으로 바꾼다.
// 줄이기를 먼저 해야 역슬래시가 중간에 잘리지 않는다.
async function shownEventTitle(eventId: unknown, getEvent: (eventId: number) => Promise<unknown>): Promise<string> {
  if (typeof eventId !== 'number') return '';
  try {
    const title = ((await withinTitleTimeout(getEvent(eventId))) as { title?: unknown } | undefined)?.title;
    if (typeof title !== 'string') return '';
    const shown = clip(oneLine(stripHiddenChars(title).replace(/[「」]/g, '')), EVENT_TITLE_SHOWN_CHARS)
      .replace(/[\\`*_~[\]<>&]/g, '\\$&')
      .replace(/@/g, '＠');
    return breakBareUrls(shown);
  } catch {
    return '';
  }
}

// 멈춘 쓰기 인자를 질문 글에 보일 때의 길이 상한 — 무엇을 하려 했는지 알아볼 만큼만.
const PAUSED_ARGS_SHOWN_CHARS = 200;

// WP-1313: 멈춘 쓰기가 있는 테스트 실행이 중간에 끝났을 때 남기는 질문 — 끝난 사유와 멈춘 쓰기(사람 말 이름·도구 이름·인자 요약)를 적고
// 진행해도 될지 묻는다. 답하면 이어 처리가 이 쓰기만 허락받아 실행한다.
export function endedEarlyQuestion(why: string, shown: PausedAction[], left: number): string {
  return `실행이 중간에 끝났습니다(${why}). 그 전에 ${pausedQuestion(shown, left)}`;
}

// 확인하지 못한 쓰기 안내에 적는 줄 수·인자 길이 — 뒤에 붙는 질문이 잘리지 않게 짧게.
const UNCONFIRMED_MAX = 5;
const UNCONFIRMED_ARGS_CHARS = 100;

// WP-3613: 앞 질문에서 확인을 받으려던 쓰기 중 성공이 확인되지 않은 것. 답이 거절했을 수도, 호출 중에 끊겨 실행됐을 수도 있어 「허락했다」
// 「하지 않았다」로 단정하지 않는다. 이름만 보는 도구는 성공한 호출의 인자가 바뀌었으면 어느 것인지 알 수 없어 그 도구의 것을 모두 적는다. 없으면 빈 글.
function unconfirmedNote(asked: PausedAction[], done: PausedAction[]): string {
  let left = [...asked];
  const unmatched: PausedAction[] = [];
  for (const d of done) {
    // 지우기는 게이트와 같은 규칙(takePermit)으로, 이름만 보는 도구는 인자가 똑같을 때만 어느 것인지 안다.
    const known = checksTarget(d.tool) || left.some((a) => a.tool === d.tool && isDeepStrictEqual(a.args, d.args));
    if (!known || !takePermit(left, d.tool, d.args)) unmatched.push(d);
  }
  const hints: string[] = [];
  for (const tool of new Set(unmatched.map((d) => d.tool))) {
    const same = left.filter((a) => a.tool === tool).length;
    const ran = unmatched.filter((d) => d.tool === tool).length;
    if (ran >= same) {
      left = left.filter((a) => a.tool !== tool);
    } else hints.push(`(\`${tool}\` 은 아래 ${same}건 중 ${ran}건이 실행됐지만 어느 것인지 알 수 없습니다)`);
  }
  if (left.length === 0) return '';
  const rest = left.length > UNCONFIRMED_MAX ? `\n- 외 ${left.length - UNCONFIRMED_MAX}건` : '';
  return (
    `앞 질문에서 확인을 받으려던 쓰기 중 실행을 마쳤는지 확인하지 못한 것입니다. 다시 하려면 이미 처리됐는지 먼저 확인하세요.\n` +
    `${actionLines(left.slice(0, UNCONFIRMED_MAX), UNCONFIRMED_ARGS_CHARS)}${rest}${hints.length ? `\n${hints.join('\n')}` : ''}\n\n`
  );
}

// WP-3626: 인자 요약(바깥 사람이 쓴 글이 섞인다)을 링크·멘션이 되지 않는 글로 — 인라인 코드로 감싸면 링크가 만들어지지 않는다. 백틱은 코드를
// 일찍 닫으므로 바꾸고, 서버는 코드 안의 <@id> 도 멘션으로 읽으므로(<# 참조도 같이) 기호를 전각으로 바꾼다. 메일 주소의 @ 는 그대로 둔다.
// 보이지 않는 문자는 받는 사람이 뒤집혀 보이게 하거나 아래 치환을 비켜 가므로 먼저 뺀다. 길이는 늘리지 않는다.
function inertArgs(shown: string): string {
  return inertTokens(shown).replace(/`/g, "'");
}

// 인자 요약과 모델 글이 함께 쓰는 치환 — 보이지 않는 문자(줄바꿈·탭은 남는다)를 먼저 빼고 멘션·참조 토큰을 깬다. 길이는 늘리지 않는다.
function inertTokens(text: string): string {
  return stripHiddenChars(text).replace(/<@/g, '<＠').replace(/<#/g, '<＃');
}

// WP-3626: 목록 뒤에 붙는 모델 글(멈춘 쓰기 내용을 옮겨 적을 수 있다)을 링크·멘션이 되지 않게 — 코드로 감싸지 않으므로 링크 문법(`](`·`]:`·`<http:…>`)과
// 맨 주소(`://`·`www.`)를 깬다. 문자 참조(`https&#58;//`)·역슬래시(`www\.`)는 화면에서 풀린 뒤 맨 주소 링크가 되므로 `&`·`\` 도 전각으로 바꾼다.
// 길이가 늘 수 있어 줄이기(clip) 전에 한 번만 적용한다.
function inertText(text: string): string {
  const unlinked = inertTokens(text)
    .replace(/&(?=#?\w+;)/g, '＆')
    .replace(/\\(?=[:/.])/g, '＼')
    .replace(/<(?=[a-z][a-z0-9+.-]*:)/gi, '＜')
    .replace(/\]\(/g, '] (')
    .replace(/\]:/g, '] :');
  return breakBareUrls(unlinked);
}

// 맨 주소가 링크가 되지 않게 쌍점과 점을 전각으로 바꾼다 — 일정 제목(shownEventTitle)과 모델 글이 함께 쓴다.
function breakBareUrls(text: string): string {
  return text.replace(/:\/\//g, '：//').replace(/(www)\./gi, '$1．');
}

// WP-3626: 멈춘 쓰기가 없는 질문 앞에 확인하지 못한 쓰기 안내를 붙인다. 한도를 넘으면 API 가 뒤를 자르므로 글을 줄인다. 안내가 없으면
// API 머리말(label)까지 챗 글 한도에 들게 줄인다(WP-3631) — 한도 이하인 글은 그대로다. 「정해 주세요」 절 제목이 첫 줄이면 머리말이 제목 줄에
// 붙어 답을 받은 이어 처리가 절을 알아보지 못하므로 안내 한 줄을 앞에 둔다.
function withNote(note: string, text: string, label: string): string {
  // 안내가 앞에 있으면 절 제목이 첫 줄일 수 없다.
  if (note) return note + clipQuestion(text, QUESTION_MAX_CHARS - note.length);
  const max = CHAT_BODY_MAX - label.length;
  const body = clipQuestion(text, max);
  if (!label || !hasDecisionSection(body) || hasDecisionSection(label + body)) return body;
  return TEST_LEAD_LINE + clipQuestion(text, max - TEST_LEAD_LINE.length);
}

// 쓰기 목록 — 사람 말 이름·도구 이름·인자 요약.
function actionLines(actions: PausedAction[], maxArgs = PAUSED_ARGS_SHOWN_CHARS): string {
  const lines = actions.slice(0, PAUSED_ACTIONS_MAX).map((a) => {
    const label = TEST_GATED_LABELS[a.tool];
    const shown = a.args && Object.keys(a.args).length ? `\`${inertArgs(shownArgs(a.args, maxArgs))}\`` : '';
    return `- ${label ? `${label} (\`${a.tool}\`)` : `\`${a.tool}\``}${shown ? ` ${shown}` : ''}`;
  });
  return lines.join('\n');
}

// WP-3621: 인자 요약에서 긴 글을 줄여 보는 길이 — 메일 본문 등을 먼저 끝까지 줄이고, 그래도 넘칠 때만 목록(받는 사람 등)에 적는 개수를 줄인다.
const ARGS_TEXT_STEPS = [120, 60, 30, 10];
const ARGS_LIST_STEPS = [Infinity, 10, 5, 3, 2, 1, 0];
// 이보다 짧은 글(일시 등)은 줄이지 않는다 — 「2026-12-2…」처럼 잘리면 뜻을 잃는다.
const ARGS_SHORT_CHARS = 30;
// 긴 글이어도 이 길이까지만 줄이는 값 — 제목과 반복 규칙(얼마나 자주·언제까지인지가 뒤에 온다).
const ARGS_MIN_CHARS: Readonly<Record<string, number>> = { subject: 30, title: 30, recurrenceRule: 80 };

// 요약에 적는 순서 — 끝에서 잘려도 받는 사람·참석자(목록)와 제목이 먼저 남고, 긴 글이 먼저 잘리게 한다.
function argRank([key, v]: [string, unknown]): number {
  if (Array.isArray(v)) return 0;
  if (key === 'subject' || key === 'title') return 1;
  return typeof v === 'string' && v.length > ARGS_SHORT_CHARS && !(key in ARGS_MIN_CHARS) ? 3 : 2;
}

// WP-3621: 인자 요약 — 앞에서부터 자르면 본문이 앞에 올 때 받는 사람이 안 보인다. 가려진 받는 사람에게도 「진행」 한 번에 나가므로 받는 사람을
// 가장 나중에 줄이고, 줄이면 몇 개가 더 있는지 적는다. 긴 글을 다 줄여도 max 를 넘으면 그 두 배까지 쓴다 — 받는 사람·일정 번호·일시를 가리는 것보다
// 줄이 길어져 한 질문에 담는 쓰기가 줄어드는 편이 안전하다.
function shownArgs(args: Record<string, unknown>, max: number): string {
  const json = JSON.stringify(args);
  if (json.length <= max) return json;
  const entries = Object.entries(args).sort((a, b) => argRank(a) - argRank(b));
  const fit = (list: [string, unknown][], chars: number, items: number) =>
    JSON.stringify(Object.fromEntries(list.map(([k, v]) => [k, fitValue(v, Math.max(chars, ARGS_MIN_CHARS[k] ?? 0), items)])));
  for (const chars of ARGS_TEXT_STEPS) {
    const shown = fit(entries, chars, Infinity);
    if (shown.length <= max) return shown;
  }
  // 목록·제목·짧은 값(번호·일시)이 모두 들 때까지 목록을 줄이고, 긴 글은 남는 자리만큼 적는다.
  const limit = max * 2;
  const shortest = Math.min(...ARGS_TEXT_STEPS);
  const head = entries.filter((e) => argRank(e) < 3);
  const items = ARGS_LIST_STEPS.find((n) => fit(head, shortest, n).length <= limit) ?? 0;
  return clip(fit(entries, shortest, items), limit);
}

// 값 안의 글과 목록을 줄인다 — 수·참거짓은 그대로. 목록의 글(메일 주소·아이디)은 자르지 않는다: 도메인이 가려지면 누구인지 알 수 없다.
function fitValue(v: unknown, chars: number, items: number): unknown {
  if (typeof v === 'string') return v.length <= ARGS_SHORT_CHARS ? v : clip(v, chars);
  if (Array.isArray(v)) {
    const shown = v.slice(0, items).map((x) => (typeof x === 'string' ? x : fitValue(x, chars, items)));
    return v.length > items ? [...shown, `외 ${v.length - items}개`] : shown;
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fitValue(x, chars, items)]));
  return v;
}
