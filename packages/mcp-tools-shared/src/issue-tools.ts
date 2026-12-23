// src/issue-tools.ts — 두 앱 공유 이슈 도구 15종(WP-2444: update_review_notes 추가, WP-2356: create_issue_template 추가, WP-800: claim_issue 추가, WP-421: watch_issue·unwatch_issue 를 watch_issue 하나로 합침). 핸들러는 IssueToolClient(issueKey 기준)만 호출.
import { LOCKED_DRIVE_LINK_VIEW } from './drive-link-view.js';
import { LINK_RULE_AUTOLINK } from './link-rule.js';
import { normalizeTimezone } from './calendar-tools.js';
import { dropEmpty } from './compact.js';
import { errText, parseIssueKey } from './parse.js';
import { MAX_ESTIMATE_MINUTES, MAX_WORKLOG_MINUTES, parseDuration, todayKst } from './duration.js';
import type { SharedTool } from './mcp-tool.js';
import { ISSUE_DETAIL_COMMENT_HARD_LIMIT, ISSUE_DETAIL_COMMENT_LIMIT, ISSUE_DETAIL_HISTORY_LIMIT, normalizeIssueDetail, toDevelopmentView, toInitiativeView } from './issue-detail.js';
import { toAgentWorkView } from './agent-work-view.js';
import { labelNames, toAuthorView, toPeopleView, toSeoulIso, typeName } from './issue-view.js';
import { findMemberByUsername } from './member-tools.js';
import { toIssueListItem } from './project-tools.js';
import { ISSUE_BODY_MAX_LENGTH, issuePriorityInput } from './schemas.js';
import { applyWikiEditsWithCount } from './wiki-edit.js';
import {
  createdLabelsField,
  fieldDefByName,
  isMeAlias,
  resolveComponentIds,
  resolveComponentNames,
  resolveVersionIds,
  resolveVersionNames,
  splitLabelNames,
  nameKey,
  resolveAssigneeIds,
  resolveCycleIds,
  resolveMilestoneId,
  resolveRelationType,
  resolveStatusPatch,
  resolveIssueTemplate,
  resolveTypeId,
  toFieldValue,
  unknownStatusMessage,
} from './resolve.js';
import {
  addCommentInput,
  addIssueRelationInput,
  claimIssueInput,
  createIssueTemplateInput,
  createIssueInput,
  linkIssuesInput,
  editCommentInput,
  getIssueChatInput,
  addIssueChatInput,
  getIssueDetailInput,
  removeIssueRelationInput,
  reportAgentWorkInput,
  updateReviewNotesInput,
  updateIssueInput,
  watchIssueInput,
} from './schemas.js';
import { linkMentions, resolveMentionTokens } from './messaging-tools.js';
import type { IssueRelationTypeRow, IssueRow, IssueToolClient } from './tool-client.js';

/** 템플릿 이름·본문 최대 길이(서버 SaveIssueTemplateRequest 의 @Size — UTF-16 길이 기준, 웹 TEMPLATE_NAME_MAX·TEMPLATE_BODY_MAX 와 같다). */
const TEMPLATE_NAME_MAX = 60;
const TEMPLATE_BODY_MAX = 20000;

/** UTF-16 길이 max 이하로 자르되 서로게이트 쌍(이모지 등)을 반으로 끊지 않는다. */
function truncateUtf16(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  // 자른 뒤 끝 공백이 남으면 서버가 trim 해 이름이 달라 보이므로 한 번 더 뗀다.
  return out.trimEnd();
}

/** 첨부 텍스트 추출 상태 → {status, totalChars?, reason?} — truncated·reasonCode 같은 내부 값은 AI 에 필요 없어 뺀다. */
function toExtractionView(extraction: unknown) {
  if (!extraction || typeof extraction !== 'object') return undefined;
  const e = extraction as Record<string, unknown>;
  return dropEmpty({ status: e.status, totalChars: e.totalChars, reason: e.reason });
}

/** 이슈 챗 메시지 → LLM 뷰(WP-373). 숫자 사용자 id(#833)·멘션·드라이브 링크 원형은 빼고, 첨부는 read_file(issue_chat) 입력 이름으로 바꾼다. */
function toIssueChatMessageView(m: Record<string, unknown>) {
  const deleted = m.deleted === true;
  const attachments = Array.isArray(m.attachments) ? (m.attachments as Record<string, unknown>[]) : [];
  return dropEmpty({
    id: m.id,
    author: toAuthorView(m.authorUsername, m.authorName, m.authorKind),
    // 삭제된 글은 서버가 본문 자리에 "(삭제됨)" 을 채우므로 body 를 빼고 deleted 만 알린다.
    // 본문의 멘션 토큰 <@id> 은 mentions 로 이름을 풀어 숫자 사용자 id 가 AI 에 닿지 않게 한다(#833).
    body: deleted ? undefined : resolveMentionTokens(String(m.body ?? ''), m.mentions),
    question: m.question === true ? true : undefined,
    // WP-1569: 질문 글의 답 선택지(사람 화면에 칩으로 보인다) — 있을 때만 싣는다(삭제된 글은 서버가 null 로 준다, 빈 배열은 dropEmpty 가 뺀다).
    options: !deleted && Array.isArray(m.options) ? m.options : undefined,
    // 시각은 목록·상세와 같은 Asia/Seoul 오프셋 표기로 맞춘다.
    createdAt: toSeoulIso(m.createdAt),
    editedAt: toSeoulIso(m.editedAt) ?? undefined,
    deleted: deleted ? true : undefined,
    attachments: attachments.map((a) =>
      dropEmpty({ attachmentId: a.fileId, name: a.originalName, mimeType: a.mimeType, size: a.sizeBytes, extraction: toExtractionView(a.extraction) }),
    ),
  });
}

/**
 * 부모 이슈 키(WP-12) → 서버로 보낼 부모 지정. 같은 프로젝트면 번호(parentNumber), 다른 프로젝트면 정규화한 이슈 키(parentKey)다.
 * WP-353 까지는 같은 프로젝트만 받아 다른 키를 막았지만, WP-1038 부터 일반 이슈는 다른 프로젝트 에픽을 부모로 둘 수 있어 키 그대로 넘긴다
 * (번호만 떼어 쓰면 엉뚱한 같은 프로젝트 이슈가 부모가 되므로 키로 보낸다). 에픽 여부·읽기 권한·개인 프로젝트 규칙은 서버가 본다.
 * 키를 이슈 도구의 다른 입력(issueKey·otherIssueKey)과 같은 표기로 받아 "parent 만 번호"인 불일치를 없앤 것이다.
 */
function parentRefOf(parentKey: string, projectKey: string): number | string {
  const { projectKey: parentProject, number } = parseIssueKey(parentKey);
  // 프로젝트 키는 대문자다 — 소문자로 써도 같은 프로젝트면 번호로, 다른 프로젝트면 대문자 키로 보낸다.
  const upper = parentProject.toUpperCase();
  return upper === projectKey.toUpperCase() ? number : `${upper}-${number}`;
}

/**
 * 이슈 드라이브 링크(DriveLinkResponse) → LLM 뷰(WP-356). 파일을 다시 가리키는 driveFileId·이름·스페이스만 남긴다 — 링크를 건 사람의 숫자
 * createdById(#833)와 core fileId(이슈 첨부 attachmentId 와 헷갈린다)는 뺀다. 휴지통·삭제 상태일 때만 availability 를 싣는다.
 */
function toDriveLinkView(link: Record<string, unknown>) {
  // 잠긴 링크(WP-3317)는 파일 id·이름 없이 알리기만 한다.
  if (link.locked === true) return { ...LOCKED_DRIVE_LINK_VIEW };
  return dropEmpty({
    driveFileId: link.driveFileId,
    name: link.name,
    spaceName: link.spaceName,
    availability: link.availability === 'ACTIVE' ? undefined : link.availability,
  });
}

/** 관계 유형 목록 → id 별 이름(WP-887) — 상세·추가 결과의 사용자 정의 유형 type 을 이름으로 채울 때 쓴다. */
const relationTypeNames = (types: IssueRelationTypeRow[]): Map<number, string> => new Map(types.map((t) => [t.id, t.name]));

/**
 * 상세 raw 의 관계·외부 링크 중 코드 없는(사용자 정의) 유형이 있을 때만 유형 목록을 읽어 이름 표를 만든다 — 기본 유형만 쓰는 대부분의 이슈는 조회가 늘지 않는다.
 * 유형 조회가 실패해도 상세 자체는 돌려준다: 그 경우 type 은 이 이슈 쪽 말로 대신한다(이 값은 표시용이고 쓰기는 relationId·externalLinkId 로 한다).
 */
async function customRelationTypeNames(client: IssueToolClient, raw: unknown): Promise<Map<number, string> | undefined> {
  const r = (raw ?? {}) as { relations?: { typeCode?: string | null }[]; externalLinks?: { typeCode?: string | null }[] };
  const needsNames = [...(r.relations ?? []), ...(r.externalLinks ?? [])].some((v) => !v.typeCode);
  if (!needsNames) return undefined;
  try {
    return relationTypeNames(await client.listIssueRelationTypes());
  } catch {
    return undefined;
  }
}

