import { describe, expect, it, vi } from 'vitest';
import type { WikiToolClient } from './tool-client.js';
import {
  WIKI_BODY_FORMAT_GUIDE,
  WIKI_HTML_DOCUMENT_GUIDE,
  bodyHasHtml,
  buildWikiTools,
  htmlDocumentTitle,
  htmlEmbedFence,
  htmlToWikiBody,
  toWikiPageTree,
} from './wiki-tools.js';
import { resultText } from './mcp-content.js';

/** 노트 클라이언트 전 메서드를 vi.fn() 으로 채운 mock. 개별 테스트에서 필요한 것만 재설정한다. */
function mockClient(): WikiToolClient {
  return {
    listWikiSpaces: vi.fn().mockResolvedValue([{ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' }]),
    searchWikiPages: vi.fn().mockResolvedValue([]),
    getWikiPage: vi.fn().mockResolvedValue({}),
    getWikiPageSummary: vi.fn().mockResolvedValue({}),
    listWikiRevisions: vi.fn().mockResolvedValue({ current: {}, items: [] }),
    restoreWikiRevision: vi.fn().mockResolvedValue({}),
    createWikiPage: vi.fn().mockResolvedValue({}),
    updateWikiPage: vi.fn().mockResolvedValue({}),
    createWikiHtmlPage: vi.fn().mockResolvedValue({}),
    saveWikiHtml: vi.fn().mockResolvedValue({}),
    readStagedTextFile: vi.fn().mockResolvedValue({ name: 'a.txt', content: '' }),
    claimWikiImages: vi.fn().mockResolvedValue([]),
    listWikiPages: vi.fn().mockResolvedValue([]),
    getWikiBacklinks: vi.fn().mockResolvedValue([]),
    moveWikiPage: vi.fn().mockResolvedValue(undefined),
    listRecentWikiPages: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listStarredWikiPages: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  };
}

const tool = (c: WikiToolClient, name: string) => buildWikiTools(c).find((x) => x.name === name)!;

describe('buildWikiTools', () => {
  it('정확히 10종을 반환한다(edit_wiki_page 는 update_wiki_page 의 edits 로 합쳐졌다 — WP-2630)', () => {
    expect(buildWikiTools(mockClient()).map((t) => t.name).sort()).toEqual(
      [
        'create_wiki_page',
        'list_wiki_backlinks',
        'get_wiki_page',
        'list_wiki_pages',
        'list_my_wiki_pages',
        'list_wiki_spaces',
        'move_wiki_page',
        'restore_wiki_revision',
        'search_wiki',
        'update_wiki_page',
      ].sort(),
    );
  });

  it('list_wiki_spaces → client.listWikiSpaces() 결과를 그대로 반환', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await tool(c, 'list_wiki_spaces').handler({})));
    expect(c.listWikiSpaces).toHaveBeenCalled();
    expect(out).toEqual([{ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' }]);
  });

  it('search_wiki → client.searchWikiPages(query)', async () => {
    const c = mockClient();
    vi.mocked(c.searchWikiPages).mockResolvedValue([{ id: 7, spaceName: '팀', title: '릴리스', snippet: '배포' }]);
    const out = await tool(c, 'search_wiki').handler({ query: '배포' });
    expect(c.searchWikiPages).toHaveBeenCalledWith('배포', undefined);
    const parsed = JSON.parse(resultText(out));
    expect(parsed.items[0]).toMatchObject({ id: 7, title: '릴리스' });
    expect(parsed).not.toHaveProperty('truncated');
  });

  it('search_wiki → 서버 상한(50건)에 닿으면 truncated 를 알린다 (WP-352)', async () => {
    const c = mockClient();
    vi.mocked(c.searchWikiPages).mockResolvedValue(Array.from({ length: 50 }, (_, i) => ({ id: i + 1, title: `p${i}` })));
    const parsed = JSON.parse(resultText(await tool(c, 'search_wiki').handler({ query: 'p' })));
    expect(parsed.items).toHaveLength(50);
    expect(parsed.truncated).toBe(true);
    vi.mocked(c.searchWikiPages).mockResolvedValue(Array.from({ length: 49 }, (_, i) => ({ id: i + 1, title: `p${i}` })));
    expect(JSON.parse(resultText(await tool(c, 'search_wiki').handler({ query: 'p' })))).not.toHaveProperty('truncated');
  });

  it('search_wiki 는 query 누락(옛 파라미터 q 포함) 시 zod 파싱을 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'search_wiki').handler({})).rejects.toThrow();
    await expect(tool(c, 'search_wiki').handler({ q: '가이드' })).rejects.toThrow();
    expect(c.searchWikiPages).not.toHaveBeenCalled();
  });

  it('get_wiki_page → client.getWikiPage(pageId)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: '릴리스', body: '본문', version: 3 });
    const out = await tool(c, 'get_wiki_page').handler({ pageId: 7 });
    expect(c.getWikiPage).toHaveBeenCalledWith(7);
    expect(JSON.parse(resultText(out))).toMatchObject({ id: 7, body: '본문' });
  });

  it('WP-357: search_wiki → spaceId 를 클라이언트로 관통한다', async () => {
    const c = mockClient();
    await tool(c, 'search_wiki').handler({ query: '배포', spaceId: 4 });
    expect(c.searchWikiPages).toHaveBeenCalledWith('배포', 4);
  });

  it('WP-357: get_wiki_page 는 옵션이 꺼져 있으면 요약·판 기록을 요청하지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, body: '본문', version: 3 });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7 })));
    expect(c.getWikiPageSummary).not.toHaveBeenCalled();
    expect(c.listWikiRevisions).not.toHaveBeenCalled();
    expect(out).toEqual({ id: 7, body: '본문', version: 3 });
  });

  it('WP-357: includeSummary → 저장된 요약을 summary 로 싣고, READY 면 상태 키를 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 3 });
    vi.mocked(c.getWikiPageSummary).mockResolvedValue({ summary: '요약문', status: 'READY', summaryVersion: 3, pageVersion: 3, summarizedAt: '2026-10-01T00:00:00Z' });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeSummary: true })));
    expect(c.getWikiPageSummary).toHaveBeenCalledWith(7);
    expect(out).toEqual({ id: 7, version: 3, summary: '요약문' });
  });

  it('WP-357: includeSummary → STALE 은 요약과 상태를, 요약이 없는 상태(MISSING·TOO_SHORT·UNAVAILABLE)는 상태만 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPageSummary).mockResolvedValue({ summary: '옛 요약', status: 'STALE' });
    expect(JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeSummary: true })))).toMatchObject({ summary: '옛 요약', summaryStatus: 'STALE' });
    vi.mocked(c.getWikiPageSummary).mockResolvedValue({ summary: null, status: 'TOO_SHORT' });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeSummary: true })));
    expect(out).toMatchObject({ summaryStatus: 'TOO_SHORT' });
    expect(out).not.toHaveProperty('summary');
  });

  // 서버 WikiRevisionListResponse 모양 — Person 은 {id, name}(숫자 사용자 ID 포함).
  const person = (id: number, name: string) => ({ id, name });
  const revItem = (version: number) => ({
    version, title: `제목${version}`, editedAt: `2026-10-01T00:00:${String(version % 60).padStart(2, '0')}Z`, createdAt: '2026-10-02T00:00:00Z',
    reason: 'SESSION', editors: [person(11, '앨리스'), person(12, '밥')], aiActor: null,
  });

  it('WP-357: includeRevisions → 판마다 편집자 이름만 싣는다(숫자 사용자 ID·적재 시각·판 제목 제외)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 5 });
    vi.mocked(c.listWikiRevisions).mockResolvedValue({
      current: { version: 5, editedAt: '2026-10-03T00:00:00Z', editors: [person(11, '앨리스')] },
      items: [{ ...revItem(4), reason: 'AI', aiActor: person(13, '캐럴') }, revItem(3)],
    });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeRevisions: true })));
    expect(c.listWikiRevisions).toHaveBeenCalledWith(7);
    expect(out.revisions).toEqual([
      { version: 4, editedAt: '2026-10-01T00:00:04Z', reason: 'AI', editors: ['앨리스', '밥'], aiActor: '캐럴' },
      { version: 3, editedAt: '2026-10-01T00:00:03Z', reason: 'SESSION', editors: ['앨리스', '밥'] },
    ]);
    expect(out).not.toHaveProperty('revisionsOmitted');
    expect(JSON.stringify(out)).not.toMatch(/"id":1[123]/);
  });

  it('WP-357: includeRevisions → 최근 30건만 싣고 넘치면 빠진 수를 revisionsOmitted 로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.listWikiRevisions).mockResolvedValue({ current: {}, items: Array.from({ length: 45 }, (_, i) => revItem(45 - i)) });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeRevisions: true })));
    expect(out.revisions).toHaveLength(30);
    expect(out.revisions[0].version).toBe(45);
    expect(out.revisionsOmitted).toBe(15);
  });

  it('WP-357: restore_wiki_revision → client.restoreWikiRevision(pageId, version) 의 페이지 뷰를 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreWikiRevision).mockResolvedValue({ id: 7, version: 6, body: '복원본', updatedBy: 11 });
    const out = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2 })));
    expect(c.restoreWikiRevision).toHaveBeenCalledWith(7, 2);
    expect(out).toEqual({ pageId: 7, version: 6, bodyLength: 3 }); // WP-2628: 줄인 뷰 — 본문·updatedBy(숫자 사용자 ID) 없음
  });

  it('WP-357: restore_wiki_revision 은 덮어쓰는 쓰기라 destructive 이고 멱등이 아니며, version 누락·0 을 거부한다', async () => {
    const c = mockClient();
    expect(tool(c, 'restore_wiki_revision')).toMatchObject({ kind: 'write', hints: { destructive: true, idempotent: false } });
    await expect(tool(c, 'restore_wiki_revision').handler({ pageId: 7 })).rejects.toThrow();
    await expect(tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 0 })).rejects.toThrow();
    expect(c.restoreWikiRevision).not.toHaveBeenCalled();
  });

  it('create_wiki_page → parentId 생략 시 null 로 client.createWikiPage 호출', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 2, title: '새 페이지' });
    const out = await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '새 페이지' });
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: null, title: '새 페이지' });
    expect(JSON.parse(resultText(out))).toMatchObject({ pageId: 2 });
  });

  it('create_wiki_page → parentId 지정 시 그대로 전달', async () => {
    const c = mockClient();
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '자식 페이지', parentId: 9 });
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: 9, title: '자식 페이지' });
  });

  it('create_wiki_page 는 title 누락 시 zod 파싱을 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5 })).rejects.toThrow();
    expect(c.createWikiPage).not.toHaveBeenCalled();
  });

  // WP-1243: HTML 산출물을 노트로 — html 을 HTML 블록 하나로 감싸 본문으로 저장한다.
  it('WP-1243: htmlEmbedFence 는 소스의 가장 긴 백틱 줄보다 길다(최소 3개) — 웹 htmlEmbedFence 와 같은 규칙', () => {
    expect(htmlEmbedFence('<p>x</p>')).toBe('```');
    expect(htmlEmbedFence('<pre>```js\ncode\n```</pre>')).toBe('````');
    expect(htmlEmbedFence('a ````` b')).toBe('``````');
  });

  it('WP-1243: htmlToWikiBody 는 펜스 + html-embed + 소스 + 펜스 (CRLF·끝 공백 정리)', () => {
    expect(htmlToWikiBody('<html>\r\n<body>hi</body>\r\n</html>\n\n')).toBe('```html-embed\n<html>\n<body>hi</body>\n</html>\n```');
    const withFence = htmlToWikiBody('<pre>```</pre>');
    expect(withFence).toBe('````html-embed\n<pre>```</pre>\n````');
  });

  it('WP-1243: htmlDocumentTitle 은 <title> 글자(엔티티 풀고 공백 접음), 없거나 비면 undefined', () => {
    expect(htmlDocumentTitle('<html><head><TITLE>\n  매출 &amp; 비용\n</TITLE></head></html>')).toBe('매출 & 비용');
    expect(htmlDocumentTitle('<html><body>x</body></html>')).toBeUndefined();
    expect(htmlDocumentTitle('<title> </title>')).toBeUndefined();
    expect(htmlDocumentTitle(`<title>${'가'.repeat(300)}</title>`)).toHaveLength(255);
  });

  it('WP-1243: create_wiki_page + html → 만든 뒤 생성 version 으로 HTML 블록 본문을 저장, 제목은 <title>', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 2, title: '대시보드', version: 1, updatedBy: 9 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 2, title: '대시보드', version: 2, body: 'saved', updatedBy: 9 });
    const html = '<!doctype html><html><head><title>대시보드</title></head><body><canvas></canvas><script>draw()</script></body></html>';
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, html })));
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: null, title: '대시보드' });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([2, { version: 1, body: '```html-embed\n' + html + '\n```' }]);
    expect(out).toMatchObject({ pageId: 2, version: 2 });
    expect(out).not.toHaveProperty('updatedBy');
  });

  it('WP-1243: create_wiki_page + body → 마크다운 본문을 그대로 저장, 준 title 이 <title> 보다 우선', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 3, version: 1 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '회의록', body: '# 안건\n- 하나' });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([3, { version: 1, body: '# 안건\n- 하나' }]);
    vi.mocked(c.createWikiPage).mockClear();
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '내 제목', html: '<title>문서 제목</title><p>x</p>' });
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: null, title: '내 제목' });
  });

  it('WP-1243: create_wiki_page 는 body·html 이 없으면 본문을 저장하지 않는다(빈 페이지)', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 2, version: 1 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '빈 페이지' });
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('WP-1243: create_wiki_page 는 body 와 html 을 함께 주거나, title 도 <title> 도 없으면 아무것도 만들지 않고 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', body: 'a', html: '<p>b</p>' })).rejects.toThrow('본문 출처는 하나만 줍니다 — body·html·bodyFileId·htmlFileId 중 하나만 주세요.');
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, html: '<p>제목 없음</p>' })).rejects.toThrow('title 이 필요합니다');
    expect(c.createWikiPage).not.toHaveBeenCalled();
  });

  it('WP-1243: create_wiki_page 본문 저장이 실패하면 만든 pageId 와 함께 update_wiki_page 로 다시 저장하라고 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 7, version: 1 });
    vi.mocked(c.updateWikiPage).mockRejectedValue(new Error('본문이 너무 깁니다'));
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', html: '<p>x</p>' })).rejects.toThrow(
      /pageId 7.*본문이 너무 깁니다.*update_wiki_page/,
    );
  });

  it('WP-1243: get_wiki_page 는 HTML 이 든 본문에만 bodyFormat(형식·편집 규칙)을 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 2, body: '<style data-wp-style>.a{}</style>\n\n# 제목' });
    const withHtml = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7 })));
    expect(withHtml.bodyFormat).toBe(WIKI_BODY_FORMAT_GUIDE);
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 2, body: '# 제목\n\n조건 a<b 이면 **굵게**' });
    expect(JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7 })))).not.toHaveProperty('bodyFormat');
  });

  it('WP-1243: bodyHasHtml — 태그·HTML 블록 펜스(목록 안 포함)는 참, 비교식·일반 코드 블록은 거짓', () => {
    expect(bodyHasHtml('<div class="card">\n\n글\n\n</div>')).toBe(true);
    expect(bodyHasHtml('글 <span style="color:red">빨강</span>')).toBe(true);
    expect(bodyHasHtml('````html-embed\n<p>x</p>\n````')).toBe(true);
    expect(bodyHasHtml('- 항목\n  ```html-embed\nx\n  ```')).toBe(true);
    expect(bodyHasHtml('1<2 이고 x > y, a<b 이면\n\n```js\nx\n```')).toBe(false);
    expect(bodyHasHtml(undefined)).toBe(false);
  });

  it('WP-1243: 본문 형식 안내는 HTML 을 깨지 않는 규칙과 HTML 산출물 → 노트 변환 경로를 담는다', () => {
    expect(WIKI_BODY_FORMAT_GUIDE).toContain('<style data-wp-style>');
    expect(WIKI_BODY_FORMAT_GUIDE).toContain('never edit inside an html-embed block unless asked');
    expect(WIKI_BODY_FORMAT_GUIDE).toContain('keep its fence (backtick count) as is');
    expect(WIKI_BODY_FORMAT_GUIDE).toContain('never wrap it in HTML');
    expect(WIKI_BODY_FORMAT_GUIDE).toContain('To turn an HTML artifact into a note');
    const tools = buildWikiTools(mockClient());
    const desc = (n: string) => tools.find((t) => t.name === n)!.description;
    expect(desc('get_wiki_page')).toContain('bodyFormat');
    expect(desc('update_wiki_page')).toContain('bodyFormat');
    expect(desc('create_wiki_page')).toContain('html-embed');
    expect(desc('create_wiki_page')).toContain('<style data-wp-style>');
  });

  it('WP-1307: create_wiki_page asDocument → HTML 문서 페이지를 원본 그대로 한 번에 만든다(원본은 응답에 싣지 않는다)', async () => {
    const c = mockClient();
    const html = '<html><head><title>3분기 회고</title></head><body><p>출시 4건</p></body></html>';
    vi.mocked(c.createWikiHtmlPage).mockResolvedValue({ id: 8, kind: 'HTML', version: 2, body: '3분기 회고\n출시 4건', html, updatedBy: 9 });
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, html, asDocument: true })));
    expect(c.createWikiHtmlPage).toHaveBeenCalledWith(5, { parentId: null, title: '3분기 회고', html });
    expect(c.createWikiPage).not.toHaveBeenCalled();
    expect(c.updateWikiPage).not.toHaveBeenCalled();
    expect(out).toMatchObject({ pageId: 8, kind: 'HTML', version: 2 });
    expect(out).not.toHaveProperty('html');
    expect(out).not.toHaveProperty('updatedBy');
    // asDocument 는 html 과 함께(body 없이)만.
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', body: '# x', asDocument: true })).rejects.toThrow('asDocument');
  });

  it('WP-1307: get_wiki_page — HTML 문서는 본문 글자만, includeSource 면 원본(상한 넘으면 잘라 htmlTruncated)', async () => {
    const c = mockClient();
    const page = { id: 8, kind: 'HTML', version: 2, body: '출시 4건', html: '<p>출시 <b>4건</b></p>' };
    vi.mocked(c.getWikiPage).mockResolvedValue(page);
    const plain = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 8 })));
    expect(plain).not.toHaveProperty('html');
    // 노트 본문 규칙 대신 HTML 문서 안내를 싣는다(정의가 아닌 응답에).
    expect(plain.bodyFormat).toBe(WIKI_HTML_DOCUMENT_GUIDE);
    // WP-1308: 사람이 편집 중(잠금)이라 거절된 409 는 다시 시도하지 말고 사용자에게 알리라고 안내한다.
    expect(WIKI_HTML_DOCUMENT_GUIDE).toContain('edit lock');
    // 20만 자 넘는 한 줄 뒤는 줄 범위로도 못 읽는다 — 안내가 그 뒤를 약속하지 않는다(리뷰 후속).
    expect(WIKI_HTML_DOCUMENT_GUIDE).toContain('single line longer than 200000 chars stays cut');
    const withSource = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 8, includeSource: true })));
    expect(withSource.html).toBe(page.html);
    expect(withSource).not.toHaveProperty('htmlTruncated');

    vi.mocked(c.getWikiPage).mockResolvedValue({ ...page, html: 'x'.repeat(200_001) });
    const big = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 8, includeSource: true })));
    expect(big.html).toHaveLength(200_000);
    expect(big.htmlTruncated).toBe(true);
  });

  it('WP-1307: update_wiki_page html → client.saveWikiHtml(원본 통째), body·fileIds 와 섞으면 거부', async () => {
    const c = mockClient();
    vi.mocked(c.saveWikiHtml).mockResolvedValue({ id: 8, kind: 'HTML', version: 3, html: '<p>새</p>' });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 8, version: 2, html: '<p>새</p>' })));
    expect(vi.mocked(c.saveWikiHtml).mock.calls[0]).toStrictEqual([8, { version: 2, html: '<p>새</p>' }]);
    expect(c.updateWikiPage).not.toHaveBeenCalled();
    expect(out).toMatchObject({ version: 3 });
    expect(out).not.toHaveProperty('html');
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 8, version: 2, html: '<p>a</p>', body: 'b' })).rejects.toThrow('html');
  });

  it('update_wiki_page → client.updateWikiPage(pageId, {version,title,body})', async () => {
    const c = mockClient();
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, version: 4 });
    const out = await tool(c, 'update_wiki_page').handler({ pageId: 1, title: '가이드', body: '수정본', version: 3 });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([1, { version: 3, title: '가이드', body: '수정본' }]);
    expect(JSON.parse(resultText(out))).toMatchObject({ version: 4 });
  });

  it('update_wiki_page 는 부분 수정 — title 만 넘기면 body 키가 클라이언트 인자에 없다', async () => {
    // body 가 undefined 로라도 실리면 서버가 본문을 비울 수 있으므로 키 자체가 없어야 한다.
    const c = mockClient();
    await tool(c, 'update_wiki_page').handler({ pageId: 1, title: '제목만', version: 2 });
    const body = vi.mocked(c.updateWikiPage).mock.calls[0][1];
    expect(body).toStrictEqual({ version: 2, title: '제목만' });
    expect(body).not.toHaveProperty('body');
  });

  it('update_wiki_page 는 기준본 만료(409) 에러를 그대로 전파한다', async () => {
    const c = mockClient();
    vi.mocked(c.updateWikiPage).mockRejectedValue(Object.assign(new Error('conflict'), { status: 409 }));
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 1, body: '수정본', version: 1 })).rejects.toThrow(
      'conflict',
    );
  });

  // WP-424: 스테이징 이미지는 PUT 전에 클레임해야 본문 저장이 참조를 영구화한다. 클레임이 실패하면 본문을 저장하지 않는다.
  it('update_wiki_page: fileIds 가 있으면 PUT 전에 claimWikiImages 를 부르고 실패하면 PUT 하지 않는다', async () => {
    const c = mockClient();
    const order: string[] = [];
    vi.mocked(c.claimWikiImages).mockImplementation(async () => {
      order.push('claim');
      return [{ fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content' }];
    });
    vi.mocked(c.updateWikiPage).mockImplementation(async () => {
      order.push('put');
      return { id: 1, version: 4 };
    });
    await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: '![a](/api/v1/wiki/pages/1/attachments/9/content)', fileIds: [9] });
    expect(c.claimWikiImages).toHaveBeenCalledWith(1, [9]);
    expect(order).toEqual(['claim', 'put']);
    // fileIds 는 PUT 본문에 실리지 않는다.
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([1, { version: 3, body: '![a](/api/v1/wiki/pages/1/attachments/9/content)' }]);

    const failing = mockClient();
    vi.mocked(failing.claimWikiImages).mockRejectedValue(new Error('쓸 수 없는 파일'));
    await expect(tool(failing, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'x', fileIds: [9] })).rejects.toThrow('쓸 수 없는 파일');
    expect(failing.updateWikiPage).not.toHaveBeenCalled();
  });

  it('update_wiki_page: 응답에 images 가 실린다', async () => {
    const c = mockClient();
    vi.mocked(c.claimWikiImages).mockResolvedValue([
      { fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content', originalName: 'a.png', mimeType: 'image/png', sizeBytes: 16 } as never,
    ]);
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'x', fileIds: [9] })));
    expect(out).toMatchObject({ pageId: 1, version: 4, images: [{ fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content' }] });
    expect(out.images[0]).toStrictEqual({ fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content' });
  });

  // WP-1545: 이미지 외 파일도 묶인다 — images 는 이미지만(옛 호출자가 PDF 를 ![](url) 로 쓰지 않게), files 는 전부.
  it('update_wiki_page: 이미지와 파일을 함께 묶으면 images 는 이미지만, files 는 전부 이름·MIME·isImage 와 실린다', async () => {
    const c = mockClient();
    vi.mocked(c.claimWikiImages).mockResolvedValue([
      { fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content', originalName: 'a.png', mimeType: 'image/png', sizeBytes: 16, image: true },
      { fileId: 10, url: '/api/v1/wiki/pages/1/attachments/10/content', originalName: 'app.log', mimeType: 'text/plain', sizeBytes: 30, image: false },
    ]);
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'x', fileIds: [9, 10] })));
    expect(out.images).toStrictEqual([{ fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content' }]);
    expect(out.files).toStrictEqual([
      { fileId: 9, url: '/api/v1/wiki/pages/1/attachments/9/content', name: 'a.png', mimeType: 'image/png', isImage: true },
      { fileId: 10, url: '/api/v1/wiki/pages/1/attachments/10/content', name: 'app.log', mimeType: 'text/plain', isImage: false },
    ]);
  });

  it('update_wiki_page 설명은 이미지는 ![alt](url), 그 밖의 파일은 [이름](url) 로 쓰라고 안내한다', () => {
    const d = tool(mockClient(), 'update_wiki_page').description;
    expect(d).toContain('images ![alt](url)');
    expect(d).toContain('[file name](url)');
  });

  it('update_wiki_page: fileIds 가 없으면(또는 빈 배열이면) claim 을 부르지 않고 images 도 없다', async () => {
    const c = mockClient();
    for (const extra of [{}, { fileIds: [] }]) {
      const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 2, title: '제목', ...extra })));
      expect(out).not.toHaveProperty('images');
    }
    expect(c.claimWikiImages).not.toHaveBeenCalled();
  });

  // WP-309: body 는 전체 대체라 모델이 범위 밖 블록을 다시 쓰거나 정규화하면 사람이 쓴 텍스트가 지워진다 — 설명이 이를 막는 문구를 유지해야 한다.
  it('update_wiki_page 설명은 body 전체 대체·범위 밖 블록 원문 복사를 명시한다 (WP-309)', () => {
    const d = tool(mockClient(), 'update_wiki_page').description;
    expect(d).toContain('replaces the whole Markdown document');
    expect(d).toContain('byte-for-byte');
    // WP-2630: 한 곳만 고칠 때는 같은 도구의 edits 를 쓰라고 안내한다.
    expect(d).toContain('edits');
    expect(d).not.toContain('edit_wiki_page');
  });

  it('update_wiki_page 는 version 누락 시 zod 파싱을 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 1, title: '가이드', body: '수정본' })).rejects.toThrow();
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('list_wiki_pages → 평면 목록을 position 순 중첩 트리로 조립한다 (#850)', async () => {
    const c = mockClient();
    vi.mocked(c.listWikiPages).mockResolvedValue([
      { id: 3, parentId: 1, title: '회의록 2', position: 2, aiLastUsedAt: null },
      { id: 1, parentId: null, title: '회의록', position: 1, aiLastUsedAt: null },
      { id: 2, parentId: 1, title: '회의록 1', position: 1, aiLastUsedAt: null },
      { id: 4, parentId: null, title: '온보딩', position: 0, aiLastUsedAt: null },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'list_wiki_pages').handler({ spaceId: 9 })));
    expect(c.listWikiPages).toHaveBeenCalledWith(9);
    expect(out).toEqual({
      items: [
        { id: 4, title: '온보딩' },
        { id: 1, title: '회의록', children: [{ id: 2, title: '회의록 1' }, { id: 3, title: '회의록 2' }] },
      ],
      total: 4,
    });
  });

  it('toWikiPageTree 는 부모가 목록에 없는 페이지를 잃지 않고 최상위로 올린다', () => {
    expect(toWikiPageTree([{ id: 7, parentId: 99, title: '고아', position: 0 }]).items).toEqual([{ id: 7, title: '고아' }]);
  });

  /** 루트 1·2 와 각각 자식 3개씩(id 10..12 / 20..22)인 8페이지 트리. */
  const bigRows = () => [
    { id: 1, parentId: null, title: 'r1', position: 0 },
    { id: 2, parentId: null, title: 'r2', position: 1 },
    ...[10, 11, 12].map((id, i) => ({ id, parentId: 1, title: `c${id}`, position: i })),
    ...[20, 21, 22].map((id, i) => ({ id, parentId: 2, title: `c${id}`, position: i })),
  ];

  it('toWikiPageTree 는 상한이 있으면 위쪽 계층부터 담고 잘린 노드에 hiddenChildren 을 붙인다 (WP-352)', () => {
    // 상한 4: 너비 우선이라 r1·r2(1계층)를 먼저 담고 남은 2칸에 2계층 앞쪽(c10·c11)이 든다. 담긴 노드의 부모는 항상 담겨 있어 고아가 없다.
    const { items, total, truncated } = toWikiPageTree(bigRows(), { maxNodes: 4 });
    expect(total).toBe(8);
    expect(truncated).toBe(true);
    expect(items).toEqual([
      { id: 1, title: 'r1', children: [{ id: 10, title: 'c10' }, { id: 11, title: 'c11' }], hiddenChildren: 1 },
      { id: 2, title: 'r2', hiddenChildren: 3 },
    ]);
  });

  it('toWikiPageTree 는 rootId 의 하위만 만들고, 상한 안이면 truncated 가 아니다', () => {
    const { items, total, truncated } = toWikiPageTree(bigRows(), { rootId: 2, maxNodes: 4 });
    expect(items).toEqual([{ id: 20, title: 'c20' }, { id: 21, title: 'c21' }, { id: 22, title: 'c22' }]);
    expect(total).toBe(3);
    expect(truncated).toBe(false);
  });

  it('list_wiki_pages → 500노드를 넘으면 잘라 truncated·total 을 알리고, parentId 로 하위를 펼친다 (WP-352)', async () => {
    const c = mockClient();
    // 루트 1 아래 자식 600개 — 루트 + 자식 499개만 담기고 루트에 hiddenChildren 101.
    const rows = [
      { id: 1, parentId: null, title: 'root', position: 0 },
      ...Array.from({ length: 600 }, (_, i) => ({ id: 100 + i, parentId: 1, title: `c${i}`, position: i })),
    ];
    vi.mocked(c.listWikiPages).mockResolvedValue(rows);
    const out = JSON.parse(resultText(await tool(c, 'list_wiki_pages').handler({ spaceId: 9 })));
    expect(out.truncated).toBe(true);
    expect(out.total).toBe(601);
    expect(out.items[0].children).toHaveLength(499);
    expect(out.items[0].hiddenChildren).toBe(101);
    const sub = JSON.parse(resultText(await tool(c, 'list_wiki_pages').handler({ spaceId: 9, parentId: 1 })));
    expect(sub.items).toHaveLength(500);
    expect(sub.truncated).toBe(true);
    expect(sub.total).toBe(600);
  });

  // WP-352 최종 리뷰: total 은 parentId 를 주면 하위 트리 노드 수고, 한 부모 아래 500 초과 자식은 parentId 로도 못 펼친다.
  it('list_wiki_pages 설명이 total 의 하위 트리 의미와 한 부모 아래 상한 한계를 밝힌다', () => {
    const { description } = tool(mockClient(), 'list_wiki_pages');
    expect(description).toContain('total counts all nodes (under parentId if given)');
    expect(description).toContain('If a parent has too many direct children');
  });

  it('list_wiki_pages 는 스페이스에 없는 parentId 를 오류로 거절한다', async () => {
    const c = mockClient();
    vi.mocked(c.listWikiPages).mockResolvedValue([{ id: 1, parentId: null, title: 'r', position: 0 }]);
    await expect(tool(c, 'list_wiki_pages').handler({ spaceId: 9, parentId: 77 })).rejects.toThrow('parentId 77');
  });

  it('list_wiki_backlinks → client.getWikiBacklinks(pageId)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiBacklinks).mockResolvedValue([{ pageId: 5, spaceName: '팀', title: '참조', updatedAt: 't' }]);
    const out = await tool(c, 'list_wiki_backlinks').handler({ pageId: 3 });
    expect(c.getWikiBacklinks).toHaveBeenCalledWith(3);
    expect(JSON.parse(resultText(out))).toEqual([{ pageId: 5, spaceName: '팀', title: '참조', updatedAt: 't' }]);
  });
});

