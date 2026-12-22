// Wiki S3(A3): 인에디터 /ai 컴포즈 SSE 라우트 — workplace-api 가 SSE 패스스루로 소비한다.
// 본문에 비서 설정(assistantAgentId/model/thinkingDepth/maxTurns/timeoutMs) + 컴포즈 컨텍스트를 포함한다.
// 토큰은 event: delta 로 점진 발행, 종료는 event: done, 실패는 event: error.
// 연결 종료(req close) 시 AbortController 로 하위 CLI child 를 kill 해 자원 누수를 막는다.
import { Router } from 'express';
import { z } from 'zod';

import { readOnlyMemoriesField } from '../agent/memory-block.js';
import { sharedMemoryFields } from '../agent/shared-memory-block.js';
import { type RunAgentDeps } from '../agent/run-agent.js';
import { runWikiCompose } from '../agent/run-wiki-compose.js';
import { runWikiMinutes } from '../agent/run-wiki-minutes.js';
import { runWikiSummarize } from '../agent/run-wiki-summarize.js';
import { thinkingDepthSchema } from '../agent/thinking.js';
import { markScopeFailed } from '../ai-run/scope.js';
import { handler } from './mail.js';

// WP-301 노트 상단 요약 요청 스키마(workplace-api WikiAiAgentSummaryClient.Req 와 1:1).
export const wikiSummarizeSchema = z.object({
  title: z.string(),
  body: z.string().min(1),
  assistantAgentId: z.number().int().positive(),
  model: z.string().min(1),
  maxTurns: z.number().int().positive(),
  timeoutMs: z.number().int().positive(),
});

// WP-3233 회의록 항목 뽑기·합치기 요청 스키마(workplace-api MinutesAgentClient 와 1:1).
const minutesItemSchema = z.object({
  section: z.enum(['agenda', 'decision', 'todo', 'check']),
  text: z.string(),
  owner: z.string().nullable(),
  due: z.string().nullable(),
  refs: z.array(z.number().int()),
});

export const wikiMinutesSchema = z
  .object({
    step: z.enum(['extract', 'merge']),
    title: z.string(),
    notes: z.string(),
    utterances: z
      .array(z.object({ n: z.number().int(), speaker: z.string().nullable(), text: z.string() }))
      .nullish(),
    // API 가 쓰지 않는 쪽을 null 로 보내던 판과도 맞물리게 null 도 받는다(빈 값과 같다).
    items: z.array(minutesItemSchema).nullish(),
    assistantAgentId: z.number().int().positive(),
    model: z.string().min(1),
    maxTurns: z.number().int().positive(),
    timeoutMs: z.number().int().positive(),
  })
  // 발화(extract)·항목(merge)이 비면 뽑을 자료가 없다 — 400 으로 막아 AI 를 부르지 않는다.
  .refine((v) => (v.step === 'extract' ? (v.utterances?.length ?? 0) > 0 : (v.items?.length ?? 0) > 0), {
    message: 'empty_input',
  });

export const wikiComposeSchema = z.object({
  action: z.enum([
    'draft',
    'continue',
    'rewrite_tone',
    'translate',
    'expand',
    'condense',
    'polish',
    // WP-1302 노트 HTML 블록 「AI로 고치기」 — selection = 지금 HTML 소스, prompt = 고칠 지시, targets = 고른 요소 설명.
    'fix_html',
  ]),
  pageTitle: z.string(),
  pageBody: z.string(),
  selection: z.string().optional(),
  // WP-674: 초안 지시문은 API(WikiAiRequest.prompt)와 같은 4000자 상한 — selection 은 본문 상한(WP-625)을 따르므로 두지 않는다.
  prompt: z.string().max(4000).optional(),
  // WP-1302: 고른 요소(선택자 경로·태그·짧은 outerHTML·글자) 설명 — API(WikiAiRequest.targets)와 같은 상한(10개 · 개당 2000자).
  targets: z.array(z.string().max(2000)).max(10).optional(),
  // 비서 설정(ai/compose 와 동일 계약).
  assistantAgentId: z.number().int().positive(),
  model: z.string().min(1),
  // WP-1322: DEFAULT·LOW~MAX. 옛 값(NONE/NORMAL/DEEP)은 롤링 배포 호환으로 받아 DEFAULT 로 바꾼다.
  thinkingDepth: thinkingDepthSchema,
  maxTurns: z.number().int().positive(),
  timeoutMs: z.number().int().positive(),
  // WP-381: 공통 + 노트 메모리(읽기 전용). 구 API 는 생략 → 빈 배열.
  memories: readOnlyMemoriesField,
  ...sharedMemoryFields, // WP-386 조직 + 그 스페이스 공용 메모리
});

export function createWikiRouter(deps: RunAgentDeps): Router {
  const router = Router();

  // WP-301 노트 상단 요약: {title, body} → {summary} (비스트리밍 단발).
  router.post('/wiki/summarize', handler(wikiSummarizeSchema, runWikiSummarize, deps, 'wiki-summarize'));

  // WP-3233 회의록: step 이 extract 면 발화에서 항목 뽑기, merge 면 구간별 항목 합치기 → {items}.
  router.post('/wiki/minutes', handler(wikiMinutesSchema, runWikiMinutes, deps, 'wiki-minutes'));

  router.post('/wiki/compose', async (req, res) => {
    const parsed = wikiComposeSchema.safeParse(req.body);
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
      await runWikiCompose(
        parsed.data,
        deps,
        (text) => {
          if (aborted) return;
          res.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`);
        },
        ac.signal,
      );
      if (!aborted) {
        res.write(`event: done\ndata: {}\n\n`);
        res.end();
      }
    } catch (e) {
      console.error('[wiki-compose] 실패:', e instanceof Error ? e.message : String(e));
      // 연결이 살아 있을 때만 error 발행(닫힌 소켓 write → EPIPE 방지).
      if (!aborted) {
        // 러너는 성공했어도 SSE 가 실패했으니 기록에도 실패를 알린다(WP-1828).
        markScopeFailed('stream_error', e instanceof Error ? e.message : String(e));
        res.write(`event: error\ndata: ${JSON.stringify({ message: 'compose_failed' })}\n\n`);
        res.end();
      }
    }
  });

  return router;
}
