// WP-989: 반복 회차 실행 — recurring 프로필·전용 지시문으로 돌리고, 결과(성공·실패)를 API 내부 보고로 돌려주는지 검증한다.
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 인-프로세스 러너·MCP 서버를 모킹 — 호출 인자만 검증(LLM/네트워크 미실행).
// WP-1407: runRecurring 은 collect 대신 stream 을 쓴다 — 기존 테스트가 runSdkCollect 로 정한 라인을 runSdkStream 이 그대로 흘리게 잇는다.
// 이벤트를 흘린 뒤 실패(시간 초과)하는 경우는 테스트가 runSdkStream 을 직접 바꾼다.
vi.mock('./sdk-runner.js', () => {
  const runSdkCollect = vi.fn().mockResolvedValue([]);
  const runSdkStream = vi.fn((input: unknown, onLine: (line: string) => void) => ({
    done: Promise.resolve(runSdkCollect(input)).then((lines: string[] | undefined) => {
      for (const l of lines ?? []) onLine(l);
    }),
    kill: () => {},
  }));
  return { runSdkCollect, runSdkStream };
});
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./sdk-mcp-server.js', () => ({
  buildInProcessWorkplaceMcpServer: vi.fn(() => ({ __sentinel: 'workplace-mcp' })),
}));

import { AxiosError, AxiosHeaders } from 'axios';
import { hasDecisionSection } from './decision-section.js';
import { looksLikeUnmarkedQuestion, REPORT_RETRY_DELAYS_MS, runRecurring } from './run-recurring.js';
import { runSdkCollect, runSdkStream } from './sdk-runner.js';
import { RunnerLimitError } from './runner-limit.js';
import { log } from '../logger.js';
import { buildInProcessWorkplaceMcpServer } from './sdk-mcp-server.js';
import { buildTools, gateRecurringTestTools, type HostBridge } from '../mcp/tools.js';
import { RECURRING_RUN_SYSTEM_PROMPT, RECURRING_TEST_RUN_SYSTEM_PROMPT } from './system-prompt.js';
import { AGENT_INSTRUCTIONS_HEADER } from './agent-instructions.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import type { IssueRecurringRunPayload } from '../types/issue-events.js';

const payload: IssueRecurringRunPayload = {
  projectKey: 'P1',
  issueKey: 'P1-3',
  issueId: 3,
  issueTitle: '매일 정리',
  actor: { id: 7, username: 'owner', kind: 'HUMAN' },
  assignees: [{ id: 201, username: 'my-ai', kind: 'AGENT' }],
  occurredAt: '2026-09-21T14:13:20Z',
  actingAgentId: 201,
  ownerUserId: 7,
  tenantId: 5,
  runId: '3-1790000000',
  runAt: '2026-09-21T23:13:20+09:00',
  round: 2,
  recurrence: { rrule: 'FREQ=DAILY', time: '23:13' },
  issueBody: '오늘 할 일을 정리해 줘',
};

// 테넌트 스코프 클라이언트(withOnBehalfOfTenant)는 별도 객체로 — 도구 대행·결과 보고가 스코프 쪽으로 가는지 본다.
// WP-1368: 지시 조회(toolClient().getMember)는 기본 「지시 없음」 — instructions 를 주면 그 지시를 돌려준다.
function client(
  credential: unknown | Error = { provider: 'anthropic', token: 'tk', model: null },
  instructions: string | null = null,
  // WP-3602: 일정 제목 조회(toolClient().getEvent) — 기본은 읽을 수 없음(번호만 적는다).
  getEvent: ReturnType<typeof vi.fn> = vi.fn().mockRejectedValue(new Error('404')),
) {
  const member = () => ({ getMember: vi.fn().mockResolvedValue({ userId: 201, instructions }), getEvent });
  const scoped = {
    reportRecurringRun: vi.fn().mockResolvedValue(undefined),
    toolClient: vi.fn(member),
  };
  const c = {
    getProviderCredential:
      credential instanceof Error ? vi.fn().mockRejectedValue(credential) : vi.fn().mockResolvedValue(credential),
    reportRecurringRun: vi.fn().mockResolvedValue(undefined),
    toolClient: vi.fn(member),
    withOnBehalfOfTenant: vi.fn(() => scoped),
    scoped,
  };
  return c as unknown as WorkplaceApiClient & {
    reportRecurringRun: ReturnType<typeof vi.fn>;
    withOnBehalfOfTenant: ReturnType<typeof vi.fn>;
    scoped: typeof scoped;
  };
}

// API 응답 오류 — status 가 없으면 응답 없이 끊긴 요청(네트워크 오류)이다.
function axiosError(status: number | undefined): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError(
    status ? `Request failed with status code ${status}` : 'socket hang up',
    status ? 'ERR_BAD_RESPONSE' : 'ECONNRESET',
    config,
    undefined,
    status ? { status, statusText: '', headers: {}, config, data: {} } : undefined,
  );
}

// 기다리지 않는 sleep — 요청한 간격만 기록한다.
const noSleep = () => vi.fn((_ms: number) => Promise.resolve());

const resultLine = (subtype: string, result: string) => JSON.stringify({ type: 'result', subtype, result });

// 질문 글의 목록 끝 물음과 모델 글 머리말 — 여러 describe 가 함께 본다.
const END = '진행해도 될까요? 답하시면 이 쓰기만 이어서 처리합니다.';
const AI_NOTE = 'AI 가 남긴 글(참고용 — 답하시면 처리하는 쓰기는 위 목록입니다)';

describe('runRecurring', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('성공 — 최종 답변을 ok:true 로 보고하고, recurring 프로필·전용 프롬프트·회차 지시문으로 돈다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '## 오늘 정리\n- 3건')]);
    const c = client();
    await runRecurring(payload, { client: c });

    expect(c.getProviderCredential).toHaveBeenCalledWith(201);
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: '## 오늘 정리\n- 3건' });
    const input = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(input.systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
    expect(input.userMessage).toContain('2회차');
    expect(input.userMessage).toContain('오늘 할 일을 정리해 줘');
    // MCP 서버는 recurring 프로필로 만든다.
    // 도구는 소유자(7) 대행 + 이벤트 테넌트(5) 스코프 클라이언트 — 홈 AI 채팅과 같은 대행. LLM 자격은 비서(201).
    expect(c.withOnBehalfOfTenant).toHaveBeenCalledWith(5);
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0]).toMatchObject({
      profile: 'recurring',
      onBehalfOfId: 7,
      client: c.scoped,
    });
    expect(input.userId).toBe(7);
    // WP-1816: 주인(7) 대행 ≠ 실행 AI(201) — 사람 신원이라 add_issue_chat 을 싣지 않는다.
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0]).toMatchObject({ recurringSelfIdentity: false });
  });

  // WP-1816: AI 가 자기 자신으로 도는 반복(주인 id === 실행 AI id)은 add_issue_chat 을 싣는다.
  it('도구 신원이 AI 자신이면 recurringSelfIdentity 를 true 로 넘긴다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '정리')]);
    const c = client();
    await runRecurring({ ...payload, ownerUserId: 201 }, { client: c });
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0]).toMatchObject({ recurringSelfIdentity: true });
  });

  // WP-1312: 질문에 소유자가 답해 보낸 이어 처리 — 회차와 같은 AI 자격·소유자 대행·recurring 프로필·프롬프트로 돌고, 이어 처리 지시문을 쓰며,
  // 결과는 이어 처리 runId 로 같은 보고 경로에 돌려준다. 또 확인이 필요하면 다시 question:true.
  it('이어 처리(followUp) — 같은 신원·권한·프로필로 돌고 이어 처리 runId 로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '채널에 초안을 올렸습니다')]);
    const c = client();
    const followUp = {
      ...payload,
      runId: '3-f991',
      followUp: { question: '초안을 채널에 올릴까요?', answer: '올려 줘' },
    };
    await runRecurring(followUp, { client: c });

    expect(c.getProviderCredential).toHaveBeenCalledWith(201);
    expect(c.withOnBehalfOfTenant).toHaveBeenCalledWith(5);
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-f991', ok: true, message: '채널에 초안을 올렸습니다' });
    const input = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(input.systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
    expect(input.userId).toBe(7);
    expect(input.userMessage).toContain('초안을 채널에 올릴까요?');
    expect(input.userMessage).toContain('올려 줘');
    expect(input.userMessage).not.toContain('2회차 실행');
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0]).toMatchObject({
      profile: 'recurring',
      onBehalfOfId: 7,
      client: c.scoped,
    });
  });

  it('이어 처리가 또 확인이 필요하면 question:true 로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '[확인 필요] 받는 사람을 누구로 할까요?')]);
    const c = client();
    await runRecurring({ ...payload, runId: '3-f991', followUp: { question: 'q', answer: 'a' } }, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-f991',
      ok: true,
      message: '받는 사람을 누구로 할까요?',
      question: true,
    });
  });

  // WP-1311: 본문이 확인을 받으라고 해 쓰기를 멈춘 회차는 첫 줄 표지를 떼고 question:true 로 보고한다(API 가 질문 글로 남긴다).
  it('최종 답변이 질문 표지로 시작하면 표지를 떼고 question:true 로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '[확인 필요]\n김대리에게 주간 보고 메일을 보낼까요?')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-1790000000',
      ok: true,
      message: '김대리에게 주간 보고 메일을 보낼까요?',
      question: true,
    });
  });

  it('표지를 굵게·제목으로 감싸도 질문으로 보고, 같은 줄의 나머지는 남긴다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '## **[확인 필요]** 메일 발송 확인\n보낼까요?')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-1790000000',
      ok: true,
      message: '메일 발송 확인\n보낼까요?',
      question: true,
    });
  });

  it('표지가 첫 줄이 아니면 질문이 아니다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '## 정리\n- [확인 필요] 항목 없음')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: '## 정리\n- [확인 필요] 항목 없음' });
  });

  // WP-1376: 결과 맨 끝 「정해 주세요」 절에 항목이 있으면 결과 전체를 그대로 질문으로 보고한다(`[확인 필요]` 와 같은 질문 경로).
  it('결과 맨 끝 「정해 주세요」 절에 항목이 있으면 결과 전체를 question:true 로 보고한다', async () => {
    const body = '## 오늘 정리\n- 메일 3건 분류\n\n## 정해 주세요\n1. 거래처 견적 메일에 회신할까요? (회신 / 보류)';
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', body)]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: body, question: true });
  });

  it('이어 처리 결과가 다시 「정해 주세요」로 물으면 question:true, 절 없이 끝나면 질문이 아니다', async () => {
    const again = '답에서 고른 항목을 알 수 없어 처리하지 않았습니다.\n\n### 정해 주세요\n1. 회신할까요, 보류할까요?';
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', again)]);
    const c = client();
    await runRecurring({ ...payload, runId: '3-f991', followUp: { question: 'q', answer: '음' } }, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-f991', ok: true, message: again, question: true });

    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '하지 않았습니다.')]);
    const c2 = client();
    await runRecurring({ ...payload, runId: '3-f992', followUp: { question: 'q', answer: '넘어가' } }, { client: c2 });
    expect(c2.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-f992', ok: true, message: '하지 않았습니다.' });
  });

  it('「제안」 절만 있는 결과는 질문이 아니다', async () => {
    const body = '## 오늘 정리\n- 메일 3건 분류\n\n## 제안\n1. 거래처 메일을 따로 폴더로 모으면 좋겠습니다';
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', body)]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: body });
  });

  it('실행이 실패로 끝나면 ok:false 로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('error_max_turns', '')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, expect.objectContaining({ runId: '3-1790000000', ok: false }));
  });

  it('러너가 던지면(타임아웃 등) 사유와 함께 ok:false', async () => {
    vi.mocked(runSdkCollect).mockRejectedValue(new Error('timeout after 300000ms\nstack...'));
    const c = client();
    await runRecurring(payload, { client: c });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ runId: '3-1790000000', ok: false });
    // 일반 오류는 첫 줄을 사유로, 실행 기록 요약을 함께 싣는다.
    expect(body.message).toMatch(/^timeout after 300000ms — 걸린 시간 \d+초 \/ 한도 30분 · 줄 대기 0초\n모델 호출 0회 · 도구 호출 0회 · 마지막 단계: 모델 응답 대기 \d+초$/);
  });

  it('결과가 비면 ok:false', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '   ')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(
      201,
      3,
      expect.objectContaining({ ok: false, message: 'AI가 결과를 만들지 못했습니다' }),
    );
  });

  // WP-1368: 이 AI 의 지시는 실행 AI(201) 자신을 테넌트 스코프 클라이언트로 조회해 시스템 프롬프트 맨 뒤에 붙인다.
  it('지시가 있으면 systemPrompt 끝에 지시 블록, 없으면 기존 상수 그대로', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    const c = client(undefined, '결과는 세 줄로 요약한다');
    await runRecurring(payload, { client: c });
    expect(c.scoped.toolClient).toHaveBeenCalledWith(201);
    const withInstr = vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt as string;
    expect(withInstr.startsWith(RECURRING_RUN_SYSTEM_PROMPT)).toBe(true);
    expect(withInstr).toContain(AGENT_INSTRUCTIONS_HEADER);
    expect(withInstr.endsWith('\n\n결과는 세 줄로 요약한다')).toBe(true);

    await runRecurring(payload, { client: client() });
    expect(vi.mocked(runSdkCollect).mock.calls[1][0].systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
  });

  it('지시 조회가 실패해도 지시 없이 실행하고 결과를 보고한다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    const c = client();
    c.scoped.toolClient.mockReturnValue({ getMember: vi.fn().mockRejectedValue(new Error('500')), getEvent: vi.fn() });
    await runRecurring(payload, { client: c });
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: 'ok' });
  });

  it('자격 증명을 못 가져오면 실행하지 않고 ok:false', async () => {
    const c = client(new Error('401'));
    await runRecurring(payload, { client: c });
    expect(runSdkCollect).not.toHaveBeenCalled();
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, expect.objectContaining({ ok: false }));
  });

  it('보고 호출이 끝내 실패해도 던지지 않는다 — 정한 횟수만큼 다시 보낸 뒤 그만둔다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    const c = client();
    c.scoped.reportRecurringRun.mockRejectedValue(axiosError(undefined));
    await expect(runRecurring(payload, { client: c, sleep: noSleep() })).resolves.toBeUndefined();
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledTimes(REPORT_RETRY_DELAYS_MS.length + 1);
  });

  // WP-1118: 결과 보고가 일시 오류로 실패하면 쉬었다 다시 보낸다 — 한 번만 보내면 성공한 회차가 30분 뒤 실패로 세졌다.
  it('일시 오류(응답 없음·5xx·408·429)면 같은 본문으로 다시 보내 성공한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '## 정리')]);
    const c = client();
    c.scoped.reportRecurringRun
      .mockRejectedValueOnce(axiosError(undefined))
      .mockRejectedValueOnce(axiosError(503))
      .mockRejectedValueOnce(axiosError(408))
      .mockRejectedValueOnce(axiosError(429))
      .mockResolvedValueOnce(undefined);
    await runRecurring(payload, { client: c, sleep: noSleep() });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledTimes(5);
    for (const call of c.scoped.reportRecurringRun.mock.calls) {
      expect(call).toEqual([201, 3, { runId: '3-1790000000', ok: true, message: '## 정리' }]);
    }
  });

  it('권한·잘못된 요청(4xx)이나 axios 가 아닌 오류면 다시 보내지 않는다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    for (const err of [axiosError(403), axiosError(400), new TypeError('boom')]) {
      const c = client();
      const sleep = noSleep();
      c.scoped.reportRecurringRun.mockRejectedValue(err);
      await runRecurring(payload, { client: c, sleep });
      expect(c.scoped.reportRecurringRun).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  });

  it('다시 보내기 전 간격은 2초부터 2분까지 차례로 늘고, 흔들림은 ±20% 안이다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    const c = client();
    c.scoped.reportRecurringRun.mockRejectedValue(axiosError(502));
    const sleep = noSleep();
    await runRecurring(payload, { client: c, sleep, random: () => 0.5 });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2_000, 5_000, 15_000, 30_000, 60_000, 120_000]);

    const c2 = client();
    c2.scoped.reportRecurringRun.mockRejectedValueOnce(axiosError(502)).mockResolvedValueOnce(undefined);
    const lo = noSleep();
    await runRecurring(payload, { client: c2, sleep: lo, random: () => 0 });
    expect(lo.mock.calls).toEqual([[1_600]]);
    const c3 = client();
    c3.scoped.reportRecurringRun.mockRejectedValueOnce(axiosError(502)).mockResolvedValueOnce(undefined);
    const hi = noSleep();
    await runRecurring(payload, { client: c3, sleep: hi, random: () => 0.999999 });
    expect(hi.mock.calls[0][0]).toBe(2_400);
  });
});

