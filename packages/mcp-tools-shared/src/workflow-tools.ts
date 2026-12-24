// src/workflow-tools.ts — 이슈 워크플로우 도구(WP-1988). 이슈 앱의 실행 3종(get/start/move_issue_workflow)과
// 프로젝트 앱의 정의 3종(get/validate/update_workflow)을 한 배열로 둔다. 입력은 사람이 읽는 키(issueKey·워크플로우 이름·username)이고 서버 id 는 도구가 푼다.
// 응답에 숫자 사용자 id 를 싣지 않는다(no-user-ids, #833) — 사람은 {username, name} 으로만.
// 정의 도구의 YAML 문제(WorkflowProblem)는 「줄:열 [SEVERITY CODE] 메시지」 줄로 펴서 모델이 고칠 자리를 바로 찾게 한다.
// 서버 오류(409 STALE·422 OUTPUT_MISSING 등)는 잡지 않고 그대로 던진다 — 공유 레이어가 describeApiError 로 「errors.code + 문장 + 칸」 한 줄을 만든다.
// 서버 errors 칸(MoveViolation: currentNode·revision·keys·role·candidates)에는 숫자 사용자 id 가 없다(candidates 는 username 쉼표 목록) — 가공할 칸이 없다.
import { z } from 'zod';
import type { FileToolOptions } from './file-tools.js';
import type { SharedTool } from './mcp-tool.js';
import { linkMentions, resolveMentionTokens } from './messaging-tools.js';
import { describeApiError, parseIssueKey } from './parse.js';
import { type AssigneeResolverClient, resolveAssigneeIds } from './resolve.js';
import { questionOptionsInput, stagedFileIdsInput } from './schemas.js';
import { nullAsOmitted } from './tool-definitions.js';
import {
  applyWorkflowEdits,
  countWorkflowNodes,
  outlineWorkflow,
  readWorkflowPath,
  type WorkflowEditChange,
  workflowEditInput,
} from './workflow-yaml-edits.js';
import type {
  AssignmentRenameBody,
  IssueWorkflowViewRow,
  MemberToolClient,
  MoveWorkflowBody,
  RecoverWorkflowBody,
  ReassignWorkflowBody,
  WorkflowAssignmentEntryRow,
  WorkflowAssignmentsRow,
  WorkflowProblemRow,
  WorkflowRunsMigrateResult,
  WorkflowSummaryRow,
  WorkflowToolClient,
  WorkflowUserRow,
} from './tool-client.js';

// WP-3058: instructions:false 면 응답의 currentNode.instructions(노드 지시 전문)만 뺀다 — 상태만 볼 때 긴 지시로 컨텍스트를 채우지 않게.
// 생략·true·null 은 지금 응답과 같다(null 을 보내는 클라이언트 대비 nullAsOmitted).
export const issueWorkflowInput = z.object({ issueKey: z.string().min(1), instructions: nullAsOmitted(z.boolean()) });
export const startIssueWorkflowInput = z.object({
  issueKey: z.string().min(1),
  // 생략하면 켜진 게시본이 하나일 때 그것을 쓴다(여럿이면 이름 목록과 함께 거절).
  workflowName: nullAsOmitted(z.string().trim().min(1)),
  // 시작 단계(노드 키)·담당(username) — 둘 다 생략하면 시작 규칙대로(WP-2911). 규칙 밖 단계는 프로젝트 관리자만.
  startNode: nullAsOmitted(z.string().trim().min(1)),
  // 서버 StartWorkflowRequest.assigneeIds 의 @Size(max = 20) 와 같은 상한 — 넘으면 설명 없는 400 대신 여기서 막는다(리뷰 후속).
  assignees: nullAsOmitted(z.array(z.string().min(1)).max(20)),
});
export const moveIssueWorkflowInput = z.object({
  issueKey: z.string().min(1),
  fromNode: z.string().min(1),
  outcome: z.string().min(1),
  outputs: nullAsOmitted(z.record(z.string(), z.unknown())),
  // 다음 단계 담당 — username 으로 받아 도구가 id 로 푼다(LLM 이 숫자 id 를 만지지 않게).
  assignees: nullAsOmitted(z.array(z.string().min(1))),
  // 공백뿐인 글은 아래 핸들러에서 뺀다(빈 문자열이 서버로 가 오류가 덜 구체적이 되는 것을 막는다).
  comment: nullAsOmitted(z.string()),
  expectedRevision: z.number().int().min(0),
  // 겨눈 실행(get_issue_workflow 의 runId) — 주면 서버가 멱등 조회를 그 실행으로 좁혀, 실행이 바뀐 뒤 옛 key 가 새 이동을 막지 않게 한다.
  runId: nullAsOmitted(z.number().int().positive()),
  // WP-2147: 질문 이동(ask)의 질문 글에 붙일 시안 첨부·답 칩 — report_agent_work 의 fileIds·options 와 같은 규칙. 질문 글(의견)이 있어야 한다.
  fileIds: nullAsOmitted(stagedFileIdsInput),
  options: nullAsOmitted(questionOptionsInput),
});
export const recoverIssueWorkflowInput = z.object({
  issueKey: z.string().min(1),
  // WP-2408: 진행 중(RUNNING·WAITING) 실행은 CANCEL 만 되고 관리자만 — 나머지 조치는 멈춘(SUSPENDED) 실행에만.
  // WP-2490: MIGRATE — 진행 중 실행을 지금 게시 버전으로 옮긴다(toNode·comment·confirmIrreversible 은 무시).
  action: z.enum(['RETRY', 'ON_ERROR', 'MOVE_TO', 'CANCEL', 'MIGRATE']),
  // MOVE_TO 에서만 필수 — 서버가 검사한다.
  toNode: nullAsOmitted(z.string().min(1)),
  comment: nullAsOmitted(z.string()),
  expectedRevision: z.number().int().min(0),
  // 되돌릴 수 없는 노드를 이미 지난 실행을 앞으로 옮길 때의 확인 — 없으면 서버가 409 로 거절한다.
  confirmIrreversible: nullAsOmitted(z.boolean()),
  // MIGRATE 에서만 — true 면 옮기지 않고 호환 검사만 한다.
  dryRun: nullAsOmitted(z.boolean()),
});
// WP-2242: 진행 중 노드의 담당 바꾸기 — 이동과 달리 노드를 넘기지 않고 담당만 갈아 끼운다(관리자·프로젝트 소유 권한 필요, 서버가 403 WORKFLOW_NOT_MANAGER).
export const reassignIssueWorkflowInput = z.object({
  issueKey: z.string().min(1),
  // 요청자가 본 지금 노드 — 지금 노드가 아니면 서버가 409 WORKFLOW_STALE.
  nodeKey: z.string().min(1),
  expectedRevision: z.number().int().min(0),
  // 새 담당 — username 으로 받아 도구가 id 로 푼다. 비울 수 없다(서버 422).
  assignees: z.array(z.string().min(1)).min(1),
  // 남길 말(선택) — 이슈 댓글 「[담당 변경] …」 뒤에 붙는다.
  comment: nullAsOmitted(z.string()),
  // 겨눈 실행(get_issue_workflow 의 runId) — 주면 지금 실행이 그 실행일 때만 바꾼다(실행이 바뀐 뒤 옛 노드를 건드리지 않게).
  runId: nullAsOmitted(z.number().int().positive()),
});
// WP-2242: 내 차례 조회 — nodeType 을 안 주면 호출자가 AI 일 때 agent_task, 사람일 때 human_task(WP-2814), 명시하면 그대로.
// agent_task 는 이슈 담당이 아니어도 노드 담당인 AI 노드까지 준다.
export const listMyWorkflowTurnsInput = z.object({
  nodeType: nullAsOmitted(z.enum(['human_task', 'agent_task'])),
  projectKey: nullAsOmitted(z.string().min(1)),
});
/**
 * outline·path 는 한 워크플로우의 부분 읽기라 name 이 있어야 하고, 둘을 함께 주면 어느 응답인지 모호해 거절한다(WP-2232).
 * outline 은 true 일 때만 「준 것」으로 본다 — outline:false 와 path 를 함께 보내는 것은 path 읽기로 받는다.
 * 최상위는 z.object 여야 하므로(서버 레이어가 shape 를 쓴다) superRefine 으로 건다. 핸들러가 parse 로 검사한다.
 */
