// src/project-tools.ts — 프로젝트 조회 2종 + 이슈 목록 조회 + 프로젝트 정보 수정·생성·멤버 추가. 두 앱 공유(#846, #854, WP-349).
// 생성·멤버 추가는 외부 MCP 에 직접 실행 도구로 노출하고, AI Chat 은 같은 작업을 propose_create_project·propose_add_project_member
// 확인 카드로 한다(경로마다 도구 하나 — ai-agent 프로필에는 싣지 않는다). 두 경로가 입력 스키마(createProjectInput·addProjectMemberInput)와
// 대상 해석(requireActiveMember)·요청 본문 변환(toCreateProjectBody)을 같이 쓴다. 직접 실행 멤버 추가는 MEMBER|VIEWER 만 한다 — OWNER 로
// 들이는 것은 권한 부여(README "계속 빼 둘 것: 구성원 권한 변경")라 카드만 한다. 삭제·멤버 역할 변경·제거도 계속 확인 카드만 한다.
import { toAgentWorkView } from './agent-work-view.js';
import { z } from 'zod';
import type { SharedTool } from './mcp-tool.js';
import { requireActiveMember } from './member-tools.js';
import { nullAsOmitted } from './tool-definitions.js';
import { DEFAULT_LABEL_COLOR, defaultListAssignee, fieldDefByName, isAnyAssignee, resolveCycleFilter, resolveMilestoneFilter, resolveVersionFilter, rowByName, splitStatusTokens, toFieldValue } from './resolve.js';
import { formatIssueKey, parseIssueKey } from './parse.js';
import { cursorPageView, dropEmpty, numberedPageView, omitKeys } from './compact.js';
import { componentNames, versionNames, labelNames, toChildrenView, toParentView, toPeopleView, toSeoulIso, typeName } from './issue-view.js';
import { exportIssuesInput, listIssuesInput } from './schemas.js';
import { PROJECT_COPY_ITEMS } from './tool-client.js';
import type { CreateProjectBody, CycleReview, CycleReviewItem, IssueListQuery, IssueRow, MemberToolClient, ProjectMetaKind, ProjectToolClient } from './tool-client.js';

export const listProjectsInput = z.object({
  page: z.number().int().min(0).default(0),
  size: z.number().int().min(1).max(100).default(50),
});
export const projectKeyInput = z.object({ projectKey: z.string().min(1) });
export const cycleReviewInput = z.object({ projectKey: z.string().min(1), cycle: z.string().min(1) });
export const updateProjectInput = z
  .object({
    projectKey: z.string().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(), // null=설명 비우기, 생략=유지
  })
  .refine((v) => v.name !== undefined || v.description !== undefined, { message: 'name 이나 description 중 하나는 주세요.' });

/** 프로젝트 키 형식 — 서버 CreateProjectRequest 의 @Pattern 과 같다(대상 projectKey 와 원본 sourceProjectKey 가 함께 쓴다). */
const projectKeySchema = z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/);

/**
 * 프로젝트 생성 입력(WP-349) — create_project 와 확인 카드 propose_create_project(이 스키마 + summary)가 같이 쓴다.
 * #846: 프로젝트는 조회 도구와 같은 이름 projectKey 로 가리킨다(서버 필드 key 로는 toCreateProjectBody 가 옮긴다).
 * 형식은 서버 CreateProjectRequest 의 @Pattern 과 같다. type 은 서버가 TEAM·OPEN·PERSONAL 외를 409 로 거절한다.
 */
export const createProjectInput = z.object({
  projectKey: projectKeySchema,
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  type: z.string().optional(),
  // WP-2975: 원본 프로젝트의 설정을 복사해 만든다. 키 형식은 projectKey 와 같다(서버 필드명은 sourceKey — toCreateProjectBody 가 옮긴다).
  sourceProjectKey: projectKeySchema.optional().describe('원본 프로젝트 키 — 설정을 복사해 만든다'),
  // 서버 ProjectCopyItem 상수와 철자가 같아야 한다(확인 카드 실행기가 엄격 역직렬화). 빼면 8가지 모두.
  copyItems: z.array(z.enum(PROJECT_COPY_ITEMS)).min(1).optional().describe('가져올 설정, 빼면 모두'),
});
/**
 * 프로젝트 멤버 추가 입력(WP-349) — add_project_member 와 확인 카드 propose_add_project_member 가 같이 쓰는 기반.
 * role 은 MEMBER|VIEWER(보기 전용, WP-3065)이고 생략하면 MEMBER 다. OWNER 를 고를 수 있는 것은 카드(이 스키마의 role 을 넓히고 + summary)뿐이다 —
 * OWNER 는 멤버 관리·프로젝트 삭제까지 넘기는 권한 부여라 확인 없이 실행되는 도구에 두지 않는다.
 * #833: 숫자 id 대신 username 을 받는다. 이슈 도구(create_issue 의 assignees)와 같은 방식이며,
 * LLM 표면에 숫자 식별자를 노출하지 않으면 "연락처 id 를 userId 로 넣는" 사고 자체가 불가능해진다.
 */
export const addProjectMemberInput = z.object({
  projectKey: z.string().min(1),
  username: z.string().min(1),
  role: z.enum(['MEMBER', 'VIEWER']).optional(),
});

/** 라벨 색 토큰 — 서버 ColorToken.ALL 과 같은 12색. */
const LABEL_COLORS = ['GRAY', 'RED', 'ORANGE', 'YELLOW', 'GREEN', 'TEAL', 'CYAN', 'BLUE', 'INDIGO', 'PURPLE', 'PINK', 'BROWN'] as const;

/**
 * 프로젝트 메타(라벨·마일스톤·사이클·버전) 생성 입력(WP-356, 버전 WP-1005). kind 별로 다른 필드를 판별 유니온 대신 평평한 선택 필드로 받는다 —
 * 최상위가 z.object 여야 하고(서버 레이어가 .shape 를 꺼낸다) 유니온은 정의 크기가 커진다. kind 에 맞지 않는 필드는 핸들러가 쓰기 전에 거부한다.
 * 길이·날짜 형식은 서버(@Size·LocalDate)가 검증해 오류 사유를 돌려주므로 정의 크기를 아끼려 여기서 되풀이하지 않는다.
 */
