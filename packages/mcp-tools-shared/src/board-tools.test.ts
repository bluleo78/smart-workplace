// 게시판 도구(WP-3169) — 목록·글 읽기와 게시 초안 저장. 목은 서버 record(BoardSummary·PostRow·PostDetail·PostDraftDetail)의 필드를 따른다.
import { describe, expect, it, vi } from 'vitest';
import { buildBoardTools } from './board-tools.js';
import { resultText } from './mcp-content.js';

const person = { userId: 7, name: '김민수', kind: 'HUMAN', department: '인사팀', avatarUrl: '/a.png' };
const row = {
  id: 31, boardId: 4, boardName: '공지', postNo: 12, title: '점검 안내', author: person, createdAt: 't', viewCount: 3,
  commentCount: 0, hasAttachment: false, bookmarked: false, summary: '<@7> 님 확인 <@1', coverImageUrl: null,
  mustRead: true, pinned: false, readCount: 1, targetCount: 5, url: 'https://w.example/board/posts/31',
};
const page = (content: unknown[], over = {}) => ({ content, page: 0, size: 20, totalElements: content.length, totalPages: 1, ...over });
const detail = {
  ...row, body: '<@7> 님과 <@99> 님, 확인해 주세요', mentions: [{ id: 7, username: 'minsu', name: '김민수', kind: 'HUMAN' }],
  attachments: [{ fileId: 900, name: '일정.pdf', mimeType: 'application/pdf', sizeBytes: 5 }],
  version: 1, updatedAt: 't', edited: false, canEdit: false, commentsEnabled: true,
  board: { id: 4, name: '공지', scope: 'COMPANY', departmentName: null },
  mustReadUntil: '2026-12-31', pinnedUntil: null, canConfirm: true, confirmedAt: null, canViewReadStatus: false, aiDrafted: false,
};
const draft = {
  id: 5, boardId: 4, boardName: '공지', title: '초안', createdBy: { userId: 90, name: 'AI', kind: 'AGENT' }, createdAt: 't',
  body: '@all', mentions: [], canPublish: true, reviewer: person, url: 'https://w.example/board/drafts/5',
};

function setup(over: Record<string, unknown> = {}) {
  const client = {
    listBoards: vi.fn().mockResolvedValue([]),
    listBoardPosts: vi.fn().mockResolvedValue(page([row])),
    listRecentBoardPosts: vi.fn().mockResolvedValue(page([row])),
    listMustReadPosts: vi.fn().mockResolvedValue(page([])),
    getBoardPost: vi.fn().mockResolvedValue(detail),
    createBoardPostDraft: vi.fn().mockResolvedValue(draft),
    getMe: vi.fn().mockResolvedValue({ id: 90, username: 'bot', kind: 'AGENT' }),
    getMember: vi.fn(async (id: number) => {
      if (id === 90) return { userId: 90, username: 'bot', name: 'AI', kind: 'AGENT' };
      return { userId: 7, username: 'minsu', name: '김민수', kind: 'HUMAN' };
    }),
    // 게시·확인·조회수는 클라이언트에 없다 — 있어도 부르지 않는지 함께 본다.
    viewBoardPost: vi.fn(),
    confirmBoardPost: vi.fn(),
    ...over,
  };
  const tools = buildBoardTools(client as never);
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const run = async (name: string, args: unknown = {}) => JSON.parse(resultText(await tool(name).handler(args)));
  return { client, tools, tool, run };
}

