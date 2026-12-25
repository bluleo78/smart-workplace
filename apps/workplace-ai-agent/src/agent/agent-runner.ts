// 러너 추상화 — Claude Agent SDK / opencode 양쪽을 같은 계약(AgentRunner)으로 감싼다.
// 소비처(run-*.ts)는 provider 별 SDK 를 직접 알 필요 없이 credential 로 runnerFor() 를 통해
// 러너를 얻고 stream/collect 로 RunnerEvent[] 를 받는다(Task 4 의 provider-neutral 이벤트 유니온).
import type { RunnerEvent } from './runner-events.js';
import type { HostBridge, McpProfile } from '../mcp/tools.js';
import type { RecurringPermit } from '../mcp/recurring-permits.js';
import type { ToolUseLine } from './sdk-mcp-server.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import type { OpencodeVision } from './opencode-vision.js';
import type { EffortLevel } from './thinking.js';
import type { WebUrl } from './web-fetch-guard.js';
import { ClaudeSdkRunner } from './claude-sdk-runner.js';
import { OpencodeRunner } from './opencode-runner.js';
import { recordingRunner } from '../ai-run/recording-runner.js';

// LLM 공급자 자격증명. anthropic=구독 OAuth 토큰 또는 API 키, opencode=공급자별 설정 블록(Task 9).
// WP-1496: anthropic 의 workspaceId 는 선택 Anthropic 워크스페이스 ID(주로 사용자 API 키 sk-ant-usr) — 없으면 null(또는 생략).
export type ProviderCredential =
  | { provider: 'anthropic'; token: string; model: string | null; workspaceId?: string | null }
  | { provider: 'opencode'; payload: OpencodeProviderConfig; model: string | null };

export interface OpencodeProviderConfig {
  providerId: string;
  npm?: string;
  options: Record<string, unknown>;
  // WP-241: 이미지 입력 지원 수동 설정 — boolean=전 모델 공통, 객체=모델별(키는 'providerId/modelId', WP-250 — 접두 없는 키도 호환으로 읽음).
  // provider `/models` 메타데이터보다 우선.
  vision?: boolean | Record<string, boolean>;
}

// 러너가 자기 방식(인-프로세스/stdio)으로 MCP 도구를 구성하는 데 필요한 입력.
// client 는 buildInProcessWorkplaceMcpServer 가 요구하는 workplace-api 호출 클라이언트.
export interface RunnerMcpConfig {
  client: WorkplaceApiClient;
  profile: McpProfile;
  onBehalfOfId: number;
  threadBinding?: { channelId: number; parentMessageId: number };
  delegationContext?: { actorId: number; channelId: number; parentMessageId?: number };
  hostBridge?: HostBridge;
  onTool?: (line: ToolUseLine) => void;
  // WP-244: chat 프로필 실행이 답하는 이슈 챗 스레드 — chat 도구가 다른 threadId 를 거부하게 묶는다.
  chatThreadId?: number;
  // WP-234: 메인 AI 채팅 실행의 세션(home_session.id) — assistant 의 read_chat_attachment 가 이 세션 첨부만 읽게 묶는다.
  homeSessionId?: string;
  // WP-259: 요청자의 active-tenant. Claude 경로는 client 가 이미 테넌트 스코프(withOnBehalfOfTenant)라 쓰지 않고,
  // 별도 프로세스인 opencode stdio MCP 가 env 로 받아 자기 클라이언트에 X-On-Behalf-Of-Tenant 를 싣는 데 쓴다.
  onBehalfOfTenantId?: number;
  // WP-1313: recurring-test 프로필(「지금 실행」 테스트 실행)에서 실행을 허락한 되돌릴 수 없는 쓰기 — 테스트 질문에 사람이 답해 보낸 이어
  // 처리가 그 질문이 멈춘 쓰기만 하게 한다. 그 밖의 프로필은 쓰지 않는다. opencode 는 env MCP_RECURRING_PERMITS 로 넘긴다.
  recurringPermits?: readonly RecurringPermit[];
  // WP-1816: recurring·recurring-test 에서 도구 신원이 AI 자신인지(onBehalfOfId === 실행 AI id). true 일 때만 add_issue_chat 을 싣는다 —
  // 개인 비서처럼 주인(사람) 대행이면 그 글이 사람 글이 되어 반복의 대기 질문을 답으로 소비하거나 AI 를 깨울 수 있다. opencode 는 env MCP_RECURRING_SELF 로 넘긴다.
  recurringSelfIdentity?: boolean;
}

