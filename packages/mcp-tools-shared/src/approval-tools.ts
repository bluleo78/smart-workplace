// src/approval-tools.ts — 결재 도구(WP-3197). 두 앱 공유. 읽기 3종(양식·목록·문서)과 기안자 본인의 쓰기 4종(임시 저장 만들기·고치기·상신·회수).
// 서버는 사람을 숫자 user id 로 주지만 도구 출력에는 username·name 만 싣는다(WP-353). 승인·반려처럼 결재자가 직접 판단할 동작은 도구로 두지 않는다.
import { z } from 'zod';
import { readRangeShape, resolveRange } from './attachment-read.js';
import { dropEmpty, numberedPageView } from './compact.js';
import type { SharedTool } from './mcp-tool.js';
import { requireActiveMember } from './member-tools.js';
import { describeApiError } from './parse.js';
import { isLowSurrogateAt } from './resolve.js';
import type {
  ApprovalDetailRow,
  ApprovalDocumentBody,
  ApprovalFormField,
  ApprovalFormRow,
  ApprovalToolClient,
  MemberToolClient,
} from './tool-client.js';
import { nullAsOmitted } from './tool-definitions.js';

export type ApprovalToolsClient = ApprovalToolClient & Pick<MemberToolClient, 'getMember' | 'searchMembers'>;

type Person = { username: string; name: string };

// username 을 알 수 없는 사람의 표시. 고치기는 fieldValues 를 통째로 바꾸므로 읽기에서 null 을 주면 되돌려 보낼 때 칸이 조용히 지워진다 —
// 이 문자열은 personId 가 까닭과 함께 거절한다.
/** 떠난 사람(404)이거나 사람 id 가 아닌 값. */
const UNKNOWN_PERSON = '(알 수 없는 사용자)';
/** 일시 장애로 조회하지 못한 사람 — 다시 읽으면 나온다. */
const UNAVAILABLE_PERSON = '(지금 조회하지 못한 사용자)';

/** 한 번에 보내는 구성원 조회 수 — 양식 목록·긴 결재선이 서버에 한꺼번에 몰리지 않게 한다. */
const PEOPLE_CONCURRENCY = 5;

/** 조회 결과. */
type People = {
  /** USER 칸에 보일 username — 찾지 못했으면 까닭에 맞는 표시. */
  username(id: number): string;
  /** 사람 칸. 떠난 사람은 이름만, 일시 장애면 username 자리에 표시를 넣어 떠난 사람으로 보이지 않게 한다. name 은 서버가 준 이름. */
  view(id: number, name?: string): { username?: string; name?: string };
};

/** 잠시 뒤 되면 풀리는 실패 — 429·5xx, 또는 응답을 받지 못한 요청(끊김·시간 초과). */
function isTransient(e: unknown): boolean {
  const { response, isAxiosError } = e as { response?: { status?: number }; isAxiosError?: boolean };
  if (response?.status === undefined) return isAxiosError === true;
  return response.status === 429 || response.status >= 500;
}

/**
 * user id → 사람. 같은 사람은 한 번만, PEOPLE_CONCURRENCY 명씩 나눠 조회한다. 일시 장애가 나면 나머지는 묻지 않는다 — 막힌 서버를 더 두드리지 않게.
 * 읽기(strict)에서는 404(떠난 사람)와 일시 장애만 넘기고, 권한 오류 같은 나머지는 올린다.
 * 쓰기 뒤에는 모두 넘긴다 — 이미 저장됐거나, 원래 오류가 더 중요하다.
 */
