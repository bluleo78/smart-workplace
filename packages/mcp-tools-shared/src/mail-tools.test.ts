import { describe, expect, it, vi } from 'vitest';
import { buildMailTools } from './mail-tools.js';
import type { AssigneeResolverClient, ProjectMetaClient } from './resolve.js';
import type { MailToolClient } from './tool-client.js';
import { resultText } from './mcp-content.js';

type Client = MailToolClient & AssigneeResolverClient & Pick<ProjectMetaClient, 'getProjectTypes' | 'getProjectLabels'>;

/** 메일 클라이언트 mock(메일→이슈 담당자 해석용 프로젝트 멤버 조회 포함). */
function mockClient(): Client {
  return {
    listMailAccounts: vi.fn().mockResolvedValue([]),
    listMail: vi.fn().mockResolvedValue([]),
    getMail: vi.fn().mockResolvedValue({}),
    getMailConversation: vi.fn().mockResolvedValue([]),
    getMailSummary: vi.fn().mockResolvedValue({ summary: '요약' }),
    draftMailReply: vi.fn().mockResolvedValue({ draftBody: '초안' }),
    draftIssueFromMail: vi.fn().mockResolvedValue({ title: 't' }),
    getMailLinkedIssue: vi.fn().mockResolvedValue(null),
    promoteMailToIssue: vi.fn().mockResolvedValue({ issueKey: 'WP-9' }),
    markMailRead: vi.fn().mockResolvedValue(undefined),
    markMailUnread: vi.fn().mockResolvedValue(undefined),
    setMailFlagged: vi.fn().mockResolvedValue(undefined),
    restoreMail: vi.fn().mockResolvedValue({ results: [{ messageId: 7, ok: true }] }),
    setMailCategory: vi.fn().mockResolvedValue({ aiCategory: '프로모션', categoryByMe: true, learnable: true }),
    syncMail: vi.fn().mockResolvedValue({ fetched: 3, saved: 2, seenChanged: 1 }),
    getMailSyncStatus: vi.fn().mockResolvedValue({ phase: 'IDLE', total: 0, done: 0, running: false }),
    listMailTodos: vi.fn().mockResolvedValue({ items: [], suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: null }),
    acceptMailTodo: vi.fn().mockResolvedValue({ issueKey: 'WP-9' }),
    dismissMailTodo: vi.fn().mockResolvedValue(undefined),
    completeMailTodo: vi.fn().mockResolvedValue(undefined),
    getProjectMembers: vi.fn().mockResolvedValue([{ userId: 10, username: 'alice' }]),
    getProjectTypes: vi.fn().mockResolvedValue([{ id: 2, name: 'BUG' }]),
    getProjectLabels: vi.fn().mockResolvedValue([{ id: 100, name: '고객' }]),
    getMe: vi.fn().mockResolvedValue({ id: 10, username: 'alice' }),
  };
}

const tool = (c: Client, name: string) => buildMailTools(c).find((x) => x.name === name)!;

