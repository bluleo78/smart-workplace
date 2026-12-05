// envelope → AGENT id 결정 → token fetch → 인-프로세스 SDK 실행(#462 슬라이스5).
// 이 앱의 마지막 CLI 의존 기능 경로를 sdk-runner + 인-프로세스 MCP 로 전환. 모든 호출에 agentId 명시.
import { randomUUID } from 'node:crypto';
import { SYSTEM_PROMPT } from './system-prompt.js';
import { fetchAgentInstructions, withAgentInstructions } from './agent-instructions.js';
import { buildUserMessage } from './user-message.js';
import { withSharedMemory } from './shared-memory-block.js';
import { runnerFor } from './agent-runner.js';
import { pickActingAgentId } from './agent-resolver.js';
import { DEFAULT_MODEL } from './model-defaults.js';
import { resultOk } from './runner-events.js';
import { isWorkflowNodeWake } from '../types/issue-events.js';
import type { IssueEventEnvelope } from '../types/issue-events.js';
import type { McpProfile } from '../mcp/tools.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import type { ProviderCredential } from './agent-runner.js';

const DEFAULT_MAX_TURNS = 30;
const DEFAULT_TIMEOUT_MS = 300_000;

// WP-1219: 작업 기록(agent_work)을 남기는 이벤트 — 맡은 일을 하거나(담당 지정·생성) 사람 말에 답하는(코멘트) 실행이다.
// 상태 변경 알림은 대개 「단순 알림이면 무시」로 끝나 기록을 바꾸지 않는다(검토 대기를 작업 중으로 흔들지 않게).
const TRACKED_TYPES: ReadonlySet<IssueEventEnvelope['type']> = new Set([
  'issue.created',
  'issue.assigned',
  'issue.commented',
]);

// 실행이 오류로 끝났을 때·연결 정보를 못 가져왔을 때 사람에게 보이는 사유(작업 기록 note).
const RUN_ERROR_NOTE = 'AI 실행 중 오류가 났습니다';
const CREDENTIAL_ERROR_NOTE = 'AI 의 연결 정보를 가져오지 못했습니다';

type RunReport = Parameters<WorkplaceApiClient['reportAgentRun']>[2];