async function people(client: Pick<MemberToolClient, 'getMember'>, ids: Iterable<number>, { strict = false } = {}): Promise<People> {
  const found = new Map<number, Person>();
  const unavailable = new Set<number>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += PEOPLE_CONCURRENCY) {
    if (unavailable.size > 0) {
      for (const id of unique.slice(i)) unavailable.add(id);
      break;
    }
    await Promise.all(
      unique.slice(i, i + PEOPLE_CONCURRENCY).map(async (id) => {
        try {
          const { username, name } = await client.getMember(id);
          found.set(id, { username, name });
        } catch (e) {
          if ((e as { response?: { status?: number } }).response?.status === 404) return;
          if (strict && !isTransient(e)) throw e;
          unavailable.add(id);
        }
      }),
    );
  }
  return {
    username: (id) => found.get(id)?.username ?? (unavailable.has(id) ? UNAVAILABLE_PERSON : UNKNOWN_PERSON),
    view: (id, name) =>
      found.get(id) ?? (unavailable.has(id) ? { username: UNAVAILABLE_PERSON, ...(name && { name }) } : { name: name ?? UNKNOWN_PERSON }),
  };
}

/**
 * 칸 종류별 fieldValues 쓰기 형식 — 서버 ApprovalFieldValues 의 검사와 같다(길이는 MAX_TEXT·MAX_TEXTAREA). 모르면 모델이 상신 400 을 보고서야 고친다.
 */
const VALUE_FORMATS: Record<ApprovalFormField['type'], string> = {
  TEXT: '문자열(200자 이하)',
  TEXTAREA: '문자열(5000자 이하)',
  NUMBER: '숫자',
  MONEY: '0 이상 정수',
  DATE: '"yyyy-MM-dd"',
  DATE_RANGE: '{start, end} 둘 다 "yyyy-MM-dd", start ≤ end',
  SELECT: 'options 중 하나 그대로',
  USER: 'username',
};

/** 돌려줄 양식에 나온 칸 종류의 형식만 — 칸이 하나도 없으면 undefined 라 키가 생기지 않는다. */
function valueFormats(forms: ApprovalFormRow[]) {
  const types = new Set(forms.flatMap((f) => f.fields.map((field) => field.type)));
  return types.size > 0 ? Object.fromEntries([...types].map((type) => [type, VALUE_FORMATS[type]])) : undefined;
}

/**
 * 긴 본문의 구간 읽기. offset·limit 은 UTF-16 코드 단위이고 이모지 같은 쌍은 쪼개지 않는다. 본문 전체를 돌려주면 구간 키를 싣지 않는다.
 * 끝을 지난 offset 은 더 읽을 것이 없으므로 잘림 표시 없이 빈 본문과 전체 길이만 준다.
 */
function bodyRange(body: string, range: { offset?: number; limit: number }) {
  let start = Math.min(range.offset ?? 0, body.length);
  // 쌍 가운데를 가리킨 offset 은 앞 반쪽부터 읽는다.
  if (isLowSurrogateAt(body, start)) start -= 1;
  let end = Math.min(start + range.limit, body.length);
  // 끝이 쌍을 자르면 그 앞에서 끊는다. 그러면 빈 조각이 될 때(limit 1)는 쌍을 통째로 담아 앞으로 나아가게 한다.
  if (isLowSurrogateAt(body, end)) end = end - 1 > start ? end - 1 : start + 2;
  const slice = body.slice(start, end);
  if (slice.length === body.length) return {};
  return {
    body: slice,
    bodyLength: body.length,
    ...(start < body.length && { bodyTruncated: true }),
    ...(end < body.length && { nextOffset: end }),
  };
}

/** 칸 정의 → 도구 출력. 빈 값(도움말·선택지)은 뺀다. */
const fieldView = (f: ApprovalFormField) => dropEmpty({ ...f, help: f.help || undefined });

/**
 * 양식 → 도구 출력. 기본 결재선의 id 를 사람으로 바꾸고, 양식 version 등 관리용 값은 문서 version 과 헷갈리지 않게 뺀다.
 * 본문 틀은 하나에 2만 자까지라 withTemplate(양식 하나를 고른 조회)일 때만 싣고, 목록에서는 있다는 것만 알린다.
 */
