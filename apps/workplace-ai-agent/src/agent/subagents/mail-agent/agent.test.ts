import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSubagents } from '../../subagent-loader.js';

const subagentsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('mail-agent 정의', () => {
  const loaded = loadSubagents(subagentsDir);
  it('loadSubagents 로 mail-agent 가 로드된다', () => {
    expect(loaded['mail-agent']).toBeDefined();
  });
  it('tools 는 읽기(list/get/요약) + 답장 초안 + 발송 제안 + 계정 목록/동기화 + 읽음 처리·이슈 전환', () => {
    expect(loaded['mail-agent'].tools).toEqual([
      'mcp__workplace__list_mail',
      'mcp__workplace__get_mail',
      'mcp__workplace__get_mail_conversation', // WP-2981: 같은 대화의 메일 묶어 읽기
      'mcp__workplace__read_file', // WP-358: 메일 첨부 읽기(첫 호출 PENDING)
      // #855: AI 요약·답장 초안(저장·발송 없음)
      'mcp__workplace__get_mail_summary',
      'mcp__workplace__draft_mail_reply',
      'mcp__workplace__propose_send_mail',
      'mcp__workplace__list_mail_accounts',
      'mcp__workplace__sync_mail',
      // #855 · WP-146: 읽음 처리 + 메일→이슈 초안·생성
      'mcp__workplace__mark_mail_read',
      // WP-1741: 별표 켜기/끄기(원본 메일 서버 플래그와 양방향)
      'mcp__workplace__flag_mail',
      // WP-1681: 휴지통 메일 되살리기(되돌릴 수 있는 쓰기)
      'mcp__workplace__restore_mail',
      // WP-1341: 내 메일 분류 바꾸기(나에게만, null = AI 분류로 되돌리기)
      'mcp__workplace__update_mail_category',
      'mcp__workplace__draft_issue_from_mail',
      'mcp__workplace__create_issue_from_mail',
      // WP-2396: 메일 할 일 제안 조회·담기·할 일 아님
      'mcp__workplace__list_mail_todos',
      'mcp__workplace__accept_mail_todo',
      'mcp__workplace__complete_mail_todo',
      'mcp__workplace__dismiss_mail_todo',
      // WP-351: 담당자가 프로젝트 멤버인지 미리 확인(get_project.members)
      'mcp__workplace__get_project',
      // #844: 참석자·수신자 이메일 조달 — 구성원 + 외부 연락처
      'mcp__workplace__search_members',
      'mcp__workplace__list_contacts',
      'mcp__workplace__submit_response',
    ]);
  });
  it('WP-356: create_issue_from_mail 의 유형·라벨(get_project 의 이름)을 안내한다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('type?, labels?');
    expect(prompt).toContain('`issueTypes`·`labels`');
  });
  // WP-357: 분류·회신 필요 필터, 안 읽음 되돌리기(read=false), 메일에 연결된 이슈(issueKey).
  it('list_mail 의 category·needsReply, mark_mail_read 의 read=false(안 읽음), get_mail 의 issueKey 를 안내한다 (WP-357)', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('unreadOnly?, category?, needsReply?, limit?');
    expect(prompt).toContain('`needsReply=true`');
    expect(prompt).toContain('mark_mail_read(messageId, read?)');
    expect(prompt).toContain('`read=false`');
    expect(prompt).toContain('`issueKey`');
    // 예전의 "안 읽음으로 되돌릴 수 없다" 안내가 남아 있으면 모델이 도구가 있어도 거절한다.
    expect(prompt).not.toContain('되돌릴 수 없어');
  });
  it('WP-1741: flag_mail(messageId, flagged?) 로 별표를 달고 flagged=false 로 빼며, 회신 필요 표시와 구분한다고 안내한다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('flag_mail(messageId, flagged?)');
    expect(prompt).toContain('`flagged=false`');
    expect(prompt).toContain('`aiNeedsReply`');
  });
  // WP-1742: 별표 메일 모아 보기는 메일함마다 list_mail 을 돌지 않고 flagged=true 한 번으로 한다.
  it('WP-1742: 별표한 메일 목록은 list_mail flagged=true 로 모든 메일함에서 모으고 folderName 으로 메일함을 알린다고 안내한다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('list_mail(accountId, flagged=true)');
    expect(prompt).toContain('`folderName`');
  });
  it('maxTurns 설정 + 본문에 메일·발송 확인 안내', () => {
    expect(loaded['mail-agent'].maxTurns).toBeGreaterThan(0);
    expect(loaded['mail-agent'].prompt).toMatch(/메일|발송/);
  });

  // WP-353: sync_mail 은 서버 건수를 돌려주고 이미 동기화 중이면 그 사실을 알린다. get_mail 본문은 bodyText 하나다.
  it('sync_mail 결과(saved·seenChanged·alreadySyncing)와 get_mail 평문 본문을 안내한다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('{fetched, saved, seenChanged}');
    expect(prompt).toContain('alreadySyncing');
    expect(prompt).toContain('`bodyText`');
    expect(prompt).not.toContain('완료 응답만으로');
  });

  // WP-2981: 같은 대화의 메일을 묶어 읽는 도구 안내(본문은 get_mail 로 따로 읽는다).
  it('get_mail_conversation 을 같은 대화 흐름이 필요할 때의 도구로 안내한다 (WP-2981)', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('get_mail_conversation(messageId)');
    expect(prompt).toContain('`folderName`');
  });

  // WP-358: 메일 첨부는 첫 호출이 PENDING 이라 다시 부르라고 안내한다. 요약·답장 초안은 첨부를 읽지 않는다.
  it('read_file 을 source "mail" + attachmentId(get_mail)로 안내하고 PENDING 재호출·추측 금지를 밝힌다 (WP-358)', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('read_file(source="mail", attachmentId, offset?, limit?)');
    expect(prompt).toContain('`attachments[].attachmentId`');
    expect(prompt).toContain('첫 호출은 `PENDING`');
    expect(prompt).toContain('내용을 추측하지 말고');
  });

  // WP-1341: 분류가 틀렸다는 말에 「바꿀 수 없다」고 답하지 않고 도구로 바꾼다. 기억 저장은 라우터 몫이다(하위 에이전트에는 메모리 도구가 없다).
  it('update_mail_category(messageId, category) 로 분류를 바꾸고 null 로 되돌리며, 기억은 직접 저장하지 않는다고 안내한다 (WP-1341)', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('update_mail_category(messageId, category)');
    expect(prompt).toContain('`category=null`');
    expect(prompt).toContain('분류는 바꿀 수 없다');
    expect(prompt).toMatch(/분류는 바꿀 수 없다[^\n]*답하지 않/);
    expect(prompt).not.toContain('remember_memory');
  });

  // WP-2152: 한 질문의 메일 검색(list_mail)은 처음 검색 포함 3번까지 — 캡처에서 23번 호출이 응답 지연·토큰 낭비였다.
  it('WP-2152: 메일 검색은 처음 포함 3번까지, 계정만 바꾼 같은 검색어는 세지 않으며 3번 뒤엔 시도한 검색어와 함께 없다고 답한다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('메일 검색은 3번까지');
    expect(prompt).toContain('처음 검색도 그 안에 넣는다');
    expect(prompt).toContain('계정을 바꿔 같은 검색어로 찾는 것은 세지 않는다');
    expect(prompt).toContain('시도한 검색어와 함께 없다고 답한다');
    expect(prompt).not.toContain('검색어를 바꿔 다시 찾는 것은 3번까지');
  });

  // 리뷰 후속(앞 PR #1894) — 다음 쪽 이어 읽기는 같은 검색의 연속이라 상한에 세지 않는다.
  // list_mail 은 커서(nextCursor)가 없어 limit 을 키워 다시 읽는 것이 다음 쪽이다 — 없는 파라미터를 프롬프트에 쓰지 않는다.
  it('WP-2152: 같은 검색어의 다음 쪽 이어 읽기(limit 을 키워 다시 읽기)는 3번 상한에 세지 않는다', () => {
    const prompt = loaded['mail-agent'].prompt;
    expect(prompt).toContain('같은 검색어의 다음 쪽 이어 읽기');
    expect(prompt).toContain('`limit` 을 키워 다시 읽는다');
    expect(prompt).not.toContain('nextCursor');
  });

  // WP-2396: 메일 할 일 제안 조회·담기·할 일 아님 도구 3종.
  // 도구 목록은 위 tools 목록 테스트가 고정한다 — 여기서는 안내 문구만 본다.
  it('WP-2396: 할 일 제안 도구 3종을 안내한다', () => {
    const { prompt } = loaded['mail-agent'];
    expect(prompt).toContain('list_mail_todos');
    expect(prompt).toContain('defaultProjectKey');
    expect(prompt).toContain('할 일 아님');
  });
});
