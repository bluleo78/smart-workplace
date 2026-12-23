// 결재 도구(WP-3197) — 목은 서버 DTO(ApprovalForm·ApprovalDocumentSummary·ApprovalDocument)의 필드를 모두 담는다.
import { describe, expect, it, vi } from 'vitest';
import { buildApprovalTools } from './approval-tools.js';
import { resultText } from './mcp-content.js';

// 출력에 숫자 id 가 섞였는지 문자열로도 찾을 수 있게 다른 값과 겹치지 않는 id 를 쓴다.
const PEOPLE: Record<number, { userId: number; username: string; name: string }> = {
  9041: { userId: 9041, username: 'minsu', name: '김민수' },
  9042: { userId: 9042, username: 'lee', name: '이검토' },
  9043: { userId: 9043, username: 'park', name: '박참조' },
};

const form = {
  id: 2, builtInCode: 'TRIP', name: '출장', description: '출장 신청', bodyTemplate: '본문',
  fields: [
    { key: 'destination', label: '출장지', type: 'TEXT', required: true, options: [], help: '' },
    { key: 'kind', label: '구분', type: 'SELECT', required: false, options: ['국내', '해외'], help: '고르세요' },
    { key: 'companions', label: '동행자', type: 'USER', required: false, options: [], help: '' },
  ],
  defaultLine: { orgApprovers: true, steps: [{ kind: 'APPROVAL', userId: 9042 }, { kind: 'REFERENCE', userId: 9999 }] },
  enabled: true, sortOrder: 1, version: 4, updatedAt: 't',
};

const summary = {
  id: 7, docNumber: 'DOC-1', formName: '출장', title: '부산 출장', drafterId: 9041, drafterName: '김민수', status: 'IN_PROGRESS',
  doneSteps: 0, totalSteps: 2, urgent: false, submittedAt: 't', updatedAt: 't', version: 3,
};

const detail = {
  id: 7, docNumber: 'DOC-1', status: 'IN_PROGRESS', formId: 2, formName: '출장', fields: form.fields, title: '부산 출장', body: '본문입니다',
  fieldValues: { destination: '부산', companions: 9042, removed_field: 9043 },
  urgent: false, drafterId: 9041, drafterName: '김민수', draftDeptId: 5, draftDeptName: '개발팀', sourceDocumentId: null,
  line: [
    { seq: 1, kind: 'APPROVAL', userId: 9042, userName: '이검토', state: 'CURRENT', held: false, comment: null, actedAt: null },
    { seq: 2, kind: 'REFERENCE', userId: 9043, userName: '박참조', state: 'REFERENCE', held: false, comment: null, actedAt: null },
  ],
  history: [
    { action: 'SUBMIT', actorId: 9041, actorName: '김민수', stepSeq: null, comment: null, at: 't' },
    { action: 'HOLD', actorId: null, actorName: null, stepSeq: 1, comment: '확인 중', at: 't2' },
  ],
  version: 3, submittedAt: 't', completedAt: null, updatedAt: 't', myActions: [] as string[], currentApproverUnavailable: false,
};

/** 없는 구성원(9999 등)은 서버처럼 404 로 거절하는 목 클라이언트. */
function setup(missing: number[] = []) {
  const client = {
    listApprovalForms: vi.fn().mockResolvedValue([form]),
    getApprovalForm: vi.fn().mockResolvedValue(form),
    listApprovals: vi.fn().mockResolvedValue({ items: [summary], total: 1, page: 0, size: 20 }),
    getApproval: vi.fn().mockResolvedValue(detail),
    getMember: vi.fn(async (id: number) => {
      if (!PEOPLE[id] || missing.includes(id)) throw { response: { status: 404 } };
      return PEOPLE[id];
    }),
    searchMembers: vi.fn(),
  };
  const tools = buildApprovalTools(client as never);
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const run = async (name: string, args: unknown = {}) => JSON.parse(resultText((await tool(name).handler(args)) as never));
  return { client, tools, tool, run };
}

