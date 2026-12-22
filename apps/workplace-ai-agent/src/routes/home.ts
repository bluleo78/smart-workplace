// 홈 컴포즈 SSE 라우트 — workplace-api 가 SSE 패스스루로 소비한다.
// 본문에 비서 설정(assistantAgentId/model/thinkingDepth/maxTurns/timeoutMs) + 쿼리를 포함한다(#50).
// 토큰은 event: delta 로 점진 발행, 종료는 event: done {fullText, widgets}, 실패는 event: error.
// 연결 종료(req close) 시 AbortController 로 하위 CLI child 를 kill 해 자원 누수를 막는다.
import { randomUUID } from 'node:crypto';

import { isMemoryTool } from '@smart-workplace/mcp-tools-shared';
import { Router } from 'express';
import { z } from 'zod';

import { homeChatAttachmentSchema } from '../agent/home-attachments.js';
import { memoryDateSchema, memoryScopeSchema, parseMemoryItems } from '../agent/memory-block.js';
import { type RunAgentDeps } from '../agent/run-agent.js';
import { runAiChatStream } from '../agent/run-ai-chat.js';
import { homeContextSummaryInput, runHomeContextSummary } from '../agent/run-home-context-summary.js';
import { runHomePriorityClassify } from '../agent/run-home-priority-classify.js';
import { memoryCleanupInput, runMemoryCleanup } from '../agent/run-memory-cleanup.js';
import {
  runSharedMemoryCheck,
  runSharedMemoryExtract,
  sharedMemoryCheckInput,
  sharedMemoryExtractInput,
} from '../agent/run-shared-memory.js';
import { runSuggestions, suggestionsInput } from '../agent/run-suggestions.js';
import { markScopeFailed } from '../ai-run/scope.js';
import { log } from '../logger.js';
import { parseMemoryToolResult } from '../mcp/memory-tools.js';
import { screenContextSchema } from '../agent/screen-context.js';
import { currentSpaceField, sharedMemoryFields } from '../agent/shared-memory-block.js';
import { thinkingDepthSchema } from '../agent/thinking.js';
import { WEB_URL_MAX_LENGTH } from '../agent/web-fetch-guard.js';
import { chatErrorData, sendIfProviderLimit } from './provider-failure.js';

// 홈 우선순위 분류 요청 바디 검증 — workplace-api AiAgentPriorityClient 가 보내는 계약과 필드명이 정확히 일치해야 한다.
const priorityClassifySchema = z.object({
  items: z.array(
    z.object({
      sourceType: z.string(),
      sourceId: z.string(),
      title: z.string(),
      context: z.string(),
    }),
  ),
  assistantAgentId: z.number(),
  model: z.string(),
  maxTurns: z.number(),
  timeoutMs: z.number(),
});