/**
 * update_issue 의 components 이름 → id(WP-933). 전체 교체라 이미 붙어 있는 보관 구성요소도 다시 보내야 하므로, 이름 중에 보관된 것이 있을 때만
 * 이슈 상세로 지금 붙은 구성요소를 읽어 그 id 는 통과시킨다(그 밖의 보관 구성요소는 새로 못 붙인다). 보통은 상세 조회가 늘지 않는다.
 */
async function resolveUpdateComponentIds(client: IssueToolClient, issueKey: string, projectKey: string, names: string[]): Promise<number[]> {
  const existing = await client.getProjectComponents(projectKey);
  let attached = new Set<number>();
  if (resolveComponentNames(names, existing).archived.length > 0) {
    const detail = (await client.getIssueDetail(issueKey)) as { summary?: { components?: { id: number }[] } } | null;
    attached = new Set((detail?.summary?.components ?? []).map((c) => c.id));
  }
  return resolveComponentIds(names, existing, attached);
}

/** 이슈 상세의 수정·영향 버전 중 보관된 것의 id — update_issue 가 전체 교체라 이미 붙은 보관 버전은 다시 보내도 된다(WP-888). */
type AttachedVersions = { fixVersions?: { id: number }[]; affectsVersions?: { id: number }[] };

/**
 * update_issue 의 fixVersions·affectsVersions 이름 → PUT versions 본문(WP-888). 준 종류만 담는다(생략한 종류는 서버가 유지).
 * 보관된 이름이 있을 때만 이슈 상세로 지금 붙은 것을 읽어 그 종류의 id 는 통과시킨다 — 없는·새로 붙일 보관 버전이면 쓰기 전에 throw.
 */
async function resolveUpdateVersionBody(
  client: IssueToolClient,
  issueKey: string,
  projectKey: string,
  fix: string[] | undefined,
  affects: string[] | undefined,
): Promise<{ fixVersionIds?: number[]; affectsVersionIds?: number[] } | undefined> {
  const wantFix = fix?.length ? fix : undefined;
  const wantAffects = affects?.length ? affects : undefined;
  if (!wantFix && !wantAffects) {
    // [] 는 비우기라 조회 없이 비운다.
    if (fix === undefined && affects === undefined) return undefined;
    return { ...(fix && { fixVersionIds: [] }), ...(affects && { affectsVersionIds: [] }) };
  }
  const existing = await client.getProjectVersions(projectKey);
  const needDetail = [wantFix, wantAffects].some((n) => n && resolveVersionNames(n, existing).archived.length > 0);
  const detail = needDetail ? ((await client.getIssueDetail(issueKey)) as { summary?: AttachedVersions } | null) : null;
  const ids = (list?: { id: number }[]) => new Set((list ?? []).map((v) => v.id));
  return {
    ...(fix && { fixVersionIds: wantFix ? resolveVersionIds(wantFix, existing, ids(detail?.summary?.fixVersions)) : [] }),
    ...(affects && { affectsVersionIds: wantAffects ? resolveVersionIds(wantAffects, existing, ids(detail?.summary?.affectsVersions)) : [] }),
  };
}

/**
 * update_issue 의 reporter username → userId(WP-1012). 담당자와 같은 이름 해석(프로젝트 멤버 username, "me")을 먼저 쓰고,
 * 멤버가 아니면서 오픈(OPEN) 프로젝트일 때만 워크스페이스 구성원으로 넓힌다 — 서버(IssueReporterService, WP-967)가 오픈 프로젝트의 비멤버를
 * 보고자로 받는데 도구가 멤버만 찾아 막고 있었다. 사람·활성·볼 수 있는 사람인지는 서버가 판정한다. 팀·개인 프로젝트는 기존 제약 그대로(멤버만).
 */
async function resolveReporterId(client: IssueToolClient, projectKey: string, reporter: string): Promise<number> {
  const members = await client.getProjectMembers(projectKey);
  const me = isMeAlias(reporter) ? await client.getMe() : undefined;
  const member = me ? members.find((m) => m.userId === me.id) : members.find((m) => m.username === reporter);
  if (member) return member.userId;
  const project = await client.getProject(projectKey);
  // 오픈이 아니면 담당자와 같은 오류(사용 가능한 멤버 목록)를 그대로 낸다.
  if (project.type !== 'OPEN') return (await resolveAssigneeIds(client, projectKey, [reporter]))[0];
  if (me) return me.id;
  const found = await findMemberByUsername(client, reporter);
  if (!found) {
    throw new Error(`멤버 '${reporter}' 을(를) 찾을 수 없습니다. 오픈 프로젝트라 워크스페이스 구성원이면 보고자로 지정할 수 있습니다 — search_members 로 정확한 username 을 확인하세요.`);
  }
  return found.userId;
}

/**
 * WP-2642(반려 후속): removeAssignees 이름 → id — 프로젝트 멤버가 아니라 **이슈의 지금 담당**에서 찾는다.
 * 프로젝트를 떠난 담당도 뺄 수 있어야 하고, 담당이 아닌 이름은 오류 없이 무시한다("me" 는 호출자 id 로 매칭).
 */
async function resolveCurrentAssigneeIds(client: IssueToolClient, issueKey: string, names: string[]): Promise<{ ids: number[]; ignored: string[] }> {
  const [detail, me] = await Promise.all([
    client.getIssueDetail(issueKey) as Promise<{ summary?: { assignees?: { id?: number; username?: string }[] | null } } | null>,
    names.some(isMeAlias) ? client.getMe() : undefined,
  ]);
  const current = detail?.summary?.assignees ?? [];
  const ids = new Set<number>();
  // 담당이 아니라 무시한 이름은 호출자가 오타를 알아채도록 돌려준다(결과의 `ignored`).
  const ignored: string[] = [];
  for (const name of names) {
    const found = isMeAlias(name) ? current.find((a) => me && a.id === me.id) : current.find((a) => a.username === name);
    if (found?.id !== undefined) ids.add(found.id);
    else ignored.push(name);
  }
  return { ids: [...ids], ignored };
}