describe('결재 읽기 도구', () => {
  it('읽기 세 도구는 approval 앱의 읽기 도구다', () => {
    const { tools } = setup();
    expect(tools.filter((t) => t.kind === 'read').map((t) => [t.name, t.kind, t.app])).toEqual([
      ['list_approval_forms', 'read', 'approval'],
      ['list_approvals', 'read', 'approval'],
      ['get_approval', 'read', 'approval'],
    ]);
  });

  it('list_approval_forms 는 칸 정의를 주고 기본 결재선의 사람을 username 으로 낸다(조회 실패는 알 수 없는 사용자)', async () => {
    const { run } = setup();
    const res = await run('list_approval_forms');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ id: 2, name: '출장', description: '출장 신청' });
    expect(res.items[0].fields).toMatchObject([
      { key: 'destination', label: '출장지', type: 'TEXT', required: true },
      { key: 'kind', label: '구분', type: 'SELECT', required: false, options: ['국내', '해외'], help: '고르세요' },
      { key: 'companions', label: '동행자', type: 'USER', required: false },
    ]);
    expect(res.items[0].defaultLine).toEqual({
      orgApprovers: true,
      steps: [{ kind: 'APPROVAL', username: 'lee', name: '이검토' }, { kind: 'REFERENCE', name: '(알 수 없는 사용자)' }],
    });
    // 양식 version 은 문서 version 과 헷갈리므로 싣지 않는다.
    expect(res.items[0]).not.toHaveProperty('version');
    expect(JSON.stringify(res)).not.toMatch(/9042|9999|userId/);
  });

  it('list_approval_forms 는 나온 칸 종류만 valueFormats 로 알려 주고, 칸이 없으면 키를 뺀다', async () => {
    const { client, run } = setup();
    // 길이 상한은 서버 ApprovalFieldValues 의 MAX_TEXT·MAX_TEXTAREA 와 같아야 한다.
    expect((await run('list_approval_forms')).valueFormats).toStrictEqual({
      TEXT: '문자열(200자 이하)',
      SELECT: 'options 중 하나 그대로',
      USER: 'username',
    });
    const field = (type: string) => ({ key: type, label: type, type, required: false, options: [], help: '' });
    client.listApprovalForms.mockResolvedValueOnce([
      { ...form, fields: ['TEXTAREA', 'NUMBER', 'MONEY'].map(field) },
      { ...form, fields: ['DATE', 'DATE_RANGE', 'MONEY'].map(field) },
    ]);
    expect((await run('list_approval_forms')).valueFormats).toStrictEqual({
      TEXTAREA: '문자열(5000자 이하)',
      NUMBER: '숫자',
      MONEY: '0 이상 정수',
      DATE: '"yyyy-MM-dd"',
      DATE_RANGE: '{start, end} 둘 다 "yyyy-MM-dd", start ≤ end',
    });
    client.listApprovalForms.mockResolvedValueOnce([{ ...form, fields: [] }]);
    expect(await run('list_approval_forms')).not.toHaveProperty('valueFormats');
    client.listApprovalForms.mockResolvedValueOnce([]);
    expect(await run('list_approval_forms')).toStrictEqual({ items: [] });
  });

  it('list_approval_forms 는 formId 가 없으면 본문 틀을 빼고 hasBodyTemplate 로만 알린다', async () => {
    const { client, run } = setup();
    client.listApprovalForms.mockResolvedValueOnce([form, { ...form, id: 3, bodyTemplate: '' }]);
    const res = await run('list_approval_forms', { formId: null });
    expect(res.items[0]).toMatchObject({ id: 2, hasBodyTemplate: true });
    expect(res.items[1]).not.toHaveProperty('hasBodyTemplate');
    for (const item of res.items) expect(item).not.toHaveProperty('bodyTemplate');
    expect(client.getApprovalForm).not.toHaveBeenCalled();
  });

  it('list_approval_forms 는 formId 를 주면 그 양식만 본문 틀 전체와 함께 준다', async () => {
    const { client, run } = setup();
    const bodyTemplate = '틀'.repeat(20000);
    client.getApprovalForm.mockResolvedValueOnce({ ...form, bodyTemplate });
    const res = await run('list_approval_forms', { formId: 2 });
    expect(client.getApprovalForm).toHaveBeenCalledWith(2);
    expect(client.listApprovalForms).not.toHaveBeenCalled();
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ id: 2, bodyTemplate });
    expect(res.items[0]).not.toHaveProperty('hasBodyTemplate');
    expect(res.items[0].defaultLine.steps[0]).toEqual({ kind: 'APPROVAL', username: 'lee', name: '이검토' });
    expect(res.valueFormats).toHaveProperty('USER', 'username');
    expect(JSON.stringify(res)).not.toMatch(/9042|9999|userId/);
  });

  /** 사람을 조회하는 읽기 도구 호출. */
  const PEOPLE_READS = [
    ['list_approval_forms', {}],
    ['list_approval_forms', { formId: 2 }],
    ['get_approval', { approvalId: 7 }],
  ] as const;

  it.each(PEOPLE_READS)('%s(%j) 는 구성원 조회가 권한 오류로 실패하면 그대로 올린다', async (name, args) => {
    const { client, tool } = setup();
    const error = { response: { status: 403 } };
    client.getMember.mockRejectedValue(error);
    await expect(tool(name).handler(args)).rejects.toBe(error);
  });

  it.each(PEOPLE_READS)('%s(%j) 는 구성원 조회가 404 면 성공한다', async (name, args) => {
    const { client, run } = setup();
    client.getMember.mockRejectedValue({ response: { status: 404 } });
    await expect(run(name, args)).resolves.toBeDefined();
  });

  it.each([
    ['429', { response: { status: 429 } }],
    ['503', { response: { status: 503 } }],
    ['응답 없음', { isAxiosError: true, code: 'ECONNRESET' }],
  ])('구성원 조회가 일시 장애(%s)여도 읽기는 성공하고, 떠난 사람과 다르게 보인다', async (_what, error) => {
    const { client, run } = setup();
    client.getMember.mockRejectedValue(error);
    const doc = await run('get_approval', { approvalId: 7 });
    expect(doc.drafter).toEqual({ username: '(지금 조회하지 못한 사용자)', name: '김민수' });
    expect(doc.line[0]).toMatchObject({ username: '(지금 조회하지 못한 사용자)', name: '이검토' });
    expect(doc.fieldValues.companions).toBe('(지금 조회하지 못한 사용자)');
    const forms = await run('list_approval_forms');
    expect(forms.items[0].defaultLine.steps[0]).toEqual({ kind: 'APPROVAL', username: '(지금 조회하지 못한 사용자)' });
    expect(JSON.stringify([doc, forms])).not.toMatch(/904\d|9999/);
  });

  it('HTTP 오류가 아닌 예외는 일시 장애로 삼키지 않는다', async () => {
    const { client, tool } = setup();
    const bug = new TypeError('x');
    client.getMember.mockRejectedValue(bug);
    await expect(tool('get_approval').handler({ approvalId: 7 })).rejects.toBe(bug);
  });

  it('일시 장애가 나면 남은 사람은 묻지 않는다', async () => {
    const { client, run } = setup();
    client.getMember.mockRejectedValue({ response: { status: 429 } });
    const steps = Array.from({ length: 12 }, (_, i) => ({ kind: 'APPROVAL', userId: 100 + i }));
    client.listApprovalForms.mockResolvedValueOnce([{ ...form, defaultLine: { orgApprovers: false, steps } }]);
    const res = await run('list_approval_forms');
    expect(client.getMember).toHaveBeenCalledTimes(5);
    expect(res.items[0].defaultLine.steps.at(-1)).toEqual({ kind: 'APPROVAL', username: '(지금 조회하지 못한 사용자)' });
  });

  it('USER 칸에 남은 글자 값은 조회하지 않았으므로 일시 장애가 아니라 알 수 없는 사용자다', async () => {
    const { client, run } = setup();
    client.getApproval.mockResolvedValueOnce({ ...detail, fieldValues: { companions: '홍길동' } });
    expect((await run('get_approval', { approvalId: 7 })).fieldValues).toEqual({ companions: '(알 수 없는 사용자)' });
  });

  it('구성원은 한 번에 5명까지만 조회하고 빠뜨리지 않는다', async () => {
    const { client, run } = setup();
    let running = 0;
    let peak = 0;
    client.getMember.mockImplementation(async (id: number) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return { userId: id, username: `u${id}`, name: `이름${id}` };
    });
    const steps = Array.from({ length: 12 }, (_, i) => ({ kind: 'APPROVAL', userId: 100 + i }));
    client.listApprovalForms.mockResolvedValueOnce([{ ...form, defaultLine: { orgApprovers: false, steps } }]);
    const res = await run('list_approval_forms');
    expect(res.items[0].defaultLine.steps.map((x: { username: string }) => x.username)).toEqual(steps.map((x) => `u${x.userId}`));
    expect(peak).toBe(5);
  });

  it.each(['TEXT', 'TEXTAREA', 'DATE', 'DATE_RANGE', 'SELECT'])('get_approval 은 %s 칸에 남은 숫자 값을 내지 않는다', async (type) => {
    const { client, run } = setup();
    client.getApproval.mockResolvedValueOnce({
      ...detail,
      fields: [{ key: 'old', label: '옛 칸', type, required: false, options: [], help: '' }],
      fieldValues: { old: 9042 },
    });
    const res = await run('get_approval', { approvalId: 7 });
    expect(res.fieldValues).toEqual({});
  });

  it.each(['NUMBER', 'MONEY'])('get_approval 은 %s 칸의 숫자 값은 그대로 낸다', async (type) => {
    const { client, run } = setup();
    client.getApproval.mockResolvedValueOnce({
      ...detail,
      fields: [{ key: 'n', label: '수', type, required: false, options: [], help: '' }],
      fieldValues: { n: 9042 },
    });
    expect((await run('get_approval', { approvalId: 7 })).fieldValues).toEqual({ n: 9042 });
  });

  it('list_approvals 는 page 0·size 20 을 기본으로 하고 drafterId 를 뺀다', async () => {
    const { client, run } = setup();
    const res = await run('list_approvals', { box: 'PENDING' });
    expect(client.listApprovals).toHaveBeenCalledWith({ box: 'PENDING', page: 0, size: 20 });
    expect(res).toMatchObject({ total: 1, items: [{ id: 7, docNumber: 'DOC-1', drafterName: '김민수', version: 3 }] });
    expect(res.items[0]).not.toHaveProperty('drafterId');
    expect(res).not.toHaveProperty('hasMore');
    expect(res).not.toHaveProperty('nextPage');
    expect(client.getMember).not.toHaveBeenCalled();
  });

  it('list_approvals 는 다음 쪽이 있을 때만 hasMore·nextPage 를 준다', async () => {
    const { client, run } = setup();
    client.listApprovals.mockResolvedValueOnce({ items: [summary], total: 45, page: 0, size: 20 });
    expect(await run('list_approvals', { box: 'DONE' })).toMatchObject({ total: 45, hasMore: true, nextPage: 1 });
    client.listApprovals.mockResolvedValueOnce({ items: [summary], total: 45, page: 2, size: 20 });
    const last = await run('list_approvals', { box: 'DONE', page: 2 });
    expect(last).not.toHaveProperty('hasMore');
    expect(last).not.toHaveProperty('nextPage');
  });

  it('list_approvals 는 부서 문서함(DEPARTMENT)을 box 로 받아 그대로 넘긴다', async () => {
    const { client, run } = setup();
    await run('list_approvals', { box: 'DEPARTMENT' });
    expect(client.listApprovals).toHaveBeenCalledWith({ box: 'DEPARTMENT', page: 0, size: 20 });
  });

  it('list_approvals 는 box 가 없거나 size 101 이면 거절하고, null 은 생략으로 본다', async () => {
    const { client, tool, run } = setup();
    const schema = tool('list_approvals').inputSchema;
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ box: 'PENDING', size: 101 }).success).toBe(false);
    await run('list_approvals', { box: 'PENDING', page: null, size: null });
    expect(client.listApprovals).toHaveBeenCalledWith({ box: 'PENDING', page: 0, size: 20 });
  });

  it('get_approval 은 사람을 username·name 으로 바꾸고 같은 id 는 한 번만 조회한다', async () => {
    const { client, run } = setup();
    const res = await run('get_approval', { approvalId: 7 });
    expect(client.getApproval).toHaveBeenCalledWith(7);
    expect(res.drafter).toEqual({ username: 'minsu', name: '김민수' });
    expect(res.line).toEqual([
      { seq: 1, kind: 'APPROVAL', username: 'lee', name: '이검토', state: 'CURRENT', held: false },
      { seq: 2, kind: 'REFERENCE', username: 'park', name: '박참조', state: 'REFERENCE', held: false },
    ]);
    expect(res.history).toEqual([
      { action: 'SUBMIT', actor: { username: 'minsu', name: '김민수' }, at: 't' },
      { action: 'HOLD', stepSeq: 1, comment: '확인 중', at: 't2' },
    ]);
    // 지금 칸 정의에 없는 값은 내지 않는다 — USER 칸이던 값이면 숫자 id 가 그대로 새기 때문.
    expect(res.fieldValues).toEqual({ destination: '부산', companions: 'lee' });
    expect(res).toMatchObject({ id: 7, body: '본문입니다', version: 3, myActions: [] });
    expect(res).not.toHaveProperty('drafterId');
    expect(res).not.toHaveProperty('drafterName');
    expect(JSON.stringify(res)).not.toMatch(/904\d|userId|actorId/);
    expect(client.getMember.mock.calls.map((c) => c[0]).sort()).toEqual([9041, 9042, 9043]);
  });

  it('get_approval 은 구성원 조회가 404 여도 성공하고 그 사람은 이름만, USER 칸 값은 알 수 없는 사용자 표시다', async () => {
    const { run } = setup([9042]);
    const res = await run('get_approval', { approvalId: 7 });
    expect(res.line[0]).toEqual({ seq: 1, kind: 'APPROVAL', name: '이검토', state: 'CURRENT', held: false });
    expect(res.fieldValues).toEqual({ destination: '부산', companions: '(알 수 없는 사용자)' });
    expect(JSON.stringify(res)).not.toMatch(/904\d/);
  });
});