const outlineOrPath = (v: { name?: string | null; outline?: boolean | null; path?: string | null }, ctx: z.RefinementCtx): void => {
  const outline = v.outline === true;
  const path = v.path != null;
  if (outline && path) {
    ctx.addIssue({ code: 'custom', message: 'outline 과 path 는 함께 줄 수 없습니다 — 둘 중 하나만 주세요.' });
  } else if ((outline || path) && v.name == null) {
    ctx.addIssue({ code: 'custom', message: 'outline·path 는 name(워크플로우 이름)과 함께 주세요.' });
  }
};
export const getWorkflowInput = z.object({
  projectKey: z.string().min(1),
  // 생략하면 목록, 주면 그 워크플로우 한 건(초안 YAML·문제·게시본).
  name: nullAsOmitted(z.string().trim().min(1)),
  // true 면 초안 YAML 대신 구역·노드별 줄 범위만(WP-2232 — 큰 초안 전체를 읽지 않게).
  outline: nullAsOmitted(z.boolean()),
  // `구역[.key[.칸]]` 블록 원문만 읽는다(WP-2232).
  path: nullAsOmitted(z.string().min(1)),
}).superRefine(outlineOrPath);
/**
 * yaml·fileId 둘 중 하나만 받는 규칙(WP-2228) — 큰 YAML(137KB)은 한 번의 도구 인자로 정확히 쓰기 어려워 upload_file 로 올린 fileId 로 넘긴다.
 * 최상위는 z.object 여야 하므로(서버 레이어가 shape 를 쓴다) superRefine 으로 건다. 핸들러도 parse 로 다시 검사한다.
 */
const yamlOrFileId = (v: { yaml?: string | null; fileId?: number | null }, ctx: z.RefinementCtx): void => {
  if (v.yaml != null && v.fileId != null) {
    ctx.addIssue({ code: 'custom', message: 'yaml 과 fileId 는 함께 줄 수 없습니다 — 둘 중 하나만 주세요.' });
  } else if (v.yaml == null && v.fileId == null) {
    ctx.addIssue({ code: 'custom', message: 'yaml(내용) 또는 fileId(upload_file 로 올린 파일) 중 하나가 필요합니다.' });
  }
};
export const validateWorkflowInput = z.object({
  projectKey: z.string().min(1),
  // 워크플로우 이름(선택) — 이미 있는 워크플로우를 검사하면 꼭 넘긴다(도구 설명이 알린다). 그래야 게시본이 연결한 라벨 ID 로 검사한다.
  // 없으면 새 워크플로우로 검사해 게시한 라벨 ID 를 쓰지 않는다(YAML 의 name 은 보지 않는다 — WP-2186 리뷰 후속).
  name: nullAsOmitted(z.string().trim().min(1)),
  yaml: nullAsOmitted(z.string()),
  fileId: nullAsOmitted(z.number().int().positive()),
}).superRefine(yamlOrFileId);
/** 담당 지정 키 종류 — 역할(ROLE) 또는 `assign: direct` 노드(NODE). */
const assignmentKind = z.enum(['ROLE', 'NODE']);
/** 객체의 null 칸을 뺀다 — AI 클라이언트는 쓰지 않는 칸을 null 로 채워 보내기도 해서, edit 항목의 null 을 「생략」으로 받는다(nullAsOmitted 관례). */
function dropNullFields(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
}

/**
 * edits 항목 — Task 1 의 workflowEditInput 앞에서 null 칸을 걷어낸다. preprocess 는 입력 JSON Schema 에 안쪽 객체를 그대로 보여 주므로
 * 칸마다 nullish 를 다는 것(중첩 칸은 null 갈래가 지워지지 않아 정의 토큰이 는다)보다 싸다.
 */
const workflowEditItem = z.preprocess(dropNullFields, workflowEditInput);

/**
 * yaml·fileId·edits 셋 중 정확히 하나만 받고, edits 는 본 초안 시각(expectedDraftUpdatedAt)이 반드시 있어야 한다.
 * yaml·fileId 는 전체 교체(WP-2228 — 큰 YAML 은 upload_file 로 올린 fileId), edits 는 부분 수정(WP-2232) —
 * edits 는 읽은 초안 위에서 위치를 찾으므로 그사이 바뀐 초안에 끼우면 엉뚱한 자리를 고친다.
 */
const yamlFileIdOrEdits = (
  v: {
    yaml?: string | null;
    fileId?: number | null;
    edits?: unknown[] | null;
    expectedDraftUpdatedAt?: string | null;
    migrateRuns?: unknown;
    publish?: boolean | null;
    confirmShrink?: boolean | null;
    assignments?: unknown;
    renames?: unknown;
    newName?: string | null;
  },
  ctx: z.RefinementCtx,
): void => {
  // WP-3326: newName 은 이름만 바꾼다 — 저장·게시와 섞이면 중간 실패로 반만 바뀌므로 함께 온 칸을 한 번에 알리고 거절한다.
  // 아래 저장 갈래 검사(「yaml 필요」 등)는 해당이 없어 먼저 보고 끝낸다. publish·confirmShrink 의 false 는 아무것도 시키지 않는 기본값이라 섞인 것으로 보지 않는다.
  if (v.newName != null) {
    // 막을 칸을 나열하지 않고 허용 칸만 빼 스키마에 칸이 늘어도 조용히 버려지지 않는다.
    const mixed = Object.entries(v)
      .filter(([k, value]) => !['projectKey', 'name', 'newName'].includes(k) && value != null && value !== false)
      .map(([k]) => k);
    if (mixed.length > 0) {
      ctx.addIssue({ code: 'custom', message: `newName 은 이름만 바꿉니다 — ${mixed.join('·')} 와(과) 함께 줄 수 없습니다. 따로 보내세요.` });
    }
    return;
  }
  const given = [v.yaml != null, v.fileId != null, v.edits != null].filter(Boolean).length;
  if (given > 1) {
    ctx.addIssue({ code: 'custom', message: 'yaml·fileId·edits 는 함께 줄 수 없습니다 — 하나만 주세요.' });
  } else if (given === 0 && v.migrateRuns != null) {
    // WP-2490: 저장 없이 옛 버전 실행만 옮기는 호출 — 저장·게시 옵션과 담당 지정·키 이름 바꾸기는 저장할 것이 없어 쓸 데가 없다.
    // 조용히 버리면 게시·지정한 줄 오해하므로, 준 키를 한 번에 모아 거절한다.
    const ignored = (['publish', 'confirmShrink', 'expectedDraftUpdatedAt', 'assignments', 'renames'] as const).filter((k) => v[k] != null);
    if (ignored.length > 0) {
      ctx.addIssue({ code: 'custom', message: `migrateRuns 만 줄 때는 ${ignored.join('·')} 를 쓸 수 없습니다 — 저장·게시·담당 옵션에는 yaml·fileId·edits 가 필요합니다.` });
    }
  } else if (given === 0) {
    ctx.addIssue({ code: 'custom', message: 'yaml(내용) 또는 fileId(upload_file 로 올린 파일), 또는 edits(부분 수정) 중 하나가 필요합니다.' });
  } else if (v.edits != null && v.expectedDraftUpdatedAt == null) {
    ctx.addIssue({ code: 'custom', message: 'edits 에는 expectedDraftUpdatedAt(get_workflow 의 draftUpdatedAt)이 필요합니다.' });
  }
  // 위 입력 조합 검사와 따로 본다(else-if 아님) — edits 에 시각이 없고 publish 도 빠졌으면 두 문제를 한 번에 알려 한 번에 고치게 한다.
  if (given > 0 && v.migrateRuns != null && v.publish !== true) {
    // 저장과 함께 옮기는데 게시하지 않으면 실행은 방금 저장한 초안이 아니라 지금 게시본으로 옮겨진다 — 의도와 어긋나므로 거절한다.
    ctx.addIssue({
      code: 'custom',
      message: 'migrateRuns 를 저장과 함께 주려면 publish: true 가 필요합니다 — 게시하지 않으면 방금 저장한 내용이 아니라 지금 게시본으로 옮겨집니다. 지금 게시본으로 옮기려면 migrateRuns 만 따로 보내세요.',
    });
  }
};
export const updateWorkflowInput = z.object({
  projectKey: z.string().min(1),
  name: z.string().trim().min(1),
  // WP-3326: 새 이름 — 주면 name(지금 이름)의 워크플로우 이름만 바꾼다. 100자는 화면의 이름 한도와 같다.
  newName: nullAsOmitted(z.string().trim().min(1).max(100)),
  // 전체 교체 — 일부만 보내면 나머지가 지워진다.
  yaml: nullAsOmitted(z.string()),
  // 전체 교체를 올린 파일로(WP-2228) — yaml 과 같다.
  fileId: nullAsOmitted(z.number().int().positive()),
  // 부분 수정(WP-2232) — 차례로 적용하고 하나라도 실패하면 아무것도 저장하지 않는다.
  edits: nullAsOmitted(z.array(workflowEditItem).min(1).max(20)),
  // yaml·fileId·edits 저장으로 노드가 절반 이하로 줄어도 저장한다(WP-2232 — 조각만 보내 노드가 사라지는 사고를 막는 검사를 끈다).
  confirmShrink: nullAsOmitted(z.boolean()),
  publish: nullAsOmitted(z.boolean()),
  // get_workflow 가 준 draftUpdatedAt — 주면 그사이 남이 초안을 바꿨을 때 서버가 409 WORKFLOW_DRAFT_CONFLICT 로 덮어쓰기를 막는다.
  expectedDraftUpdatedAt: nullAsOmitted(z.string().min(1)),
  // 담당 지정(WP-2230) — 키 하나의 담당을 username 으로 통째로 바꾼다. 도구가 id 로 풀어 키마다 한 번씩 PUT 한다. 빈 목록은 지정 해제.
  assignments: nullAsOmitted(z.array(z.object({ kind: assignmentKind, key: z.string().min(1), usernames: z.array(z.string().min(1)) }))),
  // YAML 에서 키 이름을 바꿀 때 옛 키의 지정을 새 키로 넘긴다 — 초안 저장과 같은 요청으로 간다.
  renames: nullAsOmitted(z.array(z.object({ kind: assignmentKind, from: z.string().min(1), to: z.string().min(1) }))),
  // WP-2490: 옛 버전에서 도는 실행을 지금 게시 버전으로 일괄 옮긴다 — 저장(·게시) 뒤 오류가 없을 때, 또는 이것만 주면 저장 없이. dryRun:true 면 검사만.
  migrateRuns: nullAsOmitted(z.object({ dryRun: z.boolean(), fromVersionNo: z.number().int().positive().optional() })),
}).superRefine(yamlFileIdOrEdits);
/** migrateRuns 입력 → 서버 본문 — fromVersionNo 는 줬을 때만 싣는다. */
const toMigrateBody = (m: { dryRun: boolean; fromVersionNo?: number }) => ({
  dryRun: m.dryRun,
  ...(m.fromVersionNo != null && { fromVersionNo: m.fromVersionNo }),
});