function reason(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export interface RunAgentDeps {
  client: WorkplaceApiClient;
}

export async function runAgent(
  envelope: IssueEventEnvelope,
  deps: RunAgentDeps,
): Promise<void> {
  const agentId = pickActingAgentId(envelope);
  const { issueId, issueKey } = envelope.payload;

  // WP-1219: 실행의 시작·끝을 API 에 알려 작업 기록을 남긴다 — 서버 AI 는 report_agent_work 를 싣지 않아 이것이 없으면 AI 위임 작업에서 빠진다.
  // 보고 실패는 실행을 막지 않는다(로그만). 끝 보고는 실패 경로(연결 정보·실행 오류·비정상 결과)에서도 꼭 보내 「작업 중」에 남지 않게 한다.
  const tracked = TRACKED_TYPES.has(envelope.type);
  // WP-1986: 이 실행의 id — 시작·끝 보고 모두에 실어, API 가 같은 AI 의 다른 실행(다음 노드의 새 실행·이슈 댓글로 깨어난 실행)이 아직 도는 동안 이 실행의 끝으로
  // 작업을 「이동 없이 끝남」으로 내리지 않게 한다. 이슈 이벤트 실행은 줄 세우지 않아 같은 AI 의 실행이 겹칠 수 있다.
  const runId = randomUUID();
  // WP-2408: 워크플로우 노드 깨우기면 깨운 워크플로우 실행 id 를 함께 싣는다 — 실행이 취소되면 API 가 이 실행의 늦은 보고를 버린다.
  const workflowRunId = isWorkflowNodeWake(envelope) ? envelope.payload.workflow.runId : undefined;
  const report = async (body: RunReport) => {
    if (!tracked) return;
    try {
      await deps.client.reportAgentRun(agentId, issueId, {
        ...body,
        runId,
        ...(workflowRunId !== undefined ? { workflowRunId } : {}),
      });
    } catch (e) {
      console.error('[run-agent] 실행 보고 실패', {
        issueKey,
        agentId,
        phase: body.phase,
        error: reason(e, String(e)),
      });
    }
  };

  const logTag = `agent:${envelope.type}:${issueKey}:${agentId}`;
  // WP-1368: 이 AI 의 지시 — 실행마다 한 번 읽어 시스템 프롬프트 맨 뒤에 붙인다. 자격증명 요청과 함께 내보내 실행 시작을 늦추지 않는다.
  // 실패해도 reject 하지 않고 null(지시 없이 진행)이라, 자격증명이 실패해 실행을 생략할 때는 기다리지 않고 버려도 된다.
  const instructionsPromise = fetchAgentInstructions(deps.client, agentId, logTag);

  let credential: ProviderCredential;
  try {
    credential = await deps.client.getProviderCredential(agentId);
  } catch (e) {
    console.error('[run-agent] provider credential fetch 실패 — 실행 생략', {
      type: envelope.type,
      issueKey,
      agentId,
      error: reason(e, String(e)),
    });
    await report({ phase: 'FINISHED', ok: false, note: CREDENTIAL_ERROR_NOTE });
    return;
  }

  // 모델 결정 이원화 해소: 이벤트 경로는 요청 body 가 없어 redeem 응답(assistant_config.model)을
  // env/기본값보다 우선한다.
  const model = credential.model ?? process.env.WORKPLACE_AI_MODEL ?? DEFAULT_MODEL;
  const maxTurns = Number(process.env.WORKPLACE_AI_MAX_TURNS ?? DEFAULT_MAX_TURNS);
  const timeoutMs = Number(process.env.WORKPLACE_AI_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);

  // WP-386: 공용 메모리(조직 + 그 프로젝트) 블록을 요청문 맨 앞에 — 개인 메모리는 싣지 않는다(WP-381 원칙).
  const userMessage = withSharedMemory(envelope.payload, buildUserMessage(envelope));

  // fire-and-forget — 델타 미소비. collect 가 완료까지 순회하고 timeout/result.is_error 시 throw →
  // 끝 보고(차단됨)를 보낸 뒤 다시 던져 event-handler 의 .catch 가 로깅(현행 CLI 와 동일한 실패 처리).
  // 이슈 이벤트는 항상 담당 AGENT 자격으로 실행(#34) — onBehalfOfId = agentId, userId 없음.
  // 'issue' 프로필 도구: 읽기(get_issue_detail·get_project·위키 읽기·get_issue_workflow) + add_comment/update_comment/
  // create_issue/update_issue(상태 변경 포함)/unassign_self/link_issues/react(코멘트 반응, WP-812)/
  // add_issue_relation/remove_issue_relation(차단 외 관계·외부 링크, WP-887). 워크플로우 노드 깨우기는 issue-workflow 프로필(McpProfile 주석)로
  // move_issue_workflow 도 싣는다. hostBridge 미전달 시
  // unassign_self 는 API 직접 호출 후 결과 반환(현행 CLI 동작과 동일). MCP 구성은 러너 내부에서.
  // 시작 보고는 실행과 함께 보낸다(응답을 기다리느라 실행이 늦지 않게). 끝 보고는 finally 한 곳에서 시작 보고 뒤에 보낸다 — 오류로 끝나도
  // 「작업 중」에 남지 않게. 실패 사유는 정해 둔 문구만 싣는다(원시 오류 문구 — 러너 stderr·내부 주소 등 — 는 event-handler 가 로그로 남긴다).
  // 결과가 비정상(ok 아님)이면 사유 없이 보내 API 의 기본 문구(정상적으로 끝나지 않음)를 쓴다.
  // WP-1994: 워크플로우 노드 깨우기에만 이동 도구가 있는 변형 프로필을 쓴다.
  const profile: McpProfile = isWorkflowNodeWake(envelope) ? 'issue-workflow' : 'issue';
  const started = report({ phase: 'STARTED', ok: true });
  let finish: RunReport = { phase: 'FINISHED', ok: false, note: RUN_ERROR_NOTE };
  try {
    // WP-1368: 앞서 내보낸 지시 조회를 여기서 받는다 — 시작 보고는 이미 나갔고, try 안이라 끝 보고도 늘 나간다.
    const instructions = await instructionsPromise;
    const events = await runnerFor(credential).collect({
      userMessage,
      systemPrompt: withAgentInstructions(SYSTEM_PROMPT, instructions),
      model,
      maxTurns,
      credential,
      agentId,
      timeoutMs,
      logTag,
      mcp: {
        client: deps.client,
        onBehalfOfId: agentId,
        profile,
      },
    });
    finish = { phase: 'FINISHED', ok: resultOk(events) };
  } finally {
    await started;
    await report(finish);
  }
}