// ── 긴 본문 ──

describe('get_approval 의 본문 구간 읽기', () => {
  /** 본문만 바꾼 문서를 주는 get_approval 실행기. */
  function reading(body: string) {
    const base = setup();
    base.client.getApproval.mockResolvedValue({ ...detail, body });
    return (range: { offset?: number | null; limit?: number | null } = {}) => base.run('get_approval', { approvalId: 7, ...range });
  }

  /** nextOffset 을 따라 끝까지 읽은 조각들. 진행이 멈추면 실패한다. */
  async function readAll(read: ReturnType<typeof reading>, limit: number) {
    const parts: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const res: { body: string; nextOffset?: number } = await read({ offset, limit });
      if (res.nextOffset !== undefined) expect(res.nextOffset).toBeGreaterThan(offset);
      parts.push(res.body);
      offset = res.nextOffset;
    }
    return parts;
  }

  const hasLoneSurrogate = (s: string) => /\p{Surrogate}/u.test(s);

  it.each([{}, { offset: null, limit: null }])('본문 전체를 돌려주면(%j) 구간 키를 싣지 않는다', async (range) => {
    const body = 'a'.repeat(12000);
    const res = await reading(body)(range);
    expect(res.body).toBe(body);
    for (const key of ['bodyLength', 'bodyTruncated', 'nextOffset']) expect(res).not.toHaveProperty(key);
  });

  it('기본 12,000 자에서 자르고 전체 길이와 이어 읽을 위치를 알린다', async () => {
    const res = await reading('a'.repeat(12000) + 'b')();
    expect(res).toMatchObject({ body: 'a'.repeat(12000), bodyLength: 12001, bodyTruncated: true, nextOffset: 12000 });
  });

  it('뒤 구간에서도 나머지 필드는 그대로이고, 마지막 구간에는 nextOffset 이 없다', async () => {
    const res = await reading('0123456789')({ offset: 6, limit: 4 });
    expect(res).toMatchObject({ body: '6789', bodyLength: 10, bodyTruncated: true, id: 7, version: 3, title: '부산 출장', myActions: [] });
    expect(res.line).toHaveLength(2);
    expect(res.fieldValues).toEqual({ destination: '부산', companions: 'lee' });
    expect(res).not.toHaveProperty('nextOffset');
  });

  it.each([10, 11, 500])('offset %i 처럼 끝을 지난 위치는 잘림 표시 없이 빈 본문과 전체 길이만 준다', async (offset) => {
    const res = await reading('0123456789')({ offset });
    expect(res).toMatchObject({ body: '', bodyLength: 10 });
    expect(res).not.toHaveProperty('bodyTruncated');
    expect(res).not.toHaveProperty('nextOffset');
  });

  it.each([1, 2, 3, 5])('경계의 이모지를 쪼개지 않고 이어 붙이면 원문이다(limit %i)', async (limit) => {
    const body = 'ab😀c😀😀d';
    const parts = await readAll(reading(body), limit);
    expect(parts.join('')).toBe(body);
    expect(parts.filter(hasLoneSurrogate)).toEqual([]);
  });

  it('limit 1 로 이모지를 읽어도 앞으로 나아가고, 쌍 가운데 offset 은 앞 반쪽부터 읽는다', async () => {
    const read = reading('😀a');
    expect(await read({ limit: 1 })).toMatchObject({ body: '😀', nextOffset: 2 });
    expect(await read({ offset: 1, limit: 1 })).toMatchObject({ body: '😀', nextOffset: 2 });
  });

  it('limit 은 32,000 까지이고 offset 은 0 이상이다', () => {
    const schema = setup().tool('get_approval').inputSchema;
    expect(schema.safeParse({ approvalId: 7, offset: 0, limit: 32000 }).success).toBe(true);
    expect(schema.safeParse({ approvalId: 7, limit: 32001 }).success).toBe(false);
    expect(schema.safeParse({ approvalId: 7, offset: -1 }).success).toBe(false);
  });
});

