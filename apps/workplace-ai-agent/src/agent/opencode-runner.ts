// Task9: opencode SDK 러너 — AgentRunner 계약을 @opencode-ai/sdk(별도 프로세스로 opencode CLI 를
// 스폰) 로 구현한다. Claude SDK 경로(claude-sdk-runner.ts)와 달리 opencode 는 자식 프로세스이므로
// 도구는 stdio MCP(mcp/stdio-entry.ts)로만 도달하고, 진행 상황은 event.subscribe() SSE 스트림을
// 직접 순회해 RunnerEvent 로 매핑한다. 타입은 node_modules/@opencode-ai/sdk/dist/gen/types.gen.d.ts
// 실물 기준(Session/Event/Part/AssistantMessage) — 브리핑의 예시 스니펫과 필드명이 다를 수 있음.
import { createHash, randomUUID } from 'node:crypto';

import { assertModelHostResolvesPublic } from '../clients/model-url-guard.js';
import { log } from '../logger.js';
import type { AgentRunner, OpencodeProviderConfig, RunnerInput, RunnerStreamHandle } from './agent-runner.js';
import { OPENCODE_SESSION_CREATE_FAILED } from './provider-error.js';
import { registerBridge, releaseBridge } from './bridge-registry.js';
import { buildOpencodeConfig, OPENCODE_DELEGATION_TOOL, opencodeToolCount, resolveStdioEntryCmd, splitOpencodeModel } from './opencode-config.js';
import { acquireServer, evictServer, releaseServer, type OpencodeHandle, type SpawnOpencode } from './opencode-server-pool.js';
import { createIsolatedOpencode } from './opencode-spawn.js';
import { attachmentRootDir } from './attachment-prep.js';
import { resolveOpencodeModelSettings, type OpencodeModelSettings } from './opencode-vision.js';
import { cachedOpencodeEfforts, opencodeVariantFor } from './opencode-efforts.js';
import { clampEffort } from './thinking.js';
import type { McpProfile } from '../mcp/tools.js';
import { sumRunnerUsage, type RunnerEvent, type RunnerUsage } from './runner-events.js';
import { RunnerLimitError } from './runner-limit.js';
import { displayFetchUrl, searchTextEvidence, webSourcesFromText } from './web-fetch-guard.js';

// credential 이 opencode 가 아니면 이 러너를 쓸 수 없음(팩토리가 보장하지만 방어적으로 재확인).
// 통과하면 opencode payload 를 돌려준다(WP-241 비전 판단에 사용).
function requireOpencodeCredential(i: RunnerInput): OpencodeProviderConfig {
  if (i.credential.provider !== 'opencode') {
    throw new Error('OpencodeRunner 는 opencode credential 만 지원합니다');
  }
  return i.credential.payload;
}

// WP-263: 결과를 보지 않고도 답을 쓸 수 있는 도구 — 화면 표시(show_*)·확인 카드 제안(propose_*). 이름은 opencode 표기
// (workplace_<도구>)와 SDK 표기(mcp__workplace__<도구>)를 모두 받는다.
const RESULT_FREE_TOOL = /^(?:mcp__workplace__|workplace_)?(?:show|propose)_/;

/**
 * config 의 에이전트별 tools 로 모델에 싣는 도구 수를 실행마다 남긴다(WP-1493). 도구 128개 상한 모델이 전 도구(~130)를 받아 거절되던 일이
 * 다시 생기면 로그에 바로 보이게 한다. primary 는 그대로, 서브에이전트는 가장 많은 것 하나만(위임 한 번에 그 에이전트 도구만 실린다).
 */
// primary 가 와일드카드('workplace*')면 실제 수는 MCP 서버가 정하므로 primary 는 null(모름)로 남기고 primaryWildcard 로 표시한다.
function logToolCount(i: RunnerInput, config: ReturnType<typeof buildOpencodeConfig>): void {
  const agents = Object.values(config.agent ?? {});
  const primary = opencodeToolCount(config.agent?.primary?.tools);
  const subagentCounts = agents.filter((a) => a?.mode === 'subagent').map((a) => opencodeToolCount(a?.tools).count);
  log.info('opencode-runner', 'opencode_tool_count', {
    requestId: i.requestId,
    profile: i.mcp?.profile ?? null,
    primary: primary.wildcard ? null : primary.count,
    primaryWildcard: primary.wildcard,
    subagentMax: subagentCounts.length ? Math.max(...subagentCounts) : null,
  });
}

// 웜 캐시 대상 프로필 — hostBridge 를 쓰는 실행은 프로필과 무관하게 poolKeyFor 가 추가로 제외한다.
// messaging/home 은 MCP_BRIDGE_RUN_ID(요청마다 고유)가 stdio 자식 프로세스 부팅 시 env 로
// 고정되므로 서버 재사용이 브리지 콜백 라우팅을 깨뜨릴 수 있어 제외한다.
// (docs/superpowers/specs/2026-07-03-opencode-warm-cache-design.md 참고)
// WP-244: chat 도 제외한다 — chat 프로필의 add_chat_message 는 "실행당 1회" 가드(#433)를 buildTools 클로저에
// 두는데, 재사용 서버는 stdio MCP 프로세스를 실행 사이에 살려 두므로 첫 답변 후 가드가 계속 true 로 남아
// 이후 모든 이슈 챗 답변이 "이미 등록했습니다" 로 조용히 버려졌다. stdio MCP 의 env 는 서버 스폰 때 고정되고
// opencode 는 MCP 호출에 세션별 식별자를 넘기지 않아 가드를 실행 단위로 묶을 통로가 없다 — 지연보다 정확성을 택한다.
// WP-989: recurring(반복 회차)도 실행별 바인딩이 없어 풀에 둘 수 있다.
const POOL_ELIGIBLE_PROFILES: ReadonlySet<McpProfile> = new Set(['assistant', 'issue', 'issue-workflow', 'recurring']);

