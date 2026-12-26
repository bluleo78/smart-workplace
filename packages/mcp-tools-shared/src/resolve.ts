// src/resolve.ts — 사람 친화 자연키(유형명/라벨명/username)를 백엔드 숫자 ID로 변환한다.
// 유형명·라벨명은 프로젝트당 UNIQUE, username 은 전역 UNIQUE 이므로 첫 매치가 곧 유일 매치다.
// 매치 실패 시 유효 목록을 담아 throw → 호출측(도구 레이어)이 그대로 전파하거나 래핑한다.
// workplace-mcp(PatApiClient)와 workplace-ai-agent(WorkplaceApiClient 어댑터) 양쪽에서 공유한다.
import type { IssueRelationTypeRow } from './tool-client.js';

/** 리졸브에 필요한 최소 구조적 인터페이스. 양쪽 앱의 API 클라이언트가 이 시그니처를 만족하면 된다. */
export interface ProjectMetaClient {
  getProjectTypes(projectKey: string): Promise<{ id: number; name: string }[]>;
  getProjectMembers(projectKey: string): Promise<{ userId: number; username: string; name?: string; role?: string; assignable?: boolean }[]>;
  getProjectLabels(projectKey: string): Promise<{ id: number; name: string; colorToken?: string }[]>;
  /** GET /projects/{key}/components — 구성요소 목록(WP-933). 보관된 것도 archived 로 함께 온다. */
  getProjectComponents(projectKey: string): Promise<ProjectComponentRow[]>;
  /** GET /projects/{key}/versions — 버전 목록(WP-888). 보관된 것도 status=ARCHIVED 로 함께 온다. */
  getProjectVersions(projectKey: string): Promise<ProjectVersionRow[]>;
  getProjectMilestones(projectKey: string): Promise<{ id: number; name: string; dueDate?: string | null; description?: string | null }[]>;
  getProjectCycles(projectKey: string): Promise<
    { id: number; name: string; status?: string; goal?: string | null; startDate?: string | null; endDate?: string | null; capacityMinutes?: number | null }[]
  >;
  /** GET /projects/{key}/fields — 커스텀 필드 정의(WP-356). options 는 SELECT·MULTI_SELECT 만. */
  getProjectFields(projectKey: string): Promise<ProjectFieldDef[]>;
  /** GET /projects/{key}/statuses — 프로젝트 상태 목록(WP-807). category 는 범주(TODO·IN_PROGRESS·DONE·CANCELED). */
  getProjectStatuses(projectKey: string): Promise<{ id: number; name: string; category: string; position: number }[]>;
  /** GET /projects/{key}/issue-templates — 이슈 템플릿 목록(WP-2312). 유형별 위치 순서로 온다. */
  getProjectIssueTemplates(projectKey: string): Promise<IssueTemplateRow[]>;
}

/** 이슈 템플릿 행(IssueTemplateResponse) — 이름 해석·get_project 표시·create_issue 채우기에 쓰는 필드만. */
export interface IssueTemplateRow {
  id: number;
  typeId: number;
  name: string;
  body: string;
  /** 없으면 null — 만들 때 우선순위를 채우지 않는다. */
  defaultPriority: string | null;
  isDefault: boolean;
  position: number;
  /** 기본 라벨 — 서버가 템플릿에 없는 라벨은 남기지 않는다(연결이 함께 지워짐). */
  labels: { id: number; name: string }[];
}

/** 프로젝트 구성요소 행(ComponentResponse) — 이름 해석·get_project 표시에 쓰는 필드만. 기본 담당자는 username 으로만 가리킨다. */
export interface ProjectComponentRow {
  id: number;
  name: string;
  archived?: boolean;
  defaultAssignee?: { username?: string | null } | null;
  /** 저장된 기본 담당자가 지금도 유효한지 — false 면 자동 지정에서 건너뛴다(WP-933). */
  defaultAssigneeValid?: boolean;
}

/** 프로젝트 버전 행(VersionResponse) — 이름 해석·get_project 표시에 쓰는 필드만(WP-888). */
export interface ProjectVersionRow {
  id: number;
  name: string;
  /** UNRELEASED·RELEASED·ARCHIVED. */
  status: string;
  releaseDate?: string | null;
}

/** 커스텀 필드 정의 행(IssueFieldDefResponse) — 이름 해석·값 검증에 쓰는 필드만. */
export interface ProjectFieldDef {
  id: number;
  name: string;
  /** TEXT·NUMBER·DATE·SELECT·MULTI_SELECT. */
  type: string;
  options?: string[] | null;
}

/**
 * 이름 → id 공통 조회. 없으면 사용 가능한 이름 목록을 담아 throw — LLM 이 그 목록으로 스스로 고칠 수 있게 한다.
 * 유형·라벨·마일스톤·사이클 리졸브가 같은 규칙(정확일치)·같은 문구를 쓰도록 한 곳에 둔다.
 */
function idByName(rows: { id: number; name: string }[], name: string, what: string): number {
  return rowByName(rows, name, what).id;
}

/** 이름 → 행(정확일치). 없으면 idByName 과 같은 문구로 throw — 행 전체가 필요한 곳(프로젝트 메타 수정의 병합, WP-356)이 쓴다. */
export function rowByName<T extends { name: string }>(rows: T[], name: string, what: string): T {
  const match = rows.find((r) => r.name === name);
  if (!match) {
    throw new Error(`${what} '${name}' 을(를) 찾을 수 없습니다. 사용 가능: ${rows.map((r) => r.name).join(', ') || '(없음)'}`);
  }
  return match;
}