// ── 쓰기 도구 ──

const MEMBERS = [
  { userId: 9041, username: 'minsu', name: '김민수', kind: 'HUMAN', active: true },
  { userId: 9042, username: 'lee', name: '이검토', kind: 'HUMAN', active: true },
  { userId: 9044, username: 'bot', name: '봇', kind: 'AGENT', active: true },
  { userId: 9045, username: 'gone', name: '퇴사자', kind: 'HUMAN', active: false },
];

const WRITE_NAMES = ['createApprovalDraft', 'updateApprovalDraft', 'submitApproval', 'withdrawApproval'] as const;

/** 쓰기 목까지 갖춘 클라이언트 — 쓰기 응답은 상세와 같은 모양이다(서버 ApprovalDocument). */
function setupWrite(missing: number[] = []) {
  const base = setup(missing);
  const client = Object.assign(base.client, {
    createApprovalDraft: vi.fn().mockResolvedValue(detail),
    updateApprovalDraft: vi.fn().mockResolvedValue(detail),
    submitApproval: vi.fn().mockResolvedValue(detail),
    withdrawApproval: vi.fn().mockResolvedValue(detail),
  });
  client.searchMembers.mockImplementation(async (p: { search: string }) => MEMBERS.filter((m) => m.username.includes(p.search)));
  const noWrite = () => {
    for (const name of WRITE_NAMES) expect(client[name], name).not.toHaveBeenCalled();
  };
  return { ...base, client, noWrite };
}