function formView(form: ApprovalFormRow, who: People, withTemplate: boolean) {
  const { enabled: _enabled, sortOrder: _sortOrder, version: _version, updatedAt: _updatedAt, bodyTemplate, ...rest } = form;
  return dropEmpty({
    ...rest,
    description: rest.description || undefined,
    bodyTemplate: (withTemplate && bodyTemplate) || undefined,
    hasBodyTemplate: !withTemplate && bodyTemplate ? true : undefined,
    fields: rest.fields.map(fieldView),
    defaultLine: {
      orgApprovers: form.defaultLine.orgApprovers,
      steps: (form.defaultLine.steps ?? []).map((s) => ({ kind: s.kind, ...who.view(s.userId) })),
    },
  });
}

/** 저장 값이 문자열·객체인 칸 종류 — 여기 남은 숫자는 관리자가 칸 종류를 바꾸기 전의 USER 값(user id)이다. */
const NON_NUMERIC_TYPES: ReadonlySet<ApprovalFormField['type']> = new Set(['TEXT', 'TEXTAREA', 'DATE', 'DATE_RANGE', 'SELECT']);

/** 문서 상세 → 도구 출력. 기안자·결재선·이력·USER 칸의 id 를 모두 사람으로 바꾼다. */
async function detailView(
  client: Pick<MemberToolClient, 'getMember'>,
  d: ApprovalDetailRow,
  range: { offset?: number; limit: number },
) {
  const { drafterId, drafterName, line, history, fields, fieldValues, myActions, ...rest } = d;
  const ids = [drafterId, ...line.map((s) => s.userId)];
  for (const h of history) if (h.actorId != null) ids.push(h.actorId);
  for (const { key, type } of fields) if (type === 'USER' && typeof fieldValues[key] === 'number') ids.push(fieldValues[key]);
  const who = await people(client, ids, { strict: true });

  // 지금 칸 정의에 있는 key 만 싣는다 — 임시 저장에는 양식에서 빠진 옛 칸 값이 남아, USER 칸이었다면 숫자 id 가 그대로 샌다.
  const values: Record<string, unknown> = {};
  // 지금 종류와 맞지 않는 숫자(옛 user id)도 뺀다. 다만 NUMBER·MONEY 로 바뀐 칸은 정상 값과 구별할 수 없어 그대로 나간다.
  for (const { key, type } of fields) {
    if (!(key in fieldValues)) continue;
    const value = fieldValues[key];
    if (NON_NUMERIC_TYPES.has(type) && typeof value === 'number') continue;
    values[key] = type === 'USER' && value != null && value !== '' ? who.username(value as number) : value;
  }

  return {
    ...dropEmpty(rest),
    ...bodyRange(d.body, range),
    drafter: who.view(drafterId, drafterName),
    fields: fields.map(fieldView),
    fieldValues: values,
    line: line.map(({ seq, kind, userId, userName, ...step }) => dropEmpty({ seq, kind, ...who.view(userId, userName), ...step })),
    history: history.map(({ actorId, actorName, action, ...entry }) =>
      dropEmpty({
        action,
        actor: actorId != null && actorName != null ? who.view(actorId, actorName) : undefined,
        ...entry,
      }),
    ),
    // 빈 목록도 남긴다 — "지금 할 수 있는 동작 없음"이 답이다.
    myActions,
  };
}

/** 쓰기 결과 → 요약. 본문·칸·이력은 방금 보낸 내용이라 되돌려 주지 않고, 다음 쓰기에 필요한 version 과 결재선만 준다. */
async function writeView(client: Pick<MemberToolClient, 'getMember'>, d: ApprovalDetailRow) {
  // 쓰기는 이미 성공했으므로 사람 조회가 어떻게 실패해도 오류로 만들지 않는다(people 이 삼킨다).
  const who = await people(client, d.line.map((s) => s.userId));
  return JSON.stringify({
    id: d.id,
    docNumber: d.docNumber ?? undefined,
    status: d.status,
    title: d.title,
    version: d.version,
    line: d.line.map((s) => ({ seq: s.seq, kind: s.kind, ...who.view(s.userId, s.userName), state: s.state })),
  });
}