export const createProjectMetaInput = z.object({
  projectKey: z.string().min(1),
  kind: z.enum(['label', 'milestone', 'cycle', 'version']),
  name: z.string().trim().min(1),
  // 모델은 쓰지 않는 인자를 null 로 채워 보내기도 한다(WP-346) — kind 별 선택 필드는 null 도 생략으로 받는다(정의에는 null 갈래가 보이지 않는다).
  // 색 12종을 enum 으로 실으면 두 도구 정의가 각각 ~40토큰 커진다 — 문자열로 받고 핸들러가 허용 목록을 담아 거부한다(#841 패턴).
  color: nullAsOmitted(z.string()),
  dueDate: nullAsOmitted(z.string()),
  description: nullAsOmitted(z.string()),
  goal: nullAsOmitted(z.string()),
  startDate: nullAsOmitted(z.string()),
  endDate: nullAsOmitted(z.string()),
  // 사이클 PLANNED·ACTIVE·COMPLETED, 버전 RELEASED·UNRELEASED(WP-1005) — enum 으로 실으면 두 도구 정의가 커져 문자열로 받고 핸들러가 kind 별 값을 거른다.
  status: nullAsOmitted(z.string()),
  releaseDate: nullAsOmitted(z.string()),
});

/**
 * 프로젝트 메타 수정 입력(WP-356) — name 은 지금 이름(대상), newName 은 바꿀 이름. 설명·목표·기간은 빈 문자열로 비운다
 * (null 갈래를 두면 필드마다 anyOf 가 붙어 정의가 커진다).
 */
export const updateProjectMetaInput = createProjectMetaInput.extend({
  newName: nullAsOmitted(z.string().trim().min(1)),
  // 버전 전용(WP-1005) — 보관은 출시 상태를 건드리지 않아 복원(false)하면 이전 상태로 돌아간다. 만들 때는 받지 않아 생성 정의에는 싣지 않는다.
  archived: nullAsOmitted(z.boolean()),
});

/** kind 별로 받는 필드 — 나머지를 주면 쓰기 전에 거부한다(조용히 버리면 모델이 반영됐다고 오해한다). */
const META_FIELDS: Record<ProjectMetaKind, readonly string[]> = {
  label: ['color'],
  milestone: ['dueDate', 'description'],
  cycle: ['goal', 'startDate', 'endDate', 'status'],
  version: ['description', 'startDate', 'releaseDate', 'status', 'archived'],
};
/** 만들 때 받는 필드 — 버전은 출시 상태·보관을 만든 뒤에 바꾼다(처음부터 출시·보관으로 만들지 않는다). 나머지는 수정과 같다. */
const META_CREATE_FIELDS: Record<ProjectMetaKind, readonly string[]> = { ...META_FIELDS, version: ['description', 'startDate', 'releaseDate'] };
const META_KIND_LABEL: Record<ProjectMetaKind, string> = { label: '라벨', milestone: '마일스톤', cycle: '사이클', version: '버전' };
/** kind 별로 받는 status 값 — 버전만 출시 상태다(WP-1005). */
const VERSION_STATUSES = ['RELEASED', 'UNRELEASED'] as const;
const CYCLE_STATUSES = ['PLANNED', 'ACTIVE', 'COMPLETED'] as const;

/**
 * 라벨 색 검증 — 서버 오류("허용되지 않은 색상 토큰")는 허용 값을 알려주지 않아 쓰기 전에 목록과 함께 거부한다. 대소문자는 맞춰 준다.
 * 빈 문자열은 생략과 같다(색은 필수라 비울 수 없다 — 생성은 GRAY, 수정은 지금 색 유지).
 */
function labelColor(color: string | undefined): string | undefined {
  if (color === undefined || color.trim() === '') return undefined;
  const upper = color.trim().toUpperCase();
  if (!(LABEL_COLORS as readonly string[]).includes(upper)) {
    throw new Error(`라벨 색 '${color}' 은(는) 쓸 수 없습니다. 사용 가능: ${LABEL_COLORS.join(', ')}`);
  }
  return upper;
}

/** kind 에 없는 필드를 준 경우 throw. 만들기(create)는 버전의 status·archived 를 받지 않는다. status 값이 kind 에 맞는지도 본다. */
function assertMetaFields(kind: ProjectMetaKind, given: Record<string, unknown>, op: 'create' | 'update') {
  const allowed = (op === 'create' ? META_CREATE_FIELDS : META_FIELDS)[kind];
  const extra = Object.keys(given).filter((k) => given[k] !== undefined && !allowed.includes(k));
  if (extra.length) {
    throw new Error(`${META_KIND_LABEL[kind]}에는 ${extra.join(', ')} 를 지정할 수 없습니다. 쓸 수 있는 필드: name, ${allowed.join(', ')}`);
  }
  const status = given.status as string | undefined;
  if (status !== undefined && !(kind === 'version' ? VERSION_STATUSES : CYCLE_STATUSES).includes(status as never)) {
    throw new Error(
      kind === 'version' || kind === 'cycle'
        ? `${META_KIND_LABEL[kind]}의 status 는 ${(kind === 'version' ? VERSION_STATUSES : CYCLE_STATUSES).join(' | ')} 중 하나입니다(받은 값: ${status}).`
        : `${META_KIND_LABEL[kind]}에는 status 를 지정할 수 없습니다.`,
    );
  }
}

/** null 값(= 생략, nullAsOmitted)을 undefined 로 — kind 에 없는 필드 검사가 null 을 "준 값"으로 세지 않게. */
function omitNulls<T extends Record<string, unknown>>(input: T): { [K in keyof T]: Exclude<T[K], null> } {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v === null ? undefined : v])) as { [K in keyof T]: Exclude<T[K], null> };
}

/** 빈 문자열 값을 대체값으로 바꾼 얕은 복사본 — 생성에서는 생략(undefined), 수정에서는 비우기(null)로 쓴다. */
function blankAs(fields: Record<string, unknown>, blank: null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v === '' ? blank : v]));
}

/** 메타 응답(LabelResponse·MilestoneResponse·CycleResponse·VersionResponse) → LLM 뷰. 숫자 id·projectId·시각은 빼고 색 토큰은 입력 이름(color)으로 부른다. */
function toProjectMetaView(kind: ProjectMetaKind, raw: Record<string, unknown>) {
  const { colorToken, ...rest } = omitKeys(raw, 'id', 'projectId', 'createdAt', 'updatedAt');
  return dropEmpty({ kind, ...rest, color: colorToken });
}

/**
 * 버전 수정(WP-1005) — 서버 PATCH 는 준 필드만 바꾸고(비우기는 clearX 플래그), 출시·출시 취소는 별도 엔드포인트다.
 * 그래서 다른 kind 처럼 전체 본문을 합치지 않고: ① 준 필드가 있으면 PATCH ② status 가 지금과 다르면 출시/출시 취소를 부른다 ③ 결과를 다시 읽어 돌려준다.
 * 이미 출시된 버전에 RELEASED 를 다시 주면 부르지 않는다 — 출시 처리가 출시 시각을 갱신하므로 반복 호출이 같은 결과가 되게 한다.
 * 순서가 PATCH → 출시라서 releaseDate 를 함께 주면 그 날짜로 출시된다.
 */
