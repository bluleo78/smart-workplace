package com.workplace.platform.purge;

import static com.workplace.jooq.Tables.*;

import java.util.List;
import java.util.Set;
import org.jooq.DSLContext;
import org.jooq.Table;
import org.jooq.impl.DSL;

/**
 * 테넌트 영구 삭제 시 데이터를 지우는 순서(자식 → 부모). 각 테이블을 대상 테넌트 GUC 아래에서 {@code DELETE ... WHERE tenant_id = ?} 로
 * 비운다.
 *
 * <p>FK CASCADE 전환 대신 명시 목록을 쓰는 이유: RLS 아래에서 실행되어 다른 테넌트 행에 닿을 수 없고, RESTRICT FK (issue.type_id,
 * email_message.content_id, email_attachment.content_attachment_id)의 연쇄 순서 문제를 피한다. 목록 누락·순서 오류는
 * TenantPurgePlanGuardTest 가 카탈로그와 대조해 잡는다.
 */
public final class TenantPurgePlan {

  private TenantPurgePlan() {}

  /**
   * tenant FK CASCADE 또는 purge_tenant() 가 처리하므로 목록에서 제외(app_tenant 는 membership DELETE 권한 없음).
   * agent_api_key 는 Works 자동 발급 키만 tenant_id 를 갖고 tenant FK CASCADE 로 지워진다(V250, WP-1253) — 관리자 발급
   * 키(tenant_id NULL)는 AI 와 함께 purge_tenant() 가 정리한다. oauth_connection 은 비-RLS 글로벌 표로 tenant FK
   * CASCADE 가 지우고, 그 연결에 딸린 인가 코드·토큰(oauth_authorization_code·oauth_token)은 connection FK CASCADE 로
   * 함께 지워진다(V299, WP-1685) — oauth_client 는 tenant_id 가 없다.
   */
  public static final Set<String> EXCLUDED =
      Set.of("membership", "user_api_token", "agent_api_key", "oauth_connection");

  /**
   * tenant_id 컬럼을 가진 public 스키마 BASE TABLE 이름 카탈로그 쿼리. information_schema 는 현재 롤에 권한 있는 테이블만 보여 누락을
   * 숨길 수 있어 pg_class/pg_attribute 로 읽는다. 서비스·가드 테스트·격리 테스트가 같은 SQL 을 쓰도록 한 곳에 둔다.
   */
  public static final String TENANT_TABLES_SQL =
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
          + "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped "
          + "WHERE n.nspname = 'public' AND c.relkind = 'r'";

  /** 카탈로그상 tenant_id 를 가진 모든 테이블 이름(EXCLUDED 포함, 정렬 없음). */
  public static List<String> tenantTableNames(DSLContext dsl) {
    return dsl.fetchValues(TENANT_TABLES_SQL).stream().map(Object::toString).toList();
  }