describe('runRecurring — 테넌트 없음', () => {
  it('tenantId 가 없으면 스코프 없이 기본 클라이언트로 대행·보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    const c = client();
    await runRecurring({ ...payload, tenantId: null }, { client: c });
    expect(c.withOnBehalfOfTenant).not.toHaveBeenCalled();
    expect(c.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: 'ok' });
  });
});

// WP-1313: 「지금 실행」(테스트 실행, issue.recurring_test_run) — recurring-test 프로필로 돌고, 도구 래퍼가 멈춘 되돌릴 수 없는 쓰기를
// 질문과 함께 보고한다. 테스트 질문의 이어 처리는 그 멈춘 쓰기만 허락받는다.
describe('runRecurring — 테스트 실행', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const testRun = { ...payload, runId: '3-t1790000000123', round: undefined };

  // 실행 중 도구 래퍼가 멈춘 쓰기를 알린 것처럼 — MCP 서버에 넘긴 호스트 브리지로 onProposal 을 부른 뒤 최종 답변을 낸다.
  function runWithPaused(final: string, paused: Array<{ tool: string; args: Record<string, unknown> }>) {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      for (const a of paused) bridge?.onProposal({ actionType: a.tool, summary: '', params: a.args });
      return [resultLine('success', final)];
    });
  }

  it('recurring-test 프로필·테스트 지시문으로 돌고, 멈춘 쓰기가 없으면 결과를 그대로 보고한다', async () => {
    runWithPaused('## 정리\n- 3건', []);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });

    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp).toMatchObject({ profile: 'recurring-test', onBehalfOfId: 7, client: c.scoped, recurringPermits: [] });
    expect(mcp.hostBridge).toBeDefined();
    const input = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(input.userMessage).toContain('[이벤트: issue.recurring_test_run]');
    // WP-2290: 「지금 실행」은 전용 시스템 프롬프트로 돈다(정기 회차 프롬프트에는 「지금 실행」 규칙이 없다).
    expect(input.systemPrompt).toBe(RECURRING_TEST_RUN_SYSTEM_PROMPT);
    expect(input.userMessage).toContain('「지금 실행」');
    expect(input.userMessage).not.toContain('테스트 실행');
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-t1790000000123', ok: true, message: '## 정리\n- 3건' });
  });

  it('메일 보내기를 멈췄으면 질문으로, 멈춘 쓰기와 함께 보고한다', async () => {
    const mail = { accountId: 3, to: ['boss@x.com'], subject: '주간 보고' };
    runWithPaused('[확인 필요] 주간 보고 메일을 팀장님께 보낼까요?', [{ tool: 'send_mail', args: mail }]);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-t1790000000123',
      ok: true,
      message:
        '지금 실행이라 아래 되돌릴 수 없는 쓰기는 하지 않고 멈춰 두었습니다.\n' +
        '- 메일 보내기 (`send_mail`) `{"accountId":3,"to":["boss@x.com"],"subject":"주간 보고"}`\n\n' +
        `${END}\n\n${AI_NOTE}\n\n` +
        '주간 보고 메일을 팀장님께 보낼까요?',
      question: true,
      pausedActions: [{ tool: 'send_mail', args: mail }],
    });
  });

  it('멈췄는데 모델이 표지를 빠뜨리거나 답을 비워도 질문으로 보고한다', async () => {
    runWithPaused('메일 초안을 준비했습니다', [{ tool: 'send_mail', args: {} }]);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    const first = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(first).toMatchObject({ question: true, pausedActions: [{ tool: 'send_mail', args: {} }] });
    expect(first.message).toContain('- 메일 보내기 (`send_mail`)\n');
    expect(first.message.endsWith(`${AI_NOTE}\n\n메일 초안을 준비했습니다`)).toBe(true);

    runWithPaused('', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
    const c2 = client();
    await runRecurring(testRun, { client: c2 }, { test: true });
    const body = c2.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ ok: true, question: true, pausedActions: [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }] });
    expect(body.message).toContain('delete_event');
    expect(body.message).toContain('지금 실행이라 아래 되돌릴 수 없는 쓰기는 하지 않고');
  });

  // WP-3596: 모델이 질문에 범위를 빠뜨려도 누른 사람이 얼마나 지워지는지 알고 답하게 — 멈춘 쓰기 기록에서 범위를 적는다.
  it('WP-3596: 일정 지우기를 멈췄으면 질문 앞에 삭제 범위를 적는다', async () => {
    runWithPaused('[확인 필요] 주간 회의를 지울까요?', [
      { tool: 'delete_event', args: { eventId: 7, scope: 'ALL' } },
      { tool: 'delete_event', args: { eventId: 8, scope: 'THIS_AND_FOLLOWING', occurrenceDate: '2026-06-14T23:00:00Z' } },
      { tool: 'delete_event', args: { eventId: 9, scope: 'THIS', occurrenceDate: '2026-06-15T08:00:00' } },
      { tool: 'send_mail', args: { subject: '취소 안내' } },
    ]);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(report.pausedActions).toHaveLength(4);
    const [scope, question] = report.message.split('지금 실행이라');
    expect(scope).toBe(
      '삭제할 일정의 범위\n' +
        '- 일정 #7 (반복 일정이면 시리즈 전체가 삭제됩니다)\n' +
        '- 일정 #8 · 2026-06-15(월) 08:00 KST 회차 (반복 일정이면 이 회차와 그 뒤 회차가 모두 삭제됩니다)\n' +
        '- 일정 #9 · 2026-06-15(월) 08:00 KST 회차 (이 일정 하나만 삭제됩니다)\n\n',
    );
    for (const id of [7, 8, 9]) expect(question).toContain(`"eventId":${id},`);
    expect(question).toContain('`{"subject":"취소 안내"}`');
    expect(question.endsWith(`${AI_NOTE}\n\n주간 회의를 지울까요?`)).toBe(true);
  });

  // WP-3602: 번호만으로는 무엇을 지우는지 알 수 없다 — 도구와 같은 신원으로 제목을 읽어 함께 적는다.
  const ownerRun = { ...testRun, runByOwner: true };
  const eventsTitled = (titles: Record<number, unknown>) => vi.fn(async (id: number) => ({ id, title: titles[id] }));
  const clientWithEvents = (getEvent: ReturnType<typeof vi.fn>) => client(undefined, null, getEvent);

  // 삭제 범위 뒤에 멈춘 쓰기 목록과 모델 글이 붙은 질문 글(WP-3626). lines 는 목록 줄의 인자 요약.
  const withList = (scope: string, lines: string[], final: string) =>
    `삭제할 일정의 범위\n${scope}\n\n지금 실행이라 아래 되돌릴 수 없는 쓰기는 하지 않고 멈춰 두었습니다.\n` +
    lines.map((args) => `- 일정 지우기 (\`delete_event\`) \`${args}\`\n`).join('') +
    `\n${END}\n\n${AI_NOTE}\n\n${final}`;
  const ONE_DELETE = withList('- 일정 #7 (이 일정 하나만 삭제됩니다)', ['{"eventId":7,"scope":"THIS"}'], '지울까요?');

  it('WP-3602: 삭제 범위 목록에 일정 제목을 함께 적는다', async () => {
    runWithPaused('[확인 필요] 지울까요?', [
      { tool: 'delete_event', args: { eventId: 7, scope: 'ALL' } },
      { tool: 'delete_event', args: { eventId: 8, scope: 'THIS', occurrenceDate: '2026-06-14T23:00:00Z' } },
    ]);
    const getEvent = eventsTitled({ 7: '주간 회의', 8: '주간 회의' });
    const c = clientWithEvents(getEvent);
    await runRecurring(ownerRun, { client: c }, { test: true });

    expect(c.scoped.toolClient).toHaveBeenCalledWith(7);
    expect(getEvent.mock.calls).toEqual([[7], [8]]);
    expect(c.scoped.reportRecurringRun.mock.calls[0][2].message).toBe(
      withList(
        '- 「주간 회의」(일정 #7) (반복 일정이면 시리즈 전체가 삭제됩니다)\n' +
          '- 「주간 회의」(일정 #8) · 2026-06-15(월) 08:00 KST 회차 (이 일정 하나만 삭제됩니다)',
        ['{"eventId":7,"scope":"ALL"}', '{"eventId":8,"scope":"THIS","occurrenceDate":"2026-06-14T23:00:00Z"}'],
        '지울까요?',
      ),
    );
  });

  it.each([
    ['조회가 실패하면', vi.fn().mockRejectedValue(new Error('404'))],
    ['제목이 비었으면', eventsTitled({ 7: ' \n 「」 ' })],
    ['제목이 문자열이 아니면', eventsTitled({ 7: 12 })],
    ['응답이 없으면', vi.fn().mockResolvedValue(undefined)],
  ])('WP-3602: %s 번호만 적고 보고는 그대로 나간다', async (_name, getEvent) => {
    runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
    const c = clientWithEvents(getEvent);
    await runRecurring(ownerRun, { client: c }, { test: true });
    expect(getEvent).toHaveBeenCalledWith(7);
    expect(c.scoped.reportRecurringRun.mock.calls[0][2].message).toBe(ONE_DELETE);
  });

  // 제목은 바깥 사람(초대를 보낸 쪽)도 쓴다 — 질문 글을 깨거나 누구를 부르지 않게 한다.
  it.each([
    ['마크다운·멘션·줄바꿈을 막는다', '[긴급]\n**확인** @kim 「끝」', '\\[긴급\\] \\*\\*확인\\*\\* ＠kim 끝'],
    ['나머지 기호도 막는다', 'a\\b `c` _d_ <e>', 'a\\\\b \\`c\\` \\_d\\_ \\<e\\>'],
    ['물결표를 막는다(취소선)', '워크숍 3~4일차, 5~6 조', '워크숍 3\\~4일차, 5\\~6 조'],
    ['주소를 링크로 만들지 않는다', 'https://x.io WWW.x.io www.y', 'https：//x.io WWW．x.io www．y'],
    ['문자 참조로 적은 주소도 링크로 만들지 않는다', 'https&#58;//evil.example/login www&#46;evil.example', 'https\\&#58;//evil.example/login www\\&#46;evil.example'],
    ['방향 제어·보이지 않는 문자를 뺀다', '회의\u202e\u2066 h\u200bttps:\u200b//x.io\u0007\tw\u200dww.y', '회의 https：//x.io\twww．y'],
    ['합쳐진 이모지는 그대로 둔다', '👨\u200d👩\u200d👧 가족 모임 👩🏽\u200d💻', '👨\u200d👩\u200d👧 가족 모임 👩🏽\u200d💻'],
    ['60자를 넘으면 줄인다', '가'.repeat(61), `${'가'.repeat(60)}…`],
    ['줄인 뒤에 막는다', '*'.repeat(61), `${'\\*'.repeat(60)}…`],
  ])('WP-3602: 일정 제목의 %s', async (_name, title, shown) => {
    runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
    const c = clientWithEvents(eventsTitled({ 7: title }));
    await runRecurring(ownerRun, { client: c }, { test: true });
    expect(c.scoped.reportRecurringRun.mock.calls[0][2].message).toContain(`- 「${shown}」(일정 #7) (`);
  });

  // 조회가 끝나지 않아도 결과 보고는 나가야 한다 — 상한(5초)을 넘기면 번호만 적는다. 늦게 온 거절도 처리되지 않은 채 남지 않는다.
  it('WP-3602: 제목 조회가 끝나지 않으면 5초 뒤 번호만 적고 보고한다', async () => {
    vi.useFakeTimers();
    try {
      runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
      let rejectLate: (e: Error) => void = () => {};
      const getEvent = vi.fn(() => new Promise((_resolve, reject) => (rejectLate = reject)));
      const c = clientWithEvents(getEvent);
      const run = runRecurring(ownerRun, { client: c }, { test: true });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(getEvent).toHaveBeenCalled();
      expect(c.scoped.reportRecurringRun).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(c.scoped.reportRecurringRun.mock.calls[0]?.[2].message).toBe(ONE_DELETE);
      await run;
      rejectLate(new Error('socket hang up'));
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('WP-3602: 제목을 읽었으면 상한 타이머를 남기지 않는다', async () => {
    vi.useFakeTimers();
    try {
      runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
      await runRecurring(ownerRun, { client: clientWithEvents(eventsTitled({ 7: '주간 회의' })) }, { test: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('WP-3602: 일정 지우기가 없으면 일정을 읽지 않는다', async () => {
    runWithPaused('[확인 필요] 보낼까요?', [{ tool: 'send_mail', args: { subject: 's' } }]);
    const getEvent = vi.fn();
    await runRecurring(ownerRun, { client: clientWithEvents(getEvent) }, { test: true });
    expect(getEvent).not.toHaveBeenCalled();
  });

  // 대행받는 사람의 개인 일정 제목이 다른 구성원의 실행으로 이슈 챗에 저절로 실리지 않게 한다. AI 자신의 신원이면 대행이 아니다.
  it.each([
    ['다른 구성원이 누르면 번호만', { runByOwner: false }, false],
    ['누른 사람을 모르면 번호만', {}, false],
    ['AI 자신의 신원이면 제목도', { runByOwner: false, ownerUserId: testRun.actingAgentId }, true],
  ])('WP-3602: %s 적는다', async (_name, over, titled) => {
    runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }]);
    const getEvent = eventsTitled({ 7: '병원 진료' });
    const c = clientWithEvents(getEvent);
    await runRecurring({ ...testRun, ...over }, { client: c }, { test: true });
    expect(getEvent).toHaveBeenCalledTimes(titled ? 1 : 0);
    expect(c.scoped.reportRecurringRun.mock.calls[0][2].message).toContain(titled ? '- 「병원 진료」(일정 #7) (' : '- 일정 #7 (');
  });

  it('WP-3602: 빈 회차는 적지 않는다', async () => {
    runWithPaused('[확인 필요] 지울까요?', [{ tool: 'delete_event', args: { eventId: 7, scope: 'ALL', occurrenceDate: '' } }]);
    const c = clientWithEvents(eventsTitled({}));
    await runRecurring(ownerRun, { client: c }, { test: true });
    expect(c.scoped.reportRecurringRun.mock.calls[0][2].message).toContain('- 일정 #7 (반복 일정이면');
  });

  // 멈춘 쓰기가 있는데 실행이 비정상으로 끝나면(최대 턴·시간 초과·오류) 실패로 버리지 않고 질문으로 — 답하면 그 쓰기만 이어 처리한다.
  it('멈춘 뒤 최대 턴 등으로 비정상 종료하면 실패가 아니라 멈춘 쓰기와 함께 질문으로 보고한다', async () => {
    const mail = { subject: '주간 보고' };
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      bridge?.onProposal({ actionType: 'send_mail', summary: '', params: mail });
      return [resultLine('error_max_turns', '')];
    });
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ runId: '3-t1790000000123', ok: true, question: true, pausedActions: [{ tool: 'send_mail', args: mail }] });
    expect(body.message).toContain('실행이 중간에 끝났습니다(AI 실행이 정상적으로 끝나지 않았습니다 — 걸린 시간');
    expect(body.message).toContain('메일 보내기 (`send_mail`)');
    expect(body.message).toContain('그 전에 지금 실행이라 아래 되돌릴 수 없는 쓰기는 하지 않고');
    expect(body.message).toContain('주간 보고');
  });

  it('멈춘 뒤 러너가 던져도(시간 초과) 사유를 적은 질문으로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      bridge?.onProposal({ actionType: 'delete_event', summary: '', params: { eventId: 7, scope: 'THIS' } });
      throw new Error('timeout after 300000ms\nstack...');
    });
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ ok: true, question: true, pausedActions: [{ tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } }] });
    expect(body.message).toContain('실행이 중간에 끝났습니다(timeout after 300000ms — 걸린 시간');
    expect(body.message).toContain('일정 지우기 (`delete_event`)');
    expect(body.message).toContain('- 일정 #7 (이 일정 하나만 삭제됩니다)');
  });

  it('멈춘 쓰기 없이 비정상 종료한 테스트 실행은 그대로 실패로 보고한다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('error_max_turns', '')]);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ runId: '3-t1790000000123', ok: false });
    // 테스트 실행은 회차 시각이 없어 줄 대기를 적지 않는다.
    expect(body.message).toMatch(/^AI 실행이 정상적으로 끝나지 않았습니다 — 걸린 시간 \d+초 \/ 한도 30분\n/);
  });

  it('테스트 질문의 이어 처리는 그 질문이 멈춘 쓰기만 허락받고, 허락된 쓰기를 지시문에 보인다', async () => {
    runWithPaused('보냈습니다', []);
    const c = client();
    const followUp = {
      ...testRun,
      runId: '3-f77',
      followUp: {
        question: '주간 보고 메일을 보낼까요?',
        answer: '보내 줘',
        permittedActions: [{ tool: 'send_mail', args: { subject: '주간 보고' } }],
      },
    };
    await runRecurring(followUp, { client: c }, { test: true });
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0]).toMatchObject({
      profile: 'recurring-test',
      recurringPermits: [{ tool: 'send_mail', args: { subject: '주간 보고' } }],
    });
    const msg = vi.mocked(runSdkCollect).mock.calls[0][0].userMessage;
    expect(msg).toContain('[이벤트: issue.recurring_test_run · 이어 처리]');
    expect(msg).toContain('send_mail {"subject":"주간 보고"}');
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-f77', ok: true, message: '보냈습니다' });
  });

  // WP-2291: 직접 실행(FREQ=MANUAL) 일정의 「지금 실행」은 정기 회차처럼 — 쓰기를 멈추지 않는 recurring 프로필·정기 프롬프트.
  // WP-2293: 맡긴 사람이 직접 누른 것(runByOwner true)일 때만 그렇다 — 아니면 아래 gated 테스트들.
  it('직접 실행 + runByOwner true 는 recurring 프로필·브리지 없음·정기 프롬프트로, 멈춤 경로 없이 돈다', async () => {
    runWithPaused('## 정리\n- 3건', []);
    const c = client();
    const manual = { ...testRun, runByOwner: true, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' } };
    await runRecurring(manual, { client: c }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring');
    expect(mcp.hostBridge).toBeUndefined();
    expect(mcp.recurringPermits).toBeUndefined();
    const input = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(input.systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
    expect(input.userMessage).toContain('[이벤트: issue.recurring_test_run]');
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-t1790000000123', ok: true, message: '## 정리\n- 3건' });
  });

  // WP-2293: runByOwner 가 없으면(옛 API) 맡긴 사람인지 알 수 없다 — fail-closed 로 막는다.
  it('직접 실행 + runByOwner 없음(옛 API)은 recurring-test 로 막힌다', async () => {
    runWithPaused('ok', []);
    const manual = { ...testRun, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' } };
    await runRecurring(manual, { client: client() }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring-test');
    expect(mcp.hostBridge).toBeDefined();
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt).toBe(RECURRING_TEST_RUN_SYSTEM_PROMPT);
  });

  // WP-2293: 맡긴 사람이 아닌 구성원의 「지금 실행」 — 막히고, 지시문이 gated 머리말·테스트 규칙을 쓰며, 멈춘 쓰기를 질문으로 보고한다.
  it('직접 실행 + runByOwner false 는 recurring-test·브리지·테스트 규칙이고, 멈춘 쓰기를 pausedActions 로 보고한다', async () => {
    const mail = { to: 'a@b.c', subject: '주간 보고' };
    runWithPaused('[확인 필요] 주간 보고 메일을 보낼까요?', [{ tool: 'send_mail', args: mail }]);
    const c = client();
    const manual = { ...testRun, runByOwner: false, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' } };
    await runRecurring(manual, { client: c }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring-test');
    expect(mcp.hostBridge).toBeDefined();
    const input = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(input.systemPrompt).toBe(RECURRING_TEST_RUN_SYSTEM_PROMPT);
    expect(input.userMessage).toContain('맡긴 사람이 아닌 구성원');
    expect(input.userMessage).toContain('되돌릴 수 없는 쓰기(');
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(
      201,
      3,
      expect.objectContaining({ ok: true, question: true, pausedActions: [{ tool: 'send_mail', args: mail }] }),
    );
  });

  // 리뷰(WP-2291): 이어 처리의 rrule 은 답할 때의 일정 — 일정 있는 「지금 실행」의 멈춤 질문 뒤 직접 실행으로 바꿔 답해도 막힘을 유지한다.
  it('직접 실행으로 바뀐 뒤라도 멈춘 쓰기(permittedActions)가 있는 이어 처리는 recurring-test 로 막힌 채 돈다', async () => {
    runWithPaused('보냈습니다', []);
    const c = client();
    const followUp = {
      ...testRun,
      runId: '3-f78',
      recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' },
      followUp: {
        question: '주간 보고 메일을 보낼까요?',
        answer: '보내 줘',
        permittedActions: [{ tool: 'send_mail', args: { subject: '주간 보고' } }],
      },
    };
    await runRecurring(followUp, { client: c }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp).toMatchObject({
      profile: 'recurring-test',
      recurringPermits: [{ tool: 'send_mail', args: { subject: '주간 보고' } }],
    });
    expect(mcp.hostBridge).toBeDefined();
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt).toBe(RECURRING_TEST_RUN_SYSTEM_PROMPT);
  });

  // WP-2293: 이어 처리에도 runByOwner 가 실린다 — 맡긴 사람이 자기 테스트 질문에 답했다면(true) 허락 목록이 없거나 비어도 다시 막지 않는다.
  it.each([
    ['허락 목록 없음', { question: 'q', answer: 'a' }],
    ['허락 목록 비어 있음', { question: 'q', answer: 'a', permittedActions: [] }],
  ])('직접 실행 이어 처리 + runByOwner true — %s 이면 recurring 프로필·브리지 없음', async (_name, followUp) => {
    runWithPaused('ok', []);
    const c = client();
    const run = { ...testRun, runByOwner: true, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' }, runId: '3-f79', followUp };
    await runRecurring(run, { client: c }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring');
    expect(mcp.hostBridge).toBeUndefined();
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt).toBe(RECURRING_RUN_SYSTEM_PROMPT);
  });

  // 허락 목록이 하나라도 남은 이어 처리는 맡긴 사람이어도 막는다(WP-2291 보호 유지).
  it('직접 실행 이어 처리 + runByOwner true 라도 허락 목록이 있으면 recurring-test 로 막힌다', async () => {
    runWithPaused('ok', []);
    const followUp = { question: 'q', answer: 'a', permittedActions: [{ tool: 'send_mail', args: {} }] };
    const run = { ...testRun, runByOwner: true, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' }, runId: '3-f79', followUp };
    await runRecurring(run, { client: client() }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring-test');
    expect(mcp.hostBridge).toBeDefined();
  });

  // runByOwner 가 없거나 false(다른 구성원·정기 회차 이어 처리·옛 API)인 직접 실행 이어 처리는 막힌다.
  it.each([[undefined], [false]])('직접 실행 이어 처리 + runByOwner %s 이면 recurring-test 로 막힌다', async (owner) => {
    runWithPaused('ok', []);
    const followUp = { question: 'q', answer: 'a', permittedActions: [] };
    const run = { ...testRun, runByOwner: owner, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' }, runId: '3-f79', followUp };
    await runRecurring(run, { client: client() }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring-test');
    expect(mcp.hostBridge).toBeDefined();
  });

  it('직접 실행 + runByOwner true 이어 처리 없음은 recurring 프로필로 돈다', async () => {
    runWithPaused('ok', []);
    const run = { ...testRun, runByOwner: true, recurrence: { rrule: 'FREQ=MANUAL', time: '00:00' } };
    await runRecurring(run, { client: client() }, { test: true });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring');
    expect(mcp.hostBridge).toBeUndefined();
  });

  it('정기 회차는 호스트 브리지·허락 없이 recurring 프로필로 돈다', async () => {
    runWithPaused('ok', []);
    await runRecurring(payload, { client: client() });
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(mcp.profile).toBe('recurring');
    expect(mcp.hostBridge).toBeUndefined();
    expect(mcp.recurringPermits).toBeUndefined();
  });
});

// WP-1407: 반복 상한(대화형과 따로)·실행 기록(로그·실패 글 요약)·같은 AI 동시 실행 수.
describe('runRecurring — 반복 상한·실행 기록', () => {
  const ENV_KEYS = [
    'WORKPLACE_AI_RECURRING_TIMEOUT_MS',
    'WORKPLACE_AI_RECURRING_MAX_TURNS',
    'WORKPLACE_AI_TIMEOUT_MS',
    'WORKPLACE_AI_MAX_TURNS',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(runSdkStream).mockClear();
    vi.mocked(log.info).mockClear();
    vi.mocked(log.warn).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.restoreAllMocks();
  });

  // 러너에 넘긴 상한 — Claude 러너는 runSdkStream 입력(SdkRunInput)에 그대로 싣는다.
  async function limitsPassed(): Promise<{ timeoutMs: number; maxTurns: number }> {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', 'ok')]);
    await runRecurring(payload, { client: client() });
    const input = vi.mocked(runSdkStream).mock.calls.at(-1)![0];
    return { timeoutMs: input.timeoutMs, maxTurns: input.maxTurns };
  }

  // Claude SDK 라인 — assistant 메시지(도구 호출 하나)와 그 도구 결과.
  const assistantTool = (name: string, input: unknown = { secret: 'arg-value' }) =>
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name, input }], usage: { input_tokens: 100, output_tokens: 20 } },
    });
  const toolResult = () => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: '본문' }] } });

  // 라인을 흘린 뒤 err 로 실패하는 스트림 — 시간 초과처럼 끝나기 전에 받은 이벤트가 기록에 남는지 본다.
  function streamThenFail(lines: string[], err: Error) {
    vi.mocked(runSdkStream).mockImplementationOnce((_i, onLine) => ({
      done: (async () => {
        for (const l of lines) onLine(l);
        throw err;
      })(),
      kill: () => {},
    }));
  }

  it('env 가 없으면 반복 상한 30분·60턴이다', async () => {
    expect(await limitsPassed()).toEqual({ timeoutMs: 1_800_000, maxTurns: 60 });
  });

  it('WORKPLACE_AI_RECURRING_* 로 덮어쓰고, 대화형 env 는 반복에 영향이 없다', async () => {
    process.env.WORKPLACE_AI_RECURRING_TIMEOUT_MS = '1234';
    process.env.WORKPLACE_AI_RECURRING_MAX_TURNS = '7';
    process.env.WORKPLACE_AI_TIMEOUT_MS = '1';
    process.env.WORKPLACE_AI_MAX_TURNS = '2';
    expect(await limitsPassed()).toEqual({ timeoutMs: 1234, maxTurns: 7 });
  });

  it.each(['', 'abc', '0', '-5'])('잘못된 값(%j)이면 기본값', async (bad) => {
    process.env.WORKPLACE_AI_RECURRING_TIMEOUT_MS = bad;
    process.env.WORKPLACE_AI_RECURRING_MAX_TURNS = bad;
    expect(await limitsPassed()).toEqual({ timeoutMs: 1_800_000, maxTurns: 60 });
  });

  it('시간 초과 — 사람 말 사유·걸린 시간·한도·줄 대기·호출 요약을 보고하고 내부 문구는 싣지 않는다', async () => {
    streamThenFail(
      [assistantTool('mcp__workplace__list_issues'), toolResult(), assistantTool('mcp__workplace__update_issue'), toolResult()],
      new RunnerLimitError('timeout', 'agent:issue.recurring_run:P1-3:201 timeout after 1800000ms'),
    );
    const c = client();
    // 회차 시각보다 12분 3초 늦게 보냈다 — 줄 대기.
    await runRecurring({ ...payload, occurredAt: '2026-09-21T14:25:23Z' }, { client: c });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body.ok).toBe(false);
    expect(body.message).toContain('실행 시간 한도를 넘겼습니다');
    expect(body.message).toContain('걸린 시간');
    expect(body.message).toContain('한도 30분');
    expect(body.message).toContain('줄 대기 12분 3초');
    // 같은 AI 동시 실행 수는 사용자 글에 싣지 않는다 — API 줄이 겹침을 막아 잡음이다(로그에만 남긴다).
    expect(body.message).not.toContain('함께 돈');
    expect(body.message).toContain('모델 호출 2회');
    expect(body.message).toContain('도구 호출 2회(list_issues 1, update_issue 1)');
    expect(body.message).toContain('마지막 단계: 모델 응답 대기');
    expect(body.message).not.toContain('timeout after');
    expect(body.message).not.toContain('agent:issue');

    // 실패 기록 로그 — warn, 숫자·이름만.
    const [, event, fields] = vi.mocked(log.warn).mock.calls.find((c) => c[1] === 'recurring_run_trace')!;
    expect(event).toBe('recurring_run_trace');
    expect(fields).toMatchObject({ outcome: 'timeout', modelCalls: 2, toolCalls: 2, waitMs: 723_000, lastStep: 'model_wait' });
    expect(JSON.stringify(fields)).not.toContain('arg-value');
  });

  // 리뷰: stream 경로에서도 제공자 오류(success + is_error, WP-1347)를 성공 결과로 남기지 않고, 원인 문구를 사유에 싣는다.
  // 러너(runSdkStream)는 그때 「<logTag> result is_error: <원인>」으로 던진다(sdk-runner.test.ts) — 여기서는 그 오류를 받은 회차의 보고를 본다.
  it('제공자 오류 result 면 ok:false, 사유에 원인 문구(로그 태그 없이)', async () => {
    streamThenFail(
      [JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: '401 invalid x-api-key' })],
      new Error('agent:issue.recurring_run:P1-3:201 result is_error: 401 invalid x-api-key'),
    );
    const c = client();
    await runRecurring(payload, { client: c });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body.ok).toBe(false);
    expect(body.message).toMatch(/^result is_error: 401 invalid x-api-key — 걸린 시간/);
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledTimes(1);
  });

  it('러너가 던지지 않아도 result 가 is_error 면 성공으로 보고하지 않는다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([
      JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 Overloaded' }),
    ]);
    const c = client();
    await runRecurring(payload, { client: c });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body.ok).toBe(false);
    expect(body.message).toMatch(/^AI 실행이 정상적으로 끝나지 않았습니다/);
  });

  it('최대 턴 — 「최대 턴(60)에 닿았습니다」', async () => {
    streamThenFail([], new RunnerLimitError('max_turns', 'Reached maximum number of turns'));
    const c = client();
    await runRecurring(payload, { client: c });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body.message).toMatch(/^최대 턴\(60\)에 닿았습니다 — /);
  });

  it('성공 회차도 실행 기록 로그를 남기고, 도구 인자·결과·본문은 싣지 않는다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([
      assistantTool('mcp__workplace__list_issues', { query: '비밀-인자' }),
      toolResult(),
      resultLine('success', '## 결과 본문'),
    ]);
    await runRecurring(payload, { client: client() });
    const call = vi.mocked(log.info).mock.calls.find((c) => c[1] === 'recurring_run_trace')!;
    expect(call[2]).toMatchObject({ outcome: 'ok', issueKey: 'P1-3', runId: '3-1790000000', modelCalls: 1, toolCalls: 1, tools: { list_issues: 1 } });
    const json = JSON.stringify(call[2]);
    expect(json).not.toContain('비밀-인자');
    expect(json).not.toContain('결과 본문');
    expect(json).not.toContain('본문');
  });

  it('API 가 보낸 대로 바로 실행한다 — 같은 AI 두 회차가 겹치면 각자 로그에 concurrentSameAgent 1, 다른 AI 면 0', async () => {
    // 실행 기록 로그(warn)에서 runId 로 그 실행의 같은 AI 동시 실행 수를 찾는다 — 사용자 글에는 싣지 않는다.
    const concurrentOf = (runId: string) =>
      vi
        .mocked(log.warn)
        .mock.calls.filter((c) => c[1] === 'recurring_run_trace' && (c[2] as { runId?: string }).runId === runId)
        .map((c) => (c[2] as { concurrentSameAgent?: number }).concurrentSameAgent);
    // 두 실행이 모두 러너를 시작할 때까지 끝내지 않는다 — 서로 기다리지 않고 둘 다 시작하는지도 본다.
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.mocked(runSdkStream).mockImplementation(() => {
      started += 1;
      if (started === 2) release();
      return {
        done: gate.then(() => {
          throw new RunnerLimitError('timeout', 'x timeout after 1ms');
        }),
        kill: () => {},
      };
    });
    const a = client();
    const b = client();
    await Promise.all([
      runRecurring(payload, { client: a }),
      runRecurring({ ...payload, issueId: 4, runId: '4-1790000000' }, { client: b }),
    ]);
    expect(started).toBe(2);
    expect(concurrentOf('3-1790000000')).toEqual([1]);
    expect(concurrentOf('4-1790000000')).toEqual([1]);
    expect(a.scoped.reportRecurringRun.mock.calls[0][2].message).not.toContain('함께 돈');

    vi.mocked(log.warn).mockClear();

    started = 0;
    const c1 = client();
    const c2 = client();
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => (release2 = r));
    vi.mocked(runSdkStream).mockImplementation(() => {
      started += 1;
      if (started === 2) release2();
      return {
        done: gate2.then(() => {
          throw new RunnerLimitError('timeout', 'x timeout after 1ms');
        }),
        kill: () => {},
      };
    });
    await Promise.all([
      runRecurring(payload, { client: c1 }),
      runRecurring({ ...payload, actingAgentId: 202, runId: '3-1790000001' }, { client: c2 }),
    ]);
    expect(concurrentOf('3-1790000000')).toEqual([0]);
    expect(concurrentOf('3-1790000001')).toEqual([0]);
  });

  it('테스트 실행이 멈춘 쓰기가 있는데 시간 초과면 질문 글에 같은 사유(원인·걸린 시간·요약)가 들어간다', async () => {
    vi.mocked(runSdkStream).mockImplementationOnce((_i, onLine) => ({
      done: (async () => {
        const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
        bridge?.onProposal({ actionType: 'send_mail', summary: '', params: { subject: '보고' } });
        onLine(assistantTool('mcp__workplace__send_mail'));
        throw new RunnerLimitError('timeout', 'x timeout after 1ms');
      })(),
      kill: () => {},
    }));
    const c = client();
    await runRecurring({ ...payload, runId: '3-t1', round: undefined }, { client: c }, { test: true });
    const body = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(body).toMatchObject({ ok: true, question: true });
    expect(body.message).toContain('실행이 중간에 끝났습니다(실행 시간 한도를 넘겼습니다 — 걸린 시간');
    expect(body.message).toContain('도구 호출 1회(send_mail 1)');
    expect(body.message).toContain('마지막 단계: 도구 실행 중(send_mail)');
    // 테스트 실행은 회차 시각이 없어 줄 대기를 적지 않는다.
    expect(body.message).not.toContain('줄 대기');
  });
});