describe('buildMailTools', () => {
  it('list_mail_accounts → client.listMailAccounts() 결과를 그대로 반환', async () => {
    const c = mockClient();
    vi.mocked(c.listMailAccounts).mockResolvedValue([
      { id: 3, emailAddress: 'me@test.com', displayName: '내 계정', aiEnabled: true },
    ]);
    const out = await tool(c, 'list_mail_accounts').handler({});
    expect(c.listMailAccounts).toHaveBeenCalled();
    expect(JSON.parse(resultText(out))[0].id).toBe(3);
  });

  it('list_mail → folder 기본값 INBOX, limit 기본값 20 으로 client.listMail 호출', async () => {
    const c = mockClient();
    vi.mocked(c.listMail).mockResolvedValue([{ id: 1, subject: '메일' }]);
    const out = await tool(c, 'list_mail').handler({ accountId: 2 });
    expect(c.listMail).toHaveBeenCalledWith(2, { folder: 'INBOX', limit: 20 });
    expect(JSON.parse(resultText(out))).toEqual([{ id: 1, subject: '메일' }]);
  });

  it('list_mail → folder/limit/query 지정 시 그대로 전달', async () => {
    const c = mockClient();
    await tool(c, 'list_mail').handler({ accountId: 2, folder: 'SENT', limit: 5, query: '검토' });
    expect(c.listMail).toHaveBeenCalledWith(2, { folder: 'SENT', limit: 5, query: '검토' });
  });

  it('WP-1681: list_mail folder:TRASH 는 휴지통 폴더로 client.listMail 을 부르고, 서버 메일함 이름도 그대로 넘긴다(자유 문자열)', async () => {
    const c = mockClient();
    await tool(c, 'list_mail').handler({ accountId: 2, folder: 'TRASH' });
    expect(c.listMail).toHaveBeenCalledWith(2, { folder: 'TRASH', limit: 20 });
    await tool(c, 'list_mail').handler({ accountId: 2, folder: 'Projects' });
    expect(c.listMail).toHaveBeenLastCalledWith(2, { folder: 'Projects', limit: 20 });
  });

  it('WP-1681: restore_mail → client.restoreMail(accountId, messageIds) 결과(건별 ok·error)를 그대로 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreMail).mockResolvedValue({ results: [{ messageId: 7, ok: true }, { messageId: 8, ok: false, error: 'x' }] });
    const out = await tool(c, 'restore_mail').handler({ accountId: 2, messageIds: [7, 8] });
    expect(c.restoreMail).toHaveBeenCalledWith(2, [7, 8]);
    expect(JSON.parse(resultText(out))).toEqual({ results: [{ messageId: 7, ok: true }, { messageId: 8, ok: false, error: 'x' }] });
  });

  it('WP-1681: restore_mail 은 messageIds 가 비었거나 100 개를 넘으면 호출하지 않고 throw', async () => {
    const c = mockClient();
    await expect(tool(c, 'restore_mail').handler({ accountId: 2, messageIds: [] })).rejects.toThrow();
    await expect(tool(c, 'restore_mail').handler({ accountId: 2, messageIds: Array.from({ length: 101 }, (_, i) => i + 1) })).rejects.toThrow();
    expect(c.restoreMail).not.toHaveBeenCalled();
  });

  it('WP-1681: restore_mail 은 되돌릴 수 있는 쓰기(destructive 아님)이며 메일 서버에 닿고, 완전 삭제 도구는 없다', () => {
    expect(tool(mockClient(), 'restore_mail')).toMatchObject({ kind: 'write', hints: { destructive: false, idempotent: false, openWorld: true } });
    const names = buildMailTools(mockClient()).map((t) => t.name);
    expect(names.filter((n) => /delete|purge|trash|empty/.test(n))).toEqual([]);
  });

  it('list_mail → unreadOnly 를 클라이언트의 unread 로 관통한다 (#466)', async () => {
    const c = mockClient();
    await tool(c, 'list_mail').handler({ accountId: 1, folder: 'INBOX', unreadOnly: true, limit: 20 });
    expect(c.listMail).toHaveBeenCalledWith(1, { folder: 'INBOX', limit: 20, unread: true });
  });

  it('WP-357: list_mail → category·needsReply 를 클라이언트로 관통한다', async () => {
    const c = mockClient();
    await tool(c, 'list_mail').handler({ accountId: 1, category: '업무', needsReply: true });
    expect(c.listMail).toHaveBeenCalledWith(1, { folder: 'INBOX', limit: 20, category: '업무', needsReply: true });
  });

  it('WP-1742: list_mail flagged:true → client.listMail 에 flagged 를 관통하고, 행의 folderName(원래 메일함)은 내되 folderId·folderRole(화면 판정용 내부 값)은 뺀다', async () => {
    const c = mockClient();
    vi.mocked(c.listMail).mockResolvedValue([{ id: 1, subject: '메일', flagged: true, folderName: 'Projects', folderId: 5, folderRole: 'USER' }]);
    const out = await tool(c, 'list_mail').handler({ accountId: 1, flagged: true });
    expect(c.listMail).toHaveBeenCalledWith(1, { folder: 'INBOX', limit: 20, flagged: true });
    expect(JSON.parse(resultText(out))).toEqual([{ id: 1, subject: '메일', flagged: true, folderName: 'Projects' }]);
  });

  it('WP-2029: list_mail 행의 confidential 은 true 일 때만 싣고 false 는 뺀다', async () => {
    const c = mockClient();
    vi.mocked(c.listMail).mockResolvedValue([
      { id: 1, subject: '일반', confidential: false },
      { id: 2, subject: '기밀', confidential: true },
    ]);
    const out = await tool(c, 'list_mail').handler({ accountId: 1 });
    expect(JSON.parse(resultText(out))).toEqual([
      { id: 1, subject: '일반' },
      { id: 2, subject: '기밀', confidential: true },
    ]);
  });

  it('WP-357: list_mail 은 분류 enum 밖의 값을 거부한다(서버는 검증하지 않아 오타가 조용히 빈 목록이 된다)', async () => {
    const c = mockClient();
    await expect(tool(c, 'list_mail').handler({ accountId: 1, category: '업무용' })).rejects.toThrow();
    expect(c.listMail).not.toHaveBeenCalled();
  });

  it('list_mail 은 옛 파라미터 unread 를 인식하지 않는다(unreadOnly 만)', async () => {
    // 모르는 키는 zod 가 버린다 — 옛 이름으로 보내면 안 읽은 필터가 걸리지 않는다는 점을 고정한다.
    const c = mockClient();
    await tool(c, 'list_mail').handler({ accountId: 1, unread: true });
    expect(vi.mocked(c.listMail).mock.calls[0][1].unread).toBeUndefined();
  });

  it('get_mail → client.getMail(messageId)', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue({ id: 9, bodyText: '본문' });
    const out = await tool(c, 'get_mail').handler({ messageId: 9 });
    expect(c.getMail).toHaveBeenCalledWith(9);
    expect(JSON.parse(resultText(out))).toEqual({ id: 9, bodyText: '본문' });
  });

  it('get_mail_conversation calls client with messageId and returns items with folderName', async () => {
    const c = mockClient();
    vi.mocked(c.getMailConversation).mockResolvedValue([
      {
        id: 12, accountId: 1, threadId: 't', fromAddress: 'a@x.com', fromName: 'A', subject: 'Re: 건', snippet: '답',
        receivedAt: '2026-12-17T01:00:00Z', seen: true, flagged: false, hasAttachment: false, aiCategory: null, aiNeedsReply: null,
        categoryPending: false, categoryFailed: false, externalSender: false, categoryByMe: false,
        folderName: '받은편지함', folderId: 5, folderRole: 'INBOX', confidential: false, conversation: null,
      },
    ]);
    const out = await tool(c, 'get_mail_conversation').handler({ messageId: 7 });
    expect(c.getMailConversation).toHaveBeenCalledWith(7);
    const items = JSON.parse(resultText(out));
    expect(items).toHaveLength(1);
    // 목록 행 뷰 + folderName·folderRole(대화는 폴더를 가로지르므로 어느 메일함 메일인지 알려 준다). 내부 id 와 빈 값은 뺀다.
    expect(items[0]).toMatchObject({ id: 12, subject: 'Re: 건', folderName: '받은편지함', folderRole: 'INBOX' });
    expect(items[0]).not.toHaveProperty('accountId');
    expect(items[0]).not.toHaveProperty('folderId');
    expect(items[0]).not.toHaveProperty('conversation');
  });

  it('get_mail_conversation 은 messageId 가 0 이면 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'get_mail_conversation').handler({ messageId: 0 })).rejects.toThrow();
    expect(c.getMailConversation).not.toHaveBeenCalled();
  });

  it('WP-357: get_mail 은 이 메일로 만든 이슈가 있으면 issueKey 를 싣고, 없으면 키를 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue({ id: 9, bodyText: '본문' });
    expect(JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })))).not.toHaveProperty('issueKey');
    vi.mocked(c.getMailLinkedIssue).mockResolvedValue({ issueKey: 'WP-12' });
    const out = JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })));
    expect(c.getMailLinkedIssue).toHaveBeenCalledWith(9);
    expect(out).toMatchObject({ id: 9, issueKey: 'WP-12' });
  });

  it('WP-2030: get_mail → confidential 은 true 일 때만 싣고 false 면 키를 뺀다(목록과 같은 규칙)', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue({ id: 9, bodyText: '본문', confidential: true });
    expect(JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })))).toMatchObject({ confidential: true });
    vi.mocked(c.getMail).mockResolvedValue({ id: 9, bodyText: '본문', confidential: false });
    expect(JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })))).not.toHaveProperty('confidential');
  });

  it('WP-357: 연결 이슈 조회가 실패해도 메일 읽기는 막지 않는다(부가 정보)', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue({ id: 9, bodyText: '본문' });
    vi.mocked(c.getMailLinkedIssue).mockRejectedValue(new Error('boom'));
    expect(JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })))).toEqual({ id: 9, bodyText: '본문' });
  });

  // 서버 EmailMessageDetail 형태.
  const detail = {
    id: 9, threadId: 't-1', messageId: '<abc@mail>', fromAddress: 'a@x.com', fromName: '앨리스', toAddresses: 'me@x.com', ccAddresses: null, bccAddresses: null,
    subject: '견적', sentAt: '2026-10-01T00:00:00Z', receivedAt: '2026-10-01T00:00:05Z', seen: false,
    bodyText: '안녕하세요\n견적 보냅니다.', bodyHtml: '<html><head><style>p{color:red}</style></head><body><p style="margin:0">안녕하세요</p><p>견적 보냅니다.</p></body></html>',
    attachments: [{ id: 1, filename: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10, contentId: null }],
  };

  it('WP-353: get_mail 은 bodyHtml 을 빼고 bodyText 만 주며, 내부 헤더 id·값 없는 키·첨부 contentId 를 정리한다', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue(detail);
    const out = JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })));
    expect(out).not.toHaveProperty('bodyHtml');
    expect(out).not.toHaveProperty('threadId');
    expect(out).not.toHaveProperty('messageId');
    expect(out).not.toHaveProperty('ccAddresses');
    expect(out.bodyText).toBe('안녕하세요\n견적 보냅니다.');
    expect(out.attachments).toEqual([{ attachmentId: 1, filename: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10 }]);
    expect(out).toMatchObject({ id: 9, subject: '견적', fromAddress: 'a@x.com', seen: false });
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(detail).length * 0.75);
  });

  it('WP-353: 평문이 비었거나 공백뿐이고 HTML 이 있으면 HTML 을 평문으로 바꿔 bodyText 를 채운다', async () => {
    const c = mockClient();
    for (const bodyText of [null, '', '   \n ']) {
      vi.mocked(c.getMail).mockResolvedValue({ ...detail, bodyText });
      const out = JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 })));
      expect(out.bodyText).toBe('안녕하세요\n견적 보냅니다.');
      expect(out).not.toHaveProperty('bodyHtml');
    }
  });

  it('WP-353: 평문도 HTML 도 없으면 빈 bodyText 를 준다', async () => {
    const c = mockClient();
    vi.mocked(c.getMail).mockResolvedValue({ ...detail, bodyText: null, bodyHtml: null });
    expect(JSON.parse(resultText(await tool(c, 'get_mail').handler({ messageId: 9 }))).bodyText).toBe('');
  });

  it('WP-353: list_mail 행은 accountId·threadId 와 값 없는 키를 빼고, categoryPending 은 true 일 때만 남긴다', async () => {
    const c = mockClient();
    const row = { id: 1, accountId: 2, threadId: 't', fromAddress: 'a@x.com', fromName: '앨리스', subject: '견적', snippet: '안녕', receivedAt: '2026-10-01T00:00:00Z', seen: false, hasAttachment: false, aiCategory: null, aiNeedsReply: null, categoryPending: false, categoryFailed: false };
    vi.mocked(c.listMail).mockResolvedValue([row, { ...row, id: 2, aiCategory: '업무', aiNeedsReply: true }, { ...row, id: 3, categoryPending: true }, { ...row, id: 4, categoryPending: true, categoryFailed: true }]);
    const out = JSON.parse(resultText(await tool(c, 'list_mail').handler({ accountId: 2 })));
    expect(out[0]).toEqual({ id: 1, fromAddress: 'a@x.com', fromName: '앨리스', subject: '견적', snippet: '안녕', receivedAt: '2026-10-01T00:00:00Z', seen: false, hasAttachment: false });
    expect(out[1]).toMatchObject({ aiCategory: '업무', aiNeedsReply: true });
    expect(out[1]).not.toHaveProperty('categoryPending');
    expect(out[2].categoryPending).toBe(true);
    expect(out[2]).not.toHaveProperty('categoryFailed');
    expect(out[3].categoryPending).toBe(true);
    expect(out[3]).not.toHaveProperty('categoryFailed'); // WP-1347: REST 전용 — 입력이 true 여도 노출 안 함
    expect(JSON.stringify(out[0]).length).toBeLessThan(JSON.stringify(row).length * 0.8);
  });

  it('get_mail 은 messageId 누락 시 zod 파싱을 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'get_mail').handler({})).rejects.toThrow();
    expect(c.getMail).not.toHaveBeenCalled();
  });
});

