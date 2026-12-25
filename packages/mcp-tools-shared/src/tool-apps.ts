// src/tool-apps.ts — 공유 도구의 "앱" 분류(WP-350). 외부 MCP 클라이언트(Claude.ai·ChatGPT 등)는 도구 정의를 전부 싣기 때문에
// 연결할 때 쓸 앱만 고를 수 있게 한다(workplace-mcp 의 `/mcp/x/{apps}`·`X-MCP-Toolsets`). 앱 이름은 URL·헤더에 그대로 쓰는 값이라
// 소문자 영문이고, 화면 이름(위키=노트 등)이 바뀌어도 이 이름은 바꾸지 않는다.
// 웹은 서브패스(`/tool-apps`)로 이 TS 소스를 직접 import 한다(토큰 발급 안내의 앱 목록) — tool-labels.ts 처럼 import 없는 순수 모듈로 유지한다(zod·핸들러 금지).

/** 앱 이름 전체 — URL·헤더에 쓰는 값. 새 앱을 추가하면 아래 `TOOL_APP_GUIDES` 도 채워야 한다(타입이 강제). */
export const TOOL_APPS = [
  'issue',
  'project',
  'wiki',
  'drive',
  'mail',
  'messaging',
  'calendar',
  'board',
  'approval',
  'contacts',
  'notify',
  'member',
  'help',
] as const;

export type ToolApp = (typeof TOOL_APPS)[number];

/**
 * 도구가 속한 앱. 대부분 하나지만 **여러 앱에 걸쳐 쓰이는 도구는 배열**로 적는다 — 그 앱 중 하나만 골라도 도구가 보여야
 * 그 앱 안에서 일이 끊기지 않기 때문이다(예: read_file 은 이슈·노트·메시지·메일·게시글 첨부와 드라이브 파일을 모두 읽으므로 issue·wiki·messaging·mail·board·drive 어느 쪽만 골라도 필요하다).
 * 같은 이유로 이슈 작업의 출발점인 list_projects·get_project 는 project 와 issue 에 모두 둔다(projectKey·담당자·라벨 목록을 거기서 얻는다).
 * 도구를 "있으면 편하다" 수준으로 여러 앱에 퍼뜨리지 않는다 — 꼭 필요한 선행 조회만 겹친다(분류 표는 README).
 */
export type ToolAppTag = ToolApp | readonly [ToolApp, ...ToolApp[]];

/** 도구가 속한 앱 목록(배열로 정규화). */
export function toolApps(tool: { app: ToolAppTag }): readonly ToolApp[] {
  return typeof tool.app === 'string' ? [tool.app] : tool.app;
}

/**
 * 서버 `instructions` 를 만들 때 쓰는 앱별 안내. 로드된 도구만 말하도록 읽기·쓰기 문구를 나눠 둔다(읽기 전용 연결에 "생성·수정"을 말하지 않는다).
 * instructions 는 도구 설명과 같이 영어로 쓰고 한국어 제품 이름을 괄호로 함께 적는다(WP-340 웨이브 5).
 * - label: 앱 이름(영어 + 한국어 화면 이름)
 * - read / write: 읽기·쓰기로 할 수 있는 일 한 줄 요약
 * - entry: 먼저 부를 도구(실제 로드된 것만 안내에 싣는다)
 */
export interface ToolAppGuide {
  label: string;
  read: string;
  write: string;
  entry: readonly string[];
}