async function updateVersion(
  client: ProjectToolClient,
  projectKey: string,
  name: string,
  given: { newName?: string; description?: string; startDate?: string; releaseDate?: string; status?: string; archived?: boolean },
) {
  const current = rowByName(await client.getProjectVersions(projectKey), name, META_KIND_LABEL.version);
  const patch: Record<string, unknown> = {};
  if (given.newName !== undefined) patch.name = given.newName;
  // 설명·날짜는 빈 문자열이면 비우기(서버 clearX 플래그), 값이면 교체.
  for (const [field, clear] of [['description', 'clearDescription'], ['startDate', 'clearStartDate'], ['releaseDate', 'clearReleaseDate']] as const) {
    if (given[field] === undefined) continue;
    if (given[field] === '') patch[clear] = true;
    else patch[field] = given[field];
  }
  if (given.archived !== undefined) patch.archived = given.archived;
  if (Object.keys(patch).length > 0) await client.updateProjectMeta(projectKey, 'version', current.id, patch);
  if (given.status === 'RELEASED' && current.status !== 'RELEASED') await client.releaseProjectVersion(projectKey, current.id);
  if (given.status === 'UNRELEASED' && current.status !== 'UNRELEASED') await client.unreleaseProjectVersion(projectKey, current.id);
  const rows = await client.getProjectVersions(projectKey);
  const updated = rows.find((r) => r.id === current.id) ?? { ...current, ...patch };
  return toProjectMetaView('version', updated as unknown as Record<string, unknown>);
}

/** 생성 입력 → 서버 본문. 확인 카드 실행기(project.create_project)와 POST /projects 가 같은 CreateProjectRequest 로 받는다. */
export function toCreateProjectBody({ projectKey, sourceProjectKey, copyItems, ...rest }: z.infer<typeof createProjectInput>): CreateProjectBody {
  return {
    key: projectKey,
    ...rest,
    // WP-2975: 원본 인자는 준 것만 담는다 — 없으면 본문에 키 자체가 없어 지금과 같은 본문이다(서버는 sourceKey 가 있고 copyItems 가 없으면 모두 복사).
    ...(sourceProjectKey !== undefined ? { sourceKey: sourceProjectKey } : {}),
    ...(copyItems !== undefined ? { copyItems } : {}),
  };
}

/**
 * GET /me/issues 이슈 행 → LLM 뷰. 사람은 username 으로만 노출한다(#833 — 숫자 id 를 쓰기 도구로 흘려보내지 않게).
 * WP-307: 날짜(시작·생성·수정·종료)·라벨·마일스톤·부모·하위 진행률을 싣는다. 본문·코멘트·이력은 상세(get_issue_detail)에만 둔다.
 */
export function toIssueListItem(it: IssueRow) {
  const { projectKey, number } = it;
  return {
    issueKey: it.issueKey ?? (formatIssueKey(projectKey, number) ?? String(it.id ?? '')),
    // WP-1239: 가져온 이슈의 원본 키(예: Jira INFRA-123) — 없으면 dropEmpty 가 키를 뺀다.
    sourceKey: it.sourceKey ?? undefined,
    // WP-2342: 연결된 MR 의 대표 상태와 접힌 건수 — MR 이 없으면(mrExtra 0 도) undefined 라 dropEmpty 가 키를 뺀다(빠진 키 = MR 없음·접힌 MR 없음).
    mrState: it.mrState ?? undefined,
    mrExtra: it.mrExtra || undefined,
    title: it.title ?? '',
    status: it.status ?? '',
    // WP-807: 범주(status) 안의 프로젝트 상태 이름 — 없으면 dropEmpty 가 키를 뺀다.
    statusName: it.statusName ?? undefined,
    priority: it.priority ?? '',
    type: typeName(it.type),
    assignees: toPeopleView(it.assignees),
    dueDate: it.dueDate ?? null,
    startDate: it.startDate ?? null,
    createdAt: toSeoulIso(it.createdAt),
    updatedAt: toSeoulIso(it.updatedAt),
    closedAt: toSeoulIso(it.closedAt),
    labels: labelNames(it.labels),
    components: componentNames(it.components),
    fixVersions: versionNames(it.fixVersions),
    affectsVersions: versionNames(it.affectsVersions),
    milestone: it.milestoneName ?? null,
    parent: toParentView(it.parent, projectKey),
    children: toChildrenView(it.childCount, it.childDoneCount),
    blocked: Boolean(it.blocked),
    // WP-377: AI 가 이 이슈에서 하는 작업 — 없으면 키가 없다(dropEmpty 가 undefined 를 뺀다).
    agentWork: it.agentWork?.length ? it.agentWork.map(toAgentWorkView) : undefined,
    // WP-1456: 속한 사이클 — 없으면 undefined 라 키가 빠지므로 「cycles 없음 = 사이클 없음」이다.
    cycles: toCyclesView(it.cycles),
  };
}

/**
 * list_issues fields 로 고를 수 있는 항목 키(WP-1494) — toIssueListItem 의 키 전부. 거절 메시지와 테스트가 이 한 목록을 같이 쓴다.
 * 아래 타입 검사가 toIssueListItem 에 키가 늘었는데 여기에 빠뜨리면 컴파일을 막는다(고를 수 없는 키가 생기지 않게).
 */
export const ISSUE_LIST_FIELDS = [
  'issueKey', 'sourceKey', 'mrState', 'mrExtra', 'title', 'status', 'statusName', 'priority', 'type', 'assignees', 'dueDate', 'startDate', 'createdAt', 'updatedAt',
  'closedAt', 'labels', 'components', 'fixVersions', 'affectsVersions', 'milestone', 'parent', 'children', 'blocked', 'agentWork', 'cycles',
] as const satisfies readonly (keyof ReturnType<typeof toIssueListItem>)[];
type IssueListField = (typeof ISSUE_LIST_FIELDS)[number];
// toIssueListItem 의 키 중 ISSUE_LIST_FIELDS 에 없는 것 — never 가 아니면 아래 대입이 컴파일 오류가 된다.
const _allListFieldsCovered: Exclude<keyof ReturnType<typeof toIssueListItem>, IssueListField> extends never ? true : never = true;
void _allListFieldsCovered;