/** yaml 을 그대로 쓰거나, fileId 면 서버에서 올려 둔 파일 내용을 읽어 온다(WP-2228) — 이후 검사·저장은 두 갈래가 같다. */
async function resolveYaml(client: Pick<WorkflowToolClient, 'readStagedTextFile'>, v: { yaml?: string | null; fileId?: number | null }): Promise<string> {
  if (v.yaml != null) return v.yaml;
  // 부르는 쪽이 yaml 또는 fileId 가 있을 때만 부른다(superRefine 이 yaml·fileId·edits 중 하나를 보장) — yaml 이 없으면 fileId 가 있다.
  return (await client.readStagedTextFile(v.fileId!)).content;
}

/** 질문 결과 이름 — 서버가 이 결과의 의견을 이슈 챗 질문으로 올린다(WP-2093). */
const ASK_OUTCOME = 'ask';

/** 질문 의견 상한 — 서버 이슈 챗 본문 상한(IssueChatPoster.BODY_MAX)과 같은 값. */
const QUESTION_MAX_CHARS = 4000;

/**
 * 멘션 토큰으로 바꾼 질문 의견이 상한을 넘으면 몇 자인지 담아 던진다 — 도구 설명의 「바뀐 뒤 글자로 잰다」와 서버 판정(코드포인트)이 같은 기준이 되게.
 * 서버를 부르기 전에 던져 이동이 일어나지 않는다.
 */
function assertQuestionLength(linked: string): void {
  const length = [...linked].length;
  if (length > QUESTION_MAX_CHARS) {
    throw new Error(
      `질문 의견이 ${length}자입니다(@username 을 <@id> 멘션 토큰으로 바꾼 뒤 기준) — ${QUESTION_MAX_CHARS}자 이하로 줄여 다시 보내세요.`,
    );
  }
}

/** 실행이 없을 때의 안내 — 다음 행동(start_issue_workflow)을 이름으로 알려 준다. */
const NO_RUN_HINT = '진행 중인 워크플로우가 없습니다 — start_issue_workflow 로 시작하세요.';

/** 응답에 싣는 사람 — {username, name} 하나뿐(숫자 id·kind 는 뺀다). */
type UserRef = { username: string; name: string | undefined };

/** UserRef 를 만드는 유일한 곳 — 서버 사람(toUserRef)과 _qa 풀이가 같은 모양을 쓰게 한다. */
const userRef = (username: string, name: string | undefined): UserRef => ({ username, name });

/** 워크플로우 사람(서버 UserSummary) → UserRef. */
const toUserRef = (u: WorkflowUserRow): UserRef => userRef(u.username, u.name);

/**
 * 서버 IssueWorkflowView → 모델용 뷰. 키 이름을 짧게(roleKey→role·candidateAssignees→candidates·remainingNodeKeys→remaining) 하고
 * 사람의 숫자 id 를 뺀다. workflowId 는 도구 입력이 이름이라 싣지 않는다. 실행이 없으면(runId null) 시작 안내만 돌려준다.
 */
export function toIssueWorkflowView(v: IssueWorkflowViewRow) {
  if (v.runId == null) return { status: null, hint: NO_RUN_HINT };
  const n = v.currentNode;
  return {
    runId: v.runId,
    status: v.status,
    revision: v.revision,
    versionNo: v.versionNo,
    currentNode: n && {
      key: n.key,
      name: n.name,
      type: n.type,
      role: n.roleKey,
      assignees: (n.assignees ?? []).map(toUserRef),
      enteredAt: n.enteredAt,
      nodeRunStatus: n.nodeRunStatus,
      instructions: n.instructions,
      // 멈춘 까닭(WP-2246) — 멈춘 방문일 때만 있다.
      ...(n.suspendReason && { suspendReason: n.suspendReason }),
      // 담당 AI 계정 사용 한도 대기(WP-2401) — 있을 때만 싣는다.
      ...(n.limitWait && { limitWait: n.limitWait }),
      // WP-2266: 이 노드로 넘겨받은 의견 — 넘긴 사람은 {username, name} 으로만(숫자 id 는 뺀다). 없으면 null.
      handoff: n.handoff
        ? {
            fromNodeKey: n.handoff.fromNodeKey,
            fromNodeName: n.handoff.fromNodeName,
            by: n.handoff.by ? toUserRef(n.handoff.by) : null,
            at: n.handoff.at,
            commentId: n.handoff.commentId,
            comment: n.handoff.comment,
          }
        : null,
    },
    outcomes: (v.outcomes ?? []).map((o) => ({
      key: o.key,
      name: o.name,
      toNode: o.toNode,
      requiredOutputs: o.requiredOutputs,
      // 필수 아닌 선택 출력의 항목 — 내지 않아도 되지만 내면 항목 밖 값은 거절되므로 AI 가 고를 수 있게 넘긴다(WP-2181)
      choiceOutputs: o.choiceOutputs ?? [],
      requireComment: o.requireComment,
      assignTo: o.assignTo,
      candidates: (o.candidateAssignees ?? []).map(toUserRef),
      assigneeRequired: o.assigneeRequired,
    })),
    path: (v.path ?? []).map((p) => ({
      key: p.key,
      name: p.name,
      outcome: p.outcome,
      outcomeName: p.outcomeName,
      actor: p.actor ? toUserRef(p.actor) : null,
      enteredAt: p.enteredAt,
      leftAt: p.leftAt,
    })),
    remaining: v.remainingNodeKeys ?? [],
    context: v.context ?? {},
  };
}

/**
 * 서버 담당 지정 요약 → 모델용. 사람은 {username, name, active} 로만 싣는다(숫자 id 는 뺀다 — no-user-ids, #833).
 */
export function toAssignmentsView(a: WorkflowAssignmentsRow) {
  const entry = (e: WorkflowAssignmentEntryRow) => ({
    key: e.key,
    name: e.name ?? undefined,
    users: e.users.map((u) => ({ username: u.username, name: u.name, active: u.active })),
    unused: e.unused,
  });
  return { roles: a.roles.map(entry), nodes: a.nodes.map(entry), warnings: a.warnings };
}

/** 서버가 context 에 남기는 질문·답 기록의 예약 키(WorkflowRunService.QA_KEY). */
const QA_KEY = '_qa';
/** 질문·답 기록에서 숫자 사용자 id 를 담는 칸(서버 withQa 의 askedBy·answeredBy). */
const QA_USER_KEYS = ['askedBy', 'answeredBy'] as const;
/** 질문·답 기록에서 멘션 토큰 `<@id>` 이 들 수 있는 본문 칸(댓글 본문 그대로). */
const QA_TEXT_KEYS = ['question', 'answer'] as const;
/** 본문의 멘션 토큰 `<@123>` — 풀 id 를 모을 때 쓴다(바꾸기는 resolveMentionTokens 가 한다). */
const MENTION_ID = /<@(\d+)>/g;

/** 숫자(또는 숫자 문자열) 사용자 id 만 읽는다 — 그 밖의 값은 풀 수 없다. */
function userIdOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return undefined;
}

/**
 * context._qa 의 숫자 사용자 id 를 사람으로 푼다(no-user-ids, #833). 서버 withQa 는 askedBy·answeredBy 에 숫자 id 를 넣고
 * question·answer 에는 댓글 본문(멘션 토큰 `<@id>` 포함)을 그대로 둔다 — 그대로 내보내면 모델이 숫자 id 를 보게 된다.
 * - 나오는 id 를 모두 모아 한 호출 안에서 id 마다 한 번만 getMember 로 찾는다(같은 사람이 여러 번 묻고 답해도 조회는 한 번).
 * - askedBy·answeredBy 는 {username, name} 으로 바꾸고, 못 찾은 id(탈퇴·조회 실패)는 숫자를 흘리지 않도록 칸을 뺀다.
 * - 본문 토큰은 resolveMentionTokens 로 `@이름(username)` 으로 바꾸고, 못 찾은 것은 「@(알 수 없는 사용자)」로 둔다.
 * _qa 가 없거나 비었으면 조회 없이 그대로 돌려준다.
 */
