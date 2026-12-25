import { describe, expect, it } from 'vitest';
import type { SharedTool } from './mcp-tool.js';
import { buildSharedTools, type SharedToolClient } from './shared-tools.js';
import { toolAnnotations } from './tool-annotations.js';
import { TOOL_LABELS } from './tool-labels.js';

const tools = buildSharedTools({} as unknown as SharedToolClient);

// 도구별 [kind, destructive, idempotent, openWorld] 표(WP-342). read 는 힌트가 없어 null.
// 새 도구나 재분류가 이 표의 diff 로 리뷰에 드러나게 한다 — 판단 기준은 mcp-tool.ts 의 ToolHints 주석 참조.
const R = null;
const EXPECTED: Record<string, readonly [kind: string, destructive: boolean | null, idempotent: boolean | null, openWorld: boolean | null]> = {
  add_channel_message: ['write', false, false, false],
  add_comment: ['write', false, false, false],
  add_issue_chat: ['write', false, false, false],
  add_contact_favorite: ['write', false, true, false],
  link_issues: ['write', true, true, false],
  add_issue_relation: ['write', false, true, false],
  add_user_group_member: ['write', false, true, false],
  claim_issue: ['write', false, false, false],
  create_issue_template: ['write', false, false, false], // WP-2356: 같은 이름 재호출은 409 라 멱등이 아니고, 만들기만 해 destructive 도 아니다
  // WP-1988: 시작은 두 번째 호출이 ALREADY_ACTIVE 라 멱등 아님, 이동은 idempotencyKey 로 서버가 같은 응답을 돌려줘 멱등.
  start_issue_workflow: ['write', false, false, false],
  move_issue_workflow: ['write', false, true, false],
  recover_issue_workflow: ['write', true, false, false], // WP-2246 · WP-2408: 진행 중 실행 취소로 destructive
  // WP-2242: 담당 바꾸기는 성공하면 revision 이 올라 같은 요청의 재시도가 409/422 라 멱등 아님, 이동처럼 값을 지우지 않아 비파괴. 내 차례 조회는 읽기.
  reassign_issue_workflow: ['write', false, false, false],
  list_my_workflow_turns: ['read', R, R, R],
  get_issue_workflow: ['read', R, R, R],
  // WP-1988: 정의 저장은 publish 가 부를 때마다 새 버전을 만들어 멱등 아님, 게시본·지난 버전이 남아 비파괴.
  update_workflow: ['write', false, false, false],
  get_workflow: ['read', R, R, R],
  validate_workflow: ['read', R, R, R],
  create_channel: ['write', false, false, false],
  create_drive_folder: ['write', false, false, false],
  create_external_contact: ['write', false, false, false],
  create_issue: ['write', false, false, false],
  create_issue_from_mail: ['write', false, true, false],
  create_user_group: ['write', false, false, false],
  create_wiki_page: ['write', false, false, false],
  draft_issue_from_mail: ['read', R, R, R],
  draft_mail_reply: ['read', R, R, R],
  get_contact_facets: ['read', R, R, R],
  get_drive_file_summary: ['read', R, R, R],
  get_event: ['read', R, R, R],
  get_home_overview: ['read', R, R, R],
  get_external_contact: ['read', R, R, R],
  get_issue_chat: ['read', R, R, R],
  get_issue_detail: ['read', R, R, R],
  get_mail: ['read', R, R, R],
  get_mail_conversation: ['read', R, R, R],
  get_mail_summary: ['read', R, R, R],
  get_agent_availability: ['read', R, R, R],
  get_member: ['read', R, R, R],
  get_member_contact: ['read', R, R, R],
  get_project: ['read', R, R, R],
  get_cycle_review: ['read', R, R, R],
  get_user_group: ['read', R, R, R],
  get_wiki_page: ['read', R, R, R],
  hide_dm: ['write', false, true, false],
  leave_channel: ['write', true, true, false],
  list_channel_messages: ['read', R, R, R],
  list_channels: ['read', R, R, R],
  list_contacts: ['read', R, R, R],
  list_drive_items: ['read', R, R, R],
  list_drive_spaces: ['read', R, R, R],
  list_drive_trash: ['read', R, R, R],
  list_my_drive_files: ['read', R, R, R],
  list_events: ['read', R, R, R],
  get_free_busy: ['read', R, R, R],
  list_issues: ['read', R, R, R],
  list_mail: ['read', R, R, R],
  list_mail_accounts: ['read', R, R, R],
  list_notifications: ['read', R, R, R],
  list_projects: ['read', R, R, R],
  list_thread_replies: ['read', R, R, R],
  list_user_groups: ['read', R, R, R],
  list_my_wiki_pages: ['read', R, R, R],
  list_wiki_backlinks: ['read', R, R, R],
  list_wiki_pages: ['read', R, R, R],
  list_wiki_spaces: ['read', R, R, R],
  manual: ['read', R, R, R], // WP-1510: 제품 매뉴얼 검색·절 읽기
  mark_all_notifications_read: ['write', true, true, false],
  // WP-1689: 읽은 알림 보관은 되돌릴 수 있고(웹의 되돌리기) 지우지 않는다 — 비파괴. 다시 불러도 보관된 상태 그대로(멱등).
  archive_read_notifications: ['write', false, true, false],
  mark_mail_read: ['write', true, true, true],
  flag_mail: ['write', true, true, true],
  // WP-2396: 목록은 읽기. 담기는 이슈만 만들어 비파괴이고 이미 담은 제안은 담은 이슈 키를 돌려줘 멱등. 할 일 아님은 되돌릴 수 없어 destructive, 두 번째 호출은 409 라 멱등 아님.
  list_mail_todos: ['read', R, R, R],
  accept_mail_todo: ['write', false, true, false],
  // WP-2973: 이미 처리한 제안을 이슈 없이 완료로 — 지우는 것 없이 앱 완료 탭에서 되돌릴 수 있어 비파괴, 두 번째는 409 라 비멱등.
  complete_mail_todo: ['write', false, false, false],
  dismiss_mail_todo: ['write', true, false, false],
  mark_notification_read: ['write', true, true, false],
  // WP-354: 복사·첨부 가져오기는 새 항목을 만든다 — 같은 이름이 있으면 409 라 다시 부르면 오류(비멱등).
  copy_drive_item: ['write', false, false, false],
  import_attachment_to_drive: ['write', false, false, false],
  // WP-369: 파일·폴더 이름변경·이동을 하나씩으로 합쳤다 — 덮어쓰고(destructive) 같은 값으로 다시 불러도 그대로(멱등)인 성격은 그대로다.
  rename_drive_item: ['write', true, true, false],
  move_drive_item: ['write', true, true, false],
  // WP-369: 전송 링크는 부를 때마다 새로 생기고(비멱등) 기존 데이터를 바꾸지 않는다. 파일 올리기는 새 파일·새 버전을 만들며 이전 버전은 남는다.
  // read 가 아니라 write 다 — 읽기 전용을 자동 승인하는 클라이언트가 묻지 않고 로그인 없는 링크를 만들지 않게(R1).
  create_drive_download_link: ['write', false, false, false],
  create_drive_file: ['write', false, false, false],
  move_wiki_page: ['write', true, true, false],
  restore_wiki_revision: ['write', true, false, false],
  open_dm: ['write', false, true, false],
  read_file: ['read', R, R, R],
  remove_contact_favorite: ['write', true, true, false],
  remove_issue_relation: ['write', true, true, false],
  remove_user_group_member: ['write', true, true, false],
  // 같은 입력을 다시 보고해도 message 가 있으면 챗 글이 또 올라가므로 멱등이 아니다.
  report_agent_work: ['write', false, false, false],
  // WP-2444: 검토 대기 행의 note 만 바꾼다 — 삭제 아님, 같은 입력은 같은 결과(멱등), 알림·챗 글 없음.
  update_review_notes: ['write', false, true, false],
  restore_drive_item: ['write', false, false, false],
  star_drive_item: ['write', true, true, false], // WP-1700: 빼기 갈래가 있어 destructive, starred 가 최종 상태라 멱등
  // WP-1681: 휴지통 메일을 원래 메일함으로 옮긴다 — 되돌릴 수 있고(삭제 아님) 이미 되살린 메일은 400 이라 비멱등, 메일 서버에 닿는다.
  restore_mail: ['write', false, false, true],
  rsvp_event: ['write', true, false, false],
  // WP-348: 생성은 추가만(로컬 기본 캘린더) — 다시 부르면 또 생겨 비멱등. 수정은 덮어쓰고 참석자를 빼며, M365 동기화 일정이면 그쪽으로 전송된다.
  create_event: ['write', false, false, false],
  update_event: ['write', true, false, true],
  link_event_note: ['write', true, true, false], // WP-1704: 기존 연결을 바꾼다. 같은 인자 다시 = 같은 상태
  unlink_event_note: ['write', true, true, false], // WP-1704: 연결만 끊는다(노트는 남음). 이미 끊겼어도 같은 결과
  export_issues: ['write', false, false, false], // WP-2315: 드라이브에 새 파일을 만들 뿐(같은 이름이면 번호를 붙인 새 파일) 기존 것은 건드리지 않는다
  // WP-349: 셋 다 추가만 한다. 같은 키 생성·이미 멤버 추가는 409 라 비멱등이고, 채널 초대만 서버가 이미 멤버를 그대로 두고 성공해 멱등이다.
  create_project: ['write', false, false, false],
  add_project_member: ['write', false, false, false],
  create_project_meta: ['write', false, false, false],
  add_channel_member: ['write', false, true, false],
  // WP-355: 참여·리액션 추가는 추가만 하고 서버가 이미 있으면 그대로 둬(ON CONFLICT DO NOTHING·이벤트 없음) 멱등이다. 리액션 제거는 없던 것도 오류 없이 같은 결과,
  // 읽음 처리는 위치가 후퇴하지 않아(GREATEST), 메시지 수정은 같은 본문을 다시 보내도 저장 상태가 같고 알림이 없어(SSE 만) 멱등이다. 제거·읽음·수정은 지우거나 덮어쓴다.
  join_channel: ['write', false, true, false],
  // WP-421: 추가·제거를 합친 도구는 최종 상태(reacted·watching)를 받아 멱등이고, 제거 갈래가 있어 destructive 다.
  react: ['write', true, true, false],
  update_channel_message: ['write', true, true, false],
  mark_channel_read: ['write', true, true, false],
  search_drive: ['read', R, R, R],
  search_drive_content: ['read', R, R, R],
  search_members: ['read', R, R, R],
  search_wiki: ['read', R, R, R],
  sync_mail: ['write', true, false, true],
  // WP-421: 첨부용 파일을 올려 둔다 — 추가만 하고 부를 때마다 새 파일·링크가 생겨 비멱등.
  upload_file: ['write', false, false, false],
  update_comment: ['write', true, true, false],
  update_external_contact: ['write', true, true, false],
  update_issue: ['write', true, false, false],
  // WP-1341: 내 사본의 분류만 바꾼다 — null 로 AI 분류에 되돌릴 수 있고, 같은 값을 다시 보내도 결과가 같다(멱등).
  update_mail_category: ['write', false, true, false],
  update_project: ['write', true, true, false],
  update_project_meta: ['write', true, true, false],
  update_user_group: ['write', true, true, false],
  update_wiki_page: ['write', true, false, false],
  watch_issue: ['write', true, true, false],
  // WP-3169: 게시판 — 초안 저장은 추가만 하고 부를 때마다 하나씩 쌓인다.
  list_boards: ['read', R, R, R],
  list_board_posts: ['read', R, R, R],
  get_board_post: ['read', R, R, R],
  list_must_read_posts: ['read', R, R, R],
  create_board_post_draft: ['write', false, false, false],
  import_board_post: ['write', false, false, false],
  // WP-3197: 결재 — 만들기는 추가만(비멱등), 고치기는 덮어쓰고 상신·회수는 문서 상태를 바꿔 destructive. 버전 잠금이라 재호출은 409(비멱등).
  list_approval_forms: ['read', R, R, R],
  list_approvals: ['read', R, R, R],
  get_approval: ['read', R, R, R],
  create_approval_draft: ['write', false, false, false],
  update_approval_draft: ['write', true, false, false],
  submit_approval: ['write', true, false, false],
  withdraw_approval: ['write', true, false, false],
};