/** 시스템 유형의 화면 이름 → 코드(웹 `issueTypeLabels.ts`·서버 `IssueTypeService.SYSTEM_TYPE_LABELS` 와 같은 표). */
const SYSTEM_TYPE_CODES_BY_LABEL = new Map([
  ['태스크', 'TASK'],
  ['버그', 'BUG'],
  ['스토리', 'STORY'],
  ['기타', 'CHORE'],
  ['하위 태스크', 'SUBTASK'],
  ['에픽', 'EPIC'],
  ['이니셔티브', 'INITIATIVE'], // WP-2512
]);
const SYSTEM_TYPE_CODES = new Set(SYSTEM_TYPE_CODES_BY_LABEL.values());

/**
 * 유형 이름 → typeId. 정확히 같은 이름이 먼저고, 없으면 시스템 유형만 화면 이름(「에픽」)·대소문자 무시 코드(「epic」)로 찾는다(WP-1223 —
 * 서버 목록 필터처럼 화면 이름을 받는다. 사용자 유형은 다른 이름 리졸브와 같이 정확일치뿐이다). 그래도 없으면 사용 가능 목록을 담아 throw 한다.
 */
export async function resolveTypeId(client: Pick<ProjectMetaClient, 'getProjectTypes'>, projectKey: string, typeName: string): Promise<number> {
  const rows = await client.getProjectTypes(projectKey);
  const wanted = typeName.trim();
  const code = SYSTEM_TYPE_CODES_BY_LABEL.get(wanted) ?? wanted.toUpperCase();
  const row =
    rows.find((r) => r.name === typeName) ?? (SYSTEM_TYPE_CODES.has(code) ? rows.find((r) => r.name === code) : undefined);
  return (row ?? rowByName(rows, typeName, '유형')).id;
}

/**
 * 이슈 템플릿 이름 → 그 유형의 템플릿 행(WP-2312). 템플릿은 유형에 딸려 이름이 유형 안에서만 고유하므로 typeId 로 좁힌 뒤 찾는다.
 * 없으면 그 유형에서 고를 수 있는 이름(없으면 「템플릿 없음」)을 담아 throw — 호출자가 이름을 바로 고쳐 다시 부를 수 있게.
 */
export async function resolveIssueTemplate(
  client: Pick<ProjectMetaClient, 'getProjectIssueTemplates'>,
  projectKey: string,
  typeId: number,
  typeName: string,
  templateName: string,
): Promise<IssueTemplateRow> {
  // 서버가 아직 이 API 를 모르면(롤링 배포에서 MCP 가 먼저 뜸) 날것의 HTTP 오류 대신 template 없이 만들라는 안내를 낸다.
  const all = await client.getProjectIssueTemplates(projectKey).catch((e: unknown) => {
    throw new Error(`이슈 템플릿 목록을 읽지 못했습니다 — template 없이 만드세요: ${e instanceof Error ? e.message : String(e)}`);
  });
  const rows = all.filter((t) => t.typeId === typeId);
  // 앞뒤 공백은 무시한다(resolveTypeId 와 같은 관용) — LLM 입력의 공백 때문에 이름이 안 맞는 일을 막는다.
  const wanted = templateName.trim();
  const found = rows.find((t) => t.name === wanted);
  if (found) return found;
  const names = rows.map((t) => t.name);
  throw new Error(
    names.length > 0
      ? `유형 '${typeName}' 에 템플릿 '${wanted}' 이(가) 없습니다. 사용 가능: ${names.join(', ')}`
      : `유형 '${typeName}' 에는 이슈 템플릿이 없습니다 — template 없이 만드세요.`,
  );
}

/**
 * 관계 유형 입력(코드 또는 이름) → 유형 행(WP-887). 앞뒤 공백은 무시한다.
 * 찾는 순서(서버 `resolveByCodeOrName`·가져오기와 같은 규칙 + 마지막 관용 한 단계):
 *  1) 코드 정확 일치(`RELATES`) — 기본 유형은 코드로 부르는 게 정식이다.
 *  2) 이름 대소문자 무시 일치 — 서버가 이름 중복을 대소문자 무시로 막으므로 한 행만 걸린다. 코드보다 뒤지만 「대소문자 무시 코드」보다는 앞이라,
 *     `relates` 처럼 코드와 철자만 같은 이름의 사용자 정의 유형도 정확한 이름으로 부를 수 있다.
 *  3) 코드 대소문자 무시 일치(`relates` → RELATES) — LLM 이 소문자로 쓴 코드를 받아 주는 관용 단계. 서버가 받는 입력(1·2)은 서버와 같은 행으로 풀린다.
 * 없으면 쓸 수 있는 이름 목록을 담아 throw 해 LLM 이 스스로 고치게 하고(다른 리졸브와 같은 규칙), 숨긴 유형은 새로 걸 수 없다고 거절한다(숨긴 유형의
 * 기존 관계는 그대로 보이지만 화면·MCP 로는 더 못 건다).
 */