describe('move_wiki_page (#854)', () => {
  it('position 생략 시 맨 끝(서버가 형제 수로 자르는 큰 값)으로 보낸다', async () => {
    const c = mockClient();
    await tool(c, 'move_wiki_page').handler({ pageId: 3, parentId: 9 });
    expect(c.moveWikiPage).toHaveBeenCalledWith(3, { parentId: 9, position: 2_147_483_647 });
  });

  it('parentId null=최상위, position 은 그대로', async () => {
    const c = mockClient();
    await tool(c, 'move_wiki_page').handler({ pageId: 3, parentId: null, position: 0 });
    expect(c.moveWikiPage).toHaveBeenCalledWith(3, { parentId: null, position: 0 });
  });

  it('parentId 는 생략할 수 없다 — 생략을 루트로 해석하면 순서만 바꾸려던 호출이 페이지를 끌어올린다', async () => {
    const c = mockClient();
    await expect(tool(c, 'move_wiki_page').handler({ pageId: 3, position: 1 })).rejects.toThrow();
    expect(c.moveWikiPage).not.toHaveBeenCalled();
  });
});

// WP-1766: 내 최근·즐겨찾기 노트.
describe('list_my_wiki_pages', () => {
  const recentRow = {
    pageId: 2, title: '회의록', spaceId: 1, spaceName: '기획팀', ancestorTitles: ['2026', '11월'],
    lastAction: 'EDIT', lastAt: '2026-11-19T10:00:00Z', url: 'http://x/wiki/spaces/1/pages/2',
  };
  const rootRow = { ...recentRow, pageId: 5, ancestorTitles: [], lastAction: 'OPEN' };

  it('recent — 최근 행을 화면 순서대로 줄인 모양으로 낸다', async () => {
    const c = mockClient();
    vi.mocked(c.listRecentWikiPages).mockResolvedValue({ items: [recentRow, rootRow], nextCursor: 'c2' } as never);
    const out = JSON.parse(resultText(await tool(c, 'list_my_wiki_pages').handler({ view: 'recent' })));
    expect(c.listRecentWikiPages).toHaveBeenCalledWith(undefined);
    expect(out.items[0]).toEqual({
      pageId: 2, title: '회의록', space: '기획팀', path: '2026 › 11월',
      lastAction: 'EDIT', lastAt: '2026-11-19T19:00:00+09:00', url: 'http://x/wiki/spaces/1/pages/2',
    });
    expect('path' in out.items[1]).toBe(false);
    expect(out.items[1].pageId).toBe(5);
    expect(out.hasMore).toBe(true);
    expect(out.nextCursor).toBe('c2');
  });

  it('starred — 즐겨찾기 행은 starredAt 을 낸다', async () => {
    const c = mockClient();
    vi.mocked(c.listStarredWikiPages).mockResolvedValue({
      items: [{ pageId: 3, title: 'A', spaceId: 1, spaceName: '기획팀', ancestorTitles: [], starredAt: '2026-11-18T00:00:00Z', url: 'http://x/3' }],
      nextCursor: null,
    } as never);
    const out = JSON.parse(resultText(await tool(c, 'list_my_wiki_pages').handler({ view: 'starred' })));
    expect(out.items[0]).toEqual({ pageId: 3, title: 'A', space: '기획팀', starredAt: '2026-11-18T09:00:00+09:00', url: 'http://x/3' });
    expect('lastAction' in out.items[0]).toBe(false);
  });

  it('cursor 를 그대로 넘긴다', async () => {
    const c = mockClient();
    await tool(c, 'list_my_wiki_pages').handler({ view: 'starred', cursor: 'abc' });
    expect(c.listStarredWikiPages).toHaveBeenCalledWith('abc');
  });

  it('끝 쪽이면 hasMore·nextCursor 가 없다', async () => {
    const c = mockClient();
    vi.mocked(c.listRecentWikiPages).mockResolvedValue({ items: [recentRow], nextCursor: null } as never);
    const out = JSON.parse(resultText(await tool(c, 'list_my_wiki_pages').handler({ view: 'recent' })));
    expect('hasMore' in out).toBe(false);
    expect('nextCursor' in out).toBe(false);
  });

  it('null 인자는 생략과 같다', async () => {
    const c = mockClient();
    await tool(c, 'list_my_wiki_pages').handler({ view: 'recent', cursor: null });
    expect(c.listRecentWikiPages).toHaveBeenCalledWith(undefined);
  });

  it('잘못된 view 는 거절한다', async () => {
    await expect(tool(mockClient(), 'list_my_wiki_pages').handler({ view: 'trash' })).rejects.toThrow();
  });
});

