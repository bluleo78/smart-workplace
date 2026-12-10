import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSubagents } from '../../subagent-loader.js';

const subagentsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('wiki-agent 정의', () => {
  const loaded = loadSubagents(subagentsDir);
  it('loadSubagents 로 wiki-agent 가 로드된다', () => {
    expect(loaded['wiki-agent']).toBeDefined();
  });
  it('tools 는 읽기(search/get)+쓰기(create/update/move/restore)+삭제 제안(#856)', () => {
    expect(loaded['wiki-agent'].tools).toEqual([
      'mcp__workplace__list_wiki_spaces',
      'mcp__workplace__search_wiki',
      'mcp__workplace__get_wiki_page',
      'mcp__workplace__read_file', // WP-358: 본문 이미지 읽기
      'mcp__workplace__list_wiki_pages', // #850: 페이지 트리
      'mcp__workplace__list_wiki_backlinks', // #850: 백링크
      'mcp__workplace__list_my_wiki_pages', // WP-1766: 내 최근·즐겨찾기 노트
      'mcp__workplace__create_wiki_page',
      'mcp__workplace__update_wiki_page',
      'mcp__workplace__upload_file', // WP-2629: 파일 문서를 본문 출처로 스테이징
      'mcp__workplace__move_wiki_page', // #855: 페이지 이동
      'mcp__workplace__restore_wiki_revision', // WP-357: 이전 판 복원(직접 실행)
      'mcp__workplace__propose_delete_wiki_page', // #856: 페이지 삭제 제안
      'mcp__workplace__submit_response',
    ]);
  });
  // WP-309: 일부 수정 요청에 노트 전체를 다시 쓰며 공백을 정규화하고 사람 텍스트를 지운 사례 — 범위 밖 원문 복사 규칙을 고정한다.
  it('수정 시 요청 범위 밖 블록은 읽은 그대로 바이트 단위 복사(정규화·삭제 금지)를 지시한다 (WP-309)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('바이트 단위 그대로');
    expect(prompt).toContain('정규화하지 마세요');
  });
  // WP-1766: 내 활동(최근·즐겨찾기)으로 찾는 요청은 list_my_wiki_pages 를 먼저, 제목·내용 검색일 때만 search_wiki.
  it('내 최근·즐겨찾기 노트는 list_my_wiki_pages(view) 로 먼저 찾도록 안내한다 (WP-1766)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('list_my_wiki_pages(view, cursor?)');
    expect(prompt).toContain('제목·내용으로 찾을 때만 `search_wiki`');
  });
  it('maxTurns 설정 + 본문에 노트·버전 안내', () => {
    expect(loaded['wiki-agent'].maxTurns).toBeGreaterThan(0);
    expect(loaded['wiki-agent'].prompt).toContain('노트');
  });

  // WP-357: 요약·판 기록은 get_wiki_page 옵션이고, 판 복원은 명시 요청·판 확정 뒤에만 한다.
  it('get_wiki_page 의 includeSummary·includeRevisions 와 판 복원(restore_wiki_revision) 사용 규칙·search_wiki spaceId 를 안내한다 (WP-357)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('includeSummary');
    expect(prompt).toContain('`summaryStatus` 가 `STALE`');
    expect(prompt).toContain('includeRevisions');
    expect(prompt).toContain('`revisionsOmitted`');
    expect(prompt).toContain('restore_wiki_revision(pageId, version)');
    expect(prompt).toContain('명시적으로 요청했고 어느 판인지 확정됐을 때만');
    expect(prompt).toContain('`spaceId` 를 줍니다');
  });

  // WP-352: 트리·검색이 잘릴 수 있으므로 hiddenChildren 을 parentId 로 펼치거나 일부만 봤다고 밝히도록 안내한다.
  it('list_wiki_pages 의 truncated·hiddenChildren(parentId 로 펼치기)과 search_wiki 의 truncated 안내가 있다', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('list_wiki_pages(spaceId, parentId?)');
    expect(prompt).toContain('`hiddenChildren`');
    expect(prompt).toContain('`parentId` 로 다시 호출해 펼치거나');
    expect(prompt).toContain('{items, truncated?}');
    expect(prompt).toContain('일부만 봤다고 밝힙니다');
  });

  // WP-358: 노트 첨부는 지금 이미지뿐이라 read_file(source="wiki")가 이미지를 돌려준다. id 는 본문의 이미지 주소에서 얻는다.
  it('read_file 을 source "wiki" + pageId·attachmentId(본문 이미지 주소)로 안내하고 추측을 금한다 (WP-358)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('read_file(source="wiki", pageId, attachmentId)');
    expect(prompt).toContain('/api/v1/wiki/pages/{pageId}/attachments/{attachmentId}/content');
    expect(prompt).toContain('추측하지 말고');
  });

  // WP-424: update_wiki_page 의 fileIds 는 upload_file 로 스테이징한 이미지를 받는데, AI Chat 의 upload_file 은 텍스트 전용이라 이미지를 넣을 수 없다.
  it('AI Chat 에서는 이미지를 넣을 수 없다고 안내한다 (WP-424)', () => {
    expect(loaded['wiki-agent'].prompt).toContain('이미지는 넣지 않습니다');
  });

  // WP-2629: 드라이브·첨부의 HTML·Markdown 문서는 내용을 출력하지 않고 upload_file(source) 로 스테이징해 fileId 로 넘긴다.
  it('파일 문서를 upload_file(source) 스테이징 + htmlFileId/bodyFileId 로 넘기도록 안내한다 (WP-2629)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('htmlFileId');
    expect(prompt).toContain('bodyFileId');
    expect(prompt).toContain('`upload_file`(source — 드라이브는 `driveFileId`');
    // 이슈 챗 첨부·대화 첨부는 AI Chat 에서 스테이징 출처가 아니다(get_issue_chat 없음·issueChatSource:false) — 없는 출처로 upload_file 을 부르지 않게 고정한다.
    expect(prompt).toContain('이슈 챗 첨부와 대화에 첨부된 파일(`read_chat_attachment`)은 여기서 스테이징할 수 없으니');
    expect(prompt).not.toContain('`issueKey`+`messageId`+`attachmentId`');
  });

  // WP-2630: 노트 수정 도구는 update_wiki_page 하나다 — 일부만 고치는 요청은 그 도구의 edits 로 안내하고 edit_wiki_page 는 쓰지 않는다.
  it('한 곳만 고치는 요청은 update_wiki_page 의 edits 로 안내한다 (WP-2630)', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('update_wiki_page(pageId, edits[], version?)');
    expect(prompt).toContain('`update_wiki_page` 의 `edits` 로 그 부분만');
    expect(prompt).not.toContain('edit_wiki_page');
    expect(loaded['wiki-agent'].tools).not.toContain('mcp__workplace__edit_wiki_page');
  });

  // WP-2628: 생성·복원 응답은 본문 없이 pageId·version·요약만 오므로, 본문은 returnBody 일 때만 받는다고 안내한다.
  it('WP-2628: 생성·복원 응답은 pageId·version·요약만 오고 본문은 returnBody 일 때만임을 안내한다', () => {
    const prompt = loaded['wiki-agent'].prompt;
    expect(prompt).toContain('returnBody');
    expect(prompt).toContain('응답에는 본문이 오지 않습니다');
    expect(prompt).toContain('복원 응답에도 본문은 오지 않으니');
  });
});