/**
 * list_issues fields CSV → 남길 키 목록(WP-1494). issueKey 는 늘 남긴다 — 고른 항목을 다시 가리킬(get_issue_detail 등) 열쇠라서.
 * 모르는 이름은 조회 전에 throw 하고 쓸 수 있는 이름을 알려 AI 가 고쳐 부르게 한다(다른 list_issues 인자의 이름 해석 실패와 같은 방식).
 * 이름이 하나도 없으면(빈 CSV) undefined — 옵션을 안 준 것과 같이 전체 항목을 준다.
 */
export function parseIssueListFields(csv: string): IssueListField[] | undefined {
  const names = csv.split(',').map((t) => t.trim()).filter(Boolean);
  if (names.length === 0) return undefined;
  const allowed: readonly string[] = ISSUE_LIST_FIELDS;
  const unknown = names.filter((n) => !allowed.includes(n));
  if (unknown.length > 0) {
    throw new Error(`fields 에 모르는 이름이 있습니다: ${unknown.join(', ')} — 쓸 수 있는 이름: ${ISSUE_LIST_FIELDS.join(', ')}`);
  }
  return ['issueKey', ...names.filter((n) => n !== 'issueKey')] as IssueListField[];
}

/** 항목에서 고른 키만 남긴다(WP-1494) — 순서는 고른 순서(issueKey 가 맨 앞). 없는(빈 값으로 빠진) 키는 그대로 없다. */
function pickListFields<T extends Record<string, unknown>>(item: T, fields: readonly string[]): Partial<T> {
  return Object.fromEntries(fields.filter((f) => f in item).map((f) => [f, item[f]])) as Partial<T>;
}

/**
 * 이슈 행의 사이클 요약 → LLM 뷰 [{name, status}](WP-1456). 숫자 id·기간은 빼서 get_issue_detail 의 사이클 모양과 맞추고,
 * 서버 순서(시작일 최신순)를 그대로 둔다. 배열이 아니거나(null·이상 응답) 비면 undefined(agentWork 와 같이 키 없음).
 * 이름 없는 이상 항목도 버리지 않는다 — 버리면 사이클에 든 이슈가 「cycles 없음 = 사이클 없음」으로 잘못 읽힌다. 없는 필드만 뺀다.
 */
function toCyclesView(cycles: IssueRow['cycles']): { name?: string; status?: string }[] | undefined {
  if (!Array.isArray(cycles) || cycles.length === 0) return undefined;
  return cycles.map((c) => ({
    ...(typeof c?.name === 'string' && c.name !== '' && { name: c.name }),
    ...(typeof c?.status === 'string' && c.status !== '' && { status: c.status }),
  }));
}

/**
 * 프로젝트 응답 → LLM 뷰. 소유자 ownerId 는 숫자 사용자 ID 라 내보내지 않는다(#833, WP-353). 서버 응답에는 소유자 이름이 없지만
 * 소유자는 get_project 의 members 에 role: OWNER 로 username·name 과 함께 나오므로(이미 함께 조회하는 값) 정보가 사라지지 않는다.
 * 크기 정리(WP-353): 프로젝트 도구는 모두 projectKey 로 가리키므로 숫자 id 를 빼고(서버 필드 key 는 projectKey 로 이름을 바꾼다), 상위 3명 이름(memberNames — 프론트 아바타용)과
 * 기본 프로젝트가 아닐 때의 isDefault:false, 값이 없는 키(설명 null 등)를 뺀다. 프로젝트마다 반복되는 필드라 목록에서 효과가 크다.
 * WP-3643: memberIds(memberNames 와 같은 순서 — 화면 아바타용)는 숫자 사용자 id 라 빼야 한다(#833).
 */
export function toProjectView(project: Record<string, unknown>) {
  // 서버 필드 key 는 출력에서 projectKey 로 부른다 — 이 값을 받는 입력(get_project·list_issues·create_issue 등)과 같은 이름(README 파라미터 명명 규칙 2).
  const { isDefault, key, ...rest } = omitKeys(project, 'ownerId', 'id', 'memberNames', 'memberIds');
  return dropEmpty({ ...(key !== undefined && { projectKey: key }), ...rest, ...(isDefault === true && { isDefault: true }) });
}

/** 사이클 결과 이슈 한 줄 → LLM 뷰(WP-2503). 숫자 id·색은 빼고 사람은 표시 이름, 부모는 key·title(숨김이면 {hidden:true})로 준다. */
function toCycleReviewItemView(it: CycleReviewItem, withOutcome: boolean) {
  const p = it.parent;
  const parent = !p ? null : p.hidden ? { hidden: true } : { key: `${p.projectKey}-${p.number}`, title: p.title ?? '' };
  return dropEmpty({
    key: it.key,
    title: it.title,
    status: it.statusName ?? it.status,
    closedAt: toSeoulIso(it.closedAt) ?? undefined,
    assignees: (it.assignees ?? []).map((a) => a.name ?? a.username ?? ''),
    parent,
    // 이월 대상(outcome·targetCycle)은 남은·이월 목록에만 싣는다.
    ...(withOutcome && { outcome: it.outcome ?? undefined, targetCycle: it.targetCycle?.name ?? null }),
  });
}

/** 사이클 결과 응답 → LLM 뷰(WP-2503): 수 요약 + 완료 목록 + 남은/이월 목록. */
function toCycleReviewView(r: CycleReview) {
  return {
    cycle: dropEmpty({ name: r.cycle.name, status: r.cycle.status, startDate: r.cycle.startDate, endDate: r.cycle.endDate, completedAt: toSeoulIso(r.cycle.completedAt) ?? undefined }),
    ended: r.ended,
    summary: {
      total: r.summary.total,
      completed: r.summary.completed,
      rest: r.summary.rest,
      notCarried: r.summary.notCarried,
      carriedTo: r.summary.carriedTo.map((c) => ({ cycle: c.cycle.name, count: c.count })),
    },
    completed: r.completed.map((i) => toCycleReviewItemView(i, false)),
    rest: r.rest.map((i) => toCycleReviewItemView(i, true)),
  };
}

/**
 * 프로젝트 멤버 → LLM 뷰. 숫자 userId 는 빼고 사람을 가리키는 username 만 준다(#833). get_project 의 members 에 쓴다.
 * WP-2639: 서버가 개인 프로젝트에서 담당으로 새로 둘 수 없는 AI(주인의 개인 비서·공용 비서가 아닌 AI)에 달아 주는 assignable=false 는 그대로 싣는다 —
 * 에이전트가 이 목록에서 담당을 골라 create_issue·update_issue 를 불러 400 을 맞지 않게. 담당 가능(기본)이면 키를 생략해 토큰을 아낀다.
 */