// 전체 연결의 instructions 가 2,048자(workplace-mcp INSTRUCTIONS_MAX_LENGTH) 안에 들어와야 한다 — WP-421 에서 첨부 문구를 더하며 여러 앱의 "A and B" 를 "A/B" 로, 나열 끝의 "and" 를 쉼표로 줄였다.
// WP-1510: 도움말(help) 앱 한 줄을 더하며 같은 방식으로 issue·project·wiki·drive·mail·notify 문구를 다시 줄였다(뜻은 그대로, 앱 이름이 이미 말하는 낱말·"A and B" 정리).
// WP-1689: notify 쓰기에 「archive」(읽은 알림 보관)를 더하며 wiki·calendar 의 "A and B" 를 다시 줄였다.
// WP-1988: issue 쓰기에 「workflows」(워크플로우 시작·이동, 정의는 project 앱 도구) 한 낱말을 더하며 2,048자 상한 안에 두려고
// issue 읽기의 "and attachments"·member 읽기의 "and their contact cards" 를 쉼표로 줄였다(뜻은 그대로).
// WP-1741: mail 쓰기에 「star」(별표 flag_mail)를 더하며 mail 읽기의 "mail and attachments"·"replies and issues" 를 쉼표·"/" 로 줄였다.
// WP-2973 리뷰 후속: mail 쓰기에 「complete」를 더하며 2,048자 상한(instructions 테스트가 지킨다)에 맞춰 다른 앱 안내의 쉼표 나열 5곳을 「/」로 줄였다.
// WP-2396: mail 읽기에 「to-dos」(할 일 제안), 쓰기에 「accept/dismiss to-dos」를 더하며 2,048자 상한을 지키려고 notify 읽기의 「thread inbox」→「threads」, contacts 읽기의 「and」→「/」, drive 쓰기의 「or text」→「/text」·「restore from trash」→「restore trash」, wiki 읽기의 「revision history」→「history」, project 쓰기의 「labels, milestones, cycles」→「labels/milestones/cycles」로 줄였다(뜻은 그대로).
// WP-3197: 결재(approval) 한 줄을 더하며(2,151자) 2,048자 상한을 지키려고 앱 이름이 이미 말하는 목적어(issues·projects·pages·files·mail·channels·events·members·「for this app」)를 빼고 「user groups」→「groups」로 줄였다(뜻은 그대로).
// WP-3447: board 쓰기에 「import posts」(옮긴 글 게시)를 더하며(2,062자) 2,048자 상한을 지키려고 contacts 의 두 번째 시작 도구(list_user_groups)를 뺐다(쓰기 문구의 구분자는 앱별 묶음이 읽히도록 그대로 둔다).
// WP-3169: 게시판(board) 한 줄을 더하며(2,150자) 2,048자 상한을 지키려고 project·messaging·calendar·approval·member 의 두 번째 시작 도구를 뺐다(그다음에 부르는 도구라 첫 도구만으로 시작할 수 있다).
export const TOOL_APP_GUIDES: Record<ToolApp, ToolAppGuide> = {
  issue: { label: 'Issues (이슈)', read: 'find/read (incl. watched), attachments', write: 'create/update, comment/link/watch, attach files, report work, workflows', entry: ['list_issues', 'get_issue_detail'] },
  project: { label: 'Projects (프로젝트)', read: 'members, issue types, labels/milestones/cycles, custom fields', write: 'create/rename, add members, create/edit labels/milestones/cycles', entry: ['list_projects'] },
  wiki: { label: 'Wiki (노트)', read: 'search/read, summaries, history, backlinks', write: 'create/edit/move, attach files, restore revisions', entry: ['search_wiki', 'get_wiki_page'] },
  drive: { label: 'Drive (드라이브)', read: 'find/summarize/read, versions, backlinks, trash', write: 'create folders; rename/move/copy; upload files/text; download links; import attachments; restore trash', entry: ['list_drive_items', 'search_drive'] },
  // WP-1523: 「(no sending)」은 instructions 의 「No deletion or mail sending.」과 겹쳐 2,048자 상한을 위해 뺐다.
  mail: { label: 'Mail (메일)', read: 'read/summarize, attachments, draft replies/issues, to-dos', write: 'mark read/unread/star, recategorize, sync, create issues, accept/complete/dismiss to-dos', entry: ['list_mail_accounts', 'list_mail'] },
  messaging: { label: 'Channels and DMs (채널·DM)', read: 'channels/messages/threads', write: 'post/edit own messages, attach files, react, mark read, create/join/leave, invite, open DMs', entry: ['list_channels'] },
  calendar: { label: 'Calendar (캘린더)', read: 'events', write: 'create/update, attendees, RSVP', entry: ['list_events'] },
  // WP-3169: 게시판 — 새 글의 게시는 사람이 하므로 쓰기는 초안이다. WP-3447: 관리자가 시켜 다른 게시판의 글을 옮길 때만 바로 게시한다.
  board: { label: 'Boards (게시판)', read: 'posts, must-read', write: 'save drafts, import posts', entry: ['list_board_posts'] },
  // WP-3197: 결재 — 승인·반려는 도구로 두지 않아 쓰기는 기안 쪽만 적는다.
  approval: { label: 'Approvals (결재)', read: 'forms, inbox, documents', write: 'draft/submit/withdraw', entry: ['list_approvals'] },
  contacts: { label: 'Contacts (연락처)', read: 'contacts/groups', write: 'favorites, groups, external contacts', entry: ['list_contacts'] },
  notify: { label: 'Notifications (알림)', read: 'inbox, home overview (priorities, mail/chat summaries, activity, threads)', write: 'mark read/archive', entry: ['list_notifications', 'get_home_overview'] },
  member: { label: 'Members (구성원)', read: 'find, contact cards', write: '', entry: ['search_members'] },
  // WP-1510: 제품 매뉴얼(사용법) — 읽기 전용이라 write 는 비운다.
  help: { label: 'Help (도움말)', read: 'how-to manual', write: '', entry: ['manual'] },
};

/** 앱 이름 문자열이 유효한 앱인지(타입 가드). */
export function isToolApp(name: string): name is ToolApp {
  return (TOOL_APPS as readonly string[]).includes(name);
}