/** 쓰기 네 도구의 최소 인자와 부르는 클라이언트 메서드. */
const WRITES = [
  ['create_approval_draft', { formId: 2 }, 'createApprovalDraft'],
  ['update_approval_draft', { approvalId: 7, version: 3, title: 't' }, 'updateApprovalDraft'],
  ['submit_approval', { approvalId: 7, version: 3 }, 'submitApproval'],
  ['withdraw_approval', { approvalId: 7, version: 3 }, 'withdrawApproval'],
] as const;

/** axios 오류 모양 — message 는 ai-agent 인터셉터가, response.data 는 workplace-mcp 가 읽는다. */
const apiError = (status: number, message: string) =>
  Object.assign(new Error(`API 오류 ${status}: ${message}`), { isAxiosError: true, response: { status, data: { status, message } } });

describe('결재 쓰기 도구', () => {
  it('네 도구는 approval 앱의 쓰기 도구이고 힌트가 정해져 있다', () => {
    const { tools } = setupWrite();
    expect(tools.filter((t) => t.kind !== 'read').map((t) => [t.name, t.kind, t.app, t.hints])).toEqual([
      ['create_approval_draft', 'write', 'approval', { destructive: false, idempotent: false }],
      ['update_approval_draft', 'write', 'approval', { destructive: true, idempotent: false }],
      ['submit_approval', 'write', 'approval', { destructive: true, idempotent: false }],
      ['withdraw_approval', 'write', 'approval', { destructive: true, idempotent: false }],
    ]);
  });

  it('create 는 결재선과 USER 칸의 username 을 user id 로 바꾸고, 주지 않은 항목은 싣지 않는다', async () => {
    const { client, run } = setupWrite();
    await run('create_approval_draft', {
      formId: 2,
      line: [{ kind: 'APPROVAL', username: 'lee' }],
      fieldValues: { destination: '부산', companions: 'minsu' },
      title: null,
    });
    expect(client.getApprovalForm).toHaveBeenCalledWith(2);
    expect(client.createApprovalDraft.mock.calls).toStrictEqual([
      [{ formId: 2, line: [{ kind: 'APPROVAL', userId: 9042 }], fieldValues: { destination: '부산', companions: 9041 } }],
    ]);
  });

  it('create 는 formId 만 주면 formId 만 보내고 양식·구성원을 읽지 않는다', async () => {
    const { client, run } = setupWrite();
    await run('create_approval_draft', { formId: 2 });
    expect(client.createApprovalDraft.mock.calls).toStrictEqual([[{ formId: 2 }]]);
    expect(client.getApprovalForm).not.toHaveBeenCalled();
    expect(client.searchMembers).not.toHaveBeenCalled();
  });

  it.each([
    ['결재선', { line: [{ kind: 'APPROVAL', username: 'bot' }] }],
    ['USER 칸', { fieldValues: { companions: 'bot' } }],
  ])('%s의 AI 는 거절하고 만들지 않는다', async (_where, extra) => {
    const { tool, noWrite } = setupWrite();
    await expect(tool('create_approval_draft').handler({ formId: 2, ...extra })).rejects.toThrow(
      '결재선·사용자 칸에는 AI 를 넣을 수 없습니다: bot. 사람을 지정하세요.',
    );
    noWrite();
  });

  it.each([
    ['nobody', "username='nobody' 인 구성원을 찾을 수 없습니다"],
    ['gone', '퇴사자(gone) 은 비활성 계정입니다.'],
  ])('없거나 비활성인 사람(%s)은 거절하고 고치지 않는다', async (username, message) => {
    const { tool, noWrite } = setupWrite();
    const args = { approvalId: 7, version: 3 };
    await expect(tool('update_approval_draft').handler({ ...args, fieldValues: { companions: username } })).rejects.toThrow(message);
    await expect(tool('update_approval_draft').handler({ ...args, line: [{ kind: 'APPROVAL', username }] })).rejects.toThrow(message);
    noWrite();
  });

  it.each([
    [404, '(알 수 없는 사용자)', '의 사람은 조회되지 않습니다. 다른 username 을 넣거나'],
    [503, '(지금 조회하지 못한 사용자)', '의 사람을 읽을 때 잠시 조회하지 못했습니다. 다시 읽어'],
  ])('조회가 %i 여서 받은 표시 %s 를 되돌려 보내면 고칠 방법을 알려 거절한다', async (status, shown, message) => {
    const { client, run, tool, noWrite } = setupWrite();
    client.getMember.mockRejectedValue({ response: { status } });
    const { fieldValues } = await run('get_approval', { approvalId: 7 });
    expect(fieldValues.companions).toBe(shown);
    await expect(tool('update_approval_draft').handler({ approvalId: 7, version: 3, fieldValues })).rejects.toThrow(`companions(동행자) 칸${message}`);
    const line = [{ kind: 'APPROVAL', username: shown }];
    await expect(tool('update_approval_draft').handler({ approvalId: 7, version: 3, line })).rejects.toThrow(`결재선${message}`);
    expect(client.searchMembers).not.toHaveBeenCalled();
    noWrite();
  });

  it('모르는 칸은 쓸 수 있는 칸을 알려 거절하고 부르지 않는다', async () => {
    const { client, tool, noWrite } = setupWrite();
    await expect(tool('create_approval_draft').handler({ formId: 2, fieldValues: { amonut: 1, companions: 'lee' } })).rejects.toThrow(
      '이 양식에 없는 칸입니다: amonut. 쓸 수 있는 칸: destination(출장지), kind(구분), companions(동행자)',
    );
    expect(client.searchMembers).not.toHaveBeenCalled();
    noWrite();
  });

  it('USER 칸의 숫자 값은 user id 로 새지 않게 거절한다', async () => {
    const { tool, noWrite } = setupWrite();
    await expect(tool('create_approval_draft').handler({ formId: 2, fieldValues: { companions: 9042 } })).rejects.toThrow(
      /^사용자 칸에는 username 을 넣으세요: companions\(동행자\)$/,
    );
    noWrite();
  });

  it.each([null, ''])('USER 칸 %j 는 조회 없이 그대로 보낸다', async (value) => {
    const { client, run } = setupWrite();
    await run('create_approval_draft', { formId: 2, fieldValues: { companions: value } });
    expect(client.searchMembers).not.toHaveBeenCalled();
    expect(client.createApprovalDraft.mock.calls).toStrictEqual([[{ formId: 2, fieldValues: { companions: value } }]]);
  });

  it('update 는 version 을 그대로 싣고, fieldValues 만 주면 칸 정의를 문서에서 읽는다', async () => {
    const { client, run } = setupWrite();
    await run('update_approval_draft', { approvalId: 7, version: 3, fieldValues: { companions: 'minsu' } });
    expect(client.getApproval).toHaveBeenCalledWith(7);
    expect(client.getApprovalForm).not.toHaveBeenCalled();
    expect(client.updateApprovalDraft.mock.calls).toStrictEqual([[7, { version: 3, fieldValues: { companions: 9041 } }]]);
  });

  it('update 는 formId 가 바뀌면 문서를 먼저 읽고 칸 정의는 새 양식에서 읽는다', async () => {
    const { client, run } = setupWrite();
    await run('update_approval_draft', { approvalId: 7, version: 3, formId: 5, fieldValues: { destination: '서울' } });
    expect(client.getApproval).toHaveBeenCalledWith(7);
    expect(client.getApprovalForm).toHaveBeenCalledWith(5);
    expect(client.updateApprovalDraft.mock.calls).toStrictEqual([[7, { version: 3, formId: 5, fieldValues: { destination: '서울' } }]]);
  });

  it('update 는 formId 가 문서의 양식과 같으면 양식을 조회하지 않는다(꺼진 양식은 404)', async () => {
    const { client, run } = setupWrite();
    client.getApprovalForm.mockRejectedValue(apiError(404, '양식을 찾을 수 없습니다'));
    await run('update_approval_draft', { approvalId: 7, version: 3, formId: 2, fieldValues: { destination: '서울' } });
    expect(client.getApprovalForm).not.toHaveBeenCalled();
    expect(client.updateApprovalDraft.mock.calls).toStrictEqual([[7, { version: 3, formId: 2, fieldValues: { destination: '서울' } }]]);
  });

  it('update 는 fieldValues 가 없으면 formId 를 줘도 문서·양식을 읽지 않는다', async () => {
    const { client, run } = setupWrite();
    await run('update_approval_draft', { approvalId: 7, version: 3, formId: 5 });
    expect(client.getApproval).not.toHaveBeenCalled();
    expect(client.getApprovalForm).not.toHaveBeenCalled();
  });

  it('update 는 title 만 주면 문서·양식을 읽지 않는다', async () => {
    const { client, run } = setupWrite();
    await run('update_approval_draft', { approvalId: 7, version: 3, title: '새 제목' });
    expect(client.getApproval).not.toHaveBeenCalled();
    expect(client.getApprovalForm).not.toHaveBeenCalled();
    expect(client.updateApprovalDraft.mock.calls).toStrictEqual([[7, { version: 3, title: '새 제목' }]]);
  });

  it('update 는 비우는 값(빈 결재선·빈 제목·false)은 보내고 null 은 뺀다', async () => {
    const { client, run } = setupWrite();
    await run('update_approval_draft', { approvalId: 7, version: 0, line: [], title: '', urgent: false, body: null, formId: null });
    expect(client.updateApprovalDraft.mock.calls).toStrictEqual([[7, { version: 0, line: [], title: '', urgent: false }]]);
  });

  it('submit 은 준 version 만 보내고 문서를 미리 읽지 않는다', async () => {
    const { client, run } = setupWrite();
    await run('submit_approval', { approvalId: 7, version: 3 });
    expect(client.submitApproval.mock.calls).toStrictEqual([[7, 3]]);
    expect(client.getApproval).not.toHaveBeenCalled();
  });

  it('withdraw 는 comment 를 줄 때만 싣는다', async () => {
    const { client, run } = setupWrite();
    await run('withdraw_approval', { approvalId: 7, version: 4, comment: '잘못 올림' });
    await run('withdraw_approval', { approvalId: 7, version: 4, comment: null });
    expect(client.withdrawApproval.mock.calls).toStrictEqual([
      [7, { version: 4, comment: '잘못 올림' }],
      [7, { version: 4 }],
    ]);
  });

  it('version 없는 update·submit·withdraw 와 21단계 결재선은 스키마에서 거절한다', () => {
    const { tool } = setupWrite();
    for (const name of ['update_approval_draft', 'submit_approval', 'withdraw_approval']) {
      expect(tool(name).inputSchema.safeParse({ approvalId: 7 }).success, name).toBe(false);
      expect(tool(name).inputSchema.safeParse({ approvalId: 7, version: null }).success, name).toBe(false);
    }
    const line = Array.from({ length: 21 }, () => ({ kind: 'APPROVAL', username: 'lee' }));
    expect(tool('create_approval_draft').inputSchema.safeParse({ formId: 2, line }).success).toBe(false);
  });

  it.each(WRITES)('%s 응답은 요약 모양만 싣는다', async (name, args) => {
    const { run } = setupWrite();
    expect(await run(name, args)).toStrictEqual({
      id: 7, docNumber: 'DOC-1', status: 'IN_PROGRESS', title: '부산 출장', version: 3,
      line: [
        { seq: 1, kind: 'APPROVAL', username: 'lee', name: '이검토', state: 'CURRENT' },
        { seq: 2, kind: 'REFERENCE', username: 'park', name: '박참조', state: 'REFERENCE' },
      ],
    });
  });

  it('쓰기 응답은 문서 번호가 없으면 빼고 빈 결재선은 남기며, 사람 조회가 실패해도 성공한다', async () => {
    const { client, run } = setupWrite([9042]);
    client.createApprovalDraft.mockResolvedValueOnce({ ...detail, docNumber: null, status: 'DRAFT', line: [] });
    expect(await run('create_approval_draft', { formId: 2 })).toStrictEqual({ id: 7, status: 'DRAFT', title: '부산 출장', version: 3, line: [] });
    const res = await run('submit_approval', { approvalId: 7, version: 3 });
    expect(res.line[0]).toStrictEqual({ seq: 1, kind: 'APPROVAL', name: '이검토', state: 'CURRENT' });
  });

  it.each(WRITES)('%s 는 쓰기 뒤 사람 조회가 503 이어도 성공한다', async (name, args, method) => {
    const { client, run } = setupWrite();
    client.getMember.mockRejectedValue({ response: { status: 503 } });
    const res = await run(name, args);
    expect(res.line[0]).toStrictEqual({
      seq: 1, kind: 'APPROVAL', username: '(지금 조회하지 못한 사용자)', name: '이검토', state: 'CURRENT',
    });
    expect(client[method]).toHaveBeenCalledTimes(1);
  });

  it('서버 오류를 바꾸는 중의 사람 조회가 503 이어도 원래 오류 문구를 낸다', async () => {
    const { client, tool } = setupWrite();
    client.getMember.mockRejectedValue({ response: { status: 503 } });
    client.submitApproval.mockRejectedValue(apiError(400, '선택할 수 없는 사용자입니다: 9042'));
    await expect(tool('submit_approval').handler({ approvalId: 7, version: 3 })).rejects.toThrow(
      /^API 오류 400: 선택할 수 없는 사용자입니다: \(지금 조회하지 못한 사용자\)$/,
    );
  });

  describe.each(WRITES)('%s 의 서버 오류', (name, args, method) => {
    it.each(['결재선에 넣을 수 없는 사용자입니다', '선택할 수 없는 사용자입니다'])('「%s: <id>」 의 id 를 username 으로 바꾼다', async (head) => {
      const { client, tool } = setupWrite();
      client[method].mockRejectedValue(apiError(400, `${head}: 9042`));
      const e = (await tool(name).handler(args).catch((x: unknown) => x)) as Error & { response?: unknown };
      expect(e.message).toBe(`API 오류 400: ${head}: lee`);
      // workplace-mcp 는 response 가 있으면 response.data 를 읽는다 — 원래 본문(id 포함)이 따라오면 안 된다.
      expect(e).not.toHaveProperty('response');
      expect(client[method]).toHaveBeenCalledTimes(1);
    });

    it('사람 조회도 실패하면 알 수 없는 사용자로 바꾼다', async () => {
      const { client, tool } = setupWrite();
      client[method].mockRejectedValue(apiError(400, '선택할 수 없는 사용자입니다: 9999'));
      await expect(tool(name).handler(args)).rejects.toThrow(/^API 오류 400: 선택할 수 없는 사용자입니다: \(알 수 없는 사용자\)$/);
    });

    it.each([
      [400, '제목을 입력해 주세요'],
      [403, '권한이 없습니다'],
      [404, '문서를 찾을 수 없습니다'],
      [409, '선택할 수 없는 사용자입니다: 9042'],
    ])('%i 「%s」 는 같은 오류 그대로 올라오고 재시도하지 않는다', async (status, message) => {
      const { client, tool } = setupWrite();
      const error = apiError(status, message);
      client[method].mockRejectedValue(error);
      await expect(tool(name).handler(args)).rejects.toBe(error);
      expect(error.response.data.message).toBe(message);
      expect(client[method]).toHaveBeenCalledTimes(1);
    });
  });
});