// RunnerInput → 풀 키. 대상 프로필이 아니면 undefined(호출부가 풀을 건너뛰는 신호로 사용).
// #849: 프로필과 무관하게 hostBridge 를 넘긴 실행도 제외한다 — 홈 채팅 라우터(assistant)가 propose 를
// 직접 호출하는데, 재사용 서버의 MCP 는 첫 실행의 MCP_BRIDGE_RUN_ID 로 고정돼 있어 두 번째 실행부터
// 확인 카드가 이미 해제된 브리지로 가서 조용히 사라졌다(AI 는 "제안했습니다" 라고 답하지만 카드 없음).
// WP-241: vision 판단이 바뀌면(캐시 만료 후 provider 메타 변경 등) config 가 달라지므로 키에 포함해 새 서버를 띄운다.
// WP-234: homeSessionId 가 있는 실행도 제외한다 — read_chat_attachment 의 세션은 stdio MCP env 로 고정돼, 재사용 서버면
// 이전 대화 세션에 묶인 채 남는다(지금은 메인 채팅이 hostBridge 로 이미 제외되지만 그 전제에 기대지 않는다).
// WP-259: 테넌트(MCP_ON_BEHALF_OF_TENANT)도 env 로 고정되므로 키에 넣는다 — 같은 사용자라도 테넌트가 다르면 서버를 나눈다.
// WP-55: 하위 에이전트 프롬프트에 요청별 사용자 메모리(subagentPromptSuffix)가 실린 실행도 제외한다 — config 는 스폰 때 고정되므로
// 재사용 서버면 앞 사용자의 메모리가 다음 사용자의 위임에 섞인다(지금은 홈 채팅이 hostBridge 로 이미 제외되지만 그 전제에 기대지 않는다).
// WP-250: 모델 한도(limit)도 config 에 실리므로 키에 넣는다 — provider 가 한도를 바꾸면 옛 config 의 서버를 재사용하지 않게.
function poolKeyFor(i: RunnerInput, { vision, limit }: OpencodeModelSettings): string | undefined {
  if (!i.mcp || i.mcp.hostBridge || i.mcp.homeSessionId != null || i.subagentPromptSuffix || !POOL_ELIGIBLE_PROFILES.has(i.mcp.profile)) return undefined;
  const limitKey = limit ? `:${limit.context}/${limit.output}` : '';
  // WP-1322: variant 를 고른 실행은 config 에 reasoning:true 가 실리므로 키를 나눈다(고르지 않은 실행과 서버를 섞지 않는다).
  const variantKey = i.thinkingEffort ? `:r` : '';
  // WP-3187: websearch 열림 여부도 스폰 때 config 에 고정되므로 키에 넣는다 — 웹을 연 실행과 닫은 실행이 서버를 섞지 않게.
  const webKey = i.allowWebSearch ? ':web' : '';
  // WP-1368: 시스템 프롬프트(이제 AI 별 「지시」가 맨 뒤에 실린다)도 스폰 때 config 에 고정되므로 키에 넣는다 — 관리자가 지시를 고치면
  // 옛 지시가 박힌 웜 서버를 재사용하지 않고 새 서버를 띄운다. 프롬프트 전문은 길어 sha256 앞 12자리만 쓴다(구분용이라 충분).
  const promptKey = createHash('sha256').update(i.systemPrompt).digest('hex').slice(0, 12);
  // WP-1816: MCP_RECURRING_SELF(add_issue_chat 을 싣는지)도 env 로 고정되므로 키에 넣는다 — 지금은 agentId·onBehalfOfId 에서 정해지지만,
  // 정하는 방식이 바뀌어도 AI 자신 신원 서버를 사람 대행 실행이 재사용하지 않게 명시한다.
  const selfKey = i.mcp.recurringSelfIdentity ? ':self' : '';
  return `${i.agentId}:${i.mcp.profile}:${i.mcp.onBehalfOfId}:${i.mcp.onBehalfOfTenantId ?? '-'}:${i.model}:${String(vision)}${limitKey}${variantKey}${webKey}${selfKey}:${promptKey}`;
}

// WP-2801: 세션 생성에 제목을 넘긴다 — opencode 는 제목 없는 세션의 첫 프롬프트에서 제목 생성 요청을
// 본 작업과 별도로 모델에 하나 더 보내는데, 그 제목은 어디에도 쓰이지 않아 순수 낭비다.
const SESSION_TITLE = 'workplace-ai-agent';

// 세션 생성 + 이벤트 구독 — 풀에서 재사용한 서버든 새로 스폰한 서버든 동일하게 거친다. 실패 시
// (session.create 실패 또는 event.subscribe 실패) 그대로 throw 하고, 풀 사용 여부에 따른
// 재시도 판단은 호출부(stream())가 한다.
// query.directory: 인스턴스 디렉터리(WP-236). undefined 면 서버 기본(프로세스 cwd).
async function openSession(opencode: OpencodeHandle, query: { directory: string } | undefined) {
  const created = await opencode.client.session.create({ body: { title: SESSION_TITLE }, query });
  if (!created.data) {
    throw new Error(`${OPENCODE_SESSION_CREATE_FAILED}: ${JSON.stringify(created.error)}`);
  }
  const session = created.data;
  const es = await opencode.client.event.subscribe({ query });
  return { session, es };
}