export const chatSchema = z
  .object({
    // 공백 전용 쿼리("   ")는 trim 후 빈 문자열 — 아래 refine 이 이번 메시지 첨부가 없으면 거부한다 (#430).
    // WP-234: 첨부만 보낸 메시지는 query 가 빈 문자열로 온다(러너가 DEFAULT_ATTACHMENT_QUERY 로 대체).
    // WP-674: API(HomeChatRequest.QUERY_MAX)와 같은 10000자 상한 — 넘는 글이 그대로 모델에 넘어가지 않게.
    query: z.string().trim().max(10000),
    recentContext: z
      // WP-3249: origin 은 USER 줄의 요청 출처(선택, 구 API 는 생략 → TYPED 로 본다).
      .array(z.object({ role: z.string(), content: z.string(), origin: z.string().max(16).nullish() }))
      .optional(),
    // WP-3249: 이번 요청 글의 출처(TYPED|SUGGESTION|RETRY). 없음·모르는 값은 TYPED — 400 으로 막지 않는다(롤링 배포 호환).
    queryOrigin: z.string().max(16).nullish(),
    assistantAgentId: z.number().int().positive(),
    // #376: 요청 사용자 ID — MCP 도구 컨텍스트를 assistantAgentId 아닌 실제 요청자로 설정하기 위해 전달.
    userId: z.number().int().positive(),
    // #719: 요청자의 active-tenant(nullable). workplace-api 대리 호출 시 X-On-Behalf-Of-Tenant 로
    // 되돌려 보내, 다중/무 멤버십일 때 AgentTenantResolver 가 fail-closed 되는 것을 막는다.
    tenantId: z.number().int().positive().nullish(),
    model: z.string().min(1),
    // WP-1322: DEFAULT·LOW~MAX. 옛 값(NONE/NORMAL/DEEP)은 롤링 배포 호환으로 받아 DEFAULT 로 바꾼다.
    thinkingDepth: thinkingDepthSchema,
    maxTurns: z.number().int().positive(),
    timeoutMs: z.number().int().positive(),
    // WP-232: 누적 요약(nullable). API 는 요약이 없으면 null 을 보낸다. plain z.object 는 미정의 키를 버리므로 명시.
    contextSummary: z.string().nullish(),
    // WP-54: 현재 화면 컨텍스트(nullable). plain z.object 는 미정의 키를 버리므로 명시해야 전달된다.
    screenContext: screenContextSchema.nullish(),
    // WP-234: 세션 id — read_chat_attachment 를 이 세션에 묶는다. 운영은 ai-agent 를 먼저 재기동하므로
    // 구 API(필드 없음)도 받아야 해 선택으로 둔다.
    sessionId: z.uuid().nullish(),
    // WP-234: 세션 전체 첨부(요약 경계 이전 포함) — 매 턴 프롬프트 블록의 근거. 구 API 는 생략 → 빈 배열.
    attachments: z
      .array(homeChatAttachmentSchema)
      .nullish()
      .transform((v) => v ?? []),
    // WP-55: 사용자 메모리(API 가 매 턴 최신순 ≤50개). 구 API 는 생략 → 빈 배열(ai-agent 를 먼저 재기동한다).
    // 항목은 하나씩 검증해 틀린 것만 버린다 — 나중에 API 가 새 kind 를 더해도(ai-agent 가 먼저 배포된다) 채팅 전체가 400 이 되지 않게.
    // 버린 개수(dropped)를 함께 돌려 라우트가 로그로 남긴다(요청 본문을 다시 읽지 않는다).
    memories: z
      .array(z.unknown())
      .nullish()
      .transform((v) => parseMemoryItems(v)),
    // WP-55: 메모리 사용 여부. 구 API(필드 없음)는 null/undefined → 러너가 꺼짐으로 다룬다(메모리 엔드포인트가 없을 수 있다).
    memoryEnabled: z.boolean().nullish(),
    // WP-3175: 웹 검색 사용 여부(관리자 허용 AND 개인 값 — API 가 계산해 늘 싣는다). 받아서 실행 입력으로 넘기기만 한다
    // (도구·프롬프트 반영은 WP-3187). 구 API 는 생략/null.
    webSearchEnabled: z.boolean().nullish(),
    // WP-3238: 서버가 저장해 둔 앞 실행의 확인된 웹 주소(WebFetch 시드). 구 API 요청은 없다.
    webFetchSeedUrls: z.array(z.string().max(WEB_URL_MAX_LENGTH)).max(500).optional(),
    // WP-379: 지금 화면 앱 — 블록의 "지금 화면" 안내용(주입 필터는 API 가 이미 했다). 구 API 는 생략, 모르는 값은 null 로 받아 채팅을 막지 않는다.
    app: memoryScopeSchema.nullish().catch(null),
    // WP-380: 서버 오늘(Asia/Seoul) — 블록의 오늘 줄. 구 API 는 생략, 형식이 틀리면 null(오늘 줄만 빠진다).
    today: memoryDateSchema.nullish().catch(null),
    // WP-383: 블록에 넣지 않은 유효 메모리 수(다른 범위 포함). 구 API 는 생략, 틀린 값은 0 — "더 있음" 줄만 빠지고 채팅은 그대로다.
    memoryMoreCount: z
      .number()
      .int()
      .nonnegative()
      .nullish()
      .catch(null)
      .transform((v) => v ?? 0),
    // WP-386: 공용 메모리(조직 + 그 메시지의 공간, API 예산 안)와 넘친 개수 — 메모리 사용이 꺼져도 온다. 구 API 는 생략 → 빈 배열·0.
    ...sharedMemoryFields,
    // WP-386: 그 메시지의 공간(API 가 권한을 확인해 저장한 값) — 블록의 "지금 공간" 줄. 구 API 는 생략, 모르는 값은 null.
    currentSpace: currentSpaceField,
  })
  .refine((d) => d.query.length > 0 || d.attachments.some((a) => a.current), {
    message: 'query 가 비어 있으면 이번 메시지 첨부가 있어야 합니다',
    path: ['query'],
  });