export function toProjectMemberView({ username, name, role, assignable }: { username: string; name?: string; role?: string; assignable?: boolean }) {
  return assignable === false ? { username, name, role, assignable } : { username, name, role };
}

/**
 * list_issues 의 field("이름=값") → 서버 fieldId·fieldValue(WP-356). 서버는 jsonb 를 텍스트로 캐스트해 같음을 비교하므로 값을 JSON 으로 직렬화한다
 * (문자열은 따옴표 포함). 복수 선택은 배열 전체가 같아야 맞아 "이 선택지를 가진 이슈" 질문에 쓸 수 없으므로 거부한다.
 */
async function resolveFieldFilter(client: Pick<ProjectToolClient, 'getProjectFields'>, projectKey: string | undefined, field: string) {
  const eq = field.indexOf('=');
  if (eq < 1) throw new Error(`커스텀 필드 필터는 "필드이름=값" 형식입니다: ${field}`);
  if (!projectKey) throw new Error('커스텀 필드로 거르려면 projectKey 를 함께 지정하세요.');
  const def = fieldDefByName(await client.getProjectFields(projectKey), field.slice(0, eq).trim());
  if (def.type === 'MULTI_SELECT') throw new Error(`복수 선택 필드 '${def.name}' 는 목록 필터로 쓸 수 없습니다.`);
  return { fieldId: def.id, fieldValue: JSON.stringify(toFieldValue(def, field.slice(eq + 1).trim())) };
}

/** 목록 필터 해석 입력 — list_issues 입력에서 fields·size 를 뺀 것(export_issues 입력도 이 부분집합이다). */
export type IssueListFilterArgs = Omit<z.infer<typeof listIssuesInput>, 'fields' | 'size'>;

/**
 * 이슈 목록 필터 → 서버 쿼리(WP-2315: list_issues 에서 뺐다). list_issues 와 export_issues 가 같은 이름 해석·검증을 쓴다.
 * 부모 키→번호(+projectKey 고정), status 범주/이름 분리, 사이클·마일스톤·버전·필드 이름→id 를 서버를 부르기 전에 해석하고
 * 해석 실패는 모두 throw 한다(서버는 모르는 토큰을 조용히 버린다). 담당자 기본값은 적용하지 않는다 — 호출자가 assignee 에 넣어 준다.
 * size 는 넣지 않는다(목록 전용).
 */
export async function resolveIssueListQuery(client: ProjectToolClient, args: IssueListFilterArgs): Promise<IssueListQuery> {
  const { priority, cycle: cycleCsv, milestone: milestoneCsv, fixVersion: fixVersionCsv, affectsVersion: affectsVersionCsv, parent, field, watching, pendingForMe, mentionsMe, projectKeys, ...p } = args;
  // WP-356: 부모는 이슈 키로 받는다 — 서버 parent 는 프로젝트 안의 번호라 키의 프로젝트로 범위를 고정한다(없으면 모든 프로젝트의 같은 번호가 걸린다).
  let projectKey = p.projectKey;
  let parentNumber: number | undefined;
  if (parent) {
    const key = parseIssueKey(parent);
    if (projectKey && projectKey !== key.projectKey) {
      throw new Error(`부모 이슈 ${parent} 는 projectKey(${projectKey}) 와 다른 프로젝트입니다.`);
    }
    projectKey = key.projectKey;
    parentNumber = key.number;
  }
  // WP-807: status CSV 의 범주는 서버 status, 그 밖의 값은 statusName 으로 나눈다 — 이름 해석(모르는 이름 400 + 사용 가능 목록)은 서버가 한다.
  // projectKey 가 없으면 서버가 볼 수 있는 모든 프로젝트의 같은 이름 상태를 OR 로 맞춘다.
  const statusTokens = p.status ? splitStatusTokens(p.status) : undefined;
  // 서버는 범주(status)와 이름(statusName)을 AND 로 묶는다 — 섞어 주면 사용자가 뜻한 OR 대신 거의 빈 결과가 되므로 조회 전에 거절한다.
  if (statusTokens?.categories.length && statusTokens.names.length) {
    throw new Error('status 에 범주(TODO 등)와 상태 이름을 함께 쓸 수 없습니다 — 따로 조회하세요');
  }
  // WP-176: 사이클 이름·active·none·backlog → 서버 토큰(id·none·null). WP-356: 마일스톤 이름 → id, 필드 "이름=값" → fieldId + JSON 값.
  // 서버는 해석 못 한 토큰을 조용히 버리므로 해석 실패는 모두 조회 전에 throw 한다.
  const [cycle, milestone, fixVersion, affectsVersion, fieldFilter] = await Promise.all([
    cycleCsv ? resolveCycleFilter(client, projectKey, cycleCsv) : undefined,
    milestoneCsv ? resolveMilestoneFilter(client, projectKey, milestoneCsv) : undefined,
    // WP-888: 버전 이름 → id(숫자 이름 버전 대응). projectKey 가 없는 교차 검색은 이름을 그대로 넘긴다.
    fixVersionCsv ? resolveVersionFilter(client, projectKey, fixVersionCsv) : undefined,
    affectsVersionCsv ? resolveVersionFilter(client, projectKey, affectsVersionCsv) : undefined,
    field ? resolveFieldFilter(client, projectKey, field) : undefined,
  ]);
  // undefined 필드는 쿼리에서 뺀다 — 서버는 빈 값과 미지정을 다르게 볼 수 있다.
  const query: IssueListQuery = Object.fromEntries(
    Object.entries({
      ...p,
      projectKey,
      status: statusTokens?.categories.join(',') || undefined,
      statusName: statusTokens?.names.join(',') || undefined,
      cycle,
      milestone,
      fixVersion,
      affectsVersion,
      parent: parentNumber,
      ...fieldFilter,
      watching: watching || undefined,
      pendingForMe: pendingForMe || undefined,
      mentionsMe: mentionsMe || undefined,
    }).filter((e): e is [string, string | number | boolean] => e[1] !== undefined),
  );
  if (priority?.length) query.priority = priority.join(',');
  // WP-2316: 여러 프로젝트 키는 서버 project CSV 로 보낸다(서버가 대문자화·멤버 범위 밖은 0건 처리).
  // projectKey 가 함께 오면 서버 규칙과 같이 projectKey 가 이기므로 project 는 보내지 않는다.
  if (projectKeys?.length && !projectKey) query.project = projectKeys.join(',');
  return query;
}

/**
 * 프로젝트·이슈 목록 조회 도구 3종(list_projects/get_project/list_issues) + 프로젝트 쓰기(update_project/create_project/add_project_member)
 * + 라벨·마일스톤·사이클 생성·수정(create_project_meta/update_project_meta, WP-356 — 삭제는 계속 확인 카드만).
 */