export function resolveRelationType(types: IssueRelationTypeRow[], input: string): IssueRelationTypeRow {
  const wanted = input.trim();
  const lower = wanted.toLowerCase();
  const found =
    types.find((t) => t.code === wanted) ??
    types.find((t) => t.name.toLowerCase() === lower) ??
    types.find((t) => t.code?.toLowerCase() === lower);
  if (!found) {
    const usable = types.filter((t) => !t.hidden).map((t) => t.code ?? t.name);
    throw new Error(`관계 유형 '${input}' 을(를) 찾을 수 없습니다. 사용 가능: ${usable.join(', ') || '(없음)'}`);
  }
  if (found.hidden) throw new Error(`관계 유형 '${input}' 은(는) 숨겨져 있어 새로 걸 수 없습니다.`);
  return found;
}

/** 이슈 상태 범주(WP-807) — 프로젝트 상태는 모두 이 넷 중 하나에 속한다. 도구의 status 값이 이 중 하나면 범주로 본다. */
export const ISSUE_STATUS_CATEGORIES = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELED'] as const;

/** 값이 범주인지 — 대소문자·앞뒤 공백 무시. 범주를 이름보다 먼저 보므로 'DONE' 이라는 이름의 상태가 있어도 범주로 해석한다. */
const asCategory = (token: string): string | undefined => {
  const upper = token.trim().toUpperCase();
  return (ISSUE_STATUS_CATEGORIES as readonly string[]).includes(upper) ? upper : undefined;
};

/**
 * 상태 CSV → 범주·이름(WP-807). 대문자로 맞춘 토큰이 범주면 범주, 아니면 상태 이름(원문 trim). 빈 토큰은 버린다.
 * list_issues 가 범주는 서버 status, 이름은 statusName 으로 나눠 보낼 때 쓴다.
 */
export function splitStatusTokens(csv: string): { categories: string[]; names: string[] } {
  const categories: string[] = [];
  const names: string[] = [];
  for (const raw of csv.split(',')) {
    const token = raw.trim();
    if (!token) continue;
    const category = asCategory(token);
    if (category) categories.push(category);
    else names.push(token);
  }
  return { categories, names };
}

/**
 * update_issue 의 status 값 → PATCH 본문 조각(WP-870). 범주면 { status } — 서버가 범주 기본 상태로 옮긴다(이미 그 범주면 유지).
 * 그 밖의 값은 프로젝트 상태 이름으로 보고 { statusName } — 이름 해석(대소문자·공백 무시)과 모르는 이름 거절(사용 가능 목록을 담은 400)은
 * 서버가 한다. 여기서 상태 목록을 조회하지 않아 호출 한 번이 줄고, 이름 규칙이 서버 한 곳에만 있다.
 */
export function resolveStatusPatch(status: string): { status: string } | { statusName: string } {
  const category = asCategory(status);
  return category ? { status: category } : { statusName: status.trim() };
}

/**
 * 상태 이름이 프로젝트에 없으면 거절 문구, 있으면 null(update_issue 가 쓰기 전에 확인할 때만). 서버 해석과 같이 대소문자·앞뒤 공백을 무시한다.
 * 보통은 서버가 내용 PATCH 에서 확인하므로 부르지 않는다 — 내용 PATCH 보다 먼저 써야 하는 것(첨부·드라이브 링크)이 있을 때만 쓴다.
 */
export async function unknownStatusMessage(
  client: Pick<ProjectMetaClient, 'getProjectStatuses'>,
  projectKey: string,
  name: string,
): Promise<string | null> {
  const rows = await client.getProjectStatuses(projectKey);
  const key = name.trim().toLowerCase();
  if (rows.some((r) => r.name.trim().toLowerCase() === key)) return null;
  return `상태 '${name}' 을(를) 찾을 수 없습니다. 사용 가능: ${rows.map((r) => r.name).join(', ') || '(없음)'}`;
}

/** 호출자 본인 조회(GET /auth/me) — 담당자 "me" 를 호출자로 치환하거나, 부른 계정이 AI 인지(kind) 볼 때 쓴다. */
export interface CurrentUserClient {
  getMe(): Promise<{ id: number; username: string; kind?: string }>;
}

/** 담당자 리졸브에 필요한 클라이언트 — 프로젝트 멤버 + 호출자 조회. */
export type AssigneeResolverClient = Pick<ProjectMetaClient, 'getProjectMembers'> & CurrentUserClient;

/** 담당자 값이 "me"(호출자 본인) 별칭인지 — list_issues 의 assignee="me" 와 같은 어휘. 대소문자·앞뒤 공백 무시. */
export const isMeAlias = (u: string) => u.trim().toLowerCase() === 'me';

/**
 * username 배열 → userId 배열. 하나라도 없으면 사용 가능한 username 을 담아 throw.
 * WP-53: "me" 는 호출자 본인(PAT 소유자 / X-On-Behalf-Of 대리 대상)으로 치환한다 — LLM 이 사용자의 username 을 몰라도
 * "나에게 할당해줘"를 처리하게 한다. 이슈 이벤트 경로(에이전트 신원)에서는 에이전트 자신이 된다. 호출자 조회는 "me" 가 있을 때만 한다.
 */