export function createHomeRouter(deps: RunAgentDeps): Router {
  const router = Router();

  router.post('/ai/chat', async (req, res) => {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }

    // SSE 헤더 — flushHeaders 로 즉시 내보내 프록시/클라 버퍼링을 막는다.
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // 요청별 고유 ID 생성 — 시작/완료/오류 로그를 end-to-end 로 추적하기 위해 사용한다.
    const requestId = randomUUID();
    const startedAt = Date.now();
    const { memories: { items: memories, dropped }, ...d } = parsed.data;
    // WP-55: 모양이 틀린 메모리 항목은 스키마가 버린다 — 버린 개수만 남긴다(내용은 로그에 싣지 않는다 — 사용자 메모리).
    if (dropped > 0) log.warn('ai-chat', 'memories_dropped', { requestId, dropped });
    log.info('ai-chat', 'start', {
      requestId,
      agentId: d.assistantAgentId,
      userId: d.userId,
      model: d.model,
      thinkingDepth: d.thinkingDepth,
      maxTurns: d.maxTurns,
      queryLen: d.query.length,
      query: d.query.slice(0, 200),
    });

    // 연결 종료 감지 — abort 시 (1) 추가 write 중단, (2) 하위 CLI child kill.
    // 단, 정상 종료(res.end 후)로 인한 close 는 무시한다(이미 끝난 응답을 abort 로 오인 금지).
    let aborted = false;
    const ac = new AbortController();
    res.on('close', () => {
      if (res.writableEnded) return; // 정상 완료 후 close — 무시
      aborted = true;
      ac.abort();
    });

    try {
      const result = await runAiChatStream(
        { ...d, memories, requestId },
        deps,
        (text) => {
          if (aborted) return;
          res.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`);
        },
        ac.signal,
        (label) => {
          // #333: 위임 진행 버블 — 서브에이전트 위임 시작 시 한 단계 표시.
          if (aborted) return;
          res.write(`event: progress\ndata: ${JSON.stringify({ label })}\n\n`);
        },
        (line) => {
          // 도구 호출 라이브 — start/result 를 phase 로 정규화해 발행. raw result 문자열은 제외.
          if (aborted) return;
          const phase = line.event === 'tool_use_start' ? 'start' : 'result';
          const payload: Record<string, unknown> = { seq: line.seq, phase, toolName: line.toolName };
          if (line.args) payload.args = line.args;
          if (line.event === 'tool_result') {
            payload.isError = line.isError ?? false;
            // WP-3188: 웹 검색 결과 줄의 출처 목록 — 있을 때만 싣는다(API 가 검증해 저장하고 웹이 답 아래 「웹 출처」로 그린다).
            if (line.webSources && line.webSources.length > 0) payload.webSources = line.webSources;
            // WP-55: 메모리 도구(허용 목록)의 성공 결과만 파싱해 싣는다 — API 되돌리기 블록·웹 결과 줄의 근거. 다른 도구 결과는 계속 버린다.
            if (!line.isError && isMemoryTool(line.toolName)) {
              const memory = parseMemoryToolResult(line.result);
              if (memory) payload.memory = memory;
            }
          }
          res.write(`event: tool\ndata: ${JSON.stringify(payload)}\n\n`);
        },
        (text) => {
          // #463: 라우터 자유 prose 라이브 delta — onText(위임 답)와 동일 채널.
          if (aborted) return;
          res.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`);
        },
      );
      if (!aborted) {
        // #351: pending_action 을 done 앞에 발행(결정적 순서) — 확인 카드. 다건 제안은 배열로 1회 발행.
        if (Array.isArray(result.pendingActions) && result.pendingActions.length > 0) {
          res.write(`event: pending_action\ndata: ${JSON.stringify(result.pendingActions)}\n\n`);
        }
        // #432: done 이벤트에 토큰 사용량(usage) 포함 — 없으면 null.
        // WP-139: 답 출처(source)를 추가 필드로 — 구 API 는 무시한다.
        res.write(`event: done\ndata: ${JSON.stringify({ fullText: result.fullText, widgets: result.widgets, usage: result.usage, source: result.source, webUrls: result.webUrls ?? [] })}\n\n`);
        res.end();
        log.info('ai-chat', 'done', {
          requestId,
          durationMs: Date.now() - startedAt,
          answerLen: result.fullText.length,
          widgetCount: Array.isArray(result.widgets) ? result.widgets.length : 0,
        });
      } else {
        // 클라이언트 연결이 끊긴 채 완료 — 중단으로 기록.
        log.info('ai-chat', 'aborted', { requestId, durationMs: Date.now() - startedAt });
      }
    } catch (e) {
      // 러너는 성공했어도 스트림 처리 중 실패하면 상태가 200 이라 SUCCEEDED 로 남으므로 기록에 실패를 알린다(WP-1828).
      markScopeFailed('stream_error', e instanceof Error ? e.message : String(e));
      console.error('[ai-chat] 실패:', e instanceof Error ? e.message : String(e));
      log.error('ai-chat', 'error', {
        requestId,
        durationMs: Date.now() - startedAt,
        error: e instanceof Error ? e.message : String(e),
      });
      // 연결이 살아 있을 때만 error 발행(닫힌 소켓 write → EPIPE 방지).
      if (!aborted) {
        res.write(`event: error\ndata: ${JSON.stringify(chatErrorData(e))}\n\n`);
        res.end();
      }
    }
  });

  // 홈 우선순위 분류 — workplace-api 가 동기 호출. 후보 항목별 중요도·긴급도 점수(0~100)+근거 반환.
  // issue.ts 핸들러 팩토리 패턴 미러 — zod 검증 → 러너 호출 → 400/200/502 응답.
  router.post('/home/priority-classify', async (req, res) => {
    const parsed = priorityClassifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      res.status(200).json(await runHomePriorityClassify(parsed.data, deps));
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_priority_classify', e)) return;
      console.error('[home-priority-classify] 실패:', e instanceof Error ? e.message : String(e));
      res.status(502).json({ error: 'home_priority_classify_failed' });
    }
  });

  // WP-232: 메인 AI 채팅 누적 요약 — workplace-api 가 동기 호출. 400(스키마)/200/502(러너 실패).
  router.post('/home/context-summary', async (req, res) => {
    const parsed = homeContextSummaryInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      res.status(200).json(await runHomeContextSummary(parsed.data, deps));
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_context_summary', e)) return;
      console.error('[home-context-summary] 실패:', e instanceof Error ? e.message : String(e));
      res.status(502).json({ error: 'home_context_summary_failed' });
    }
  });

  // WP-139: 빈 대화 추천·답 뒤 후속 질문(WP-1569: 이슈 챗 질문 글의 답 선택지 answer 모드 포함) — workplace-api 가 동기 호출. 400(스키마)/200/502(실행 실패 → API 는 빈 결과).
  router.post('/home/suggestions', async (req, res) => {
    const parsed = suggestionsInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      res.status(200).json(await runSuggestions(parsed.data, deps));
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_suggestions', e)) return;
      log.error('suggestions', 'error', {
        mode: parsed.data.mode,
        agentId: parsed.data.agentId,
        error: e instanceof Error ? e.message : String(e),
      });
      res.status(502).json({ error: 'home_suggestions_failed' });
    }
  });

  // WP-385: 대화가 끝난 뒤 메모리 정리 — workplace-api 예약 작업이 동기 호출. 400(스키마)/200(깨진 출력은 빈 ops)/502(실행 실패 → API 가 실패 횟수를 센다).
  router.post('/home/memory-cleanup', async (req, res) => {
    const parsed = memoryCleanupInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      res.status(200).json(await runMemoryCleanup(parsed.data, deps));
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_memory_cleanup', e)) return;
      log.error('memory-cleanup', 'error', {
        agentId: parsed.data.agentId,
        error: e instanceof Error ? e.message : String(e),
      });
      res.status(502).json({ error: 'home_memory_cleanup_failed' });
    }
  });

  // WP-386: 공용성 검사 — workplace-api 가 직접 요청(15초)·배경 추출(40초)에서 동기 호출. 400/200/502.
  // 깨진 출력(빈 results — 후보는 늘 1개 이상이다)도 실행 실패와 같이 502 — API 는 502 를 모두 불통과로 본다.
  // 로그에 agentId(사용자 비서)를 남기지 않는다 — 발화자 추적 금지(스펙 6.3).
  router.post('/home/shared-memory-check', async (req, res) => {
    const parsed = sharedMemoryCheckInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      const out = await runSharedMemoryCheck(parsed.data, deps);
      if (out.results.length === 0) throw new Error('판정 출력이 깨졌습니다');
      res.status(200).json(out);
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_shared_memory_check', e)) return;
      log.error('shared-memory', 'check_error', {
        spaceType: parsed.data.spaceType,
        error: e instanceof Error ? e.message : String(e),
      });
      res.status(502).json({ error: 'home_shared_memory_check_failed' });
    }
  });

  // WP-386: 공용 추출 — 배경 정리 예약 작업이 공간마다 동기 호출. 400/200(깨진 출력은 빈 ops)/502(API 가 그 공간만 건너뛴다).
  router.post('/home/shared-memory-extract', async (req, res) => {
    const parsed = sharedMemoryExtractInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload', issues: parsed.error.issues });
      return;
    }
    try {
      res.status(200).json(await runSharedMemoryExtract(parsed.data, deps));
    } catch (e) {
      if (sendIfProviderLimit(res, 'home_shared_memory_extract', e)) return;
      log.error('shared-memory', 'extract_error', {
        spaceType: parsed.data.spaceType,
        error: e instanceof Error ? e.message : String(e),
      });
      res.status(502).json({ error: 'home_shared_memory_extract_failed' });
    }
  });

  return router;
}
