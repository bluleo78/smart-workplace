# @smart-workplace/mcp-tools-shared

workplace-mcp(사용자 PAT 원격 MCP)와 workplace-ai-agent(AI 비서 인-프로세스 MCP)가 **같이 쓰는 MCP 도구 정의**다.
스키마·설명·핸들러·REST 경로 매핑이 한 곳에만 있다.

### 이슈를 템플릿으로 저장 (WP-2356)

쓰기 도구 `create_issue_template({issueKey, name?, includeLabelsAndPriority?})`(`POST /projects/{key}/issue-templates`). 이슈 상세(raw)의 유형 id·본문과, 포함이면(기본) 우선순위·라벨 id 로 템플릿을 만든다. `name` 생략 시 이슈 제목 60자 자름, `isDefault` 는 항상 false(구성원은 기본 지정 불가, 유형의 첫 템플릿이면 서버가 기본으로 만든다).

- **결과**: `{id, name, typeName, isDefault, createdBy:{name,kind}|null}` — 숫자 사용자 id 없음.
- **거절**: 같은 유형 안 이름 중복 409, 비구성원 403 은 서버 오류 그대로 던진다.
- **힌트**: write, `destructive:false`·`idempotent:false`(같은 이름 재호출은 409). ai-agent 는 issue-agent 에 싣는다.