// WP-2505: edit_wiki_page(찾아 바꾸기·섹션 교체) · 줄인 저장 응답 · 판 번호 판정
describe('update_wiki_page edits (WP-2505 · WP-2630 에서 edit_wiki_page 를 합침)', () => {
  const page = (body: string, version = 5, extra: Record<string, unknown> = {}) => ({ id: 7, title: 'T', body, version, kind: 'NOTE', updatedAt: 't', ...extra });

  it('현재 본문에 적용한 결과를 읽은 판 번호로 저장하고, 응답에 본문이 없다', async () => {
    const c = mockClient();
    const long = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`).concat('계약 기간은 1년').join('\n');
    vi.mocked(c.getWikiPage).mockResolvedValue(page(long));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page(long.replace('1년', '2년'), 6));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: '계약 기간은 1년', newText: '계약 기간은 2년' }] })));
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([7, { version: 5, body: long.replace('1년', '2년') }]);
    expect(out).toStrictEqual({ pageId: 7, version: 6, changedLines: 1 });
  });

  it('찾지 못함·여러 번 나옴이면 저장하지 않는다(같은 호출의 다른 edit 도)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('가 나 가'));
    await expect(
      tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: '나', newText: 'N' }, { oldText: '가', newText: 'G' }] }),
    ).rejects.toThrow('2번 나옵니다');
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: '없음', newText: 'x' }] })).rejects.toThrow('찾지 못했습니다');
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('결과가 원래와 같으면 저장하지 않고 changedLines 0 을 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc'));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: 'abc', newText: 'abc' }] })));
    expect(out).toStrictEqual({ pageId: 7, version: 5, changedLines: 0 });
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('섹션 교체를 저장한다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('## 일정\n- 1일\n## 비용\n- 3원'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('x', 6));
    await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ section: '## 일정', content: '## 일정\n- 12월 15일 오픈' }] });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0][1]).toStrictEqual({ version: 5, body: '## 일정\n- 12월 15일 오픈\n## 비용\n- 3원' });
  });

  it('혼자 고친 저장(응답 판 V+1)은 본문 표기가 달라도 mergedWithOthers·mergeDiff 가 없다 (5-1)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('* 하나\n* 둘'));
    // 동기화 서버가 목록 기호를 - 로 다시 직렬화한 응답
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('- 하나\n- 셋', 6));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: '둘', newText: '셋' }] })));
    expect(out).not.toHaveProperty('mergedWithOthers');
    expect(out).not.toHaveProperty('mergeDiff');
  });

  it('응답 판이 V+2 이상이면 mergedWithOthers·mergeDiff(남이 바꾼 줄)를 준다 (5)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('a\nb\nc\nd\ne'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('a\nB\nc\nd\nE', 7));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: 'b', newText: 'B' }] })));
    expect(out).toMatchObject({ pageId: 7, version: 7, mergedWithOthers: true });
    expect(out.mergeDiff).toContain('+ E');
    expect(out.mergeDiff).not.toContain('+ B');
  });

  it('version 이 현재 판과 다르면 baseChanged 만 알리고 현재 본문에 적용한다 (6)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc', 9));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abd', 10));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, version: 2, edits: [{ oldText: 'abc', newText: 'abd' }] })));
    expect(vi.mocked(c.updateWikiPage).mock.calls[0][1]).toStrictEqual({ version: 9, body: 'abd' });
    expect(out).toMatchObject({ version: 10, baseChanged: true });
  });

  it('returnBody 면 페이지 상세를 함께 준다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abd', 6, { updatedBy: 9 }));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, returnBody: true, edits: [{ oldText: 'abc', newText: 'abd' }] })));
    expect(out).toMatchObject({ pageId: 7, version: 6, body: 'abd', title: 'T' });
    expect(out).not.toHaveProperty('updatedBy');
  });

  describe('HTML 문서 edits (WP-2631)', () => {
    const htmlPage = (html: string, version = 7) => page('본문 글자', version, { kind: 'HTML', html });
    const run = (c: ReturnType<typeof mockClient>, args: Record<string, unknown>) => tool(c, 'update_wiki_page').handler({ pageId: 7, ...args });

    it('update_wiki_page_htmlPage_edits_replacesOnlyMatch', async () => {
      const c = mockClient();
      const html = '<html>' + 'x'.repeat(100_000) + '<h1>2025 계획</h1>' + '</html>';
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage(html));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage(html.replace('2025', '2026'), 8));
      const out = JSON.parse(resultText(await run(c, { edits: [{ oldText: '<h1>2025 계획</h1>', newText: '<h1>2026 계획</h1>' }] })));
      expect(c.saveWikiHtml).toHaveBeenCalledTimes(1);
      expect(vi.mocked(c.saveWikiHtml).mock.calls[0]).toStrictEqual([7, { version: 7, html: html.replace('2025 계획', '2026 계획') }]);
      expect(c.updateWikiPage).not.toHaveBeenCalled();
      expect(out).toMatchObject({ pageId: 7, version: 8, changedLines: 1 });
      expect(out).not.toHaveProperty('html');
      expect(out).not.toHaveProperty('body');
    });

    it('update_wiki_page_htmlPage_edits_farApartInLargeDoc_changedLinesPerEdit', async () => {
      // 줄이 많은 HTML 의 멀리 떨어진 두 곳 — 문서 전체 줄 diff 는 LCS 상한에 걸려 사이 줄까지 셌다(리뷰 후속).
      const c = mockClient();
      const lines = Array.from({ length: 3000 }, (_, i) => `<p>${i}</p>`);
      const html = ['<h1>첫</h1>', ...lines, '<h1>끝</h1>'].join('\n');
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage(html));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('x', 8));
      const out = JSON.parse(resultText(await run(c, { edits: [{ oldText: '<h1>첫</h1>', newText: '<h1>처음</h1>' }, { oldText: '<h1>끝</h1>', newText: '<h1>마지막</h1>' }] })));
      expect(out).toMatchObject({ changedLines: 2 });
    });

    it('update_wiki_page_htmlPage_edits_titleWithUnchangedSource_changedLinesZero', async () => {
      // 제목만 바뀌고 원본은 그대로(줄끝만 다른 edit)면 바뀐 줄은 0(리뷰 후속 자체 리뷰).
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>\r\n<p>b</p>'));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('x', 8));
      const out = JSON.parse(resultText(await run(c, { title: '새 제목', edits: [{ oldText: '<p>a</p>\r\n<p>b</p>', newText: '<p>a</p>\n<p>b</p>' }] })));
      expect(out).toMatchObject({ changedLines: 0 });
    });

    it('update_wiki_page_htmlPage_edits_crlfPreserved', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>\r\n<p>b</p>\r\n<p>c</p>'));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('x', 8));
      await run(c, { edits: [{ oldText: '<p>a</p>\n<p>b</p>', newText: '<p>A</p>\n<p>b</p>' }] });
      expect(vi.mocked(c.saveWikiHtml).mock.calls[0][1]).toStrictEqual({ version: 7, html: '<p>A</p>\r\n<p>b</p>\r\n<p>c</p>' });
    });

    it('update_wiki_page_htmlPage_edits_beyondViewTruncation', async () => {
      const c = mockClient();
      const html = 'y'.repeat(250_000) + '<b>끝</b>';
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage(html));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('x', 8));
      await run(c, { edits: [{ oldText: '<b>끝</b>', newText: '<b>끝!</b>' }] });
      expect(vi.mocked(c.saveWikiHtml).mock.calls[0][1]).toStrictEqual({ version: 7, html: 'y'.repeat(250_000) + '<b>끝!</b>' });
    });

    it('update_wiki_page_htmlPage_edits_notFound / ambiguous', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<i>가</i><i>가</i>'));
      await expect(run(c, { edits: [{ oldText: '없음', newText: 'x' }] })).rejects.toThrow('찾지 못했습니다');
      // 못 찾으면 뽑은 글자(body)가 아니라 HTML 원본(includeSource)을 다시 읽으라고 안내한다
      await expect(run(c, { edits: [{ oldText: '없음', newText: 'x' }] })).rejects.toThrow('includeSource:true');
      await expect(run(c, { edits: [{ oldText: '<i>가</i>', newText: 'x' }] })).rejects.toThrow('2번 나옵니다');
      expect(c.saveWikiHtml).not.toHaveBeenCalled();
    });

    it('update_wiki_page_htmlPage_edits_sectionRejected', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<h1>제목</h1>'));
      await expect(run(c, { edits: [{ section: '제목', content: 'x' }] })).rejects.toThrow('oldText');
      expect(c.saveWikiHtml).not.toHaveBeenCalled();
    });

    it('update_wiki_page_htmlPage_edits_noChange', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>'));
      const out = JSON.parse(resultText(await run(c, { edits: [{ oldText: '<p>a</p>', newText: '<p>a</p>' }] })));
      expect(out).toMatchObject({ pageId: 7, version: 7, changedLines: 0 });
      expect(c.saveWikiHtml).not.toHaveBeenCalled();
    });

    it('update_wiki_page_htmlPage_edits_baseChanged', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>', 7));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('<p>b</p>', 8));
      const out = JSON.parse(resultText(await run(c, { version: 5, edits: [{ oldText: '<p>a</p>', newText: '<p>b</p>' }] })));
      expect(vi.mocked(c.saveWikiHtml).mock.calls[0][1]).toMatchObject({ version: 7 });
      expect(out).toMatchObject({ baseChanged: true });
    });

    it('update_wiki_page_htmlPage_edits_withFileIds_rejected', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>'));
      await expect(run(c, { fileIds: [1], edits: [{ oldText: 'a', newText: 'b' }] })).rejects.toThrow('함께 줄 수 없습니다');
      expect(c.saveWikiHtml).not.toHaveBeenCalled();
    });

    it('update_wiki_page_htmlPage_edits_serverLock409_propagates', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>'));
      vi.mocked(c.saveWikiHtml).mockRejectedValue(new Error('홍길동 님이 편집 중입니다 …'));
      await expect(run(c, { edits: [{ oldText: 'a', newText: 'b' }] })).rejects.toThrow('홍길동 님이 편집 중입니다');
    });

    it('update_wiki_page_htmlPage_edits_withTitle', async () => {
      const c = mockClient();
      vi.mocked(c.getWikiPage).mockResolvedValue(htmlPage('<p>a</p>'));
      vi.mocked(c.saveWikiHtml).mockResolvedValue(htmlPage('<p>b</p>', 8));
      await run(c, { title: '새 제목', edits: [{ oldText: 'a', newText: 'b' }] });
      expect(vi.mocked(c.saveWikiHtml).mock.calls[0][1]).toStrictEqual({ version: 7, title: '새 제목', html: '<p>b</p>' });
    });
  });

  it('입력 검사: edits 는 1~50개, 한 edit 은 한 쌍만', async () => {
    const c = mockClient();
    const t = tool(c, 'update_wiki_page');
    await expect(t.handler({ pageId: 7, edits: [] })).rejects.toThrow();
    await expect(t.handler({ pageId: 7, edits: Array.from({ length: 51 }, () => ({ oldText: 'a', newText: 'b' })) })).rejects.toThrow();
    await expect(t.handler({ pageId: 7, edits: [{ oldText: 'a' }] })).rejects.toThrow('oldText 와 newText');
    await expect(t.handler({ pageId: 7, edits: [{ section: 's' }] })).rejects.toThrow('section 과 content');
    await expect(t.handler({ pageId: 7, edits: [{ oldText: 'a', newText: 'b', section: 's', content: 'c' }] })).rejects.toThrow('하나만');
    await expect(t.handler({ pageId: 7, edits: [{}] })).rejects.toThrow('하나만');
  });

  it('긴 노트의 멀리 떨어진 두 곳을 고치면 changedLines 는 2 (WP-2668)', async () => {
    const c = mockClient();
    const long = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`).join('\n');
    const edited = long.replace('줄 0\n', 'X\n').replace('\n줄 2999', '\nY');
    vi.mocked(c.getWikiPage).mockResolvedValue(page(long));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page(edited, 6));
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, edits: [{ oldText: '줄 0\n', newText: 'X\n' }, { oldText: '\n줄 2999', newText: '\nY' }] })));
    expect(vi.mocked(c.updateWikiPage).mock.calls[0][1]).toStrictEqual({ version: 5, body: edited });
    expect(out).toStrictEqual({ pageId: 7, version: 6, changedLines: 2 });
  });

  it('서로 되돌린 edits 에 제목을 함께 주면 저장하고 changedLines 는 0 (WP-2668)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('a\nb\nc'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('a\nb\nc', 6));
    const out = JSON.parse(
      resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, title: 'N', edits: [{ oldText: 'b', newText: 'B' }, { oldText: 'B', newText: 'b' }] })),
    );
    expect(c.updateWikiPage).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ changedLines: 0 });
  });
});