/** 결재선·USER 칸의 username → user id. 결재는 사람이 직접 판단하므로 AI 는 넣지 않는다. where 는 오류 문구에 쓸 자리 이름이다. */
async function personId(client: Pick<MemberToolClient, 'searchMembers'>, username: string, where: string): Promise<number> {
  // 읽기가 준 표시를 그대로 돌려보낸 경우 — 「구성원을 찾을 수 없습니다」만으로는 고칠 방법을 알 수 없다.
  if (username === UNKNOWN_PERSON) throw new Error(`${where}의 사람은 조회되지 않습니다. 다른 username 을 넣거나, 비우려면 빼고 보내세요.`);
  if (username === UNAVAILABLE_PERSON)
    throw new Error(`${where}의 사람을 읽을 때 잠시 조회하지 못했습니다. 다시 읽어 username 을 확인한 뒤 보내세요.`);
  const r = await requireActiveMember(client, username);
  if ('error' in r) throw new Error(r.error);
  if (r.member.kind === 'AGENT') throw new Error(`결재선·사용자 칸에는 AI 를 넣을 수 없습니다: ${username}. 사람을 지정하세요.`);
  return r.member.userId;
}

/** 칸 값 검사·변환 — 서버는 모르는 key 를 말없이 버리므로 여기서 거절하고, USER 칸은 username 만 받아 user id 로 바꾼다. */
async function toFieldValues(client: Pick<MemberToolClient, 'searchMembers'>, fields: ApprovalFormField[], values: Record<string, unknown>) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const unknown = Object.keys(values).filter((key) => !byKey.has(key));
  if (unknown.length > 0) {
    const usable = fields.map((f) => `${f.key}(${f.label})`).join(', ');
    throw new Error(`이 양식에 없는 칸입니다: ${unknown.join(', ')}. 쓸 수 있는 칸: ${usable}`);
  }
  const out: Record<string, unknown> = { ...values };
  for (const [key, value] of Object.entries(values)) {
    const field = byKey.get(key)!;
    if (field.type !== 'USER' || value == null || value === '') continue;
    // 숫자를 그대로 보내면 user id 로 받아들여져 username·AI 확인을 건너뛴다.
    if (typeof value !== 'string') throw new Error(`사용자 칸에는 username 을 넣으세요: ${key}(${field.label})`);
    out[key] = await personId(client, value, `${key}(${field.label}) 칸`);
  }
  return out;
}

/**
 * 만들기·고치기 본문. 준 항목만 싣는다(고치기에서 빠진 항목은 유지된다) — 빈 결재선·빈 문자열·false 는 "비움"이라 남긴다.
 * fields 는 칸 값을 줬을 때만 부른다.
 */
async function documentBody(
  client: Pick<MemberToolClient, 'searchMembers'>,
  input: z.infer<typeof draftContent>,
  fields: () => Promise<ApprovalFormField[]>,
): Promise<ApprovalDocumentBody> {
  const { title, body, fieldValues, urgent, line } = input;
  const out: ApprovalDocumentBody = {};
  if (title != null) out.title = title;
  if (body != null) out.body = body;
  if (urgent != null) out.urgent = urgent;
  if (fieldValues != null) out.fieldValues = await toFieldValues(client, await fields(), fieldValues);
  if (line != null) {
    out.line = [];
    for (const s of line) out.line.push({ kind: s.kind, userId: await personId(client, s.username, '결재선') });
  }
  return out;
}

/** 서버 400 문구에 숫자 user id 가 그대로 실리는 두 가지(ApprovalDocumentService). */
const USER_ID_ERROR = /^(결재선에 넣을 수 없는 사용자입니다|선택할 수 없는 사용자입니다): (\d+)$/;

/**
 * 쓰기 호출 — 위 두 오류만 id 를 username 으로 바꿔 다시 던진다. workplace-mcp 는 response.data 를, ai-agent 는 message 를 읽으므로
 * 원래 객체를 고치지 않고 response 없는 새 Error 로 던져 두 앱의 문구를 같게 한다. 그 밖의 오류는 그대로 올린다(재시도 없음).
 */