// WP-1408: 모델이 `[확인 필요]` 표지 없이 진행 여부를 물으면(「진행해도 될까요?」) 질문으로 보지 않아, 사람의 「진행」이 이어 처리(쓰기 도구 있음)가 아니라
// 이슈 챗 AI(쓰기 도구 없음)로 갔다. 마지막 문단이 물음표 + 진행 확인 어미면 질문으로 보고한다.
describe('looksLikeUnmarkedQuestion', () => {
  it('마지막 문단이 진행 확인 어미 + 물음표면 질문', () => {
    expect(looksLikeUnmarkedQuestion('## 확인\n- WP-12 를 사이클 3에 넣으려 합니다.\n\n진행해도 될까요?')).toBe(true);
    expect(looksLikeUnmarkedQuestion('사이클에 넣을까요?')).toBe(true);
    expect(looksLikeUnmarkedQuestion('초안을 만들었습니다.\n\n채널에 올릴까요?')).toBe(true);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n이대로 괜찮을까요？')).toBe(true);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n**계속 진행할까요?**')).toBe(true);
    expect(looksLikeUnmarkedQuestion('메일 초안을 만들었습니다.\n\n바로 보내기를 원하시나요?')).toBe(true);
  });

  it('본문 속 물음표만 있고 마지막 문단이 서술이면 질문이 아니다', () => {
    expect(looksLikeUnmarkedQuestion('## 정리\n- 「배포는 언제 할까요?」 라는 코멘트가 있었습니다\n\n이상 3건입니다.')).toBe(false);
  });

  // 리뷰: 「제안」 절은 질문이 아니다(시스템 프롬프트) — 그 절 안의 물음은 표지 없는 질문으로 보지 않는다.
  it('마지막 문단이 「제안」 절 안이면 질문이 아니다', () => {
    expect(looksLikeUnmarkedQuestion('## 오늘 정리\n- 3건\n\n## 제안\n\n거래처 메일을 폴더로 모을까요?')).toBe(false);
    expect(looksLikeUnmarkedQuestion('## 오늘 정리\n- 3건\n\n**제안**\n- 거래처 메일을 폴더로 모을까요?')).toBe(false);
  });

  // 리뷰: 「제안」이 든 굵은 물음 줄은 절 제목이 아니다 — 물음표로 끝나는 굵은 줄은 제목으로 보지 않는다.
  it('「제안」이 든 굵은 물음 줄은 제목이 아니라 질문이다', () => {
    expect(looksLikeUnmarkedQuestion('## 오늘 정리\n- 3건\n\n**이 제안대로 WP-12 를 사이클에 넣을까요?**')).toBe(true);
  });

  it('수사적 물음·권유(어떨까요·왜 …까요·…일까요·…했을까요)는 질문이 아니다', () => {
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n다음 주에는 미리 정리해 두는 게 어떨까요?')).toBe(false);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n왜 이번 주에만 늘었을까요?')).toBe(false);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n원인은 배포 지연일까요?')).toBe(false);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n담당자가 미리 알았을까요?')).toBe(false);
  });

  it('끝의 닫는 괄호·따옴표·마침표·이모지·공백을 걷어 내고 물음표를 본다', () => {
    expect(looksLikeUnmarkedQuestion('사이클 「11월 1주」에 넣을까요?」')).toBe(true);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n(진행해도 될까요?)')).toBe(true);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n진행할까요? 🙂 ')).toBe(true);
    expect(looksLikeUnmarkedQuestion('정리했습니다.\n\n"진행해도 될까요?".')).toBe(true);
  });

  it('물음표가 없거나 진행 확인 어미가 없으면 질문이 아니다', () => {
    expect(looksLikeUnmarkedQuestion('사이클에 넣었습니다. 다음 회차에 다시 확인할까요 하는 내용은 없습니다.')).toBe(false);
    expect(looksLikeUnmarkedQuestion('## 오늘 정리\n- 3건\n\n왜 늦어졌는지는 본문에 없습니까?')).toBe(false);
    expect(looksLikeUnmarkedQuestion('')).toBe(false);
  });
});