export async function resolveAssigneeIds(
  client: AssigneeResolverClient,
  projectKey: string,
  usernames: string[],
): Promise<number[]> {
  const [members, me] = await Promise.all([
    client.getProjectMembers(projectKey),
    usernames.some(isMeAlias) ? client.getMe() : undefined,
  ]);
  // 본인은 userId 로 한 번만 매칭한다. 멤버가 아니면 일반 "사용 가능 목록" 대신 본인 지정 불가 사유를 알린다.
  const self = me && members.find((x) => x.userId === me.id);
  if (me && !self) {
    throw new Error(`현재 사용자 '${me.username}' 은(는) 프로젝트 ${projectKey} 의 멤버가 아니라 담당자로 지정할 수 없습니다.`);
  }
  const ids = usernames.map((u) => {
    if (self && isMeAlias(u)) return self.userId;
    const m = members.find((x) => x.username === u);
    if (!m) {
      throw new Error(
        `멤버 '${u}' 을(를) 찾을 수 없습니다. 사용 가능 username: ${members
          .map((x) => x.username)
          .join(', ')}`,
      );
    }
    return m.userId;
  });
  // 기존 담당자 + "me" 를 함께 넘길 때 본인이 이미 담당자면 같은 id 가 두 번 나온다 — 순서를 지키며 중복 제거.
  return [...new Set(ids)];
}

/** 새 라벨 기본 색 — 웹 라벨 관리·create_project_meta·서버 이름 라벨 생성의 기본값과 같다. */
export const DEFAULT_LABEL_COLOR = 'GRAY';

/** 서버 라벨 이름 상한(label.name VARCHAR(40)) — 서버 normalizeNames 의 name.length() 와 같은 UTF-16 단위(JS length)로 센다(WP-2662). 쓰기 전에 걸러 update_issue 가 일부만 저장되지 않게 한다. */
const LABEL_NAME_MAX = 40;

/**
 * 라벨·구성요소 이름 비교용 정규화 — 서버 SingleLineTitles.normalize 의 TS 포트(WP-2657 NFC, WP-2662 나머지 규칙).
 * 서버가 저장·비교하는 이름과 같은 키를 만들어, NFD 한글·보이지 않는 문자·줄바꿈이 섞인 입력이 서버와 다른 라벨로 판정돼
 * 떼기가 무시되거나 「새로 만들 라벨」로 잘못 보고되지 않게 한다.
 */
const normName = (x: string): string => {
  // 1) NFC, 2) 양방향 제어 문자 제거, 3) 제어 문자(줄바꿈·탭 등)·줄/문단 구분자 연속을 공백 하나로.
  const oneLine = x
    .normalize('NFC')
    .replace(/[\u202A-\u202E\u2066-\u2069]/gu, '')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ');
  // 4) 앞뒤의 보이지 않는 문자는 양 끝에서만 코드 포인트 단위로 훑어 뗀다(정규식 `^X+|X+$` 의 제곱 시간 방지 — 서버 InvisibleChars 와 같은 이유).
  //    서버 stripEdges 의 U+0085 꼬리 특례(옛 정규식 `$` 호환)는 옮기지 않는다: U+0085 는 제어 문자라 3) 에서 이미 공백이 되어 뗀다.
  let start = 0;
  let end = oneLine.length;
  while (start < end) {
    const cp = oneLine.codePointAt(start)!;
    if (!isInvisibleCp(cp)) break;
    start += cp > 0xffff ? 2 : 1;
  }
  while (end > start) {
    const cp = oneLine.codePointAt(end - 1 - (isLowSurrogateAt(oneLine, end - 1) ? 1 : 0))!;
    if (!isInvisibleCp(cp)) break;
    end -= cp > 0xffff ? 2 : 1;
  }
  const trimmed = oneLine.slice(start, end);
  // 5) 그려지는 글자가 하나도 없으면(결합 문자만 남은 경우 포함) 빈 이름 — 서버 PersonNames.VISIBLE 과 같은 범위.
  return VISIBLE_CHAR.test(trimmed) ? trimmed : '';
};

/** 보이지 않는 문자 공통 범위 — \p{Z}, \p{Cf}, 한글 채움 문자, 점자 빈칸. INVISIBLE_CP·VISIBLE_CHAR 가 함께 써서 둘이 어긋나지 않게 한다. */
const INVISIBLE_CLASS = String.raw`\p{Z}\p{Cf}\u115F\u1160\u3164\uFFA0\u2800`;
/** 서버 InvisibleChars.isInvisible 과 같은 범위 — ASCII 공백류 + 공통 범위(WP-2662). */
const INVISIBLE_CP = new RegExp(String.raw`^[\t\n\v\f\r ${INVISIBLE_CLASS}]$`, 'u');
const isInvisibleCp = (cp: number): boolean => INVISIBLE_CP.test(String.fromCodePoint(cp));
/** i 위치가 서로게이트 쌍의 뒤쪽 절반이고 앞이 앞쪽 절반인지 — 뒤에서 코드 포인트 단위로 훑을 때 쓴다. */
export const isLowSurrogateAt = (s: string, i: number): boolean => {
  const c = s.charCodeAt(i);
  const p = i > 0 ? s.charCodeAt(i - 1) : 0;
  return c >= 0xdc00 && c <= 0xdfff && p >= 0xd800 && p <= 0xdbff;
};
/** 서버 PersonNames.VISIBLE — 보이지 않는 문자·제어 문자·홀로 그려지지 않는 결합 문자(\p{Mn}·\p{Me})가 아닌 글자 하나. */
const VISIBLE_CHAR = new RegExp(String.raw`[^\s\p{Cc}\p{Mn}\p{Me}${INVISIBLE_CLASS}]`, 'u');
/** 화면에 그려지는 글자가 하나라도 있는지 — 확인 카드가 빈 줄로 보일 제목을 가려낸다(WP-3627). */
export const hasVisibleChar = (s: string): boolean => VISIBLE_CHAR.test(s);

