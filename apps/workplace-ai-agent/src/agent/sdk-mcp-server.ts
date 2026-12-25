// 인-프로세스 Workplace MCP 서버(#462 슬라이스 3·4) — CLI 가 stdio child 로 띄우던
// workplace-mcp-server.ts 를 대체한다. buildTools()(단일 진실원천)의 McpTool[] 을
// SDK SdkMcpToolDefinition[] 로 얇게 어댑트해 createSdkMcpServer 로 인-프로세스 등록한다.
// 컨텍스트(onBehalfOf/threadBinding/delegationContext)·호스트 브리지·도구 로깅은 인자로 직접 받는다.
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type { McpSdkServerConfigWithInstance, SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { inputSchemaKeepingUnknownArgs, summarizeToolResult, toMcpContent, unknownArgsMessage } from '@smart-workplace/mcp-tools-shared';

import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import { buildTools, type HostBridge, type McpProfile, type McpTool } from '../mcp/tools.js';
import type { RecurringPermit } from '../mcp/recurring-permits.js';

// #462 슬라이스4: 도구 호출 라이브 발행 한 줄. (이전 tool-use-log.ts 에서 이동 — 어댑터가 emit 하는 곳.)
// CLI 의 stdio stream-json 이 못 주던 라이브 tool_use_start 와, 서브에이전트 nested 호출(#449 collapse)을
// 인-프로세스 어댑터 한 곳에서 포착한다.
export interface ToolUseLine {
  seq: number; // 호출마다 부여하는 단조 증가 번호(start/result 매칭용)
  event: 'tool_use_start' | 'tool_result';
  toolName: string;
  args?: Record<string, unknown>; // start 에만
  isError?: boolean; // result 에만
  // result 에만(이미지는 base64 대신 `[image/png 6KB]` 요약 — WP-240).
  // WP-3250: 웹 도구(WebSearch·WebFetch, opencode websearch) 줄의 result 는 한도 정리 답의 근거 글이며 SSE 로는 나가지 않는다.
  result?: string;
  // WP-3188: WebSearch 결과 줄(오류 아님)에만 — 답 아래 「웹 출처」 링크 목록의 근거. http/https·최대 10개.
  webSources?: { title?: string; url: string }[];
}

// 어댑터에 주입하는 도구-로깅 컨텍스트. onTool 과 공유 seq 카운터(서버 인스턴스 스코프).
interface AdaptCtx {
  onTool?: (line: ToolUseLine) => void;
  nextSeq: () => number;
}

// 단일 McpTool → SDK SdkMcpToolDefinition 어댑터.
// - inputSchema: 모르는 키를 남기는 객체 스키마(WP-1568). 전에는 raw shape(.shape)를 넘겨 SDK 가 틀린 인자 이름을 조용히 지웠다.
//   SDK 는 ZodObject 를 그대로 등록하고(shape 일 때만 다시 만든다), 모델에 보이는 JSON Schema 는 shape 때와 같다(공유 헬퍼 주석·테스트).
// - 모르는 인자 이름이 오면 핸들러를 부르지 않고 isError + 쓸 수 있는 인자 이름(WP-1568).
// - handler: string 반환 → {content:[{type:'text',text}]}, content 블록 배열(이미지 등)은 그대로(WP-240),
//   throw → {isError:true,...}.
// - annotations: McpTool.annotations 를 그대로 전달(공유 도구만 값이 있다).
// - ctx 있으면 호출 직전/직후 onTool 로 라이브 발행(같은 seq 로 start/result 매칭).
// 반환 제네릭은 SdkMcpToolDefinition<any> — <z.ZodRawShape> 로 좁히면 InferShape 가 never 추론.
// (의도적 any: SDK 타입의 한계로 정확한 shape 제네릭을 줄 수 없음 → 룰 단건 비활성)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function adaptMcpTool(t: McpTool, ctx?: AdaptCtx): SdkMcpToolDefinition<any> {
  return {
    name: t.name,
    description: t.description,
    inputSchema: inputSchemaKeepingUnknownArgs(t.inputSchema),
    // WP-342: 공유 도구의 연산 성격 힌트. Claude Code 가 readOnlyHint 를 동시 실행 가능 여부로 읽는다(없으면 직렬 실행).
    annotations: t.annotations,
    async handler(args: unknown) {
      const seq = ctx ? ctx.nextSeq() : 0;
      if (ctx?.onTool) {
        ctx.onTool({ seq, event: 'tool_use_start', toolName: t.name, args: args as Record<string, unknown> });
      }
      // WP-1568: 틀린 인자 이름이 있으면 실행하지 않는다 — 버리고 실행하면 모델은 성공으로 알고 값이 빠진 결과(예: 본문 없는 이슈)를 남긴다.
      // 도구 줄(onTool)에는 오류 결과로 남겨 실행 기록에서도 보이게 한다.
      const unknownArgs = unknownArgsMessage(t.inputSchema, args);
      if (unknownArgs) {
        if (ctx?.onTool) ctx.onTool({ seq, event: 'tool_result', toolName: t.name, isError: true, result: unknownArgs });
        return { isError: true, content: [{ type: 'text', text: unknownArgs }] };
      }
      try {
        const out = await t.handler(args);
        if (ctx?.onTool) {
          ctx.onTool({ seq, event: 'tool_result', toolName: t.name, isError: false, result: summarizeToolResult(out) });
        }
        return { content: toMcpContent(out) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (ctx?.onTool) ctx.onTool({ seq, event: 'tool_result', toolName: t.name, isError: true, result: msg });
        return { isError: true, content: [{ type: 'text', text: msg }] };
      }
    },
  };
}

// 프로필별 인-프로세스 MCP 서버 생성. 서버명은 반드시 'workplace'
// (도구 네임스페이스 mcp__workplace__* → allowlist·stripMcpPrefix 와 매치).
export function buildInProcessWorkplaceMcpServer(i: {
  client: WorkplaceApiClient;
  onBehalfOfId: number;
  profile: McpProfile;
  threadBinding?: { channelId: number; parentMessageId: number };
  delegationContext?: { actorId: number; channelId: number; parentMessageId?: number };
  // #462 슬라이스4: 호스트 브리지(propose/submit/unassign 콜백)·도구 로깅 콜백.
  hostBridge?: HostBridge;
  onTool?: (line: ToolUseLine) => void;
  // WP-244: chat 프로필 실행 스레드 바인딩.
  chatThreadId?: number;
  // WP-234: 메인 AI 채팅 세션 바인딩.
  homeSessionId?: string;
  // WP-1313: recurring-test 프로필에서 실행을 허락한 되돌릴 수 없는 쓰기(테스트 질문의 이어 처리).
  recurringPermits?: readonly RecurringPermit[];
  // WP-1816: 도구 신원이 AI 자신인 반복 실행(true)만 add_issue_chat 을 싣는다.
  recurringSelfIdentity?: boolean;
  // WP-3188: 실행 하나가 나눠 쓰는 seq 공급. 내장 웹 도구 훅(sdk-runner)이 같은 공급으로 줄을 내므로 MCP 줄과 seq 가 겹치지 않는다.
  nextSeq?: () => number;
}): McpSdkServerConfigWithInstance {
  const tools = buildTools(
    i.client,
    i.onBehalfOfId,
    i.profile,
    i.threadBinding,
    i.delegationContext,
    i.hostBridge,
    i.chatThreadId,
    i.homeSessionId,
    // WP-250: Claude 는 이미지를 볼 수 있어 페이지 보기를 연다.
    true,
    i.recurringPermits,
    i.recurringSelfIdentity,
  );
  // 라우터·서브에이전트 호출이 같은 인스턴스를 공유하므로 seq 카운터 1개로 전체 순서 보존.
  let seq = 0;
  const ctx: AdaptCtx = { onTool: i.onTool, nextSeq: i.nextSeq ?? (() => (seq += 1)) };
  return createSdkMcpServer({ name: 'workplace', tools: tools.map((t) => adaptMcpTool(t, ctx)) });
}
