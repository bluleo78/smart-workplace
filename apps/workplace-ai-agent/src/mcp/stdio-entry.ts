#!/usr/bin/env node
// Task8: stdio MCP 엔트리포인트 — opencode 러너(Task9)가 별도 OS 프로세스로 spawn 하는
// `node stdio-entry.js`(또는 tsx). Claude Agent SDK 는 인-프로세스라 sdk-mcp-server.ts 로
// 도구를 등록하지만, opencode 는 별도 프로세스이므로 stdio 로만 도달 가능하다. buildTools()
// (단일 진실원천)를 그대로 재사용하고 @modelcontextprotocol/sdk 의 McpServer/StdioServerTransport
// 로 서빙한다. 서버명은 'workplace' 로 고정 — mcp__workplace__* 네임스페이스 정합(sdk-mcp-server.ts 참고).
//
// 컨텍스트는 env 로 수신한다(ACTING_AGENT_ID/ACTING_USER_ID 와 동일 패턴, sdk-runner.ts 참고).
// hostBridge 가 필요한 프로필(예: messaging L3 위임)은 MCP_BRIDGE_URL/MCP_BRIDGE_RUN_ID 로
// HTTP 콜백 브리지를 구성한다 — POST {MCP_BRIDGE_URL}/{runId} { kind, data }.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { inputSchemaKeepingUnknownArgs, replaceImagesWithNotice, toMcpContent, unknownArgsMessage } from '@smart-workplace/mcp-tools-shared';

import { createWorkplaceApiClient, type WorkplaceApiClient } from '../clients/workplace-api.js';
import { buildTools, type HostBridge, type McpProfile, type McpTool } from './tools.js';
import { recurringPermitSchema, type RecurringPermit } from './recurring-permits.js';

/** 허용 MCP 프로필 전체 — 테스트도 같은 목록을 쓰도록 export 한다(부팅은 isMain 일 때만이라 import 부작용 없음). */
export const MCP_PROFILES: readonly McpProfile[] = ['issue', 'issue-workflow', 'chat', 'home', 'messaging', 'assistant', 'recurring', 'recurring-test'];

export interface StdioEntryConfig {
  baseURL?: string;
  internalToken: string;
  profile: McpProfile;
  onBehalfOfId: number;
  threadBinding?: { channelId: number; parentMessageId: number };
  delegationContext?: { actorId: number; channelId: number; parentMessageId?: number };
  // WP-244: chat 프로필 실행 스레드 바인딩(MCP_CHAT_THREAD_ID).
  chatThreadId?: number;
  // WP-234: 메인 AI 채팅 세션 바인딩(MCP_HOME_SESSION_ID).
  homeSessionId?: string;
  // WP-259: 요청자 테넌트(MCP_ON_BEHALF_OF_TENANT) — 있으면 모든 api 호출에 X-On-Behalf-Of-Tenant 를 싣는다.
  onBehalfOfTenantId?: number;
  bridgeUrl?: string;
  bridgeRunId?: string;
  // WP-241: 모델이 이미지를 볼 수 있는지(MCP_VISION). false 면 도구 결과의 이미지를 안내 문구로 바꾼다.
  vision: boolean;
  // WP-250: 페이지 보기(read_file pages)를 열지(MCP_IMAGE_TOOLS=1). 러너가 이미지를 볼 수 있다고 확인한 모델에만 심는다.
  imageInput: boolean;
  // WP-1313: recurring-test 프로필에서 실행을 허락한 되돌릴 수 없는 쓰기(MCP_RECURRING_PERMITS, JSON {tool, args} 배열, WP-3602). 없으면 빈 목록.
  recurringPermits: RecurringPermit[];
  // WP-1816: 반복 실행의 도구 신원이 AI 자신인지(MCP_RECURRING_SELF=1). 미지정은 닫힘 — add_issue_chat 을 싣지 않는다.
  recurringSelfIdentity: boolean;
}

// 이미지를 볼 수 없는 모델에 이미지 대신 넘기는 안내. 시스템 프롬프트 규칙(NO_VISION_PROMPT_RULE)과 짝을 이룬다.
export const VISION_UNAVAILABLE_NOTICE =
  '— 현재 모델은 이미지를 볼 수 없습니다. 다시 첨부를 요청하지 말고, 비전(이미지) 지원 모델로 전환이 필요하다고 안내하세요.';