describe('runRecurring — 표지 없는 질문·결과 글 정리 (WP-1408)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    // 앞 describe(WP-1407)가 runSdkStream 을 mockImplementation 으로 바꾼 채 남긴다 — 처음 구현(collect 라인을 흘림)으로 되돌린다.
    vi.mocked(runSdkStream).mockReset();
    vi.mocked(log.info).mockClear();
    vi.mocked(log.warn).mockClear();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const testRun = { ...payload, runId: '3-t1790000000123', round: undefined };

  it('「지금 실행」 결과가 표지 없이 진행 여부를 물으면 경고를 남기고 question:true 로 보고한다', async () => {
    const body = '## 할 일\n- WP-12 를 사이클 「11월 1주」에 넣으려 합니다.\n\n진행해도 될까요?';
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', body)]);
    const c = client();
    await runRecurring(testRun, { client: c }, { test: true });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: testRun.runId,
      ok: true,
      message: body,
      question: true,
      pausedActions: [{ tool: 'no_permit' }],
    });
    expect(console.warn).toHaveBeenCalled();
    // 실행 기록(WP-1407)의 결말도 질문 — 성공(ok)으로 남지 않는다.
    expect(log.info).toHaveBeenCalledWith('run-recurring', 'recurring_run_trace', expect.objectContaining({ outcome: 'question' }));
  });

  it('정기 회차·이어 처리도 같은 규칙', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '초안을 만들었습니다.\n\n채널에 올릴까요?')]);
    const c = client();
    await runRecurring({ ...payload, runId: '3-f9', followUp: { question: 'q', answer: 'a' } }, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-f9',
      ok: true,
      message: '초안을 만들었습니다.\n\n채널에 올릴까요?',
      question: true,
    });
  });

  it('이미 `[확인 필요]` 로 시작하면 표지를 한 번만 떼고 그대로 질문으로(중복 표지 없음)', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '[확인 필요]\n사이클에 넣을까요?')]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
      runId: '3-1790000000',
      ok: true,
      message: '사이클에 넣을까요?',
      question: true,
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('본문 속 물음표만 있는 정상 결과는 질문이 아니다', async () => {
    const body = '## 정리\n- 「배포는 언제 할까요?」 코멘트에 답했습니다\n\n이상입니다.';
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', body)]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: body });
  });

  it('결과 글은 마지막 도구 뒤의 답만 — 중간 말이 섞이지 않는다', async () => {
    const assistant = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
    vi.mocked(runSdkCollect).mockResolvedValue([
      assistant([
        { type: 'text', text: '먼저 필요한 정보를 조회합니다.' },
        { type: 'tool_use', name: 'get_issue_detail', input: {} },
      ]),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } }),
      assistant([{ type: 'text', text: '## 오늘 정리\n- 3건' }]),
      // 러너가 전체를 이어 붙여 result 에 실어도(opencode) 마지막 답만 쓴다.
      resultLine('success', '먼저 필요한 정보를 조회합니다.\n\n## 오늘 정리\n- 3건'),
    ]);
    const c = client();
    await runRecurring(payload, { client: c });
    expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: '## 오늘 정리\n- 3건' });
    // 리뷰: 모델 출력(사용자 데이터)은 로그에 남기지 않는다 — 길이만.
    const logged = JSON.stringify([
      ...vi.mocked(console.log).mock.calls,
      ...vi.mocked(console.warn).mock.calls,
      ...vi.mocked(log.info).mock.calls,
      ...vi.mocked(log.warn).mock.calls,
    ]);
    expect(logged).not.toContain('먼저 필요한 정보를 조회합니다');
    expect(logged).not.toContain('오늘 정리');
  });

  // WP-3613: 테스트 이어 처리가 다시 물으면 앞 질문의 허락은 버린다(답이 거절한 쓰기가 다음 「진행」에 되살아나지 않게). 이번에 새로 멈춘 쓰기만
  // 넘기고, 없으면 허락 없음 표지(no_permit)를 넘겨 다음 이어 처리도 막힌 채 돈다.
  describe('테스트 이어 처리의 다시 묻기 — 앞 허락은 버린다', () => {
    const permitted = [
      { tool: 'send_mail', args: { subject: '주간 보고' } },
      { tool: 'delete_event', args: { eventId: 7, scope: 'ALL' } },
    ];
    const followUpRun = {
      ...testRun,
      runId: '3-f78',
      followUp: { question: '메일을 보내고 일정을 지울까요?', answer: '음', permittedActions: permitted },
    };

    it.each([
      ['표지를 붙여', '[확인 필요]\n어느 쪽을 진행할까요?'],
      ['표지 없이', '답을 이해하지 못했습니다.\n\n진행해도 될까요?'],
      ['「정해 주세요」로', '처리하지 않았습니다.\n\n## 정해 주세요\n1. 메일과 일정 중 무엇을 할까요?'],
    ])('%s 다시 물으면 허락 없음 표지만 보고하고 삭제 범위를 적지 않는다', async (_name, answer) => {
      vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', answer)]);
      const c = client();
      await runRecurring(followUpRun, { client: c }, { test: true });
      const report = c.scoped.reportRecurringRun.mock.calls[0][2];
      expect(report.question).toBe(true);
      expect(report.pausedActions).toEqual([{ tool: 'no_permit' }]);
      expect(report.message).not.toContain('삭제할 일정의 범위');
    });

    it.each([
      ['질문으로 끝나면', 'success'],
      ['중간에 끝나면', 'error_max_turns'],
    ])('새로 멈춘 쓰기만 보고한다(%s)', async (_name, subtype) => {
      const call = { channelId: 1 };
      vi.mocked(runSdkCollect).mockImplementation(async () => {
        const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
        bridge?.onProposal({ actionType: 'add_channel_member', summary: '', params: call });
        return [resultLine(subtype, '[확인 필요]\n채널 초대를 할까요?')];
      });
      const c = client();
      await runRecurring(followUpRun, { client: c }, { test: true });
      const report = c.scoped.reportRecurringRun.mock.calls[0][2];
      expect(report.question).toBe(true);
      expect(report.pausedActions).toEqual([{ tool: 'add_channel_member', args: call }]);
    });

    it('질문이 아니면(처리 끝) 표지도 붙이지 않는다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', '하지 않았습니다.')]);
      const c = client();
      await runRecurring(followUpRun, { client: c }, { test: true });
      expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-f78', ok: true, message: '하지 않았습니다.' });
    });
  });

  // 리뷰: 질문(표지·「정해 주세요」 절)을 쓴 뒤 도구를 또 부르고 짧은 맺음으로 끝나면, 마지막 조각만 보면 질문을 잃는다.
  describe('질문 조각 → 도구 → 짧은 맺음', () => {
    const assistant = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
    const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } });
    const lines = (question: string) => [
      assistant([{ type: 'text', text: question }, { type: 'tool_use', name: 'mcp__workplace__add_comment', input: {} }]),
      toolResult,
      assistant([{ type: 'text', text: '이상입니다.' }]),
      resultLine('success', '이상입니다.'),
    ];

    it('표지 조각이 있으면 그 조각을 질문으로 보고한다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(lines('[확인 필요]\nWP-12 를 사이클에 넣을까요?'));
      const c = client();
      await runRecurring(payload, { client: c });
      expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, {
        runId: '3-1790000000',
        ok: true,
        message: 'WP-12 를 사이클에 넣을까요?',
        question: true,
      });
    });

    it('「정해 주세요」 절 조각이 있으면 그 조각을 질문으로 보고한다', async () => {
      const q = '## 오늘 정리\n- 3건\n\n## 정해 주세요\n1. 회신할까요, 보류할까요?';
      vi.mocked(runSdkCollect).mockResolvedValue(lines(q));
      const c = client();
      await runRecurring(payload, { client: c });
      expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: q, question: true });
    });

    it('표지 없는 물음은 마지막 조각만 본다 — 앞 조각의 물음 뒤에 일을 해 끝냈으면 질문이 아니다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(lines('사이클에 넣을까요?'));
      const c = client();
      await runRecurring(payload, { client: c });
      expect(c.scoped.reportRecurringRun).toHaveBeenCalledWith(201, 3, { runId: '3-1790000000', ok: true, message: '이상입니다.' });
    });
  });
});