describe('도구 연산 성격 표(WP-342)', () => {
  it('표와 공유 도구의 이름이 정확히 일치한다(추가·삭제 모두 표 갱신을 강제)', () => {
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it('도구별 kind·destructive·idempotent·openWorld 가 표와 같다', () => {
    const actual = Object.fromEntries(
      tools.map((t) => [
        t.name,
        t.kind === 'read'
          ? [t.kind, R, R, R]
          : [t.kind, t.hints.destructive, t.hints.idempotent, t.hints.openWorld ?? false],
      ]),
    );
    expect(actual).toEqual(EXPECTED);
  });
});

describe('toolAnnotations', () => {
  const byName = (n: string): SharedTool => tools.find((t) => t.name === n)!;

  it('read: 읽기 전용·워크스페이스 안만 알리고 destructive·idempotent 는 싣지 않는다', () => {
    expect(toolAnnotations(byName('get_issue_detail'))).toEqual({
      title: TOOL_LABELS.get_issue_detail.label,
      readOnlyHint: true,
      openWorldHint: false,
    });
  });

  it('write: 덮어쓰기(update_issue)는 destructive, logTime 이 기록을 더하므로 멱등이 아니다', () => {
    expect(toolAnnotations(byName('update_issue'))).toEqual({
      title: '이슈 수정',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it('write: 추가만 하는 create_issue 는 destructive·idempotent 모두 false', () => {
    expect(toolAnnotations(byName('create_issue'))).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
  });

  it('워크스페이스 밖에 닿는 mark_mail_read·flag_mail·restore_mail·sync_mail(원본 메일 서버)·update_event(M365 동기화 일정)만 openWorld=true 다', () => {
    const open = tools.filter((t) => toolAnnotations(t).openWorldHint).map((t) => t.name);
    expect(open.sort()).toEqual(['flag_mail', 'mark_mail_read', 'restore_mail', 'sync_mail', 'update_event']);
  });

  it('모든 공유 도구가 title 을 가진다', () => {
    for (const t of tools) expect(toolAnnotations(t).title, t.name).toBeTruthy();
  });
});

// 타입 강제 — write·destructive 가 hints 를 빠뜨리면 typecheck 가 실패해야 한다(tsc 가 이 파일도 검사한다).
describe('SharedTool 타입', () => {
  it('hints 없는 write/destructive 와 hints 가 붙은 read 는 컴파일되지 않는다', () => {
    const base = { name: 'x', description: 'x', app: 'issue' as const, inputSchema: tools[0].inputSchema, handler: async () => 'ok' };
    // @ts-expect-error write 는 hints 필수
    const noHints: SharedTool = { ...base, kind: 'write' };
    // @ts-expect-error destructive 도 hints 필수
    const noHints2: SharedTool = { ...base, kind: 'destructive' };
    // @ts-expect-error read 는 hints 를 가질 수 없다
    const readWithHints: SharedTool = { ...base, kind: 'read', hints: { destructive: false, idempotent: true } };
    const ok: SharedTool = { ...base, kind: 'write', hints: { destructive: false, idempotent: true } };
    // @ts-expect-error app 태그도 필수(WP-350) — 빠뜨리면 앱 선택 연결에서 도구가 어디에도 안 나온다
    const noApp: SharedTool = { name: 'x', description: 'x', inputSchema: tools[0].inputSchema, handler: async () => 'ok', kind: 'read' };
    expect([noHints, noHints2, readWithHints, ok, noApp]).toHaveLength(5);
  });
});