async function write(client: Pick<MemberToolClient, 'getMember'>, call: () => Promise<ApprovalDetailRow>): Promise<string> {
  let saved: ApprovalDetailRow;
  try {
    saved = await call();
  } catch (e) {
    const { status, data } = (e as { response?: { status?: number; data?: { message?: unknown } } }).response ?? {};
    const found = status === 400 && typeof data?.message === 'string' ? USER_ID_ERROR.exec(data.message) : null;
    if (!found) throw e;
    const id = Number(found[2]);
    const username = (await people(client, [id])).username(id);
    throw new Error(describeApiError(status, { ...data, message: `${found[1]}: ${username}` }));
  }
  return writeView(client, saved);
}

const formId = z.number().int().positive();
const approvalId = z.number().int().positive();
export const listApprovalFormsInput = z.object({ formId: nullAsOmitted(formId) });
export const listApprovalsInput = z.object({
  box: z.enum(['PENDING', 'UPCOMING', 'REFERENCE', 'DONE', 'DEPARTMENT', 'MY_IN_PROGRESS', 'MY_APPROVED', 'MY_REJECTED', 'MY_WITHDRAWN', 'MY_DRAFTS']),
  page: nullAsOmitted(z.number().int().min(0)),
  size: nullAsOmitted(z.number().int().min(1).max(100)),
});
export const getApprovalInput = z.object({ approvalId, ...readRangeShape });

// version 은 낙관적 잠금 값이라 호출자가 반드시 준다 — 도구가 읽어 채우면 남의 변경을 덮어쓴다.
const versioned = { approvalId, version: z.number().int().min(0) };
const draftContent = z.object({
  title: nullAsOmitted(z.string()),
  body: nullAsOmitted(z.string()),
  fieldValues: nullAsOmitted(z.record(z.string(), z.unknown())),
  urgent: nullAsOmitted(z.boolean()),
  line: nullAsOmitted(z.array(z.object({ kind: z.enum(['APPROVAL', 'AGREEMENT', 'REFERENCE']), username: z.string().min(1) })).max(20)),
});
export const createApprovalDraftInput = draftContent.extend({ formId });
export const updateApprovalDraftInput = draftContent.extend({ ...versioned, formId: nullAsOmitted(formId) });
export const submitApprovalInput = z.object(versioned);
export const withdrawApprovalInput = z.object({ ...versioned, comment: nullAsOmitted(z.string()) });