// WP-2630: update_wiki_page 하나로 합친 입력 규칙 — 본문 방법(body·html·edits)은 하나만, 제목만도 된다.
describe('update_wiki_page 입력 규칙 (WP-2630)', () => {
  const page = (body: string, version = 5, extra: Record<string, unknown> = {}) => ({ id: 7, title: 'T', body, version, kind: 'NOTE', updatedAt: 't', ...extra });
  const t = (c: WikiToolClient) => tool(c, 'update_wiki_page');

  it('body+edits, html+edits, body+html 은 오류이고 아무것도 저장하지 않는다', async () => {
    const c = mockClient();
    const edits = [{ oldText: 'a', newText: 'b' }];
    await expect(t(c).handler({ pageId: 7, version: 1, body: 'x', edits })).rejects.toThrow('하나만');
    await expect(t(c).handler({ pageId: 7, version: 1, html: '<p>x</p>', edits })).rejects.toThrow('하나만');
    await expect(t(c).handler({ pageId: 7, version: 1, body: 'x', html: '<p>x</p>' })).rejects.toThrow('하나만');
    expect(c.updateWikiPage).not.toHaveBeenCalled();
    expect(c.saveWikiHtml).not.toHaveBeenCalled();
  });

  it('body·html 전체 교체에는 version 이 필요하다', async () => {
    const c = mockClient();
    await expect(t(c).handler({ pageId: 7, body: 'x' })).rejects.toThrow('version');
    await expect(t(c).handler({ pageId: 7, html: '<p>x</p>' })).rejects.toThrow('version');
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('바꿀 것이 하나도 없으면 오류다', async () => {
    const c = mockClient();
    await expect(t(c).handler({ pageId: 7 })).rejects.toThrow('바꿀');
  });

  it('title 만 주면 제목만 바꾼다 — version 이 없으면 현재 판을 읽어 쓴다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc', 8));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abc', 9, { title: '새 제목' }));
    const out = JSON.parse(resultText(await t(c).handler({ pageId: 7, title: '새 제목' })));
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([7, { version: 8, title: '새 제목' }]);
    expect(out).toMatchObject({ pageId: 7, version: 9 });
  });

  it('title 만 주고 version 도 주면 읽지 않고 그 판으로 저장한다', async () => {
    const c = mockClient();
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abc', 4));
    await t(c).handler({ pageId: 7, version: 3, title: 'N' });
    expect(c.getWikiPage).not.toHaveBeenCalled();
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([7, { version: 3, title: 'N' }]);
  });

  it('edits 와 title 을 함께 주면 같은 저장에 제목도 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abd', 6));
    await t(c).handler({ pageId: 7, title: '새 제목', edits: [{ oldText: 'abc', newText: 'abd' }] });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([7, { version: 5, body: 'abd', title: '새 제목' }]);
  });

  it('edits 의 결과가 같아도 title 이 있으면 저장한다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc'));
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('abc', 6));
    await t(c).handler({ pageId: 7, title: 'N', edits: [{ oldText: 'abc', newText: 'abc' }] });
    expect(c.updateWikiPage).toHaveBeenCalledTimes(1);
  });

  it('edits 와 fileIds 를 함께 주면 첨부를 묶은 뒤 저장하고 응답에 files 를 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('사진: 없음'));
    vi.mocked(c.claimWikiImages).mockResolvedValue([{ fileId: 9, url: '/f/9', originalName: 'a.png', mimeType: 'image/png', image: true }] as never);
    vi.mocked(c.updateWikiPage).mockResolvedValue(page('사진: ![a](/f/9)', 6));
    const out = JSON.parse(resultText(await t(c).handler({ pageId: 7, fileIds: [9], edits: [{ oldText: '없음', newText: '![a](/f/9)' }] })));
    expect(c.claimWikiImages).toHaveBeenCalledWith(7, [9]);
    expect(vi.mocked(c.claimWikiImages).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(c.updateWikiPage).mock.invocationCallOrder[0]);
    expect(out.files).toHaveLength(1);
    expect(out.images).toStrictEqual([{ fileId: 9, url: '/f/9' }]);
  });

  it('edits 가 맞지 않으면 첨부도 묶지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue(page('abc'));
    await expect(t(c).handler({ pageId: 7, fileIds: [9], edits: [{ oldText: '없음', newText: 'x' }] })).rejects.toThrow('찾지 못했습니다');
    expect(c.claimWikiImages).not.toHaveBeenCalled();
  });

  it('html 은 fileIds 와 함께 줄 수 없다(지금과 같다)', async () => {
    const c = mockClient();
    await expect(t(c).handler({ pageId: 7, version: 1, html: '<p>x</p>', fileIds: [1] })).rejects.toThrow('함께 줄 수 없습니다');
  });

  it('edits 는 50개를 넘으면 거부한다', async () => {
    const c = mockClient();
    const edits = Array.from({ length: 51 }, () => ({ oldText: 'a', newText: 'b' }));
    await expect(t(c).handler({ pageId: 7, edits })).rejects.toThrow();
  });

  it('edit_wiki_page 는 목록에 없다', () => {
    expect(buildWikiTools(mockClient()).some((x) => x.name === 'edit_wiki_page')).toBe(false);
  });
});

