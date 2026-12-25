// src/tool-labels.ts — AI 채팅에 보여줄 도구 표시 라벨·아이콘과 표시 여부 규칙(#879).
// 웹은 서브패스(`/tool-labels`)로 이 **TS 소스를 직접** import 한다(Vite 번들, 빌드 불요 — package.json exports 가 src 를 가리키는 이유).
// 그래서 import 가 없는 순수 모듈로 유지한다 — 웹 번들에 zod·도구 핸들러가 딸려 들어가지 않게, 웹 tsc(bundler) 로도 그대로 타입체크되게.
// 누락 방지: 공유 도구 전부는 tool-labels.test.ts, ai-agent 로컬 도구·실존하지 않는 키는 ai-agent tools.test.ts 가 강제한다.

export interface ToolLabel {
  label: string;
  icon: string;
}

export const TOOL_LABELS: Readonly<Record<string, ToolLabel>> = {
  // 이슈
  list_issues: { label: '이슈 목록 조회', icon: '📋' },
  get_issue_detail: { label: '이슈 상세 조회', icon: '🔍' },
  create_issue: { label: '이슈 생성', icon: '📝' },
  update_issue: { label: '이슈 수정', icon: '✏️' },
  unassign_self: { label: '담당 해제', icon: '🙅' },
  add_comment: { label: '코멘트 작성', icon: '💬' },
  report_agent_work: { label: 'AI 작업 보고', icon: '🤖' },
  update_review_notes: { label: 'AI 작업 보고 문구', icon: '🤖' },
  get_issue_chat: { label: '이슈 챗 읽기', icon: '💬' },
  add_issue_chat: { label: '이슈 챗 글쓰기', icon: '💬' },
  update_comment: { label: '코멘트 수정', icon: '✏️' },
  link_issues: { label: '이슈 의존관계', icon: '🔗' }, // WP-812: add_issue_dependency·remove_issue_dependency 통합(linked)
  add_issue_relation: { label: '이슈 관계 추가', icon: '🔗' }, // WP-887: 관련·중복·복제·원인 등(차단 제외)·외부 링크
  remove_issue_relation: { label: '이슈 관계 제거', icon: '🔗' },
  claim_issue: { label: '이슈 가져가기', icon: '🙋' }, // WP-800: 대기열 라벨 이슈를 AI 가 한 동작으로 담당
  create_issue_template: { label: '이슈 템플릿 저장', icon: '📋' }, // WP-2356: 이슈의 유형·본문·우선순위·라벨로 템플릿 생성
  // WP-1988: 이슈 워크플로우 실행 — 지금 단계 보기·시작·다음 단계로 넘기기
  get_issue_workflow: { label: '워크플로우 보기', icon: '🔀' },
  start_issue_workflow: { label: '워크플로우 시작', icon: '▶️' },
  move_issue_workflow: { label: '워크플로우 넘기기', icon: '⏭️' },
  recover_issue_workflow: { label: '워크플로우 조치·취소', icon: '🛠️' }, // WP-2246: 멈춘 실행 다시 시도·onError·옮기기·취소 (WP-2408: 진행 중 실행 취소는 관리자)
  reassign_issue_workflow: { label: '워크플로우 담당 바꾸기', icon: '🔁' }, // WP-2242
  list_my_workflow_turns: { label: '내 워크플로우 차례', icon: '🙋' }, // WP-2242
  watch_issue: { label: '이슈 구독 변경', icon: '👀' }, // WP-421: watch_issue·unwatch_issue 통합(watching)
  // 프로젝트
  list_projects: { label: '프로젝트 목록', icon: '🗂️' },
  get_project: { label: '프로젝트 조회', icon: '🗂️' },
  get_cycle_review: { label: '사이클 결과 조회', icon: '🔄' }, // WP-2503
  update_project: { label: '프로젝트 수정', icon: '✏️' },
  export_issues: { label: '이슈 내보내기', icon: '📤' },
  create_project: { label: '프로젝트 생성', icon: '🗂️' },
  add_project_member: { label: '프로젝트 멤버 추가', icon: '👥' },
  create_project_meta: { label: '라벨·마일스톤·사이클·버전 생성', icon: '🏷️' },
  update_project_meta: { label: '라벨·마일스톤·사이클·버전 수정', icon: '✏️' },
  // WP-1988: 워크플로우 정의 — 조회·검증·저장(게시)
  get_workflow: { label: '워크플로우 정의 조회', icon: '🔀' },
  validate_workflow: { label: '워크플로우 검증', icon: '✅' },
  update_workflow: { label: '워크플로우 수정', icon: '💾' },
  // 노트
  search_wiki: { label: '노트 검색', icon: '🔍' },
  list_wiki_spaces: { label: '노트 공간 조회', icon: '📚' },
  list_wiki_pages: { label: '노트 목록', icon: '📚' },
  get_wiki_page: { label: '노트 조회', icon: '📄' },
  list_my_wiki_pages: { label: '내 최근·즐겨찾기 노트 조회', icon: '⭐' }, // WP-1766
  list_wiki_backlinks: { label: '노트 백링크 조회', icon: '🔗' },
  create_wiki_page: { label: '노트 생성', icon: '📝' },
  update_wiki_page: { label: '노트 수정', icon: '✏️' },
  move_wiki_page: { label: '노트 이동', icon: '📦' },
  restore_wiki_revision: { label: '노트 이전 버전 복원', icon: '♻️' }, // WP-357
  // WP-3188: 라우터의 내장 웹 도구(Claude: WebSearch·WebFetch, opencode: websearch·webfetch) — MCP 도구가 아니라 SDK 내장이다.
  WebSearch: { label: '웹 검색', icon: '🌐' },
  WebFetch: { label: '웹 페이지 읽기', icon: '📄' },
  websearch: { label: '웹 검색', icon: '🌐' },
  webfetch: { label: '웹 페이지 읽기', icon: '📄' },
  // 도움말
  manual: { label: '매뉴얼 찾기', icon: '📖' }, // WP-1510: 검색·절 읽기 통합(action)
  // 이슈 컨텍스트 대화
  list_chat_messages: { label: '대화 조회', icon: '💬' },
  read_chat_thread_attachment: { label: '첨부 읽기', icon: '📎' }, // WP-346: 이슈 챗 스레드 첨부(옛 read_attachment_text)
  read_chat_attachment: { label: '첨부 읽기', icon: '📎' }, // WP-234: 메인 AI 채팅 첨부
  search_memory: { label: '메모리 찾기', icon: '🧠' }, // WP-383: 블록에 없는 사용자 메모리 찾기(ai-agent 로컬, 라우터 전용)
  search_conversations: { label: '지난 대화 찾기', icon: '💬' }, // WP-384: 지난 대화 검색(ai-agent 로컬, 라우터 전용)
  add_chat_message: { label: '메시지 작성', icon: '💬' },
  // 메시징
  list_channels: { label: '채널 목록', icon: '📋' },
  list_channel_messages: { label: '채널 메시지 조회', icon: '💬' },
  list_thread_replies: { label: '스레드 답글 조회', icon: '🧵' },
  add_channel_message: { label: '채널 메시지 작성', icon: '💬' },
  create_channel: { label: '채널 생성', icon: '➕' },
  leave_channel: { label: '채널 나가기', icon: '🚪' },
  add_channel_member: { label: '채널 초대', icon: '👥' },
  join_channel: { label: '채널 참여', icon: '🚪' },
  react: { label: '리액션', icon: '👍' }, // WP-421: add_reaction·remove_reaction 통합(reacted), WP-812: 코멘트 반응까지 한 도구(구 react_to_message)
  update_channel_message: { label: '채널 메시지 수정', icon: '✏️' },
  mark_channel_read: { label: '채널 읽음 처리', icon: '✅' },
  open_dm: { label: 'DM 열기', icon: '✉️' },
  hide_dm: { label: 'DM 숨기기', icon: '🙈' }, // WP-1676
  // 첨부용 파일(이슈·메시지·노트 공용)
  upload_file: { label: '파일 올리기', icon: '📤' }, // WP-421
  // 캘린더
  list_events: { label: '일정 조회', icon: '📅' },
  get_free_busy: { label: '참석자 바쁨 조회', icon: '📅' }, // WP-3170
  get_event: { label: '일정 상세', icon: '📅' },
  rsvp_event: { label: '일정 참석 응답', icon: '📅' },
  create_event: { label: '일정 생성', icon: '📅' },
  update_event: { label: '일정 수정', icon: '📅' },
  link_event_note: { label: '회의록 연결', icon: '📅' },
  unlink_event_note: { label: '회의록 연결 해제', icon: '📅' },
  // 메일
  list_mail_accounts: { label: '메일 계정 조회', icon: '📧' },
  list_mail: { label: '메일 목록', icon: '📧' },
  get_mail: { label: '메일 조회', icon: '📧' },
  get_mail_conversation: { label: '메일 대화 조회', icon: '🧵' },
  get_mail_summary: { label: '메일 요약 조회', icon: '📧' },
  sync_mail: { label: '메일 동기화', icon: '🔄' },
  draft_mail_reply: { label: '메일 답장 초안', icon: '📝' },
  mark_mail_read: { label: '메일 읽음 처리', icon: '✅' },
  flag_mail: { label: '메일 별표', icon: '⭐' },
  list_mail_todos: { label: '할 일 제안 조회', icon: '📋' },
  accept_mail_todo: { label: '할 일 제안 담기', icon: '📥' },
  complete_mail_todo: { label: '할 일 제안 완료 처리', icon: '☑️' },
  dismiss_mail_todo: { label: '할 일 아님 처리', icon: '🚫' },
  restore_mail: { label: '메일 되살리기', icon: '♻️' },
  update_mail_category: { label: '메일 분류 바꾸기', icon: '🏷️' },
  draft_issue_from_mail: { label: '메일로 이슈 초안', icon: '📝' },
  create_issue_from_mail: { label: '메일로 이슈 생성', icon: '📝' },
  // 게시판(WP-3169)
  list_boards: { label: '게시판 목록', icon: '📋' },
  list_board_posts: { label: '게시글 목록', icon: '📋' },
  get_board_post: { label: '게시글 조회', icon: '📄' },
  list_must_read_posts: { label: '확인할 필독 조회', icon: '📌' },
  create_board_post_draft: { label: '게시글 초안 저장', icon: '📝' },
  import_board_post: { label: '게시글 옮기기', icon: '📥' },
  // 결재(WP-3197)
  list_approval_forms: { label: '결재 양식 조회', icon: '📋' },
  list_approvals: { label: '결재 목록', icon: '📋' },
  get_approval: { label: '결재 문서 조회', icon: '📄' },
  create_approval_draft: { label: '결재 임시 저장', icon: '📝' },
  update_approval_draft: { label: '결재 임시 저장 수정', icon: '✏️' },
  submit_approval: { label: '결재 상신', icon: '📤' },
  withdraw_approval: { label: '결재 회수', icon: '↩️' },
  // 구성원·연락처·그룹
  search_members: { label: '구성원 검색', icon: '👥' },
  get_agent_availability: { label: 'AI 가용성 조회', icon: '🟢' },
  get_member: { label: '구성원 조회', icon: '👤' },
  get_member_contact: { label: '구성원 연락처 조회', icon: '👤' },
  list_contacts: { label: '연락처 목록', icon: '👤' },
  get_contact_facets: { label: '연락처 필터 조회', icon: '👤' },
  get_external_contact: { label: '연락처 조회', icon: '👤' },
  create_external_contact: { label: '연락처 생성', icon: '➕' },
  update_external_contact: { label: '연락처 수정', icon: '✏️' },
  add_contact_favorite: { label: '즐겨찾기 추가', icon: '⭐' },
  remove_contact_favorite: { label: '즐겨찾기 해제', icon: '⭐' },
  list_user_groups: { label: '그룹 목록', icon: '👥' },
  get_user_group: { label: '그룹 조회', icon: '👥' },
  create_user_group: { label: '그룹 생성', icon: '➕' },
  update_user_group: { label: '그룹 수정', icon: '✏️' },
  add_user_group_member: { label: '그룹 멤버 추가', icon: '👥' },
  remove_user_group_member: { label: '그룹 멤버 제거', icon: '👥' },
  // 드라이브
  list_drive_spaces: { label: '드라이브 공간 조회', icon: '🗂️' },
  list_drive_items: { label: '드라이브 항목 조회', icon: '🗂️' },
  list_drive_trash: { label: '드라이브 휴지통 조회', icon: '🗑️' },
  list_my_drive_files: { label: '내 최근·별표 파일 조회', icon: '⭐' }, // WP-1700
  search_drive: { label: '드라이브 검색', icon: '🔍' },
  search_drive_content: { label: '드라이브 내용 검색', icon: '🔍' },
  get_drive_file_summary: { label: '파일 요약 조회', icon: '📄' },
  create_drive_folder: { label: '폴더 생성', icon: '📁' },
  rename_drive_item: { label: '항목 이름변경', icon: '✏️' }, // WP-369: rename_drive_file·rename_drive_folder 통합
  copy_drive_item: { label: '드라이브 항목 복사', icon: '📑' },
  import_attachment_to_drive: { label: '첨부 가져오기', icon: '📥' },
  move_drive_item: { label: '항목 이동', icon: '📦' }, // WP-369: move_drive_file·move_drive_folder 통합
  restore_drive_item: { label: '휴지통에서 복원', icon: '♻️' },
  star_drive_item: { label: '드라이브 별표', icon: '⭐' }, // WP-1700: 별표 넣기·빼기
  create_drive_download_link: { label: '다운로드 링크', icon: '🔗' }, // WP-369
  create_drive_file: { label: '파일 올리기', icon: '📤' }, // WP-369: 내용으로 만들기 또는 업로드 링크
  // 첨부·파일 내용 읽기(WP-346, WP-369 에서 read_attachment → read_file)
  read_file: { label: '파일 읽기', icon: '📎' },
  // 알림
  list_notifications: { label: '알림 조회', icon: '🔔' },
  mark_notification_read: { label: '알림 읽음 처리', icon: '🔔' },
  mark_all_notifications_read: { label: '알림 모두 읽음', icon: '🔔' },
  archive_read_notifications: { label: '읽은 알림 보관', icon: '🔔' },
  // 홈 개요(WP-357)
  get_home_overview: { label: '홈 현황 조회', icon: '🏠' },
};