/** 결재 도구 — 양식 목록, 목록함, 문서 상세, 임시 저장·상신·회수. */
export function buildApprovalTools(client: ApprovalToolsClient): SharedTool[] {
  return [
    {
      name: 'list_approval_forms',
      app: 'approval',
      kind: 'read',
      description:
        'Draftable approval forms (결재 양식): {items:[{id (formId), name, fields, defaultLine:{orgApprovers, steps}}], ' +
        'valueFormats (how to write fieldValues, by field type)}. Pass formId for one form with its bodyTemplate.',
      inputSchema: listApprovalFormsInput,
      async handler(args) {
        const only = listApprovalFormsInput.parse(args).formId ?? undefined;
        const forms = only !== undefined ? [await client.getApprovalForm(only)] : await client.listApprovalForms();
        // 여러 양식에 같은 사람이 들어가므로 한 번에 모아 조회한다.
        const ids = forms.flatMap((f) => (f.defaultLine.steps ?? []).map((s) => s.userId));
        const who = await people(client, ids, { strict: true });
        return JSON.stringify({ items: forms.map((f) => formView(f, who, only !== undefined)), valueFormats: valueFormats(forms) });
      },
    },
    {
      name: 'list_approvals',
      app: 'approval',
      kind: 'read',
      description:
        'Approval documents (결재 문서) by box: PENDING=my turn, UPCOMING=my turn later, REFERENCE=cc (참조), DONE=processed by me, DEPARTMENT=completed, drafted in my direct departments (부서 문서함; people only, empty for AI), ' +
        'MY_*=drafted by me. page from 0, size default 20. Returns {items (id = approvalId), total, hasMore?, nextPage?}; if hasMore, pass ' +
        'nextPage as page or say the list is partial.',
      inputSchema: listApprovalsInput,
      async handler(args) {
        const input = listApprovalsInput.parse(args);
        const res = await client.listApprovals({ box: input.box, page: input.page ?? 0, size: input.size ?? 20 });
        const items = res.items.map(({ drafterId: _drafterId, ...row }) => dropEmpty(row));
        return JSON.stringify(numberedPageView(items, { total: res.total, page: res.page, hasMore: (res.page + 1) * res.size < res.total }));
      },
    },
    {
      name: 'get_approval',
      app: 'approval',
      kind: 'read',
      description:
        'Approval document (결재 문서): body, fields, values (people as username), line (결재선), history, version, myActions ' +
        '(decisions, redraft, delete: not available through these tools). Long body is cut: pass nextOffset as offset; read it all before rewriting it.',
      inputSchema: getApprovalInput,
      async handler(args) {
        const input = getApprovalInput.parse(args);
        return JSON.stringify(await detailView(client, await client.getApproval(input.approvalId), resolveRange(input)));
      },
    },
    {
      name: 'create_approval_draft',
      app: 'approval',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Saves a new draft (임시 저장), not submitted (상신). Approvers are not auto-filled: set line (결재선, see form ' +
        'defaultLine), no AI approvers; orgApprovers:true expects org superiors in line, so ask the user who. Omitted body stays ' +
        'empty (no bodyTemplate). fieldValues by field key, formatted per valueFormats, people as username. ' +
        'Returns {id, status, version, line}.',
      inputSchema: createApprovalDraftInput,
      async handler(args) {
        const input = createApprovalDraftInput.parse(args);
        const content = await documentBody(client, input, async () => (await client.getApprovalForm(input.formId)).fields);
        return write(client, () => client.createApprovalDraft({ formId: input.formId, ...content }));
      },
    },
    {
      name: 'update_approval_draft',
      app: 'approval',
      kind: 'write',
      hints: { destructive: true, idempotent: false },
      description:
        'Edits only my draft (임시 저장). Omitted inputs stay; a given fieldValues or line replaces the whole set. ' +
        'Changing formId resets values. version: get_approval or last write.',
      inputSchema: updateApprovalDraftInput,
      async handler(args) {
        const input = updateApprovalDraftInput.parse(args);
        const { approvalId, version } = input;
        const newFormId = input.formId ?? undefined;
        // 양식을 바꾸면 새 양식, 아니면 문서의 지금 칸 정의로 검사한다. 꺼진 양식의 임시 저장도 고칠 수 있는데 양식 조회는 404 라,
        // formId 를 함께 줘도 문서를 먼저 보고 실제로 바꿀 때만 양식을 읽는다.
        const content = await documentBody(client, input, async () => {
          const doc = await client.getApproval(approvalId);
          if (newFormId === undefined || newFormId === doc.formId) return doc.fields;
          return (await client.getApprovalForm(newFormId)).fields;
        });
        return write(client, () =>
          client.updateApprovalDraft(approvalId, { version, ...(newFormId !== undefined && { formId: newFormId }), ...content }),
        );
      },
    },
    {
      name: 'submit_approval',
      app: 'approval',
      kind: 'write',
      hints: { destructive: true, idempotent: false },
      description:
        "Submits (상신) my draft: it goes to the approvers' inbox (PENDING) and locks edits. version: get_approval or last write.",
      inputSchema: submitApprovalInput,
      async handler(args) {
        const { approvalId, version } = submitApprovalInput.parse(args);
        return write(client, () => client.submitApproval(approvalId, version));
      },
    },
    {
      name: 'withdraw_approval',
      app: 'approval',
      kind: 'write',
      hints: { destructive: true, idempotent: false },
      description:
        'Withdraws (회수) my submitted document until someone approves or agrees (a hold does not block); it cannot be ' +
        'edited afterwards. version: get_approval or last write.',
      inputSchema: withdrawApprovalInput,
      async handler(args) {
        const { approvalId, version, comment } = withdrawApprovalInput.parse(args);
        return write(client, () => client.withdrawApproval(approvalId, { version, ...(comment != null && { comment }) }));
      },
    },
  ];
}