export class OpencodeRunner implements AgentRunner {
  // 풀 대상 프로필(assistant/issue)은 웜 서버 풀(opencode-server-pool.ts)에서 서버를
  // 재사용하고, hostBridge 를 쓰는 messaging/home 과 실행당 1회 가드가 있는 chat 은
  // 실행별로 새 프로세스를 스폰해 완전 격리한다.
  stream(i: RunnerInput, onEvent: (e: RunnerEvent) => void): RunnerStreamHandle {
    const payload = requireOpencodeCredential(i);

    const runId = randomUUID();
    // WP-236: 첨부 읽기 실행은 인스턴스 디렉터리를 첨부 폴더로 고정해 read 를 그 안으로 가둔다(실경로 이유는 attachmentRootDir).
    // WP-244: 실행 폴더(cwd, createAttachmentWorkDir)가 있으면 그것으로 좁힌다 — 에이전트 루트로 두면 같은 에이전트가
    // 동시에 도는 다른 스레드(다른 프로젝트일 수 있음)의 첨부 이미지가 목록·read 로 보인다. 첨부 읽기 실행(이슈 챗 chat 프로필)은
    // 웜 풀 대상이 아니라 실행마다 서버를 새로 띄우므로 실행별 디렉터리여도 풀 비용이 없다. cwd 가 없으면 에이전트 루트.
    const directoryQuery = i.allowFileRead ? { directory: i.cwd ?? attachmentRootDir(i.agentId) } : undefined;
    let killed = false;
    let timedOut = false;
    // kill()/timeout 이 비동기 세션 abort 를 시도할 수 있도록 client/sessionId 를 클로저 밖에서 공유.
    let liveClient: OpencodeHandle['client'] | undefined;
    let liveSessionId: string | undefined;
    // 이 실행의 세션들 — primary 와 위임으로 생긴 자식(손자) 세션. 이벤트 필터와 abort 가 함께 쓴다(아래 for-await 주석 참고).
    const knownSessionIds = new Set<string>();

    // WP-1493: primary 만이 아니라 알려진 자식 세션도 모두 abort 한다 — 위임 중에 끊기면 서브에이전트가 계속 돌며 도구(쓰기)를 부를 수 있다.
    // 자식이 primary abort 로 함께 멈추는지에 기대지 않는 best effort 다(세션별 실패는 무시).
    const requestAbort = (): void => {
      if (!liveClient || !liveSessionId) return;
      for (const id of knownSessionIds.size ? knownSessionIds : [liveSessionId]) {
        void liveClient.session.abort({ path: { id }, query: directoryQuery }).catch(() => {});
      }
    };

    const done = (async () => {
      const hasBridge = Boolean(i.mcp?.hostBridge);
      if (i.mcp?.hostBridge) registerBridge(runId, i.mcp.hostBridge);

      let poolKey: string | undefined;
      let server: OpencodeHandle['server'] | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let errored = false;
      // WP-1493: 허용 목록 밖 서브에이전트로 위임해 실행을 끊었을 때 그 이름(런타임 가드).
      let unknownSubagent: string | undefined;
      // session.error 의 원본 오류 객체 — 던질 때 cause 로 보존한다(WP-1347).
      let sessionError: unknown;
      try {
        // WP-241·WP-250: 비전 판단과 모델 컨텍스트 한도를 provider /models 조회 한 번(credential 캐시)으로 함께 얻는다 — 한도를 알면 opencode 가
        // 한도에 닿기 전에 압축한다. 호출자가 비전을 판단해 넘겼으면 그 값. try 안에서 해야 실패해도 finally 가 브리지를 해제한다.
        // WP-596: 저장된 모델 주소가 내부망(루프백·메타데이터·사설, 운영자 허용 목록 밖)으로 풀리면 opencode 를 띄우지 않는다 — 저장 때 API 가 막아도
        // 이름은 실행 때 다시 풀리므로(재바인딩) 실행 직전에 한 번 더 본다.
        // 주소 확인과 모델 설정 조회는 서로 기대지 않아 함께 기다린다(설정 조회의 /models 요청은 자기 안에서 같은 주소 확인을 다시 거친다).
        const baseURL = payload.options?.baseURL;
        const [, settings] = await Promise.all([
          typeof baseURL === 'string' && baseURL ? assertModelHostResolvesPublic(new URL(baseURL)) : undefined,
          resolveOpencodeModelSettings(payload, i.model, i.opencodeVision),
        ]);
        // WP-1322: 생각의 깊이 — 캐시가 이 모델의 단계를 이미 알면 지금 맞춘다(받는 단계가 없으면 reasoning 도 선언하지 않는다). 모르면 고른 단계로
        // reasoning 을 선언해 띄우고, 아래에서 그 서버에 직접 물어 보낼 variant 를 정한다(조회용 서버를 따로 띄우지 않는다).
        const { providerID, modelID } = splitOpencodeModel(i.model);
        const known = i.thinkingEffort ? cachedOpencodeEfforts(payload.npm, modelID) : undefined;
        const runInput: RunnerInput = { ...i, thinkingEffort: i.thinkingEffort && known ? clampEffort(i.thinkingEffort, known) : i.thinkingEffort };
        poolKey = poolKeyFor(runInput, settings);
        const stdioEntryCmd = resolveStdioEntryCmd();
        const config = buildOpencodeConfig(runInput, runId, stdioEntryCmd, settings);
        logToolCount(runInput, config);
        // WP-1493: 우리가 정의한 서브에이전트 이름 — 위임(task)이 이 밖의 이름(내장 general·explore 등)이면 config 의 허용 목록이 무시된 것으로 보고 끊는다.
        const ownSubagents = new Set(Object.entries(config.agent ?? {}).filter(([, a]) => a?.mode === 'subagent').map(([n]) => n));
        // createIsolatedOpencode 는 (1) 포트 충돌 회피(port:0 → OS 할당)와 (2) 데이터 디렉터리
        // 격리(서버마다 고유 XDG_DATA_HOME → 자기 SQLite)를 함께 처리한다. 둘 다 동시 스폰 시 크래시를
        // 막기 위한 것 — 4096 포트 고정 충돌과 공유 opencode.db 'database is locked' 경합(opencode-spawn.ts).
        // 이 spawn 은 풀/비풀 경로가 공유하므로 한 곳만 거쳐도 두 경로가 함께 격리된다.
        const spawn: SpawnOpencode = () => createIsolatedOpencode(config);

        let opencode: OpencodeHandle = poolKey ? await acquireServer(poolKey, spawn) : await spawn();
        server = opencode.server;
        liveClient = opencode.client;

        timer = setTimeout(() => {
          timedOut = true;
          requestAbort();
        }, i.timeoutMs);

        let sessionResult: Awaited<ReturnType<typeof openSession>>;
        try {
          sessionResult = await openSession(opencode, directoryQuery);
        } catch (firstErr) {
          // 풀에서 꺼낸 서버가 죽어있는 경우(session.create/event.subscribe 실패) — 즉시 폐기하고
          // 1회만 재시도한다. 풀 대상이 아니면(poolKey undefined) 재시도 없이 그대로 전파한다
          // (기존 동작 유지).
          if (!poolKey) throw firstErr;
          log.error('opencode-runner', 'opencode_pool_stale_retry', {
            requestId: i.requestId,
            poolKey,
            error: firstErr instanceof Error ? firstErr.message : String(firstErr),
          });
          evictServer(poolKey);
          opencode = await acquireServer(poolKey, spawn);
          server = opencode.server;
          liveClient = opencode.client;
          try {
            sessionResult = await openSession(opencode, directoryQuery);
          } catch (retryErr) {
            // 재시도로 새로 스폰한 서버까지 죽어있으면 그 서버를 풀에 남겨두지 않는다 — 남겨두면
            // outer finally 의 releaseServer(evict 아님)가 죽은 서버를 캐시에 유지해 TTL(5분) 동안
            // 같은 키의 모든 후속 요청이 매번 이 서버를 만나 evict+재시도 비용을 반복 지불한다.
            evictServer(poolKey);
            throw retryErr;
          }
        }
        const { session, es } = sessionResult;
        liveSessionId = session.id;

        // WP-1322: 보낼 variant — 이 모델이 받는 단계일 때만(받지 않으면 바로 아래, 없거나 알 수 없으면 보내지 않는다). 화면이 보인 값과 실행을 맞춘다.
        const variant = runInput.thinkingEffort
          ? await opencodeVariantFor(opencode, { npm: payload.npm, providerId: payload.providerId, modelID, level: runInput.thinkingEffort })
          : undefined;
        if (variant !== i.thinkingEffort) {
          log.info('opencode-runner', 'opencode_variant_adjusted', { requestId: i.requestId, requested: i.thinkingEffort ?? null, variant: variant ?? null });
        }

        // prompt_async — 202/204 즉시 반환, 실제 응답은 event.subscribe 스트림으로 온다(fire-and-forget).
        void opencode.client.session
          .promptAsync({
            path: { id: session.id },
            query: directoryQuery,
            // WP-1322: 생각의 깊이 — variant 키(low/medium/high/xhigh/max)를 그대로 보낸다. 서버(1.19.x)는 받지만 v1 SDK 타입에 없어
            // 펼쳐 넣는다. 모델이 그 variant 를 만들지 않았으면 opencode 는 무시하고 기본으로 돈다.
            body: {
              agent: 'primary',
              model: { providerID, modelID },
              parts: [{ type: 'text', text: i.userMessage }],
              ...(variant ? { variant } : {}),
            },
          })
          .catch((e: unknown) => {
            log.error('opencode-runner', 'opencode_prompt_error', {
              requestId: i.requestId,
              error: e instanceof Error ? e.message : String(e),
            });
          });

        // 텍스트 part 는 opencode 가 delta 를 직접 실어 보내는 경우가 대부분(properties.delta)이나,
        // 없으면 누적 text 와 직전 길이의 suffix-diff 로 합성한다(part.id 별 길이 추적).
        const lastPartLen = new Map<string, number>();
        const startedTools = new Set<string>();
        const finishedTools = new Set<string>();
        // part.id → seq. sdk-mcp-server.ts(Claude 경로)와 동일하게 tool_use_start/tool_result 가
        // 같은 seq 를 공유해야 프론트(useChatSession.ts)가 seq 로 매칭해 'running'→'done' 전환한다.
        // 이걸 매 이벤트마다 증가하는 단일 카운터로 쓰면 result 의 seq 가 자신의 start 와 달라져
        // 매칭이 영영 실패 — 실측 버그(도구 카드가 계속 "실행중"에 머묾).
        const toolSeq = new Map<string, number>();
        let fullText = '';
        // WP-2174(리뷰 후속): reasoning-only 응답 빈 답 방어 — 모델이 답을 text 파트가 아니라 reasoning 에만 남긴 실행에서
        // session.idle 결과가 빈칸이 되지 않게, 메시지마다 마지막 reasoning 을 따로 모아 둔다.
        // text 가 있으면 이 버퍼는 보지 않는다(우선순위: 기존 text > reasoning 폴백).
        // 실행 전체의 마지막 reasoning 을 그대로 쓰면(앞 단계 비우기 없음) 마지막 단계가 빈 답일 때
        // 앞 단계의 도구 계획 생각이 답으로 나가므로, 폴백은 마지막 assistant 메시지의 것만 쓴다.
        const reasoningByMessage = new Map<string, string>();
        // primary 세션의 마지막 assistant 메시지 — 폴백은 그 메시지의 reasoning 만 본다.
        let lastAssistantMessageId: string | null = null;
        // WP-263: 메인 AI 채팅 라우터의 '진행 서술' 걸러내기. opencode 는 단계(step)마다 assistant 메시지를 새로 만들고,
        // 모델(qwen 등)이 도구를 부른 같은 단계에서 "PDF 파일을 먼저 확인하겠습니다." 같은 text 를 덧붙여 말풍선에 남았다(라이브 실측 —
        // 사고는 reasoning part 로 따로 와 이미 버려진다). 그 단계의 text 는 도구 결과를 보기 전에 쓴 것이라 답이 될 수 없으므로,
        // 결과를 기다리는 도구가 나온 메시지의 이후 text 는 내보내지 않는다. show_*(화면 표시)·propose_*(확인 카드)는 결과 없이도
        // 답을 쓸 수 있어 제외한다. 범위는 assistant 프로필의 primary 세션만(다른 실행·서브에이전트 text 는 각자 쓰임이 달라 건드리지 않는다).
        // 프롬프트 규칙은 실측에서 오히려 이미지 읽기를 건너뛰게 만들어(5회 중 4회) 쓰지 않는다.
        // WP-1408: 반복 회차·테스트 실행(recurring·recurring-test)에는 켜지 않는다 — 도구를 부른 같은 단계에서 도구 뒤에 쓴 최종 답까지 버려 결과 글을
        // 잃을 수 있다. 그쪽 중간 말은 run-recurring 이 도구 경계로 나눈 조각(runner-events answerChunks)으로 덜어 낸다.
        // WP-2174(리뷰 후속): 같은 집합을 reasoning 폴백도 함께 본다 — 서술 단계의 생각은 답이 될 수 없다.
        // emitResult 가 이 집합을 읽으므로 선언을 그 앞에 둔다(이벤트 루프가 돌기 전에 초기화됨).
        const filterNarration = i.mcp?.profile === 'assistant';
        const narrationMessageIds = new Set<string>();
        // WP-1828: 메시지 id → 그 메시지의 사용량. 같은 메시지의 message.updated 는 스트리밍 중 여러 번 오므로 id 로 덮어쓰고,
        // result 를 낼 때 모든 메시지 합을 usage 로 낸다(claude-sdk 의 실행 전체 누적값과 같은 의미).
        const usageByMessage = new Map<string, RunnerUsage>();
        // 한 assistant 메시지의 토큰을 id 로 기록한다(같은 id 는 덮어쓰기). 캐시 읽기·쓰기는 opencode 의 tokens.cache.{read,write} — 숫자일 때만 키를 넣는다.
        const recordUsage = (info: { id: string; tokens: { input: number; output: number } }): void => {
          const msgUsage: RunnerUsage = { inputTokens: info.tokens.input, outputTokens: info.tokens.output };
          const cache = (info.tokens as { cache?: { read?: unknown; write?: unknown } }).cache;
          if (typeof cache?.read === 'number') msgUsage.cacheReadTokens = cache.read;
          if (typeof cache?.write === 'number') msgUsage.cacheWriteTokens = cache.write;
          usageByMessage.set(info.id, msgUsage);
        };
        // result 이벤트는 한 곳에서 낸다 — usage 는 지금까지 모인 모든 메시지의 합이다.
        const emitResult = (ok: boolean, text: string | null): void => {
          // WP-2174(리뷰 후속): 성공했는데 답이 비면(빈 답) 마지막 assistant 메시지의 reasoning 텍스트를 답으로 쓴다 —
          // 기존 text 가 있으면 그대로. 앞 단계(도구 계획)의 reasoning 은 답이 아니고, 진행 서술(narration) 메시지의
          // reasoning 도 도구 결과를 보기 전에 쓴 것이라 답이 될 수 없으니 둘 다 뺀다.
          // 실패(ok=false)의 부분 텍스트는 reasoning 으로 덮지 않는다 — 실패 결과가 성공처럼 읽히면 안 된다.
          const fallback =
            lastAssistantMessageId != null && !narrationMessageIds.has(lastAssistantMessageId)
              ? (reasoningByMessage.get(lastAssistantMessageId) ?? '')
              : '';
          const body = ok ? text || fallback : text;
          onEvent({ type: 'result', ok, text: body, usage: sumRunnerUsage(usageByMessage.values()) });
        };
        let seq = 0;

        // opencode 는 primary agent 가 서브에이전트(allowSubagents)에 위임하면 parentID 가 primary
        // 세션 id 인 새 자식 세션을 만들어 그 세션 안에서 진행한다. message.part.updated 는 세션별로
        // sessionID 를 실어 보내므로, primary 세션 id 만으로 필터링하면 자식 세션의 모든 파트(도구
        // 호출·텍스트)가 조용히 드롭된다. session.created/session.updated 이벤트로 parentID 를 추적해
        // "알려진 세션" 집합에 편입시키고, 그 집합 기준으로 필터링한다.
        // WP-1493: 부모가 이미 알려진 세션이면 편입한다(자식이 다시 위임한 손자 세션까지) — 지금 서브에이전트는 task 가 꺼져 있지만
        // 위임이 primary 한 단계라는 전제에 기대지 않는다.
        knownSessionIds.add(session.id);
        // opencode 는 사용자가 보낸 메시지 자신도 message.part.updated(type:'text') 로 흘려보낸다
        // (message.updated 로 role:'user' 메시지가 먼저 생성된 뒤 그 메시지의 text part 갱신 이벤트가
        // 뒤따름). role 구분 없이 모든 text part 를 델타로 처리하면 사용자 입력 자체가 응답으로
        // 에코된다(실측 버그) — assistant 메시지 id 만 추적해 그 messageID 의 text part 만 델타로 다룬다.
        const assistantMessageIds = new Set<string>();
        // WP-250: 컨텍스트가 차 opencode 가 세션을 압축(compaction)하는 중인지. 모델 한도를 넘은 요청이 provider 에서
        // 거절되면(ContextOverflowError) opencode 는 session.error 를 먼저 낸 뒤 대화를 요약하고 이어 간다(1.17.18 라이브 실측) —
        // 그 오류로 실행을 끝내지 않고 session.compacted 를 기다린다. 압축마저 실패하면 compacted 없이 idle 이 와 오류로 끝낸다.
        let compactionPending = false;
        // WP-1407: 모델 단계(assistant 메시지)마다 끝났을 때 model_step 을 한 번만 낸다 — message.updated 는 같은 메시지로 여러 번 온다.
        const completedModelSteps = new Set<string>();
        // WP-1407: assistant 메시지(단계) id → 그 단계에서 처음 시작한 도구의 시작 시각. opencode 단계는 모델 생성 뒤 그 단계의 도구 실행까지 품어
        // 메시지 생성~완료 시각에 도구 시간이 들어간다 — 모델 시간은 첫 도구가 시작할 때 끝난 것으로 본다(모델이 도구 호출을 다 쓴 뒤 도구가 돈다).
        const firstToolStart = new Map<string, number>();

        for await (const ev of es.stream) {
          if (killed) break;

          if (ev.type === 'session.created' || ev.type === 'session.updated') {
            const info = ev.properties.info;
            if (info.parentID && knownSessionIds.has(info.parentID)) {
              knownSessionIds.add(info.id);
            }
            continue;
          }

          if (ev.type === 'message.part.updated') {
            const part = ev.properties.part;
            if (!knownSessionIds.has(part.sessionID)) continue;
            // primary 세션 이벤트는 기존과 동일하게 parentToolUseId: null. 자식(서브에이전트) 세션
            // 이벤트는 run-ai-chat.ts 의 parentToolUseId == null 필터가 라우터 텍스트와 구분할 수
            // 있도록 자식 세션 자신의 id 를 parentToolUseId 로 표시한다(서브에이전트 식별자로도 재사용 가능).
            const isChildSession = part.sessionID !== session.id;
            const parentToolUseId = isChildSession ? part.sessionID : null;

            if (part.type === 'text') {
              if (!assistantMessageIds.has(part.messageID)) continue; // user 메시지 echo 방지
              const delta = typeof ev.properties.delta === 'string' ? ev.properties.delta : part.text.slice(lastPartLen.get(part.id) ?? 0);
              lastPartLen.set(part.id, part.text.length);
              // 판정은 델타마다 한다 — text part 가 도구보다 먼저 (빈 채로) 생기고 도구 뒤에 채워지는 경우가 있다(실측).
              if (narrationMessageIds.has(part.messageID)) continue;
              if (delta) {
                // WP-1493: result 텍스트(정상·오류·압축 실패 모두)는 라우터(primary) 글만 — 서브에이전트 글은 text_delta(parentToolUseId)로만 낸다.
                if (!isChildSession) fullText += delta;
                onEvent({ type: 'text_delta', text: delta, parentToolUseId });
              }
              continue;
            }

            // WP-2174: reasoning 텍스트는 화면으로 스트리밍하지 않고 결과 폴백에만 모은다 — 모델이 답을
            // reasoning 에만 남긴 실행(빈 text)의 빈 답 방어. 가드는 text 와 같은 규칙: assistant 메시지가
            // 아니면(user echo·압축 요약) 무시하고, 자식(서브에이전트) 세션 글은 result 텍스트에 넣지 않는다.
            if (part.type === 'reasoning') {
              if (!assistantMessageIds.has(part.messageID)) continue;
              if (isChildSession) continue;
              // part.text 는 갱신마다 그 part 의 누적 전체라 델타 합성 없이 그대로 덮어써도 된다.
              // 메시지마다 마지막 누적 텍스트를 남긴다 — 폴백은 마지막 assistant 메시지의 것만 쓴다(위 참고).
              if (part.text) reasoningByMessage.set(part.messageID, part.text);
              continue;
            }

            if (part.type === 'tool') {
              const status = part.state.status;
              if (filterNarration && !isChildSession && !RESULT_FREE_TOOL.test(part.tool)) narrationMessageIds.add(part.messageID);
              // opencode 도구는 MCP(별도 프로세스) 경유지만, opencode 서버 자신이 호출 상태(입력/출력)를
              // Part.state 로 추적해 스트림에 실어주므로 args/result 를 근사가 아니라 실값으로 확보 가능.
              // WP-262: 시작은 running 에서 낸다 — pending 은 모델이 인자를 스트리밍하는 중(state.raw)이라 input 이
              // 항상 {} 다(실측: pending {} → running {fileId}). running 없이 바로 끝나면 종료 때 시작을 먼저 낸다.
              const finished = status === 'completed' || status === 'error';
              if (status === 'running' || finished) {
                const started = (part.state as { time?: { start?: number } }).time?.start;
                const prev = firstToolStart.get(part.messageID);
                if (typeof started === 'number' && (prev === undefined || started < prev)) firstToolStart.set(part.messageID, started);
              }
              // WP-1493: 위임 도구(task) 자체는 도구 줄(onTool — 화면 단계 목록·한도 도달 마무리의 근거)에 싣지 않는다. Claude 경로의 Agent 도
              // MCP 도구가 아니라 도구 줄에 없다 — 위임은 tool_use 이벤트로 진행 라벨(run-ai-chat delegationLabel)이 알리고, 실제 도구 줄은
              // 자식 세션의 workplace 도구가 낸다. 결과(서브에이전트 출력 전문)를 도구 결과로 모으지도 않는다.
              const mirror = part.tool !== OPENCODE_DELEGATION_TOOL;
              if ((status === 'running' || finished) && !startedTools.has(part.id)) {
                startedTools.add(part.id);
                seq += 1;
                toolSeq.set(part.id, seq);
                onEvent({ type: 'tool_use', name: part.tool, input: part.state.input, parentToolUseId });
                // WP-1493 런타임 가드: config 의 task 허용 목록·내장 끄기가 (버전 차이 등으로) 조용히 무시돼 우리 것이 아닌 서브에이전트로 위임하면
                // 실행을 끊는다 — 내장 general 은 bash·모든 MCP 도구가 열려 있어 돌게 두면 도구 경계를 우회한다.
                if (!mirror) {
                  const sub = (part.state.input as { subagent_type?: unknown } | undefined)?.subagent_type;
                  if (typeof sub !== 'string' || !ownSubagents.has(sub)) {
                    unknownSubagent = String(sub);
                    log.warn('opencode-runner', 'opencode_unknown_subagent', { requestId: i.requestId, subagentType: unknownSubagent });
                    requestAbort();
                    emitResult(false, fullText || null);
                    break;
                  }
                }
                // webfetch 주소는 userinfo·쿼리를 뗀 꼴만 싣는다 — 단계 줄은 tool_calls 저장·SSE 로 나간다(WP-3188 리뷰 후속, sdk-runner 와 같은 규칙).
                const args = part.tool === 'webfetch' ? { url: displayFetchUrl((part.state.input as { url?: unknown } | undefined)?.url) } : part.state.input;
                if (mirror) i.mcp?.onTool?.({ seq, event: 'tool_use_start', toolName: part.tool, args });
              }
              if ((status === 'completed' || status === 'error') && !finishedTools.has(part.id)) {
                finishedTools.add(part.id);
                const startSeq = toolSeq.get(part.id)!;
                onEvent({ type: 'tool_done' });
                // WP-3188: websearch 결과 글에서 「웹 출처」를 뽑는다 — 라우터(primary)의 완료 결과만. 없으면 result 줄에 키를 싣지 않는다.
                const webSources =
                  part.tool === 'websearch' && status === 'completed' && parentToolUseId === null ? webSourcesFromText(part.state.output) : [];
                // WP-3349: websearch 의 result 는 한도 정리 답의 근거로만 쓰이고 화면·SSE·저장으로 나가지 않는다. 원문은 첫 본문이 길면 수집기
                // 상한에서 뒤 출처가 잘리므로, 검색어·모든 출처를 앞에 둔 근거 글로 바꿔 싣는다(자식 세션의 검색도 같다).
                const output =
                  status !== 'completed'
                    ? part.state.error
                    : part.tool === 'websearch'
                      ? searchTextEvidence(part.state.output, (part.state.input as { query?: unknown } | undefined)?.query)
                      : part.state.output;
                if (mirror) i.mcp?.onTool?.({
                  seq: startSeq,
                  event: 'tool_result',
                  toolName: part.tool,
                  isError: status === 'error',
                  result: output,
                  ...(webSources.length > 0 ? { webSources } : {}),
                });
              }
              continue;
            }
            continue;
          }

          if (ev.type === 'message.updated') {
            const info = ev.properties.info;
            if (info.role === 'assistant' && knownSessionIds.has(info.sessionID)) {
              // WP-1828 결정: 하위(자식) 세션 메시지도 합산에 넣는다 — 이슈가 「범위 안 러너 호출(재시도·하위 에이전트)의 토큰을 합쳐 한 건」으로
              // 정했고, 위임 실행의 실제 비용을 다 세야 하기 때문이다. 압축 요약도 과금되는 모델 호출이라 먼저 합산한다.
              recordUsage(info);
              // WP-250: 압축 요약 메시지(summary·mode 'compaction')는 모델이 다음 단계에 읽을 대화 요약이지 사용자에게 줄 답이 아니다 —
              // text 는 내보내지 않는다. opencode 는 요약을 쓰기 전에 이 표시가 달린 message.updated 를 먼저 낸다(실측).
              if (info.summary === true || info.mode === 'compaction') continue;
              assistantMessageIds.add(info.id);
              // WP-2174(리뷰 후속): 폴백 기준이 되는 마지막 assistant 메시지 — primary 세션만 쓴다
              // (자식 세션의 reasoning 은 result 텍스트에 넣지 않으므로 기준이 될 수 없다).
              if (info.sessionID === session.id) lastAssistantMessageId = info.id;
              // WP-1407: 완료 시각이 처음 채워질 때 모델 호출 한 단계를 기록한다(회차 실행 기록). 중단된 마지막 단계는 completed 가 없을 수 있어
              // 내지 않는다 — 기록기가 「시작됐는데 안 끝난 단계」를 마지막 단계(모델 응답 대기)로 본다.
              const completed = info.time?.completed;
              if (typeof completed === 'number' && !completedModelSteps.has(info.id)) {
                completedModelSteps.add(info.id);
                const created = typeof info.time.created === 'number' ? info.time.created : null;
                // 모델 시간 = 생성 ~ (그 단계의 첫 도구 시작, 없으면 완료). 도구 실행 시간은 빼고 잰다.
                const toolStart = firstToolStart.get(info.id);
                const modelEnd = toolStart !== undefined && (created == null || toolStart >= created) ? Math.min(toolStart, completed) : completed;
                onEvent({
                  type: 'model_step',
                  startedAt: created,
                  endedAt: modelEnd,
                  inputTokens: info.tokens?.input ?? null,
                  outputTokens: info.tokens?.output ?? null,
                  parentToolUseId: info.sessionID !== session.id ? info.sessionID : null,
                });
              }
            }
            continue;
          }

          if (ev.type === 'session.compacted') {
            if (ev.properties.sessionID === session.id) compactionPending = false;
            continue;
          }

          if (ev.type === 'session.idle') {
            if (ev.properties.sessionID === session.id) {
              if (compactionPending) {
                // 한도 초과 뒤 압축이 끝나지 못했다(요약 요청마저 한도를 넘는 등) — 답 없이 멈춘 실행이라 오류로 알린다.
                errored = true;
                log.error('opencode-runner', 'opencode_compaction_failed', { requestId: i.requestId });
                emitResult(false, fullText || null);
                break;
              }
              emitResult(true, fullText);
              break;
            }
            continue;
          }

          if (ev.type === 'session.error') {
            const sid = ev.properties.sessionID;
            if (!sid || sid === session.id) {
              // WP-250: 컨텍스트 한도 초과는 opencode 가 곧 압축하고 이어 간다 — 실행을 끝내지 않는다(위 compactionPending 참고).
              // 이 오류 이름은 서버(1.17.x)에는 있지만 SDK 타입(1.17.13 v1 생성 타입)의 합집합에는 없어 문자열로 비교한다.
              if ((ev.properties.error?.name as string | undefined) === 'ContextOverflowError') {
                compactionPending = true;
                log.info('opencode-runner', 'opencode_context_overflow_compacting', { requestId: i.requestId });
                continue;
              }
              errored = true;
              sessionError = ev.properties.error;
              // session.error 의 실제 원인(ProviderAuthError/ApiError 등)을 남긴다 — 기존엔 이벤트
              // 발생 사실만 기록해 원인 파악이 불가능했다(실측: 원인 불명 session.error 디버깅 난항).
              log.error('opencode-runner', 'opencode_session_error_detail', {
                requestId: i.requestId,
                error: ev.properties.error,
              });
              emitResult(false, fullText || null);
              break;
            }
            // WP-1493: 위임한 자식 세션의 오류 — 실행을 끝내지 않는다. opencode 는 자식 실패를 위임 도구(task)의 결과로 primary 에 돌려주고
            // primary 가 이어서 답한다(1.19.5 실측: 서브에이전트 모델 호출 400 → 자식 sessionID 의 session.error → task 끝남 → primary 가 다음
            // 단계를 호출해 답하고 idle). 같은 원인이면 primary 자신도 session.error 를 내 위에서 끝난다. 여기서 끊으면 primary 의 안내 답을
            // 잃는다. 다만 예전처럼 조용히 버리지 않고 원인을 남긴다(서브에이전트 도구 상한 초과 등 진단용).
            if (knownSessionIds.has(sid)) {
              log.error('opencode-runner', 'opencode_subsession_error', { requestId: i.requestId, sessionId: sid, error: ev.properties.error });
            }
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
        // 풀 대상 프로필은 서버를 죽이지 않고 세션만 정리한 뒤 풀에 반환(유휴 타이머 시작).
        // 풀 대상이 아니면(messaging/home) 기존처럼 요청마다 서버를 완전히 종료한다.
        if (poolKey) {
          releaseServer(poolKey);
        } else {
          server?.close();
        }
        if (hasBridge) releaseBridge(runId);
      }

      if (timedOut) {
        log.error('opencode-runner', 'opencode_timeout', { requestId: i.requestId, timeoutMs: i.timeoutMs });
        // 시간 한도 도달은 RunnerLimitError 로 — 호출자가 부분 결과로 마무리할 수 있게(Claude 러너와 동일 계약).
        throw new RunnerLimitError('timeout', `${i.logTag} timeout after ${i.timeoutMs}ms`);
      }
      if (killed) {
        log.info('opencode-runner', 'opencode_killed', { requestId: i.requestId });
        return; // 의도적 종료 — cli_killed 와 동일 의미(정상 resolve)
      }
      if (unknownSubagent !== undefined) {
        throw new Error(`${i.logTag} opencode unknown subagent: ${unknownSubagent}`);
      }
      if (errored) {
        log.error('opencode-runner', 'opencode_session_error', { requestId: i.requestId });
        // 원인 이름·메시지를 문구에 싣고 원본 객체를 cause 로 남긴다 — classifyProviderError 가 장애를 가려낸다(WP-1347).
        const se = sessionError as { name?: string; data?: { message?: string } } | undefined;
        // 이름·메시지 중 있는 것만 잇는다 — 둘 다 없으면 콜론 없이 끝난다.
        const detail = [se?.name, se?.data?.message].filter(Boolean).join(' ');
        throw new Error(`${i.logTag} opencode session.error${detail ? `: ${detail}` : ''}`, {
          cause: sessionError,
        });
      }
      log.info('opencode-runner', 'opencode_done', { requestId: i.requestId });
    })();

    // 상위 연결 종료 시 — abort 요청 후 정상 resolve(cli_killed 의미 미러).
    const kill = (): void => {
      killed = true;
      requestAbort();
    };

    return { done, kill };
  }

  // collect: stream 을 내부적으로 소비해 RunnerEvent[] 로 버퍼링(브리지/타임아웃/kill 처리를
  // stream() 한 곳에만 두기 위해 위임 — 로직 중복 없음).
  async collect(i: RunnerInput): Promise<RunnerEvent[]> {
    const events: RunnerEvent[] = [];
    const handle = this.stream(i, (e) => events.push(e));
    await handle.done;
    return events;
  }
}