/** 대소문자를 무시하는 이름 비교 키(WP-2657) — normName 뒤 소문자(서버 유일 제약 lower(name) 과 같은 기준). 새로 만들 라벨 이름이 같은지 비교할 때 쓴다. */
export const nameKey = (x: string) => normName(x).toLowerCase();

/** 오류 문구용 표기 — 보이지 않는 문자·제어 문자를 \uXXXX 로 드러내 겹친 행들이 어떻게 다른지 보이게 한다(일반 공백은 그대로). */
const showName = (s: string): string =>
  s.replace(new RegExp(String.raw`[\p{Cc}${INVISIBLE_CLASS}]`, 'gu'), (c) =>
    c === ' ' ? c : `\\u${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
  );

/**
 * 프로젝트 행(라벨·구성요소)을 요청 이름으로 찾는 조회기(WP-2662). 순서:
 * 1) 다듬기 전 원래 이름의 소문자가 저장 이름 소문자와 같은 행 — get_issue_detail 에서 옮긴 「bug\u200b」 가 「Bug」 가 아니라 그 행을 가리키게,
 * 2) 다듬은 이름(normName)의 소문자가 저장 이름 소문자와 같은 행 — 서버 LabelService.resolveNames 의 lower(name) 조회와 같다,
 * 3) 없을 때만 저장 이름도 다듬은 키로 찾는다 — 옛 경로로 다듬지 않고 저장된 행을 찾으려는 **MCP 만의 후퇴**다(서버 조회에는 없다).
 *    다듬은 키가 둘 이상의 행에 겹치면 어느 것인지 알 수 없어, 겹친 행을 밝혀 거절한다(없는 이름으로 다뤄 엉뚱하게 만들거나 무시하지 않게).
 */
function nameLookup<T extends { name: string }>(rows: T[], kind: string): (raw: string, name: string) => T | undefined {
  const exact = new Map<string, T>();
  for (const r of rows) if (!exact.has(r.name.toLowerCase())) exact.set(r.name.toLowerCase(), r);
  // 다듬은 키 묶음은 정확한 이름이 빗나갔을 때만 만든다 — 대부분의 조회는 정확히 맞아 모든 행을 normName 할 필요가 없다.
  let loose: Map<string, T[]> | undefined;
  return (raw, name) => {
    const hit = exact.get(raw.toLowerCase()) ?? exact.get(name.toLowerCase());
    if (hit) return hit;
    if (!loose) {
      loose = new Map();
      for (const r of rows) {
        const k = nameKey(r.name);
        loose.set(k, [...(loose.get(k) ?? []), r]);
      }
    }
    const group = loose.get(name.toLowerCase()) ?? [];
    if (group.length > 1) {
      throw new Error(
        `${kind} '${showName(raw)}' 와 맞는 ${kind}이(가) 여럿입니다: ${group.map((r) => showName(r.name)).join(', ')} — 정확한 이름으로 다시 주세요.`,
      );
    }
    return group[0];
  };
}

/**
 * 이슈에 붙일 라벨 이름 → 요청 본문 조각(WP-394). 미리 읽은 프로젝트 라벨(existing)에 있는 이름은 labelIds 로, 없는 이름만 labelNames 로 나눈다 —
 * 없는 라벨은 서버가 이슈 쓰기와 같은 트랜잭션에서 만든다(쓰기가 실패하면 라벨도 남지 않는다).
 * 있는 라벨을 id 로 보내는 이유: labelNames 를 모르는 구버전 API(롤링 배포)가 그 필드를 무시해도 기존 라벨이 지워지지 않게.
 * created(= 새로 만들 이름)는 오타로 생긴 라벨을 호출자가 알아챌 수 있게 결과에 싣는다. 이름은 대소문자를 무시해 맞춘다 — 「bug」 는 있는 「Bug」 를
 * 쓴다(서버 유일 제약 lower(name) 과 같은 기준, WP-911). 같은 라벨로 풀리는 이름·대소문자만 다른 새 이름은 하나로 친다(처음 표기).
 * lenient(뗄 이름, WP-2662): 다듬어 빈 이름은 거절하지 않고 created(= 호출자가 ignored 로 보고)로 돌린다 — 뗄 이름 하나 때문에 같은 호출의
 * 다른 변경까지 버리지 않게. 길이 검사도 하지 않는다(없는 이름은 어차피 무시된다).
 */
export function splitLabelNames(
  labelNames: string[],
  existing: { id: number; name: string }[],
  { lenient = false }: { lenient?: boolean } = {},
): { ids: number[]; created: string[] } {
  const find = nameLookup(existing, '라벨');
  const ids: number[] = [];
  const created: string[] = [];
  const seenCreated = new Set<string>();
  for (const raw of labelNames) {
    const name = normName(raw);
    if (name.length === 0) {
      if (!lenient) throw new Error('라벨 이름이 비어 있습니다.');
      created.push(raw);
      continue;
    }
    const row = find(raw, name);
    if (row) {
      if (!ids.includes(row.id)) ids.push(row.id);
      continue;
    }
    if (!lenient && name.length > LABEL_NAME_MAX) throw new Error(`라벨 이름은 ${LABEL_NAME_MAX}자 이하여야 합니다: '${name}'`);
    if (!seenCreated.has(name.toLowerCase())) {
      seenCreated.add(name.toLowerCase());
      created.push(name);
    }
  }
  return { ids, created };
}

/** 도구 결과에 붙일 createdLabels — 새로 만든 라벨이 있을 때만 키를 싣는다. */
export function createdLabelsField(part: { created: string[] } | undefined): { createdLabels?: string[] } {
  return part?.created.length ? { createdLabels: part.created } : {};
}

/**
 * 구성요소 이름 → id 분류(WP-933). 라벨(splitLabelNames)과 달리 없는 이름을 만들지 않는다 — 구성요소는 OWNER 가 관리하는 목록이라 오타가 새 항목이 되면 안 된다.
 * 서버와 같은 규칙(normName — NFC·보이지 않는 문자·줄바꿈 정리)으로 다듬은 뒤 대소문자를 무시해 비교하며(서버 유일 제약 lower(name) 과 같은 기준), 대소문자만 다른 이름은 처음 표기 하나로 친다.
 * 없는 이름은 unknown, 보관된 구성요소는 archived 로 나눠 ids 에 넣지 않는다 — 호출자가 어느 쪽이든 쓰기 전에 거절할 수 있게.
 */
export function resolveComponentNames(
  names: string[],
  existing: ProjectComponentRow[],
  kind = '구성요소',
): { ids: number[]; unknown: string[]; archived: string[] } {
  // 서버와 같은 규칙(normName)으로 다듬고, 라벨과 같은 조회기로 원래 이름 → 다듬은 이름 → 다듬은 키 순으로 찾는다(WP-2662).
  const find = nameLookup(existing, kind);
  const ids: number[] = [];
  const unknown: string[] = [];
  const archived: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = normName(raw);
    if (name.length === 0) throw new Error(`${kind} 이름이 비어 있습니다.`);
    const row = find(raw, name);
    // 같은 행·대소문자만 다른 없는 이름은 처음 표기 하나로 친다.
    // 행 키와 없는 이름 키는 머리(id:·name:)로 나눈다 — 없는 이름 '#5' 가 행 5 의 키와 겹쳐 빠지지 않게.
    const key = row ? `id:${row.id}` : `name:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!row) unknown.push(name);
    else if (row.archived) archived.push(name);
    else ids.push(row.id);
  }
  return { ids, unknown, archived };
}