describe('게시판 도구 (WP-3169)', () => {
  it('다섯 도구이고 쓰기는 초안 저장 하나뿐이다', () => {
    const { tools } = setup();
    expect(tools.map((t) => [t.name, t.kind])).toEqual([
      ['list_boards', 'read'],
      ['list_board_posts', 'read'],
      ['get_board_post', 'read'],
      ['list_must_read_posts', 'read'],
      ['create_board_post_draft', 'write'],
    ]);
    expect(tools.every((t) => t.app === 'board')).toBe(true);
    expect(tools[4].hints).toEqual({ destructive: false, idempotent: false });
  });

  it('list_boards 는 id·이름·범위·쓰기 가능 여부를 준다', async () => {
    const { run } = setup({
      listBoards: vi.fn().mockResolvedValue([
        { id: 4, name: '공지', description: '', scope: 'DEPARTMENT', departmentId: 2, departmentName: '인사팀', writePolicy: 'ADMIN', canManage: false, canWrite: false, muted: false },
      ]),
    });
    expect(await run('list_boards')).toEqual({ items: [{ id: 4, name: '공지', scope: 'DEPARTMENT', departmentName: '인사팀', canWrite: false }] });
  });

  it('list_board_posts 는 boardId 가 없으면 전체 최근 글, 있으면 그 게시판을 검색어·쪽과 함께 읽는다', async () => {
    const { client, run } = setup();
    await run('list_board_posts');
    expect(client.listRecentBoardPosts).toHaveBeenCalledWith({ page: 0, size: 20 });
    expect(client.listBoardPosts).not.toHaveBeenCalled();
    await run('list_board_posts', { boardId: 4, q: '점검', page: 1, size: 5 });
    expect(client.listBoardPosts).toHaveBeenCalledWith(4, { q: '점검', page: 1, size: 5 });
  });

  it('q 만 있고 boardId 가 없으면 앞뒤 공백을 뗀 검색어로 모든 게시판에서 찾는다', async () => {
    const { client, run } = setup();
    await run('list_board_posts', { q: ' 점검 ' });
    expect(client.listRecentBoardPosts).toHaveBeenCalledWith({ q: '점검', page: 0, size: 20 });
    expect(client.listBoardPosts).not.toHaveBeenCalled();
  });

  it('list_board_posts 설명은 검색에 boardId 가 필요하다고 하지 않는다', () => {
    expect(setup().tool('list_board_posts').description).not.toContain('needs boardId');
  });

  it('공백뿐인 q 는 생략한 것으로 보고, 앞뒤 공백은 떼고 보낸다', async () => {
    const { client, run } = setup();
    await run('list_board_posts', { q: '  ' });
    expect(client.listRecentBoardPosts).toHaveBeenCalledWith({ page: 0, size: 20 });
    await run('list_board_posts', { boardId: 4, q: ' \t' });
    expect(client.listBoardPosts).toHaveBeenLastCalledWith(4, { page: 0, size: 20 });
    await run('list_board_posts', { boardId: 4, q: ' 점검 ' });
    expect(client.listBoardPosts).toHaveBeenLastCalledWith(4, { q: '점검', page: 0, size: 20 });
  });

  it('목록 줄은 글쓴이 이름·url 을 싣고 요약에 남은 멘션 토큰을 지운다. 다음 쪽이 있으면 알린다', async () => {
    const { run } = setup({ listRecentBoardPosts: vi.fn().mockResolvedValue(page([row], { totalElements: 21, totalPages: 2 })) });
    const out = await run('list_board_posts');
    expect(out).toMatchObject({ total: 21, hasMore: true, nextPage: 1 });
    expect(out.items[0]).toEqual({
      id: 31, boardId: 4, boardName: '공지', title: '점검 안내', author: { name: '김민수', kind: 'HUMAN' }, createdAt: 't',
      summary: '님 확인', mustRead: true, url: 'https://w.example/board/posts/31',
    });
  });

  // WP-3451: 첨부로만 맞은 글은 어느 첨부의 어디가 맞았는지 알려 준다.
  it('list_board_posts 는 맞은 첨부를 이름·발췌로 주고, 발췌가 없으면 이름만, 첨부로 맞은 글이 아니면 키를 뺀다', async () => {
    const listed = async (over: object) => {
      const { run } = setup({ listRecentBoardPosts: vi.fn().mockResolvedValue(page([{ ...row, ...over }])) });
      return (await run('list_board_posts', { q: '휴가' })).items[0];
    };
    const hit = await listed({ matchedAttachment: { fileName: '취업규칙.pdf', excerpt: '…휴가…' } });
    expect(hit.matchedAttachment).toEqual({ name: '취업규칙.pdf', excerpt: '…휴가…' });
    const nameOnly = await listed({ matchedAttachment: { fileName: '취업규칙.pdf', excerpt: null } });
    expect(nameOnly.matchedAttachment).toEqual({ name: '취업규칙.pdf' });
    expect(await listed({ matchedAttachment: null })).not.toHaveProperty('matchedAttachment');
    expect(await listed({})).not.toHaveProperty('matchedAttachment');
  });

  it('list_board_posts 설명은 첨부도 검색한다고 알린다', () => {
    expect(setup().tool('list_board_posts').description).toContain('attachments');
  });

  it('get_board_post 는 멘션을 @이름(username) 으로, 모르는 id 는 숫자 없이 바꾸고 조회수·확인은 건드리지 않는다', async () => {
    const { client, run } = setup();
    const out = await run('get_board_post', { postId: 31 });
    expect(out.body).toBe('@김민수(minsu) 님과 @(알 수 없는 사용자) 님, 확인해 주세요');
    expect(out).toMatchObject({
      id: 31, title: '점검 안내', author: { username: 'minsu', name: '김민수' }, attachments: [{ name: '일정.pdf', attachmentId: 900 }],
      mustRead: true, mustReadUntil: '2026-12-31', canConfirm: true, aiDrafted: false, url: 'https://w.example/board/posts/31',
    });
    expect(out).not.toHaveProperty('mentions');
    expect(out).not.toHaveProperty('bodyTruncated');
    expect(client.viewBoardPost).not.toHaveBeenCalled();
    expect(client.confirmBoardPost).not.toHaveBeenCalled();
  });

  // WP-3450: read_file(source board)이 받는 이름(attachmentId)으로만 첨부를 가리킨다.
  it('get_board_post 는 첨부를 이름과 attachmentId 로 주고 fileId 는 내보내지 않는다. 첨부가 없으면 필드를 뺀다', async () => {
    const attached = { fileId: 55, name: '취업규칙.pdf', mimeType: 'application/pdf', sizeBytes: 5 };
    const some = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, attachments: [attached] }) });
    const out = await some.run('get_board_post', { postId: 31 });
    expect(out.attachments).toEqual([{ name: '취업규칙.pdf', attachmentId: 55 }]);
    expect(JSON.stringify(out)).not.toContain('fileId');
    const none = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, attachments: [] }) });
    expect(await none.run('get_board_post', { postId: 31 })).not.toHaveProperty('attachments');
  });

  // 필독을 끈 글에도 서버에는 끝 날짜가 남는다 — 지금 필독이 아니면 AI 가 기한으로 읽지 않게 뺀다.
  it('get_board_post 는 필독인 동안에만 mustReadUntil 을 싣는다', async () => {
    const on = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, mustRead: true, mustReadUntil: '2026-12-31' }) });
    expect((await on.run('get_board_post', { postId: 31 })).mustReadUntil).toBe('2026-12-31');
    const off = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, mustRead: false, mustReadUntil: '2026-12-31' }) });
    expect(await off.run('get_board_post', { postId: 31 })).not.toHaveProperty('mustReadUntil');
  });

  it('get_board_post 는 긴 본문을 푼 뒤에 offset·limit 으로 나눠 읽는다', async () => {
    const { run } = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, body: `<@7>${'가'.repeat(30)}` }) });
    const full = `@김민수(minsu)${'가'.repeat(30)}`;
    const first = await run('get_board_post', { postId: 31, limit: 10 });
    expect(first).toMatchObject({ body: full.slice(0, 10), bodyLength: full.length, bodyTruncated: true, nextOffset: 10 });
    const next = await run('get_board_post', { postId: 31, offset: 10, limit: 100 });
    expect(next.body).toBe(full.slice(10));
    expect(next).not.toHaveProperty('nextOffset');
  });

  it('글쓴이 조회가 404 면 이름만, 일시 장애면 표시를 남기고 읽기는 성공한다(숫자 id 없음)', async () => {
    const gone = setup({ getMember: vi.fn().mockRejectedValue({ response: { status: 404 } }) });
    expect((await gone.run('get_board_post', { postId: 31 })).author).toEqual({ name: '김민수', kind: 'HUMAN' });
    for (const status of [429, 503]) {
      const down = setup({ getMember: vi.fn().mockRejectedValue({ response: { status } }) });
      const out = await down.run('get_board_post', { postId: 31 });
      expect(out.author).toEqual({ username: '(지금 조회하지 못한 사용자)', name: '김민수', kind: 'HUMAN' });
      expect(JSON.stringify(out)).not.toMatch(/userId|<@\d/);
    }
  });

  it('글쓴이 조회의 권한 오류는 삼키지 않고 올린다', async () => {
    const { tool } = setup({ getMember: vi.fn().mockRejectedValue({ response: { status: 403 } }) });
    await expect(tool('get_board_post').handler({ postId: 31 })).rejects.toEqual({ response: { status: 403 } });
  });

  it('get_board_post 는 본문 끝을 지난 offset 에 잘림 표시 없이 빈 본문과 전체 길이를 준다', async () => {
    const { run } = setup({ getBoardPost: vi.fn().mockResolvedValue({ ...detail, body: '짧은 본문' }) });
    const out = await run('get_board_post', { postId: 31, offset: 100 });
    expect(out).toMatchObject({ body: '', bodyLength: 5 });
    expect(out).not.toHaveProperty('bodyTruncated');
    expect(out).not.toHaveProperty('nextOffset');
  });

  it('조회 표시를 reviewer 로 되돌려 보내면 서버를 부르지 않고 거절한다', async () => {
    const { client, tool } = setup();
    for (const reviewer of ['(알 수 없는 사용자)', '(지금 조회하지 못한 사용자)']) {
      await expect(tool('create_board_post_draft').handler({ boardId: 4, title: 't', body: 'b', reviewer })).rejects.toThrow(/username/);
    }
    expect(client.createBoardPostDraft).not.toHaveBeenCalled();
  });

  it('list_must_read_posts — AI 계정의 빈 결과는 「대상이 아님」, 사람의 빈 결과는 빈 목록', async () => {
    const agent = setup();
    expect(await agent.run('list_must_read_posts')).toEqual({ notice: 'AI 계정은 필독 대상이 아닙니다' });
    const human = setup({ getMe: vi.fn().mockResolvedValue({ id: 7, username: 'minsu', kind: 'HUMAN' }) });
    expect(await human.run('list_must_read_posts')).toEqual({ items: [], total: 0 });
  });

  it('list_must_read_posts — 신원 확인에 실패하면 빈 목록으로 보이지 않고 오류다', async () => {
    const { tool } = setup({ getMe: vi.fn().mockRejectedValue(new Error('API 오류 500')) });
    await expect(tool('list_must_read_posts').handler({})).rejects.toThrow('API 오류 500');
  });

  it('list_must_read_posts — 글이 있으면 신원을 묻지 않고 줄을 준다', async () => {
    const { client, run } = setup({ listMustReadPosts: vi.fn().mockResolvedValue(page([row])) });
    expect((await run('list_must_read_posts')).items).toHaveLength(1);
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it('create_board_post_draft 는 본문·reviewer 를 그대로 보내고 게시 전 상태와 url 을 돌려준다', async () => {
    const { client, run } = setup();
    const out = await run('create_board_post_draft', { boardId: 4, title: '초안', body: '@minsu @all', reviewer: 'minsu' });
    expect(client.createBoardPostDraft).toHaveBeenCalledWith(4, { title: '초안', body: '@minsu @all', reviewer: 'minsu' });
    expect(out).toEqual({
      draftId: 5, title: '초안', boardName: '공지', reviewer: { username: 'minsu', name: '김민수' },
      url: 'https://w.example/board/drafts/5', published: false,
    });
    await run('create_board_post_draft', { boardId: 4, title: '초안', body: '', reviewer: null });
    expect(client.createBoardPostDraft).toHaveBeenLastCalledWith(4, { title: '초안', body: '' });
  });

  it('초안 제목은 서버 상한인 200자까지만 받는다', async () => {
    const { client, tool } = setup();
    await tool('create_board_post_draft').handler({ boardId: 4, title: '가'.repeat(200), body: '' });
    await expect(tool('create_board_post_draft').handler({ boardId: 4, title: '가'.repeat(201), body: '' })).rejects.toThrow();
    expect(client.createBoardPostDraft).toHaveBeenCalledTimes(1);
  });

  it('저장된 뒤 사람 조회가 실패해도 성공이고, url 이 없으면 만들지 않는다', async () => {
    const { run } = setup({
      createBoardPostDraft: vi.fn().mockResolvedValue({ ...draft, url: undefined }),
      getMember: vi.fn().mockRejectedValue({ response: { status: 500 } }),
    });
    expect(await run('create_board_post_draft', { boardId: 4, title: '초안', body: 'b' })).toEqual({
      draftId: 5, title: '초안', boardName: '공지', reviewer: { username: '(지금 조회하지 못한 사용자)', name: '김민수' }, published: false,
    });
  });

  it('create_board_post_draft 의 400 은 서버 문구 그대로 오류다', async () => {
    const error = Object.assign(new Error('API 오류 400: 확인할 사람을 지정해 주세요'), { response: { status: 400 } });
    const { tool } = setup({ createBoardPostDraft: vi.fn().mockRejectedValue(error) });
    await expect(tool('create_board_post_draft').handler({ boardId: 4, title: 't', body: 'b' })).rejects.toBe(error);
  });

  it('초안 도구 설명은 게시되지 않음·사람의 확인·AI 의 reviewer 필수를 알린다', () => {
    const { description } = setup().tool('create_board_post_draft');
    expect(description).toContain('NOT published');
    expect(description).toMatch(/person .*publishes.* url/i);
    expect(description).toMatch(/AI .*reviewer.*required/i);
  });
});