async function resolveQaUsers(
  context: Record<string, unknown>,
  client: Pick<MemberToolClient, 'getMember'>,
): Promise<Record<string, unknown>> {
  const qa = context[QA_KEY];
  if (!Array.isArray(qa) || qa.length === 0) return context;
  const isRecord = (e: unknown): e is Record<string, unknown> => !!e && typeof e === 'object';
  // 1) 풀어야 할 id 모으기 — 칸의 id 와 본문 토큰의 id 를 한 번에 훑는다.
  const ids = new Set<number>();
  for (const e of qa) {
    if (!isRecord(e)) continue;
    for (const k of QA_USER_KEYS) {
      const id = userIdOf(e[k]);
      if (id !== undefined) ids.add(id);
    }
    for (const k of QA_TEXT_KEYS) {
      const text = e[k];
      if (typeof text === 'string') for (const m of text.matchAll(MENTION_ID)) ids.add(Number(m[1]));
    }
  }
  // 2) id 마다 한 번 조회 — 실패(404 등)는 「못 찾음」으로 두고 응답 전체를 실패시키지 않는다.
  const people = new Map<number, UserRef>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const m = await client.getMember(id);
        if (m?.username) people.set(id, userRef(m.username, m.name ?? undefined));
      } catch {
        // 못 찾은 사람은 아래에서 칸을 빼거나 「알 수 없는 사용자」로 바꾼다.
      }
    }),
  );
  const mentions = [...people].map(([id, p]) => ({ id, ...p }));
  // 3) 기록마다 사본을 만들어 바꾼다(서버 응답 객체는 건드리지 않는다).
  const resolved = qa.map((e) => {
    if (!isRecord(e)) return e;
    const copy: Record<string, unknown> = { ...e };
    for (const k of QA_USER_KEYS) {
      if (!(k in copy)) continue;
      const id = userIdOf(copy[k]);
      const person = id === undefined ? undefined : people.get(id);
      if (person) copy[k] = person;
      else delete copy[k];
    }
    for (const k of QA_TEXT_KEYS) {
      const text = copy[k];
      if (typeof text === 'string') copy[k] = resolveMentionTokens(text, mentions);
    }
    return copy;
  });
  return { ...context, [QA_KEY]: resolved };
}

/**
 * 글 한 덩이의 멘션 토큰 `<@id>` 를 `@이름(username)` 으로 푼다 — id 마다 getMember 로 한 번 찾고, 못 찾은 것은 「@(알 수 없는 사용자)」(resolveMentionTokens).
 * 토큰이 없으면 조회 없이 그대로 돌려준다. 조회 실패는 응답 전체를 실패시키지 않는다.
 * known 은 서버가 같이 준 mentions(구성원으로 걸러진 것) — 거기 있는 id 는 getMember 를 부르지 않고, 빠진 id 만 조회한다(WP-2266 리뷰 후속).
 */
async function resolveMentionsIn(
  text: string,
  client: Pick<MemberToolClient, 'getMember'>,
  known: { id: number; name?: string; username?: string }[] = [],
): Promise<string> {
  const ids = [...new Set([...text.matchAll(MENTION_ID)].map((m) => Number(m[1])))];
  if (ids.length === 0) return text;
  // 서버가 구성원으로 걸러 실어 준 mentions(known)에 있는 id 는 다시 묻지 않는다 — 빠진 id 만 getMember 로 찾는다.
  const mentions: { id: number; username?: string; name?: string }[] = [...known];
  const knownIds = new Set(known.map((k) => k.id));
  await Promise.all(
    ids.filter((id) => !knownIds.has(id)).map(async (id) => {
      try {
        const m = await client.getMember(id);
        if (m?.username) mentions.push({ id, ...userRef(m.username, m.name ?? undefined) });
      } catch {
        // 못 찾은 사람은 resolveMentionTokens 가 「알 수 없는 사용자」로 바꾼다.
      }
    }),
  );
  return resolveMentionTokens(text, mentions);
}

/** 응답 문자열 — get·start·move 가 같은 모양을 쓴다. context._qa 의 사람 id 는 이름으로 푼 뒤 싣는다. */
async function viewJson(v: IssueWorkflowViewRow, client: Pick<MemberToolClient, 'getMember'>): Promise<string> {
  // 실행이 없으면(runId null) 시작 안내만 있고 context 가 없다.
  if (v.runId == null) return JSON.stringify(toIssueWorkflowView(v));
  const view = toIssueWorkflowView(v);
  // handoff 의견 본문의 멘션 토큰 <@id> 도 숫자 id 가 새지 않게 이름으로 푼다(WP-2266).
  const currentNode = view.currentNode?.handoff
    ? { ...view.currentNode, handoff: { ...view.currentNode.handoff, comment: await resolveMentionsIn(view.currentNode.handoff.comment, client, v.currentNode?.handoff?.mentions) } }
    : view.currentNode;
  return JSON.stringify({ ...view, currentNode, context: await resolveQaUsers(v.context ?? {}, client) });
}

/** 오류 안내에 붙일 이름 목록. */
const namesOf = (rows: WorkflowSummaryRow[]) => (rows.length ? rows.map((w) => w.name).join(', ') : '없음');

/** 이름이 대소문자만 다른 워크플로우가 여럿일 때의 거절 문장 — 시작·조회(pickWorkflow)와 저장(update_workflow)이 같이 쓴다. */
const ambiguousNameError = (rows: WorkflowSummaryRow[], name: string) =>
  new Error(`이름이 대소문자만 다른 워크플로우가 여럿입니다: ${name} (있는 것: ${namesOf(rows)}) — 정확한 이름을 주세요.`);

/** update_workflow 가 이름을 못 찾았는데 새로 만들면 안 될 때의 거절 문장(이름 바꾸기·본 초안 고치기·실행 옮기기). */
const notFoundNameError = (rows: WorkflowSummaryRow[], name: string) =>
  new Error(`이름 ${name} 의 워크플로우가 없습니다 — get_workflow 로 이름을 확인하세요 (있는 것: ${namesOf(rows)})`);

/**
 * 이름으로 워크플로우 찾기 — 정확히 같은 것 → 없으면 대소문자 무시로 딱 하나. 대소문자만 다른 것이 여럿이면 'ambiguous',
 * 없으면 null. update_workflow 는 null 일 때만 새로 만든다(모호한데 만들면 비슷한 이름이 하나 더 생긴다).
 */
function findWorkflowByName(rows: WorkflowSummaryRow[], name: string): WorkflowSummaryRow | 'ambiguous' | null {
  const exact = rows.find((w) => w.name === name);
  if (exact) return exact;
  const folded = rows.filter((w) => w.name.toLowerCase() === name.toLowerCase());
  if (folded.length === 1) return folded[0];
  return folded.length > 1 ? 'ambiguous' : null;
}

/**
 * YAML 문제 → 한 줄씩 `줄:열 [SEVERITY CODE] 메시지`(노드가 있으면 ` (노드 key)`). 모델이 고칠 자리를 줄 번호로 바로 찾게 한다.
 */
export function formatProblems(problems: WorkflowProblemRow[]): string[] {
  return problems.map(
    (p) => `${p.line}:${p.column} [${p.severity} ${p.code}] ${p.message}${p.nodeKey ? ` (노드 ${p.nodeKey})` : ''}`,
  );
}

/** 오류(ERROR)가 하나라도 있는지 — 경고(WARNING)만 있으면 게시할 수 있다. */
const hasError = (problems: WorkflowProblemRow[]) => problems.some((p) => p.severity === 'ERROR');

/** 던져진 오류의 이유 문장 — axios 오류는 message 가 상태 코드뿐이라 서버가 준 본문을 요약하고, 그 밖의 오류는 message 를 쓴다. */
function errorReason(e: unknown): string {
  const resp = (e as { response?: { status: number; data: unknown } }).response;
  return resp ? describeApiError(resp.status, resp.data) : e instanceof Error ? e.message : String(e);
}

/**
 * 게시 거절 중 422 WORKFLOW_INVALID 는 본문 problems 를 줄로 펴서 오류 문장 뒤에 붙여 다시 던진다 — 기본 요약(describeApiError)은
 * errors 칸만 보여 문제 목록이 사라지기 때문이다. 다른 오류(403 권한 등)는 그대로 던진다.
 */
function rethrowPublishError(e: unknown): never {
  const r = (e as { response?: { status?: number; data?: { errors?: { code?: string }; problems?: WorkflowProblemRow[] } } }).response;
  if (r?.status === 422 && r.data?.errors?.code === 'WORKFLOW_INVALID' && r.data.problems?.length) {
    throw new Error([describeApiError(r.status, r.data), ...formatProblems(r.data.problems)].join('\n'));
  }
  throw e;
}