두 앱이 도구를 각자 정의하던 때는 같은 이름의 도구가 서로 다른 파라미터를 받았다(`get_event` 의 `id`/`eventId`, `search_wiki` 의 `query`/`q` 등). 이 드리프트를 없애려고 정의를 한 곳으로 모았다(#846).

## 구성

| 파일 | 내용 |
|---|---|
| `tool-client.ts` | 도메인별 구조적 클라이언트 인터페이스. 클라이언트는 raw 를 그대로 반환한다 |
| `rest-client.ts` | `createSharedToolClient(http)` — 위 인터페이스를 REST 경로로 구현한다. 각 앱은 인증 헤더가 붙은 axios 인스턴스만 넘긴다 |
| `*-tools.ts` | 도메인별 도구 정의(이슈·프로젝트·노트·캘린더·메일·구성원/연락처·메시징·드라이브·알림·결재(`approval-tools.ts`)·게시판(`board-tools.ts`)·첨부(`attachment-tools.ts`)) |
| `people-view.ts` | 사람 id → 출력의 username·name, 긴 본문 구간 읽기 — 결재·게시판 도구가 같이 쓴다 |
| `attachment-read.ts` | 첨부·파일 내용 읽기의 공통 계약 — 구간 범위(`readRangeShape`)·기본 길이·이미지 형식/크기 판정. 공유 `read_file` 과 ai-agent 전용 채팅 첨부 읽기 도구가 같이 쓴다 |
| `shared-tools.ts` | `buildSharedTools(client, opts)` — 공유 도구 전체 |
| `tool-apps.ts` | `TOOL_APPS`·`ToolApp`·`toolApps()` — 도구를 앱으로 묶는 분류(WP-350, 아래 "앱 분류")와 서버 `instructions` 에 쓰는 앱별 안내(`TOOL_APP_GUIDES`) |
| `tool-naming.ts` | `toolNameViolations(name, maxLength)` — 도구 이름 규칙 검사(상한은 공유 `SHARED_TOOL_NAME_MAX_LENGTH`·ai-agent 전용 `AGENT_TOOL_NAME_MAX_LENGTH`)(아래 "도구 명명 규칙"). 두 앱의 테스트가 쓴다 |
| `tool-definitions.ts` | `toolDefinition(tool)`·`wireInputSchema`·`toolDefinitionsSize`·`estimateTokens`·`nullAsOmitted` — 외부 MCP 가 tools/list 로 내보내는 도구 정의와 그 크기(아래 "도구 수와 정의 크기") |

LLM 에 보여줄 형태로 가공하는 일은 **도구 핸들러**가 맡는다. 식별자 이름 바꾸기나 숫자 id 제거가 여기에 해당한다. 클라이언트에 가공을 두면 앱마다 규칙이 달라진다.

## 앱에서 쓰는 법

- **workplace-mcp**: `buildSharedTools(createPatApiClient(...))` 에서 `kind: 'destructive'` 를 뺀 나머지를 노출한다. PAT 에는 스코프가 없고 확인 카드도 없어서다. tools/list 응답은 SDK 기본 변환이 아니라 `toolDefinition()` 출력이다(WP-340 웨이브 5, `server.ts`) — 호출·입력 검증은 그대로 `registerTool` 의 zod shape 가 한다.
- **workplace-ai-agent**: 프로필별로 `sharedTool('이름')` 을 골라 쓴다. 에이전트 전용 도구(`propose_*`, `show_*`, `submit_response`, `unassign_self`, chat, 위임)만 앱에서 직접 정의한다.
- 공유 도구와 **같은 이름의 도구를 앱에서 다시 정의하지 않는다.** 두 앱의 패리티 테스트가 이름과 `z.toJSONSchema(inputSchema)` 의 일치를 강제한다. ai-agent 에서 안내 문구만 덧붙일 때는 공유본을 펼치고 `description` 만 바꾼다(`list_issues` 가 그 예).
- `inputSchema` 는 반드시 최상위 `z.object(...)` 여야 한다. 서버 레이어가 `.shape` 를 꺼내 등록하기 때문이다. 공유 패키지 소스를 바꾸면 `pnpm --filter @smart-workplace/mcp-tools-shared build` 를 먼저 돌린다(앱은 `dist` 를 import 한다).

## 도구 등급(kind)

공유 도구는 `SharedTool` 이고 `kind` 가 필수다(#853). 빠뜨리면 타입 오류가 난다.

| kind | 기준 | 예 | workplace-mcp |
|---|---|---|---|
| `read` | 상태를 바꾸지 않는다 | `list_issues`, `get_mail` | 노출 |
| `write` | 바꾸지만 되돌릴 수 있다. 워크스페이스 안의 알림·메시지는 앱에서 직접 해도 생기는 정상 부작용이라 여기에 든다 | `update_issue`, `rsvp_event`, `open_dm` | 노출 |
| `destructive` | 되돌릴 수 없거나(영구 삭제) 워크스페이스 밖으로 나간다(메일 발송·외부 공개 링크) | (없음) | **비노출** |

`move_drive_item` 은 다른 공간 이동이 공유 링크를 되살릴 수 없게 끊는데도 `write` 다(WP-3319): 링크 폐기는 이동에 딸린 결과이고 항목 자체는 되옮길 수 있으며, WP-3307 기획안이 외부 MCP 에도 같은 규칙으로 바로 옮기고 끊긴 수를 답하기로 정했다 — 설명에 영구 폐기를 밝힌다.

"외부 공개 링크"는 누구나 오래 쓰는 **공유 링크**를 말한다. 드라이브 **전송 링크**(`create_drive_download_link`·`create_drive_file` 의 업로드 링크, WP-369)는 10분 안에 한 번만 쓰이고 발급자에 묶여 쓸 때 권한을 다시 확인하므로 `write` 다 — `read` 로 두면 읽기 전용을 자동 승인하는 클라이언트가 묻지 않고 로그인 없는 링크를 만든다.

`kind` 는 **노출 여부**만 정한다. MCP 클라이언트에 알리는 연산 성격(`destructiveHint`·`idempotentHint`·`openWorldHint`)은 `kind` 가 아니라 write·destructive 도구의 `hints`(`ToolHints`)에서 `toolAnnotations()` 가 만든다(WP-342, read 는 `readOnlyHint` 만). 기준은 `mcp-tool.ts` 의 `ToolHints` 주석이고, 도구별 전체 값은 `tool-annotations.test.ts` 가 고정한다. 그래서 `kind: 'write'` 여도 덮어쓰거나 지우는 도구는 `destructiveHint` 가 true 다.

등급과 노출 목록은 `shared-tools.test.ts` 와 workplace-mcp `tools/index.test.ts` 의 스냅샷이 고정한다.

## 앱 분류 (WP-350)

외부 MCP 클라이언트(Claude.ai·ChatGPT)는 연결한 서버의 도구 정의를 전부 싣는다. 그래서 연결할 때 앱을 고를 수 있도록 공유 도구마다 `app` 태그를 둔다. `SharedTool.app` 은 **필수**라 빠뜨리면 타입 오류가 나고, `tool-apps.test.ts` 가 값의 유효성·앱별 도구 존재·도구별 분류 스냅샷을 확인한다.

- 앱 이름은 URL·헤더에 쓰는 값이라 소문자 영문이다: `issue`·`project`·`wiki`·`drive`·`mail`·`messaging`·`calendar`·`board`·`approval`·`contacts`·`notify`·`member`·`help`. 새 앱은 `TOOL_APPS` 와 `TOOL_APP_GUIDES` 에 함께 추가한다.
- 분류는 파일이 아니라 **도구 단위**다. `list_issues` 는 `project-tools.ts` 에 있지만 `issue`, `list_contacts`·`get_external_contact` 는 `member-tools.ts` 에 있지만 `contacts` 다.
- **한 도구가 여러 앱에 속할 수 있다**(`app: ['issue', 'drive']`). 그 앱 중 하나만 골라도 도구가 보여야 그 앱 안에서 일이 끊기기 때문이다. 꼭 필요한 선행 조회만 겹치고, "있으면 편한" 수준으로는 퍼뜨리지 않는다.
  - `read_file`: 이슈·노트·메시지·메일·게시글 첨부와 드라이브 파일을 모두 읽는다(WP-358, 게시글은 WP-3450) → `issue`, `drive`, `wiki`, `mail`, `messaging`, `board`.
  - `upload_file`: 이슈·메시지·노트 쓰기 도구의 `fileIds` 에 넘길 파일을 먼저 올려 두는 공통 선행 단계다(WP-421, 옮기는 게시글의 첨부·본문 그림도 — WP-3447) → `issue`, `messaging`, `wiki`, `board`, `project`(WP-2228 — `validate_workflow`·`update_workflow` 의 `fileId` 경로, project 앱만 고른 연결에서도 보이게). 설명은 붙일 도구를 이름 대신 입력(`fileIds`)으로 가리킨다 — 이름을 적으면 아래 교차 참조 규칙에 걸리고 앱 도구를 나열하면 정의만 커진다.
  - `list_projects`·`get_project`: 이슈 작업의 출발점(projectKey·담당자·라벨·마일스톤 목록)이다 → `project`, `issue`.
  - `search_members`: username 을 받는 도구(일정 참석자·프로젝트/채널 멤버·DM·멘션·그룹 멤버)가 설명에서 이 도구로 확인하라고 한다 → `member`, `calendar`, `project`, `messaging`, `contacts`, `approval`(결재선·사용자 칸을 username 으로 받는 쓰기의 선행 조회 — 결재 도구 설명은 이 도구를 가리키지 않고 선행 조회라서만 싣는다, WP-3197), `board`(초안 저장의 reviewer 와 옮긴 글의 author 가 username, WP-3169·WP-3447). `mail`·`issue` 에는 싣지 않는다 — `create_issue`(`_from_mail`)의 assignees 는 선택 입력이고("me" 가능) 안내가 `get_project` 의 members 를 가리키며, 어느 설명도 `search_members` 를 가리키지 않는다.
  - 재발 방지: `tool-apps.test.ts` 가 도구 설명·입력 필드 설명에 나온 다른 공유 도구가 같은 앱 범위에도 있는지 대조한다. 대비·대안 언급처럼 선행 조회가 아닌 경우만 그 테스트의 `CROSS_REF_ALLOWED` 에 이유와 함께 올린다.

| 앱 | 도구 |
|---|---|
| `issue` | `list_issues` `get_issue_detail` `create_issue` `update_issue` `add_comment` `update_comment` `link_issues` `react` `add_issue_relation` `remove_issue_relation` `watch_issue` `report_agent_work` `update_review_notes` `get_issue_chat` `claim_issue` `create_issue_template` `add_issue_chat` `get_issue_workflow` `start_issue_workflow` `move_issue_workflow` `reassign_issue_workflow` `list_my_workflow_turns` `recover_issue_workflow` `export_issues` + 겹침: `list_projects` `get_project` `read_file` `upload_file` (28개 — 앱당 상한 28, WP-2444 가 update_review_notes 로 올림) |
| `project` | `list_projects` `get_project` `create_project` `update_project` `add_project_member` `create_project_meta` `update_project_meta` `get_workflow` `validate_workflow` `update_workflow` + 겹침: `search_members` |
| `wiki` | `list_wiki_spaces` `list_wiki_pages` `search_wiki` `get_wiki_page` `list_wiki_backlinks` `create_wiki_page` `update_wiki_page` `move_wiki_page` `restore_wiki_revision` `list_my_wiki_pages` + 겹침: `read_file` `upload_file` |
| `drive` | `list_drive_spaces` `list_drive_items` `search_drive` `get_drive_file_summary` `search_drive_content` `list_drive_trash` `restore_drive_item` `create_drive_folder` `rename_drive_item` `move_drive_item` `copy_drive_item` `import_attachment_to_drive` `create_drive_download_link` `create_drive_file` `list_my_drive_files` `star_drive_item` + 겹침: `read_file` (17개 — 앱당 상한 19, WP-1700) |
| `messaging` | `list_channels` `list_channel_messages` `list_thread_replies` `add_channel_message` `create_channel` `open_dm` `hide_dm` `leave_channel` `join_channel` `update_channel_message` `mark_channel_read` `add_channel_member` + 겹침: `search_members` `read_file` `upload_file` `react` (16개 — 앱당 상한 19) |
| `mail` | `list_mail_accounts` `list_mail` `get_mail` `get_mail_conversation` `get_mail_summary` `draft_mail_reply` `draft_issue_from_mail` `create_issue_from_mail` `mark_mail_read` `flag_mail` `list_mail_todos` `accept_mail_todo` `complete_mail_todo` `dismiss_mail_todo` `restore_mail` `update_mail_category` `sync_mail` + 겹침: `read_file` |
| `calendar` | `list_events` `get_free_busy` `get_event` `rsvp_event` `create_event` `update_event` `link_event_note` `unlink_event_note` + 겹침: `search_members` |
| `board` | `list_boards` `list_board_posts` `get_board_post` `list_must_read_posts` `create_board_post_draft` `import_board_post` + 겹침: `search_members` `read_file` `upload_file`(WP-3169 — 새 글의 게시(초안 게시)·「확인」·조회수는 도구로 두지 않는다. 바로 게시하는 것은 테넌트 관리자의 토큰으로 다른 게시판의 글을 옮기는 `import_board_post` 뿐이고 AI Chat 에는 싣지 않는다, WP-3447. `read_file` 은 WP-3450 게시글 첨부) |
| `approval` | `list_approval_forms` `list_approvals` `get_approval` `create_approval_draft` `update_approval_draft` `submit_approval` `withdraw_approval` + 겹침: `search_members`(WP-3197 — 승인·반려는 도구로 두지 않는다. AI Chat 에는 싣지 않는다) |
| `contacts` | `list_contacts` `get_external_contact` `get_contact_facets` `add_contact_favorite` `remove_contact_favorite` `list_user_groups` `get_user_group` `create_user_group` `update_user_group` `add_user_group_member` `remove_user_group_member` `create_external_contact` `update_external_contact` + 겹침: `search_members` |
| `notify` | `list_notifications` `mark_notification_read` `mark_all_notifications_read` `archive_read_notifications` `get_home_overview` |
| `member` | `search_members` `get_member` `get_member_contact` `get_agent_availability` |
| `help` | `manual`(WP-1510 — 제품 매뉴얼 검색·절 읽기, 읽기 전용) |

workplace-mcp 는 이 태그로 `/mcp/x/{apps}`·`X-MCP-Toolsets` 연결을 걸러낸다(`apps/workplace-mcp/CLAUDE.md` "연결 범위"). 앱 선택은 노출 기준(`kind`)과 별개다 — destructive 는 어느 연결에서도 노출하지 않는다. AI Chat(ai-agent)은 `app` 을 쓰지 않는다.

## 목록 도구의 페이지 출력 (WP-352)

서버가 페이지를 지원하는 목록 도구는 잘렸다는 사실과 이어 읽을 값을 출력에 싣는다. 페이지를 버리고 첫 페이지만 주면 LLM 이 일부를 전부로 오해해 집계·요약한다. 출력은 `{ items, ... }` 객체이고 **다음 페이지가 없으면 `hasMore`·다음 값 키를 생략한다**(null·false 를 싣지 않는다 — 빠진 키 = 끝). 헬퍼는 `compact.ts` 의 `cursorPageView`·`numberedPageView` 다.

| 도구 | 입력 | 출력 | 서버 근거 |
|---|---|---|---|
| `list_issues` | `cursor`, `size`(기본 30·최대 100) | `{ items, hasMore?, nextCursor? }` | `IssueSearchResponse`(`MeIssuesController`) |
| `list_channel_messages` | `cursor`, `limit`(기본 50·최대 100) | `{ items, hasMore?, nextCursor? }` | `MessagePage`(`MessageController`) |
| `list_projects` | `page`, `size` | `{ items, total, hasMore?, nextPage? }` | `PageResponse`(`ProjectController`) |
| `search_members` | `page`, `size` | `{ items, total, hasMore?, nextPage? }` | `PageResponse`(`MemberController`) |
| `list_notifications` | `cursor?`, `offset`, `limit` | `{ unreadCount, items, hasMore?, nextCursor? }` | 평면 목록 + keyset 커서(WP-2390, `<목록 표지 i·a>|<시각>|<id>|<다음 offset>`) — 커서를 못 만들 때만 `nextOffset` 폴백(`NotificationController`) |
| `list_contacts` | `cursor`, `limit` | `{ items, hasMore?, nextCursor? }` | `ContactPage`(`ContactController`) — 서버는 `nextCursor` 만 주므로 도구가 `hasMore:true` 를 함께 싣는다 |

- 서버 `PageResponse` 에는 `last` 가 없어 다음 페이지 여부를 `page + 1 < totalPages` 로 계산한다.
- `list_issues`(서버가 `size` 건을 채우면 `hasMore` — 마지막 페이지가 정확히 `size` 건이면 빈 다음 페이지가 올 수 있다)와 `list_notifications`(총 개수를 안 줘 한 페이지가 꽉 차면 `hasMore`)만 `hasMore` 가 true 여도 다음 페이지가 비어 있을 수 있다. 설명이 이를 안내한다. `list_channel_messages`(서버가 limit+1 로 조회)와 번호 페이지 도구(`totalPages` 로 계산)는 정확하다.
- `list_notifications` 의 `nextCursor` 는 서버 목록 기준 위치다. `unreadOnly` 에서는 마지막으로 담은 행 바로 뒤를 가리키고, 서버 쪽마다 마지막 행으로 커서를 갱신해 읽는다. `cursor` 입력이 있으면 `offset` 입력은 무시한다. 커서의 목록 표지(`i` 인박스·`a` 보관함)가 `archived` 입력과 다르거나 시각 자리가 날짜가 아니면 도구가 거절한다.
- 서버에 페이지가 없는 목록은 위 표 대상이 아니다. 아래 표처럼 도구가 limit 으로 자르고 이어 읽을 수 있으면 `hasMore`+`nextOffset`(`list_drive_items`·`list_channels`), 이어 읽을 수 없고 검색어를 좁혀야 하면 `truncated` 로 알린다. `truncated` 는 **잘렸을 때만 `truncated:true` 를 싣고 아니면 생략**한다(`list_thread_replies` 포함. 헬퍼 `truncatedView`).
- 설명에는 "`hasMore` 가 있으면 `nextCursor` 로 이어 조회하거나, 이어 조회하지 않고 답한다면 일부만 담겼다고 밝히라"를 적는다(영어 문형은 아래 "도구 설명 쓰는 법"). AI Chat 의 subagent `agent.md` 와 라우터 프롬프트에도 같은 안내가 있다.

### 서버 페이지가 없는 목록 (WP-352)

| 도구 | 입력 | 출력 | 방식 · 근거 |
|---|---|---|---|
| `list_drive_items` | `limit`(기본 200·최대 500), `offset` | `{ folders, files, hasMore?, nextOffset? }` | **서버 페이지 추가** — `DriveFolderController` `/spaces/{id}/items` 에 선택 `limit`·`offset`(폴더 먼저·파일 다음 합본 순서, SQL 에서 자름). 파라미터가 없으면 전체(웹 브라우즈 그대로). 폴더 하나에 수천 항목이 있을 수 있고 파일 행마다 저장소 존재 확인이 있다. 도구는 `limit+1` 로 다음 페이지를 확인한다 |
| `list_wiki_pages` | `parentId?` | `{ items(트리), total, truncated? }` | 도구 상한 500노드(너비 우선). 평면 목록을 잘라 트리를 만들면 고아가 최상위로 올라 계층이 거짓이 되므로 서버 페이지는 두지 않았다. 잘린 노드의 `hiddenChildren` + `parentId` 로 하위를 펼친다 |
| `list_channels` | `q?`, `limit`(기본 100·최대 200), `offset` | `{ items, total, hasMore?, nextOffset? }` | 도구 상한(서버 페이지는 없지만 이어 읽을 수 있어 `list_drive_items` 와 같은 `hasMore`+`nextOffset`(`list_notifications` 는 `nextCursor`)). 내 채널 수라 유계이고 웹 사이드바(`useMyChannels`)가 전체를 쓰므로 서버는 그대로. 이름순 offset 으로 이어 읽는다. `q`(WP-355, 옛 `discover_channels`)를 주면 공개 채널을 이름 부분일치로 찾아(가입 여부 무관, 항목마다 `member`) 같은 `{items,total,hasMore?,nextOffset?}` 로 같은 limit·offset 으로 자른다 — 서버 discover 도 배열 전체를 주기 때문이다 |
| `search_drive` | `limit`(기본 50·최대 200, 폴더·파일 각각) | `{ folders, files, truncated? }` | 서버가 각각 200건에서 조용히 자른다(`searchByName` `.limit(200)`) — 도구 limit 을 넘거나 서버 상한 200 에 닿으면 `truncated` |
| `search_wiki` | `spaceId`(WP-357, 한 스페이스만) | `{ items, truncated? }` | 서버가 최근 수정순 50건에서 조용히 자른다(`WikiPageService.search`) — 50건에 닿으면 `truncated` |
| `list_my_wiki_pages` | `view`(`recent`\|`starred`), `cursor?`(앞 응답의 `nextCursor`). null = 생략 | `{items, hasMore?, nextCursor?}`(`cursorPageView`). 행: `pageId`·`title`·`space`(서버 `spaceName`)·`path?`(조상 제목을 ` › ` 로 이음, 조상이 없으면 생략)·`url`(서버 값 그대로). recent 는 `lastAction`(OPEN\|EDIT)·`lastAt`, starred 는 `starredAt` 을 더한다. `spaceId` 는 내지 않는다 | `GET /wiki/recent?cursor` · `GET /wiki/starred?cursor`(서버 기본 50 — 서버는 limit 1~50 을 받지만 화면처럼 보내지 않는다). 읽기만 — `/wiki/pages/{id}/open` 은 부르지 않아 비서 읽기가 사람 최근 목록에 섞이지 않는다 |

서버가 상한을 조용히 거는 검색은 "상한에 닿음 = 잘렸을 수 있음" 으로 본다(정확히 상한만큼이 전부일 수도 있다). 이어 조회할 수단이 없어 검색어를 좁히라고 안내한다. 서버 상한을 바꾸면 도구 상수(`SEARCH_SERVER_CAP`)도 맞춘다.


### 드라이브 보강 (WP-354)

앱당 15개 상한에 닿았으므로(drive 15개) 새 도구는 쓰기 셋뿐이고 나머지는 기존 도구의 옵션·응답으로 처리했다.

| 기능 | 처리 | 근거 |
|---|---|---|
| 파일 이름 변경 | `rename_drive_file`(`PATCH /drive/files/{id}`, WP-335 의 UI 와 같은 API). `hints` 는 `rename_drive_folder` 와 같다(덮어씀·멱등). WP-369 에서 폴더 이름변경과 함께 `rename_drive_item` 으로 합쳤다 | 같은 폴더에 같은 이름의 활성 파일이 있으면 서버가 409 |
| 파일·폴더 복사 | `copy_drive_item`(`driveFileId` 또는 `folderId` 중 하나, `restore_drive_item` 과 같은 이유). 새 항목을 만들고 같은 이름이 있으면 409 라 비멱등이다 | 이름을 그대로 둔다 — 같은 폴더로 복사하면 항상 충돌이라 다른 폴더를 지정해야 한다. 다른 스페이스로의 복사·이동(`move_drive_item`)은 `targetSpaceId`(WP-3319, 양쪽 EDITOR)를 주며, 이동은 끊긴 공유 링크 수를 돌려준다. 이미 그 공간에 있던 항목이면 `alreadyInSpace` 결과로 답한다(이번 호출은 끊은 링크가 없고, 앞선 호출이 끊은 수는 알 수 없다) |
| 이슈·채팅 첨부를 드라이브로 | `import_attachment_to_drive`(`POST /drive/spaces/{id}[/folders/{folderId}]/import-attachment`). `attachmentId` 는 `get_issue_detail` 의 `attachments[].attachmentId` 또는 `list_channel_messages` 의 `attachments[].fileId`(둘 다 core file id) | 같은 바이트를 공유해 쿼터를 쓰지 않는다. 서버는 대상 폴더가 같은 스페이스인지와 같은 이름이 없는지 확인한다(409) |
| 버전 목록·백링크 | 별도 도구 없이 `get_drive_file_summary` 의 `includeVersions`·`includeBacklinks` 옵션 | 옵션이 꺼져 있으면 추가 요청이 없다. 버전 뷰는 업로더 숫자 ID(`uploadedBy`)와 blob 의 core `fileId` 를, 백링크 뷰는 내부 `sourceId` 를 뺀다 |
| 롤백 | 도구로 두지 않는다 | 새 버전을 만드는 변경이라 확인 카드 대상이다(AI Chat 에서도 미지원 안내) |
| 폴더 경로 | 두지 않는다 | `/folders/{id}/path` 는 폴더 하나의 breadcrumb 이다. 목록·검색 응답에 넣으면 행마다 요청이 필요하고(검색은 최대 400행), 목록은 모델이 이미 그 폴더 id 를 알고 있다. 휴지통은 서버가 `originalPath` 를 준다 |

이슈 첨부와 채팅 첨부 두 갈래 중 한쪽 출처만 있어도 쓸 수 있어, `import_attachment_to_drive` 설명이 가리키는 `get_issue_detail`·`list_channel_messages` 는 `tool-apps.test.ts` 의 `CROSS_REF_ALLOWED` 에 이유와 함께 올렸다(`read_file` 과 같은 구조). 도구는 drive 에만 태그했다.

### 메시징 보강 (WP-355)

앱당 15개 상한에 닿았으므로(messaging 15개) 새 도구는 쓰기 다섯뿐이고(상한을 위해 `discover_channels` 는 `list_channels` 의 `q` 로 접었다 — 옛 이름은 웹 `LEGACY_TOOL_LABELS` 에 남겼다) 나머지는 기존 도구의 옵션이나 후속 홈 도구로 처리한다.

| 기능 | 처리 | 근거 |
|---|---|---|
| 채널 참여 | `join_channel`(`POST /channels/{id}/join`). 멱등 | 공개 채널만(비공개·DM 은 403). 이미 멤버면 `ON CONFLICT DO NOTHING` 이라 그대로. 참여 시점의 최신 메시지로 읽음 위치를 잡아 이전 메시지는 안 읽음이 아니다. `list_channels`(q 로 탐색)·`leave_channel` 설명이 이 도구를 가리킨다 |
| 리액션 | `add_reaction`·`remove_reaction`(`POST`·`DELETE /messages/{id}/reactions`). 둘 다 멱등, 제거만 destructive. WP-421 에서 `react_to_message`(`reacted`)로 합쳤고, WP-812 에서 이슈 코멘트 반응까지 받는 `react` 로 바꿨다 | 이모지는 1~32자 문자열이고 웹 선택기는 유니코드 문자를 보낸다. 제거는 읽기 출력 `reactions` 의 키와 같은 문자열이어야 한다. 이미 있는 추가·없는 제거는 서버가 이벤트 없이 무시한다. 채널 멤버만. 누가 눌렀는지는 서버도 주지 않는다 |
| 내 메시지 수정 | `update_channel_message`(`PATCH /messages/{id}`, destructive·멱등) | 작성자만(403), 시간 제한 없음, 답글도 가능, 본문 1~4000자. 본문을 덮어쓰고 `editedAt` 이 찍힌다. 서버가 수정 때 `<@id>` 토큰을 다시 해석하므로 핸들러가 `@username` 을 토큰으로 바꿔 보낸다(`linkMentions`, 작성과 같음 — 빼먹으면 멘션이 조용히 사라진다). 수정은 SSE 만 내보내고 알림은 없다. 응답은 읽기와 같은 `toMessageView`. 메시지 id 는 읽기 출력의 `id` 다(입력 이름 `messageId` 와 어긋나지만 `list_thread_replies` 가 이미 그렇게 쓰므로 바꾸지 않았다) |
| 채널 읽음 처리 | `mark_channel_read`(`POST /channels/{id}/read`, destructive·멱등) | 서버는 `uptoMessageId` 를 요구한다 — 핸들러가 가장 최근 최상위 메시지(`limit:1`)의 id 를 쓴다. 채널 `unreadCount` 도 최상위 메시지만 세므로 일치한다. 읽음 위치는 `GREATEST` 라 되돌아가지 않는다. 스레드 답글의 읽음(`hasUnreadThreads`)은 별도 상태(`/messages/{id}/thread/read`)라 건드리지 않는다. 메시지가 없는 채널은 서버를 부르지 않고 성공 |
| 채널 멤버 목록 | 별도 도구 없이 `search_members` 의 `channelId` 옵션 | 서버 `/members` 에는 채널 필터가 없다. `/channels/{id}/members`(채널 멤버만, 페이지·검색 없는 전체)를 읽고 `search`(이름·username 부분일치)·`kind`(기본 HUMAN)·`page` 를 도구가 적용해 같은 `{items,total,hasMore?,nextPage?}` 로 낸다. 항목은 `{username,name,kind,role}`. 이 응답에는 username 이 없었으므로 **서버 `ChannelMemberResponse` 에 `username` 을 더했다**(숫자 userId·가입 시각은 내보내지 않는다). 활성 여부가 없어 `includeInactive` 는 적용하지 않는다 |
| 캐치업 요약 | 두지 않는다 | `GET /channels/{id}/catchup?since=` 는 서버가 AI 요약(최대 60초)을 돌리는 호출이다. `since` 는 읽음 워터마크(`lastReadMessageId`)인데 채널 뷰가 내보내지 않는다. 모델은 `unreadCount` 만큼 `list_channel_messages` 로 읽어 직접 요약할 수 있다 |
| 스레드 인박스·메시징 요약 | 홈 개요 도구(WP-357)로 넘긴다 | `GET /threads/inbox`(`{items:[{rootMessage,channelName,lastReplyAt}],nextCursor,hasMore}`)는 채널을 가로지르는 목록이라 읽기 출력에서 `channelId` 를 빼는 `toMessageView` 를 그대로 쓸 수 없다. `GET /me/messaging-summary` 는 홈 요약이다. 둘 다 메시징 앱 슬롯을 쓰지 않는다 |
| 메시지 삭제 | 도구로 두지 않는다 | 되돌릴 수 없다(soft delete 이고 복원 API 없음). AI Chat 에도 확인 카드가 아직 없어 "지원하지 않는다"고 안내한다 |

채널에서 멘션된 에이전트(ai-agent `messaging` 프로필, 에이전트 신원)에는 리액션·수정·읽음 처리를 싣지 않았다 — 에이전트가 자기 이름으로 리액션하거나 자기 글을 고치는 것은 제품 판단이 필요해 후속으로 남겼다. 추가하려면 프로필 목록에 `sharedTool(...)` 만 더하면 된다. 새 도구는 messaging-agent(사용자 신원)에만 있다.

### 이슈·프로젝트 보강 (WP-356)

새 도구는 라벨·마일스톤·사이클 생성·수정 둘뿐이고(project 앱, 6→8개) 나머지는 기존 도구의 파라미터·응답으로 처리했다.

| 기능 | 처리 | 근거 |
|---|---|---|
| 생성 때 이슈 템플릿(WP-2312) | `create_issue` 의 `template`(유형별 이름, `get_project` 의 `issueTemplates`: 유형 이름 → `[{name, isDefault?}]`) | **새 도구 없이** 기존 도구에 싣는다(이슈 앱 개수 상한). 본문·라벨·우선순위는 호출자가 주지 않은 것만 템플릿 값으로 채운다(`labels: []` 도 준 값). `type` 없이 `template` 만 주거나 없는 이름이면 만들기 전에 거절하고, 없는 이름은 그 유형의 사용 가능한 이름을 담는다. `type` 만 주면 템플릿을 쓰지 않는다 |
| 생성 때 라벨·마일스톤·사이클 | `create_issue` 의 `labels`·`milestone`·`cycles`(이름, `get_project`) | **서버 `CreateIssueRequest` 에 `labelIds`·`milestoneId`·`cycleIds` 를 더했다** — 생성 후 PUT 을 따로 부르면 중간 실패 시 라벨 없는 이슈만 남는다. 검증은 `planCreate` 라 확인 카드 사전검증도 같이 막는다. OPEN 프로젝트 비멤버는 수정 경로처럼 지정할 수 없다(403). 사이클은 집합 교체와 같이 완료 사이클도 허용한다 |
| 목록 필터 | `list_issues` 의 `milestone`(이름 CSV)·`parent`(이슈 키)·`field`(`"이름=값"`)·`watching` | 서버는 마일스톤을 id 로만 받고 숫자가 아닌 토큰을 조용히 버려 이름은 도구가 해석한다. `parent` 는 서버가 프로젝트 안의 번호라 키의 프로젝트로 범위를 고정한다(없으면 모든 프로젝트의 같은 번호). 커스텀 필드는 서버가 jsonb 를 텍스트로 캐스트해 같음을 비교하므로 값을 JSON 으로 직렬화한다(문자열은 따옴표 포함, `IssueSearchServiceFieldFilterTest`). 복수 선택은 배열 전체가 같아야 맞아 거부한다. `parent`·`watching` 은 담당자와 무관한 질문이라 기본 `assignee=me` 를 붙이지 않는다 |
| 워치 중인 이슈 | `list_issues` 의 `watching:true` | `GET /me/watched-issues` 는 다른 필터를 못 받고 응답에 담당자·유형이 없다 — **서버 이슈 검색에 `watching=true` 필터를 더해** 같은 응답·커서·필터 조합으로 쓴다 |
| 정렬 | 두지 않는다 | 검색이 `(updated_at, id)` 키셋 커서라 정렬을 바꾸려면 커서 형식부터 바꿔야 한다 |
| 본문 부분 고치기 | `update_issue` 의 `bodyEdits`(WP-3059) | 노트 `update_wiki_page` 의 `edits` 와 같은 항목 모양(찾아 바꾸기 `{oldText,newText}`·섹션 교체 `{section,content}`)·같은 상한(`WIKI_EDITS_MAX`)·같은 적용기라 긴 본문을 다시 보내지 않는다. `get_issue_detail` 의 `version` 이 필수이고(노트와 달리 다르면 저장하지 않고 거절), `body` 와 함께 못 준다. 거절·적용 실패는 드라이브 링크를 포함한 어떤 쓰기보다 먼저 던진다. 결과에 `changedLines`(바뀐 줄 수) |
| 커스텀 필드 값·드라이브 링크 | `update_issue` 의 `fields`(이름 → 값, null=비우기)·`driveFileId` | `PUT .../fields` 는 준 필드만 바꾼다. 이름·모양·선택지는 쓰기 전에 확인한다(`{ok, results}` 계약 — 실패는 아무것도 쓰기 전). 드라이브 링크는 이미 있으면 서버가 무시하고, 드라이브 스페이스 VIEWER 이상이 필요하다. 결과 키는 `fields`·`driveLink` |
| 상세의 이니셔티브 요약 | `get_issue_detail` 의 `initiative {epicCount, hiddenEpicCount?, progress{total,done}, openCount, startDate?, dueDate?, epics[{key,title,status,startDate?,dueDate?,progress,openCount}], epicsOmitted?}`(WP-2512) | 이니셔티브 유형 이슈에만 싣는다(다른 유형은 생략). 요약 호출이 실패하면 `initiative` 대신 `initiativeUnavailable: true`. `hiddenEpicCount` 는 호출자가 볼 수 없는 에픽 수 — 목록에는 없지만 전체 `progress`·`openCount`·`startDate`/`dueDate` 에는 그 에픽이 들어간다. `epics` 는 서버 순서(생성 오래된 순) 앞 50개까지(`INITIATIVE_EPIC_LIMIT`), 넘으면 `epicsOmitted` 로 나머지 수(다른 프로젝트 에픽은 `list_issues(parent)` 로도 읽지 못한다 — 부모와 같은 프로젝트만 받는다) |
| 상세의 워처·드라이브 링크 | `get_issue_detail` 의 `watchers {username,name}`·`driveLinks {driveFileId,name,spaceName,availability?}` | 워처의 숫자 userId, 링크의 `createdById`·core `fileId`(이슈 첨부 `attachmentId` 와 헷갈린다)는 뺀다. `availability` 는 휴지통·삭제일 때만 싣는다 |
| 프로젝트 메타 정보 | `get_project` 의 `milestones {name,dueDate}`·`cycles {name,status,startDate,endDate}`·`fields {name,type,options}` | 숫자 id·목표·위치는 뺀다 |
| 원본 프로젝트 설정 복사(WP-2975) | `create_project` 의 `sourceProjectKey`·`copyItems`(`STATUSES`·`ISSUE_TYPES`·`LABELS`·`COMPONENTS`·`FIELDS`·`TEMPLATES`·`MEMBERS`·`WORKFLOWS`) | `sourceProjectKey` → 서버 본문 `sourceKey`(`toCreateProjectBody`), `copyItems` 는 그대로. 둘 다 주지 않으면 본문에 키 자체가 없어 지금과 같다. `copyItems` 를 빼면 서버가 8가지 모두 복사한다(이슈·사이클·마일스톤·버전은 복사 안 함, 워크플로우는 꺼진 채). 원본의 멤버 또는 ADMIN 만 되고 아니면 403·없으면 404. 확인 카드(`propose_create_project`)도 같은 입력·변환을 쓴다 — 카드 params 는 서버가 엄격 역직렬화하므로 enum 철자는 Java `ProjectCopyItem` 과 같아야 한다 |
| 라벨·마일스톤·사이클·버전 생성·수정 | `create_project_meta`·`update_project_meta`(`kind`) | 버전(WP-1005)은 서버 PATCH 가 부분 수정이라 준 필드만 보내고, `status` RELEASED/UNRELEASED 는 출시·출시 취소 엔드포인트를 따로 부른다(이미 그 상태면 호출 안 함). `status` 는 두 도구 정의 크기를 아끼려 enum 대신 문자열이고 kind 별 값은 핸들러가 거른다. 판별 유니온 대신 평평한 선택 필드(최상위 `z.object`, 정의 크기). kind 에 없는 필드는 쓰기 전에 거부한다. 서버 PATCH 는 본문 전체로 덮어써서(빠진 설명·기간은 비워진다) **수정은 지금 값을 읽어 준 필드만 바꾼 전체 본문을 보낸다**. 비우기는 `""`(null 갈래를 두면 필드마다 정의가 커진다). 라벨 색은 enum 대신 문자열로 받고 핸들러가 허용 12색을 담아 거부한다(정의 ~80토큰 절약). 권한: 라벨 만들기는 프로젝트 멤버(+`label:manage`, 수정은 OWNER 또는 만든 사람), 마일스톤·사이클은 프로젝트 OWNER·테넌트 ADMIN 만(+`project:manage` — AGENT 기본 역할에는 없다, WP-1008), 버전은 거기에 `version:manage` 를 받은 프로젝트 멤버도 된다(WP-2264). 삭제는 도구로 두지 않는다(AI Chat 에도 확인 카드가 없어 미지원 안내) |
| 메일로 이슈 만들 때 유형·라벨 | `create_issue_from_mail` 의 `type`·`labels` | **서버 `PromoteToIssueRequest` 에 `typeId`·`labelIds` 를 더해** 같은 생성 경로(`IssueService.create`)로 넘긴다 |

AI Chat 에는 라벨·마일스톤·사이클 생성·수정 확인 카드가 없어 `CARD_ONLY_SHARED_TOOLS` 에 넣지 않고 project-agent(사용자 신원)에 직접 실행 도구로 실었다. issue-agent 는 이슈에 붙이기만 한다(없는 이름이면 만들지 않고 알린다).

### 노트·메일·캘린더·홈 보강 (WP-357)

새 도구는 둘(`restore_wiki_revision`·`get_home_overview`)이고 나머지는 기존 도구의 옵션·파라미터·필드다. 정의 크기는 +401 토큰(14,541 → 14,942)이라 `list_wiki_pages`·`update_wiki_page`·`update_event`·`get_event`·`create_issue_from_mail` 등 기존 설명을 압축해 맞췄다.

| 기능 | 처리 | 근거 |
|---|---|---|
| 노트 요약 | `get_wiki_page` 의 `includeSummary` — `summary`(요약이 있을 때)·`summaryStatus`(READY 가 아닐 때: STALE·MISSING·TOO_SHORT·UNAVAILABLE) | `GET /wiki/pages/{id}/summary` 는 저장된 값과 상태만 계산한다 — **AI 를 부르지 않는다**(생성은 `POST` 라 도구가 쓰지 않는다). 그래서 요약이 아직 없는 노트(MISSING)는 만들어 주지 못하고 알리기만 한다. 요약은 공용 비서가 만든다 |
| 판 기록 | `get_wiki_page` 의 `includeRevisions` — `revisions[{version, editedAt, reason?, editors[이름], aiActor?}]` 최신 30건, 넘치면 `revisionsOmitted` | 서버 `WikiRevisionListResponse` 는 최대 200건이고 `Person{id,name}` 의 숫자 사용자 ID 를 싣는다 — 이름만 남긴다. 현재 판(`current`)은 페이지의 `version` 과 같아 싣지 않는다. 판 제목(복원은 제목을 건드리지 않는다)·스냅샷 적재 시각도 뺀다 |
| 판 복원 | `restore_wiki_revision(pageId, version)` — `POST /wiki/pages/{id}/revisions/{version}/restore`. `kind: write`, `destructive: true`, 멱등 아님 | 본문을 그 판으로 덮어쓰지만(제목 유지) 복원 직전 본문이 `RESTORE` 사유의 판으로 남아 되돌릴 수 있다 → 쓰기(노출). EDITOR 이상, 본문이 빈 판은 400. 동기화 서버 경로는 호출마다 판이 남을 수 있어 멱등으로 보지 않는다. AI Chat 에는 복원 확인 카드가 없어 wiki-agent 에 직접 실행 도구로 실었다 |
| 노트 검색 범위 | `search_wiki` 의 `spaceId` | `WikiSearchController` 가 이미 받던 파라미터 |
| 메일 필터 | `list_mail` 의 `category`(업무·개인·알림·프로모션·뉴스레터)·`needsReply` | 서버는 분류 값을 검증하지 않아 오타가 조용히 빈 목록이 된다 — enum 으로 막는다. `업무` 는 미분류·미적재 메일을 포함한다(서버 `workViewCondition`) |
| 안 읽음 표시 | `mark_mail_read` 의 `read:false`(`POST /mail/messages/{id}/unread`) | 짝 도구 대신 파라미터. 읽음과 같이 원본 메일 서버로 역동기화되므로 `hints` 는 그대로(destructive·멱등·openWorld). AI 가 회신 필요로 본 메일을 안 읽음으로 되돌리면 회신 필요 목록에 다시 든다 |
| 메일에 연결된 이슈 | `get_mail` 의 `issueKey` | 기존 `getMailLinkedIssue` 를 병렬로 부른다. 부가 정보라 조회 실패가 메일 읽기를 막지 않는다(키 생략) |
| 내 메일 분류 바꾸기(WP-1341) | `update_mail_category(messageId, category)` — `PUT /mail/messages/{id}/category`. `category: null` 은 직접 정한 분류를 지워 AI 분류로 되돌린다(정의에 null 갈래를 그대로 둔다 — `nullAsOmitted` 아님, 생략 불가). 결과는 `{aiCategory, categoryByMe}`(서버 `learnable` 은 웹 전용이라 뺀다). `kind: write`, destructive 아님·멱등·openWorld 아님 | 내 사본만 바뀌어 같은 메일을 받은 동료 분류는 그대로다. 명명 규칙상 `set_` 이 금지라 계획의 `set_mail_category` 대신 `update_` 를 쓴다. 넣으면서 늘어난 정의 크기(+141)는 기존 설명·인자 설명 압축으로 맞췄다(17,301 → 17,298, 상한 17,300 그대로) |
| 캘린더 목록 | **두지 않는다** | `GET /calendars` 의 id 를 받는 도구가 없다 — `create_event` 는 기본 캘린더에만 만들고(`calendarId` 없음), `update_event` 는 소속을 유지하며, `list_events` 에 캘린더 필터가 없다. 일정 뷰는 `calendarName` 으로 소속을 이미 알려 준다. id 없는 목록은 "어떤 캘린더가 있나" 에만 답해 정의 크기(~100토큰)만큼의 가치가 없다고 보았다. 캘린더를 고르는 입력이 생기면 그때 `list_calendars` 를 둔다 |
| 홈 개요 | `get_home_overview(sections?, cursor?)` — **notify 앱**(새 앱 이름을 만들지 않고, 15/15 인 messaging 에 싣지 않는다) | 아래 표 |

#### `get_home_overview` 섹션

모든 엔드포인트가 읽기 전용이고 **AI 를 새로 호출하지 않는다**(저장된 우선순위 배치·집계·키셋 목록). 기본 섹션을 크기가 작고 상한이 있는 셋으로 둔 것은 AI 비용이 아니라 출력 크기 때문이다. 한 섹션이 실패해도(예: 한 엔드포인트만 403) 나머지는 돌려주고 그 섹션에 `{error}` 를 둔다. 모두 실패하면 오류로 던진다.

| 섹션(기본 ●) | 서버 | 출력 |
|---|---|---|
| `priority` ● | `GET /me/priority-items` | `{items, truncated?}` 위쪽 20건. `{type, title, reason, issueKey?, notificationId?, messageId?, channelId?}` — 서버 `sourceId` 는 종류마다 뜻이 달라(ISSUE_DUE=이슈 내부 id, MENTION=알림 id, MAIL_NEEDS_REPLY=메일 id, MESSAGE_ATTENTION=채널 id) 후속 도구가 받는 이름으로 풀고, 이슈 키는 딥링크 `/projects/{key}/issues/{n}` 에서 얻는다. 점수·딥링크는 뺀다. 배치는 주기적으로 갱신돼 늦을 수 있다 |
| `mail` ● | `GET /me/mail-summary` | `{unreadCount, needsReplyCount, aiClassification?:false, recent[]}` — `recent` 는 `list_mail` 과 같은 행 뷰(최대 5건). 분류가 꺼져 있으면 회신 필요 수가 뜻이 없어 알린다 |
| `messaging` ● | `GET /me/messaging-summary` | 카운트 넷 + `recent[]`(최대 5건) `{channelId, kind, label, lastAuthorName?, lastMessagePreview, lastMessageAt, unreadCount?, mentioned?, needsReply?, newThreadReplyCount?, aiReason?}` — 서버 `conversationId` 는 채널 id 라 `channelId` 로 바꾼다. 신호 배지는 참일 때만 싣는다 |
| `activity` | `GET /me/activity` | `cursorPageView` — `{items[{issueKey, issueTitle, actorName, actorKind, eventType, createdAt}], hasMore?, nextCursor?}`. 담당·워치 이슈의 변경 이력과 함께 이슈 생성(`eventType: CREATED`)도 온다. 이력 id·이슈 id·행위자 숫자 id 는 뺀다. 서버는 페이지가 꽉 차면 `nextCursor` 를 주므로 다음 페이지가 비어 있을 수 있다. 한 번에 10건 |
| `threads` | `GET /messaging/threads/inbox` | `cursorPageView` — 미읽음 스레드(내가 팔로우). `{channelId, channelName, lastReplyAt, id(스레드 루트 messageId), authorName, body(200자까지), replyCount, unreadReplyCount, …}`. `toMessageView` 가 지우는 `channelId` 를 되살려 `list_thread_replies`(messageId=`id`)·`list_channel_messages` 로 이어 읽게 한다. 한 번에 10건. 서버 `ThreadInboxService` 가 루트 본문의 `<@id>` 를 풀 수 있게 `mentions` 를 채워 준다(WP-357 수정 — 예전에는 빈 목록이라 모든 멘션이 "알 수 없는 사용자"로 보였다) |

- `cursor` 는 `activity` 또는 `threads` **하나만** 요청할 때만 받는다(섹션마다 커서가 달라 섞이면 어느 것인지 모호하다). 다른 조합이면 오류.
- 설명에는 다른 도구 이름을 적지 않는다 — notify 앱만 고른 연결에는 메일·메시징 도구가 없어서 `tool-apps.test.ts` 의 교차 참조 검사에 걸린다. 대신 후속 도구가 받는 식별자 이름(`issueKey`·`messageId`·`channelId`)을 출력에 둔다.
- AI Chat: assistant 라우터가 직접 쓰는 읽기 도구다(`ASSISTANT_ROUTER_TOOLS`) — "오늘 뭐부터 하지?" 같은 질문은 담당 도메인이 하나가 아니라 라우터가 한 번에 읽고 답한다. 화면에 띄우는 `show_activity`·`show_my_tasks` 는 그대로다.

### 첨부 읽기 확장 (WP-358)

(당시 이름은 `read_attachment` 였고 WP-369 에서 `read_file` 로 바뀌었다 — 아래 "드라이브 전송·도구 이름 정리" 참조.)

`read_file` 의 source 가 `issue`·`drive` 에서 `wiki`(노트)·`message`(메시징)·`mail`(메일)까지 늘었다. 백엔드는 노트·메시지·메일에 이슈 첨부와 같은 `/text` 구간 API 를 더했고(응답은 같은 `ExtractedTextSlice`), 도구는 같은 상태(`READY`·`PENDING`·`SKIPPED`·`FAILED`·`NONE`)·구간(`offset`·`limit`·`nextOffset`)·출력 모양(`{attachmentId, status, text, totalChars, nextOffset, truncated, reason…}`)으로 돌려준다.

| source | 입력 | id 가 나오는 곳 | 서버 |
|---|---|---|---|
| `issue` | `issueKey`·`attachmentId` | `get_issue_detail` 의 `attachments[].attachmentId` | 프로젝트 멤버 |
| `issue_chat` | `issueKey`·`messageId`·`attachmentId` | `get_issue_chat` 의 `messages[].id`·`attachments[].attachmentId` | 이슈 대화 읽기 권한 |
| `drive` | `driveFileId` | `list_drive_items`·`search_drive`·`search_drive_content` | 스페이스 VIEWER |
| `wiki` | `pageId`·`attachmentId` | `get_wiki_page` **본문**의 이미지 주소 `/api/v1/wiki/pages/{pageId}/attachments/{attachmentId}/content` (첨부 목록 필드는 없다) | 스페이스 VIEWER 이상(비멤버 404) |
| `message` | `channelId`·`messageId`·`attachmentId` | `list_channel_messages`·`list_thread_replies` 항목의 `id` 와 `attachments[].fileId`. `channelId` 는 그 메시지를 읽은 호출의 입력이다(답글 뷰는 `channelId` 를 빼므로 스레드 루트를 읽은 채널) | 채널 멤버(비멤버 403) |
| `mail` | `attachmentId` | `get_mail` 의 `attachments[].attachmentId` | 본인 소유 첨부(아니면 404) |
| `board` | `postId`·`attachmentId` | `get_board_post` 의 `attachments[].attachmentId` (WP-3450) | 게시판 읽기 권한(글 없음 404 · 읽을 수 없는 게시판 403 · 다른 글의 것·지운 첨부 404) |

- **식별자 재사용**: 정의 크기 때문에 첨부 id 는 `attachmentId` 하나를 이슈·노트·메시지·메일·게시글이 같이 쓴다. 첨부가 달린 곳은 `pageId`·`channelId`·`messageId`·`postId` 로 가리키고, 이름은 다른 도구의 입력과 같다. 출력에서도 서버 `fileId` 는 `attachmentId` 로 바꿔 내보낸다. 메일의 `get_mail` 첨부 행은 서버의 `id` 를 `attachmentId` 로 바꿔 준다(이슈 첨부와 같은 이름, 입출력 이름 일치).
- **메일 첫 호출은 `PENDING`**: 서버가 첫 `/text` 요청에서 바이트를 가져와(IMAP·Graph, 첨부 캐시) 추출용 사본을 만들고 추출을 시작한다. 도구는 `PENDING` 응답에 "잠시 뒤 같은 인자로 다시 호출" 안내(`note`)를 붙인다. 사본의 file 행은 생성 후 고정 7일(`workplace.storage.mail.extract-ttl-days`, 읽어도 늘지 않는다)이고, 평문 사본 바이너리는 추출이 확정되는 즉시 지운다(추출 텍스트는 file 행에 남아 계속 읽힌다). 원본 메일이 사라지면 사본은 곧 만료된다.
- **이미지**: 이슈·드라이브와 같은 규칙(JPEG·PNG·GIF·WebP, 3.75MB 이하만 이미지 블록, 그 밖에는 사유). `/text` 가 `SKIPPED·IMAGE` 를 주면 `/content` 로 원본을 받는다(권한이 `/text` 와 같다). 노트·메시지·메일에는 첨부 목록이나 크기 메타가 없어 크기는 다운로드 상한(`maxContentLength`)으로, 형식은 응답 Content-Type 으로 판단한다. **노트 업로드는 이미지만 받으므로 `wiki` 갈래는 사실상 이미지 읽기**다. 새 첨부는 `SKIPPED·IMAGE`, 배포 전에 올린 첨부는 추출 행이 없어(노트는 백필하지 않는다) `NONE` 인데, `wiki` 갈래는 `NONE` 도 `/content` 로 받아 이미지로 돌려준다(이미지가 아니면 Content-Type 검사가 형식 사유로 막는다). 메시지·메일의 `NONE` 은 상태만 돌려준다.
- **크기**: 정의 14,942 → 14,989 토큰(상한 15,000). `read_file` 설명에 source 별 id 출처를 더하면서 그 설명과 `list_channels` 설명(`discover_channels` 접기)을 압축해 맞췄다. `tool-apps.test.ts` 의 `CROSS_REF_ALLOWED` 는 `read_file` 분을 source 갈래별 출처 도구 표에서 만든다.
- **messaging 15개 유지**: `read_file` 이 messaging 앱에 들어와 `discover_channels` 를 `list_channels` 의 `q` 로 접었다(WP-355 표 참조). 앱별 개수는 issue 13·wiki 10·mail 10·messaging 15·drive 15.
- 메일 요약·답장 초안(`get_mail_summary`·`draft_mail_reply`)은 서버가 본문(개인 요약·회신 필요 분석은 첨부 이름까지)만 보고 만든다 — 첨부 내용은 쓰지 않는다. 첨부를 반영하려면 에이전트가 먼저 `read_file` 로 읽어 본문에 옮긴다(mail-agent `agent.md` 에 안내).

### 드라이브 전송·도구 이름 정리 (WP-369)

외부 MCP 클라이언트가 드라이브 파일을 내려받고 올리게 한다. 바이트는 MCP 를 거치지 않는다 — API 가 발급한 서명 링크를 받은 쪽(셸의 `curl`·사람의 브라우저)이 공개 경로(`/api/v1/public/drive/transfer/{token}`)로 직접 주고받는다(MCP 는 secretless 이고 JSON 본문 상한이 4MB 다).

| 도구 | 하는 일 | 서버 |
|---|---|---|
| `create_drive_download_link` | `{driveFileId}` → `{url, expiresAt, name, sizeBytes, mimeType, singleUse}`(`toDriveDownloadLinkView` 가 이 여섯 필드만 고른다 — 로그인 없이 밖으로 나가는 링크라 서버에 새 필드가 생겨도 새지 않게 허용 목록). 10분, 로그인 없이 **한 번만** 받는다(공개 GET 이 전송 전에 소비하고 Range 를 무시 — 끊기면 새 링크). 셸은 `curl -o "<name>" "<url>"`(이름에 공백이 있을 수 있어 따옴표) | `POST /drive/files/{id}/download-link`(VIEWER) |
| `create_drive_file` | 대상은 둘 중 하나 — **새 파일** `{spaceId, folderId?, name}`(같은 이름이면 새 버전) 또는 **기존 파일의 새 버전** `{driveFileId}`(이름·폴더 그대로, 이때 `spaceId`·`folderId`·`name` 은 주면 거절). 모든 입력은 null = 생략. `content` 가 있으면(빈 문자열 포함) 텍스트로 써서 파일 뷰(`driveFileId`)를, 없으면 일회용 업로드 링크를 `{uploadUrl, method:"PUT", expiresAt, maxBytes, name, singleUse, howTo, note}` 로 준다(`howTo` 는 `curl -T <local file> "<uploadUrl>"`). 파일에 묶인 링크의 `note` 는 "이 파일의 새 버전·같은 종류의 파일·같은 driveFileId 로 재발급" 을 말한다 | 새 파일: `POST /drive/spaces/{id}/files/text`(EDITOR, md·txt·csv·json 외는 text/plain, 10MB) · `POST /drive/spaces/{id}/upload-link`(EDITOR). 기존 파일: `POST /drive/files/{id}/text`(EDITOR, 200, 본문 `{content}` — 현재 버전이 텍스트가 아니면 409) · `POST /drive/files/{id}/upload-link`(EDITOR, 본문 없음) |

- **이름 정리**: 드라이브가 앱당 15개 상한에 닿아 있어 두 자리를 만들었다 — `rename_drive_file`+`rename_drive_folder` → `rename_drive_item`, `move_drive_file`+`move_drive_folder` → `move_drive_item`. `restore_drive_item`·`copy_drive_item` 과 같이 `driveFileId`·`folderId` 중 정확히 하나를 받고(네 도구 모두 두 id 가 `nullAsOmitted` — 쓰지 않는 쪽이 null 로 와도 생략으로 보고, 핸들러도 `!= null` 로 가른다), 이동 대상은 파일·폴더 모두 `targetFolderId`(생략·null 은 루트 — 폴더 이동 API 의 `targetParentId` 로 핸들러가 옮긴다). hints 는 그대로 덮어씀·멱등. 첨부 읽기는 드라이브 파일까지 읽으므로 `read_attachment` → `read_file`(화면 이름 "파일 읽기"). 다섯 이름은 외부 배포 전이라 깨지는 외부 사용자는 없고, 웹 AI Chat 기록용으로 `LEGACY_TOOL_LABELS` 에 옛 이름을 뒀다.
- **업로드 링크 사용법**(설명·응답 note 에 적음): `curl -T <file> "<uploadUrl>"` 그대로 원시 바이트로 PUT 한다. `--data-binary`·폼은 415 이고, `-H Content-Type` 을 주면 서버가 그 MIME 으로 범주 상한을 다시 정해 `maxBytes` 와 달라질 수 있어 주지 않는다. 링크는 한 번 쓰면 끝이라 전송이 시작된 뒤 실패하면 새 링크가 필요하다. 채팅 클라이언트(Claude.ai 등)는 사용자가 대화에 첨부한 파일을 링크로 보낼 수 없으니 웹 드라이브에서 올리라고 안내한다.
- **AI Chat**: 웹 사용자에게는 셸이 없어 drive-agent 는 `create_drive_file` 의 content 모드만 쓴다(ai-agent 가 공유본을 펼쳐 content 없는 호출을 — 새 파일이든 `driveFileId` 든 — API 없이 오류로 막는다, 스키마는 공유본 그대로이고 설명은 한국어 머리말 + 공유 설명의 content 모드 부분 `CREATE_DRIVE_FILE_CONTENT_DESCRIPTION` — 링크·curl 안내는 뺀다). 드라이브의 텍스트 파일을 고칠 때는 `read_file` 로 읽고 `driveFileId`+`content` 로 새 버전을 저장한다. 다운로드 요청에는 링크를 10분·한 번·전달 금지 안내와 함께 보여 준다(웹 채팅의 링크는 새 탭으로 열려 바로 내려받는다). 두 도구 모두 write 라 라우터(`ASSISTANT_ROUTER_TOOLS`)가 아니라 drive-agent 에만 둔다.
- **크기**: 정의 14,989 → 이름 정리 뒤 14,805 → 새 도구 뒤 14,997 토큰(상한 15,000). 리뷰 수정 라운드(기존 파일 새 버전 `driveFileId` 모드, 따옴표 친 `curl -o`, 요약 상태 구분 되살림)는 +43 이었고, `read_file`(380 → 365)·`list_drive_items`·`list_drive_trash`·`search_drive_content`·`restore_drive_item`·`copy_drive_item` 설명을 줄여 다시 14,997 에 맞췄다(XOR 네 도구의 null 수용은 직렬화가 null 갈래를 접어 0). 새 두 도구(약 354)를 넣으려고 `read_file`(450 → 380, 드라이브 id 출처·기본 길이·출력 필드 나열·"원본은 주지 않음" 삭제)과 드라이브 설명(`get_drive_file_summary`·`copy_drive_item`·`import_attachment_to_drive`·`list_drive_trash` 등)을 압축했다. 실패·재시도 절차처럼 설명에 다 못 쓴 것은 응답의 `note`·`howTo` 로 알린다. 앱별 개수는 issue 13·project 8·wiki 10·drive 15·mail 10·messaging 15·calendar 6·contacts 14·notify 4·member 3.

### 파일 첨부 (WP-421~424)

외부 MCP 클라이언트가 이슈·메시지·노트·옮기는 게시글에 파일을 붙이게 한다. 바이트는 MCP 를 거치지 않는다(JSON 본문 4MB 상한·secretless) — 먼저 `upload_file` 로 **스테이징**하고, 받은 `fileId` 를 쓰기 도구의 `fileIds` 입력(`create_issue`·`update_issue`·`add_channel_message`·`update_wiki_page`, WP-422~424, `import_board_post`, WP-3447)으로 붙인다. 어느 도메인에 붙일지는 그때(클레임) 그 도메인이 자기 권한으로 정하므로 `upload_file` 은 대상을 받지 않는다.

- **본문 자리표시(WP-1634)**: 이슈 본문·댓글(`create_issue`·`update_issue`·`add_comment`·`update_comment`)에는 `fileIds` 대신 본문 원하는 자리에 `![설명](file:<fileId>)`(또는 `[이름](file:<fileId>)`)을 적을 수 있다. 저장할 때 API 가 호출자 본인의 만료 전 스테이징 파일만 받아, 이미지(PNG·JPEG·GIF·WebP, 10MB)는 본문 이미지(`/api/v1/projects/{KEY}/issue-images/{id}`)로 옮기고 그 밖의 파일은 이슈 첨부로 붙인 뒤 `**이름** (첨부 파일)` 로 바꾼다. 코드 블록·인라인 코드 안은 그대로 두고, 쓸 수 없는 번호면 400 으로 아무것도 저장하지 않는다. 도구 정의 크기 상한 때문에 안내는 `upload_file` 설명·업로드 링크 note 에만 둔다(게시글 본문은 아래처럼 `import_board_post` 설명에도 있다).
- **게시글 본문 자리표시(WP-3447)**: `import_board_post` 처럼 새 글을 바로 등록할 때만 바꾼다(초안 게시·글 수정은 본문을 그대로 저장한다). 그림(PNG·JPEG·GIF·WebP, 10MB)만 게시판 그림이 되고, 그림이 아닌 파일의 자리표시는 400 이다 — 그런 파일은 `fileIds` 첨부로 넣는다. 코드 안은 그대로 두고, 쓸 수 없는 번호면 400 으로 글도 파일 변화도 남지 않는다.

| 도구 | 하는 일 | 서버 |
|---|---|---|
| `upload_file` | `{name, content?}`(content null = 생략) 또는 `{source, issueKey?, messageId?, attachmentId?, driveFileId?, name?}`(WP-1705 — 아래 「첨부 복사」). `source` 가 있으면 그 첨부를 서버 안에서 복사해 같은 `{fileId, name, sizeBytes, mimeType, expiresAt}` 를 준다(`name` 생략 = 원본 이름). `content` 가 있으면(빈 문자열 포함) 텍스트로 저장해 `{fileId, name, sizeBytes, mimeType, expiresAt}` 를, 둘 다 없으면 일회용 PUT 링크를 `{uploadUrl, method:"PUT", expiresAt, maxBytes, name, singleUse, howTo, note}` 로 준다(`toStagedUploadLinkView` 허용 목록 — 로그인 없이 쓰는 링크라 서버 새 필드가 새지 않게). `curl -T <file> "<uploadUrl>"` 의 응답 JSON 이 같은 `{fileId, …}` 다. `note` 는 한 번만·원시 바이트·응답의 `fileId` 를 `fileIds` 에·24시간·실패하면 새 링크를 말한다 | `POST /staged-files/text`(201, UTF-8 10MB, MIME 은 이름으로 md·txt·csv·json 외 text/plain) · `POST /staged-files/upload-link`(201, 10분·일회용·일률 25MB) · 공개 `PUT /public/staged-files/{token}`(201) · `POST /staged-files/copy`(201, 원본 25MB 까지, 읽을 수 없으면 404/403) |

- **크기**: 스테이징은 텍스트 10MB·링크 25MB 로 일률이고, 목적지 상한(이슈 25MB·20개, 노트 이미지 10MB 등)은 클레임 때 다시 본다. 24시간(`expiresAt`) 안에 붙이지 않으면 서버 만료 정리가 지운다. 링크 PUT 규칙은 드라이브 업로드 링크와 같다(폼·`--data-binary` 는 415, `-H Content-Type` 은 주지 않는다).
- **반응·의존관계 합침(WP-812)**: 이슈 코멘트 반응(WP-504)을 도구로 열면서 `react_to_message` 를 대상만 다른 `react`({emoji, reacted} + `messageId` 또는 `issueKey`+`commentId`)로 바꿔 이슈·메시징 두 앱에 함께 태그했다(두 앱 다 상한 근처라 도구를 따로 두지 않았다). 이슈 앱 자리는 `add_issue_dependency`+`remove_issue_dependency` → `link_issues({issueKey, otherIssueKey, direction, linked})` 로 만들었다. `get_issue_detail` 의 `comments[].reactions` 는 채팅 읽기와 같은 `{이모지: 개수}`(반응자·내 반응 여부는 싣지 않음). AI 가 언제 반응을 달지는 규칙으로 정하지 않고 모델 판단에 맡긴다. 옛 이름은 웹 `LEGACY_TOOL_LABELS` 에 남겼다.
- **합친 도구**: 앱당 15개 상한(issue·messaging 15개) 안에 `upload_file` 자리를 만들려고 `watch_issue`+`unwatch_issue` → `watch_issue({issueKey, watching})`, `add_reaction`+`remove_reaction` → `react({messageId, emoji, reacted})`(구 `react_to_message`, WP-812 에서 코멘트 반응까지) 로 합쳤다. 불리언은 필수(최종 상태 지정이라 멱등), hints 는 둘 다 destructive·멱등. join/leave 는 비공개 채널 거부·확인 카드 연계가 있어 비대칭이라 합치지 않는다. 옛 이름은 웹 `LEGACY_TOOL_LABELS` 에 남겼다.
- **AI Chat**: ai-agent 의 `upload_file` 은 링크 없는 래퍼다 — content(텍스트) 또는 source(첨부 복사, WP-1705)만 받는다(웹 사용자에게 셸이 없어 `content`·`source` 가 둘 다 없으면 API 없이 오류, 설명은 한국어 머리말 + `UPLOAD_FILE_IN_APP_CONTENT_DESCRIPTION`(게시글 옮기기는 말하지 않는다, WP-3447) + `UPLOAD_FILE_SOURCE_DESCRIPTION`). 요청자 신원(assistant, issue-agent·messaging-agent frontmatter)에만 싣고 라우터 목록·에이전트 신원 프로필(`issue`·`messaging`·`chat`)·wiki-agent 에는 싣지 않는다 — 에이전트 신원의 메시징 기능 확대는 위 WP-355 절이 보류한 제품 결정이고, 텍스트는 노트 이미지가 될 수 없다. 그 프로필들도 `fileIds` 입력은 보지만 채울 수단이 없을 뿐이다.
- **instructions**: 앱 안내(`TOOL_APP_GUIDES`)에 issue·messaging "attach files", wiki "add images" 를 더했다(WP-1545 에서 노트도 파일을 받게 되며 wiki 도 "attach files" 로 바꿨다 — 2,047자). 전체 연결 instructions 가 2,048자를 넘어(2,073) "create and update" 꼴을 "create/update" 로 줄여 2,047 에 맞췄다(여유 1자).
- **크기**: 정의 15,439 → 15,415 토큰(89개). 앱별 개수는 issue 15·project 8·wiki 11·drive 15·mail 10·messaging 15·calendar 6·contacts 14·notify 4·member 3.

### 대기열 이슈 가져가기 (WP-800)

AI 가 스스로 일을 집어 가게 하는 쓰기 도구 `claim_issue({issueKey, queueLabel})` 하나(`POST /projects/{key}/issues/{n}/claim`, body `{queueLabel}`). 이슈에 `queueLabel` 라벨이 있고 AI 담당자가 없으면 서버가 한 트랜잭션에서 호출 AI 를 담당자에 **추가**(사람 담당자 유지)하고 그 라벨만 뗀다. `queueLabel` 은 호출자가 넘기는 이름이다(1~40자, 서버 라벨 이름 컬럼 길이) — 코드에 이름을 박지 않는다.

- **결과**: `{"assignees":[username…],"labels":[이름…]}` — 숫자 id·색은 빼고 사람을 username 으로만 가리킨다(#833).
- **거절**: 409 + `errors.code` — `NOT_IN_QUEUE`(라벨 없음)·`WORKFLOW_ACTIVE`(워크플로우가 맡은 이슈 — 활성 실행이 있거나 대기열 라벨이 켜진 워크플로우의 시작 트리거 라벨, WP-2386)·`AI_ALREADY_ASSIGNED`(다른 AI 가 먼저)·`ISSUE_CLOSED`·`CLAIM_AGENT_ONLY`(호출자가 외부 실행 AI 가 아님 — 사람·내부 실행 AI). `describeApiError` 가 `code: NOT_IN_QUEUE` 꼴로 문구에 싣는다(`parse.test.ts`). 프로젝트 구성원이 아닌 호출자(워크스페이스 ADMIN 포함)는 가드의 접근 오류로 거절된다 — 볼 수 없는 프로젝트면 404, 볼 수 있는(OPEN) 프로젝트면 403.
- **힌트**: write, `destructive:false`·`idempotent:false` — 되풀이하면 라벨이 이미 없어 거절되므로 멱등이 아니다.
- **서버 AI 에는 싣지 않는다**: ai-agent `AI_AGENT_EXCLUDED_SHARED_TOOLS` 에 들어 있다(외부 AI 전용).
- **크기**: 정의 15,984 → 16,153 토큰(+169, 90개)이라 상한을 16,000 → 16,500, 앱당 15 → 16개로 올렸다(2026-10-22 사용자 승인). issue 앱은 16개다.

### 이슈 관계·외부 링크 (WP-887)

차단이 아닌 관계(관련·중복·복제·원인·사용자 정의 유형)와 다른 시스템(Jira 등) 이슈 링크를 읽고 걸고 지운다. **차단은 계속 `link_issues`**(같은 프로젝트만, 저장·계산 그대로)다.

- **읽기**: `get_issue_detail` 의 `relations: [{relationId, type, label, issueKey, title, status}]`·`externalLinks: [{externalLinkId, type, label, key, title, url}]`. 서버가 읽을 수 없는 상대(다른 프로젝트 권한 없음·삭제)를 이미 걸러 보내므로 이 두 필드에서만 옮긴다 — 다른 곳(이력·요약)에서 상대를 되짚지 않는다. `type` 은 기본 유형이면 코드(RELATES 등), 사용자 정의 유형이면 이름(유형 목록은 사용자 정의 유형이 있을 때만 읽고, 못 읽으면 이 이슈 쪽 말 `label`). 관계·외부 링크 이력(`RELATION_*`·`EXTERNAL_LINK_*`)은 JSON 으로 풀고 유형 id 를 뺀다.
- **유형 목록**: `get_project` 의 `relationTypes: [{code?, name, outwardLabel, inwardLabel?, externalOnly}]` — 숨긴 유형은 뺀다. 유형은 「이 이슈는 ___」 서술어로 읽는다(`side:"source"` 기본 = `outwardLabel`, `"target"` = `inwardLabel`, 방향 없는 유형은 `side` 무시).
- **`add_issue_relation({issueKey, type, side?, otherIssueKey | externalLink:{url,key?,title}})`**: 둘 중 정확히 하나. `type` 은 코드(대소문자 무시) 또는 이름. 이슈 사이 관계는 차단·외부 전용·숨긴 유형이면 쓰기 전에 거부하고(차단은 의존성 도구 안내), 외부 링크는 차단·외부 전용 유형도 쓸 수 있다(서버 규칙). 결과는 `{issueKey, relations, externalLinks}` — 서버 응답이 건 쪽 목록 하나뿐이라 상세를 다시 읽어 둘 다 준다. write·`destructive:false`·`idempotent:true`(같은 관계·같은 URL 은 서버가 건너뛴다).
- **`remove_issue_relation({issueKey, relationId | externalLinkId})`**: 정확히 하나, 결과 `ok`. write·`destructive:true`·`idempotent:true`.
- **크기**: 정의가 16,200 대에서 16,670 토큰으로 늘고 issue 앱이 18개가 돼 상한을 올렸다(위 "도구 수와 정의 크기" 참조).

### 제품 매뉴얼 (WP-1510)

AI 가 「이 기능 어떻게 써?」에 매뉴얼(`docs/manual/`, 웹 도움말 묶음)을 근거로 답하게 한다. 정의 크기 상한 때문에 검색·절 읽기를 도구 둘이 아니라 **하나(`manual`, `action` 인자)** 로 합쳤다. 새 앱 `help`(도움말)에 둔다.

| 동작 | 입력 | 출력 | 서버 |
|---|---|---|---|
| `search` | `query` | `{ results: [{ id, path, title, summary }] }` — `id` 는 API `sectionId`, `summary` 는 `snippet`, `path` 는 장 최상위→그 절의 화면 칸 이름 | `GET /help/search?q=`(`HelpSearchController`, 서버 기본 8건) |
| `get` | `id` | API 응답 그대로 `{ id, chapter, chapterTitle, label, title, path, markdown, figures:[{id, alt, marks:[{n,label}]}], links }` — markdown 은 묶음 원문(자리표시·조건 블록·`figure:<id>` 그대로) | `GET /help/sections/{id}`(`HelpSectionController`) — id 는 `encodeURIComponent`(대체 id `<chapter>#<slug>` 의 `#` → `%23`). 절 id 에 `/` 는 쓰지 않는다 — 인코딩해도 컨테이너가 `%2F` 를 400 으로 막는다 |

- 동작별 필수 인자(search→`query`, get→`id`)는 `superRefine` 으로 거절한다(최상위는 평평한 `z.object` — 정의 크기·SDK shape 등록).
- 관리자 전용 장은 서버가 호출자 역할로 가린다(검색에서 빠지고 절 조회는 없는 id 와 같은 404). 도구는 따로 거르지 않는다.
- AI Chat(ai-agent)에는 아직 싣지 않는다 — `AI_AGENT_EXCLUDED_SHARED_TOOLS` 에 두고, 라우터 도구·지시·답 렌더링은 WP-1511 이 붙인다.
- **크기**: main 17,379 토큰(93개) → `manual`(126) 을 더하고 다른 설명을 줄여 **17,388 토큰(94개, 상한 17,400 그대로)**. 줄인 것(뜻·필수 인자·제약은 유지): 입력 스키마 설명(`Staged upload_file ids to attach`)과 겹치던 `create_issue`·`update_issue`·`report_agent_work` 의 "fileIds attach staged files", `create_issue` 의 "and returns it", `read_file` 앞머리의 대상 나열(source 목록과 겹침 — 한국어 제품명은 source 쪽으로 옮김), `update_event` 반복 일정 문장 압축, 출력에 그대로 보이는 필드 나열(`get_project` 괄호 세부·`get_member`·`get_member_contact`·`search_drive_content`), `react` 의 읽기 쪽 표시 안내(`list_channel_messages` 설명과 겹침), `link_issues` 의 반환 설명, `search_members`·`sync_mail` 문장 압축. 서버 `instructions` 는 help 한 줄을 더하며 다른 앱 안내의 "A and B" 를 "A/B" 로 줄여 2,048 → 2,041자.

### 질문 선택지 (WP-1569)

AI 가 `report_agent_work`(`INPUT_REQUIRED` + `message`)로 사람에게 물을 때 답 선택지를 `options`(문자열 2~4개, 각 40자 이내, 추천이 첫 번째)로 함께 보내면 이슈 챗 질문 아래 칩으로 보이고, 누르면 그 문구가 답으로 바로 간다.

- 검증은 서버(`ReportAgentWorkRequest`)와 같은 규칙이다: `state` 가 `INPUT_REQUIRED` 이고 `message` 가 있을 때만(refine), 2~4개, 각 40자. 앞뒤 공백은 zod `trim` 으로 걷는다. 길이는 서버처럼 **코드 포인트**로 센다(zod `max` 는 UTF-16 단위라 이모지가 2로 세어져 refine 으로 잰다 — 모델이 보는 정의의 `maxLength: 40` 은 `.meta()` 로 남긴다). 걷은 뒤 같아지는 중복은 서버 400 대신 「options must be distinct」로 먼저 거절한다.
- `get_issue_chat` 메시지 뷰는 `options` 가 있을 때만 싣는다(삭제된 글·빈 배열·null 은 뺀다). `options` 가 없는 질문은 서버가 비동기로 ai-agent 에게 질문 글에서 선택지를 뽑게 해 나중에 채운다.
- 플러그인 스킬(work-loop `process-issue.md` 4번·work-on)이 질문할 때 같은 선택지를 `options` 로도 보내게 했다(`plugin-skills.test.ts` 인자 목록에 `options`).
- **크기**: 17,533 토큰(94개) → `options`(+51) 를 더하고 다른 설명을 줄여 **17,540 토큰(94개, 상한 17,550 그대로)**. 줄인 것(뜻·출력 모양·필수 인자·제약은 유지): 정의에 `idempotentHint:true` 가 같은 뜻으로 실리는 「반복해도 그대로」 문구 — `react`·`watch_issue`·`link_issues`·`add_issue_relation` 의 "repeating is a no-op", `add_contact_favorite`·`remove_contact_favorite`·`add_user_group_member` 의 "(no-op if …)" — 와 `options` 설명의 "2-4"(스키마 `minItems`·`maxItems` 가 알린다). 결과 모양(`update_issue` 의 `{ok, results, createdLabels?}`, `create_issue_from_mail` 의 `Returns {issueKey, created}`, `search_members` 의 `Returns {items, total, hasMore?, nextPage?}`)은 출력 계약이라 남긴다(리뷰에서 한때 뺀 것을 되살렸다).

### DM 숨기기 (WP-1676)

웹 DM 머리 「⋯ → 대화 숨기기」와 같은 일을 하는 `hide_dm` 을 messaging 앱에 둔다.

| 동작 | 입력 | 출력 | 서버 |
|---|---|---|---|
| DM 숨기기 | `channelId`(`list_channels` 의 DM 항목·`open_dm` 결과) | `'ok'` | `POST /messaging/dms/{id}/hide` → 204. DM 이 아니면 400, 비멤버·없는 id 는 404(오류 그대로 모델에 간다) |

- 내 DM 목록에서만 빠진다 — 상대 화면·지난 메시지는 그대로이고, 새 메시지가 오거나 `open_dm` 으로 같은 사람들과 다시 열면 돌아온다. 그래서 `kind: 'write'`, `destructive: false`·`idempotent: true`(다시 숨겨도 같다).
- ai-agent 는 messaging-agent 와 반복 회차 쓰기 목록(`RECURRING_RUN_WRITE_TOOLS`)에 싣는다(확인 카드 없이 직접 실행).
- 서버 `instructions` 의 messaging 쓰기 요약에는 넣지 않았다 — 「open/hide DMs」로 늘리면 2,048자 상한을 넘는다. 도구 정의로 충분히 보인다.
- **크기**: 17,548 토큰(94개) → `hide_dm`(+92) 을 더하고 messaging 설명을 줄여 **17,546 토큰(95개, 상한 17,550 그대로)**. 줄인 것(뜻·출력 모양·필수 인자·제약은 유지): 입력 스키마 설명(`Staged upload_file ids to attach`·`Drive files to link`)과 겹치던 `add_channel_message` 의 "fileIds: staged files from upload_file; driveFileIds: drive files to link"(→ "driveFileIds need VIEWER"), 오류가 알려 주는 `create_channel` 의 이름 충돌 문장, `idempotentHint` 와 같은 뜻인 `add_channel_member` 의 "Existing members are left as is", 그리고 `list_channel_messages`·`list_thread_replies`·`open_dm`·`update_channel_message`·`mark_channel_read`·`join_channel`·`leave_channel`·`list_channels`·`add_channel_message`·`search_members`(channelId 갈래) 문장 압축.

### 읽은 알림 보관 (WP-1689)

웹 알림 창 「읽은 알림 보관」과 같은 일을 하는 `archive_read_notifications` 를 notify 앱에 둔다.

| 동작 | 입력 | 출력 | 서버 |
|---|---|---|---|
| 읽은 알림 모두 보관 | 없음 | `{archived}`(실제로 보관한 개수) | `POST /notifications/archive-read` → `{archivedIds}` |

- 읽은 알림만 목록에서 빠지고 안 읽은 알림·안 읽은 수는 그대로다. 지우지 않고 되돌릴 수 있어(웹의 「되돌리기」, 이후 보관함 WP-1690) 「지우기 없음」 원칙과 부딪히지 않는다 — `kind: 'write'`, `destructive: false`·`idempotent: true`(다시 불러도 보관된 상태 그대로, 두 번째는 0개).
- AI 에게 id 는 쓸모가 없어 개수만 돌려준다. ai-agent 는 홈 AI 채팅 라우터 직접 도구(`ASSISTANT_ROUTER_TOOLS`)와 반복 회차 쓰기 목록(`RECURRING_RUN_WRITE_TOOLS`)에 싣는다.
- 서버 `instructions` 의 notify 쓰기 요약은 「mark read/archive」 — 2,048자 상한을 지키려고 wiki 「search and read」→「search/read」, calendar 「events and attendees」→「events, attendees」로 줄였다.
- **크기**: 17,546 토큰(95개) → `archive_read_notifications`(+91, 빈 입력·힌트·제목만으로도 크다) 를 더하고 다른 설명을 줄여 **17,550 토큰(96개, 상한 17,550 그대로)**. 줄인 것(뜻·출력 모양·필수 인자·제약은 유지): `update_project_meta` 의 「releases or cancels the release」(상태값이 같은 뜻)·「project OWNER」→「OWNER」, `update_issue` 의 반환 모양과 겹치던 「(gray; createdLabels)」→「(gray)」·「project OWNER/ADMIN」→「OWNER/ADMIN」, `update_comment` 의 「a project OWNER can delete but not edit others' comments」(삭제 도구가 없다)→「not even project OWNER」·`get_issue_detail` 이 알리는 「latest 30; allComments:true: up to 200」→「allComments:true for older ones」, 입력 스키마 `Staged upload_file ids to attach`→`upload_file ids to attach`(4곳), `create_issue_from_mail` 의 「the mail sender」(sender 가 이미 말한다)·「the issue the mail already had」→「the mail's existing issue」, `update_event`·`create_event`(conflicts)·`list_events`·`claim_issue`·`report_agent_work`·`add_comment`·`search_drive`·`search_members`·`remove_user_group_member`·`update_wiki_page`·`add_channel_member`·`get_mail`·`read_file` 문장 압축. 리뷰에서 뜻이 바뀐 두 곳 — `create_issue` 「New assignees are notified」(기존 담당자는 알림 없음), `create_event` 「skips their invitation notifications」(앱 안만이 아니라 초대 알림 전체) — 은 원래 문구로 되살렸다. main 의 messaging 도구 변경(+4)을 반영하며 `archive_read_notifications` 설명을 「Archives my read inbox notifications; unread stay.」로 줄여 17,550 을 지켰다.

### 첨부 복사 (WP-1705)

`upload_file` 의 세 번째 갈래 — 읽을 수 있는 첨부를 **서버 안에서** 스테이징 파일로 복사한다. 목적은 VOC 반영 댓글에 개발 이슈의 캡처를 넣는 것처럼, 셸이 없는 서버 안 AI(반복 회차·AI Chat)도 다른 이슈·채팅의 이미지를 `fileIds`·`![설명](file:<fileId>)` 로 붙이게 하는 것이다. 바이트는 모델을 거치지 않는다.

| source | 필수 식별자 | 가드(서버) |
|---|---|---|
| `issue` | `issueKey`·`attachmentId`(이슈 첨부 또는 본문 이미지 `.../issue-images/{id}`) | 이슈를 읽을 수 있는지(이슈 도메인) |
| `issue_chat` | `issueKey`·`messageId`·`attachmentId`(그 챗 메시지의 첨부만) | 이슈 챗을 읽을 수 있는지(chat 도메인) |
| `drive` | `driveFileId` | 스페이스 VIEWER 이상(drive 도메인) |

- 식별자 이름·모양·필수 표는 `read_file` 과 같다 — `attachment-tools.ts` 의 `checkSourceFields` 를 그대로 써서 두 도구의 규칙·오류 문구가 갈라지지 않는다. 노트·채널 메시지·메일 첨부는 출처가 아니다.
- `source` 가 있으면 `content` 와 함께 줄 수 없고(복사·새 텍스트는 따로 부른다), 다른 source 의 식별자도 거절한다. `source` 가 없으면 지금과 같다(`name` 필수, 식별자 거절). 쓰지 않는 인자를 null 로 채워도 생략으로 본다.
- 복사본: 올린 사람 = 호출자, 24시간 뒤 만료, 응답은 텍스트·링크 갈래와 같은 `StagedFileResponse`(201). 읽을 수 없거나 없는 출처는 404/403 이고 아무것도 남지 않는다. 25MB 를 넘거나 필드가 틀리면 400.
- 서버 `POST /api/v1/staged-files/copy` 본문 `{source, issueKey?, messageId?, attachmentId?, driveFileId?, name?}` — 클라이언트(`copyToStagedFile`)는 요청을 그대로 보낸다(이슈 챗 스레드도 서버가 issueKey 로 찾는다).
- 설명은 두 판 모두 한 문장(`UPLOAD_FILE_SOURCE_DESCRIPTION`, 「ids as read_file」 — 같은 앱 도구라 교차 참조 규칙에 걸리지 않는다)만 더했고 새 입력에는 `.describe()` 를 달지 않았다. 에이전트 신원 프로필(issue·chat·messaging·home)에는 여전히 싣지 않는다.
- **크기**: 17,690 토큰(97개) → **17,690 토큰(97개, 상한 17,700 그대로)**. `upload_file` 이 +66(165 → 231, 입력 5개·한 문장)이라 다른 설명을 줄였다(뜻·필수 인자·출력 모양은 유지): 도구 설명이 이미 말하는 인자 설명 — `react` 의 `issueKey`(「issueKey + commentId」)·`messageId`·`commentId`(「Chat message id」·「Issue comment id」 → 출처만), `watch_issue` 의 `watching`(「Watches or stops watching」), 스키마가 말하는 것 — `search_members` 의 kind 열거·기본값(「kind AGENT = AI」만), `read_file` 의 「(max 3)」(pages maxItems), `update_event` 의 scope 「(default)」, 출력에 보이는 `get_issue_detail` 의 「(dates +09:00)」, `report_agent_work` `nextRunAt` 의 「omitted = no time」(설명의 「none = after other work」와 겹침), 업로드 링크 문장의 「returns」(`upload_file`·`create_drive_file`, `upload_file` 은 「(10 min, up to maxBytes)」로 압축).

### 일정 회의록 노트 (WP-1704)

- `link_event_note({eventId, occurrenceDate?, pageId})` — 일정(반복이면 그 회차)에 노트를 회의록으로 잇는다. 이미 이어진 노트는 바뀐다(`destructive`, 같은 인자 다시 = 같은 상태라 `idempotent`). 결과 `{note}`. `unlink_event_note({eventId, occurrenceDate?})` — 연결만 끊는다(노트는 남는다, 연결이 없어도 `ok`). 둘 다 되돌릴 수 있는 쓰기라 외부 MCP·AI Chat 모두 직접 실행한다(확인 카드 없음, ai-agent 는 calendar-agent·반복 회차 쓰기 목록).
- `occurrenceDate` 는 `update_event` 와 같은 뜻(회차의 원래 시작 시각, `list_events` 값)이고 오프셋이 없으면 +09:00 을 붙인다. 생략하면 쿼리에 싣지 않는다. `get_event` 도 같은 선택 입력을 받는다 — 서버는 반복 마스터를 회차 없이 주면 `note` 를 싣지 않는다.
- 일정 뷰의 `note`(`list_events`·`get_event`·`create_event`·`update_event` 공통, `toEventNoteView`)는 `{id(pageId), title, url}` 또는 `{restricted: true}` 만 — 공간·고친 사람·고친 때는 뺀다. `url` 은 서버 `EventNoteRef.url`(공개 웹 주소가 없으면 빠진다)만 쓴다. 연결이 없으면 키가 없다.
- 권한·없는 노트(못 읽는 노트도 같은 404)·읽기 전용 일정(409)·취소된 회차(400)는 API 오류가 그대로 도구 오류가 된다.
- **크기**: 17,699 토큰(97개) → **약 17,994 토큰(99개)**. 새 도구 2종(147·105)과 `get_event`·`list_events` 설명(+31·+12)으로 늘어 상한을 17,700 → 18,000 으로 올렸다(2026-11-18 dh.yang 승인).

### 메일 할 일 제안 (WP-2396)

서버가 최근 메일에서 뽑은 할 일 제안(WP-2391, 웹 「내가 할 일」)을 AI 도 보고 처리하도록 mail 앱에 네 도구를 둔다.

| 동작 | 입력 | 출력 | 서버 |
|---|---|---|---|
| `list_mail_todos` | `status`(SUGGESTED 기본·ACCEPTED·DONE·DISMISSED; DONE 목록 행 status 는 DONE·LIKELY_DONE·COMPLETED) | `{items, suggestedCount, acceptedCount, doneCount, defaultProjectKey?}` | `GET /mail/todo-suggestions?status=` |
| `accept_mail_todo` | `id`, `projectKey?`, `title?`, `dueDate?`(yyyy-MM-dd, null = 마감일 없이), `done?`(true = 만든 이슈를 바로 닫는 「완료로 담기」) | `{issueKey, created, done?}` | `POST /mail/todo-suggestions/{id}/accept` 본문 `{projectKey, title?, dueDate?, clearDueDate?, done?}` → `{issueKey}`. 409 이미 처리, 404 남의 제안, 400 프로젝트 멤버 아님 |
| `complete_mail_todo` | `id` | `{id, status:'COMPLETED'}` | `POST /mail/todo-suggestions/{id}/complete` → 204. 이슈를 만들지 않고 완료로 옮긴다(WP-2973). 이미 처리됐으면 409(그대로 던진다), 남의 제안 404. 되돌리기(reopen)는 도구 없이 앱 완료 탭에서만 |
| `dismiss_mail_todo` | `id` | `'ok'` | `POST /mail/todo-suggestions/{id}/dismiss` → 204. 같은 메일은 다시 제안되지 않는다 |

- 행 뷰(`toMailTodoView`)는 앱 내부 경로(`mailUrl`·`replyMailUrl`·`likelyDoneMailUrl`)·`accountId` 를 빼고, null 키와 false 인 `delayed`·`undoable` 도 싣지 않는다. `defaultProjectKey` 가 null 이면 생략한다. DONE 목록의 행은 서버가 담은(ACCEPTED) 행 그대로 보내므로 `status` 를 DONE 으로 고쳐 싣는다(WP-2973: 사람이 이미 완료·완료로 담기한 행은 서버 status `COMPLETED` 를 그대로 싣고 `decidedAt`, 완료로 담았으면 `issueKey` 도 싣는다 — 「완료된 듯」은 LIKELY_DONE). `dueDate` 는 형식뿐 아니라 실제 달력 날짜인지도 본다(2026-02-30 거절).
- **멱등**: `accept_mail_todo` 가 409 를 받으면 ACCEPTED 목록, 없으면 DONE 목록(자동 완료·「완료된 듯」은 서버가 ACCEPTED 에서 빼고 DONE 에만 싣는다)에서 그 제안의 이슈 키를 찾아 `{issueKey, created:false}` 로 알린다(`create_issue_from_mail` 과 같은 방식). 목록에 없으면(이미 「할 일 아님」 등) 원래 오류를 던진다. 404·400 은 그대로 던진다.
- `projectKey` 를 생략하면 목록 응답의 `defaultProjectKey` 를 쓰고, 그것도 없으면 담지 않고 오류로 알린다.
- **담당 = 호출자**: 서버가 호출자(AI Chat 은 요청자 신원)를 담당자로 이슈를 만든다.
- 반복 회차 쓰기 목록(`RECURRING_RUN_WRITE_TOOLS`)에는 넣지 않는다 — 무인 회차가 사용자 확인 없이 제안을 담거나 「할 일 아님」으로 버리면 되돌리기 어렵다.
- `hints`: `accept_mail_todo` 비파괴·멱등, `complete_mail_todo` 비파괴·비멱등(두 번째는 409), `dismiss_mail_todo` destructive·비멱등(두 번째는 409), 모두 openWorld 아님.
- **노출 등급**: `dismiss_mail_todo` 는 되돌리는 API 가 없지만 `kind: 'write'`(W, destructive 힌트)로 둔다 — 메일·이슈 데이터를 지우지 않고 AI 제안 하나를 거르는 분류라 노출 기준의 I(영구 삭제·밖으로 나감)가 아니고, 기획(WP-2151 완료 기준 12)이 외부 MCP 에서도 할 일 아님을 하도록 정했다. 확인은 destructive 힌트를 읽는 클라이언트와 「요청할 때만」 안내가 맡는다.
- 서버 `instructions` 의 mail 요약에 「to-do suggestions」「accept/dismiss to-dos」를 더했다(2,048자 상한 유지).
- **크기**: 21,951 토큰 → **22,381 토큰(상한 22,400)**. 설명을 줄여 본 뒤의 값이다.

### 메일 별표 (WP-1741)

웹 메일 목록 행의 별·읽기 창 「별표」와 같은 일을 하는 `flag_mail` 을 mail 앱에 둔다. 별표 = 메일 서버 플래그(IMAP `\Flagged`, Outlook Graph `flag`)라 Outlook·휴대폰 메일 앱과 양방향으로 맞는다.

| 동작 | 입력 | 출력 | 서버 |
|---|---|---|---|
| 별표 켜기/끄기 | `messageId`, `flagged`(기본 true — 빠뜨려도 별표를 지우지 않는다) | `'ok'` | `PUT /mail/messages/{id}/flag` 본문 `{flagged}` → 200. 남의 메일이면 404 |

- `mark_mail_read` 와 같은 틀이다 — 짝 도구 대신 `flagged:false` 로 끄고, 원본 메일 서버로 역동기화되므로 `hints` 도 같다(destructive·멱등·openWorld). `tool-annotations.test.ts` 의 openWorld 목록에 들었다.
- `list_mail` 행의 `flagged` 는 `categoryPending` 처럼 true 일 때만 싣는다(대부분 false 라 반복 노이즈). 회신 필요 표시(AI 판정)와 헷갈리지 않게 `list_mail` `needsReply` 설명·`mark_mail_read` 설명의 「AI-flagged」「the AI flagged」를 「AI-marked」「the AI marked」로 바꿨다. `sync_mail` 설명의 「read states」는 「read/star states」(서버 `seenChanged` 가 별표 변화도 센다).
- ai-agent 는 mail-agent 와 반복 회차 쓰기 목록(`RECURRING_RUN_WRITE_TOOLS`)에 싣는다(확인 카드 없이 직접 실행).
- 서버 `instructions` 의 mail 쓰기 요약은 「mark read/unread/star」 — 2,048자 상한을 지키려고 mail 읽기의 「mail and attachments」「replies and issues」를 「mail, attachments」「replies/issues」로 줄였다.
- **크기**: 17,699 토큰(97개) → `flag_mail`(+104) 을 더하고 다른 설명을 줄여 **17,698 토큰(98개, 상한 17,700 그대로)** — WP-1704(18,000) 위로 rebase 한 뒤 합친 값은 100개·약 17,993 토큰(상한 그대로). 줄인 것(뜻·출력 모양·필수 인자·제약은 유지): `list_mail_accounts` 가 이미 말하는 `list_mail` 의 「(accountId from list_mail_accounts)」·`list_mail` 이 말하는 `get_mail` 의 「(id from list_mail)」, 연락처·그룹 도구 4종 공통 문구(`TARGET_HINT`) 「Give exactly one of username (member, from search_members) or externalId (from list_contacts)」→「Exactly one of username (member, search_members) or externalId (list_contacts)」, `idempotentHint:true` 와 같은 뜻인 `mark_notification_read` 의 「already read is fine」, 「a link made by add_issue_relation」이 이미 말하는 `remove_issue_relation` 의 「Not for blocking (link_issues)」, 「my category」와 겹치던 `update_mail_category` 의 「(only for me)」, 그리고 `get_contact_facets`·`list_mail_accounts`·`get_mail_summary`·`get_mail`·`draft_mail_reply`·`draft_issue_from_mail`·`create_issue_from_mail`·`mark_mail_read`(「only when the user asks」→「only when asked」, flag_mail 과 같은 문구)·`restore_mail`·`sync_mail`(「best effort」는 테스트가 지키는 경쟁 구간 안내라 남김) 문장 압축. `create_event` 의 「each call creates a new one」은 한때 뺐다가 중복 생성 경고라 되살렸다.

### 별표 메일 모아 보기 (WP-1742)

웹 메일 「별표」 폴더와 같은 목록을 `list_mail` 의 선택 입력 `flagged` 로 낸다(새 도구 없음).

- `flagged:true` → 서버 `GET /mail/accounts/{id}/messages?flagged=true`. 그 계정의 모든 메일함(휴지통 제외)에서 별표 메일을 최신순으로 모은다. `query`·`unreadOnly`·`limit` 은 함께 쓰이고 `folder`·`category`·`needsReply` 는 서버가 무시한다. 없거나 false 면 쿼리에 싣지 않는다(지금과 같다).
- 행에 원래 메일함 이름 `folderName` 이 실린다. `toMailListItem` 은 제거 목록 방식이라 따로 손대지 않아도 그대로 나간다.
- ai-agent mail-agent 안내에 「별표한 메일 목록은 `list_mail(accountId, flagged=true)`」를 더했다.
- **크기**: 100개·17,993 토큰 → `flagged` 입력(설명 「starred, all folders; ignores folder/category/needsReply」)을 더하고 다른 설명을 줄여 **100개·18,000 토큰(상한 18,000 그대로)**. 한때 줄였던 안내 — `update_external_contact` 의 「A name+email clash fails with a duplicate warning: retry with force:true only after the user confirms」, `update_project_meta` 의 「(no-op if already)」, `get_event` 의 「external (synced from an external calendar)」 — 는 행동 안내라 되살렸다(그 뒤 WP-2983 에서 목록 응답에도 `external` 이 실리게 되어 이 힌트를 `list_events` 설명으로 옮겼다). 대신 줄인 것(뜻·제약 유지): 연락처·그룹 도구 4종 공통 문구(`TARGET_HINT`) 의 「username (member, search_members)」→「username (search_members)」(search_members 가 구성원임을 말한다), `list_events` 의 「Recurring events appear per occurrence, with masterEventId and occurrenceDate」→「Recurring: one item per occurrence (masterEventId, occurrenceDate)」, `list_drive_trash` 의 「driveFileId (file) or folderId (folder)」→「driveFileId or folderId」, `update_comment` 의 「not even project OWNER」→「not even OWNER」, `get_project` 의 「relationTypes (issue link types)」→「(link types)」, `list_mail` 의 「flagged:true = starred」→「flagged = starred」.

### 드라이브 최근·별표 (WP-1700)

웹 드라이브의 「최근」·「별표」(WP-1699·WP-1698)를 AI 도 쓰게 한다. 기획(WP-1697)의 네 도구를 둘로 합쳤다(2026-11-18 dh.yang 결정).

| 도구 | 입력 | 출력 | 서버 |
|---|---|---|---|
| `list_my_drive_files` | `view`(`recent`\|`starred`), `limit?`(1~50, recent 전용), `cursor?`(앞 응답의 `nextCursor`). null = 생략 | `{items, hasMore?, nextCursor?}`(`cursorPageView`). recent 행: `driveFileId`·`name`·`mimeType`·`sizeBytes`·`spaceId`·`spaceName`·`parentFolderId?`(상위 폴더)·`path?`(상위 폴더 이름을 `/` 로 이음)·`lastAction`(OPEN\|UPLOAD\|NEW_VERSION)·`lastAt`·`starred`. starred 행: `kind` 와 `driveFileId`(파일) 또는 `folderId`(폴더), 그 밖의 서버 필드(`parentFolderId`·`path`·`starredAt` 등, 값이 없는 키는 생략) | `GET /drive/recent?cursor&limit`(limit 1~50, 기본 50) · `GET /drive/starred?cursor`(50건 고정 쪽) |
| `star_drive_item` | `driveFileId` 또는 `folderId`(정확히 하나), `starred` | `'ok'` | `PUT`·`DELETE /drive/stars` 본문 `{kind, id}`(204, 멱등). 볼 수 없거나 없는 항목의 PUT 은 404, DELETE 는 늘 성공 |

- core `fileId` 는 두 뷰 모두 뺀다(#840). 시각(`lastAt`·`starredAt`·`updatedAt`)은 `toSeoulIso` 로 +09:00 을 붙인다. 뷰는 `drive-view.ts` 의 `toDriveRecentView`·`toDriveStarredView`.
- 서버 「별표」 목록에는 limit 이 없어 `limit` 을 recent 에만 보낸다 — 도구가 잘라 내면 서버 `nextCursor` 와 어긋나 건너뛴 항목이 생긴다. 빈 `cursor` 는 첫 쪽과 같아 보내지 않는다.
- `star_drive_item` 은 서버 계약 `{kind, id}` 대신 다른 드라이브 쓰기 도구(`restore_drive_item`·`rename_drive_item` 등)와 같은 `driveFileId`·`folderId` 를 받는다(파라미터 명명 규칙 1 — 맨 이름 `id` 입력 금지). 핸들러가 `{kind, id}` 로 옮긴다. hints 는 `watch_issue`·`react` 와 같이 destructive(빼기 갈래)·멱등.
- 기록 주체: AI 신원으로 `read_file`(source drive)을 부르면 AI 의 「최근」에 남는다(서버 WP-1699 동작, 도구 변경 없음).
- ai-agent 는 drive-agent 와 반복 회차 목록(읽기 `RECURRING_RUN_TOOLS`, 쓰기 `RECURRING_RUN_WRITE_TOOLS`)에 싣는다.
- **크기**: 18,000 토큰(100개, WP-1742 뒤) → **18,296 토큰(102개)**. 새 도구 2종(181·116)으로 늘어 상한을 18,000 → 18,300 으로 올렸다(2026-11-18 dh.yang 승인). drive 15 → 17개(앱당 상한 19 그대로).

### 이슈 워크플로우 (WP-1988)

- 실행 3종은 `issue` 앱, 정의 3종은 `project` 앱이다. 입력은 사람이 읽는 값(issueKey·워크플로우 이름·username)이고 서버 id 는 도구가 푼다. 응답에 숫자 사용자 id 를 싣지 않는다 — 사람은 `{username, name}`.
- `get_issue_workflow`(read): 이슈의 실행 상태 — 현재 노드·결과 후보·지나온 경로·남은 노드·`revision`(이동 때 `expectedRevision` 으로 넘긴다). `instructions: false` 면 `currentNode.instructions`(노드 지시 전문)를 뺀다 — 상태만 볼 때(WP-3058).
- `start_issue_workflow`(write, 멱등 아님): 이슈에 워크플로우를 시작한다. `workflowName` 을 생략하면 켜진 게시본이 하나일 때 그것을 쓰고, 여럿이면 이름 목록과 함께 거절한다. 선택 `startNode`(노드 키)·`assignees`(username) 를 주면 그 단계에서 그 담당으로 시작한다(시작 규칙 밖 단계는 프로젝트 관리자만, assignees 는 서버 호출 전에 id 로 푼다).
- `move_issue_workflow`(write, 멱등): 현재 노드(`fromNode`)에서 결과(`outcome`)로 이동한다. 필수 출력·코멘트·다음 담당(username)을 주고 `expectedRevision` 이 어긋나면 `WORKFLOW_STALE`. 공백뿐인 `comment` 는 본문에서 뺀다. 멱등 키는 `issueKey:fromNode:revision:outcome`. `runId`(get_issue_workflow 의 값)를 주면 그 실행을 겨눈다. 응답의 `context._qa`(질문·답 기록)는 `askedBy`·`answeredBy` 를 `{username, name}` 으로, 본문의 `<@id>` 를 `@이름(username)` 으로 풀고 못 찾은 사람은 칸을 빼거나 `@(알 수 없는 사용자)` 로 둔다(get·start 도 같다).
- `reassign_issue_workflow`(write, 멱등, WP-2242): 진행 중 노드의 담당만 바꾼다(노드는 그대로). `nodeKey`·`expectedRevision`·`assignees`(username, 비울 수 없음)·선택 `comment`·`runId`(주면 지금 실행과 다를 때 서버를 부르지 않고 거절). 관리 권한이 없으면 403 `WORKFLOW_NOT_MANAGER`, 그사이 바뀌면 409 `WORKFLOW_STALE`.
- `list_my_workflow_turns`(read, WP-2242): 내가 노드 담당인 활성 노드. `nodeType`(`human_task`·`agent_task` — 생략하면 AI 는 `agent_task`, 사람은 `human_task`, WP-2814)·`projectKey` 로 좁힌다. 숫자 id 는 싣지 않는다.
- `get_workflow`(read): `name` 을 생략하면 목록, 주면 초안 YAML·문제 줄(`줄:열 [SEVERITY CODE] 메시지`)·게시본(초안과 다를 때만 `publishedYaml`)·`draftUpdatedAt`. 이름이 대소문자만 다른 여럿이면 정확한 이름을 달라고 거절한다. 큰 초안은 `outline: true`(구역·key 별 줄 범위)나 `path: "<구역>[.<key>[.<칸>]]"`(그 블록 원문·시작 줄)로 일부만 읽는다 — 둘을 함께 주면 거절(WP-2232).
- `validate_workflow`(read): 저장하지 않고 YAML 을 검증해 `ok`·문제 줄을 돌려준다. `yaml` 대신 `fileId`(`upload_file` 로 올린 UTF-8 텍스트 파일)도 받는다 — 둘 중 하나만(WP-2228: 137KB 급 정의를 한 번의 도구 인자로 쓰기 어려워서). 서버 `GET /staged-files/{fileId}/text` 가 내가 올린 살아 있는 임시 파일만 읽어 주고(남의·없는·만료 파일은 같은 400) 파일은 소비하지 않아 검사 뒤 저장에 같은 fileId 를 다시 쓸 수 있다.
- `update_workflow`(write, 멱등 아님): 이름으로 초안을 저장한다(없는 이름이면 만든다). `newName`(최대 100자)을 주면 `name`(지금 이름)의 워크플로우 이름만 바꾸고 초안·게시 이력은 그대로다(WP-3326) — 저장·게시·담당·`migrateRuns` 관련 칸과 함께 주면 거절하고, 없는 이름이면 만들지 않으며, 겹치는 이름은 서버가 400 `WORKFLOW_NAME_TAKEN` 으로 거절한다. `yaml` 대신 `fileId` 도 받는다(`validate_workflow` 와 같다 — 전체 교체, `yaml`·`fileId`·`edits` 중 하나만). `expectedDraftUpdatedAt`(get_workflow 의 `draftUpdatedAt`)을 주면 초안 저장에 넘겨, 그사이 남이 바꾼 초안을 덮지 않게 서버가 409 `WORKFLOW_DRAFT_CONFLICT` 로 거절한다. `publish: true` 면 오류가 없을 때 게시하며 프로젝트 관리 권한(`project:manage`)이 필요하다. 게시에는 방금 저장한 초안의 `draftUpdatedAt` 을 `expectedDraftUpdatedAt` 으로 넘겨, 그사이 다른 사람이 초안을 바꿨으면 서버가 409 `WORKFLOW_DRAFT_CONFLICT` 로 거절한다(오류는 그대로 던진다). 422 `WORKFLOW_INVALID` 는 문제 줄을 오류 문장에 붙여 던진다. `yaml` 은 전체 교체이고, 일부만 고칠 땐 `edits`(최대 20개, `set`·`remove`·`replace`, 원자적 — 실패하면 `failedEdit <i>` 로 아무것도 저장하지 않는다)를 `expectedDraftUpdatedAt` 과 함께 준다. 텍스트를 도구에서 잘라 끼워 편집 구간 밖 줄은 바이트 그대로다(`set` 은 바꾼 값 줄의 끝 주석까지 바꾼다). 블록 끝의 깊은 꼬리 주석은 다음 내용 줄이 같은 최상위 구역 안의 key(열 > 0)면 그 key 의 머리 주석으로 남기고, 최상위 key·파일 끝이면 그 블록 몫이라 `remove`·`path` 읽기에 함께 들고 `set` 도 함께 교체한다. `yaml`·`edits` 로 기존 워크플로우의 노드가 절반 이하로 줄면 `confirmShrink: true` 없이는 거절한다(새 yaml 이 파싱되지 않으면 검사하지 않는다). 응답에는 새 `draftUpdatedAt` 과, `edits` 일 때 edit 마다 바뀐 줄 문맥 `changed` 가 실린다(WP-2232).

### 응답 크기 — 정리 뷰

서버 DTO 를 그대로 내보내지 않고 LLM 이 판단에 쓰는 필드만 남긴다(WP-353). 화면(웹)이 쓰려고 서버가 실어 보내는 값(색·아바타용 이름·읽음 워터마크·내부 헤더 id)과 행마다 반복되는 값(채널 id·null·`false`·`0`)이 토큰의 대부분을 차지하기 때문이다. 원칙:
- **허용 목록이 아니라 제거 목록**이다(`compact.ts` 의 `omitKeys`). 서버에 새 필드가 생겨도 조용히 사라지지 않는다.
- 값이 없는 키(null·빈 배열)는 `dropEmpty` 로 생략한다. 키가 없다 = 값이 없다. 반복되는 기본값(`unreadCount:0`·`archived:false`·`deleted:false`)도 같은 뜻으로 생략하고 설명에 적는다.
- 가공은 도구 핸들러에서만 한다(rest-client 는 raw). 같은 서버 DTO 를 내보내는 도구는 모두 같은 뷰를 쓴다.
- 코멘트·이력처럼 길어지는 하위 목록은 최근 N건만 싣고, 잘리면 빠진 개수(`commentsOmitted`·`historyOmitted`)를 알린다. 더 읽는 방법(`allComments`)을 설명에 적는다. 응답이 AI 도구 결과 한도를 넘는 경우를 위해 줄여 읽는 옵션도 둔다(WP-1494: `get_issue_detail` 의 `comments`·`history`·`bodyMaxChars`, `list_issues` 의 `fields`) — 옵션이 없으면 응답은 그대로이고, 잘랐으면 그 사실(`commentsOmitted`·`historyTotal`·`bodyTruncated`·`bodyLength`)을 알린다.
- 메일 본문은 평문 `bodyText` 하나다. 평문이 비어 있고 HTML 만 있으면 `html-text.ts` 의 `htmlToText` 로 바꿔 채운다.

## 노출 기준 (WP-347)

외부 MCP(workplace-mcp)에 어떤 작업을 도구로 내놓을지는 부작용의 등급 R/W/I/N 으로 정한다. 등급은 `kind`·`hints` 로 코드에 드러난다.

| 등급 | 뜻 | 코드 표현 | 외부 MCP |
|---|---|---|---|
| R | 읽기 | `kind: 'read'` | 노출 |
| W | 되돌릴 수 있는 쓰기 | `kind: 'write'` + `hints`. 덮어쓰거나 지우면 `hints.destructive: true` | 노출. 확인은 annotation 을 읽는 클라이언트에 맡긴다 |
| I | 되돌릴 수 없음(영구 삭제)·워크스페이스 밖으로 나감(메일 발송·외부 공유 링크) | `kind: 'destructive'` | **노출하지 않는다.** AI Chat 에서만 `propose_*` 확인 카드로 한다 |
| N | 다른 사람에게 알림이 간다 | 별도 필드 없음. R/W 등급 위에 얹는 표시다 | 알림 여부를 **입력**으로 받는다. 해당 도구를 만들 때 적용한다. 예: `create_event`·`update_event` 의 `notify`(false 면 초대 알림을 보내지 않는다, WP-348). 프로젝트 멤버 추가·채널 초대(WP-349)는 서버가 인박스·푸시 알림을 만들지 않아(상대 화면 목록 갱신 신호뿐) 입력이 없다 |

- `kind`(노출 여부)와 `hints`(연산 성격)는 별개 축이다(WP-342). I 는 `kind` 로 막고, W 가 덮어쓴다는 사실은 `hints` 로 알린다.
- **elicitation 에 기대지 않는다.** Claude.ai 지원이 확인되지 않았고 2026-07-28 스펙에서 MRTR 로 바뀐다. 확인은 클라이언트의 annotation 처리와 `propose_*` 확인 카드가 맡는다.
- **계속 빼 둘 것**: 메일 발송, 영구 삭제, 외부 공유 링크, 구성원 권한 변경. 권한 부여도 권한 변경이라 `add_project_member` 는 MEMBER 로만 추가하고, OWNER 로 들이는 것은 확인 카드(`propose_add_project_member`)만 한다(WP-349).

### AI Chat 과의 관계

- 같은 작업은 실행 경로마다 도구를 하나만 둔다. AI Chat 은 확인 카드(`propose_*`), 외부 MCP 는 직접 실행 도구다. assistant·subagent 에 둘을 함께 싣지 않는다.
- 공유 도구를 바꾸면 subagent `agent.md`, 라우터 프롬프트, `TOOL_LABELS`(웹 `LEGACY_TOOL_LABELS` 포함), ai-driven-agent-inspector 회귀 점검까지 함께 고친다.
- AI Chat 라우터는 직접 쓰는 도구(읽기·`show_*`·알림·첨부 읽기)만 싣는다(ai-agent `ASSISTANT_ROUTER_TOOLS`, Claude 경로, WP-351). 쓰기·`propose_*` 는 담당 subagent 에만 둔다. assistant 프로필에 도구를 더하면 라우터 목록이나 담당 subagent frontmatter 중 한 곳에 넣는다 — 어느 쪽에도 없으면 `subagent-loader.test.ts` 가 실패한다.

### 도구 수와 정의 크기 (WP-340 웨이브 5)

- 새 도구보다 기존 도구의 파라미터 확장을 먼저 한다. 읽기는 상세 도구의 옵션으로 넣는다. 첨부 읽기는 `read_file` 하나로 모은다. 읽기와 쓰기는 한 도구에 섞지 않는다.
- 외부 MCP 클라이언트는 연결한 서버의 도구 정의를 매 대화에 전부 싣는다. 그래서 상한을 개수(예전 85개)가 아니라 **크기와 앱 단위**로 둔다(2026-10-13 사용자 결정). `tool-naming.test.ts` 가 강제한다.
  - 기본 연결(`/mcp`, destructive 제외)의 **도구 정의 크기 ≤ 22,550 토큰**(아래 근사식). 올린 이력 전체(날짜·승인)는 `tool-naming.test.ts` 의 `DEFINITION_TOKEN_CAP` 주석이 원본이다 — 16,700 뒤로 WP-933·WP-944(16,900), WP-888(17,000), WP-719(17,200), WP-1238(17,300), WP-1494(17,400), WP-1523(17,550), WP-1681(17,700), WP-1704(18,000), WP-1700(18,300), WP-1766(18,450), WP-1816(18,550), WP-1988(19,350 → 리뷰 후속 19,400)이 올렸다(이후 이력은 `tool-naming.test.ts` 주석 — WP-1988 뒤 WP-2232·2247·2246·2242·2315·2340 을 거쳐 WP-2356 이 21,950·앱당 27, WP-2444 가 22,150·앱당 28, WP-2396 이 22,550 로 올렸다). WP-377 A2A 상태 정렬로 15,000 에서 16,000 으로 올렸고(2026-10-14 사용자 승인 — `report_agent_work` 상태가 6종에서 10종으로 늘어 enum·설명이 커졌기 때문), WP-800 대기열 이슈 가져가기 도구(`claim_issue`)로 16,500 으로 올렸다(2026-10-22 사용자 승인). WP-887 이슈 관계 도구 2종으로 16,700 으로 올렸다(2026-10-24 사용자 승인).
  - **앱당 도구 28개 이하**(WP-2444 가 `update_review_notes` 로 issue 를 28개로 만들며 27 에서 올렸다. 그 전 WP-2356 이 `create_issue_template` 으로 27개로 만들며 26 에서 올렸다 — 이력은 `tool-naming.test.ts` 의 `APP_TOOL_CAP` 주석. 그 전 WP-1988 이 워크플로우 실행 도구 3종으로 issue 를 22개로 만들며 19 에서 올렸다 — 무인 세션 결정, 검토 때 dh.yang 확인 요청). 여러 앱에 속한 도구는 각 앱에서 센다. WP-800 이 `claim_issue` 로 issue 앱을 15 → 16개로 늘리며 15 에서 올렸다(2026-10-22 사용자 승인). WP-887 이 `add_issue_relation`·`remove_issue_relation` 으로 18 까지 올렸다(2026-10-24 사용자 승인). WP-719 가 `add_issue_chat` 으로 19 까지 올렸다(2026-10-27 사용자 승인).
  - 지금(WP-2396 리뷰 후속 — 할 일 도구 설명을 고치고 상한 안에 맞춰 줄임) 기본 연결의 정의 크기는 22,549 토큰(상한 22,550)이고 issue 는 28개·mail 은 15개다. 그 앞(WP-2444)은 22,114 토큰(상한 22,150)·issue 28개, 그 앞(WP-2356)은 21,901 토큰(상한 21,950)·issue 27개였다. 그 앞(WP-1988)은 약 19,357 토큰(상한 19,400)이고 issue 는 22개였다. 그 앞(WP-1700)은 102개·18,296 토큰(상한 18,300)이고 drive 는 17개였다 — 위 「드라이브 최근·별표 (WP-1700)」. 그 앞(WP-1742)은 100개·18,000 토큰(상한 18,000)이었다 — 「일정 회의록 노트 (WP-1704)」·「메일 별표 (WP-1741)」·「별표 메일 모아 보기 (WP-1742)」. 그 아래는 옛 이력이다.
  - WP-800 때 기본 연결은 90개·16,153 토큰(상한 16,500, 여유 347)이고 issue 는 16개, drive·messaging 은 15개로 꽉 찼다. 직전(WP-450)은 89개·15,737 토큰(상한 16,000)이었다. 아래는 WP-450 때까지의 이력이다: issue·drive·messaging 은 15개로 꽉 찼다(WP-373 이 `get_issue_chat` 으로 issue 를 14→15개로 채웠고, WP-421 은 구독·리액션을 하나씩으로 합쳐 `upload_file` 자리를 만들었다). 새 도구는 같은 앱 도구를 합치거나 기존 설명을 그만큼 압축해야 들어간다(WP-369 는 이름변경·이동을 합치고 `read_file`·드라이브 설명을 줄였다). WP-377 은 `report_agent_work` 를 넣으려고 다른 도구 설명을 줄였고(`idempotentHint` 생략 포함), 상한을 올린 뒤 일부를 되살렸다. 덜어낸 것: 출력 필드 나열(`get_project`·`list_user_groups`·`list_channels`·`open_dm`·`add_issue_dependency`, `list_projects` 의 빈 키 생략 안내)·반환 설명 반복(`create_issue`·`create_external_contact`·`update_channel_message`)·파라미터 예시(`parent`), 오류 메시지가 알려 주는 문구(`create_project`·`create_project_meta` 의 이름 충돌, `create_user_group` 의 형제 이름, `get_member` 의 not found, `get_mail_summary` 의 AI 미설정, `create_issue_from_mail` 의 "unknown ones fail"), `add_project_member`·`add_channel_member` 의 "목록에 그냥 나타난다" 꼬리("Not notified" 는 남김), `list_wiki_spaces` 의 "search_wiki 는 페이지만 찾는다", `get_contact_facets` 의 "pick from this list", `update_wiki_page`·`sync_mail` 의 문장 압축. **되살린 것**(상한 상향 뒤): `create_project` 의 "Nobody is notified", `get_home_overview` 의 "(may lag)", `list_issues`·`create_issue` 의 "실패 시 허용 값을 나열한다", `update_event` 의 "(recurrenceRule:null ends recurrence)", `report_agent_work` 의 `note` 설명("one-line status; \"\" clears"). `get_issue_detail` 의 "watchers lack kind" 와 `search_members` 의 "username 을 넘기라(숫자 id 아님)" 도 최종 리뷰에서 되살렸다. `report_agent_work` 상태는 A2A 1.0 어휘다 — 입력 11종: `WORKING`·`INPUT_REQUIRED`(질문 직전)·`AUTH_REQUIRED`(자격·권한 필요)·`BLOCKED`·`PAUSED`·`REVIEW`·`SCHEDULED`(다음 회차 대기 — `nextRunAt` 을 함께 보낼 수 있는 유일한 상태, WP-450) 와 종료 4종 `COMPLETED`·`FAILED`·`CANCELED`·`REJECTED`(보고하면 기록이 끝난다). 옛 `ENDED` 는 없다. `WAITING` 은 WP-377 때 없앤 옛 이름(지금의 `INPUT_REQUIRED`, 배포된 적 없음)을 WP-1024 에서 「대기 중」(다른 사람·AI 의 차례)으로 다시 쓴다. 손댄 앱: issue·project·calendar·wiki·mail·member·messaging·contacts·home.
- **측정 대상은 실제로 나가는 tools/list** 다. workplace-mcp 는 tools/list 응답을 `toolDefinition()` 출력으로 바꿔 끼우고, 상한 테스트는 같은 함수로 잰다(`toolDefinitionsSize`). 둘이 같다는 것은 workplace-mcp `integration.test.ts` 왕복 테스트가 고정한다.
- **토큰 근사식**(`estimateTokens`): 한글(음절·자모) 1자 = 1토큰, 나머지(영문·숫자·JSON 구두점) 3.5자 = 1토큰, 합을 올림. 직렬화는 `JSON.stringify(tools/list 의 tools 배열)` 이다. 토크나이저가 아니라 비교용 고정식이다 — 식을 바꾸면 상한의 뜻도 바뀐다.
- `toolDefinition()` 이 SDK 기본 변환에서 걷어내는 것(의미 없는 반복):
  - 도구마다 붙던 `$schema`, `execution`(`taskSupport` 기본값이 스펙상 "forbidden" 이라 같은 뜻), `annotations.title`(최상위 `title` 과 같은 값 — 옛 클라이언트용 중복).
  - 정보 없는 제약: `.int()` 의 안전 정수 경계(±2^53−1), id 의 `exclusiveMinimum: 0`, 문자열의 `minLength: 1`, `z.record(z.string(), …)` 의 `propertyNames: {type:"string"}`(JSON 객체 키는 늘 문자열). 검증은 zod 가 그대로 하므로 어기면 오류가 난다. 일부러 건 범위·길이(`maximum: 100`, `maxLength: 200` 등)는 남는다.
  - 날짜 정규식 `pattern: "^\d{4}-\d{2}-\d{2}$"` 는 같은 뜻의 `format: "date"`(JSON Schema 의 RFC 3339 full-date = yyyy-MM-dd)로 바꿔 내보낸다. 검증은 zod 정규식 그대로다.
  - `nullAsOmitted()` 로 만든 입력의 null 갈래(`anyOf:[T,{type:'null'}]` → `T`).
  - **스펙 기본값과 같은 힌트**: MCP 스펙의 annotations 기본값은 `readOnlyHint:false`·`destructiveHint:true`·`idempotentHint:false`·`openWorldHint:true` 다. 정의에서는 쓰기 도구의 `readOnlyHint:false`·`idempotentHint:false`·`destructiveHint:true` 를 뺀다(destructiveHint:true 생략은 웨이브 5 크기 여유 확보 결정). 빠진 힌트는 스펙상 기본값과 같고, 힌트를 못 받은 클라이언트는 도구를 "파괴적일 수 있음"으로 다룬다(보수적인 쪽) — 그래서 어떤 도구도 덜 보호되지 않는다. 기본값과 다른 값(`destructiveHint:false`, `openWorldHint:false`, `readOnlyHint:true`, `idempotentHint:true`)은 남는다 — 파괴적이지 않은 쓰기에는 `destructiveHint:false` 가 반드시 실린다. 의미 원본은 그대로 `toolAnnotations()`(ai-agent 경로·`tool-annotations.test.ts` 표)이고, 생략은 직렬화 단계에서만 한다 — 정의의 annotations 를 스펙 기본값으로 채우면 `toolAnnotations()` 와 같다는 것을 `tool-definitions.test.ts` 가 모든 도구에서 확인한다.
- **null 허용**: 모델은 쓰지 않는 인자를 null 로 채워 보내기도 한다(WP-346 `read_file`). "null = 생략" 인 선택 입력은 `nullAsOmitted(schema)` 로 만든다 — 검증은 `.nullish()` 그대로(SDK 가 shape 로 검증해 null 을 받는다), 정의에서만 null 갈래를 숨긴다. null 에 "비우기" 뜻이 있는 입력(`update_issue` 의 `parent`·`milestone`, `update_event` 의 `description` 등)에는 쓰지 않는다 — 그 null 은 모델이 알아야 한다. 설명(`.describe`)은 표식 전에 붙이는 것을 권한다(뒤에 붙여도 부모를 따라가 찾는다). `tool-definitions.test.ts` 와 workplace-mcp `integration.test.ts` 가 null 왕복을 고정한다.
- ai-agent 경로(Claude SDK 인-프로세스·opencode stdio)는 SDK 기본 변환을 그대로 쓴다. 상한 대상이 아니다.

### 도구 설명 쓰는 법 (WP-340 웨이브 5)

- 도구 설명과 파라미터 `.describe()` 는 **영어**로 쓴다. 사용자가 쓰는 한국어 제품 용어는 괄호로 함께 적는다: `issue (이슈)`, `wiki page (노트)`, `cycle (사이클)`, `drive (드라이브)`, `inbox (인박스)`. 화면 라벨(`TOOL_LABELS`·`title`)·도구 결과·오류 메시지·코드 주석은 한국어 그대로다. 서버 `instructions`(`TOOL_APP_GUIDES`, workplace-mcp `instructions.ts`)도 영어다.
- 번역하지 않고 코드(핸들러·`rest-client.ts`·서버 엔드포인트)에서 쓴다: 무엇을 하는지, 입력의 뜻과 출처(어느 도구 출력의 어느 값인지), 출력 모양, 페이지·잘림, 부작용(알림·외부 동기화·AI 담당자 실행), 실패 동작.
- 스키마가 이미 말하는 것(기본값 `default`, 범위 `maximum` 등)은 설명에 되풀이하지 않는다. 같은 사실은 도구 설명과 파라미터 설명 중 한 곳에만 쓴다.
- 페이지 안내는 같은 문형을 쓴다: `If hasMore, pass nextCursor as cursor …, or say the list is partial.` / 잘림은 `truncated:true means more may exist and there is no next page: …`.

## 도구 명명 규칙 (WP-347)

형식은 `동사_명사[_한정어]` snake_case 다. 길이는 Anthropic API 도구 이름 상한 64자에서 클라이언트가 붙이는 접두를 뺀 만큼이다.

- **공유 도구(외부 MCP 로 나감)는 27자 이내**: 가장 긴 접두인 genia-works 플러그인 연결 `mcp__plugin_genia-works_genia-works__`(37자)를 뺀 값이다(WP-419). 직접 등록 접두 `mcp__genia-works__`(18자)는 이보다 짧다.
- **ai-agent 전용 도구는 46자 이내**: ai-agent 안의 `workplace` 서버(`mcp__workplace__` 16자)로만 나간다.

`tool-naming.ts` 의 `toolNameViolations(name, maxLength)` 가 형식·길이·금지 접두를 검사한다(상한은 인자로 고른다 — 기본값이 없다).

| 구분 | 접두 | 쓰임 |
|---|---|---|
| 조회 | `list_` | 여러 건 |
| | `get_` | 한 건 |
| | `search_` | 검색어로 찾기 |
| | `read_` | 본문 읽기 |
| 쓰기 | `create_` / `update_` | 독립 리소스 |
| | `add_` / `remove_` | 관계·하위 항목 |
| 상태 짝 | `mark_*_read`, `join_` / `leave_` | 켜고 끄기만 다른 짝은 최종 상태 불리언을 받는 도구 하나로 둔다(`watch_issue` 의 `watching`, `react` 의 `reacted`, `link_issues` 의 `linked`, WP-421·WP-812) |

- `edit_`·`save_`·`set_` 은 새로 쓰지 않는다. 여러 건을 돌려주는 도구는 `get_` 이 아니라 `list_` 다.
- 다른 도메인과 겹치는 명사는 도메인 접두를 붙인다. 예: `drive_file`, `drive_folder`, `channel_message`.
- ai-agent 전용 접두: 확인 카드는 `propose_<원 도구명>`(원 도구명에도 위 규칙을 적용해 `propose_set_*` 는 위반이다), 화면 표시는 `show_*`.
- 이름은 바꾸기 어렵다. 외부 사용자는 "항상 허용"을 다시 승인해야 한다. 그래서 기존 이름은 한 번에 정리하고 배포 때 공지한다(WP-360).

### 강제 방식

- 공유 도구는 `tool-naming.test.ts`, ai-agent 전용 도구는 ai-agent `tools.test.ts` 가 모든 이름에 `toolNameViolations` 를 돌린다.
- 아직 따르지 않는 기존 이름은 두 테스트 파일의 예외 배열(`SHARED_NAMING_EXCEPTIONS`, `LOCAL_NAMING_EXCEPTIONS`)에 적혀 있고, 항목마다 바꿀 이슈가 주석으로 달려 있다. 지금은 둘 다 비어 있다(마지막 항목 `get_channel_messages` 는 WP-352 가 `list_channel_messages` 로 바꾸며 비웠다). 예외 이름이 더는 존재하지 않으면 테스트가 실패해 낡은 항목을 지우게 한다.
- `get_` 이 여러 건을 돌려주는지는 기계로 가릴 수 없어, 알려진 도구를 예외 배열에 직접 적는다. 새 도구는 만들 때 `list_` 를 고른다.

## 파라미터 명명 규칙

1. **도메인 접두 id**: 숫자 식별자는 무엇의 id 인지 이름에 드러낸다.
   - 예: `eventId`, `pageId`, `spaceId`, `channelId`, `accountId`, `messageId`, `folderId`, `driveFileId`, `attachmentId`, `externalId`, `commentId`, `notificationId`
   - **출력도 같은 이름**이다(WP-353): 채널 목록·검색·생성은 `channelId`, 드라이브 폴더 목록·검색·생성·이름변경·휴지통은 `folderId`, 이슈·노트·메시지·메일·게시글 첨부는 `attachmentId`(서버의 core file id(메일은 첨부 행 id) — 드라이브 `driveFileId`·채팅 첨부 `fileId` 와 섞이지 않게 이름을 달리했다. 이슈 챗 전용 `read_chat_thread_attachment` 의 `fileId` 는 같은 이슈 첨부를 가리키므로 `read_file` 의 `attachmentId` 와 같은 값이다). 입력 이름과 출력 이름이 어긋나면 모델이 `id` 를 아무 데나 넣는다.
   - `messageId` 는 메일(`get_mail`)과 채팅 메시지(`list_thread_replies`)에서 같이 쓴다. 도구 이름이 도메인을 정하므로 설명에 어느 결과의 id 인지 적는다.
   - 맨 이름 `id` 는 입력 파라미터로 쓰지 않는다. 실행기나 서버가 `id` 를 읽는다면 핸들러가 옮겨 담는다. 예: `propose_update_event` 는 `{ id: eventId }` 로 옮긴다.
2. **같은 것은 같은 이름**: 조회 도구와 쓰기 도구, 표시 위젯이 같은 대상을 같은 이름으로 가리킨다.
   - 프로젝트는 어디서나 `projectKey`, 이슈는 `issueKey`(`WP-12`) 다. 부모 이슈(`create_issue`·`update_issue` 의 `parent`)와 의존성 링크(`blockedBy`·`blocks`)도 번호가 아니라 이슈 키다 — 서버는 같은 프로젝트의 번호만 받아 핸들러가 키에서 번호를 떼어 보낸다(WP-353). 다른 프로젝트 키는 에픽(일반 이슈의 상위, WP-1038)·이니셔티브(에픽의 상위, WP-2512) 상위일 때만 서버가 권한·가시성과 함께 판정해 받거나 거부한다.
   - 서버 DTO 가 `key` 를 읽으면 핸들러가 `{ key: projectKey }` 로 옮기고, 서버가 주는 프로젝트 응답의 `key` 는 출력에서 `projectKey` 로 이름을 바꾼다(`list_projects`·`get_project`·`create_project`·`update_project` — 출력 식별자 이름 = 입력 이름). 이전 클라이언트가 읽던 `key` 는 이 릴리스에서 사라진다(WP-360 공지 대상).
3. **사람은 username**: 사람을 가리키는 입력은 `username` 이다. `assignees` 같은 목록은 username 배열이다. 숫자 `userId` 는 입력으로 받지 않고, 출력에서도 내보내지 않는다(#833). `ownerId`·`updatedBy`·`authorId`·`reporterId`·`invitedByUserId` 같은 사용자 ID 필드도 마찬가지다. 서버가 이름을 함께 주면 `{username, name}`(일정 참석자. `invitedBy` 는 같은 응답의 참석자에서 풀어 쓴다)이나 `authorName` 으로 두고, 이름이 없고 쓸 곳도 없는 값(스페이스·프로젝트 `ownerId`, 노트 `updatedBy`)은 뺀다. `list_contacts` 의 MEMBER 항목은 서버 연락처 요약이 싣는 `username`(숫자 `userId` 는 내보내지 않는다)이고, 메시지 본문의 멘션 토큰 `<@id>` 는 `@이름(username)` 으로 풀어 `mentions[].id` 와 함께 숫자를 없앤다(풀 수 없는 토큰은 `@(알 수 없는 사용자)`). 남은 예외는 둘이고 후속으로 남겼다: `get_wiki_page` 본문과 ai-agent `list_chat_messages` 본문(이슈 챗 메시지)에는 `<@id>` 토큰이 그대로 남는다(풀 멘션 사전이 응답에 없다). `no-user-ids.test.ts` 가 서버 DTO 모양의 목으로 도구 횡단 검사(금지 키·username+id·문자열 안 `<@id>` 토큰)를 하고, `get_wiki_page` 본문만 이유를 적은 명시적 예외 목록으로 둔다(ai-agent 쪽은 이 패키지 밖이라 검사하지 않는다).
4. **구성원과 외부 연락처는 네임스페이스가 다르다**: 구성원은 `username`, 외부 연락처는 `externalId` 를 쓴다. 공용 `id` 필드로 섞어 내보내지 않는다.
5. **이름으로 지정할 수 있으면 이름으로 받는다**: 유형·라벨은 이름(`type`, `labels`)으로 받고 서버나 핸들러가 id 로 해석한다. 모르는 값이면 사용 가능 목록을 담은 오류를 돌려 LLM 이 스스로 고칠 수 있게 한다.
6. **불리언 필터는 의미를 드러낸다**: 예를 들어 `unreadOnly` 다. 서버 쿼리 이름(`unread`)과 다르면 클라이언트가 옮겨 담는다.
7. **자유 텍스트 검색어**: 새 도구는 `query` 를 쓴다.
   - `search_drive`·`list_channels`·`list_issues` 의 `q`, `search_members`·`list_contacts` 의 `search` 는 기존 이름이다.
   - 이 이름들은 ai-agent 의 `show_*` 위젯 params 와 프론트엔드가 공유하므로, 바꿀 때는 위젯 쪽도 함께 바꾼다.