describe('update_wiki_page 줄인 응답 (WP-2505)', () => {
  it('기본 응답은 {pageId, version, changedLines} 만이고 본문이 없다 (7)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: 'a\nb', version: 3 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'a\nB', title: 'T', version: 4, updatedAt: 't' });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'a\nB' })));
    expect(out).toStrictEqual({ pageId: 1, version: 4, changedLines: 1 });
  });

  it('returnBody: true 면 지금처럼 본문이 온다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: 'a', version: 3 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'b', title: 'T', version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'b', returnBody: true })));
    expect(out).toMatchObject({ pageId: 1, version: 4, body: 'b', title: 'T', changedLines: 1 });
  });

  it('version 을 준 저장에서 그사이 남의 저장이 있었으면(응답 판 > V+1) mergedWithOthers: true', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: 'a\nb', version: 3 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'a\nB\nz', version: 6 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'a\nB' })));
    expect(out).toMatchObject({ version: 6, mergedWithOthers: true });
    expect(out.mergeDiff).toContain('+ z');
  });

  it('제목만 고치면 changedLines 도 현재 본문 읽기도 없다', async () => {
    const c = mockClient();
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, title: '제목' })));
    expect(out).toStrictEqual({ pageId: 1, version: 4 });
    expect(c.getWikiPage).not.toHaveBeenCalled();
  });

  it('현재 본문을 못 읽어도 저장은 하고 changedLines 만 빠진다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockRejectedValue(new Error('x'));
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'b', version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'b' })));
    expect(out).toStrictEqual({ pageId: 1, version: 4 });
  });

  it('HTML 문서 저장도 본문 없는 줄인 응답이다', async () => {
    const c = mockClient();
    vi.mocked(c.saveWikiHtml).mockResolvedValue({ id: 8, version: 3, body: '글자', html: '<p>글자</p>' });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 8, version: 2, html: '<p>글자</p>' })));
    expect(out).toStrictEqual({ pageId: 8, version: 3 });
  });

  it('긴 노트의 멀리 떨어진 두 곳만 바꾼 본문을 보내면 changedLines 는 2다 (WP-2677)', async () => {
    const c = mockClient();
    const lines = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    const changed = [...lines];
    changed[0] = 'A';
    changed[2999] = 'Z';
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: lines.join('\n'), version: 3 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: changed.join('\n'), title: 'T', version: 4, updatedAt: 't' });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: changed.join('\n') })));
    expect(out).toStrictEqual({ pageId: 1, version: 4, changedLines: 2 });
  });
});