/**
 * 구성요소 이름 → id 목록. 없는 이름이면 쓸 수 있는(보관 안 된) 이름 목록을 담아 throw 하고(LLM 이 스스로 고친다), 보관된 이름은 새로 붙일 수 없다고 throw 한다.
 * allowArchivedIds 는 이 이슈에 이미 붙어 있는 보관 구성요소 id — update_issue 가 전체 교체라 그것을 빼먹지 않고 다시 보내야 하므로 통과시킨다(서버도 유지는 허용).
 */
export function resolveComponentIds(names: string[], existing: ProjectComponentRow[], allowArchivedIds: ReadonlySet<number> = new Set()): number[] {
  const usable = existing.filter((c) => !c.archived).map((c) => c.name);
  const part = resolveComponentNames(names, existing.map((c) => ({ ...c, archived: c.archived && !allowArchivedIds.has(c.id) })));
  if (part.unknown.length) {
    throw new Error(`구성요소 '${part.unknown[0]}' 을(를) 찾을 수 없습니다. 사용 가능: ${usable.join(', ') || '(없음)'}`);
  }
  if (part.archived.length) {
    throw new Error(`구성요소 '${part.archived[0]}' 은(는) 보관되어 새로 붙일 수 없습니다. 사용 가능: ${usable.join(', ') || '(없음)'}`);
  }
  return part.ids;
}

/**
 * 버전 이름 → id 분류(WP-888). 구성요소와 같은 규칙(NFC·대소문자 무시·중복 하나로)이고 보관(status=ARCHIVED)만 다르다.
 * 요청 이름을 normName 으로 다듬는 것은 서버 버전 저장(Create/UpdateVersionRequest 의 SingleLineTitles.normalize)과 같은 규칙이다.
 * allowArchivedIds 는 이 이슈에 같은 종류로 이미 붙어 있는 보관 버전 id — 유지는 허용이라 archived 로 치지 않는다.
 */
export function resolveVersionNames(
  names: string[],
  existing: ProjectVersionRow[],
  options: { allowArchivedIds?: ReadonlySet<number> } = {},
): { ids: number[]; unknown: string[]; archived: string[] } {
  const allow = options.allowArchivedIds ?? new Set<number>();
  const rows = existing.map((v) => ({ id: v.id, name: v.name, archived: v.status === 'ARCHIVED' && !allow.has(v.id) }));
  // 오류 문구의 종류 이름도 「버전」으로 — 모호 오류처럼 종류가 두 번 들어가는 문구도 맞게 나온다(WP-2662).
  return resolveComponentNames(names, rows, '버전');
}