/** 공유 이슈 도구 13종 구성. 각 앱은 자기 클라이언트를 IssueToolClient 로 어댑팅해 넘긴다. */
export function buildSharedIssueTools(client: IssueToolClient): SharedTool[] {
  return [
    {
      name: 'get_issue_detail',
      app: 'issue',
      kind: 'read',
      description:
        'One issue (이슈) by issueKey: Markdown body, all fields, cycles, parent, children, blockedBy/blocks, ' +
        'relations/externalLinks (ids for remove_issue_relation), ' +
        `custom fields, watchers, driveLinks, development (GitLab MR/branches/commits, up to 10 each + totals; absent if none), initiative (INITIATIVE epics, totals incl. hidden; epicsOmitted/initiativeUnavailable), attachments (attachmentId for read_file), latest ${ISSUE_DETAIL_COMMENT_LIMIT} comments/` +
        `${ISSUE_DETAIL_HISTORY_LIMIT} history; commentsOmitted/historyOmitted count older (absent = complete). ` +
        `allComments:true: up to ${ISSUE_DETAIL_COMMENT_HARD_LIMIT} comments; comments:N latest (max ${ISSUE_DETAIL_COMMENT_HARD_LIMIT}, 0 none; wins); ` +
        'history:false (historyTotal); bodyMaxChars:N (bodyTruncated, bodyLength). closedAt: DONE/CANCELED time. People ' +
        '{username, name, kind}, watchers lack kind; username null if unknown.',
      inputSchema: getIssueDetailInput,
      async handler(args) {
        const { issueKey, ...sizeOptions } = getIssueDetailInput.parse(args);
        // WP-176: update_issue 의 cycles 는 집합 교체라, 기존 사이클을 알아야 추가·제거 시 다른 사이클을 지우지 않는다 — 함께 동봉.
        // WP-356: 워처·드라이브 링크도 상세 화면에 있는 정보라 함께 싣는다(모두 독립 조회라 병렬).
        // WP-2340: GitLab 개발 정보(MR·브랜치·커밋)도 함께 — 부가 정보라 조회가 던져도 null 로 흡수해 상세는 성공시킨다.
        const [raw, cycles, watchers, driveLinks, development] = await Promise.all([
          client.getIssueDetail(issueKey),
          client.getIssueCycles(issueKey),
          client.getIssueWatchers(issueKey),
          client.getIssueDriveLinks(issueKey),
          client.getIssueDevelopment(issueKey).catch(() => null),
        ]);
        // WP-2512: 이니셔티브면 담긴 에픽 요약을 함께 — 부가 정보라 실패해도 상세는 성공시키되, 「에픽이 없음」과 헷갈리지 않게
        // initiativeUnavailable: true 로 알린다(리뷰 후속). 다른 유형은 호출하지 않는다.
        // 유형은 상세를 받아야 알 수 있어, 그 뒤 관계 유형 이름 조회와 나란히 부른다.
        const isInitiative = typeName((raw as { summary?: { type?: unknown } } | null)?.summary?.type) === 'INITIATIVE';
        const [relationTypeNames, initiative] = await Promise.all([
          customRelationTypeNames(client, raw),
          isInitiative ? client.getInitiativeSummary(issueKey).catch(() => null) : null,
        ]);
        const detail = normalizeIssueDetail(raw, { ...sizeOptions, relationTypeNames });
        return JSON.stringify({
          ...detail,
          ...(isInitiative && (initiative ? { initiative: toInitiativeView(initiative) } : { initiativeUnavailable: true })),
          cycles: cycles.map(({ name, status }) => ({ name, status })),
          // 숫자 userId 는 빼고 사람을 username 으로만 가리킨다(#833).
          watchers: watchers.map(({ username, name }) => ({ username, name })),
          ...(driveLinks.length > 0 && { driveLinks: driveLinks.map(toDriveLinkView) }),
          ...toDevelopmentView(development),
        });
      },
    },
    {
      name: 'create_issue',
      app: 'issue',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      // WP-1510: 정의 크기 상한 — fileIds 안내는 입력 스키마 설명(issueAttachmentFileIdsInput)과 같은 말이라 설명에서 뺐다(update_issue·report_agent_work 도 같음).
      description:
        'Creates an issue in projectKey. type, milestone, cycles, components, assignees (usernames, "me" = caller): names ' +
        'from get_project; unknown fail, listing allowed. template (needs type; get_project issueTemplates) fills unset body/labels/priority. labels: unknown ones are ' +
        'created (gray). Assignees are notified; an assigned AI starts (INTERNAL ones ignore other AIs).' +
        LINK_RULE_AUTOLINK,
      inputSchema: createIssueInput,
      async handler(args) {
        const { projectKey, type, template, assignees, parent, labels, components, fixVersions, affectsVersions, milestone, cycles, ...rest } = createIssueInput.parse(args);
        // WP-2312: 템플릿은 유형에 딸려 있어 type 없이는 고를 수 없다 — 이슈를 만들기 전에 막는다(type 만 주고 template 이 없으면 템플릿을 쓰지 않는다).
        if (template && !type) {
          throw new Error("template 은 type 과 함께 줘야 합니다 — 템플릿은 유형별입니다. get_project 의 issueTemplates 에서 유형·템플릿 이름을 고르세요.");
        }
        // 리졸브(이름→ID)를 create 이전에 수행 — 실패 시 이슈를 만들지 않고 throw. 서로 독립 조회라 병렬로 보낸다.
        // WP-356: 라벨·마일스톤·사이클도 서버가 생성과 같은 트랜잭션에서 붙인다 — 생성 후 update_issue 를 따로 부르지 않아도 된다.
        const parentRef = parent != null ? parentRefOf(parent, projectKey) : undefined;
        const [typeId, assigneeIds, milestoneId, cycleIds, existingLabels, existingComponents, existingVersions] = await Promise.all([
          type ? resolveTypeId(client, projectKey, type) : undefined,
          assignees ? resolveAssigneeIds(client, projectKey, assignees) : undefined,
          milestone ? resolveMilestoneId(client, projectKey, milestone) : undefined,
          cycles?.length ? resolveCycleIds(client, projectKey, cycles) : undefined,
          labels?.length ? client.getProjectLabels(projectKey) : undefined,
          components?.length ? client.getProjectComponents(projectKey) : undefined,
          fixVersions?.length || affectsVersions?.length ? client.getProjectVersions(projectKey) : undefined,
        ]);
        // WP-2312: 템플릿 이름도 만들기 전에 해석한다 — 없는 이름이면 이슈를 만들지 않고 그 유형의 사용 가능한 이름을 담아 throw.
        const tpl = template && type && typeId !== undefined ? await resolveIssueTemplate(client, projectKey, typeId, type, template) : undefined;
        // WP-888: 버전도 이슈를 만들기 전에 이름을 해석한다 — 없는·보관된 이름이면 만들지 않고 throw. 만들기 API 에는 버전 인자가 없어 만든 뒤 PUT versions 로 붙인다.
        const fixVersionIds = existingVersions && fixVersions?.length ? resolveVersionIds(fixVersions, existingVersions) : undefined;
        const affectsVersionIds = existingVersions && affectsVersions?.length ? resolveVersionIds(affectsVersions, existingVersions) : undefined;
        // WP-394: 있는 라벨은 id, 없는 라벨은 이름으로 — 없는 라벨은 서버가 이슈 생성과 같은 트랜잭션에서 만든다(실패하면 라벨도 남지 않는다).
        const labelPart = existingLabels && labels ? splitLabelNames(labels, existingLabels) : undefined;
        // WP-933: 구성요소는 라벨과 달리 만들지 않는다 — 없는 이름·보관된 이름은 이슈를 만들기 전에 throw. 서버가 담당자 없는 이슈에 기본 담당자를 붙인다.
        const componentIds = existingComponents && components ? resolveComponentIds(components, existingComponents) : undefined;
        // undefined 는 JSON 직렬화에서 빠진다 — 준 값만 서버로 간다.
        // WP-2312: 템플릿 값은 호출자가 주지 않은 칸에만 쓴다 — 준 본문·우선순위·라벨(빈 배열 포함)은 그대로 이긴다.
        // 서버가 준 문자열이라 우선순위 enum 밖일 수 있다 — 캐스팅하지 않고 검사해 맞을 때만 쓴다(밖이면 우선순위 없이 만든다).
        // 템플릿 기본 라벨 — 라벨 인자를 따로 주지 않았을 때만(`labels: []` 도 준 값), 비어 있으면 싣지 않는다.
        const tplLabelIds = tpl && labels === undefined && tpl.labels.length > 0 ? tpl.labels.map((l) => l.id) : undefined;
        const tplPriority = issuePriorityInput.safeParse(tpl?.defaultPriority).data;
        const body = {
          ...rest,
          ...(tpl && { body: rest.body ?? tpl.body, priority: rest.priority ?? tplPriority }),
          typeId,
          assigneeIds,
          // WP-1038 같은 프로젝트 부모는 번호, 다른 프로젝트 에픽은 키로 보낸다.
          parentNumber: typeof parentRef === 'number' ? parentRef : undefined,
          parentKey: typeof parentRef === 'string' ? parentRef : undefined,
          labelIds: labelPart?.ids ?? tplLabelIds,
          labelNames: labelPart?.created,
          componentIds,
          milestoneId,
          cycleIds,
        };
        // 서버 응답(IssueResponse)은 reporterId·assignees[].id 같은 숫자 사용자 ID 를 담는다 — 목록 행과 같은 뷰로 바꿔 내보낸다(#833, WP-353).
        const createdRaw = (await client.createIssue(projectKey, body)) as IssueRow;
        const createdKey = createdRaw.issueKey ?? `${projectKey}-${createdRaw.number}`;
        // WP-888: 이슈는 이미 만들어졌다 — 버전 붙이기가 실패하면 되돌리지 않고 결과에 알린다(이슈는 생겼고 버전만 못 붙였다).
        let versionsError: string | undefined;
        if (fixVersionIds || affectsVersionIds) {
          try {
            const updated = (await client.replaceIssueVersions(createdKey, { fixVersionIds, affectsVersionIds })) as {
              fixVersions?: unknown;
              affectsVersions?: unknown;
            } | null;
            createdRaw.fixVersions = (updated?.fixVersions ?? []) as IssueRow['fixVersions'];
            createdRaw.affectsVersions = (updated?.affectsVersions ?? []) as IssueRow['affectsVersions'];
          } catch (e) {
            versionsError = `이슈는 만들어졌지만 버전을 붙이지 못했습니다: ${errText(e)}`;
          }
        }
        // WP-1456: 생성 응답은 cycles 를 싣지 않아(null) 그대로 두면 사이클을 붙여 만든 이슈가 「사이클 없음」으로 읽힌다.
        // 사이클을 준 호출만 get_issue_detail 과 같은 조회로 다시 읽는다. 이슈는 이미 만들어졌으니 실패해도 되돌리지 않고 결과에 알린다.
        let cyclesError: string | undefined;
        if (cycleIds?.length) {
          try {
            createdRaw.cycles = await client.getIssueCycles(createdKey);
          } catch (e) {
            cyclesError = `이슈는 만들어졌지만 사이클을 다시 읽지 못했습니다: ${errText(e)}`;
          }
        }
        const created = toIssueListItem(createdRaw);
        // WP-1523: 서버가 준 화면 주소를 issueKey 바로 뒤에 싣는다 — 목록 행 뷰(toIssueListItem)에는 넣지 않는다(목록은 키로 충분, 행마다 토큰이 는다).
        const { issueKey, ...restCreated } = created;
        const url = typeof createdRaw.url === 'string' && createdRaw.url ? createdRaw.url : undefined;
        return JSON.stringify(dropEmpty({ issueKey, url, ...restCreated, ...createdLabelsField(labelPart), versionsError, cyclesError }));
      },
    },
    {
      name: 'update_issue',
      app: 'issue',
      kind: 'write',
      // logTime 은 부를 때마다 작업 기록을 하나 더하므로 멱등이 아니다(WP-2306 리뷰 후속) — 클라이언트가 힌트를 믿고 다시 보내 기록이 겹치지 않게.
      hints: { destructive: true, idempotent: false },
      description:
        'Updates an issue (이슈); only given fields change. assignees (usernames, "me"=caller), labels, cycles, components replace the set ([] clears); ' +
        'addX/removeX (Labels, Assignees): incremental; skipped names → ignored. ' +
        'reporter (username, human; open project: non-members ok): OWNER/ADMIN/current only. ' +
        'Names per get_project; unknown fail first. ' +
        'Parts save separately: {ok, results, createdLabels?}; unknown status fails content, nothing else written. ' +
        'Status/priority changes notify assignees/watchers. ' +
        'title/body need get_issue_detail version. bodyEdits: partial edits, like note edits; needs version, not with body. ' +
        'logTime: 1 worklog/call, no retry. ' +
        'INTERNAL AIs ignore other AIs\' assigning, comments, status.' +
        LINK_RULE_AUTOLINK,
      inputSchema: updateIssueInput,
      async handler(args) {
        const { issueKey, status, type, parent, relateToReleasedParent, convertSubtasksToType, assignees, reporter, labels, components, fixVersions, affectsVersions, milestone, cycles, fields, driveFileId, fileIds, version, estimate, logTime, addLabels, removeLabels, addAssignees, removeAssignees, bodyEdits, ...rest } = updateIssueInput.parse(args);
        const { projectKey } = parseIssueKey(issueKey);

        // WP-2642: 같은 종류의 교체 인자와 증분 인자는 뜻이 겹쳐 함께 받지 않는다 — 어떤 쓰기보다 먼저 거절한다.
        if (labels !== undefined && (addLabels !== undefined || removeLabels !== undefined)) {
          throw new Error('labels(집합 교체)는 addLabels·removeLabels(증분)와 함께 줄 수 없습니다 — 하나만 쓰세요.');
        }
        if (assignees !== undefined && (addAssignees !== undefined || removeAssignees !== undefined)) {
          throw new Error('assignees(집합 교체)는 addAssignees·removeAssignees(증분)와 함께 줄 수 없습니다 — 하나만 쓰세요.');
        }
        // 같은 이름을 add 와 remove 에 함께 주면 지금 상태에 따라 400 이 되기도 조용히 add 만 되기도 한다 — 이름을 풀기 전에 거절한다.
        // 담당자는 username 이라 앞뒤 공백·대소문자만 무시해 비교한다. 라벨은 이름이 아니라 풀린 라벨로 비교해야 해(「Bug」 추가 + 옛 「bug\u200b」 삭제는
        // 서로 다른 라벨이다) 아래 라벨 해석 뒤에 본다(WP-2662).
        const assigneeKey = (n: string) => n.trim().toLowerCase();
        const removedAssignees = new Set((removeAssignees ?? []).map(assigneeKey));
        const bothAssignees = (addAssignees ?? []).filter((n) => removedAssignees.has(assigneeKey(n)));
        if (bothAssignees.length) throw new Error(`같은 담당자을(를) 추가와 삭제에 함께 줄 수 없습니다: ${bothAssignees.join(', ')}`);

        // WP-3059: 본문 부분 고치기(bodyEdits) — 입력 모순은 조회 전에 거절한다. 현재 본문은 아래 리졸브와 함께 한 번 읽고,
        // 적용·거절은 그 뒤 어떤 쓰기(드라이브 링크 포함)보다 먼저 한다.
        if (bodyEdits !== undefined) {
          if (rest.body !== undefined) throw new Error('body(전체 교체)는 bodyEdits(부분 고치기)와 함께 줄 수 없습니다 — 하나만 쓰세요.');
          if (version === undefined) throw new Error('bodyEdits 에는 get_issue_detail 의 version 이 필요합니다.');
        }

        // 1) 리졸브를 쓰기 이전에 모두 수행 — 하나라도 실패하면 아무것도 쓰지 않고 throw.
        //    서로 독립 조회라 병렬로 보낸다. 부모 키 → 번호 변환(같은 프로젝트 검사)도 여기서 한다.
        //    WP-356: 커스텀 필드는 이름 → 정의를 찾고 값 모양·선택지까지 확인한다(서버 검증과 같다, null 은 비우기).
        const parentRef = parent === undefined || parent === null ? parent : parentRefOf(parent, projectKey);

        // WP-2097 리뷰 후속 ② — 옵션을 말없이 무시하지 않는다. relateToReleasedParent 는 서버가 **유형 요청**에서만
        // 받는 옵션이고 (a) type 이 없으면 옵션을 실 유형 요청이 아예 없고, (b) parent 로 상위를 null 로 비우는 갈래는
        // setIssueType(부모 없음)과 setIssueParent(null) 두 번으로 나가 관계가 남을지 남지 않을지를 쓰기 전에 알 수 없다 —
        // 서버는 유형 전환이 상위를 풀 때만 setType 안에서 관계를 만들기 때문이다. 둘 다 쓰기 전에 에러로 돌려준다 —
        // 아래 필드별 팬아웃은 성공·실패를 나눠 기록하는 구조라 여기서만 막아야 앞서 쓴 필드와 함께 반쯤 반영된 결과를 남지 않는다.
        // 명시적 false 는 서버 기본값과 같아 무시될 것이 없으니 막지 않는다(실드는 값이 참일 때만).
        if (relateToReleasedParent === true) {
          if (type === undefined) {
            throw new Error(
              'relateToReleasedParent 는 type 과 함께 줘야 합니다 — 옛 상위와의 관계는 유형 변경으로 상위가 풀릴 때만 남습니다.',
            );
          }
          if (parent === null) {
            throw new Error(
              'relateToReleasedParent 는 parent: null 과 함께 줄 수 없습니다 — 관계는 유형 전환(하위 태스크→다른 유형, →에픽)이 상위를 풀 때만 남는데, ' +
                '유형과 상관없이 상위를 비우는 요청을 섞으면 그 결과를 예측할 수 없습니다. parent 없이 type 만 주세요.',
            );
          }
        }
        // WP-2097: 옵션은 줬을 때만 setIssueType 에 넘긴다 — 안 주면 인자 자리도 비워 기존 호출(3개 인자)과 똑같이 보낸다.
        // WP-2098: 하위 태스크 함께 바꾸기 — 유형 이름을 type 과 같게 id 로 바꿔 옵션에 싣는다(쓰기 전, 아래 Promise.all 앞에서 따로 한 번 조회). type 없이 오면 무시한다.
        const convertSubtasksToTypeId =
          type && convertSubtasksToType ? await resolveTypeId(client, projectKey, convertSubtasksToType) : undefined;
        const typeOpts =
          relateToReleasedParent === undefined && convertSubtasksToTypeId === undefined
            ? undefined
            : {
                ...(relateToReleasedParent === undefined ? {} : { relateToReleasedParent }),
                ...(convertSubtasksToTypeId === undefined ? {} : { convertSubtasksToTypeId }),
              };
        const fieldEntries = fields ? Object.entries(fields) : [];
        //    WP-870: status 는 범주면 { status }, 프로젝트 상태 이름이면 { statusName } — 이름은 서버가 해석하고 모르면 content 가 400 으로 실패한다.
        const statusPatch = status !== undefined ? resolveStatusPatch(status) : undefined;
        const [typeId, assigneeIds, addAssigneeIds, removeAssigneeResolved, existingLabels, componentIds, versionBody, milestoneId, cycleIds, fieldValues, reporterId, bodyDetail] = await Promise.all([
          type ? resolveTypeId(client, projectKey, type) : undefined,
          assignees ? resolveAssigneeIds(client, projectKey, assignees) : undefined,
          addAssignees?.length ? resolveAssigneeIds(client, projectKey, addAssignees) : undefined,
          removeAssignees?.length ? resolveCurrentAssigneeIds(client, issueKey, removeAssignees) : undefined,
          labels?.length || addLabels?.length || removeLabels?.length ? client.getProjectLabels(projectKey) : undefined,
          // WP-933: 구성요소 이름은 쓰기 전에 해석한다 — 없는 이름·새로 붙일 보관 구성요소면 아무것도 쓰지 않고 throw. [] 는 비우기라 조회 없이 비운다.
          components?.length ? resolveUpdateComponentIds(client, issueKey, projectKey, components) : components ? [] : undefined,
          // WP-888: 버전도 같은 방식 — 쓰기 전에 해석하고, 준 종류만 교체한다.
          resolveUpdateVersionBody(client, issueKey, projectKey, fixVersions, affectsVersions),
          milestone ? resolveMilestoneId(client, projectKey, milestone) : undefined,
          cycles ? resolveCycleIds(client, projectKey, cycles) : undefined,
          fieldEntries.length
            ? client.getProjectFields(projectKey).then((defs) =>
                fieldEntries.map(([name, value]) => {
                  const def = fieldDefByName(defs, name);
                  return { defId: def.id, value: value === null ? null : toFieldValue(def, value) };
                }),
              )
            : undefined,
          // WP-944: 보고자도 담당자와 같은 이름 해석(프로젝트 멤버 username, "me")을 쓰되, 오픈 프로젝트는 비멤버 구성원도 받는다(WP-1012).
          reporter ? resolveReporterId(client, projectKey, reporter) : undefined,
          // WP-3059: bodyEdits 를 적용할 현재 본문·version — 다른 조회와 독립이라 함께 보낸다.
          bodyEdits !== undefined
            ? (client.getIssueDetail(issueKey) as Promise<{ summary?: { version?: unknown }; body?: string | null } | null>)
            : undefined,
        ]);

        // WP-3059: 호출자가 읽은 version 과 같을 때만 그 본문에 적용한다(다르면 그사이 다른 사람이 고친 것 — 오래된 본문 기준 edits 로 덮지 않는다).
        let bodyEdited: { text: string; changedLines: number } | undefined;
        if (bodyEdits !== undefined) {
          const current = bodyDetail?.summary?.version;
          if (current !== version) {
            throw new Error(`본문이 그사이 바뀌었습니다(읽은 version ${version}, 지금 ${String(current)}) — get_issue_detail 로 다시 읽으세요. 저장하지 않았습니다.`);
          }
          bodyEdited = applyWikiEditsWithCount(bodyDetail?.body ?? '', bodyEdits as Parameters<typeof applyWikiEditsWithCount>[1], {
            label: 'bodyEdits',
            rereadTool: 'get_issue_detail',
          });
          if (bodyEdited.text.length > ISSUE_BODY_MAX_LENGTH) {
            throw new Error(`bodyEdits 를 적용한 본문이 ${ISSUE_BODY_MAX_LENGTH}자를 넘습니다 — 저장하지 않았습니다.`);
          }
        }

        const removeAssigneeIds = removeAssigneeResolved?.ids;
        // 이름 비교로 못 거른 겹침(addAssignees ['me'] + removeAssignees ['<내 username>'])은 id 로 풀린 뒤에 거절한다 — 쓰기 전이라 일부만 적용되지 않는다.
        const assigneeOverlap = (addAssigneeIds ?? []).filter((id) => removeAssigneeIds?.includes(id));
        if (assigneeOverlap.length) {
          // 사람은 username 으로 가리킨다 — 해석된 id 가 입력 순서와 맞으면 겹친 이름만, 아니면 준 이름 전체를 보인다.
          const names = addAssignees && addAssigneeIds && addAssigneeIds.length === addAssignees.length ? addAssignees.filter((_, i) => assigneeOverlap.includes(addAssigneeIds[i])) : (addAssignees ?? []);
          throw new Error(`같은 담당자를 추가와 삭제에 함께 줄 수 없습니다: ${names.join(', ')} — "me" 와 username 이 같은 사람일 수 있습니다.`);
        }
        // WP-394: 있는 라벨은 id, 없는 라벨은 이름으로 — 없는 라벨은 서버가 라벨 교체와 같은 트랜잭션에서 만든다. [] 는 비우기라 조회 없이 바로 비운다.
        const labelPart = labels ? splitLabelNames(labels, existingLabels ?? []) : undefined;
        // WP-2642: 증분 라벨 — 붙일 이름은 교체와 같게 있으면 id·없으면 이름(서버가 만듦), 뗄 이름은 있는 것만 id 로 바꾸고 없는 이름은 무시한다.
        const addLabelPart = addLabels?.length ? splitLabelNames(addLabels, existingLabels ?? []) : undefined;
        // 뗄 이름은 너그럽게 — 다듬어 빈 이름도 거절하지 않고 ignored 로 보고한다(같은 호출의 다른 변경을 버리지 않게, WP-2662).
        const removeLabelSplit = removeLabels?.length ? splitLabelNames(removeLabels, existingLabels ?? [], { lenient: true }) : undefined;
        // 같은 라벨을 add·remove 에 함께 주면 지금 상태에 따라 결과가 갈린다 — 쓰기 전에 거절한다. 풀린 라벨 id(새로 만들 이름이면 다듬은 키)로 비교한다.
        if (addLabels?.length && removeLabelSplit) {
          const removedIds = new Set(removeLabelSplit.ids);
          const removedKeys = new Set(removeLabelSplit.created.map(nameKey).filter((k) => k !== ''));
          const both = addLabels.filter((n) => {
            const one = splitLabelNames([n], existingLabels ?? []);
            return one.ids.some((id) => removedIds.has(id)) || one.created.some((x) => removedKeys.has(nameKey(x)));
          });
          if (both.length) throw new Error(`같은 라벨을(를) 추가와 삭제에 함께 줄 수 없습니다: ${both.join(', ')}`);
        }
        const removeLabelIds = removeLabelSplit?.ids;
        // 프로젝트에 없어 무시한 뗄 라벨 이름 — 오타가 조용히 성공이 되지 않게 결과로 돌려준다.
        // 손 머지(WP-2642·WP-2662): 앞뒤 공백뿐인 빈 이름은 보고하지 않고 버리고(WP-2642), 보이지 않는 문자만 든 이름처럼 글자가 있었는데 다듬어 빈 이름은
        // ignored 로 알린다(WP-2662) — 사람이 준 오타·이상한 이름만 결과에 남긴다.
        const ignoredNames = [...(removeAssigneeResolved?.ignored ?? []), ...(removeLabelSplit?.created ?? []).filter((n) => n.trim().length > 0)];
        const patchLabels = addLabelPart !== undefined || removeLabelIds !== undefined;

        // 2) 필드별 팬아웃 — 각 단계 독립 저장, 성공/실패 구조화.
        const results: Record<string, string> = {};
        let url: string | undefined;
        // WP-2113(반려 ③): 내용(제목·본문)을 바꾼 뒤 서버가 준 새 version — 다음 쓰기(상태 변경 등)가 자기 쓰기로 version 을 올려
        // 본문 쓰기를 409 로 밀어내는 왕복을 막으려, 호출자가 바로 이어서 쓸 값을 결과에 돌려준다.
        let newVersion: number | undefined;

        // 모르는 상태 이름은 어떤 쓰기보다 먼저 실패해야 한다 — 담당자·라벨 등만 바뀐 반쯤 고친 이슈를 남기지 않게.
        // 이름은 서버가 내용 PATCH 에서 해석·거절하므로 보통은 내용 PATCH 를 맨 앞에 두는 것으로 충분하다(아래 contentFirst).
        // 다만 드라이브 링크는 상태보다 먼저 저장해(아래 주석) 내용 PATCH 를 앞당길 수 없다 — 그때만 상태 목록으로 이름을 먼저 확인한다.
        // WP-1780: fileIds 는 서버가 내용 PATCH 와 같은 트랜잭션에서 붙이므로(자리표시 번호는 서버가 걸러냄) 더는 먼저 쓰는 쓰기가 아니다.
        const statusName = statusPatch && 'statusName' in statusPatch ? statusPatch.statusName : undefined;
        const writesBeforeContent = driveFileId !== undefined;
        if (statusName !== undefined && writesBeforeContent) {
          const unknown = await unknownStatusMessage(client, projectKey, statusName);
          if (unknown) return JSON.stringify({ ok: false, results: { content: `failed: ${unknown}` } });
        }
        // 성공이면 응답 본문, 실패면 undefined 를 돌려준다 — 유형 변경 응답의 releasedParentKey 를 결과에 옮겨 담기 위해서(WP-2097).
        // WP-2113(반려 ②): conflictHint 를 준 단계가 서버 409 로 거절되면 실패 문구에 그 안내를 덧붙인다 — 안내가 없으면 호출자(AI)는
        // 같은 요청을 그대로 되풀이한다(409 는 「version 을 실어 다시 보내라」는 뜻).
        const run = async <T>(key: string, fn: () => Promise<T>, conflictHint?: string): Promise<T | undefined> => {
          try {
            const value = await fn();
            results[key] = 'ok';
            return value;
          } catch (e) {
            results[key] = `failed: ${errText(e)}`;
            const status = (e as { response?: { status?: number } })?.response?.status;
            if (conflictHint !== undefined && status === 409) results[key] += ` — ${conflictHint}`;
            return undefined;
          }
        };

        // 드라이브 링크는 내용(상태 포함) PATCH 보다 먼저 한다 — 모르는 상태 이름은 위에서 어떤 쓰기보다 먼저 거르고, 명시 status 가 마지막 쓰기로 남게.
        if (driveFileId !== undefined) await run('driveLink', () => client.addIssueDriveLink(issueKey, driveFileId));

        // 마일스톤은 이슈 PATCH 본문의 필드다(milestoneId 설정 / clearMilestone 해제).
        const content: Record<string, unknown> = { ...rest, ...statusPatch };
        // WP-3059: bodyEdits 를 적용한 본문은 전체 교체 body 와 같은 칸(내용 PATCH 의 body)으로 보낸다 — version 은 호출자 값 그대로.
        if (bodyEdited) content.body = bodyEdited.text;
        if (milestoneId !== undefined) content.milestoneId = milestoneId;
        if (milestone === null) content.clearMilestone = true;
        // WP-1780: 스테이징 파일 첨부(WP-422)는 내용 PATCH 의 fileIds 로 보낸다 — 서버가 본문 자리표시 번호를 빼고 나머지를 같은 트랜잭션에서 붙인다. 빈 배열은 싣지 않는다.
        if (fileIds?.length) content.fileIds = fileIds;
        // WP-2306: 예상 시간 — 빈 문자열이면 지우고, 읽을 수 있으면 분으로 보낸다. 읽을 수 없으면 그 칸만 실패로 알리고 다른 칸은 그대로 저장한다.
        if (estimate !== undefined) {
          if (estimate.trim() === '') {
            content.clearEstimate = true;
          } else {
            const minutes = parseDuration(estimate);
            if (minutes === null) results.estimate = `failed: 예상 시간 '${estimate}' 을(를) 읽을 수 없습니다 — 예: "8h", "1h 30m", "90m"`;
            else if (minutes > MAX_ESTIMATE_MINUTES) results.estimate = 'failed: 예상 시간은 9999시간까지입니다';
            else content.estimateMinutes = minutes;
          }
        }
        if (Object.keys(content).length > 0) {
          await run(
            'content',
            async () => {
              // WP-2113(리뷰 후속): version 은 호출자가 상세에서 읽어 넘긴 값만 쓴다 — 쓰기 직전에 새로 읽으면 서버 값과
              // 언제나 같아 충돌 검사가 없는 것과 같았기 때문이다(검토자 지적 「보호가 비어 없다」). version 없는 제목·본문
              // 변경은 서버가 409 로 막고, 그 안내를 받아 호출자가 get_issue_detail 로 다시 읽어 재시도한다.
              if (typeof version === 'number') content.version = version;
              // WP-1523: 내용 PATCH 응답(상세)에 서버가 실은 화면 주소를 결과에 옮긴다. 내용을 고치지 않은 호출에는 없다.
              // WP-2113(반려 ③): 새 version 도 함께 옮긴다 — 그 뒤 다른 쓰기가 version 을 올려 본문 재시도가 409 가 되는 것을 막는다.
              const updated = (await client.updateIssueContent(issueKey, content)) as {
                url?: unknown;
                version?: unknown;
                summary?: { version?: unknown };
              } | null | undefined;
              if (typeof updated?.url === 'string' && updated.url) url = updated.url;
              const readVersion = updated?.summary?.version ?? updated?.version;
              if (typeof readVersion === 'number') newVersion = readVersion;
            },
            // WP-2113(반려 ②): version 을 싣지 않은 요청이 409 로 돌아오면 무엇을 해야 하는지 함께 돌려준다 — version 을 싣고도
            // 409 가 난 경우(남이 먼저 저장)는 서버 안내가 이미 충분해 붙이지 않는다.
            typeof version === 'number' ? undefined : 'get_issue_detail 의 version 을 실어 다시 보내세요',
          );
          // WP-1780: 첨부는 내용 PATCH 와 한 몸이라 결과도 같은 값(성공이면 ok, 실패면 같은 실패)으로 알린다 — 일찍 돌아가는 경로보다 먼저 채운다.
          if (fileIds?.length) results.attachments = results.content;
          if (content.estimateMinutes !== undefined || content.clearEstimate) results.estimate = results.content;
          // 상태 이름을 실은 내용 PATCH 가 실패했으면(모르는 이름 400 등) 나머지는 쓰지 않는다 — 이 앞의 쓰기는 드라이브 링크뿐이고 그때는 이름을 미리 확인했다.
          if (statusName !== undefined && results.content !== 'ok') {
            return JSON.stringify({ ok: false, results });
          }
        }
        // WP-745: 유형과 부모를 함께 바꾸면 한 요청으로 보낸다 — SUBTASK 로 바꾸는 순간 부모가 있어야 해서,
        // 유형·부모를 따로 보내면 순서와 상관없이 한쪽이 거절된다. 결과는 type·parent 둘 다에 같은 값으로 싣는다.
        // WP-2097: 옵션(typeOpts)은 유형 요청에만 실어 보낸다 — 서버는 같은 트랜잭션에서 옛 상위와의 관련 관계를 남긴다.
        // typeResult: 유형 변경 응답(실패면 undefined) — 옛 상위 키를 아래에서 옮겨 담는다.
        let typeResult: { releasedParentKey?: unknown } | null | undefined;
        if (typeId !== undefined && parentRef != null) {
          typeResult = typeOpts
            ? await run('type', () => client.setIssueType(issueKey, typeId, parentRef, typeOpts))
            : await run('type', () => client.setIssueType(issueKey, typeId, parentRef));
          results.parent = results.type;
        } else {
          if (typeId !== undefined) {
            typeResult = typeOpts
              ? await run('type', () => client.setIssueType(issueKey, typeId, undefined, typeOpts))
              : await run('type', () => client.setIssueType(issueKey, typeId));
          }
          if (parentRef !== undefined) await run('parent', () => client.setIssueParent(issueKey, parentRef));
        }
        // WP-2097: 옛 상위 키는 옵션과 무관하게 이번 변경으로 상위가 바뀌었을 때만 서버가 응답에 싣는다 — 있으면 결과에도 실린다(없으면 생략).
        const releasedParentKey = typeof typeResult?.releasedParentKey === 'string' ? typeResult.releasedParentKey : undefined;
        if (assigneeIds !== undefined) {
          await run('assignees', () => client.replaceIssueAssignees(issueKey, assigneeIds));
        }
        if (labelPart !== undefined) {
          await run('labels', () => client.replaceIssueLabels(issueKey, labelPart.ids, labelPart.created));
        }
        // WP-2642: 증분 담당 — 둘 다 비면 보낼 게 없다.
        if ((addAssigneeIds?.length ?? 0) + (removeAssigneeIds?.length ?? 0) > 0) {
          await run('assignees', () => client.patchIssueAssignees(issueKey, { add: addAssigneeIds ?? [], remove: removeAssigneeIds ?? [] }));
        } else if (addAssigneeIds !== undefined || removeAssigneeIds !== undefined) {
          // 담당이 아닌 이름만 뗀 경우처럼 바꿀 게 없어도 호출자가 건너뛴 것과 구분되게 성공으로 남긴다.
          results.assignees = 'ok';
        }
        // WP-2642: 증분 라벨 — 뗄 이름이 모두 없는 라벨이면 바꿀 게 없어 호출 없이 성공으로 친다.
        if (patchLabels) {
          const add = addLabelPart?.ids ?? [];
          const remove = removeLabelIds ?? [];
          const addNames = addLabelPart?.created ?? [];
          if (add.length + remove.length + addNames.length === 0) results.labels = 'ok';
          else await run('labels', () => client.patchIssueLabels(issueKey, { add, remove, ...(addNames.length ? { addNames } : {}) }));
        }
        if (componentIds !== undefined) await run('components', () => client.replaceIssueComponents(issueKey, componentIds));
        if (versionBody !== undefined) await run('versions', () => client.replaceIssueVersions(issueKey, versionBody));
        if (cycleIds !== undefined) await run('cycles', () => client.replaceIssueCycles(issueKey, cycleIds));
        if (fieldValues !== undefined) await run('fields', () => client.updateIssueFields(issueKey, fieldValues));
        // WP-2306: 작업 기록 — 예상 변경 뒤에 남겨 남은 시간 계산이 새 예상을 따르게 한다. 읽을 수 없으면 POST 없이 이 칸만 실패.
        if (logTime !== undefined) {
          const minutes = parseDuration(logTime.duration);
          if (minutes === null) {
            results.logTime = `failed: 시간 '${logTime.duration}' 을(를) 읽을 수 없습니다 — 예: "2h", "1h 30m", "90m"`;
          } else if (minutes > MAX_WORKLOG_MINUTES) {
            results.logTime = 'failed: 한 번에 7일(10080분)까지 기록할 수 있습니다';
          } else {
            await run('logTime', () =>
              client.createIssueWorklog(issueKey, {
                workDate: logTime.date ?? todayKst(),
                minutes,
                ...(logTime.note ? { note: logTime.note } : {}),
              }),
            );
          }
        }
        // WP-944: 보고자는 맨 마지막 — 쓰기 권한이 지금 보고자를 따르므로(OPEN 비멤버 보고자) 넘긴 뒤의 쓰기는 거절될 수 있다.
        if (reporterId !== undefined) await run('reporter', () => client.changeIssueReporter(issueKey, reporterId));

        const ok = Object.values(results).every((v) => v === 'ok');
        // 라벨 교체가 실패했으면 라벨도 만들어지지 않았다 — 성공했을 때만 새 라벨을 알린다.
        return JSON.stringify({
          ok,
          ...(url && { url }),
          // WP-2113(반려 ③): 내용을 바꿨을 때만 — 다음 쓰기가 이 값을 그대로 싣게.
          ...(newVersion !== undefined && { version: newVersion }),
          // WP-3059: bodyEdits 를 줬고 저장이 성공했을 때만 — 바뀐 줄 수(저장하지 못했으면 바뀐 게 없다).
          ...(bodyEdited && results.content === 'ok' && { changedLines: bodyEdited.changedLines }),
          ...(releasedParentKey && { releasedParentKey }),
          results,
          ...(ignoredNames.length && { ignored: ignoredNames }),
          ...(results.labels === 'ok' ? createdLabelsField(labelPart ?? addLabelPart) : {}),
        });
      },
    },
    {
      name: 'report_agent_work',
      app: 'issue',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Reports work on your assigned issue (이슈) at start/on change: INPUT_REQUIRED asking/awaiting a person, AUTH_REQUIRED needing ' +
        'credentials/permission, REVIEW done awaiting review, BLOCKED + why, WAITING on another AI (note what), SCHEDULED yield until nextRunAt (none = after other work), PAUSED if told to stop; COMPLETED/FAILED/CANCELED/REJECTED end the ' +
        'work. message posts to issue chat (@username mentions notify).',
      inputSchema: reportAgentWorkInput,
      async handler(args) {
        const { issueKey, nextRunAt, ...rest } = reportAgentWorkInput.parse(args);
        // WP-1009: 이슈챗 글의 @username 을 멘션 토큰으로 바꾼다 — 팀 채팅(add_channel_message)과 같은 변환. 서버는 <@id> 토큰만 멘션으로
        // 읽는데 AI 는 숫자 id 를 모르므로(#833) 도구가 맡는다. 멘션된 사람은 알림을 받고, 멘션된 AI 는 챗 스레드에 참여한다.
        // note 를 안 보내면 서버가 첫 줄로 채우며 토큰을 @이름으로 되돌린다(AgentWorkReportService.noteFor).
        if (rest.message !== undefined) rest.message = await linkMentions(client, rest.message);
        // 오프셋 없는 시각은 서버가 못 읽어 캘린더 도구처럼 +09:00 로 보정해 보낸다.
        const body = nextRunAt === undefined ? rest : { ...rest, nextRunAt: normalizeTimezone(nextRunAt) };
        const { work, ended, coercedFrom } = await client.reportAgentWork(issueKey, body);
        // 서버 뷰의 숫자 id 는 빼고 사람을 username 으로만 가리킨다(#833). 끝났으면 work 는 null 이라 ended 만 남는다.
        // coercedFrom: 서버가 상태를 바꿔 저장한 원래 상태(WP-1217 — 사람에게 보낸(글 맨 앞 멘션) WAITING → INPUT_REQUIRED). 바꾸지 않았으면 빠진다.
        return JSON.stringify(dropEmpty({ work: work ? toAgentWorkView(work) : null, ended, coercedFrom }));
      },
    },
    {
      name: 'update_review_notes',
      app: 'issue',
      kind: 'write',
      hints: { destructive: false, idempotent: true },
      description:
        'Replaces the note of in-review AI work rows (subtask → parent) of these issues without changing state or notifying; skips "… 반영 대기"; returns updated keys.',
      inputSchema: updateReviewNotesInput,
      async handler(args) {
        // 검토 대기 행의 문구만 일괄 교체 — 인자는 그대로 서버에 넘기고 바뀐 키 목록을 돌려준다(WP-2444).
        const body = updateReviewNotesInput.parse(args);
        const { updated } = await client.updateReviewNotes(body);
        return JSON.stringify({ updated });
      },
    },
    {
      name: 'get_issue_chat',
      app: 'issue',
      kind: 'read',
      description:
        'Reads an issue (이슈) chat oldest first. Without after: my latest post, the 5 before it and everything after ' +
        '(else all recent), plus participants. Pass next as after for more. question:true = an AI asked and waits. Attachments: read_file source issue_chat.',
      inputSchema: getIssueChatInput,
      async handler(args) {
        const { issueKey, after, limit } = getIssueChatInput.parse(args);
        // WP-1009: 처음 읽을 때(after 없음)만 현재 참여자를 함께 준다 — 이어 읽기는 캐시된 스레드 id 로 메시지만 받는다.
        // 메시지 목록은 스레드 id 만 있으면 되므로 참여자 조회와 함께 띄운다(id 가 캐시돼 있으면 기다리지 않는다). 캐시가 비었으면
        // getIssueChatThread 가 먼저 불려 그 요청으로 캐시를 채우고 getIssueChatThreadId 가 같은 요청을 기다린다 — GET 은 한 번(순서를 바꾸지 말 것).
        const [thread, page] = await Promise.all([
          // 참여자는 덧붙이는 정보라 조회가 실패해도 메시지는 돌려준다.
          after === undefined ? client.getIssueChatThread(issueKey).catch(() => undefined) : undefined,
          client.getIssueChatThreadId(issueKey).then((id) => client.listIssueChatMessages(id, { after, limit: limit ?? 30 })),
        ]);
        return JSON.stringify(
          dropEmpty({
            // 숫자 사용자 id·읽음 위치는 빼고 사람은 username 으로만 가리킨다(#833).
            participants: toPeopleView(thread?.members),
            messages: page.items.map(toIssueChatMessageView),
            hasMore: page.hasMore,
            next: page.hasMore && page.nextCursor ? Number(page.nextCursor) : undefined,
            // 이어 읽을 페이지는 없지만 앞쪽이 잘린 부분 목록 — 전부로 오해하지 않게 알린다(내 글이 없을 때 최신 limit 개만 준 경우).
            truncated: page.truncated ? true : undefined,
          }),
        );
      },
    },
    {
      name: 'add_issue_chat',
      app: 'issue',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Posts to an issue (이슈) chat without changing work state (replies, answers to @mentions); any issue you can write to. ' +
        '@username mentions notify. State changes: report_agent_work.' +
        LINK_RULE_AUTOLINK,
      inputSchema: addIssueChatInput,
      async handler(args) {
        const { issueKey, body, fileIds } = addIssueChatInput.parse(args);
        // WP-719: 담당이 아닌 이슈에서 멘션받은 질문에 물은 곳(이슈 챗)에서 답한다 — @username 은 report_agent_work 처럼 멘션 토큰으로 바꾼다.
        const [threadId, text] = await Promise.all([client.getIssueChatThreadId(issueKey), linkMentions(client, body)]);
        await client.addIssueChatMessage(threadId, text, fileIds); // WP-1816: 첨부 fileIds 전달
        return 'ok';
      },
    },
    {
      name: 'add_comment',
      app: 'issue',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Adds a Markdown comment to an issue (이슈); the caller starts watching it. Assignees and watchers are notified, @username mentions ' +
        'too; an assigned AI may reply.' +
        LINK_RULE_AUTOLINK,
      inputSchema: addCommentInput,
      async handler(args) {
        const { issueKey, body } = addCommentInput.parse(args);
        // 이슈 챗 글과 같게 @username 을 멘션 토큰으로 — 그래야 멘션된 사람·AI 가 알림을 받는다(WP-720).
        await client.addComment(issueKey, await linkMentions(client, body));
        return 'ok';
      },
    },
    {
      name: 'update_comment',
      app: 'issue',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        `Replaces an issue comment body (author only, not even OWNER). commentId: comments[].id from get_issue_detail ` +
        `(allComments:true for older ones).` +
        LINK_RULE_AUTOLINK,
      inputSchema: editCommentInput,
      async handler(args) {
        const { issueKey, commentId, body } = editCommentInput.parse(args);
        await client.editComment(issueKey, commentId, await linkMentions(client, body));
        return 'ok';
      },
    },
    {
      name: 'link_issues',
      app: 'issue',
      kind: 'write',
      // WP-812: 추가·제거를 합쳤다(앱당 도구 16개 상한 안에 react 자리를 만들려고, watch_issue 와 같은 방식). linked 는 최종 상태라 필수이고
      // 서버가 이미 있는 링크 추가·없는 링크 제거를 no-op 으로 처리해 멱등이다. 제거 갈래가 있어 destructive.
      hints: { destructive: true, idempotent: true },
      description:
        'Adds (linked: true) or removes (false) a blocking link between two issues, even across readable projects. direction "blocks": issueKey blocks otherIssueKey; ' +
        '"blockedBy": the reverse. Adding a cycle is an error.',
      inputSchema: linkIssuesInput,
      async handler(args) {
        const { issueKey, otherIssueKey, direction, linked } = linkIssuesInput.parse(args);
        const { projectKey } = parseIssueKey(issueKey);
        const { projectKey: otherProjectKey, number: otherNumber } = parseIssueKey(otherIssueKey);
        // WP-2508: 다른 프로젝트 이슈와도 건다 — 서버가 상대 프로젝트 읽기 권한·개인 프로젝트 여부를 검증한다.
        // 같은 프로젝트면 undefined 로 빼서 otherProjectKey 를 모르는 옛 서버와 호환한다.
        const crossKey = otherProjectKey !== projectKey ? otherProjectKey : undefined;
        if (!linked) {
          await client.removeIssueDependency(issueKey, otherNumber, direction, crossKey);
          return 'ok';
        }
        // 서버는 갱신된 이슈 상세 전체(코멘트·이력의 숫자 사용자 ID 포함)를 돌려준다 — 이 도구에 필요한 의존성 관계만 정규화해 내보낸다(#833, WP-353).
        const { blockedBy, blocks, blocked } = normalizeIssueDetail(await client.addIssueDependency(issueKey, otherNumber, direction, crossKey));
        return JSON.stringify({ issueKey, blockedBy, blocks, blocked });
      },
    },
    {
      name: 'add_issue_relation',
      app: 'issue',
      kind: 'write',
      // 같은 관계·같은 외부 링크를 다시 걸면 서버가 건너뛴다(방향 없는 유형은 A·B 를 정규화) — 멱등.
      hints: { destructive: false, idempotent: true },
      description:
        'Links issueKey to another issue (otherIssueKey) or an issue in another system (externalLink: url, key?, title) — exactly one. ' +
        'Not for blocking (link_issues). Reads "this issue <outwardLabel> <other>". Returns issueKey, relations, externalLinks.',
      inputSchema: addIssueRelationInput,
      async handler(args) {
        const { issueKey, type, side, otherIssueKey, externalLink } = addIssueRelationInput.parse(args);
        // 이슈 사이 관계와 외부 링크는 서버 경로·본문이 달라 한 호출에 하나만 — 둘 다/둘 다 없음은 어느 쪽을 뜻하는지 알 수 없어 쓰기 전에 거부한다.
        if ((otherIssueKey == null) === (externalLink == null)) {
          throw new Error('otherIssueKey(이슈 사이 관계)와 externalLink(다른 시스템 이슈) 중 정확히 하나를 주세요.');
        }
        parseIssueKey(issueKey);
        const types = await client.listIssueRelationTypes();
        const relationType = resolveRelationType(types, type);
        const sideValue = side ?? 'source';
        if (externalLink != null) {
          // 외부 링크에는 차단·외부 전용(상위 에픽) 유형도 쓸 수 있다 — 서버 규칙과 같다.
          await client.addIssueExternalLink(issueKey, { typeId: relationType.id, side: sideValue, url: externalLink.url, key: externalLink.key, title: externalLink.title });
        } else {
          if (relationType.code === 'BLOCKS') throw new Error('차단 관계는 add_issue_relation 이 아니라 link_issues(linked: true) 로 거세요.');
          if (relationType.externalOnly) throw new Error(`관계 유형 '${type}' 은(는) 다른 시스템 이슈 링크(externalLink)에만 쓸 수 있습니다.`);
          const other = parseIssueKey(otherIssueKey!);
          await client.addIssueRelation(issueKey, { typeId: relationType.id, side: sideValue, target: { projectKey: other.projectKey, number: other.number } });
        }
        // 서버 응답은 건 쪽 목록 하나뿐이라, 두 목록을 모두 돌려주려고 상세를 다시 읽는다(숨긴 상대는 서버가 이미 가린다).
        const { relations, externalLinks } = normalizeIssueDetail(await client.getIssueDetail(issueKey), { relationTypeNames: relationTypeNames(types) });
        return JSON.stringify({ issueKey, relations, externalLinks });
      },
    },
    {
      name: 'remove_issue_relation',
      app: 'issue',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        'Removes a link made by add_issue_relation: exactly one of relationId or externalLinkId, from get_issue_detail.',
      inputSchema: removeIssueRelationInput,
      async handler(args) {
        const { issueKey, relationId, externalLinkId } = removeIssueRelationInput.parse(args);
        if ((relationId == null) === (externalLinkId == null)) {
          throw new Error('relationId 와 externalLinkId 중 정확히 하나를 주세요.');
        }
        parseIssueKey(issueKey);
        if (relationId != null) await client.removeIssueRelation(issueKey, relationId);
        else await client.removeIssueExternalLink(issueKey, externalLinkId!);
        return 'ok';
      },
    },
    {
      name: 'watch_issue',
      app: 'issue',
      kind: 'write',
      // WP-421: 구독·해제를 합쳤다 — watching 이 최종 상태라 멱등이고(서버 POST·DELETE 모두 이미 그 상태면 no-op), 해제 갈래가 있어 destructive.
      hints: { destructive: true, idempotent: true },
      description:
        'Watches or stops watching an issue; watchers are notified of its comments and status/priority changes. Anyone who can read the issue (public intake: non-members too).',
      inputSchema: watchIssueInput,
      async handler(args) {
        const { issueKey, watching } = watchIssueInput.parse(args);
        if (watching) await client.watchIssue(issueKey);
        else await client.unwatchIssue(issueKey);
        return 'ok';
      },
    },
    {
      name: 'claim_issue',
      app: 'issue',
      kind: 'write',
      // 같은 호출을 되풀이하면 대기열 라벨이 이미 없어 NOT_IN_QUEUE 로 거절된다 — 멱등이 아니다. 라벨을 떼지만 되돌릴 수 있어 destructive 도 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Takes a queued issue: if it carries queueLabel and has no AI assignee, adds you as assignee (people stay) and removes that label, ' +
        'atomically. Refused: NOT_IN_QUEUE / AI_ALREADY_ASSIGNED (taken), NEW_WORK_PAUSED, WORKFLOW_ACTIVE (a workflow owns it).',
      inputSchema: claimIssueInput,
      async handler(args) {
        const { issueKey, queueLabel } = claimIssueInput.parse(args);
        const { assignees, labels } = await client.claimIssue(issueKey, queueLabel);
        // 숫자 userId·라벨 id·색은 빼고 사람을 username 으로, 라벨을 이름으로만 가리킨다(#833).
        return JSON.stringify({
          assignees: toPeopleView(assignees).map((p) => p.username),
          labels: labelNames(labels),
        });
      },
    },
    {
      name: 'create_issue_template',
      app: 'issue',
      kind: 'write',
      // 같은 이름으로 되풀이하면 409(같은 유형 안 이름 중복)라 멱등이 아니다. 새 템플릿만 만들고 아무것도 지우지 않아 destructive 도 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        "Saves an issue as a template of its type (members): copies body, priority, labels (not if includeLabelsAndPriority:false). name defaults to the title. Only when the user asks.",
      inputSchema: createIssueTemplateInput,
      async handler(args) {
        const { issueKey, name, includeLabelsAndPriority = true } = createIssueTemplateInput.parse(args);
        // normalizeIssueDetail 은 유형·라벨 id 를 버리므로 서버 응답(raw)에서 직접 읽는다.
        const detail = (await client.getIssueDetail(issueKey)) as {
          summary?: { title?: string; priority?: string; type?: { id: number; name?: string } | null; labels?: { id: number }[] };
          body?: string | null;
        } | null;
        const summary = detail?.summary;
        if (!summary?.type) throw new Error('이슈 유형이 없어 템플릿으로 저장할 수 없습니다.');
        const { projectKey } = parseIssueKey(issueKey);
        // 이름: 준 값이든 제목이든 앞뒤 공백을 떼고, 제목은 60자(서버 @Size, UTF-16 길이)까지만 서로게이트 쌍을 끊지 않게 자른다. 빈 이름이면 서버 400 대신 분명한 오류를 낸다.
        const templateName = (name !== undefined ? name.trim() : truncateUtf16((summary.title ?? '').trim(), TEMPLATE_NAME_MAX));
        if (!templateName) throw new Error('템플릿 이름이 비어 있습니다 — 이슈 제목이 비었으니 name 을 직접 주세요.');
        // 서버 @Size(max=20000) 400 으로만 실패하면 원인을 알기 어렵다 — 저장 전에 길이를 보고 알기 쉬운 오류를 낸다(웹 창은 저장을 막고 안내한다).
        if ((detail?.body ?? '').length > TEMPLATE_BODY_MAX) {
          throw new Error(`이슈 본문이 ${TEMPLATE_BODY_MAX}자를 넘어 템플릿으로 저장할 수 없습니다 — 본문을 줄인 뒤 다시 시도하세요.`);
        }
        const created = (await client.createIssueTemplate(projectKey, {
          typeId: summary.type.id,
          name: templateName,
          body: detail?.body ?? null,
          defaultPriority: includeLabelsAndPriority ? (summary.priority ?? null) : null,
          // 구성원은 기본 템플릿을 지정할 수 없다(서버 403) — 항상 false, 유형의 첫 템플릿이면 서버가 알아서 기본으로 만든다.
          isDefault: false,
          labelIds: includeLabelsAndPriority ? (summary.labels ?? []).map((l) => l.id) : [],
        })) as { id: number; name: string; isDefault: boolean; createdBy?: { name?: string; kind?: string } | null };
        // 숫자 userId·username 은 빼고 표시 이름·종류만 돌려준다(#833).
        return JSON.stringify({
          id: created.id,
          name: created.name,
          typeName: summary.type.name,
          isDefault: created.isDefault,
          createdBy: created.createdBy ? { name: created.createdBy.name, kind: created.createdBy.kind } : null,
        });
      },
    },
  ];
}