// WP-234: home_session.id 형식 — 경로 조각으로 쓰이므로 UUID 외 문자열은 부팅 단계에서 거부한다.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 선택 env 의 양의 정수 파싱 — 없으면 undefined, 있는데 양의 정수가 아니면 throw(MCP_CHAT_THREAD_ID·MCP_ON_BEHALF_OF_TENANT).
function optionalPositiveIntEnv(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name];
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} 는 양의 정수여야 합니다. 받은 값: ${raw}`);
  return n;
}

// env → 설정 파싱. 필수 항목 누락/형식 오류 시 throw(호출부에서 stderr 출력 + exit 1 처리).
// process.env 를 직접 참조하지 않고 인자로 받아 테스트 가능하게 한다.
export function parseConfigFromEnv(env: NodeJS.ProcessEnv): StdioEntryConfig {
  const baseURL = env.WORKPLACE_API_BASE_URL;
  if (!baseURL) throw new Error('WORKPLACE_API_BASE_URL 환경변수가 필요합니다.');

  const internalToken = env.INTERNAL_SERVICE_TOKEN;
  if (!internalToken) throw new Error('INTERNAL_SERVICE_TOKEN 환경변수가 필요합니다.');

  const profileRaw = env.MCP_PROFILE;
  if (!profileRaw || !MCP_PROFILES.includes(profileRaw as McpProfile)) {
    throw new Error(
      `MCP_PROFILE 환경변수가 올바르지 않습니다(허용값: ${MCP_PROFILES.join(', ')}). 받은 값: ${profileRaw ?? '(없음)'}`,
    );
  }
  const profile = profileRaw as McpProfile;

  const onBehalfOfRaw = env.MCP_ON_BEHALF_OF;
  const onBehalfOfId = Number(onBehalfOfRaw);
  if (!onBehalfOfRaw || !Number.isFinite(onBehalfOfId)) {
    throw new Error(`MCP_ON_BEHALF_OF 환경변수가 필요합니다(숫자). 받은 값: ${onBehalfOfRaw ?? '(없음)'}`);
  }

  let threadBinding: StdioEntryConfig['threadBinding'];
  if (env.MCP_THREAD_BINDING) {
    try {
      threadBinding = JSON.parse(env.MCP_THREAD_BINDING);
    } catch {
      throw new Error('MCP_THREAD_BINDING 이 올바른 JSON 이 아닙니다.');
    }
  }

  let delegationContext: StdioEntryConfig['delegationContext'];
  if (env.MCP_DELEGATION_CONTEXT) {
    try {
      delegationContext = JSON.parse(env.MCP_DELEGATION_CONTEXT);
    } catch {
      throw new Error('MCP_DELEGATION_CONTEXT 이 올바른 JSON 이 아닙니다.');
    }
  }

  const chatThreadId = optionalPositiveIntEnv(env, 'MCP_CHAT_THREAD_ID');

  let homeSessionId: string | undefined;
  if (env.MCP_HOME_SESSION_ID) {
    if (!UUID_RE.test(env.MCP_HOME_SESSION_ID)) {
      throw new Error(`MCP_HOME_SESSION_ID 는 UUID 여야 합니다. 받은 값: ${env.MCP_HOME_SESSION_ID}`);
    }
    homeSessionId = env.MCP_HOME_SESSION_ID;
  }

  const onBehalfOfTenantId = optionalPositiveIntEnv(env, 'MCP_ON_BEHALF_OF_TENANT');

  // WP-1313: 허락된 쓰기 — 형식이 틀리면 부팅을 거절한다(허락을 짐작해 넓히지 않는다).
  let recurringPermits: RecurringPermit[] = [];
  if (env.MCP_RECURRING_PERMITS) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(env.MCP_RECURRING_PERMITS);
    } catch {
      throw new Error('MCP_RECURRING_PERMITS 이 올바른 JSON 이 아닙니다.');
    }
    const permits = z.array(recurringPermitSchema).safeParse(parsed);
    if (!permits.success) throw new Error('MCP_RECURRING_PERMITS 는 {tool, args} 배열이어야 합니다.');
    recurringPermits = permits.data;
  }

  return {
    baseURL,
    internalToken,
    profile,
    onBehalfOfId,
    threadBinding,
    delegationContext,
    chatThreadId,
    homeSessionId,
    onBehalfOfTenantId,
    bridgeUrl: env.MCP_BRIDGE_URL,
    bridgeRunId: env.MCP_BRIDGE_RUN_ID,
    // 미지정은 지원으로 본다(러너는 항상 0/1 을 심는다 — 기존 동작 유지용 기본값).
    vision: env.MCP_VISION !== '0',
    // WP-250: MCP_VISION 과 달리 미지정은 닫힘 — 이미지를 볼 수 있는지 모르는 모델에 쓸 수 없는 인자(pages)를 보이지 않는다.
    imageInput: env.MCP_IMAGE_TOOLS === '1',
    recurringPermits,
    recurringSelfIdentity: env.MCP_RECURRING_SELF === '1',
  };
}

// HTTP 콜백 브리지 — POST {bridgeUrl}/{runId} { kind, data }. 실패는 stderr 로 로깅하고
// 도구 호출 자체를 막지 않는다(fire-and-forget, 폴백 없음 — Task9 가 콜백 도달을 재시도/타임아웃 처리).
async function postBridge(
  bridgeUrl: string,
  runId: string,
  internalToken: string,
  kind: 'proposal' | 'permit_used' | 'submit_response' | 'unassign',
  data: unknown,
): Promise<void> {
  try {
    const res = await fetch(`${bridgeUrl}/${runId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Internal ${internalToken}`,
      },
      body: JSON.stringify({ kind, data }),
    });
    if (!res.ok) {
      console.error(`[stdio-entry] bridge 콜백 실패(${kind}): HTTP ${res.status}`);
    }
  } catch (e) {
    console.error(`[stdio-entry] bridge 콜백 실패(${kind}):`, e instanceof Error ? e.message : String(e));
  }
}

export function buildHostBridge(bridgeUrl: string, runId: string, internalToken: string): HostBridge {
  return {
    onProposal(p) {
      // WP-1313: Promise 를 돌려줘 테스트 실행 래퍼가 멈춘 쓰기 기록이 호스트에 닿을 때까지 기다리게 한다(postBridge 는 실패를 삼킨다).
      return postBridge(bridgeUrl, runId, internalToken, 'proposal', p);
    },
    onPermitUsed(p) {
      return postBridge(bridgeUrl, runId, internalToken, 'permit_used', p);
    },
    onSubmitResponse(text) {
      void postBridge(bridgeUrl, runId, internalToken, 'submit_response', text);
    },
    onUnassignResult(r) {
      void postBridge(bridgeUrl, runId, internalToken, 'unassign', r);
    },
  };
}

// 단일 McpTool → McpServer.registerTool 등록(sdk-mcp-server.ts 의 adaptMcpTool 과 같은 규칙). 테스트에서 실제 McpServer 왕복 검증용으로 export.
// WP-1568: shape 대신 모르는 키를 남기는 객체 스키마를 넘기고, 모르는 인자 이름이 오면 실행하지 않고 isError + 쓸 수 있는 인자 이름을 돌려준다
// (shape 를 넘기면 SDK 가 틀린 이름을 조용히 지워 값이 빠진 채 실행됐다). tools/list 의 JSON Schema 는 shape 때와 같다.
export function registerStdioTool(server: McpServer, t: McpTool, opts: { vision: boolean } = { vision: true }): void {
  server.registerTool(
    t.name,
    // WP-342: 공유 도구는 연산 성격 힌트와 표시 이름(title)도 함께 알린다. 로컬 전용 도구는 둘 다 비어 있다.
    {
      title: t.annotations?.title,
      description: t.description,
      inputSchema: inputSchemaKeepingUnknownArgs(t.inputSchema),
      annotations: t.annotations,
    },
    async (args: unknown) => {
      const unknownArgs = unknownArgsMessage(t.inputSchema, args);
      if (unknownArgs) return { isError: true, content: [{ type: 'text' as const, text: unknownArgs }] };
      try {
        // 문자열은 text 블록, content 블록 배열(이미지 등)은 그대로(WP-240). 비전 미지원이면 이미지→안내(WP-241).
        const content = toMcpContent(await t.handler(args));
        return { content: opts.vision ? content : replaceImagesWithNotice(content, VISION_UNAVAILABLE_NOTICE) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { isError: true, content: [{ type: 'text' as const, text: msg }] };
      }
    },
  );
}

// 설정 → workplace-api 클라이언트. 테넌트가 있으면 Claude 경로(run-ai-chat 의 withOnBehalfOfTenant)와 같은
// X-On-Behalf-Of-Tenant 스코프로 만든다(WP-259). 테스트에서 헤더를 검증하려고 export.
export function createClientFromConfig(config: StdioEntryConfig): WorkplaceApiClient {
  return createWorkplaceApiClient({
    baseURL: config.baseURL,
    internalToken: config.internalToken,
    onBehalfOfTenantId: config.onBehalfOfTenantId,
  });
}

async function main(): Promise<void> {
  const config = parseConfigFromEnv(process.env);

  const client = createClientFromConfig(config);

  const hostBridge =
    config.bridgeUrl && config.bridgeRunId
      ? buildHostBridge(config.bridgeUrl, config.bridgeRunId, config.internalToken)
      : undefined;

  const tools = buildTools(
    client,
    config.onBehalfOfId,
    config.profile,
    config.threadBinding,
    config.delegationContext,
    hostBridge,
    config.chatThreadId,
    config.homeSessionId,
    config.imageInput,
    config.recurringPermits,
    config.recurringSelfIdentity,
  );

  // 서버명 'workplace' 고정 — mcp__workplace__* 네임스페이스 정합(sdk-mcp-server.ts 참고).
  const server = new McpServer({ name: 'workplace', version: '1.0.0' });
  for (const t of tools) registerStdioTool(server, t, { vision: config.vision });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// 이 파일이 직접 실행될 때만 부트한다(테스트에서 import 시 자동 실행 방지).
// import.meta.url 이 process.argv[1] 과 일치하면 CLI 진입점으로 간주.
const isMain = (() => {
  try {
    return import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((e: unknown) => {
    console.error('[stdio-entry] 부트 실패:', e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