describe('리뷰 반영 — update_wiki_page 기준 판·읽기 (WP-2505)', () => {
  it('changedLines 용 읽기는 병합 기준을 남기지 않는다(base:false)', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: 'a', version: 3 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'b', version: 4 });
    await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'b' });
    expect(vi.mocked(c.getWikiPage).mock.calls[0]).toStrictEqual([1, { base: false }]);
  });

  it('읽은 판이 보낸 기준 판 V 와 다르면(남의 수정이 섞였다) changedLines·mergeDiff 를 빼고 mergedWithOthers 만 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 1, body: 'a\nb\nX', version: 5 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 1, body: 'a\nB\nX', version: 6 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 1, version: 3, body: 'a\nB' })));
    expect(out).toStrictEqual({ pageId: 1, version: 6, mergedWithOthers: true });
  });

  it('update_wiki_page edits 변경 없음 응답도 같은 모양이고 returnBody 를 따른다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: 'T', body: 'abc', version: 5, kind: 'NOTE', url: 'https://x/7' });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, version: 4, edits: [{ oldText: 'abc', newText: 'abc' }] })));
    expect(out).toStrictEqual({ pageId: 7, version: 5, url: 'https://x/7', changedLines: 0, baseChanged: true });
  });
});

describe('WP-3210: 수정 잠금', () => {
  const read = async (extra: Record<string, unknown>, args: Record<string, unknown> = {}) => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: 'T', body: 'x', version: 5, kind: 'NOTE', ...extra });
    return JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, ...args })));
  };

  it('get_wiki_page exposes edit lock', async () => {
    const locked = await read({ editLockedBy: 7, editLockedByName: '김잠금', editLockedAt: '2026-12-22T10:00:00+09:00' });
    expect(locked).toMatchObject({ editLocked: true, editLockedBy: { id: 7, name: '김잠금' }, editLockedAt: '2026-12-22T10:00:00+09:00' });
    expect(locked).not.toHaveProperty('editLockedByName');
    const free = await read({ editLockedBy: null, editLockedByName: null, editLockedAt: null });
    expect(free).toMatchObject({ editLocked: false, editLockedBy: null, editLockedAt: null });
  });

  it('update and restore descriptions mention edit lock', () => {
    const c = mockClient();
    expect(tool(c, 'update_wiki_page').description).toContain('수정 잠금');
    expect(tool(c, 'restore_wiki_revision').description).toContain('수정 잠금');
    expect(tool(c, 'get_wiki_page').description).toContain('editLocked');
    expect(tool(c, 'get_wiki_page').description).toContain('restorable=false');
  });

  it('잠금 기록 판은 restorable=false 와 reason 으로 구별해 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: 'T', body: 'x', version: 5, kind: 'NOTE' });
    vi.mocked(c.listWikiRevisions).mockResolvedValue({
      current: {},
      items: [
        { version: 4, editedAt: 'a', reason: 'EDIT_LOCK', restorable: false, editors: [{ id: 1, name: '김잠금' }] },
        { version: 4, editedAt: 'b', editors: [{ id: 1, name: '김잠금' }], restorable: true },
      ],
    });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeRevisions: true })));
    expect(out.revisions[0]).toMatchObject({ reason: 'EDIT_LOCK', restorable: false });
    expect(out.revisions[1]).not.toHaveProperty('restorable');
  });

  it('잠금 기록은 30칸을 세지 않는다 — 복원할 판 30개를 다 싣고, 남긴 마지막 판보다 오래된 잠금 기록은 뺀다', async () => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: 'T', body: 'x', version: 40, kind: 'NOTE' });
    // 최신순: 잠금 기록 10개 → 복원할 판 35개 → (가장 오래된) 잠금 기록 1개.
    const locks = Array.from({ length: 10 }, (_, i) => ({ version: 40, editedAt: `l${i}`, reason: i % 2 ? 'EDIT_UNLOCK' : 'EDIT_LOCK', restorable: false }));
    const revs = Array.from({ length: 35 }, (_, i) => ({ version: 39 - i, editedAt: `r${i}`, restorable: true }));
    vi.mocked(c.listWikiRevisions).mockResolvedValue({
      current: {},
      items: [...locks, ...revs, { version: 2, editedAt: 'old', reason: 'EDIT_LOCK', restorable: false }],
    });
    const out = JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, includeRevisions: true })));
    const restorable = out.revisions.filter((r: { restorable?: boolean }) => r.restorable !== false);
    expect(restorable).toHaveLength(30);
    expect(out.revisions).toHaveLength(40);
    expect(out.revisions.at(-1)).toMatchObject({ version: 10 });
    expect(out.revisionsOmitted).toBe(5);
  });
});