/**
 * MCP 프리픽스 제거 → 도구 이름. 런타임마다 도구 이름 형식이 다르다:
 * Claude SDK 는 `mcp__workplace__update_issue`, opencode 는 `workplace_update_issue`('<서버명>_<도구명>').
 */
export function stripMcpPrefix(name: string): string {
  const m = /^(?:mcp__[^_]+__|workplace_)(.+)$/.exec(name);
  return m ? m[1] : name;
}

/**
 * WP-55 메모리 도구 이름 — ai-agent 로컬 라우터 도구(memory-tools.ts·shared-memory-tool.ts 가 satisfies 로 이 목록에 묶고, 라우터 목록이 펼쳐 쓴다). 공유 도구는
 * 아니지만 표시 규칙(isDisplayableTool)·결과 허용 목록(isMemoryTool)과 같은 곳에 두어 이름이 한 곳에만 있게 한다.
 * WP-386: remember_shared_memory(팀 공간 공용 메모리 직접 요청) — 결과 줄로 보이는 저장 도구라 같은 목록이다.
 */
export const MEMORY_TOOL_NAMES = ['remember_memory', 'update_memory', 'forget_memory', 'remember_shared_memory'] as const;

const MEMORY_TOOLS: ReadonlySet<string> = new Set(MEMORY_TOOL_NAMES);

/**
 * 메모리 도구인지(WP-55). ai-agent 는 이 도구의 성공 결과만 `tool` SSE 의 memory 필드로 싣는다(허용 목록).
 */
export function isMemoryTool(toolName: string): boolean {
  return MEMORY_TOOLS.has(stripMcpPrefix(toolName));
}

/**
 * AI 채팅 도구 목록에 표시할 도구인지. 위젯(show_*)·제안(propose_* → 확인 카드와 중복)·내부 응답 배관
 * (respond_chat/submit_response)·메모리 도구(WP-55 — 결과 줄로 따로 보인다)는 숨긴다 — 숨김 도구에는 라벨을 두지 않는다.
 * API HomeChatService.isDisplayableTool 이 같은 규칙으로 영속 도구 단계를 거른다.
 */
export function isDisplayableTool(toolName: string): boolean {
  if (isMemoryTool(toolName)) return false;
  const n = stripMcpPrefix(toolName);
  if (n.startsWith('show_') || n.startsWith('propose_')) return false;
  return n !== 'respond_chat' && n !== 'submit_response';
}