export function buildProjectTools(client: ProjectToolClient & Pick<MemberToolClient, 'searchMembers'>): SharedTool[] {
  return [
    {
      name: 'list_projects',
      app: ['project', 'issue'],
      kind: 'read',
      description:
        'Lists projects (프로젝트) I can access as {items, total, hasMore?, nextPage?}; items add issue counts, ' +
        'viewerIsMember (also ADMIN), viewerRole (if member), repositoryUrl/Branch (if linked). ' +
        'If hasMore, pass nextPage as page, or say the list is partial.',
      inputSchema: listProjectsInput,
      async handler(args) {
        const { page, size } = listProjectsInput.parse(args);
        const result = await client.listProjects(page, size);
        return JSON.stringify(numberedPageView((result.items as Record<string, unknown>[]).map(toProjectView), result));
      },
    },
    {
      name: 'get_project',
      app: ['project', 'issue'],
      kind: 'read',
      description:
        'Returns a project (프로젝트) plus the names issue writes accept: issueTypes, labels, components, versions, milestones, cycles, ' +
        'fields (custom, with options), statuses, members (username, role), relationTypes (link types).',
      inputSchema: projectKeyInput,
      async handler(args) {
        const { projectKey } = projectKeyInput.parse(args);
        // #844: 이슈 쓰기 도구의 type·labels·assignees(#854: milestone·cycles) 값을 조회로 조달하게 한다(추측 방지). 모두 독립 조회라 병렬.
        // WP-356: 마일스톤 기한·사이클 기간(계획 판단용)과 커스텀 필드 정의(update_issue 의 fields·list_issues 의 field 가 받는 이름·선택지)도 싣는다.
        // WP-807: 프로젝트 상태(이름·범주·순서)도 싣는다 — update_issue·list_issues 의 status 가 받는 이름이다.
        const [project, types, labels, components, versions, milestones, cycles, fields, statuses, members, relationTypes, issueTemplates] = await Promise.all([
          client.getProject(projectKey),
          client.getProjectTypes(projectKey),
          client.getProjectLabels(projectKey),
          // WP-933: 구성요소도 부가 정보다 — 아직 이 API 가 없는 서버(롤링 배포에서 MCP 가 API 보다 먼저 뜬 경우)나 일시 오류가 get_project 전체를 깨지 않게 실패하면 건너뛴다.
          client.getProjectComponents(projectKey).catch(() => null),
          // WP-888: 버전도 같은 이유로 실패를 격리한다.
          client.getProjectVersions(projectKey).catch(() => null),
          client.getProjectMilestones(projectKey),
          client.getProjectCycles(projectKey),
          client.getProjectFields(projectKey),
          client.getProjectStatuses(projectKey),
          client.getProjectMembers(projectKey),
          // WP-887: 관계 유형은 부가 정보다 — 아직 이 API 가 없는 서버(롤링 배포에서 MCP 가 API 보다 먼저 뜬 경우)나 일시 오류가 모든 쓰기 도구가 기대는 get_project 를 깨지 않게 실패하면 건너뛴다.
          client.listIssueRelationTypes().catch(() => null),
          // WP-2312: 이슈 템플릿도 부가 정보다 — 아직 이 API 가 없는 서버(롤링 배포)나 일시 오류가 get_project 를 깨지 않게 실패하면 건너뛴다.
          client.getProjectIssueTemplates(projectKey).catch(() => null),
        ]);
        // WP-2312: 유형 이름 → 그 유형의 템플릿 [{ name, isDefault? }] — create_issue 의 template 이 받는 이름. 본문은 싣지 않는다(응답이 커지지 않게).
        // 템플릿이 없거나 조회가 실패했으면 키를 생략한다(issueTypes 는 이름 배열 그대로라 기존 소비자가 깨지지 않는다).
        const templatesByType = Object.fromEntries(
          types
            .map((t) => [t.name, (issueTemplates ?? []).filter((x) => x.typeId === t.id).map((x) => dropEmpty({ name: x.name, isDefault: x.isDefault || undefined }))] as const)
            .filter(([, list]) => list.length > 0),
        );
        return JSON.stringify({
          ...toProjectView(project as Record<string, unknown>),
          issueTypes: types.map((t) => t.name),
          ...(Object.keys(templatesByType).length > 0 && { issueTemplates: templatesByType }),
          labels: labels.map((l) => l.name),
          // WP-933: 구성요소 — 보관된 것도 싣되(archived) 새로 붙일 수 없다. 담당자는 username 으로만, 지금 유효하지 않으면 자동 지정에서 빠지므로 뺀다.
          // 조회가 실패했으면 키를 생략한다(빈 배열로 두면 「구성요소가 없다」는 뜻으로 읽힌다).
          ...(components && {
            components: components.map((c) =>
              dropEmpty({ name: c.name, assignee: c.defaultAssigneeValid === false ? undefined : c.defaultAssignee?.username, archived: c.archived || undefined }),
            ),
          }),
          // WP-888: 버전 — 보관된 것도 싣는다(status). 조회가 실패했으면 키를 생략한다.
          ...(versions && { versions: versions.map(({ name, status, releaseDate }) => dropEmpty({ name, status, releaseDate })) }),
          milestones: milestones.map(({ name, dueDate }) => dropEmpty({ name, dueDate })),
          cycles: cycles.map(({ name, status, startDate, endDate }) => dropEmpty({ name, status, startDate, endDate })),
          fields: fields.map(({ name, type, options }) => dropEmpty({ name, type, options })),
          statuses: statuses.map(({ name, category, position }) => ({ name, category, position })),
          members: members.map(toProjectMemberView),
          // WP-887: add_issue_relation 의 type 이 받는 관계 유형(코드는 기본 유형만) — 숨긴 유형은 새로 걸 수 없어 뺀다. 차단은 link_issues 로 건다.
          // 조회가 실패했으면 키를 생략한다(빈 배열로 두면 「유형이 없다」는 뜻으로 읽힌다).
          ...(relationTypes && {
            relationTypes: relationTypes.filter((t) => !t.hidden).map(({ code, name, outwardLabel, inwardLabel, externalOnly }) => dropEmpty({ code, name, outwardLabel, inwardLabel, externalOnly })),
          }),
        });
      },
    },
    {
      name: 'get_cycle_review',
      app: 'project',
      kind: 'read',
      description:
        "Cycle (사이클) result by name: summary, completed, rest (outcome CARRIED|DONE_LATER|NOT_CARRIED + targetCycle once ended).",
      inputSchema: cycleReviewInput,
      async handler(args) {
        const { projectKey, cycle } = cycleReviewInput.parse(args);
        // 이름 → id: 대소문자만 다른 이름도 받고, 없으면 resolveCycleIds 와 같은 문구(사용 가능한 이름 목록)로 거절한다.
        const cycles = await client.getProjectCycles(projectKey);
        // 앞뒤 공백·대소문자를 양쪽 모두 같은 방식으로 맞춰 비교한다 — 정확히 같은 이름을 먼저, 없으면 정규화한 이름으로
        const norm = (name: string) => name.trim().toLowerCase();
        const wanted = norm(cycle);
        const row = cycles.find((c) => c.name === cycle) ?? cycles.find((c) => norm(c.name) === wanted) ?? rowByName(cycles, cycle.trim(), '사이클');
        return JSON.stringify(toCycleReviewView(await client.getCycleReview(projectKey, row.id)));
      },
    },
    {
      name: 'list_issues',
      app: 'issue',
      kind: 'read',
      description:
        'Lists issues (이슈): {items, hasMore?, nextCursor?}. If hasMore, pass nextCursor as cursor (same filters) or ' +
        'say the list is partial. due/start/closed/created/updated From-To: yyyy-MM-dd inclusive, closed/created/updated KST; ' +
        'default updatedAt desc, empty last; done: ' +
        'status=DONE (closed ranges also hit CANCELED). Item keys: ' +
        `${ISSUE_LIST_FIELDS.join(',')} (absent = none). fields: CSV subset (+issueKey). body/comments: get_issue_detail.`,
      inputSchema: listIssuesInput,
      async handler(args) {
        const { size, fields: fieldsCsv, ...rest } = listIssuesInput.parse(args);
        // WP-1494: 고를 항목 키 — 모르는 이름은 서버를 부르기 전에 거절한다.
        const pick = fieldsCsv ? parseIssueListFields(fieldsCsv) : undefined;
        // 담당자 기본값(me)은 목록 조회만 적용한다 — export_issues 는 안 주면 전체(WP-2315).
        const assignee = defaultListAssignee(rest);
        const query = await resolveIssueListQuery(client, { ...rest, assignee });
        query.size = size ?? 30;
        const page = await client.listIssues(query);
        // #850: 행마다 반복되는 null·빈 배열 키는 빼 토큰을 줄인다(빠진 키 = 값 없음).
        // WP-352: size 를 안 줘도 기본 30건에서 잘리므로, 다음 페이지가 있으면 hasMore·nextCursor 로 알린다(없으면 생략).
        // WP-1494: fields 를 주면 항목을 그 키로만 줄인다(페이지 필드 hasMore·nextCursor 는 그대로). 안 주면 예전 응답 그대로.
        const items = page.items.map((it) => dropEmpty(toIssueListItem(it)));
        return JSON.stringify(cursorPageView(pick ? items.map((it) => pickListFields(it, pick)) : items, page));
      },
    },
    {
      name: 'export_issues',
      app: 'issue',
      kind: 'write',
      // 매 호출마다 드라이브에 새 파일을 만든다(같은 이름이면 서버가 「 (2)」 같은 번호를 붙여 새 파일로 저장) — 멱등이 아니다. 이슈·기존 파일은 건드리지 않는다.
      hints: { destructive: false, idempotent: false },
      description:
        'Exports project issues (이슈) matching list_issues filters to an xlsx/csv file in my drive folder 내보낸 파일 (max 5000 rows); ' +
        'returns {name,url?,driveFileId,count,truncated?} (url only when a public web URL is configured). Filters as list_issues (CSV names; dates yyyy-MM-dd KST). No assignee = all issues.',
      inputSchema: exportIssuesInput,
      async handler(args) {
        const { projectKey, format, columns, ...filter } = exportIssuesInput.parse(args);
        // 필터 이름 해석·검증은 list_issues 와 같다. 담당자 기본값(me)은 붙이지 않는다 — 파일은 필터에 맞는 전체를 담는다.
        // assignee "any" 는 조건 없음이라 서버에는 보내지 않는다(서버는 사용자명으로 읽어 400).
        const assignee = isAnyAssignee(filter.assignee) ? undefined : filter.assignee;
        // projectKey 는 서버 경로(/projects/{key}/issues/export/drive)로 가므로 쿼리에서 뺀다 — 중복으로 보내면 경로와 어긋날 수 있다. fields: visible = 웹 기본 열, all = 전체 열.
        const { projectKey: _inPath, ...query } = await resolveIssueListQuery(client, { ...filter, assignee, projectKey });
        const saved = await client.exportIssuesToDrive(projectKey, { ...query, format: format ?? 'xlsx', fields: columns === 'all' ? 'all' : 'visible' });
        const { driveFileId, name, url, count, truncated } = saved;
        return JSON.stringify(dropEmpty({ name, url, driveFileId, count, truncated: truncated || undefined }));
      },
    },
    {
      name: 'update_project',
      app: 'project',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        'Changes a project name and/or description; omitted stays (description:null clears). Project OWNER only.',
      inputSchema: updateProjectInput,
      async handler(args) {
        const { projectKey, name, description } = updateProjectInput.parse(args);
        // 서버 PATCH 는 부분 수정(#858) — 준 필드만 보낸다. 설명 비우기(null)는 clearDescription 플래그로 표현한다.
        const updated = await client.updateProject(
          projectKey,
          description === null ? { name, clearDescription: true } : { name, description },
        );
        return JSON.stringify(toProjectView(updated as Record<string, unknown>));
      },
    },
    {
      name: 'create_project',
      app: 'project',
      kind: 'write',
      // 새 프로젝트를 추가만 한다. 같은 키로 다시 부르면 409(이미 사용 중인 key — ProjectService.validateCreatable),
      // PERSONAL 은 키를 서버가 정해 하나 더 생기므로 멱등이 아니다. 워크스페이스 밖에 닿지 않는다.
      hints: { destructive: false, idempotent: false },
      description:
        'Creates a project (프로젝트) with me as OWNER (needs project write permission). projectKey is the issue key prefix. ' +
        'type: TEAM (default), OPEN (visible to all, for intake) or PERSONAL (only me; key auto-assigned, each call creates another). ' +
        'sourceProjectKey copies that project\'s settings (not issues). Nobody is notified.',
      inputSchema: createProjectInput,
      async handler(args) {
        return JSON.stringify(toProjectView((await client.createProject(toCreateProjectBody(createProjectInput.parse(args)))) as Record<string, unknown>));
      },
    },
    {
      name: 'add_project_member',
      app: 'project',
      kind: 'write',
      // 멤버를 추가만 한다. 이미 멤버면 409(이미 멤버입니다 — ProjectService.checkAddMember)라 같은 결과를 오류 없이 돌려주지 않으므로
      // 멱등이 아니다. 워크스페이스 밖에 닿지 않는다.
      hints: { destructive: false, idempotent: false },
      description:
        'Adds an active member (username from search_members) to a project as MEMBER by default or VIEWER; project OWNER only. Fails if already a member or for a ' +
        'PERSONAL project (AI agents only). No notice. role VIEWER = view-only (people only).',
      inputSchema: addProjectMemberInput,
      async handler(args) {
        const { projectKey, username, role } = addProjectMemberInput.parse(args);
        // 확인 카드(propose_add_project_member)와 같은 대상 판정·문구 — 없거나 비활성이면 서버를 부르지 않는다.
        const target = await requireActiveMember(client, username);
        if ('error' in target) throw new Error(target.error);
        // role 생략은 MEMBER. OWNER 부여는 스키마가 막아 확인 카드(propose_add_project_member)만 한다.
        const added = await client.addProjectMember(projectKey, { userId: target.member.userId, role: role ?? 'MEMBER' });
        // 숫자 userId 는 돌려주지 않는다(#833).
        return JSON.stringify({ projectKey, member: toProjectMemberView(added) });
      },
    },
    {
      name: 'create_project_meta',
      app: 'project',
      kind: 'write',
      // 새 항목을 추가만 한다. 같은 이름이면 서버가 409(이름 중복)라 같은 호출을 되풀이해도 같은 결과가 아니다 — 비멱등. 알림 없음.
      hints: { destructive: false, idempotent: false },
      description:
        'Creates a label, milestone, cycle or version (라벨·마일스톤·사이클·버전) by kind. Per kind (other fields rejected): label color (default GRAY); ' +
        'milestone dueDate (required), description; cycle startDate, endDate (required), goal, status PLANNED|ACTIVE|COMPLETED; version description, startDate, ' +
        'releaseDate. Dates yyyy-MM-dd. Labels: any member; milestone/cycle: OWNER or ADMIN; version: also version:manage.',
      inputSchema: createProjectMetaInput,
      async handler(args) {
        const { projectKey, kind, name, color, ...rest } = omitNulls(createProjectMetaInput.parse(args));
        assertMetaFields(kind, { color, ...rest }, 'create');
        if (kind === 'milestone' && !rest.dueDate) throw new Error('마일스톤은 dueDate(yyyy-MM-dd)가 필요합니다.');
        // WP-1316: 사이클 기간은 필수 — 서버 400(필드 오류)보다 먼저 무엇이 빠졌는지 알린다.
        if (kind === 'cycle' && (!rest.startDate || !rest.endDate)) throw new Error('사이클은 startDate·endDate(yyyy-MM-dd)가 모두 필요합니다.');
        // 서버 라벨 요청은 colorToken 이 필수다 — 색을 안 주면(빈 문자열 포함) 웹 기본값과 같은 GRAY. 다른 필드도 빈 문자열은 생략과 같다.
        const body = kind === 'label' ? { name, colorToken: labelColor(color) ?? DEFAULT_LABEL_COLOR } : { name, ...blankAs(rest, undefined) };
        return JSON.stringify(toProjectMetaView(kind, (await client.createProjectMeta(projectKey, kind, body)) as Record<string, unknown>));
      },
    },
    {
      name: 'update_project_meta',
      app: 'project',
      kind: 'write',
      // 기존 값을 덮어쓴다(이름·기한·기간 등) — 같은 입력을 다시 보내도 결과가 같다.
      hints: { destructive: true, idempotent: true },
      description:
        'Changes a label, milestone, cycle or version found by kind and current name (from get_project); newName renames. Only given fields change ' +
        '(fields as in create_project_meta); "" clears description, goal or dates. Version: status RELEASED|UNRELEASED (no-op if already), ' +
        'archived archives. Labels: OWNER or the label\'s creator; others: as creating.',
      inputSchema: updateProjectMetaInput,
      async handler(args) {
        const { projectKey, kind, name, newName, color, ...rest } = omitNulls(updateProjectMetaInput.parse(args));
        assertMetaFields(kind, { color, ...rest }, 'update');
        if (kind === 'version') return JSON.stringify(await updateVersion(client, projectKey, name, { newName, ...rest }));
        // 서버 PATCH 는 본문 전체로 덮어쓴다(빠진 설명·기간은 비워진다) — 지금 값을 읽어 준 필드만 바꾼 전체 본문을 보낸다.
        const rows = (
          kind === 'label'
            ? await client.getProjectLabels(projectKey)
            : kind === 'milestone'
              ? await client.getProjectMilestones(projectKey)
              : await client.getProjectCycles(projectKey)
        ) as ({ id: number; name: string } & Record<string, unknown>)[];
        const current = rowByName(rows, name, META_KIND_LABEL[kind]);
        // 빈 문자열은 비우기(null) — 서버 본문에서 null 이면 그 값이 지워진다. 마일스톤 기한은 서버 필수라 비울 수 없다(쓰기 전에 거부).
        const given: Record<string, unknown> = blankAs(rest, null);
        if (kind === 'milestone' && given.dueDate === null) throw new Error('마일스톤 dueDate 는 비울 수 없습니다(yyyy-MM-dd 로 바꾸세요).');
        const merged: Record<string, unknown> = { name: newName ?? current.name };
        if (kind === 'label') merged.colorToken = labelColor(color) ?? current.colorToken;
        else for (const k of META_FIELDS[kind]) merged[k] = given[k] === undefined ? current[k] : given[k];
        // WP-2308: 팀 가용량은 싣지 않는다 — 서버가 capacityMinutes 가 빠진 수정은 지금 값을 유지한다. 읽어 둔 값을 다시 보내면
        // 그사이 사람이 바꾼 가용량을 옛 값으로 덮는다(리뷰 후속 #2092).
        // WP-1316: 사이클 기간은 비울 수 없다 — 날짜 없이 만들어진 예전 사이클은 두 날짜를 함께 줘야 바뀐다(서버 400 전에 거부).
        if (kind === 'cycle' && (!merged.startDate || !merged.endDate)) {
          throw new Error('사이클 startDate·endDate 는 비울 수 없습니다 — 기간이 없는 사이클이면 두 날짜(yyyy-MM-dd)를 함께 주세요.');
        }
        return JSON.stringify(toProjectMetaView(kind, (await client.updateProjectMeta(projectKey, kind, current.id, merged)) as Record<string, unknown>));
      },
    },
  ];
}