describe('WP-2506: get_wiki_page 부분 읽기', () => {
  const body = ['# 제목', '소개', '## 일정', '월 회의', '## 비용', '100원'].join('\n');
  const long = Array.from({ length: 300 }, (_, i) => `줄${i + 1}`).join('\n');
  const setup = (b: string, extra: Record<string, unknown> = {}) => {
    const c = mockClient();
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, title: 'T', body: b, version: 5, kind: 'NOTE', url: 'https://x/7', ...extra });
    return c;
  };
  const read = async (c: WikiToolClient, args: Record<string, unknown>) => JSON.parse(resultText(await tool(c, 'get_wiki_page').handler({ pageId: 7, ...args })));

  it('outline → 목차만(본문 없음)', async () => {
    const out = await read(setup(body), { outline: true });
    expect(out).toStrictEqual({
      pageId: 7, title: 'T', version: 5, url: 'https://x/7', totalLines: 6,
      headings: [
        { level: 1, title: '제목', line: 1, lines: 6 },
        { level: 2, title: '일정', line: 3, lines: 2 },
        { level: 2, title: '비용', line: 5, lines: 2 },
      ],
    });
  });

  it('section → 섹션 본문과 줄 범위, bodyFormat 없음', async () => {
    const out = await read(setup(body), { section: '일정' });
    expect(out).toMatchObject({ id: 7, body: '## 일정\n월 회의', section: { startLine: 3, endLine: 4 }, totalLines: 6 });
    expect(out).not.toHaveProperty('bodyFormat');
  });

  it('offset·limit → 줄 범위, 하나만 주면 기본값(limit 200·offset 1)', async () => {
    const out = await read(setup(long), { offset: 100, limit: 50 });
    expect(out.range).toStrictEqual({ startLine: 100, endLine: 149 });
    expect(out.totalLines).toBe(300);
    expect(out.body.split('\n')).toHaveLength(50);
    expect((await read(setup(long), { offset: 101 })).range).toStrictEqual({ startLine: 101, endLine: 300 });
    expect((await read(setup(long), { limit: 5 })).range).toStrictEqual({ startLine: 1, endLine: 5 });
  });

  it('ifVersion 이 같으면 unchanged 만, 다르면 본문 정상', async () => {
    expect(await read(setup(body), { ifVersion: 5 })).toStrictEqual({ unchanged: true, version: 5 });
    expect(await read(setup(body), { ifVersion: 5, outline: true })).toStrictEqual({ unchanged: true, version: 5 });
    expect(await read(setup(body), { ifVersion: 4 })).toMatchObject({ body, version: 5 });
  });

  it('offset 이 본문 끝을 넘으면 beyondEnd 로 알린다', async () => {
    const out = await read(setup(long), { offset: 1000, limit: 5 });
    expect(out).toMatchObject({ body: '', totalLines: 300, beyondEnd: true });
  });

  // WP-2506 리뷰 후속: 부분 읽기는 요약·판 기록을 싣지도 읽지도 않는다.
  it('부분 읽기(outline·section·offset)는 요약·판 기록을 읽지 않는다', async () => {
    for (const args of [{ outline: true }, { section: '일정' }, { offset: 1, limit: 2 }]) {
      const c = setup(body);
      const out = await read(c, { ...args, includeSummary: true, includeRevisions: true });
      expect(c.getWikiPageSummary).not.toHaveBeenCalled();
      expect(c.listWikiRevisions).not.toHaveBeenCalled();
      expect(out).not.toHaveProperty('summary');
      expect(out).not.toHaveProperty('revisions');
    }
  });

  it('ifVersion 만 다르게 준 일반 읽기는 요약을 그대로 읽는다', async () => {
    const c = setup(body);
    vi.mocked(c.getWikiPageSummary).mockResolvedValue({ status: 'READY', summary: '요약' });
    const out = await read(c, { ifVersion: 4, includeSummary: true });
    expect(c.getWikiPageSummary).toHaveBeenCalled();
    expect(out).toMatchObject({ summary: '요약' });
  });

  it('빈 노트를 줄 범위로 읽어도 beyondEnd 를 붙이지 않는다(totalLines 0)', async () => {
    const out = await read(setup(''), { offset: 1, limit: 5 });
    expect(out).toMatchObject({ body: '', totalLines: 0 });
    expect(out).not.toHaveProperty('beyondEnd');
  });

  it('ifVersion 이 같으면 요약·판 기록을 읽지 않는다(버려질 요청과 그 실패 없음)', async () => {
    const c = setup(body);
    await read(c, { ifVersion: 5, includeSummary: true, includeRevisions: true });
    expect(c.getWikiPageSummary).not.toHaveBeenCalled();
    expect(c.listWikiRevisions).not.toHaveBeenCalled();
  });

  // WP-2631: HTML 문서는 includeSource 와 함께 원본 줄 범위를 읽는다.
  const htmlSrc = ['<html>', '<body>', '<p>하나</p>', '<p>둘</p>', '</body>'].join('\n');
  const setupHtml = (html: string) => setup('뽑은 글자', { kind: 'HTML', html });

  it('get_wiki_page_htmlSource_lineRange: 원본 줄 범위만 싣고 body·bodyFormat 은 뺀다', async () => {
    const out = await read(setupHtml(htmlSrc), { includeSource: true, offset: 2, limit: 2 });
    expect(out).toMatchObject({ id: 7, version: 5, html: '<body>\n<p>하나</p>', range: { startLine: 2, endLine: 3 }, totalLines: 5 });
    expect(out).not.toHaveProperty('bodyFormat');
    expect(out).not.toHaveProperty('body');
    expect(out).not.toHaveProperty('htmlTruncated');
  });

  it('get_wiki_page_htmlSource_crlf: 돌려준 줄에 \\r 이 없다', async () => {
    const out = await read(setupHtml(htmlSrc.replace(/\n/g, '\r\n')), { includeSource: true, offset: 1, limit: 3 });
    expect(out.html).toBe('<html>\n<body>\n<p>하나</p>');
    expect(out.html).not.toContain('\r');
  });

  it('get_wiki_page_htmlSource_noTruncationOfRawSource: 200k 를 넘는 원본도 자르기 전 값에서 줄을 읽는다', async () => {
    const big = Array.from({ length: 3 }, (_, i) => `${i}`.repeat(150_000)).join('\n');
    const out = await read(setupHtml(big), { includeSource: true, offset: 3, limit: 1 });
    expect(out.html).toBe('2'.repeat(150_000));
    expect(out.range).toStrictEqual({ startLine: 3, endLine: 3 });
    expect(out).not.toHaveProperty('htmlTruncated');
  });

  it('get_wiki_page_htmlSource_singleLongLine_cappedAt200k: 한 줄로 압축된 큰 원본은 줄 범위도 200k 에서 자르고 htmlTruncated', async () => {
    const out = await read(setupHtml('x'.repeat(300_000)), { includeSource: true, offset: 1, limit: 1 });
    expect(out.html).toHaveLength(200_000);
    expect(out.htmlTruncated).toBe(true);
    expect(out.range).toStrictEqual({ startLine: 1, endLine: 1 });
  });

  it('get_wiki_page_htmlSource_lineRange_missingHtml_rejected: 원본이 없으면 빈 문서가 아니라 오류로 답한다', async () => {
    await expect(read(setup('뽑은 글자', { kind: 'HTML' }), { includeSource: true, offset: 1, limit: 5 })).rejects.toThrow('HTML 문서 원본을 읽지 못했습니다');
  });

  it('get_wiki_page_htmlOffsetWithoutIncludeSource_rejected: includeSource 없이 offset/limit 은 거절', async () => {
    const c = setupHtml(htmlSrc);
    await expect(read(c, { offset: 1 })).rejects.toThrow('includeSource 와 함께');
    await expect(read(c, { limit: 2 })).rejects.toThrow('includeSource 와 함께');
  });

  it('get_wiki_page_htmlOutline_stillRejected / htmlSection_stillRejected', async () => {
    const c = setupHtml(htmlSrc);
    await expect(read(c, { outline: true })).rejects.toThrow('HTML 노트');
    await expect(read(c, { section: '일정' })).rejects.toThrow('HTML 노트');
    await expect(read(c, { outline: true, includeSource: true })).rejects.toThrow('HTML 노트');
  });

  it('스키마: 부분 읽기 옵션 조합·범위 거절', async () => {
    const c = setup(body);
    for (const bad of [{ outline: true, section: 'a' }, { outline: true, offset: 1 }, { section: 'a', limit: 3 }, { offset: 0 }, { limit: 2001 }, { section: '' }, { ifVersion: 0 }]) {
      await expect(read(c, bad)).rejects.toThrow();
    }
  });
});

// WP-2628: 노트 만들기·판 되돌리기 응답을 줄인다 — update_wiki_page(WP-2505)처럼 본문은 returnBody:true 일 때만.
describe('WP-2628 생성·되돌리기 줄인 응답', () => {
  const html10k = '<p>' + 'x'.repeat(10_000) + '</p>';
  const htmlBody = '```html-embed\n' + html10k + '\n```';
  const setupHtml = () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 2, spaceId: 5, parentId: null, title: '대시보드', version: 1 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 2, spaceId: 5, parentId: null, title: '대시보드', version: 2, body: htmlBody, updatedBy: 9 });
    return c;
  };

  it('create_wiki_page html → 본문·HTML 원문 없이 pageId·version·요약', async () => {
    const c = setupHtml();
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '대시보드', html: html10k })));
    expect(out).toEqual({ pageId: 2, spaceId: 5, parentId: null, title: '대시보드', version: 2, bodyLength: htmlBody.length, htmlEmbedBlocks: 1 });
    expect(JSON.stringify(out).length).toBeLessThan(500);
  });

  it('returnBody: true 면 지금처럼 본문이 온다', async () => {
    const c = setupHtml();
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '대시보드', html: html10k, returnBody: true })));
    expect(out.body).toBe(htmlBody);
    expect(out.pageId).toBe(2);
    expect(out).not.toHaveProperty('updatedBy');
  });

  it('create_wiki_page body(Markdown) 도 줄인다', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 3, spaceId: 5, parentId: null, title: '회의록', version: 1 });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 3, spaceId: 5, parentId: null, title: '회의록', version: 2, body: '# 안건\n- 하나' });
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '회의록', body: '# 안건\n- 하나' })));
    expect(out).not.toHaveProperty('body');
    expect(out.bodyLength).toBe(9);
    expect(out).not.toHaveProperty('htmlEmbedBlocks');
  });

  it('본문 없는 생성도 줄인다', async () => {
    const c = mockClient();
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 2, spaceId: 5, parentId: null, title: '빈', version: 1, body: '' });
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '빈' })));
    expect(out).toEqual({ pageId: 2, spaceId: 5, parentId: null, title: '빈', version: 1, bodyLength: 0 });
  });

  it('asDocument 도 줄이고 kind 를 싣는다', async () => {
    const c = mockClient();
    const html = '<html><head><title>3분기 회고</title></head><body>x</body></html>';
    vi.mocked(c.createWikiHtmlPage).mockResolvedValue({ id: 8, kind: 'HTML', version: 2, body: '3분기 회고', html, updatedBy: 9 });
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, html, asDocument: true })));
    expect(out).toMatchObject({ pageId: 8, kind: 'HTML', version: 2, bodyLength: 6 });
    expect(out).not.toHaveProperty('html');
    expect(out).not.toHaveProperty('body');
    const full = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, html, asDocument: true, returnBody: true })));
    expect(full.body).toBe('3분기 회고');
    expect(full).not.toHaveProperty('html');
  });

  it('restore_wiki_revision 도 줄인다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreWikiRevision).mockResolvedValue({ id: 7, spaceId: 1, parentId: null, title: 'T', version: 6, body: '복원본', updatedBy: 11, url: '/w/7' });
    const out = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2 })));
    expect(out).toEqual({ pageId: 7, spaceId: 1, parentId: null, title: 'T', version: 6, url: '/w/7', bodyLength: 3 });
    const full = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2, returnBody: true })));
    expect(full.body).toBe('복원본');
    expect(full).not.toHaveProperty('updatedBy');
  });

  it('서버 응답에 일부 필드가 없어도 오류 없이 빠진다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreWikiRevision).mockResolvedValue({ id: 7, version: 6 });
    const out = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2 })));
    expect(out).toEqual({ pageId: 7, version: 6 });
  });

  it('html-embed 펜스가 4개 백틱이어도 센다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreWikiRevision).mockResolvedValue({ id: 7, version: 6, body: '````html-embed\na\n````\n\n```html-embed\nb\n```' });
    const out = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2 })));
    expect(out.htmlEmbedBlocks).toBe(2);
  });

  it('인용·목록 안 html-embed 블록도 세고, html-embed-foo 같은 다른 이름은 세지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.restoreWikiRevision).mockResolvedValue({
      id: 7,
      version: 6,
      body: '> ```html-embed\n> a\n> ```\n\n- ```html-embed\n  b\n  ```\n\n```html-embed-foo\nc\n```',
    });
    const out = JSON.parse(resultText(await tool(c, 'restore_wiki_revision').handler({ pageId: 7, version: 2 })));
    expect(out.htmlEmbedBlocks).toBe(2);
  });

  it('HTML 문서(kind HTML)는 원본 없이 원본 크기(htmlLength)를 알린다', async () => {
    const c = mockClient();
    const html = '<html><body>' + 'x'.repeat(5000) + '</body></html>';
    vi.mocked(c.createWikiHtmlPage).mockResolvedValue({ id: 8, kind: 'HTML', version: 2, body: 'x', html });
    const out = JSON.parse(resultText(await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', html, asDocument: true })));
    expect(out).toMatchObject({ pageId: 8, kind: 'HTML', bodyLength: 1, htmlLength: html.length });
    expect(out).not.toHaveProperty('html');
  });
});

