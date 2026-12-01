// Express 부트 — 환경변수 검증 → /health → /events → 전역 에러 핸들러 → graceful shutdown(진행 중 작업 대기, WP-167).
// #34: INTERNAL_SERVICE_TOKEN 단일 부트스트랩. WORKPLACE_AGENT_API_KEY 제거.
// 호출 시 X-On-Behalf-Of 헤더로 대행 AGENT 명시.
import express, { type NextFunction, type Request, type Response } from 'express';
import dotenv from 'dotenv';

import { createWorkplaceApiClient } from './clients/workplace-api.js';
import { closeAllServers } from './agent/opencode-server-pool.js';
import { DEFAULT_PORT } from './constants.js';
import { AiRunReporter, formatRunIds } from './ai-run/reporter.js';
import { closeOpenAiRunScopes } from './ai-run/scope.js';
import { gracefulShutdown } from './graceful-shutdown.js';
import { internalAuth } from './middleware/internal-auth.js';
import { aiRunScopeMiddleware } from './middleware/ai-run-scope.js';
import { healthRouter } from './routes/health.js';
import { createEventsRouter } from './routes/events.js';
import { createHomeRouter } from './routes/home.js';
import { createMailRouter } from './routes/mail.js';
import { createMessagingRouter } from './routes/messaging.js';
import { createWikiRouter } from './routes/wiki.js';
import { createIssueRouter } from './routes/issue.js';
import { createDriveRouter } from './routes/drive.js';
import { createInternalBridgeRouter } from './routes/internal-bridge.js';
import { createModelsRouter } from './routes/models.js';
import { JSON_BODY_LIMIT } from './index-config.js';

dotenv.config({ path: '.env.local' });
dotenv.config();

const REQUIRED_ENV = [
  'INTERNAL_SERVICE_TOKEN',
  'WORKPLACE_API_BASE_URL',
];
for (const k of REQUIRED_ENV) {
  if (!process.env[k]) {
    console.error(`[ai-agent] ${k} 미설정 — 부트 중단`);
    process.exit(1);
  }
}

// 모든 workplace-api 호출은 Internal 인증 + X-On-Behalf-Of 헤더로 대행 AGENT 명시.
const workplaceApi = createWorkplaceApiClient({
  baseURL: process.env.WORKPLACE_API_BASE_URL,
  internalToken: process.env.INTERNAL_SERVICE_TOKEN ?? '',
});

// WP-1828: AI 처리 기록 묶음 전송기 — 주기·종료 때 API 로 비운다.
const aiRunReporter = new AiRunReporter({ send: (runs) => workplaceApi.reportAiRuns(runs) });

const app = express();
const PORT = Number(process.env.PORT ?? DEFAULT_PORT);

app.use(express.json({ limit: JSON_BODY_LIMIT }));
app.use(healthRouter);
app.use(internalAuth);
// WP-1828: 표에 있는 경로의 요청마다 AI 처리 범위를 열어 기록한다.
app.use(aiRunScopeMiddleware(aiRunReporter));
app.use(createEventsRouter({ client: workplaceApi, aiRunSink: aiRunReporter }));
app.use(createHomeRouter({ client: workplaceApi }));
app.use(createMailRouter({ client: workplaceApi }));
app.use(createMessagingRouter({ client: workplaceApi }));
app.use(createWikiRouter({ client: workplaceApi }));
app.use(createIssueRouter({ client: workplaceApi }));
app.use(createDriveRouter({ client: workplaceApi }));
app.use(createInternalBridgeRouter());
app.use(createModelsRouter());

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[ai-agent] unhandled error:', err);
  res.status(500).json({ error: 'internal_error' });
});

process.on('unhandledRejection', (reason: unknown) => {
  const m = reason instanceof Error ? reason.message : String(reason);
  if (m.includes('aborted')) {
    console.warn('[process] suppressed abort rejection:', m);
  } else {
    console.error('[process] unhandled rejection:', reason);
  }
});

const server = app.listen(PORT, () => {
  console.log(`workplace-ai-agent listening on :${PORT}`);
  console.log(`  GET  /health`);
  console.log(`  POST /events`);
  console.log('  POST /ai/chat');
  console.log('  POST /mail/analyze-content | /mail/analyze-personal | /mail/reply-draft | /mail/draft-coaching | /mail/issue-draft');
  console.log('  POST /messaging/classify');
  console.log('  POST /wiki/compose (SSE)');
  console.log('  POST /internal/bridge/:runId');
  console.log('  POST /models/list');
  aiRunReporter.start();
});

// 종료 대기 상한 — 에이전트 실행 타임아웃(300s) + 실행 전 준비(자격 조회·첨부 다운로드) 여유. 차트의
// terminationGracePeriodSeconds 는 preStop 대기 + 이 값보다 커야 한다(WP-167, 넘으면 SIGKILL).
const SHUTDOWN_DRAIN_MS = Number(process.env.SHUTDOWN_DRAIN_MS ?? 330_000);
let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) {
    // 대기 중 두 번째 신호(로컬 Ctrl-C 재입력 등) — 기다리지 않고 바로 정리·종료
    console.log(`[ai-agent] ${signal} again — 대기 없이 종료`);
    closeAllServers();
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`[ai-agent] ${signal} received, shutting down...`);
  void gracefulShutdown({
    server,
    drainTimeoutMs: SHUTDOWN_DRAIN_MS,
    // 진행 중 실행이 끝난 뒤에 opencode 서버(및 그 stdio MCP 자식 프로세스)를 정리 — 안 하면 좀비 프로세스로 남는다.
    // 먼저 닫으면 실행 중이던 에이전트가 끊긴다.
    cleanup: async () => {
      // WP-2235: 종료 중에는 요청 타임아웃(10초)을 재시도하지 않는다 — flush 상한(5초)보다 길다.
      aiRunReporter.beginShutdown();
      // WP-1828: 남은 기록을 최대 5초 안에 비운 뒤 서버를 정리 — 전송이 느려도 종료를 막지 않는다.
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5_000);
      });
      await Promise.race([aiRunReporter.flush(), limit]);
      clearTimeout(timer);
      aiRunReporter.stop();
      closeAllServers();
    },
    // WP-2235: 상한에 걸려 버려질 실행의 열린 AI 처리 범위를 shutdown 으로 닫는다 — cleanup 의 flush 가 그 기록을 내보낸다.
    onDrainTimeout: () => {
      const closed = closeOpenAiRunScopes('shutdown', `종료 대기 상한(${SHUTDOWN_DRAIN_MS}ms)에 걸려 중단`);
      console.warn(
        closed.length === 0
          ? '[ai-agent] 종료 대기 상한 — 열린 처리 기록 없음'
          : `[ai-agent] 종료 대기 상한 — 처리 기록 ${closed.length}건을 shutdown 으로 닫음: ${formatRunIds(closed.map((c) => `${c.runId}(${c.kind})`))}`,
      );
    },
    exit: (code) => process.exit(code),
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