/** 버전 이름 → id 목록. 없는 이름이면 쓸 수 있는(보관 안 된) 목록을 담아 throw, 새로 붙일 보관 버전도 throw — 쓰기 전에 실패시키려는 것(WP-888). */
export function resolveVersionIds(names: string[], existing: ProjectVersionRow[], allowArchivedIds?: ReadonlySet<number>): number[] {
  const usable = existing.filter((v) => v.status !== 'ARCHIVED').map((v) => v.name);
  const part = resolveVersionNames(names, existing, { allowArchivedIds });
  if (part.unknown.length) throw new Error(`버전 '${part.unknown[0]}' 을(를) 찾을 수 없습니다. 사용 가능: ${usable.join(', ') || '(없음)'}`);
  if (part.archived.length) throw new Error(`버전 '${part.archived[0]}' 은(는) 보관되어 새로 붙일 수 없습니다. 사용 가능: ${usable.join(', ') || '(없음)'}`);
  return part.ids;
}

/**
 * list_issues 의 fixVersion·affectsVersion 이름 CSV → 서버 쿼리 토큰 CSV(WP-888). "none" 은 그대로, 나머지 이름은 id 로 바꾼다 —
 * 서버는 숫자 토큰을 id 로 보므로 이름이 "2026"·"10" 인 버전은 이름으로 찾을 수 없어서다. 거르는 것이라 보관 버전도 허용한다.
 * 이름 해석은 프로젝트 스코프라 projectKey 가 있을 때만 한다 — 프로젝트 없는 교차 검색은 이름을 그대로 넘긴다(숫자 이름은 서버가 id 로 읽는 한계).
 * 없는 이름은 조회 전에 사용 가능 목록과 함께 throw 한다.
 */
export async function resolveVersionFilter(
  client: Pick<ProjectMetaClient, 'getProjectVersions'>,
  projectKey: string | undefined,
  csv: string,
): Promise<string> {
  const tokens = csv.split(',').map((t) => t.trim()).filter(Boolean);
  const names = tokens.filter((t) => t.toLowerCase() !== 'none');
  if (!projectKey || names.length === 0) return csv;
  const existing = await client.getProjectVersions(projectKey);
  // 거르기라 보관 버전도 된다 — 보관 id 를 모두 허용 집합에 넣어 archived 로 치지 않게 한다.
  const allowArchived = new Set(existing.filter((v) => v.status === 'ARCHIVED').map((v) => v.id));
  const part = resolveVersionNames(names, existing, { allowArchivedIds: allowArchived });
  if (part.unknown.length) {
    throw new Error(`버전 '${part.unknown[0]}' 을(를) 찾을 수 없습니다. 사용 가능: ${existing.map((v) => v.name).join(', ') || '(없음)'}`);
  }
  const ids = [...part.ids.map(String)];
  return tokens.some((t) => t.toLowerCase() === 'none') ? [...ids, 'none'].join(',') : ids.join(',');
}

/** 마일스톤 이름 → milestoneId(#854). */
export async function resolveMilestoneId(client: ProjectMetaClient, projectKey: string, name: string): Promise<number> {
  return idByName(await client.getProjectMilestones(projectKey), name, '마일스톤');
}

/** 사이클 이름 배열 → cycleId 배열(#854). */
export async function resolveCycleIds(client: ProjectMetaClient, projectKey: string, names: string[]): Promise<number[]> {
  const cycles = await client.getProjectCycles(projectKey);
  return names.map((n) => idByName(cycles, n, '사이클'));
}

/** 마일스톤 이름 CSV → 서버 milestone 쿼리(id CSV, WP-356). 서버도 이름을 해석하지만(WP-735) 여기서 먼저 해석해 프로젝트별 안내 문구로 되묻는다. */
export async function resolveMilestoneFilter(
  client: Pick<ProjectMetaClient, 'getProjectMilestones'>,
  projectKey: string | undefined,
  csv: string,
): Promise<string> {
  if (!projectKey) throw new Error('마일스톤 이름으로 거르려면 projectKey 를 함께 지정하세요.');
  const milestones = await client.getProjectMilestones(projectKey);
  return csv
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((n) => String(idByName(milestones, n, '마일스톤')))
    .join(',');
}

/** 커스텀 필드 이름 → 정의(WP-356). 없으면 사용 가능한 필드 이름을 담아 throw. */
export function fieldDefByName(defs: ProjectFieldDef[], name: string): ProjectFieldDef {
  const def = defs.find((d) => d.name === name);
  if (!def) throw new Error(`커스텀 필드 '${name}' 을(를) 찾을 수 없습니다. 사용 가능: ${defs.map((d) => d.name).join(', ') || '(없음)'}`);
  return def;
}

/**
 * 커스텀 필드 값 → 서버가 받는 JSON 값(WP-356). 쓰기 전에 모양과 선택지를 확인해 실패를 미리 드러낸다(서버도 같은 검증을 한다).
 * TEXT·DATE·SELECT 는 문자열, NUMBER 는 숫자(숫자 문자열도 받는다), MULTI_SELECT 는 문자열 배열. 선택지 밖 값은 사용 가능 목록을 담아 throw.
 */