/**
 * 시작할 워크플로우 고르기. 이름이 있으면 정확히 같은 것 → 없으면 대소문자 무시로 딱 하나 → 없으면 있는 이름과 함께 거절.
 * 이름이 없으면 켜졌고 게시 버전이 있고 수동 시작 트리거가 있는 것이 하나일 때만 그것을 쓴다 — 여럿을 아무거나 고르면 엉뚱한 절차가 돈다.
 * 켜짐·게시 여부는 이름으로 고를 때 보지 않는다 — 서버가 DISABLED·NOT_PUBLISHED 로 사유를 알려 준다.
 */
export function pickWorkflow(rows: WorkflowSummaryRow[], name: string | null | undefined): WorkflowSummaryRow {
  if (name) {
    const found = findWorkflowByName(rows, name);
    // 대소문자만 다른 여럿이면 「없음」이 아니라 정확한 이름을 달라고 알린다 — 있는 이름을 없다고 하면 모델이 새로 만들려 든다.
    if (found === 'ambiguous') throw ambiguousNameError(rows, name);
    if (found) return found;
    throw new Error(`워크플로우를 찾을 수 없습니다: ${name} (있는 것: ${namesOf(rows)})`);
  }
  // 수동 시작 트리거가 없는 정의는 사람이 고르는 시작으로 시작할 수 없다(서버 422, WP-2182) — 세지 않는다. 옛 서버(칸 없음)는 지금처럼 센다.
  const published = rows.filter((w) => w.enabled && w.activeVersionNo != null);
  const ready = published.filter((w) => w.manualStart !== false);
  if (ready.length === 1) return ready[0];
  if (ready.length > 1) throw new Error(`워크플로우가 여럿입니다 — workflowName 을 주세요 (있는 것: ${ready.map((w) => w.name).join(', ')})`);
  // 켜진 게시본은 있는데 모두 수동 시작이 없으면 「없음」이 아니라 그 이유를 말한다 — 트리거로만 시작하는 정의라 직접 시작할 수 없다.
  if (published.length > 0) throw new Error('수동 시작 트리거가 있는 켜진 워크플로우가 없습니다.');
  throw new Error('켜진(게시된) 워크플로우가 없습니다.');
}

/**
 * update_workflow 의 저장 — 있으면 초안을 덮어 저장하고(오류가 있어도 저장된다), 없으면 새로 만든다.
 * 본 초안 시각(expected)은 준 때만 넘겨 그사이 바뀌었으면 서버 409 WORKFLOW_DRAFT_CONFLICT 를 그대로 던진다(잡지 않는다).
 */
async function saveOrCreate(
  client: WorkflowToolClient,
  found: WorkflowSummaryRow | null,
  projectKey: string,
  name: string,
  yaml: string,
  expected: string | undefined,
  renames?: AssignmentRenameBody[],
): Promise<{ id: number; created: boolean; problems: WorkflowProblemRow[]; draftUpdatedAt: string }> {
  if (found) {
    const saved = renames?.length
      ? await client.saveWorkflowDraft(found.id, yaml, expected, renames)
      : await client.saveWorkflowDraft(found.id, yaml, expected);
    return { id: found.id, created: false, problems: saved.problems ?? [], draftUpdatedAt: saved.draftUpdatedAt };
  }
  const created = await client.createWorkflow(projectKey, name, yaml);
  return { id: created.id, created: true, problems: created.draftProblems ?? [], draftUpdatedAt: created.draftUpdatedAt };
}

/** 프로젝트 멤버·호출자 조회를 한 번만 하도록 약속(Promise)을 메모한 resolver 클라이언트 — 지정이 여럿이어도 읽기는 한 번이다. */
function memoizedResolver(client: AssigneeResolverClient): AssigneeResolverClient {
  const members = new Map<string, ReturnType<AssigneeResolverClient['getProjectMembers']>>();
  let me: ReturnType<AssigneeResolverClient['getMe']> | undefined;
  return {
    getProjectMembers: (projectKey) => {
      let p = members.get(projectKey);
      if (!p) members.set(projectKey, (p = client.getProjectMembers(projectKey)));
      return p;
    },
    getMe: () => (me ??= client.getMe()),
  };
}

/** ISO 시각을 「초까지 + 시간대」와 「소수 초(끝 0 뺌)」로 나눈다 — 소수 자릿수를 Date.parse 의 밀리초 한계 없이 비교하려고. */
const ISO_FRACTION = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * 두 초안 시각이 같은 순간인지 — 소수 초의 끝 0 표기(`.000Z`·`Z`, `.123Z`·`.123000Z`)만 다르면 같다고 본다(WP-2232).
 * 소수 초는 글자로 비교해 마이크로초 차이도 다르다고 본다 — Date.parse 는 밀리초까지만 읽어 `.123456Z` 와 `.123Z` 를 같다고 하기 때문(PR 리뷰 후속).
 * 모양을 못 읽으면 문자열이 같을 때만 같다 — 모르는 표기를 같다고 보아 남의 저장을 덮는 쪽보다 다시 읽게 하는 쪽이 안전하다.
 */
function sameInstant(a: string, b: string): boolean {
  if (a === b) return true;
  const x = ISO_FRACTION.exec(a);
  const y = ISO_FRACTION.exec(b);
  if (!x || !y) return false;
  const fracX = (x[2] ?? '').replace(/0+$/, '');
  const fracY = (y[2] ?? '').replace(/0+$/, '');
  const secX = Date.parse(x[1] + x[3]);
  return Number.isFinite(secX) && secX === Date.parse(y[1] + y[3]) && fracX === fracY;
}

/**
 * 저장이 기존 초안의 노드를 절반 이하로 줄이면 거절한다(WP-2232) — 노드 하나만 고치려고 조각을 yaml 로 보내면 나머지가 지워진다.
 * edits 도 `nodes` 를 통째로 set 하면 같은 사고가 나므로 같은 검사를 건다(PR 리뷰 후속) — via 는 문구 앞에 붙일 원인(「edits 로 」).
 * 기존 초안이 파싱되고 nodes 가 맵이며 노드가 2개 이상일 때만 비교한다. 새 yaml 이 파싱되지 않으면 검사하지 않는다. 파싱되는데 nodes 맵이 없으면(조각) 0개로 본다 —
 * `develop:\n  type: …` 처럼 nodes 없이 노드 하나만 보낸 경우가 바로 막으려는 사고라서다(내가 정함).
 */
function assertNoShrink(oldYaml: string, newYaml: string, via = ''): void {
  // edits 로 부른 쪽에 「edits 를 쓰라」고 하면 같은 일을 되풀이한다 — 의도를 묻는 중립 문구만 둔다(2차 리뷰).
  const hint = via ? '의도했다면' : '일부만 고치려면 edits, 정말 줄이려면';
  const before = countWorkflowNodes(oldYaml);
  if (before == null || before < 2) return;
  const counted = countWorkflowNodes(newYaml);
  // 문법 오류가 남은 yaml 은 노드를 셀 수 없을 뿐 줄어든 것이 아니다 — 검사하지 않고 저장해 서버 문제 줄로 알린다(/code-review 후속).
  if (counted === undefined) return;
  const after = counted ?? 0;
  if (after * 2 <= before) {
    throw new Error(
      `${via}노드 ${before}개 → ${after}개 — ${hint} confirmShrink: true. 저장하지 않았습니다`,
    );
  }
}

/** 정의를 읽고 쓰는 도구가 같은 라벨 시작 조건 문법을 안내한다. */
const START_LABEL_HELP = 'Start issueLabel = existing project label.';