// WP-3613: 「지금 실행」의 질문을 여러 번 이어 가며 — 실행 N 의 보고(pausedActions)를 실행 N+1 의 허락(followUp.permittedActions)으로 잇는다(API 와 같은 흐름).
describe('runRecurring — 막힘 유지 (WP-3613)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(runSdkStream).mockReset();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const testRun: IssueRecurringRunPayload = { ...payload, runId: '3-t1790000000123', round: undefined };
  const manualRule = { rrule: 'FREQ=MANUAL', time: '00:00' };

  // 한 번 돌려 보고 본문과 러너에 넘긴 MCP 설정을 돌려준다.
  async function run(p: IssueRecurringRunPayload, final: string) {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', final)]);
    const c = client();
    await runRecurring(p, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    const mcp = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)![0];
    return { report, mcp };
  }

  // 앞 보고의 멈춘 쓰기를 허락으로 실은 이어 처리.
  const answered = (p: IssueRecurringRunPayload, report: { message: string; pausedActions?: { tool: string }[] }, answer: string) => ({
    ...p,
    runId: '3-f1',
    followUp: { question: report.message, answer, permittedActions: report.pausedActions },
  });

  // 넘어간 허락으로 실제 도구 래퍼를 만들어 메일을 보내 본다 — 멈췄는지(paused)와 실행 여부.
  async function sendWith(mcp: { recurringPermits?: readonly { tool: string }[]; hostBridge?: unknown }) {
    const api = { executeAction: vi.fn(), validateAction: vi.fn().mockResolvedValue(undefined), toolClient: vi.fn(() => ({})) };
    const tools = buildTools(
      api as unknown as WorkplaceApiClient, 7, 'recurring-test', undefined, undefined, mcp.hostBridge as HostBridge,
      undefined, undefined, true, mcp.recurringPermits,
    );
    const out = await tools.find((t) => t.name === 'send_mail')!.handler({ accountId: 3, to: ['a@x.com'], subject: 's', bodyText: 'b' });
    return { out: JSON.parse(out as string), api };
  }

  it('「메일은 보내지 마」 뒤 다시 물은 질문에 「진행」해도 메일은 멈춘다', async () => {
    const first = await run(
      {
        ...testRun,
        followUp: {
          question: '메일을 보내고 일정을 만들까요?',
          answer: '메일은 보내지 마',
          permittedActions: [{ tool: 'send_mail', args: {} }, { tool: 'create_event', args: {} }],
        },
      },
      '[확인 필요] 일정은 만들까요?',
    );
    expect(first.report.pausedActions).toEqual([{ tool: 'no_permit' }]);

    const second = await run(answered(testRun, first.report, '진행'), '끝');
    const { out, api } = await sendWith(second.mcp);
    expect(out).toMatchObject({ ok: false, paused: true, tool: 'send_mail' });
    expect(api.executeAction).not.toHaveBeenCalled();
  });

  it.each([
    ['[확인 필요]', '[확인 필요] 더 할까요?'],
    ['「정해 주세요」', '## 정해 주세요\n1. 더 할까요?'],
  ])('허락을 모두 쓴 뒤 %s 로 다시 물으면 직접 실행으로 바꿔 답해도 recurring-test 다', async (_name, ask) => {
    vi.mocked(runSdkCollect).mockResolvedValue([
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__workplace__send_mail', input: {} }] } }),
      resultLine('success', ask),
    ]);
    const c = client();
    const followUp = { question: '보낼까요?', answer: '응', permittedActions: [{ tool: 'send_mail', args: {} }] };
    await runRecurring({ ...testRun, followUp }, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(report.pausedActions).toEqual([{ tool: 'no_permit' }]);

    const next = await run({ ...answered(testRun, report, '진행'), recurrence: manualRule, runByOwner: true }, '끝');
    expect(next.mcp.profile).toBe('recurring-test');
  });

  it.each([
    ['표지', '[확인 필요] 진행할까요?'],
    ['표지 없는 물음', '정리했습니다.\n\n진행해도 될까요?'],
    ['「정해 주세요」', '## 정해 주세요\n1. 진행할까요?'],
  ])('일정 있는 첫 「지금 실행」이 멈춘 쓰기 없이 %s 로 물으면 직접 실행으로 바꿔 답해도 recurring-test 다', async (_name, ask) => {
    const first = await run(testRun, ask);
    expect(first.report.question).toBe(true);
    expect(first.report.pausedActions).toEqual([{ tool: 'no_permit' }]);

    const next = await run({ ...answered(testRun, first.report, '진행'), recurrence: manualRule, runByOwner: true }, '끝');
    expect(next.mcp.profile).toBe('recurring-test');
  });

  it('막히지 않은 직접 실행의 질문에는 pausedActions 가 없다', async () => {
    const { report } = await run({ ...testRun, recurrence: manualRule, runByOwner: true }, '[확인 필요] 진행할까요?');
    expect(report.question).toBe(true);
    expect(report).not.toHaveProperty('pausedActions');
  });
});