describe('메일 AI·처리 (#855)', () => {
  it('get_mail_summary / draft_mail_reply / draft_issue_from_mail 은 messageId 로 서버 결과를 그대로 준다', async () => {
    const c = mockClient();
    expect(JSON.parse(resultText(await tool(c, 'get_mail_summary').handler({ messageId: 3 })))).toEqual({ summary: '요약' });
    expect(JSON.parse(resultText(await tool(c, 'draft_mail_reply').handler({ messageId: 3 })))).toEqual({ draftBody: '초안' });
    expect(JSON.parse(resultText(await tool(c, 'draft_issue_from_mail').handler({ messageId: 3 })))).toEqual({ title: 't' });
    for (const fn of [c.getMailSummary, c.draftMailReply, c.draftIssueFromMail]) expect(fn).toHaveBeenCalledWith(3);
  });

  it('create_issue_from_mail → 담당자 username 을 해석해 이슈를 만든다', async () => {
    const c = mockClient();
    const out = JSON.parse(
      resultText(await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: '견적 회신', assignees: ['alice'] })),
    );
    expect(c.promoteMailToIssue).toHaveBeenCalledWith(3, { projectKey: 'WP', title: '견적 회신', assigneeIds: [10] });
    expect(out).toEqual({ issueKey: 'WP-9', created: true });
  });

  // WP-954: reporter 'sender' 만 SENDER 로 싣고, 'me'·생략은 싣지 않는다(서버 기본 = 나).
  it('WP-954: create_issue_from_mail 은 reporter sender 를 SENDER 로 보낸다', async () => {
    const c = mockClient();
    await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: '요청', reporter: 'sender' });
    expect(c.promoteMailToIssue).toHaveBeenCalledWith(3, { projectKey: 'WP', title: '요청', reporter: 'SENDER' });
    vi.mocked(c.promoteMailToIssue).mockClear();
    await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: '요청', reporter: 'me' });
    expect(c.promoteMailToIssue).toHaveBeenCalledWith(3, { projectKey: 'WP', title: '요청' });
  });

  it('WP-356: create_issue_from_mail → 유형·라벨 이름을 id 로 바꿔 승격 요청에 싣고, 모르는 유형이면 만들지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't', type: 'BUG', labels: ['고객'] });
    expect(c.promoteMailToIssue).toHaveBeenCalledWith(3, expect.objectContaining({ typeId: 2, labelIds: [100], labelNames: [] }));
    vi.mocked(c.promoteMailToIssue).mockClear();
    await expect(tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't', type: '없음', labels: ['새것'] })).rejects.toThrow(
      '사용 가능',
    );
    expect(c.promoteMailToIssue).not.toHaveBeenCalled();
  });

  it('WP-394: create_issue_from_mail 은 없는 라벨만 이름으로 넘기고(서버가 만든다) createdLabels 로 알린다', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't', labels: ['고객', '긴급'] })));
    expect(c.promoteMailToIssue).toHaveBeenCalledWith(3, expect.objectContaining({ labelIds: [100], labelNames: ['긴급'] }));
    expect(out).toEqual({ issueKey: 'WP-9', created: true, createdLabels: ['긴급'] });
  });

  it('WP-394: 이미 연결된 이슈가 있으면(409) 서버가 라벨도 만들지 않으므로 createdLabels 를 싣지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.promoteMailToIssue).mockRejectedValue(Object.assign(new Error('dup'), { response: { status: 409 } }));
    vi.mocked(c.getMailLinkedIssue).mockResolvedValue({ issueKey: 'WP-7' } as never);
    const out = JSON.parse(resultText(await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't', labels: ['긴급'] })));
    expect(out).toEqual({ issueKey: 'WP-7', created: false });
  });

  // 중복 판정은 서버(#859)가 한다 — 409 면 새로 만들지 않고 기존 연결 이슈 키를 알린다.
  it('create_issue_from_mail → 서버가 409 면 기존 연결 이슈 키를 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.promoteMailToIssue).mockRejectedValue({ response: { status: 409 } });
    vi.mocked(c.getMailLinkedIssue).mockResolvedValue({ issueKey: 'WP-2' });
    const out = JSON.parse(resultText(await tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't' })));
    expect(out).toEqual({ issueKey: 'WP-2', created: false });
  });

  it('create_issue_from_mail → 409 가 아닌 오류는 그대로 던진다', async () => {
    const c = mockClient();
    vi.mocked(c.promoteMailToIssue).mockRejectedValue({ response: { status: 403 } });
    await expect(tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't' })).rejects.toEqual({
      response: { status: 403 },
    });
    expect(c.getMailLinkedIssue).not.toHaveBeenCalled();
  });

  it('create_issue_from_mail → 모르는 담당자면 만들지 않고 throw', async () => {
    const c = mockClient();
    await expect(
      tool(c, 'create_issue_from_mail').handler({ messageId: 3, projectKey: 'WP', title: 't', assignees: ['ghost'] }),
    ).rejects.toThrow('ghost');
    expect(c.promoteMailToIssue).not.toHaveBeenCalled();
  });

  it('mark_mail_read → client.markMailRead(messageId) 호출 후 ok', async () => {
    const c = mockClient();
    const out = await tool(c, 'mark_mail_read').handler({ messageId: 3 });
    expect(out).toBe('ok');
    expect(c.markMailRead).toHaveBeenCalledWith(3);
    expect(c.markMailUnread).not.toHaveBeenCalled();
  });

  it('WP-357: mark_mail_read read:false → client.markMailUnread(messageId), 읽음 처리는 부르지 않는다', async () => {
    const c = mockClient();
    expect(await tool(c, 'mark_mail_read').handler({ messageId: 3, read: false })).toBe('ok');
    expect(c.markMailUnread).toHaveBeenCalledWith(3);
    expect(c.markMailRead).not.toHaveBeenCalled();
  });

  it('WP-1741: flag_mail → client.setMailFlagged(messageId, true) 후 ok, flagged 를 빠뜨려도 끄지 않는다(기본 켜기)', async () => {
    const c = mockClient();
    expect(await tool(c, 'flag_mail').handler({ messageId: 3 })).toBe('ok');
    expect(c.setMailFlagged).toHaveBeenLastCalledWith(3, true);
  });

  it('WP-1741: flag_mail flagged:false → 별표 해제', async () => {
    const c = mockClient();
    expect(await tool(c, 'flag_mail').handler({ messageId: 3, flagged: false })).toBe('ok');
    expect(c.setMailFlagged).toHaveBeenLastCalledWith(3, false);
    await expect(tool(c, 'flag_mail').handler({ messageId: 0 })).rejects.toThrow();
  });

  it('WP-1741: list_mail 행의 flagged 는 true 일 때만 남긴다(categoryPending 과 같은 이유)', async () => {
    const c = mockClient();
    const row = { id: 1, accountId: 2, threadId: 't', subject: '견적', seen: true, flagged: false, hasAttachment: false, categoryPending: false };
    vi.mocked(c.listMail).mockResolvedValue([row, { ...row, id: 2, flagged: true }]);
    const out = JSON.parse(resultText(await tool(c, 'list_mail').handler({ accountId: 2 })));
    expect(out[0]).not.toHaveProperty('flagged');
    expect(out[1].flagged).toBe(true);
  });

  it('sync_mail → 서버 MailSyncResult 의 건수(fetched·saved·seenChanged)를 JSON 으로 돌려준다 (WP-353)', async () => {
    const c = mockClient();
    expect(JSON.parse(resultText(await tool(c, 'sync_mail').handler({ accountId: 5 })))).toEqual({ fetched: 3, saved: 2, seenChanged: 1 });
    expect(c.syncMail).toHaveBeenCalledWith(5);
    await expect(tool(c, 'sync_mail').handler({ accountId: 0 })).rejects.toThrow();
  });

  it('sync_mail 은 서버 결과 필드가 빠져도 0 으로 채운다(알 수 없는 필드는 싣지 않는다)', async () => {
    const c = mockClient();
    vi.mocked(c.syncMail).mockResolvedValue({ saved: 4, extra: 'x' });
    expect(JSON.parse(resultText(await tool(c, 'sync_mail').handler({ accountId: 5 })))).toEqual({ fetched: 0, saved: 4, seenChanged: 0 });
    vi.mocked(c.syncMail).mockResolvedValue(undefined);
    expect(JSON.parse(resultText(await tool(c, 'sync_mail').handler({ accountId: 5 })))).toEqual({ fetched: 0, saved: 0, seenChanged: 0 });
  });

  it('sync_mail 은 이미 동기화 중이면 새로 시작하지 않고 alreadySyncing 과 진행 상태를 알린다 (WP-353)', async () => {
    const c = mockClient();
    vi.mocked(c.getMailSyncStatus).mockResolvedValue({ phase: 'BODIES', total: 40, done: 12, running: true });
    expect(JSON.parse(resultText(await tool(c, 'sync_mail').handler({ accountId: 5 })))).toEqual({ alreadySyncing: true, phase: 'BODIES', done: 12, total: 40 });
    expect(c.getMailSyncStatus).toHaveBeenCalledWith(5);
    expect(c.syncMail).not.toHaveBeenCalled();
  });

  it('sync_mail 설명은 결과 필드와 이미 동기화 중인 경우를 안내한다', () => {
    expect(tool(mockClient(), 'sync_mail').description).toMatch(/saved/);
    expect(tool(mockClient(), 'sync_mail').description).toMatch(/alreadySyncing/);
    expect(tool(mockClient(), 'sync_mail').description).toMatch(/best effort/); // 확인-호출 사이 경쟁 구간을 밝힌다
  });

  it('sync_mail 은 원본 메일 서버에 닿으므로 openWorld 이고, 읽음 상태 덮어쓰기·삭제 반영이 있어 destructive, 멱등은 아니다', () => {
    expect(tool(mockClient(), 'sync_mail')).toMatchObject({
      kind: 'write',
      hints: { destructive: true, idempotent: false, openWorld: true },
    });
  });

  // WP-1341: 내 메일 분류 바꾸기 — 서버 PUT 을 그대로 부르고, 화면 전용 learnable 은 빼고 {aiCategory, categoryByMe} 만 돌려준다.
  it('update_mail_category → client.setMailCategory(messageId, category) 결과에서 aiCategory·categoryByMe 만 돌려준다 (WP-1341)', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await tool(c, 'update_mail_category').handler({ messageId: 7, category: '프로모션' })));
    expect(out).toEqual({ aiCategory: '프로모션', categoryByMe: true });
    expect(c.setMailCategory).toHaveBeenCalledWith(7, '프로모션');
  });

  it('update_mail_category 의 category:null 은 그대로 null 로 보내 AI 분류로 되돌린다 (WP-1341)', async () => {
    const c = mockClient();
    vi.mocked(c.setMailCategory).mockResolvedValue({ aiCategory: '업무', categoryByMe: false, learnable: false });
    const out = JSON.parse(resultText(await tool(c, 'update_mail_category').handler({ messageId: 7, category: null })));
    expect(out).toEqual({ aiCategory: '업무', categoryByMe: false });
    expect(c.setMailCategory).toHaveBeenCalledWith(7, null);
  });

  it('update_mail_category 는 다섯 분류 밖의 값과 빠진 category 를 거부하고 서버를 부르지 않는다 (WP-1341)', async () => {
    const c = mockClient();
    await expect(tool(c, 'update_mail_category').handler({ messageId: 7, category: '기타' })).rejects.toThrow();
    await expect(tool(c, 'update_mail_category').handler({ messageId: 7 })).rejects.toThrow();
    expect(c.setMailCategory).not.toHaveBeenCalled();
  });

  it('update_mail_category 는 되돌릴 수 있는 멱등 쓰기이고 워크스페이스 밖에 닿지 않는다 (WP-1341)', () => {
    expect(tool(mockClient(), 'update_mail_category')).toMatchObject({
      app: 'mail',
      kind: 'write',
      hints: { destructive: false, idempotent: true, openWorld: false },
    });
  });

  it('set_mail_needs_reply_done 도구는 더 이상 없다(WP-146)', () => {
    expect(buildMailTools(mockClient()).map((t) => t.name)).not.toContain('set_mail_needs_reply_done');
  });

  // WP-2396: 메일 할 일 제안 도구 3종
  it('WP-2396: list_mail_todos → 기본 SUGGESTED 로 읽고 앱 경로·accountId 를 뺀다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [
        {
          id: 7, kind: 'MY_TASK', status: 'SUGGESTED', title: '견적서 보내기', dueDate: '2026-12-11', evidence: '금요일까지', messageId: 5, accountId: 2,
          subject: '견적', mailUrl: '/mail/2/5', replyMailUrl: null, likelyDoneMailUrl: null, issueKey: null, delayed: false, undoable: false, likelyDoneKind: null,
        },
        { id: 8, kind: 'AWAITING_REPLY', status: 'SUGGESTED', title: '회신 대기', messageId: 6, accountId: 2, mailUrl: '/mail/2/6', replyMailUrl: '/mail/2/9', likelyDoneMailUrl: '/mail/2/10', delayed: true, undoable: false },
      ],
      suggestedCount: 2, acceptedCount: 1, doneCount: 0, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({})));
    expect(c.listMailTodos).toHaveBeenCalledWith('SUGGESTED');
    const [a, b] = res.items;
    for (const k of ['mailUrl', 'replyMailUrl', 'likelyDoneMailUrl', 'accountId', 'delayed', 'undoable', 'issueKey', 'likelyDoneKind']) expect(a).not.toHaveProperty(k);
    expect(a).toMatchObject({ id: 7, kind: 'MY_TASK', title: '견적서 보내기', dueDate: '2026-12-11', evidence: '금요일까지', messageId: 5, subject: '견적' });
    expect(b.delayed).toBe(true);
    expect(b).not.toHaveProperty('accountId');
    expect(res).toMatchObject({ suggestedCount: 2, acceptedCount: 1, doneCount: 0 });
    expect(res).not.toHaveProperty('defaultProjectKey');
  });

  it('WP-2396: list_mail_todos → defaultProjectKey 가 있으면 싣는다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [], suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: 'SALES' });
    expect(JSON.parse(String(await tool(c, 'list_mail_todos').handler({}))).defaultProjectKey).toBe('SALES');
  });

  it('WP-2396: list_mail_todos → status 를 그대로 넘기고 모르는 값은 거절', async () => {
    const c = mockClient();
    await tool(c, 'list_mail_todos').handler({ status: 'DONE' });
    expect(c.listMailTodos).toHaveBeenLastCalledWith('DONE');
    await expect(tool(c, 'list_mail_todos').handler({ status: 'FOO' })).rejects.toThrow();
  });

  it('WP-2396: accept_mail_todo → projectKey·title·dueDate 를 실어 담는다', async () => {
    const c = mockClient();
    const res = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', title: '견적서 보내기', dueDate: '2026-12-11' });
    expect(c.acceptMailTodo).toHaveBeenCalledWith(7, { projectKey: 'WP', title: '견적서 보내기', dueDate: '2026-12-11' });
    expect(JSON.parse(String(res))).toEqual({ issueKey: 'WP-9', created: true });
  });

  it('WP-2396: accept_mail_todo → dueDate null 이면 clearDueDate', async () => {
    const c = mockClient();
    await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', dueDate: null });
    expect(c.acceptMailTodo).toHaveBeenCalledWith(7, { projectKey: 'WP', clearDueDate: true });
    expect((c.acceptMailTodo as ReturnType<typeof vi.fn>).mock.calls[0][1]).not.toHaveProperty('dueDate');
  });

  it('WP-2396: accept_mail_todo → dueDate 형식이 틀리면 거절', async () => {
    const c = mockClient();
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', dueDate: '12/11' })).rejects.toThrow();
  });
  it('WP-2396: accept_mail_todo → 없는 날짜(2026-02-30)는 서버를 부르지 않고 거절', async () => {
    const c = mockClient();
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', dueDate: '2026-02-30' })).rejects.toThrow();
    expect(c.acceptMailTodo).not.toHaveBeenCalled();
  });
  // 리뷰 후속: regex 를 통과하지 못한 값도 refine 이 돌아 RangeError 가 새던 것 — 검증 오류(ZodError)로 돌아가야 한다.
  it.each(['tomorrow', '2026-13-01', '2026-00-10'])('리뷰 후속: accept_mail_todo → dueDate %s 는 RangeError 가 아니라 검증 오류', async (dueDate) => {
    const c = mockClient();
    const err = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', dueDate }).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RangeError);
    expect((err as Error).name).toBe('ZodError');
    expect(c.acceptMailTodo).not.toHaveBeenCalled();
  });
  it('리뷰 후속: accept_mail_todo → 공백만 있는 title 은 거절하고 앞뒤 공백은 지워 보낸다', async () => {
    const c = mockClient();
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', title: '   ' })).rejects.toThrow();
    expect(c.acceptMailTodo).not.toHaveBeenCalled();
    await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', title: '  견적서 보내기 ' });
    expect(c.acceptMailTodo).toHaveBeenCalledWith(7, { projectKey: 'WP', title: '견적서 보내기' });
  });
  it('리뷰 후속: accept_mail_todo 설명은 created:false 면 인자가 반영되지 않음을 밝힌다', () => {
    expect(tool(mockClient(), 'accept_mail_todo').description).toContain('args ignored');
  });

  it('WP-2396: list_mail_todos → DONE 목록의 행 status 는 DONE 으로 고쳐 싣는다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [{ id: 7, kind: 'AWAITING_REPLY', status: 'ACCEPTED', title: '자료 받기', issueKey: 'WP-9', autoCompletedAt: '2026-12-06T00:00:00Z' }],
      suggestedCount: 0, acceptedCount: 0, doneCount: 1, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({ status: 'DONE' })));
    expect(res.items[0]).toMatchObject({ id: 7, status: 'DONE', issueKey: 'WP-9' });
  });
  // 리뷰 후속: 「완료된 듯」(이슈 열림·완료 확정 대기) 행까지 DONE 으로 덮으면 AI 가 끝난 일로 말한다 — LIKELY_DONE 으로 가른다.
  it('리뷰 후속: list_mail_todos → DONE 목록의 「완료된 듯」 행은 LIKELY_DONE, 자동 완료 행은 DONE', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [
        { id: 8, kind: 'MY_TASK', status: 'ACCEPTED', title: '견적서 보내기', issueKey: 'WP-10', likelyDoneKind: 'DONE', likelyDoneAt: '2026-12-06T01:00:00Z' },
        { id: 7, kind: 'AWAITING_REPLY', status: 'ACCEPTED', title: '자료 받기', issueKey: 'WP-9', autoCompletedAt: '2026-12-06T00:00:00Z', likelyDoneKind: null },
      ],
      suggestedCount: 0, acceptedCount: 0, doneCount: 2, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({ status: 'DONE' })));
    expect(res.items.map((r: { id: number; status: string }) => [r.id, r.status])).toEqual([[8, 'LIKELY_DONE'], [7, 'DONE']]);
    expect(res.items[0]).toMatchObject({ likelyDoneKind: 'DONE' });
  });
  it('리뷰 후속: list_mail_todos → DONE 이 아닌 목록은 행 status 를 그대로 싣는다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [{ id: 7, kind: 'MY_TASK', status: 'ACCEPTED', title: '견적서 보내기', issueKey: 'WP-9' }],
      suggestedCount: 0, acceptedCount: 1, doneCount: 0, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({ status: 'ACCEPTED' })));
    expect(res.items[0].status).toBe('ACCEPTED');
  });
  it('WP-2973 리뷰 후속: list_mail_todos(ACCEPTED) → 이슈가 다시 열린 「완료로 담기」 행(COMPLETED)은 ACCEPTED·reopened 로 싣는다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [
        { id: 7, kind: 'MY_TASK', status: 'COMPLETED', title: '견적서 보내기', issueKey: 'WP-9' },
        { id: 8, kind: 'MY_TASK', status: 'ACCEPTED', title: '자료 받기', issueKey: 'WP-10' },
      ],
      suggestedCount: 0, acceptedCount: 2, doneCount: 0, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({ status: 'ACCEPTED' })));
    expect(res.items[0]).toMatchObject({ id: 7, status: 'ACCEPTED', reopened: true });
    expect(res.items[1].status).toBe('ACCEPTED');
    expect(res.items[1]).not.toHaveProperty('reopened');
  });


  it('WP-2396: accept_mail_todo → projectKey 가 없으면 defaultProjectKey', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [], suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: 'SALES' });
    await tool(c, 'accept_mail_todo').handler({ id: 7 });
    expect(c.acceptMailTodo).toHaveBeenCalledWith(7, { projectKey: 'SALES' });
  });

  it('WP-2396: accept_mail_todo → projectKey 도 기본값도 없으면 담지 않는다', async () => {
    const c = mockClient();
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7 })).rejects.toThrow(/projectKey/);
    expect(c.acceptMailTodo).not.toHaveBeenCalled();
  });

  it('WP-2396: accept_mail_todo → 409 면 담은 목록의 이슈 키를 알린다', async () => {
    const c = mockClient();
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 409 } });
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({ items: [{ id: 7, issueKey: 'WP-9' }], suggestedCount: 0, acceptedCount: 1, doneCount: 0, defaultProjectKey: null });
    const res = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' });
    expect(c.listMailTodos).toHaveBeenCalledWith('ACCEPTED');
    expect(JSON.parse(String(res))).toEqual({ issueKey: 'WP-9', created: false });
  });

  it('WP-2396: accept_mail_todo → 409 이고 ACCEPTED 에 없으면 DONE(자동 완료) 목록에서 이슈 키를 찾는다', async () => {
    const c = mockClient();
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 409 } });
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockImplementation(async (status: string) => ({
      items: status === 'DONE' ? [{ id: 7, issueKey: 'WP-9' }] : [],
      suggestedCount: 0, acceptedCount: 0, doneCount: 1, defaultProjectKey: null,
    }));
    const res = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' });
    expect(c.listMailTodos).toHaveBeenCalledWith('DONE');
    expect(JSON.parse(String(res))).toEqual({ issueKey: 'WP-9', created: false });
  });

  it('WP-2396: accept_mail_todo → 409 인데 목록 응답이 이상하면(items 가 배열 아님) 원래 오류를 던진다', async () => {
    const c = mockClient();
    const err = { response: { status: 409 } };
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue(err);
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({ suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: null });
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' })).rejects.toBe(err);
  });

  it('WP-2396: accept_mail_todo → 409 인데 담은 목록에 없으면 원래 오류를 던진다', async () => {
    const c = mockClient();
    const err = { response: { status: 409 } };
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue(err);
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' })).rejects.toBe(err);
  });

  it('WP-2396: accept_mail_todo → 404 는 그대로 던진다', async () => {
    const c = mockClient();
    const err = { response: { status: 404 } };
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue(err);
    await expect(tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' })).rejects.toBe(err);
    expect(c.listMailTodos).not.toHaveBeenCalled();
  });

  // WP-2973: 이미 처리한 제안을 이슈 없이 완료로 옮기는 도구, 완료로 담기 옵션, DONE 목록의 COMPLETED 행
  it('WP-2973: complete_mail_todo → client.completeMailTodo 를 부르고 {id,status:COMPLETED} 를 돌려준다', async () => {
    const c = mockClient();
    const res = await tool(c, 'complete_mail_todo').handler({ id: 7 });
    expect(c.completeMailTodo).toHaveBeenCalledWith(7);
    expect(JSON.parse(String(res))).toEqual({ id: 7, status: 'COMPLETED' });
  });
  it('WP-2973: complete_mail_todo → 409(이미 처리됨)·404 는 그대로 던지고, id 가 틀리면 서버를 부르지 않는다', async () => {
    const c = mockClient();
    const err = { response: { status: 409 } };
    (c.completeMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue(err);
    await expect(tool(c, 'complete_mail_todo').handler({ id: 7 })).rejects.toBe(err);
    await expect(tool(c, 'complete_mail_todo').handler({ id: 0 })).rejects.toThrow();
    expect(c.completeMailTodo).toHaveBeenCalledTimes(1);
  });
  it('WP-2973: complete_mail_todo 설명은 이슈를 만들지 않음과 되돌리기는 앱 완료 탭임을 밝힌다', () => {
    const d = tool(mockClient(), 'complete_mail_todo').description;
    expect(d).toContain('no issue');
    expect(d).toContain('app');
  });
  it('WP-2973: accept_mail_todo → done:true 면 body 에 done:true 를 싣는다', async () => {
    const c = mockClient();
    const res = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', done: true });
    expect(c.acceptMailTodo).toHaveBeenCalledWith(7, { projectKey: 'WP', done: true });
    expect(JSON.parse(String(res))).toEqual({ issueKey: 'WP-9', created: true, done: true });
  });
  it('WP-2973: accept_mail_todo → done 을 주지 않거나 false 면 body 에 done 을 싣지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP' });
    await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', done: false });
    for (const call of (c.acceptMailTodo as ReturnType<typeof vi.fn>).mock.calls) expect(call[1]).not.toHaveProperty('done');
  });
  it('WP-2973: list_mail_todos → DONE 목록의 COMPLETED 행은 COMPLETED 로, decidedAt·issueKey 는 그대로 싣는다', async () => {
    const c = mockClient();
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockResolvedValue({
      items: [
        { id: 9, kind: 'MY_TASK', status: 'COMPLETED', title: '이미 보냄', decidedAt: '2026-12-17T01:00:00Z' },
        { id: 10, kind: 'MY_TASK', status: 'COMPLETED', title: '담고 완료', issueKey: 'WP-11', decidedAt: '2026-12-17T02:00:00Z' },
        { id: 7, kind: 'AWAITING_REPLY', status: 'ACCEPTED', title: '자료 받기', issueKey: 'WP-9', autoCompletedAt: '2026-12-06T00:00:00Z' },
      ],
      suggestedCount: 0, acceptedCount: 0, doneCount: 3, defaultProjectKey: null,
    });
    const res = JSON.parse(String(await tool(c, 'list_mail_todos').handler({ status: 'DONE' })));
    expect(res.items.map((r: { id: number; status: string }) => [r.id, r.status])).toEqual([[9, 'COMPLETED'], [10, 'COMPLETED'], [7, 'DONE']]);
    expect(res.items[0]).toMatchObject({ decidedAt: '2026-12-17T01:00:00Z' });
    expect(res.items[0]).not.toHaveProperty('issueKey');
    expect(res.items[1]).toMatchObject({ issueKey: 'WP-11' });
  });
  it('WP-2973: accept_mail_todo → 409 이고 완료로 담긴 행(COMPLETED, issueKey 있음)도 DONE 목록에서 이슈 키를 찾는다', async () => {
    const c = mockClient();
    (c.acceptMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 409 } });
    (c.listMailTodos as ReturnType<typeof vi.fn>).mockImplementation(async (status: string) => ({
      items: status === 'DONE' ? [{ id: 7, status: 'COMPLETED', issueKey: 'WP-11' }] : [],
      suggestedCount: 0, acceptedCount: 0, doneCount: 1, defaultProjectKey: null,
    }));
    const res = await tool(c, 'accept_mail_todo').handler({ id: 7, projectKey: 'WP', done: true });
    expect(JSON.parse(String(res))).toEqual({ issueKey: 'WP-11', created: false });
  });

  it('WP-2396: dismiss_mail_todo → 할 일 아님 처리, 409 는 그대로', async () => {
    const c = mockClient();
    expect(await tool(c, 'dismiss_mail_todo').handler({ id: 7 })).toBe('ok');
    expect(c.dismissMailTodo).toHaveBeenCalledWith(7);
    const err = { response: { status: 409 } };
    (c.dismissMailTodo as ReturnType<typeof vi.fn>).mockRejectedValue(err);
    await expect(tool(c, 'dismiss_mail_todo').handler({ id: 7 })).rejects.toBe(err);
  });
});