/** 워크플로우 도구 — 이슈 실행 3종(issue 앱)과 정의 3종(project 앱). */
export function buildWorkflowTools(
  client: WorkflowToolClient & AssigneeResolverClient & Pick<MemberToolClient, 'getMember' | 'searchMembers'>,
  { allowUploadLink = true }: FileToolOptions = {},
): SharedTool[] {
  // WP-2228: 큰 YAML 은 upload_file 로 올린 fileId 로 넘긴다. 링크를 쓸 수 없는 판(AI Chat)은 content 로 만든 fileId 라고 안내한다.
  const fileIdHelp = allowUploadLink ? ' Large YAML: fileId of a staged link upload.' : ' Large YAML: fileId of a staged text file.';
  return [
    {
      name: 'get_issue_workflow',
      app: 'issue',
      kind: 'read',
      description:
        "Issue's workflow run: current node (instructions, assignees: empty until role assigned, handoff: prior move's comment), outcomes (key for move_issue_workflow, name; required outputs, comment, assignee candidates), " +
        'path, remaining, revision, limitWait. instructions:false omits node instructions (status checks).',
      inputSchema: issueWorkflowInput,
      async handler(args) {
        const { issueKey, instructions } = issueWorkflowInput.parse(args);
        const view = await client.getIssueWorkflow(issueKey);
        // WP-3058: false 면 currentNode 를 얕은 복사해 instructions 키를 지운다(원본 view 는 건드리지 않는다). 실행 없음(currentNode null)은 그대로.
        if (instructions === false && view.currentNode) {
          const { instructions: _omitted, ...node } = view.currentNode;
          return viewJson({ ...view, currentNode: node } as IssueWorkflowViewRow, client);
        }
        return viewJson(view, client);
      },
    },
    {
      name: 'start_issue_workflow',
      app: 'issue',
      kind: 'write',
      // 같은 이슈에 다시 부르면 ALREADY_ACTIVE 로 거절된다 — 멱등이 아니다. 실행을 새로 만들 뿐 지우지 않아 destructive 도 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Starts an issue workflow. workflowName: omit if only one. Optional startNode (key), assignees (usernames); off-rule steps: manager only.',
      inputSchema: startIssueWorkflowInput,
      async handler(args) {
        const { issueKey, workflowName, startNode, assignees } = startIssueWorkflowInput.parse(args);
        const projectKey = parseIssueKey(issueKey).projectKey;
        const chosen = pickWorkflow(await client.listWorkflows(projectKey), workflowName);
        // 담당 username 을 id 로 먼저 푼다 — 못 찾으면 서버를 부르기 전에 던진다(move 와 같은 resolveAssigneeIds).
        const assigneeIds = assignees?.length ? await resolveAssigneeIds(client, projectKey, assignees) : undefined;
        // 빈 값 걸러 내기는 rest-client 가 한다 — 여기선 고른 값을 그대로 넘긴다.
        const opts = startNode || assigneeIds ? { ...(startNode && { startNode }), ...(assigneeIds && { assigneeIds }) } : undefined;
        return viewJson(await client.startIssueWorkflow(issueKey, chosen.id, opts), client);
      },
    },
    {
      name: 'move_issue_workflow',
      app: 'issue',
      kind: 'write',
      // idempotencyKey 로 같은 이동의 재시도는 서버가 저장한 응답을 그대로 돌려준다(WorkflowRunService findIdempotent) — 멱등이다.
      // 노드를 앞으로 보낼 뿐 값을 덮거나 지우지 않아 destructive 가 아니다.
      hints: { destructive: false, idempotent: true },
      // 결과(outcome) 출처 「from get_issue_workflow」는 남긴다 — 결과 이름을 지어내지 않게. 도구 정의 토큰 상한(tool-naming.test)을 지키려
      // 같은 출처를 다시 말하는 곳은 「from it」으로 줄였다(WP-2093 리뷰 후속).
      description:
        'Moves issue from fromNode by an outcome from get_issue_workflow. Give outputs (choice outputs must be one of their options), comment, assignees (usernames) if asked, ' +
        'expectedRevision, runId from it. WORKFLOW_STALE if changed. ' +
        "On ask, comment becomes an issue chat question (max 4000 chars after @username→<@id>) +fileIds, options (chips, best first); reply returns it via answered (read via get_issue_chat; never move answered yourself).",
      inputSchema: moveIssueWorkflowInput,
      async handler(args) {
        const { issueKey, fromNode, outcome, outputs, assignees, comment, expectedRevision, runId, fileIds, options } =
          moveIssueWorkflowInput.parse(args);
        // 의견의 @username 은 <@id> 멘션 토큰으로 바꿔 보낸다(report_agent_work 의 message 와 같은 linkMentions) — 결과 ask 의 의견은
        // 이슈 챗 질문이 되므로(WP-2093) 토큰이어야 @owner 멘션이 알림으로 간다. 일반 이동의 의견 댓글도 같은 토큰 표기를 쓴다.
        const linkedComment = comment != null && comment.trim() !== '' ? await linkMentions(client, comment) : undefined;
        // 서버는 바뀐 뒤 글자로 질문 상한을 잰다(토큰이 @username 보다 길 수 있다) — 같은 기준으로 먼저 재서, 422 대신 몇 자인지 알려 줄인 뒤
        // 다시 보내게 한다. 서버처럼 코드포인트로 센다.
        if (outcome === ASK_OUTCOME && linkedComment !== undefined) assertQuestionLength(linkedComment);
        // 첨부·선택지는 질문 글에 붙는다(WP-2147) — 붙일 글이 없으면 서버를 부르기 전에 고칠 곳을 알린다(질문 이동인지는 서버가 판정한다).
        if ((fileIds?.length || options) && linkedComment === undefined) {
          throw new Error('fileIds·options 는 질문 이동(ask)의 의견(질문 글)과 함께 보내야 합니다.');
        }
        // 담당을 모두 id 로 푼 뒤에 서버를 부른다(me 별칭·프로젝트 멤버 확인은 다른 이슈 도구와 같은 resolveAssigneeIds).
        // 일부만 풀린 채 이동하면 담당이 조용히 빠지므로, 못 찾으면 서버를 부르기 전에 던진다.
        const assigneeIds = assignees?.length ? await resolveAssigneeIds(client, parseIssueKey(issueKey).projectKey, assignees) : undefined;
        const body: MoveWorkflowBody = {
          fromNode,
          outcome,
          ...(outputs != null && { outputs }),
          ...(assigneeIds && { assigneeIds }),
          ...(linkedComment !== undefined && { comment: linkedComment }),
          expectedRevision,
          // 같은 노드·revision·결과의 재시도를 한 번의 이동으로 만든다(Global Constraints 규칙 그대로).
          idempotencyKey: `${issueKey}:${fromNode}:${expectedRevision}:${outcome}`,
          // 준 때만 싣는다 — 빠지면 서버가 지금 실행을 겨눈 것으로 본다(하위 호환).
          ...(runId != null && { runId }),
          ...(fileIds?.length && { fileIds }),
          ...(options && { options }),
        };
        return viewJson(await client.moveIssueWorkflow(issueKey, body), client);
      },
    },
    {
      name: 'recover_issue_workflow',
      app: 'issue',
      kind: 'write',
      // 같은 revision 의 재시도는 서버가 409 로 막는다(멱등 아님). CANCEL 은 진행 중 실행도 되돌릴 수 없게 끝내므로 destructive(WP-2408).
      hints: { destructive: true, idempotent: false },
      description:
        // WP-3084·WP-3098 리뷰 후속: 질문 노드로 가는 조치(MOVE_TO·ON_ERROR·RETRY)에서 comment 를 빼면 AI 가 422 만 받으므로 설명에 적는다(노출 상한 때문에 짧게).
        // 예외 둘 — 이미 그 질문 단계에서 미답 질문으로 멈췄거나 방문 상한에 걸리면 질문 글을 새로 올리지 않아 comment 가 선택이다.
        'SUSPENDED run: RETRY·ON_ERROR·CANCEL·MOVE_TO(toNode, admin); landing on a question node: comment required → chat question, ' +
        'unless pending there/visit limit. Running: CANCEL only (admin). Past irreversible node: confirmIrreversible. ' +
        'MIGRATE: to published version (admin; visited nodes must exist; dryRun=check).',
      inputSchema: recoverIssueWorkflowInput,
      async handler(args) {
        const { issueKey, action, toNode, comment, expectedRevision, confirmIrreversible, dryRun } = recoverIssueWorkflowInput.parse(args);
        // WP-2490: MIGRATE 는 전용 엔드포인트 — 이동용 칸(toNode·comment·confirmIrreversible)은 쓰지 않는다. 거절(422 이유 목록 등)은 던져 공유 오류 경로가 싣는다.
        if (action === 'MIGRATE') {
          const r = await client.migrateIssueWorkflow(issueKey, { expectedRevision, ...(dryRun != null && { dryRun }) });
          // 다른 조치와 같은 뷰 모양에 옮기기 결과 네 칸을 앞에 얹는다.
          const view = JSON.parse(await viewJson(r.workflow, client));
          return JSON.stringify({ fromVersionNo: r.fromVersionNo, toVersionNo: r.toVersionNo, dryRun: r.dryRun, migrated: r.migrated, ...view });
        }
        // 의견은 공백뿐이면 보내지 않는다(move 와 같은 규칙).
        const linkedComment = comment != null && comment.trim() !== '' ? await linkMentions(client, comment) : undefined;
        const body: RecoverWorkflowBody = {
          action,
          ...(toNode != null && { toNode }),
          ...(linkedComment !== undefined && { comment: linkedComment }),
          expectedRevision,
          ...(confirmIrreversible != null && { confirmIrreversible }),
        };
        return viewJson(await client.recoverIssueWorkflow(issueKey, body), client);
      },
    },
    {
      name: 'reassign_issue_workflow',
      app: 'issue',
      kind: 'write',
      // 성공하면 revision 이 올라 같은 요청을 다시 보내면 409(STALE)·422(UNCHANGED)다 — 재시도가 같은 결과가 아니라 idempotent 가 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Reassigns the current node to assignees (usernames, within candidates), keeping the node; needs manage permission. ' +
        'Give nodeKey, expectedRevision, runId from get_issue_workflow; WORKFLOW_STALE if changed.',
      inputSchema: reassignIssueWorkflowInput,
      async handler(args) {
        const { issueKey, nodeKey, expectedRevision, assignees, comment, runId } = reassignIssueWorkflowInput.parse(args);
        // runId 를 줬으면 지금 실행이 그 실행인지 먼저 본다(서버 본문에는 runId 칸이 없다) — 다르면 서버를 부르기 전에 알린다.
        if (runId != null) {
          const current = await client.getIssueWorkflow(issueKey);
          if (current.runId !== runId) {
            throw new Error(`WORKFLOW_STALE: 지금 실행은 ${current.runId ?? '없음'} 입니다(요청 runId ${runId}) — get_issue_workflow 로 다시 읽으세요.`);
          }
        }
        // 담당을 모두 id 로 푼 뒤에 서버를 부른다(move 와 같은 resolveAssigneeIds — 못 찾으면 던진다).
        const assigneeIds = await resolveAssigneeIds(client, parseIssueKey(issueKey).projectKey, assignees);
        const linkedComment = comment != null && comment.trim() !== '' ? await linkMentions(client, comment) : undefined;
        const body: ReassignWorkflowBody = {
          nodeKey,
          expectedRevision,
          assigneeIds,
          ...(linkedComment !== undefined && { comment: linkedComment }),
        };
        return viewJson(await client.reassignIssueWorkflow(issueKey, body), client);
      },
    },
    {
      name: 'list_my_workflow_turns',
      app: 'issue',
      kind: 'read',
      description:
        'Workflow nodes assigned to me now (my turn), oldest first. nodeType human_task or agent_task (AI nodes, even when not issue assignee); default agent_task for an AI caller, human_task for a person; projectKey narrows.',
      inputSchema: listMyWorkflowTurnsInput,
      async handler(args) {
        const { nodeType, projectKey } = listMyWorkflowTurnsInput.parse(args);
        const rows = await client.listMyWorkflowTurns({ ...(nodeType && { nodeType }), ...(projectKey && { projectKey }) });
        // 숫자 id(issueId·projectId·workflowId)와 사람의 숫자 id 는 싣지 않는다 — 키·이름만(no-user-ids, #833).
        return JSON.stringify({
          items: rows.map((r) => ({
            runId: r.runId,
            issueKey: r.issueKey,
            title: r.title,
            projectKey: r.projectKey,
            workflowName: r.workflowName,
            versionNo: r.versionNo,
            nodeKey: r.nodeKey,
            nodeName: r.nodeName,
            enteredAt: r.enteredAt,
            handedBy: r.handedBy ? toUserRef(r.handedBy) : null,
            question: r.question,
            asking: r.asking,
          })),
        });
      },
    },
    {
      name: 'get_workflow',
      app: 'project',
      kind: 'read',
      description:
        'Project workflows (rows flag start triggers); name: draft YAML, problems, published YAML if different, assignments+warnings. ' +
        'YAML `name` optional, ignored; triggers: no key = defaults, [] = never starts; `on: schedule` = KST daily/weekly creates an issue then starts. ' +
        "outline: true = line ranges per section/node; path 'nodes.x[.field]' = that block only (with name). " + START_LABEL_HELP,
      inputSchema: getWorkflowInput,
      async handler(args) {
        const { projectKey, name, outline, path } = getWorkflowInput.parse(args);
        const rows = await client.listWorkflows(projectKey);
        if (!name) {
          return JSON.stringify({
            // manualStart·assignedStart — 게시본에 수동 시작·담당 지정 트리거가 있는지(옛 서버는 칸이 없어 생략된다)
            workflows: rows.map((w) => ({
              name: w.name, enabled: w.enabled, activeVersionNo: w.activeVersionNo, draftChanged: w.draftChanged,
              manualStart: w.manualStart, assignedStart: w.assignedStart,
            })),
          });
        }
        const summary = pickWorkflow(rows, name);
        const d = await client.getWorkflow(summary.id);
        // 부분 읽기(WP-2232) — 초안 전체·게시본 대신 줄 범위(outline) 또는 블록 원문(path)과, edits 에 되보낼 draftUpdatedAt 만 싣는다.
        // 파싱 실패·없는 path 오류(형제 key 목록 포함)는 모듈이 던진 그대로 둔다.
        if (outline === true) {
          const lines = outlineWorkflow(d.draftYaml).map((e) => `${e.path} ${e.startLine}–${e.endLine}`);
          return JSON.stringify({ name: d.name, draftUpdatedAt: d.draftUpdatedAt, outline: lines });
        }
        if (path != null) {
          return JSON.stringify({ name: d.name, draftUpdatedAt: d.draftUpdatedAt, ...readWorkflowPath(d.draftYaml, path) });
        }
        const active = d.activeVersion;
        // 게시본은 상세의 activeVersion.no 로 읽어 상세 draftYaml 과 다를 때만 싣는다 — 목록 값(activeVersionNo·draftChanged)은
        // 그사이 게시·초안 저장으로 낡을 수 있어 쓰지 않는다. 번호가 상세에 있어 두 호출은 차례로 한다.
        const versionYaml = active != null ? await client.getWorkflowVersionYaml(summary.id, active.no) : undefined;
        const publishedYaml = versionYaml !== d.draftYaml ? versionYaml : undefined;
        return JSON.stringify({
          name: d.name,
          enabled: d.enabled,
          activeVersionNo: active?.no ?? null,
          publishedAt: active?.createdAt ?? null,
          publishedBy: active?.createdBy ? toUserRef(active.createdBy) : null,
          draftYaml: d.draftYaml,
          // update_workflow 의 expectedDraftUpdatedAt 으로 되보낼 값 — 그사이 남이 바꾼 초안을 덮지 않게.
          draftUpdatedAt: d.draftUpdatedAt,
          draftProblems: formatProblems(d.draftProblems ?? []),
          ...(d.assignments && { assignments: toAssignmentsView(d.assignments) }),
          ...(publishedYaml !== undefined && { publishedYaml }),
        });
      },
    },
    {
      name: 'validate_workflow',
      app: 'project',
      kind: 'read',
      description: 'Checks unsaved workflow YAML; ok=false on ERROR. Pass name if saved, else checked as new. ' + START_LABEL_HELP + fileIdHelp,
      inputSchema: validateWorkflowInput,
      async handler(args) {
        const input = validateWorkflowInput.parse(args);
        const { projectKey, name } = input;
        // 기존 워크플로우면 id 를 함께 보내 게시본이 가리킨 라벨 ID 로 판정하게 한다 — 웹 저장·게시와 같은 결과(WP-2186).
        // 명시한 name 인자로만 찾는다(도구 설명과 같다) — YAML 의 name 으로는 찾지 않는다(WP-2186 리뷰 후속).
        // update_workflow 와 같은 이름 찾기를 쓰고, 이름이 없거나 못 찾거나 모호하면 프로젝트만 보낸다(새 워크플로우 검사 — 게시한 라벨 ID 를 쓰지 않는다).
        const found = name ? findWorkflowByName(await client.listWorkflows(projectKey), name) : null;
        // update_workflow 와 같은 순서 — 이름 검사 뒤에 파일을 읽는다(WP-2228 리뷰): 이름 조회가 실패하면 큰 파일을 읽어 오지 않는다.
        const yaml = await resolveYaml(client, input);
        const { problems } =
          found && found !== 'ambiguous'
            ? await client.validateWorkflow(projectKey, yaml, found.id)
            : await client.validateWorkflow(projectKey, yaml);
        return JSON.stringify({ ok: !hasError(problems), problems: formatProblems(problems) });
      },
    },
    {
      name: 'update_workflow',
      app: 'project',
      kind: 'write',
      // 같은 YAML 을 다시 저장하면 결과가 같지만 publish 는 부를 때마다 새 버전을 만든다 — 멱등이 아니다.
      // 초안을 덮어쓰지만 게시본·지난 버전은 남아 되돌릴 수 있어 destructive 는 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Saves workflow draft by name. yaml or fileId = whole replace (partial yaml deletes the rest); for part use edits:\n' +
        '- set path yaml: replace key, or add (after: sibling)\n' +
        '- remove path\n' +
        '- replace oldString newString: 1 match unless replaceAll; path narrows\n' +
        'edits need expectedDraftUpdatedAt (from get_workflow). Halving nodes needs confirmShrink. ' +
        'Unknown name creates it (yaml/fileId only). newName renames only (alone; name = current). publish: true publishes unless errors. ' +
        'Assignee: no role = any member; role = its users (none active = blocked); assign: direct = per-node users. Outside YAML: assignments [{kind ROLE|NODE, key, usernames}] replace ([] clears); renames [{kind, from, to}] move them on key rename. ' +
        'migrateRuns {dryRun, fromVersionNo?}: moves old runs to published (alone: no save; with edits/yaml/fileId needs publish: true). ' + START_LABEL_HELP + fileIdHelp,
      inputSchema: updateWorkflowInput,
      async handler(args) {
        const input = updateWorkflowInput.parse(args);
        const { projectKey, name, newName, edits, confirmShrink, publish, expectedDraftUpdatedAt, assignments, renames, migrateRuns } = input;
        // WP-2490: 옮기기 본문은 한 번만 만든다(migrateRuns 를 쓰는 갈래에서만 쓴다).
        const migrateBody = migrateRuns ? toMigrateBody(migrateRuns) : undefined;
        const rows = await client.listWorkflows(projectKey);
        const found = findWorkflowByName(rows, name);
        if (found === 'ambiguous') throw ambiguousNameError(rows, name);
        // WP-3326: 이름만 바꾸는 갈래 — 없는 이름이면 만들지 않는다. 겹치는 이름 등 서버 거절은 그대로 던진다.
        if (newName != null) {
          if (found === null) throw notFoundNameError(rows, name);
          const renamed = await client.renameWorkflow(found.id, newName);
          return JSON.stringify({ renamed: true, name: renamed.name, previousName: found.name });
        }
        // 본 초안 시각을 줬다는 것은 있는 초안을 고친다는 뜻이다 — 이름을 못 찾았는데 새로 만들면 오타 난 이름으로 워크플로우가 하나 더 생긴다.
        // edits 는 스키마가 expectedDraftUpdatedAt 을 요구하므로 여기서 「이미 있는 이름」도 함께 보장된다.
        if (found === null && expectedDraftUpdatedAt != null) {
          throw notFoundNameError(rows, name);
        }
        // WP-2490: yaml·fileId·edits 없이 migrateRuns 만 — 저장 없이 있는 워크플로우의 옛 버전 실행만 옮긴다(이름이 없으면 새로 만들지 않고 거절).
        if (edits == null && input.yaml == null && input.fileId == null) {
          if (found === null) throw notFoundNameError(rows, name);
          return JSON.stringify({ migrateRuns: await client.migrateWorkflowRuns(found.id, migrateBody!) });
        }
        // 담당 username 은 저장 전에 모두 id 로 푼다 — 못 찾으면 초안도 저장하기 전에 던져 일부만 반영된 상태를 막는다(me 별칭·멤버 확인은 move 와 같은 resolveAssigneeIds).
        // 같은 프로젝트의 멤버·호출자 조회는 지정 개수와 무관하게 한 번만 하도록 읽기를 메모한다.
        const resolver = memoizedResolver(client);
        const resolved = await Promise.all(
          (assignments ?? []).map(async (a) => ({
            kind: a.kind,
            key: a.key,
            userIds: a.usernames.length ? await resolveAssigneeIds(resolver, projectKey, a.usernames) : [],
          })),
        );
        let saved: { id: number; created: boolean; problems: WorkflowProblemRow[]; draftUpdatedAt: string };
        let changed: WorkflowEditChange[] | undefined;
        // 저장한 최종 YAML — 담당 지정 뒤 다시 검사할 때 쓴다.
        let finalYaml: string;
        if (edits != null && found) {
          // 부분 수정(WP-2232) — 지금 초안을 읽어, 본 시각과 같을 때만 그 위에 edits 를 끼운다(다르면 엉뚱한 자리를 고치므로 서버까지 가지 않는다).
          const d = await client.getWorkflow(found.id);
          if (!sameInstant(d.draftUpdatedAt, expectedDraftUpdatedAt!)) {
            throw new Error(
              `그사이 초안이 바뀌었습니다(지금 ${d.draftUpdatedAt}) — get_workflow 로 다시 읽으세요 — 아무것도 저장하지 않았습니다`,
            );
          }
          // 하나라도 실패하면 `failedEdit <i>: … — 아무것도 저장하지 않았습니다` 를 그대로 던진다(원자성).
          const applied = applyWorkflowEdits(d.draftYaml, edits);
          changed = applied.changed;
          // nodes 를 통째로 set 하는 edits 도 노드를 한 번에 지울 수 있다 — yaml 과 같은 급감 검사(PR 리뷰 후속).
          if (confirmShrink !== true) assertNoShrink(d.draftYaml, applied.yaml, 'edits 로 ');
          // 서버 409 검사에는 호출자가 본 시각을 그대로 넘긴다 — 방금 읽은 서버 시각을 넘기면 읽은 뒤~저장 사이의 남의 저장을 서버가 못 잡는다(PR 리뷰 후속).
          // 서버는 Instant 로 받아 밀리초로 비교하므로 `.000Z` 같은 표기 차이로 거절되지 않는다.
          finalYaml = applied.yaml;
          saved = await saveOrCreate(client, found, projectKey, name, finalYaml, expectedDraftUpdatedAt!, renames ?? undefined);
        } else {
          // fileId 갈래는 이름 검사·담당 username 풀기를 모두 통과한 뒤에 읽는다 — 틀린 이름·username 에 큰 파일을 읽어 오지 않게(WP-2228).
          finalYaml = await resolveYaml(client, input);
          // 기존 워크플로우를 yaml·fileId 로 덮을 때만 노드 급감을 검사한다 — 새로 만들 때·confirmShrink:true 면 하지 않는다.
          if (found && confirmShrink !== true) assertNoShrink((await client.getWorkflow(found.id)).draftYaml, finalYaml);
          saved = await saveOrCreate(client, found, projectKey, name, finalYaml, expectedDraftUpdatedAt ?? undefined, renames ?? undefined);
        }
        const { id, created, draftUpdatedAt } = saved;
        let { problems } = saved;
        // 담당 지정은 게시와 무관하게 키마다 PUT 한다(멱등). 마지막 응답이 모든 변경이 반영된 새 요약이다.
        let assignmentsView: WorkflowAssignmentsRow | undefined;
        // 중간에 실패하면 이미 저장된 것(초안·앞선 지정)을 알린다 — 그냥 던지면 호출자가 아무것도 저장되지 않은 줄 알고 되풀이한다(PUT 은 멱등이라 다시 불러도 안전).
        const doneKeys: string[] = [];
        for (const r of resolved) {
          try {
            assignmentsView = await client.updateWorkflowAssignments(id, r);
            doneKeys.push(`${r.kind}/${r.key}`);
          } catch (e) {
            // axios 오류는 message 가 상태 코드뿐이라 서버가 준 이유를 싣는다.
            const reason = errorReason(e);
            throw new Error(
              `담당 지정 ${r.kind}/${r.key} 저장 실패: ${reason} — 이미 저장됨: 초안${doneKeys.length ? `, 지정 ${doneKeys.join(', ')}` : ''}. 같은 호출을 다시 보내도 됩니다(지정은 덮어쓰기).`,
            );
          }
        }
        // 위 problems 는 지정 PUT 전에 검사한 것이라 방금 지정한 키의 ASSIGNMENT_MISSING 이 남아 보인다 — 지정을 바꿨으면 지금 표로 다시 검사한다.
        if (resolved.length > 0) problems = (await client.validateWorkflow(projectKey, finalYaml, id)).problems;
        // draftUpdatedAt 은 다음 edits 의 expectedDraftUpdatedAt 으로 되보낼 값, changed 는 edits 일 때만(바뀐 줄과 앞뒤 문맥).
        const base = {
          saved: true,
          created,
          draftUpdatedAt,
          ...(changed && { changed }),
          ...(assignmentsView && { assignments: toAssignmentsView(assignmentsView) }),
        };
        const lines = formatProblems(problems);
        // 저장만(게시 없음) — migrateRuns 는 입력 검사가 publish:true 와 함께일 때만 허용하므로 여기엔 오지 않는다.
        if (!publish) return JSON.stringify({ ...base, problems: lines });
        // 오류가 있으면 서버가 어차피 422 로 거절한다 — 부르지 않고 이유와 문제 줄만 돌려준다.
        if (hasError(problems)) {
          // migrateRuns 를 줬다면 게시가 안 됐으니 옮기지도 않았다고 알린다(고친 뒤 다시 부르게).
          return JSON.stringify({
            ...base,
            published: false,
            reason: '오류가 있어 게시하지 않았습니다.',
            ...(migrateRuns && { migrateRunsSkipped: '오류가 있어 게시하지 않았으므로 옮기지 않았습니다.' }),
            problems: lines,
          });
        }
        // 방금 저장한 초안 시각을 넘겨, 그사이 다른 사람이 초안을 바꿨으면 서버가 409 로 거절하게 한다(남의 초안이 게시되는 것을 막음).
        const result = await client.publishWorkflow(id, draftUpdatedAt).catch(rethrowPublishError);
        const publishedPart = { published: true, versionNo: result.versionNo, runningRunsOnOlderVersions: result.runningRunsOnOlderVersions };
        if (!migrateRuns) return JSON.stringify({ ...base, ...publishedPart, problems: lines });
        // 게시 뒤에 옮긴다(옮길 대상은 방금 게시한 버전). 옮기기만 실패하면 게시는 이미 됐다고 알려 같은 게시를 되풀이하지 않게 한다.
        let migrated: WorkflowRunsMigrateResult;
        try {
          migrated = await client.migrateWorkflowRuns(id, migrateBody!);
        } catch (e) {
          const reason = errorReason(e);
          throw new Error(`게시는 끝났습니다(versionNo ${result.versionNo}) — 실행 옮기기 실패: ${reason}. migrateRuns 만 다시 부르세요.`);
        }
        return JSON.stringify({ ...base, ...publishedPart, problems: lines, migrateRuns: migrated });
      },
    },
  ];
}