  public static final List<Table<?>> ORDER =
      List.of(
          // 이슈 컨텍스트 채팅·알림·읽음 (issue 를 참조)
          CHAT_MESSAGE_ATTACHMENT,
          CHAT_MESSAGE,
          CHAT_THREAD_MEMBER,
          CHAT_THREAD,
          NOTIFICATION,
          THREAD_READ_STATE,
          // 이슈 하위 → 이슈 → 프로젝트 하위 → 프로젝트 (issue.type_id·status_id RESTRICT 때문에 issue 가
          // issue_type_def·project_status 보다 먼저)
          ISSUE_DEPENDENCY,
          // 관계·외부 링크(WP-887)는 issue·issue_relation_type 을 참조 — 이슈보다 먼저 지우고 유형은 그 뒤에 둔다(type_id
          // RESTRICT).
          ISSUE_RELATION,
          ISSUE_EXTERNAL_LINK,
          // 구성요소 연결(WP-933)은 issue·project_component 를 참조 — 이슈보다 먼저 지우고 구성요소는 프로젝트 앞에서 지운다.
          ISSUE_COMPONENT,
          // 버전 연결(WP-888)은 issue·project_version 을 참조 — 이슈보다 먼저 지우고 버전은 프로젝트 앞에서 지운다.
          ISSUE_VERSION,
          ISSUE_LABEL,
          // 이슈 템플릿(WP-2310) — 연결 표가 템플릿·라벨을 참조하므로 라벨(LABEL)·유형(ISSUE_TYPE_DEF)보다 먼저 지운다.
          ISSUE_TEMPLATE_LABEL,
          ISSUE_TEMPLATE,
          ISSUE_ASSIGNEE,
          ISSUE_WATCHER,
          ISSUE_CYCLE,
          ISSUE_FIELD_VALUE,
          ISSUE_HISTORY,
          ISSUE_WORKLOG, // 작업 기록(WP-2306) — issue 를 참조하므로 이슈보다 먼저
          ISSUE_DEV_LINK, // GitLab 개발 연결(WP-2340) — issue·project 를 참조하므로 이슈보다 먼저
          ISSUE_COMMENT_REACTION,
          ISSUE_COMMENT,
          ISSUE_ATTACHMENT,
          ISSUE_BODY_IMAGE,
          WORK_PROFILE,
          ISSUE_AI_SUMMARY,
          AGENT_WORK_EVENT,
          AGENT_WORK,
          AGENT_SERVER_RUN, // 서버 AI 의 도는 이슈 실행(WP-1986) — issue·user 를 참조(CASCADE)
          ASSISTANT_LIMIT_WAIT, // 비서 자격의 사용 한도 대기(WP-2108) — 자격·user 를 참조(CASCADE)
          // 개인 비서 로그인 만료 알림 발송 이력(WP-2175) — 자격을 참조하는 쪽은 CASCADE(V354)라 자격을 지우면 함께 지워지지만,
          // tenant 는 여전히 NO ACTION 라 purge_tenant() 가 테넌트 행을 지우기 전에 비워야 한다(목록 누락은 가드가 카탈로그로 잡는다).
          ASSISTANT_LOGIN_NOTICE,
          // 반복 AI 작업(WP-989)은 issue 를 참조(CASCADE)하지만 목록 가드가 tenant_id 테이블을 빠짐없이 요구하므로 이슈 앞에 둔다.
          ISSUE_RECURRENCE,
          // 워크플로우 일정 회차(WP-2185) — project·issue·workflow 를 참조하므로 그보다 앞에 지운다.
          WORKFLOW_SCHEDULE_OCCURRENCE,
          ISSUE,
          MILESTONE,
          CYCLE,
          SAVED_VIEW,
          LABEL,
          PROJECT_COMPONENT, // issue_component 가 지워진 뒤(WP-933)
          PROJECT_VERSION, // issue_version 이 지워진 뒤(WP-888)
          ISSUE_FIELD_DEF,
          PROJECT_MEMBER,
          PROJECT_MEMBER_GROUP, // 프로젝트 멤버 조직도 부서(WP-1057) — project·user_group 보다 먼저
          PROJECT_FAVORITE, // 사용자별 프로젝트 즐겨찾기(WP-1001) — project 보다 먼저
          PROJECT_ISSUE_SEQUENCE,
          // 프로젝트 상태 AI 요약(WP-1479) — project 보다 먼저. 저장소가 SQL 로 다뤄 jOOQ 코드젠 클래스가 없어 이름으로 가리킨다
          DSL.table(DSL.name("project_status_summary")),
          // 프로젝트 리포트(WP-1483) — 회차(project_report)는 wiki_page·project 를, 설정은 project·wiki_page 를
          // 참조하므로 둘보다 먼저.
          // 코드젠 클래스 없이 이름으로 가리킨다
          DSL.table(DSL.name("project_report")),
          DSL.table(DSL.name("project_report_setting")),
          // 개인 보고(WP-1486) — 회차·설정이 wiki_page·user 를 참조하므로 둘보다 먼저. 코드젠 없이 이름으로 가리킨다
          DSL.table(DSL.name("personal_report")),
          DSL.table(DSL.name("personal_report_setting")),
          // 워크플로우 정의·버전(WP-1984) — project 를 참조(CASCADE). 두 표의 FK 가 서로를 가리키므로(version→workflow
          // CASCADE,
          // workflow.active_version_id→version SET NULL) 어느 순서든 막히지 않는다. 버전을 먼저 지우면 정의의 활성 버전이 SET
          // NULL 된다.
          // 워크플로우 실행(WP-1985) — 멱등 → 이벤트 → 노드 방문 → 실행 순으로 자식부터. 실행은 issue(CASCADE)·version(NO
          // ACTION)을 참조하므로 version 보다 먼저 지워야 한다(이슈는 위에서 이미 지워져 CASCADE 로 비었을 수 있다).
          WORKFLOW_MOVE_IDEMPOTENCY,
          WORKFLOW_RUN_EVENT,
          NODE_RUN,
          WORKFLOW_RUN,
          WORKFLOW_VERSION,
          WORKFLOW_ASSIGNMENT, // 담당 지정(WP-2230) — workflow·user 를 참조(CASCADE)
          WORKFLOW,
          ISSUE_RELATION_TYPE, // 관계·외부 링크가 모두 지워진 뒤(type_id RESTRICT)
          ISSUE_TYPE_DEF,
          PROJECT_STATUS,
          PROJECT_DEV_SYNC, // GitLab 개발 연결 동기화 커서(WP-2340) — project 를 참조하므로 프로젝트보다 먼저
          PROJECT,
          // 팀 채팅 (drive_space.linked_channel_id 는 SET NULL)
          MESSAGE_REACTION,
          MESSAGE_ATTACHMENT,
          MESSAGE_LINK_PREVIEW, // WP-874 링크 미리보기 — message 보다 먼저
          MESSAGE_ACTION_PROPOSAL,
          CONVERSATION_ATTENTION,
          MESSAGING_CLASSIFY_WATERMARK,
          MESSAGE,
          CHANNEL_MEMBER_GROUP_EXCLUSION, // 채널 개인 제외(WP-1058) — channel 보다 먼저
          CHANNEL_MEMBER_GROUP, // 채널 멤버 조직도 부서(WP-1058) — channel·user_group 보다 먼저
          CHANNEL_MEMBER,
          CHANNEL,
          // 홈·비서 (ai_memory 는 home_session 을 SET NULL 로 참조 — 세션보다 먼저, WP-55)
          // 메모리 기록·지운 기록(WP-385)과 공용 메모리 3표(WP-386)는 서로·세션과 FK 가 없다 — 메모리 표와 함께.
          AI_RUN, // AI 처리 기록(WP-1827) — 다른 표와 FK 가 없어 순서 무관
          AI_CAPACITY_SAMPLE, // AI 처리 용량 1분 표본(WP-1830) — 다른 표와 FK 가 없어 순서 무관
          MESSAGING_AGENT_RUN, // 메시징 AI 대화별 실행 임대(WP-1979) — 다른 표와 FK 가 없어 순서 무관
          SHARED_AI_MEMORY_CHANGE,
          SHARED_AI_MEMORY_FORGOTTEN,
          SHARED_AI_MEMORY,
          AI_MEMORY_CHANGE,
          AI_MEMORY_FORGOTTEN,
          AI_MEMORY,
          HOME_ACTION_PROPOSAL,
          HOME_MESSAGE_ATTACHMENT,
          HOME_MESSAGE,
          HOME_SESSION,
          USER_PRIORITY_ITEM,
          USER_PRIORITY_STATE, // 우선순위 분류 입력 지문(WP-2234) — user·tenant 외 FK 가 없어 순서 무관
          USER_DASHBOARD,
          ASSISTANT_CONFIG,
          WORKSPACE_ASSISTANT,
          // 일정 ↔ 회의록 노트 연결(WP-1701) — wiki_page·calendar_event 를 함께 참조하므로 위키·캘린더 묶음보다 먼저
          CALENDAR_EVENT_NOTE,
          // 위키
          // 페이지 공유(WP-579) — 접근 요청·공유 기록·공유 대상이 wiki_page·wiki_page_share 를 참조하므로 페이지보다 먼저
          WIKI_SHARE_ACCESS_REQUEST,
          WIKI_PAGE_SHARE_EVENT,
          WIKI_PAGE_SHARE_MEMBER,
          WIKI_PAGE_SHARE_GROUP, // 공유 대상 조직도 부서(WP-1023) — wiki_page_share·user_group 보다 먼저
          WIKI_PAGE_SHARE,
          WIKI_PAGE_SHARE_EXCLUSION, // 상위 공유 제외 표시(WP-987) — wiki_page 보다 먼저
          WIKI_HTML_EDIT_LOCK, // HTML 문서 편집 잠금(WP-1308) — wiki_page·user 보다 먼저
          WIKI_HTML_DRAFT, // HTML 문서 임시 저장본(WP-1308) — wiki_page·user 보다 먼저
          WIKI_REFERENCE,
          WIKI_PAGE_ATTACHMENT,
          // 노트 녹음(WP-3231) — 자식 먼저, wiki_page·file·user 보다 앞.
          WIKI_RECORDING_UTTERANCE,
          WIKI_RECORDING_SPEAKER,
          WIKI_RECORDING_SEGMENT,
          WIKI_RECORDING,
          WIKI_MINUTES_JOB,
          // 노트 HTML 블록 보안 점검 결과(WP-1290) — wiki_page 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 페이지보다 먼저 비운다.
          WIKI_HTML_SCRIPTS_CHECK,
          // 노트 「최근」 열기·고침 기록(WP-1764) — wiki_page·user 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 페이지보다 먼저
          // 비운다.
          WIKI_PAGE_ACTIVITY,
          // 노트 페이지 「즐겨찾기」(WP-1765) — wiki_page·user 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 페이지보다 먼저 비운다.
          WIKI_PAGE_STAR,
          WIKI_PAGE_BODY_HISTORY,
          WIKI_PAGE_DOC,
          WIKI_PAGE_EDIT_LOCK_LOG,
          WIKI_REVISION,
          WIKI_PAGE,
          WIKI_SPACE_MEMBER_GROUP, // 스페이스 멤버 조직도 부서(WP-1052) — wiki_space·user_group 보다 먼저
          WIKI_SPACE_MEMBER,
          WIKI_SPACE,
          // 캘린더 (외부 캘린더는 email_account 를 참조하므로 메일보다 먼저)
          // 태그 연결은 태그·일정을 참조하므로 둘보다 먼저(WP-714)
          CALENDAR_EVENT_TAG,
          CALENDAR_TAG,
          CALENDAR_DELETED_MEETING, // 지운 동기화 미팅 기억(WP-1734) — user·tenant 만 참조
          EVENT_ATTENDEE,
          EVENT_REMINDER,
          CALENDAR_EVENT_EXCEPTION,
          CALENDAR_EVENT,
          CALENDAR_USER_SETTING, // 새 일정 기본 캘린더(WP-2169) — calendar(SET NULL)·user 를 참조해 calendar 보다
          // 먼저
          CALENDAR,
          // 메일 서명(WP-1517) — user·tenant 만 참조. 이미지 바이트는 테넌트 디렉터리 삭제로 함께 지워진다.
          MAIL_SIGNATURE_IMAGE,
          MAIL_SIGNATURE,
          // 메일 사용자 설정(WP-1744, 작성 방식) — user·tenant 만 참조
          MAIL_USER_SETTING,
          // 메일 할 일 제안(WP-2391) — user·email_message 를 참조하므로 메일 표보다 먼저(issue 는 SET NULL 이라 ISSUE 를
          // 먼저 지워도 무관)
          MAIL_TODO_SUGGESTION,
          // 메일 할 일 백필 하루 사용량(WP-2393) — user·tenant 만 참조
          MAIL_TODO_BACKFILL_USAGE,
          // 메일 임시저장(WP-577) — email_attachment·email_account·file 을 참조하므로 그보다 먼저
          MAIL_DRAFT_FORWARD,
          MAIL_DRAFT_ATTACHMENT,
          MAIL_DRAFT,
          // 메일 (email_message.content_id RESTRICT 때문에 메시지·첨부가 본문보다 먼저)
          EMAIL_ATTACHMENT,
          EMAIL_CALENDAR_INVITE, // WP-986 메일 일정 초대 — email_message 보다 먼저
          EMAIL_MESSAGE,
          EMAIL_FOLDER,
          // 메일 계정별 작업 진행(WP-1977) — email_account 를 참조하므로 그보다 먼저
          MAIL_ACCOUNT_JOB,
          EMAIL_ACCOUNT,
          CONTENT_ATTACHMENT,
          EMAIL_CONTENT,
          // 메일 첨부 변환 미리보기 상태(WP-432) — FK 없음. 파일은 테넌트 디렉터리 삭제로 함께 지워진다.
          MAIL_ATTACHMENT_PREVIEW,
          MAIL_ATTACHMENT_BLOB,
          // 메일 연결 OAuth state·Gen:iA 로그인 세션(WP-1976) — tenant FK 만 있다(다른 FK 없음). tenant 행보다 먼저 비우며
          // 그 밖의 순서는 무관
          MAIL_OAUTH_STATE,
          GENIA_LOGIN_SESSION,
          // 게시판(WP-3158) — 자식부터. 첨부·그림은 file 을, 게시판·멤버 부서는 user_group 을 참조하므로 파일·연락처 그룹보다 먼저
          // 비운다. 새 글 알림(notification.board_post_id)은 위의 NOTIFICATION 에서 이미 지워진다.
          BOARD_BOOKMARK,
          BOARD_MUTE,
          BOARD_COMMENT,
          BOARD_POST_ATTACHMENT,
          BOARD_POST_IMAGE,
          // 필독 확인(WP-3167) — 글보다 먼저.
          BOARD_POST_CONFIRMATION,
          BOARD_POST,
          // 글 초안(WP-3169) — 게시판보다 먼저. 초안 알림(notification.board_post_draft_id)은 위의 NOTIFICATION 에서
          // 이미 지워진다.
          BOARD_POST_DRAFT,
          BOARD_MEMBER_GROUP,
          BOARD_MEMBER,
          BOARD_ADMIN,
          BOARD,
          // 드라이브 → 파일 (drive_file·drive_file_version.file_id NO ACTION)
          // 공유받은 항목 기록(WP-1539) — drive_share_link 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 링크보다 먼저 비운다.
          DRIVE_SHARE_LINK_VISIT,
          // 별표(WP-1698) — drive_file·drive_folder 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 파일·폴더보다 먼저 비운다.
          DRIVE_STAR,
          DRIVE_SHARE_LINK,
          // 「최근」 기록(WP-1699) — drive_file 을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 파일보다 먼저 비운다.
          DRIVE_FILE_ACTIVITY,
          DRIVE_TRANSFER_LINK,
          DRIVE_FILE_REF,
          DRIVE_FILE_VERSION,
          FILE_EXTRACTION,
          // HTML 보안 점검 결과(WP-1262) — file 을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 file 보다 먼저 비운다.
          FILE_SECURITY_CHECK,
          // 변환 미리보기 상태(WP-431) — file 을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 file 보다 먼저 비운다.
          FILE_PREVIEW,
          DRIVE_FILE,
          DRIVE_FOLDER,
          DRIVE_SPACE_MEMBER_GROUP, // 공간 멤버 조직도 부서(WP-1056) — drive_space·user_group 보다 먼저
          DRIVE_SPACE_MEMBER,
          DRIVE_SPACE,
          WORKER_JOB,
          // 스테이징 업로드 링크(WP-421) — user·tenant 만 참조하고 file 과 FK 가 없다. 파일을 다루는 표라 file 과 함께 둔다.
          STAGED_UPLOAD_LINK,
          // 드라이브 나눠 올리기 세션(WP-1520) — user·tenant 만 참조한다(공간·폴더 FK 없음). 저장소가 SQL 로 다뤄 jOOQ 코드젠 클래스가
          // 없어 이름으로 가리킨다. 임시 파일은 tenant-{id}/upload-sessions/ 아래라 디렉터리 삭제로 함께 지워진다
          DSL.table(DSL.name("drive_upload_session")),
          FILE,
          // AI 실행 위치(WP-1248) — runner 토큰(RLS 없음, tenant_id 로 삭제)과 실행 설정(WP-1247, location_id ON
          // DELETE
          // RESTRICT)이 위치를 참조하므로 둘 다 위치보다 먼저.
          // 칸별 상태 보고(WP-1409) — 실행 설정을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 실행 설정보다 먼저 비운다.
          AGENT_RUNTIME_SLOT_STATE,
          AGENT_RUNTIME_SETTING,
          // 에이전트 목록 순서(WP-2915) — user 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 비운다.
          AGENT_LIST_POSITION,
          // 에이전트 그룹(WP-2916) — 위치 행(group_id)이 참조하므로 위치 행 뒤에 비운다.
          AGENT_GROUP,
          // AI 작업 화면 기록(WP-1277) — 입력 기록이 세션을 참조하므로 먼저. 세션은 위치·user 를 SET NULL·CASCADE 로 참조하지만 RLS
          // 아래
          // 명시 삭제로 비운다.
          AGENT_SCREEN_INPUT,
          AGENT_SCREEN_SESSION,
          // AI 작업 화면 공유 경로(WP-1978) — FK 없는 전역·단명 표(RLS 없음)지만 tenant_id 를 가져 테넌트 삭제 때 함께 비운다.
          AGENT_SCREEN_ROUTE,
          // AI 별 저장소 토큰(WP-1268) — user 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 비운다.
          AGENT_REPO_CREDENTIAL,
          // AI 가 보고한 로그인 계정 모델 목록(WP-1297) — 연결 행·user 를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 비운다.
          AGENT_REPORTED_MODEL,
          // AI 계정 목록(WP-1448) — 묶음이 계정을 NO ACTION 으로 참조하므로 묶음이 계정보다 먼저. user 도 참조하지만 RLS 아래 명시 삭제로
          // 비운다.
          AGENT_ACCOUNT_BINDING,
          // 사용량 스냅샷·조회 기록(WP-1449) — 계정을 참조하므로 계정보다 먼저.
          AGENT_ACCOUNT_USAGE,
          AGENT_ACCOUNT_USAGE_CHECK,
          // 로그인 갱신 시도 기록(WP-1450) — 계정을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 계정보다 먼저 비운다.
          AGENT_ACCOUNT_LOGIN_REFRESH,
          // Gemini 계정 모델 목록 받기(WP-3014) — 계정을 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 계정보다 먼저 비운다.
          AGENT_ACCOUNT_MODEL_PROBE,
          AGENT_ACCOUNT,
          // AI 계정 그룹(WP-2905) — 계정이 group_id 로 참조하므로 계정 뒤에 비운다.
          AGENT_ACCOUNT_GROUP,
          // 노드 디스크 상태(WP-2361) — 위치를 CASCADE 로 참조하지만 RLS 아래 명시 삭제로 위치보다 먼저 비운다.
          AGENT_NODE_DISK_STATE,
          AGENT_RUNNER_TOKEN,
          AGENT_LOCATION,
          // 연락처·그룹
          CONTACT_FAVORITE,
          CONTACT_ENTRY,
          // 결재 문서(WP-3190) — 문서가 user_group·approval_form 을 참조하므로 자식(이력·단계)→문서 순으로 USER_GROUP 보다 먼저
          // 비운다.
          APPROVAL_HISTORY,
          APPROVAL_LINE_STEP,
          APPROVAL_DOCUMENT_ATTACHMENT,
          APPROVAL_DOCUMENT,
          APPROVAL_DOC_SEQUENCE,
          APPROVAL_SETTING,
          USER_GROUP_MEMBER,
          USER_GROUP,
          // 권한·감사·기타
          USER_ROLE,
          ROLE_PERMISSION,
          ROLE,
          // 도움말 일별 지표(WP-1512) — tenant 외 FK 가 없는 테넌트 소유 집계 표라 다른 표와의 순서 제약 없이 감사 로그 앞에서 지운다.
          HELP_METRIC_DAILY,
          // 회사 휴무일(WP-3037) — tenant·user 외 FK 가 없는 테넌트 소유 표라 다른 표와의 순서 제약이 없다.
          COMPANY_HOLIDAY,
          // 결재 양식(WP-3189) — tenant·user 외 FK 가 없는 테넌트 소유 표라 다른 표와의 순서 제약이 없다.
          APPROVAL_FORM,
          // 워크스페이스 AI 설정(WP-3175) — tenant·user 외 FK 가 없는 테넌트 소유 표다.
          WORKSPACE_AI_SETTING,
          AUDIT_LOG,
          TENANT_CANARY);
}