describe('WP-2629: create/update_wiki_page 파일 본문 출처', () => {
  const SINGLE_SOURCE_ERROR = '본문 출처는 하나만 줍니다 — body·html·bodyFileId·htmlFileId 중 하나만 주세요.';
  const HTML_FILE = '<html><head><title>보고서</title></head><body><p>x</p></body></html>\r\n';
  const stage = (c: WikiToolClient, content: string) => vi.mocked(c.readStagedTextFile).mockResolvedValue({ name: 'a.html', content });
  const noServerCalls = (c: WikiToolClient) => {
    for (const m of ['readStagedTextFile', 'createWikiPage', 'createWikiHtmlPage', 'updateWikiPage', 'saveWikiHtml', 'claimWikiImages'] as const) {
      expect(c[m]).not.toHaveBeenCalled();
    }
  };

  it('create: htmlFileId 로 html 과 같은 본문·<title> 제목', async () => {
    const c = mockClient();
    stage(c, HTML_FILE);
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 3, version: 1 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, htmlFileId: 9 });
    expect(c.readStagedTextFile).toHaveBeenCalledWith(9);
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: null, title: '보고서' });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([3, { version: 1, body: htmlToWikiBody(HTML_FILE) }]);
    expect(JSON.stringify(vi.mocked(c.createWikiPage).mock.calls)).not.toContain('<html>');
  });

  it('create: htmlFileId+asDocument 는 createWikiHtmlPage 에 파일 내용 그대로', async () => {
    const c = mockClient();
    stage(c, HTML_FILE);
    vi.mocked(c.createWikiHtmlPage).mockResolvedValue({ id: 8, kind: 'HTML', version: 2 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, htmlFileId: 9, asDocument: true });
    expect(c.createWikiHtmlPage).toHaveBeenCalledWith(5, { parentId: null, title: '보고서', html: HTML_FILE });
    expect(c.createWikiPage).not.toHaveBeenCalled();
  });

  it('create: bodyFileId 는 body 와 같다', async () => {
    const c = mockClient();
    stage(c, '# 안건\n- 하나');
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 3, version: 1 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '회의록', bodyFileId: 4 });
    expect(c.createWikiPage).toHaveBeenCalledWith(5, { parentId: null, title: '회의록' });
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]).toStrictEqual([3, { version: 1, body: '# 안건\n- 하나' }]);
  });

  it('create: 파일 읽기 실패면 페이지를 만들지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.readStagedTextFile).mockRejectedValue(new Error('스테이징 파일을 찾을 수 없습니다'));
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', bodyFileId: 4 })).rejects.toThrow('스테이징 파일을 찾을 수 없습니다');
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', htmlFileId: 4, asDocument: true })).rejects.toThrow('스테이징 파일을 찾을 수 없습니다');
    expect(c.createWikiPage).not.toHaveBeenCalled();
    expect(c.createWikiHtmlPage).not.toHaveBeenCalled();
  });

  it('create/update: 본문 출처 둘 이상이면 오류(클라이언트 미호출)', async () => {
    const cases: Record<string, unknown>[] = [
      { body: 'a', bodyFileId: 1 },
      { html: '<p>x</p>', htmlFileId: 1 },
      { bodyFileId: 1, htmlFileId: 2 },
      { body: 'a', html: '<p>x</p>' },
    ];
    for (const extra of cases) {
      const c = mockClient();
      await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', ...extra })).rejects.toThrow(SINGLE_SOURCE_ERROR);
      // update 는 스키마(superRefine)가 edits 까지 다섯 출처의 배타를 막는다(WP-2630 합침).
      await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, ...extra })).rejects.toThrow('body·html·bodyFileId·htmlFileId·edits 는 하나만 줍니다');
      noServerCalls(c);
    }
  });

  it('create/update 설명에 파일 출처 안내 문장이 그대로 있다', () => {
    const sentence = 'A document you already have as a file: if upload_file is available, stage it (upload link or source) and pass htmlFileId/bodyFileId instead of re-typing it.';
    for (const n of ['create_wiki_page', 'update_wiki_page']) expect(tool(mockClient(), n).description).toContain(sentence);
  });

  // 업로드 링크를 끈 판(AI Chat)에는 링크를 권하지 않고 source 만 안내한다.
  it('allowUploadLink:false 면 설명이 업로드 링크를 권하지 않는다', () => {
    const noLink = buildWikiTools(mockClient(), { allowUploadLink: false });
    for (const n of ['create_wiki_page', 'update_wiki_page']) {
      const d = noLink.find((x) => x.name === n)!.description;
      expect(d).toContain('stage it (source) and pass htmlFileId/bodyFileId');
      expect(d).not.toContain('upload link');
    }
  });

  it('create: asDocument 는 bodyFileId 와 불가', async () => {
    const c = mockClient();
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', bodyFileId: 4, asDocument: true })).rejects.toThrow(
      'asDocument 는 html 또는 htmlFileId 와 함께(body 없이) 줍니다.',
    );
    noServerCalls(c);
  });

  // 리뷰 지적: 빈 파일로 노트·HTML 문서를 통째로 비우지 않는다 — create·update, bodyFileId·htmlFileId 모두 거절하고 아무것도 만들거나 저장하지 않는다.
  // 리뷰 후속: 공백·줄바꿈만 있는 파일도 노트를 비우므로 빈 파일처럼 거절한다.
  it.each(['', '\n', '  \n', '\r\n\t '])('create/update: 빈 파일 출처는 거절한다 (%j)', async (content) => {
    const EMPTY = '파일(fileId 4)이 비어 있거나 공백뿐입니다';
    const c = mockClient();
    stage(c, content);
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', htmlFileId: 4 })).rejects.toThrow(EMPTY);
    await expect(tool(c, 'create_wiki_page').handler({ spaceId: 5, title: 't', bodyFileId: 4 })).rejects.toThrow(EMPTY);
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 8, version: 4, htmlFileId: 4 })).rejects.toThrow(EMPTY);
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, bodyFileId: 4 })).rejects.toThrow(EMPTY);
    for (const m of ['createWikiPage', 'createWikiHtmlPage', 'updateWikiPage', 'saveWikiHtml', 'claimWikiImages'] as const) expect(c[m]).not.toHaveBeenCalled();
  });

  // 리뷰 후속: Windows 에서 만든 .md(CRLF·CR)도 줄바꿈을 \n 으로 맞춰 저장한다 — 바뀐 줄만 changedLines 로 센다.
  it('update: bodyFileId 의 CRLF·CR 줄바꿈은 \\n 으로 맞춰 저장한다', async () => {
    const c = mockClient();
    stage(c, 'a\r\nB\rc\r\n');
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 3, body: 'a\nb\nc\n' });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 7, version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, version: 3, bodyFileId: 4 })));
    expect(c.updateWikiPage).toHaveBeenCalledWith(7, { version: 3, body: 'a\nB\nc\n' });
    expect(out).toMatchObject({ changedLines: 1 });
  });

  it('create: bodyFileId 의 CRLF 줄바꿈도 \\n 으로 맞춘다', async () => {
    const c = mockClient();
    stage(c, '# 안건\r\n- 하나\r\n');
    vi.mocked(c.createWikiPage).mockResolvedValue({ id: 3, version: 1 });
    await tool(c, 'create_wiki_page').handler({ spaceId: 5, title: '회의록', bodyFileId: 4 });
    expect(JSON.stringify(vi.mocked(c.updateWikiPage).mock.calls)).not.toContain('\\r');
    expect(vi.mocked(c.updateWikiPage).mock.calls[0]?.[1]).toMatchObject({ body: '# 안건\n- 하나\n' });
  });

  it('update: 파일 출처도 version 이 필요하고 edits 와 함께 줄 수 없다', async () => {
    const c = mockClient();
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, bodyFileId: 4 })).rejects.toThrow('기준 판 version 이 필요합니다');
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, htmlFileId: 4 })).rejects.toThrow('기준 판 version 이 필요합니다');
    await expect(
      tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, bodyFileId: 4, edits: [{ oldText: 'a', newText: 'b' }] }),
    ).rejects.toThrow('하나만 줍니다');
    noServerCalls(c);
  });

  it('update: bodyFileId 는 body 처럼 저장하고 changedLines 를 준다', async () => {
    const c = mockClient();
    stage(c, 'a\nB\nc');
    vi.mocked(c.getWikiPage).mockResolvedValue({ id: 7, version: 3, body: 'a\nb\nc' });
    vi.mocked(c.updateWikiPage).mockResolvedValue({ id: 7, version: 4 });
    const out = JSON.parse(resultText(await tool(c, 'update_wiki_page').handler({ pageId: 7, version: 3, bodyFileId: 4 })));
    expect(c.updateWikiPage).toHaveBeenCalledWith(7, { version: 3, body: 'a\nB\nc' });
    expect(out).toMatchObject({ pageId: 7, version: 4, changedLines: 1 });
  });

  it('update: htmlFileId 는 saveWikiHtml 로 원본 전체 교체', async () => {
    const c = mockClient();
    stage(c, HTML_FILE);
    vi.mocked(c.saveWikiHtml).mockResolvedValue({ id: 8, version: 5 });
    await tool(c, 'update_wiki_page').handler({ pageId: 8, version: 4, htmlFileId: 9 });
    expect(c.saveWikiHtml).toHaveBeenCalledWith(8, { version: 4, html: HTML_FILE });
    expect(c.updateWikiPage).not.toHaveBeenCalled();
  });

  it('update: htmlFileId+fileIds 오류', async () => {
    const c = mockClient();
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 8, version: 4, htmlFileId: 9, fileIds: [1] })).rejects.toThrow('fileIds 와 함께 줄 수 없습니다');
    noServerCalls(c);
  });

  it('update: bodyFileId 는 claim 전에 읽는다', async () => {
    const c = mockClient();
    const order: string[] = [];
    vi.mocked(c.readStagedTextFile).mockImplementation(async () => (order.push('read'), { name: 'a.md', content: 'x' }));
    vi.mocked(c.claimWikiImages).mockImplementation(async () => (order.push('claim'), []));
    vi.mocked(c.updateWikiPage).mockImplementation(async () => (order.push('update'), { id: 7, version: 2 }));
    await tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, bodyFileId: 4, fileIds: [2] });
    expect(order).toStrictEqual(['read', 'claim', 'update']);
  });

  it('update: 파일 읽기 실패면 저장하지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.readStagedTextFile).mockRejectedValue(new Error('스테이징 파일을 찾을 수 없습니다'));
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, bodyFileId: 4, fileIds: [2] })).rejects.toThrow('스테이징 파일을 찾을 수 없습니다');
    await expect(tool(c, 'update_wiki_page').handler({ pageId: 7, version: 1, htmlFileId: 4 })).rejects.toThrow('스테이징 파일을 찾을 수 없습니다');
    for (const m of ['updateWikiPage', 'saveWikiHtml', 'claimWikiImages'] as const) expect(c[m]).not.toHaveBeenCalled();
  });
});