export interface RunnerInput {
  userMessage: string;
  systemPrompt: string;
  model: string;
  maxTurns: number;
  credential: ProviderCredential;
  agentId: number;
  userId?: number;
  timeoutMs: number;
  logTag: string;
  requestId?: string;
  includePartialMessages?: boolean;
  // 첨부 Read 허용. opencode 러너는 cwd(없으면 에이전트 첨부 루트) 안만 읽게 하므로 cwd 는 createAttachmentWorkDir 로 만든다.
  allowFileRead?: boolean;
  allowSubagents?: boolean;
  // WP-3187: 홈 AI 비서 라우터 실행에서만 참 — 웹 검색 도구(WebSearch·WebFetch)를 싣는다. 서브에이전트에는 실리지 않는다.
  allowWebSearch?: boolean;
  // WP-3187: WebFetch 가 읽어도 되는 주소의 시드 글(사용자가 쓴 요청·이전 대화). Claude 러너만 쓴다 — opencode 는 webfetch 를 늘 막는다.
  webFetchSeed?: string;
  // WP-3238: 서버가 저장해 보낸 웹 주소(앞 회차에 가드가 확인) — Claude 러너만 쓴다. opencode 는 무시.
  webFetchSeedUrls?: string[];
  // WP-3238: 가드가 확인한 웹 주소를 종류와 함께 받는 콜백(Claude 러너만 부른다). 다음 회차 시드로 서버가 저장한다.
  onWebUrl?: (u: WebUrl) => void;
  cwd?: string;
  mcp?: RunnerMcpConfig;
  // opencode 전용: 호출자가 이미 판단한 비전 지원 여부 — 있으면 러너가 다시 판단하지 않고 그대로 써서
  // 프롬프트(첨부 표현)와 config(modalities)가 같은 값을 보게 한다. 없으면 러너가 판단. value undefined = 알 수 없음.
  opencodeVision?: { value: OpencodeVision };
  // WP-139: 추론 노력 — 짧은 단발 생성(추천 질문)의 지연·비용을 줄인다. Claude 러너만 반영하고 opencode 는 무시한다.
  effort?: EffortLevel;
  // WP-1322: 사용자가 고른 「생각의 깊이」(LOW~MAX → 'low'~'max', 설정 안 함은 미지정). Claude 러너는 effort 가 없을 때 이것을 SDK effort 로,
  // opencode 러너는 이것만 모델 variant 로 싣는다(모델을 reasoning 으로 선언하고 prompt 에 variant). effort 와 따로 두는 이유: effort 는 추천
  // 질문 등 단발 생성에도 'low' 로 실리는데, 그 실행까지 opencode 모델을 reasoning 으로 바꾸면 사용자가 고르지 않은 동작이 생긴다.
  thinkingEffort?: EffortLevel;
  // WP-55: 모든 하위 에이전트 프롬프트 끝에 덧붙일 요청별 블록(사용자 메모리). 요청·사용자마다 다르므로 opencode 러너는 이 값이 있으면 웜 풀을 쓰지 않는다.
  subagentPromptSuffix?: string;
}

export interface RunnerStreamHandle {
  done: Promise<void>;
  kill: () => void;
}

export interface AgentRunner {
  stream(i: RunnerInput, onEvent: (e: RunnerEvent) => void): RunnerStreamHandle;
  collect(i: RunnerInput): Promise<RunnerEvent[]>;
}

// credential.provider 로 러너 구현체 분기. 두 러너 모두 상태 없는 얇은 어댑터라 매 호출 새
// 인스턴스라도 무해하나, 재사용을 위해 캐시.
// WP-1828: 모든 AI 실행이 지나는 곳이라 기록 감싸개로 감싼 인스턴스를 캐시한다(범위가 없으면 그대로 위임).
let claudeRunner: AgentRunner | undefined;
let opencodeRunner: AgentRunner | undefined;
export function runnerFor(credential: ProviderCredential): AgentRunner {
  if (credential.provider === 'anthropic') {
    if (!claudeRunner) claudeRunner = recordingRunner(new ClaudeSdkRunner(), 'anthropic');
    return claudeRunner;
  }
  if (!opencodeRunner) opencodeRunner = recordingRunner(new OpencodeRunner(), 'opencode');
  return opencodeRunner;
}