export function toFieldValue(def: ProjectFieldDef, value: unknown): string | number | string[] {
  const options = def.options ?? [];
  const checkOption = (v: string) => {
    if (!options.includes(v)) throw new Error(`필드 '${def.name}' 에 없는 선택지 '${v}' 입니다. 사용 가능: ${options.join(', ') || '(없음)'}`);
    return v;
  };
  switch (def.type) {
    case 'NUMBER': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (!Number.isFinite(n)) throw new Error(`필드 '${def.name}' 는 숫자 필드입니다: ${JSON.stringify(value)}`);
      return n;
    }
    case 'MULTI_SELECT': {
      const arr = Array.isArray(value) ? value : [value];
      return arr.map((v) => checkOption(String(v)));
    }
    case 'SELECT':
      return checkOption(String(value));
    case 'DATE':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`필드 '${def.name}' 는 날짜 필드입니다(yyyy-MM-dd): ${JSON.stringify(value)}`);
      }
      return value;
    default:
      return String(value);
  }
}

/**
 * list_issues 의 cycle CSV → 서버 cycle 쿼리 토큰 CSV(WP-176). none → "none"(사이클 연결 전무), backlog → "null"(진행 중·예정 밖),
 * active → 진행 중 사이클 id 들, 그 외는 사이클 이름 → id. 이름·active 는 프로젝트 스코프라 projectKey 가 필요하다.
 * 서버는 해석 못 한 토큰을 조용히 버려 필터가 빠진 결과를 주므로, 해석 불가(없는 이름·활성 사이클 없음)는 여기서 throw 한다.
 */
export async function resolveCycleFilter(
  client: Pick<ProjectMetaClient, 'getProjectCycles'>,
  projectKey: string | undefined,
  csv: string,
): Promise<string> {
  const tokens = csv.split(',').map((t) => t.trim()).filter(Boolean);
  const isSpecial = (t: string) => ['none', 'backlog'].includes(t.toLowerCase());
  // 프로젝트 사이클 조회는 이름·active 토큰이 있을 때만, 한 번 한다.
  let cycles: Awaited<ReturnType<typeof client.getProjectCycles>> = [];
  if (!tokens.every(isSpecial)) {
    if (!projectKey) throw new Error('사이클 이름·active 로 거르려면 projectKey 를 함께 지정하세요.');
    cycles = await client.getProjectCycles(projectKey);
  }
  const out: string[] = [];
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === 'none') out.push('none');
    else if (lower === 'backlog') out.push('null');
    else if (lower === 'active') {
      const active = cycles.filter((c) => c.status === 'ACTIVE');
      if (!active.length) {
        throw new Error(
          `프로젝트 ${projectKey} 에 진행 중(활성) 사이클이 없습니다. 사이클: ${cycles.map((c) => `${c.name}(${c.status})`).join(', ') || '(없음)'}`,
        );
      }
      out.push(...active.map((c) => String(c.id)));
    } else out.push(String(idByName(cycles, tok, '사이클')));
  }
  return out.join(',');
}

/** 담당자 값이 "any"(담당자 조건 없음, WP-176)인지 — list_issues 기본값과 export_issues 가 같은 판정을 쓴다. */
export function isAnyAssignee(assignee?: string): boolean {
  return assignee?.trim().toLowerCase() === 'any';
}

/**
 * 이슈 목록 조회의 assignee 기본값(#841). assignee·reporter 가 둘 다 없을 때만 "me"(내 담당) —
 * reporter 만 준 "내가 만든" 조회에 담당 조건이 끼면 교집합이 되어 결과가 줄어든다.
 * ai-agent·workplace-mcp 의 list_issues 가 같은 규칙을 쓰도록 공유한다.
 */
export function defaultListAssignee(p: {
  assignee?: string;
  reporter?: string;
  watching?: boolean;
  parent?: string;
  mentionsMe?: boolean;
  sourceKey?: string;
  mrState?: string;
  projectKey?: string;
  projectKeys?: string[];
}): string | undefined {
  // WP-176: "any" 는 담당자 조건 없음 — 기본값 "me" 를 끄고 프로젝트 전체 이슈를 대상으로 한다.
  if (isAnyAssignee(p.assignee)) return undefined;
  // WP-356: 워치 중 이슈·특정 부모의 하위 이슈는 담당자와 무관한 질문이다 — 기본 "me" 가 끼면 내 담당분만 남는다.
  // WP-719: 나를 멘션한 이슈도 담당이 아닌 이슈에서 받은 지시를 찾는 조회라 같다.
  // WP-1239: 원본 키로 찾기도 담당과 무관하다 — 가져온 이슈를 원래 키로 찾는 조회. 빈 키는 서버가 거르지 않으므로 기본 "me" 를 그대로 둔다.
  // WP-2342: MR 상태로 거르는 조회(예: 머지된 이슈)도 담당과 무관하다 — sourceKey 와 같이 빈 값은 서버가 거르지 않으므로 기본 "me" 를 둔다.
  // WP-2316: 여러 프로젝트(projectKeys)를 고른 조회는 「그 프로젝트들의 이슈」를 묻는 것이라 기본 "me" 를 끈다 — 붙이면 내 담당분만 남는다.
  // projectKey 가 함께 오면 projectKeys 는 무시되므로(projectKey 우선) 기본값도 projectKey 만 준 조회와 같게 둔다.
  const multiProject = !p.projectKey && (p.projectKeys?.length ?? 0) > 0;
  return p.assignee ?? (p.reporter || p.watching || p.parent || p.mentionsMe || p.sourceKey?.trim() || p.mrState?.trim() || multiProject ? undefined : 'me');
}