// WP-3613: 이어 처리가 중간에 끝나거나 답이 비면 허락받고 확인하지 못한 쓰기를 글에 적되 허락은 되살리지 않는다.
describe('runRecurring — 확인하지 못한 허락 알림 (WP-3613)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(runSdkStream).mockReset();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const followUpRun: IssueRecurringRunPayload = {
    ...payload,
    runId: '3-f9',
    round: undefined,
    followUp: {
      question: '보낼까요?',
      answer: '응',
      permittedActions: [{ tool: 'send_mail', args: { subject: '주간' } }, { tool: 'create_event', args: {} }, { tool: 'no_permit' }],
    },
  };

  // send_mail 만 성공한 뒤 주어진 결과로 끝난다.
  async function run(subtype: string, final: string) {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      await bridge?.onPermitUsed?.({ tool: 'send_mail', params: { subject: '주간' } });
      return [resultLine(subtype, final)];
    });
    const c = client();
    await runRecurring(followUpRun, { client: c }, { test: true });
    return c.scoped.reportRecurringRun.mock.calls[0][2];
  }

  it.each([
    ['중간에 끝남', 'error_max_turns', '하는 중'],
    ['답이 빔', 'success', ''],
  ])('%s — 성공하지 않은 쓰기만 적는다', async (_name, subtype, final) => {
    const report = await run(subtype, final);
    expect(report.ok).toBe(false);
    expect(report.message).toContain('`create_event`');
    expect(report.message).not.toContain('send_mail');
    expect(report.message).not.toContain('no_permit');
    expect(report).not.toHaveProperty('pausedActions');
  });

  // WP-3622: 앞 질문 뒤에 다른 실행이 돌아 허락을 거뒀으면, 어떻게 끝나든 다시 묻는 질문 앞에 까닭을 붙인다.
  const revokedArgs = { revoked: [{ tool: 'send_mail', args: { to: 'a@b.c' } }] };
  it.each([
    ['모델이 질문을 씀', revokedArgs, 'success', '[확인 필요] 메일을 보낼까요?', true, true],
    ['답이 빔', revokedArgs, 'success', '', true, true],
    ['중간에 끝남', revokedArgs, 'error_max_turns', '하는 중', true, true],
    ['멈춘 쓰기 없이 끝남', revokedArgs, 'success', '이미 보냈습니다.', false, false],
    ['허락을 거둔 적 없음', undefined, 'success', '[확인 필요] 메일을 보낼까요?', true, false],
  ])('WP-3622: 허락을 거둔 이어 처리 — %s', async (_name, args, subtype, final, pauses, noted) => {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      if (pauses) await bridge?.onProposal({ actionType: 'send_mail', params: { to: 'a@b.c' } } as never);
      return [resultLine(subtype, final)];
    });
    const c = client();
    const followUp = { question: '보낼까요?', answer: '응', permittedActions: [{ tool: 'no_permit', args }] };
    await runRecurring({ ...followUpRun, followUp }, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(report.message.startsWith('앞 질문 뒤에 다른 실행이 돌아')).toBe(noted);
    expect(report.question === true).toBe(pauses);
    // 다시 물은 뒤의 허락은 새로 멈춘 쓰기뿐이다 — 거둔 목록이 허락으로 되살아나지 않는다.
    if (pauses) expect(report.pausedActions).toEqual([{ tool: 'send_mail', args: { to: 'a@b.c' } }]);
  });

  // WP-3626: AI 가 질문을 직접 써도 확인하지 못한 쓰기 안내가 붙는다.
  it.each([
    ['표지', '[확인 필요] 더 할까요?'],
    ['표지 없는 물음', '정리했습니다.\n\n진행해도 될까요?'],
    ['「정해 주세요」', '## 정해 주세요\n1. 더 할까요?'],
  ])('모델이 쓴 질문(%s)에도 안내를 붙인다', async (_name, final) => {
    const report = await run('success', final);
    expect(report.question).toBe(true);
    expect(report.message.startsWith('앞 질문에서 확인을 받으려던')).toBe(true);
    expect(report.message).toContain('확인하지 못한 것입니다');
    expect(report.message).toContain('`create_event`');
    expect(report.message.endsWith(final.replace('[확인 필요] ', ''))).toBe(true);
  });

  it.each([
    ['표지', '[확인 필요] '],
    ['표지 없는 물음', ''],
    ['「정해 주세요」', ''],
  ])('안내와 긴 질문(%s)이 한도를 넘으면 글 가운데를 줄이고 안내와 끝을 남긴다', async (name, marker) => {
    const tail = name === '「정해 주세요」' ? '## 정해 주세요\n1. 마지막 항목을 할까요?' : '마지막 항목을 진행해도 될까요?';
    const report = await run('success', `${marker}${'😀'.repeat(3000)}\n\n${tail}`);
    expect(report.question).toBe(true);
    expect(report.message.length).toBeLessThanOrEqual(3900);
    expect(report.message.length).toBeGreaterThanOrEqual(3898);
    expect(report.message.startsWith('앞 질문에서 확인을 받으려던')).toBe(true);
    expect(report.message).toContain('`create_event`');
    // 이모지 가운데서 잘려도 반쪽 글자가 남지 않는다.
    expect(report.message).toContain('😀…😀');
    expect(report.message.isWellFormed()).toBe(true);
    expect(report.message.endsWith(tail)).toBe(true);
  });

  it('앞 허락 인자의 링크·멘션 표기는 안내에서도 살아나지 않는다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('error_max_turns', '')]);
    const c = client();
    const args = { subject: '<@7> [확인](https://evil.example) `<#issue:12>` \u202Eabc' };
    const followUp = { question: 'q', answer: 'a', permittedActions: [{ tool: 'send_mail', args }] };
    await runRecurring({ ...followUpRun, followUp }, { client: c }, { test: true });
    const { message } = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(message).toContain('확인하지 못한 것입니다');
    expect(message).not.toMatch(/<@7>|<#issue|\u202E/);
    expect(message).toMatch(/^- 메일 보내기 \(`send_mail`\) `[^`]+`$/m);
  });

  it('질문이 아닌 결과에는 안내를 붙이지 않는다', async () => {
    const report = await run('success', '모두 마쳤습니다.');
    expect(report.message).toBe('모두 마쳤습니다.');
    expect(report).not.toHaveProperty('question');
  });

  it('새로 멈춘 쓰기가 있는 모델 질문에도 안내를 붙이고 허락에는 새 쓰기만 넣는다', async () => {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      await bridge?.onProposal({ actionType: 'add_channel_member', summary: '', params: { channelId: 1 } });
      return [resultLine('success', '[확인 필요] 초대할까요?')];
    });
    const c = client();
    await runRecurring(followUpRun, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(report.message).toContain('확인하지 못한 것입니다');
    expect(report.message).toContain('`add_channel_member`');
    expect(report.message.endsWith('초대할까요?')).toBe(true);
    expect(report.pausedActions).toEqual([{ tool: 'add_channel_member', args: { channelId: 1 } }]);
  });

  it('성공한 호출의 인자가 바뀌어 어느 것인지 모르면 그 도구의 것을 모두 적는다', async () => {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      await bridge?.onPermitUsed?.({ tool: 'send_mail', params: { subject: '고친 제목' } });
      return [resultLine('error_max_turns', '')];
    });
    const c = client();
    const permittedActions = [{ tool: 'send_mail', args: { subject: 'A' } }, { tool: 'send_mail', args: { subject: 'B' } }];
    await runRecurring({ ...followUpRun, followUp: { question: 'q', answer: 'a', permittedActions } }, { client: c }, { test: true });
    const { message } = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(message).toContain('"A"');
    expect(message).toContain('"B"');
    expect(message).toContain('2건 중 1건이 실행됐지만');
  });

  it('`ok:false` 결과는 성공으로 알리지 않는다', async () => {
    const onPermitUsed = vi.fn();
    const [tool] = gateRecurringTestTools(
      [{ name: 'update_event', description: 'd', inputSchema: z.object({}), handler: async () => JSON.stringify({ ok: false }) }],
      [{ tool: 'update_event' }],
      { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: () => {}, onPermitUsed },
    );
    await tool.handler({});
    expect(onPermitUsed).not.toHaveBeenCalled();
  });

  it('새로 멈춘 쓰기가 있으면 질문에 함께 적되 허락에는 넣지 않는다', async () => {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      await bridge?.onProposal({ actionType: 'add_channel_member', summary: '', params: { channelId: 1 } });
      return [resultLine('error_max_turns', '')];
    });
    const c = client();
    await runRecurring(followUpRun, { client: c }, { test: true });
    const report = c.scoped.reportRecurringRun.mock.calls[0][2];
    expect(report.question).toBe(true);
    expect(report.message).toContain('확인하지 못한 것입니다');
    expect(report.message).toContain('`send_mail`');
    expect(report.pausedActions).toEqual([{ tool: 'add_channel_member', args: { channelId: 1 } }]);
  });

  it('실제 도구 래퍼는 허락받은 쓰기가 성공했을 때만 알린다', async () => {
    const onPermitUsed = vi.fn();
    const handler = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue('ok');
    const [tool] = gateRecurringTestTools(
      [{ name: 'send_mail', description: 'd', inputSchema: z.object({}), handler }],
      [{ tool: 'send_mail' }],
      { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: () => {}, onPermitUsed },
    );
    await expect(tool.handler({})).rejects.toThrow('x');
    expect(onPermitUsed).not.toHaveBeenCalled();
    await tool.handler({});
    expect(onPermitUsed).toHaveBeenCalledWith({ tool: 'send_mail', params: {} });
  });
});

// WP-3621: 챗 글 한도를 넘는 질문은 API 가 뒤를 잘라, 보지 못한 쓰기까지 답 한 번에 허락됐다.
describe('runRecurring — 멈춘 쓰기가 많은 질문 (WP-3621)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    vi.mocked(runSdkStream).mockReset();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  type Write = { tool: string; args: Record<string, unknown> };
  const mails = (n: number, bodyChars: number): Write[] =>
    Array.from({ length: n }, (_, i) => ({
      tool: 'send_mail',
      // 글 하나는 120자까지 줄지 않는다 — 줄을 길게 하려고 둘로 나눈다.
      args: { subject: `메일${i + 1}번`, body: '가'.repeat(bodyChars / 2), html: '나'.repeat(bodyChars / 2) },
    }));
  const testRun: IssueRecurringRunPayload = { ...payload, runId: '3-t1790000000123', round: undefined };

  // 쓰기마다 멈춤을 알린 뒤 finish 로 끝난 실행의 보고 글.
  async function reportOf(run: IssueRecurringRunPayload, paused: Write[], finish: () => string[], getEvent?: ReturnType<typeof vi.fn>) {
    vi.mocked(runSdkCollect).mockImplementation(async () => {
      const bridge = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls.at(-1)?.[0].hostBridge;
      for (const a of paused) bridge?.onProposal({ actionType: a.tool, summary: '', params: a.args });
      return finish();
    });
    const c = client(undefined, null, getEvent);
    await runRecurring(run, { client: c }, { test: true });
    return c.scoped.reportRecurringRun.mock.calls[0][2];
  }

  // 중간에 끝난(기본은 최대 턴) 실행.
  const endEarly = (run: IssueRecurringRunPayload, paused: Write[], getEvent?: ReturnType<typeof vi.fn>, fail?: Error) =>
    reportOf(
      run,
      paused,
      () => {
        if (fail) throw fail;
        return [resultLine('error_max_turns', '')];
      },
      getEvent,
    );

  // 모델이 정상으로 끝낸 실행.
  const endNormally = (paused: Write[], final: string) => reportOf(testRun, paused, () => [resultLine('success', final)]);

  // 모든 경우 공통 — 한도 안이고 끝 문장까지 남는다.
  function expectWhole(body: { message: string }) {
    expect(body.message.length).toBeLessThanOrEqual(3900);
    expect(body.message.endsWith(END)).toBe(true);
  }

  // 허락한 메일은 모두 글에 있고 뺀 메일은 글에 없다.
  function expectOnlyShown(body: { message: string; pausedActions: Write[] }, paused: Write[]) {
    const k = body.pausedActions.length;
    expect(body.pausedActions).toEqual(paused.slice(0, k));
    paused.forEach((a, i) => expect(body.message.includes(`"${a.args.subject}"`)).toBe(i < k));
  }

  it('긴 쓰기 20건이면 담은 것만 허락하고 뺀 수를 알린다', async () => {
    const paused = mails(20, 150);
    const body = await endEarly(testRun, paused);
    expectWhole(body);
    expectOnlyShown(body, paused);
    const k = body.pausedActions.length;
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(20);
    expect(body.message).toContain(`외 ${20 - k}건은 한 번에 다 묻지 못해 이 질문에 넣지 않았습니다. 필요하면 따로 처리해 주세요.`);
    // 담을 수 있는 만큼 담는다 — 한 줄을 더하면 한도를 넘는다.
    const line = body.message.split('\n').find((l: string) => l.includes(`"메일${k}번"`)) as string;
    expect(body.message.length + line.length + 1).toBeGreaterThan(3900);
  });

  it('짧은 쓰기 25건이면 20건을 묻고 5건을 뺐다고 알린다', async () => {
    const paused = mails(25, 0);
    const body = await endEarly(testRun, paused);
    expectWhole(body);
    expectOnlyShown(body, paused);
    expect(body.pausedActions).toHaveLength(20);
    expect(body.message).toContain('외 5건은 한 번에 다 묻지 못해');
  });

  it('일정 지우기가 많으면 삭제 범위도 담은 것만 적는다', async () => {
    const paused = Array.from({ length: 20 }, (_, i) => ({ tool: 'delete_event', args: { eventId: 101 + i, scope: 'ALL' } }));
    // 마크다운 기호 제목은 역슬래시가 붙어 범위 줄이 가장 길다 — 평범한 60자 제목 20건은 한도 안에 다 들어간다.
    const getEvent = vi.fn().mockResolvedValue({ title: '*'.repeat(80) });
    const body = await endEarly({ ...testRun, runByOwner: true }, paused, getEvent);
    expectWhole(body);
    const k = body.pausedActions.length;
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(20);
    expect(body.pausedActions).toEqual(paused.slice(0, k));
    paused.forEach((a, i) => {
      expect(body.message.includes(`일정 #${a.args.eventId}`)).toBe(i < k);
      expect(body.message.includes(`"eventId":${a.args.eventId},`)).toBe(i < k);
    });
    // 줄여 다시 만들 때 제목을 다시 읽지 않는다.
    expect(getEvent).toHaveBeenCalledTimes(20);
  });

  it('확인하지 못한 쓰기 안내가 붙어도 한도 안이다', async () => {
    const permittedActions = mails(6, 150).map((a) => ({ ...a, args: { ...a.args, subject: `앞${a.args.subject}` } }));
    const paused = mails(20, 150);
    const body = await endEarly({ ...testRun, followUp: { question: 'q', answer: '진행', permittedActions } }, paused);
    expectWhole(body);
    expectOnlyShown(body, paused);
    expect(body.message).toContain('확인하지 못한 것입니다');
  });

  it('실패 사유가 길어도 끝 문장이 남는다', async () => {
    const paused = mails(20, 150);
    const body = await endEarly(testRun, paused, undefined, new Error('x'.repeat(500)));
    expectWhole(body);
    expectOnlyShown(body, paused);
  });

  it('몇 건뿐이면 뺀 안내가 없다', async () => {
    const paused = mails(2, 0);
    const body = await endEarly(testRun, paused);
    expectWhole(body);
    expect(body.message).not.toContain('넣지 않았습니다');
    expect(body.pausedActions).toEqual(paused);
  });

  it('모델이 쓴 질문이 한도를 넘으면 모델 글을 줄이고 목록에 보인 쓰기만 허락한다', async () => {
    const few = mails(2, 0);
    const short = await endNormally(few, `[확인 필요] ${'나'.repeat(5000)}`);
    expect(short.message.length).toBeLessThanOrEqual(3900);
    expect(short.message).toContain(END);
    // 목록이 짧으면 남는 자리를 모델 글이 모두 쓴다.
    expect(short.message.length).toBe(3900);
    expect(short.message).toMatch(/나…나+$/);
    expect(short.message).not.toContain('넣지 않았습니다');
    expectOnlyShown(short, few);
    expect(short.pausedActions).toHaveLength(2);

    const many = mails(20, 150);
    const long = await endNormally(many, `[확인 필요] ${'나'.repeat(5000)}`);
    expect(long.message.length).toBeLessThanOrEqual(3900);
    expectOnlyShown(long, many);
    expect(long.pausedActions.length).toBeGreaterThan(0);
    expect(long.message).toContain(`외 ${20 - long.pausedActions.length}건은`);
  });

  it('모델이 쓴 질문이 짧아도 20건을 넘으면 목록과 뺀 수를 붙인다', async () => {
    const paused = mails(25, 0);
    const body = await endNormally(paused, '[확인 필요] 메일 25건을 보낼까요?');
    expectOnlyShown(body, paused);
    expect(body.pausedActions).toHaveLength(20);
    expect(body.message).toContain('외 5건은');
    expect(body.message).toContain(`${AI_NOTE}\n\n메일 25건을 보낼까요?`);
  });

  // WP-3626: AI 가 질문에 일부만 적으면 적지 않은 쓰기까지 답 한 번에 허락됐다.
  it('모델이 일부만 적은 짧은 질문에도 멈춘 쓰기를 모두 보인다', async () => {
    const paused = mails(5, 0);
    const body = await endNormally(paused, '[확인 필요] 메일1번을 보낼까요?');
    expectOnlyShown(body, paused);
    expect(body.pausedActions).toHaveLength(5);
    expect(body.message.endsWith(`${END}\n\n${AI_NOTE}\n\n메일1번을 보낼까요?`)).toBe(true);
  });

  it('한 건이어도 목록을 붙인다', async () => {
    const body = await endNormally(mails(1, 0), '[확인 필요] 보낼까요?');
    expect(body.message).toContain('"메일1번"');
    expect(body.message).toContain(END);
  });

  it('긴 쓰기가 많으면 짧은 모델 질문이어도 보인 것만 허락한다', async () => {
    const paused = mails(20, 150);
    const body = await endNormally(paused, '[확인 필요] 메일 20건을 보낼까요?');
    expect(body.message.length).toBeLessThanOrEqual(3900);
    expectOnlyShown(body, paused);
    expect(body.pausedActions.length).toBeGreaterThan(0);
    expect(body.pausedActions.length).toBeLessThan(20);
  });

  // 서버는 글 원문에서 <@id> 멘션을 뽑고(코드 안도), 링크는 코드 안이면 만들어지지 않는다.
  it('멈춘 쓰기 내용의 링크·멘션 표기는 살아나지 않는다', async () => {
    const args = { to: ['boss@x.com'], subject: '<@7> [확인](https://evil.example)', bodyText: '`https://evil.example` <#issue:12> \u202Eabc' };
    const body = await endNormally([{ tool: 'send_mail', args }], '[확인 필요] 보낼까요?');
    expect(body.message).not.toContain('<@7>');
    expect(body.message).not.toContain('<#issue:12>');
    expect(body.message).not.toContain('\u202E');
    expect(body.message).toContain('boss@x.com');
    expect(body.message).toMatch(/^- 메일 보내기 \(`send_mail`\) `[^`]+`$/m);
    expect(body.pausedActions[0].args).toEqual(args);
  });

  // WP-3626: 모델이 멈춘 쓰기 내용을 질문에 옮겨 적어도 링크·멘션이 되지 않는다. 목록 줄(인라인 코드)을 뺀 나머지를 본다.
  it.each([
    ['제목 그대로', '<@7> [확인](https://evil.example) <#issue:12>'],
    ['문자 참조로 적은 주소', '[x](https&#58;//evil.example) www&#46;evil.example h&#x74;tps&colon;//evil.example'],
    ['역슬래시로 적은 주소', '[x](https:\\/\\/evil.example) www\\.evil.example'],
    ['꺾쇠 주소', '<https://evil.example> <http:evil.example> <https:/evil.example>'],
    ['www 주소', 'www.evil.example WWW.evil.example'],
    ['참조 링크', '[a][1]\n\n[1]: https://evil.example'],
    ['보이지 않는 문자를 끼운 표기', '<\u200b@7> [a]\u200b(https:\u200b//evil.example)'],
  ])('모델 글의 링크·멘션 표기는 살아나지 않는다 — %s', async (_name, text) => {
    const args = { to: ['boss@x.com'], subject: '<@7> [확인](https://evil.example)' };
    const body = await endNormally([{ tool: 'send_mail', args }], `[확인 필요] 보낼까요?\n${text}`);
    expect(body.message).not.toMatch(/<@7>|<#issue/);
    const rest = body.message
      .split('\n')
      .filter((l: string) => !l.startsWith('- '))
      .join('\n');
    expect(rest).not.toMatch(/<https?:|\]\(|\]:|www\.|:\/\/|&#?\w+;|\\[:/.]/i);
    // 줄바꿈은 남는다.
    expect(rest).toContain('보낼까요?\n');
  });

  it('모델 글을 줄여도 끝의 「정해 주세요」 절이 남는다', async () => {
    const paused = mails(5, 150);
    const body = await endNormally(paused, `처음 문장${'다'.repeat(4000)}\n\n## 정해 주세요\n1. A안과 B안 중 무엇으로 할까요?`);
    expect(body.message.length).toBeLessThanOrEqual(3900);
    expectOnlyShown(body, paused);
    expect(body.message).toContain('처음 문장');
    expect(body.message.endsWith('## 정해 주세요\n1. A안과 B안 중 무엇으로 할까요?')).toBe(true);
  });

  // 확인하지 못한 쓰기 안내가 붙어 한도를 넘는 질문 — 절이 잘리면 이어 처리가 「고른 항목만 처리」 규칙을 쓰지 않는다.
  it('안내가 붙어 줄인 질문에도 긴 「정해 주세요」 절이 통째로 남는다', async () => {
    const section = `## 정해 주세요\n${Array.from({ length: 60 }, (_, i) => `${i + 1}. ${i + 1}번 거래처에 회신할까요, 보류할까요?`).join('\n')}`;
    const run = { ...testRun, followUp: { question: 'q', answer: '진행', permittedActions: mails(2, 0) } };
    const body = await reportOf(run, [], () => [resultLine('success', `처음 문장\n\`\`\`\n${'다'.repeat(4000)}\n\`\`\`\n\n${section}`)]);
    expect(section.length).toBeGreaterThan(1500);
    expect(body.question).toBe(true);
    expect(body.message.length).toBeLessThanOrEqual(3900);
    expect(body.message).toContain('확인하지 못한 것입니다');
    expect(body.message.endsWith(section)).toBe(true);
    expect(hasDecisionSection(body.message)).toBe(true);
  });

  it('치환으로 늘어난 모델 글도 한도 안이다', async () => {
    const body = await endNormally(mails(2, 0), `[확인 필요] ${'[a](b) '.repeat(1000)}`);
    expect(body.message.length).toBeLessThanOrEqual(3900);
  });

  it('모델 글의 닫히지 않은 코드 블록이 목록을 삼키지 않는다', async () => {
    const paused = mails(2, 0);
    const body = await endNormally(paused, '[확인 필요] 보낼까요?\n```');
    const [list, rest] = body.message.split('```');
    expect(list).toContain('"메일1번"');
    expect(list).toContain('"메일2번"');
    expect(list).toContain(END);
    expect(rest).toBe('');
  });

  it('안내와 긴 모델 글이 함께 와도 한도 안이고 보인 것만 허락한다', async () => {
    const permittedActions = mails(6, 150).map((a) => ({ ...a, args: { ...a.args, subject: `앞${a.args.subject}` } }));
    const paused = mails(20, 150);
    const run = { ...testRun, followUp: { question: 'q', answer: '진행', permittedActions } };
    const body = await reportOf(run, paused, () => [resultLine('success', `[확인 필요] ${'다'.repeat(5000)}`)]);
    expect(body.message.length).toBeLessThanOrEqual(3900);
    expectOnlyShown(body, paused);
    expect(body.pausedActions.length).toBeGreaterThan(0);
    expect(body.message).toContain('확인하지 못한 것입니다');
    expect(body.message).toContain(END);
    expect(body.message).toContain(AI_NOTE);
  });

  it('모델 답이 비면 멈춘 쓰기를 하나씩 적고 보인 것만 허락한다', async () => {
    const few = mails(12, 0);
    const body = await endNormally(few, '');
    expectWhole(body);
    expectOnlyShown(body, few);
    expect(body.pausedActions).toHaveLength(12);

    const many = mails(25, 150);
    const cut = await endNormally(many, '');
    expectWhole(cut);
    expectOnlyShown(cut, many);
    expect(cut.message).toContain(`외 ${25 - cut.pausedActions.length}건은`);
  });

  it('본문이 앞에 와도 받는 사람·제목이 보인다', async () => {
    const args = { bodyText: '가'.repeat(3000), to: ['boss@x.com'], subject: '주간 보고', accountId: 3 };
    const body = await endEarly(testRun, [{ tool: 'send_mail', args }]);
    expect(body.message).toContain('boss@x.com');
    expect(body.message).toContain('주간 보고');
    expect(body.message).toMatch(/"bodyText":"가+…/);
    // 받는 사람 10명은 모두 적는다 — 짧은 본문이 받는 사람을 밀어내지 않는다.
    const to = Array.from({ length: 10 }, (_, i) => `receiver${i}@example.com`);
    const many = await endEarly(testRun, [{ tool: 'send_mail', args: { accountId: 3, to, subject: '주간 보고', bodyText: '가'.repeat(100) } }]);
    expect(many.message).toContain(`"to":${JSON.stringify(to)},"subject":"주간 보고"`);
    // 허락 목록의 인자는 줄이거나 순서를 바꾸지 않는다.
    expect(JSON.stringify(body.pausedActions[0].args)).toBe(JSON.stringify(args));
  });

  it('본문이 길어도 받는 사람 4명을 모두 적는다 — 주소는 자르지 않는다', async () => {
    const to = ['a', 'b', 'c'].map((n) => `${n}@example.com`).concat('very.long.receiver.name@subsidiary.example.com');
    const args = { accountId: 3, to, subject: '주간 보고', bodyText: '가'.repeat(210) };
    const { message } = await endEarly(testRun, [{ tool: 'send_mail', args }]);
    expect(message).toContain(`"to":${JSON.stringify(to)}`);
    expect(message).toContain('"subject":"주간 보고"');
    expect(message).not.toMatch(/외 \d+개/);
  });

  it('설명이 긴 일정도 참석자 3명·제목·일시를 모두 적는다', async () => {
    const attendees = ['kim@example.com', 'lee@example.com', 'park@example.com'];
    const args = {
      title: '분기 계획 회의',
      description: '가'.repeat(3000),
      startsAt: '2026-12-28T10:00:00+09:00',
      endsAt: '2026-12-28T11:00:00+09:00',
      allDay: false,
      location: '서울 본사 12층 대회의실 (엘리베이터에서 내려 오른쪽 끝)',
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20271231T000000Z',
      attendees,
      notify: true,
    };
    const { message } = await endEarly(testRun, [{ tool: 'create_event', args }]);
    expect(message).toContain(`{"attendees":${JSON.stringify(attendees)},"title":"분기 계획 회의"`);
    expect(message).toContain('"startsAt":"2026-12-28T10:00:00+09:00"');
    expect(message).toContain('"endsAt":"2026-12-28T11:00:00+09:00"');
    expect(message).toContain('"recurrenceRule":"FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20271231T000000Z"');
  });

  it('받는 사람이 너무 많으면 몇 명이 더 있는지와 제목을 남긴다', async () => {
    const people = (n: number) => Array.from({ length: n }, (_, i) => `receiver${i}@example.com`);
    const args = { bodyText: '가'.repeat(500), to: people(30), cc: people(8), bcc: people(4), subject: '나'.repeat(100) };
    const { message } = await endEarly(testRun, [{ tool: 'send_mail', args }]);
    expect(message).toMatch(/"to":\[("receiver\d@example\.com",)+"외 \d+개"\]/);
    expect(message).toMatch(/"cc":\[("receiver\d@example\.com",)+"외 \d+개"\]/);
    expect(message).toMatch(/"bcc":\["receiver0@example\.com"/);
    expect(message).toContain(`"subject":"${'나'.repeat(30)}…"`);
    // 주소가 아주 길어도 뒤쪽 받는 사람이 말없이 빠지지 않는다.
    const long = { to: [`${'a'.repeat(250)}@x.com`], cc: [`${'b'.repeat(250)}@x.com`], bcc: ['hidden@x.com'], subject: '보고' };
    const cut = await endEarly(testRun, [{ tool: 'send_mail', args: long }]);
    expect(cut.message).toContain('{"to":["외 1개"],"cc":["외 1개"],"bcc":["외 1개"],"subject":"보고"}');
  });

  it('참석자를 바꾸는 일정 고치기도 일정 번호·범위·일시를 모두 적는다', async () => {
    const at = '2026-12-28T10:00:00+09:00';
    const people = (p: string) => [1, 2, 3].map((n) => `${p}${n}@example.com`);
    const args = {
      eventId: 4321, scope: 'THIS', occurrenceDate: at, title: '가'.repeat(60), description: '나'.repeat(2000), startsAt: at, endsAt: at,
      addAttendees: people('add'), removeAttendees: people('remove'),
    };
    const { message } = await endEarly(testRun, [{ tool: 'update_event', args }]);
    for (const k of ['eventId', 'scope', 'occurrenceDate', 'startsAt', 'endsAt'] as const) expect(message).toContain(`"${k}":${JSON.stringify(args[k])}`);
    expect(message).toContain('"addAttendees":["add1@example.com"');
    expect(message).toContain('"removeAttendees":["remove1@example.com"');
  });
});

