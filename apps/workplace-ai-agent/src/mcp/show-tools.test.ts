import { describe, expect, it } from 'vitest';
import { buildTools } from './tools.js';

// client 는 show_ 핸들러가 호출하지 않으므로(displayed) 빈 스텁으로 충분.
// #846: buildTools 가 구성 시점에 toolClient() 를 부르므로 그것만 둔다(공유 도구 핸들러는 실행하지 않음).
const stubClient = { toolClient: () => ({}) } as unknown as Parameters<typeof buildTools>[0];

describe('assistant 프로필 show_* 도구(#460 Layer2)', () => {
  const names = buildTools(stubClient, 1, 'assistant').map((t) => t.name);

  it.each([
    'show_calendar', 'show_event', 'show_channels', 'show_wiki', 'show_wiki_page',
    'show_contacts', 'show_contact', 'show_projects', 'show_project', 'show_drive', 'show_board_post_draft',
  ])('%s 노출', (n) => {
    expect(names).toContain(n);
  });

  it('기존 show_ 도구 유지(회귀 방지)', () => {
    expect(names).toEqual(expect.arrayContaining(['show_mail_list', 'show_issue_list']));
  });

  // WP-3169: 초안 카드는 초안 번호가 꼭 있어야 한다.
  it('show_board_post_draft 는 params.draftId(양의 정수)를 요구한다', () => {
    const schema = buildTools(stubClient, 1, 'assistant').find((t) => t.name === 'show_board_post_draft')!.inputSchema;
    expect(schema.safeParse({ params: { draftId: 7 } }).success).toBe(true);
    expect(schema.safeParse({ params: {} }).success).toBe(false);
    expect(schema.safeParse({ params: { draftId: 0 } }).success).toBe(false);
  });

  it('show_ 핸들러는 데이터를 반환하지 않는다(displayed)', async () => {
    const tool = buildTools(stubClient, 1, 'assistant').find((t) => t.name === 'show_calendar')!;
    const out = await tool.handler({ params: {} });
    expect(JSON.parse(out as string)).toEqual({ displayed: true });
  });
});