// WP-3631: 확인하지 못한 쓰기 안내가 없는 긴 질문도 챗 글 한도에 맞춰 줄인다 — API 가 뒤를 자르면 「정해 주세요」 절이 사라진다.
describe('runRecurring — 안내 없는 긴 질문 (WP-3631)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockReset();
    // 앞 describe 가 runSdkStream 구현을 바꿔 둘 수 있어 처음 구현(collect 라인을 흘림)으로 되돌린다.
    vi.mocked(runSdkStream).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const section = '## 정해 주세요\n1. A안으로 할까요?\n2. B안은 보류할까요?';
  // 끝이 「정해 주세요」 절이고 전체 길이가 정확히 length 인 결과 글.
  const sized = (length: number, prefix = '') => `${prefix}${'가'.repeat(length - prefix.length - section.length - 2)}\n\n${section}`;

  async function run(final: string, test = false) {
    vi.mocked(runSdkCollect).mockResolvedValue([resultLine('success', final)]);
    const c = client();
    await runRecurring(test ? { ...payload, runId: '3-t1790000000123', round: undefined } : payload, { client: c }, { test });
    return c.scoped.reportRecurringRun.mock.calls[0][2];
  }

  // 줄인 글의 공통 조건 — 한도 안, 앞 글과 절이 남고 질문으로 보고.
  function expectClipped(report: { message: string; question?: boolean }, max: number) {
    expect(report.message.length).toBeLessThanOrEqual(max);
    expect(report.message.startsWith('가')).toBe(true);
    expect(report.message.endsWith(section)).toBe(true);
    expect(report.question).toBe(true);
  }

  it.each([
    ['「정해 주세요」', ''],
    ['표지', '[확인 필요] '],
  ])('정기 회차(%s) — 4000자를 넘으면 절을 남기고 줄인다', async (_name, marker) => {
    expectClipped(await run(sized(5000, marker)), 4000);
  });

  it('정기 회차 — 정확히 4000자면 그대로 보낸다', async () => {
    const final = sized(4000);
    expect((await run(final)).message).toBe(final);
  });

  it('테스트 실행 — 3988자면 그대로 보낸다', async () => {
    const final = sized(3988);
    expect((await run(final, true)).message).toBe(final);
  });

  it.each([3989, 5000])('테스트 실행 — %i자면 「지금 실행」 머리말 몫을 뺀 한도로 줄인다', async (length) => {
    expectClipped(await run(sized(length), true), 3988);
  });

  // 절이 글 첫 줄에 오면 API 가 붙이는 「**[지금 실행]** 」이 제목 줄에 붙어, 답을 받은 이어 처리가 「정해 주세요」 질문으로 알아보지 못한다.
  it.each([
    ['짧은 절', section],
    ['앞 글이 모두 잘리는 긴 절', `앞 글\n\n## 정해 주세요\n1. ${'가'.repeat(4000)}`],
  ])('테스트 실행(%s) — 머리말을 붙여도 절 제목이 따로 한 줄이다', async (_name, final) => {
    const { message } = await run(final, true);
    // API 는 보고 글의 앞뒤 공백을 지운 뒤(strip) 머리말을 붙인다.
    expect(hasDecisionSection(`**[지금 실행]** ${message.trim()}`)).toBe(true);
    expect(message.length).toBeLessThanOrEqual(3988);
  });
});
