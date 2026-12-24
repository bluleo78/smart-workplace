// 감사 로그 액션/리소스 enum ↔ 한글 라벨 — AuditLogListPage 의 순수 매핑(WP-412 에서 페이지 밖으로 분리).
// 백엔드에 새 이벤트가 추가되면 여기 목록에 라벨을 더한다(누락 시 raw enum 노출 + 콘솔 경고, #109·#778).

/**
 * 액션 유형 옵션 목록
 * - 백엔드(AuditLogService.log) 호출부에서 사용 중인 enum 전수: CREATE/UPDATE/DELETE/LOGIN/LOGOUT/IMPORT/EXECUTE/DATA_EXPORT/STATUS_CHANGE
 * - #109 회귀: DATA_EXPORT, STATUS_CHANGE 매핑 누락 보강.
 * - #778 회귀: PAT(UserApiTokenService)/AGENT 키(AgentApiKeyService)/AGENT OAuth 자격증명(AiAgentCredentialService)/
 *   운영자 콘솔(PlatformAuthService)/AGENT 유저 CRUD·구성원 생성(UserService)/드라이브 파일(DriveFileService/DriveBulkService/DriveShareLinkService)
 *   호출부에서 최근 추가된 값 보강.
 * - WP-369: 드라이브 전송 링크(DriveTransferLinkService) 발급·사용 — 사용 기록의 actor 는 링크 발급자다.
 * - WP-567: 구성원 역할 변경·정지·정지 해제·비밀번호 변경(UserService), 역할 생성·수정·삭제·권한 변경(RoleService) 기록 추가.
 * - WP-579: 노트 공유 생성·변경·대상 변경·링크 재발급·해제·요청 거절(리소스 wiki)과 관리자 외부 공유 설정 변경(리소스 tenant).
 *   이미 기록되던 로그인 실패·비밀번호 설정·SSO 연결·SSO 설정 변경·AGENT 실행 방식 변경도 라벨이 빠져 있어 함께 보강.
 * - WP-706: 공용 비서 지정·해제·설정 변경(WorkspaceAssistantService) 기록 추가.
 * - WP-1560: 백엔드가 남기는데 라벨이 없던 액션·리소스 보강 + 백엔드 소스와 대조하는 테스트(auditLogLabels.backend.test.ts).
 */
export const AUDIT_ACTION_TYPES = [
  { value: 'CREATE', label: '생성' },
  { value: 'UPDATE', label: '수정' },
  { value: 'DELETE', label: '삭제' },
  { value: 'LOGIN', label: '로그인' },
  { value: 'LOGOUT', label: '로그아웃' },
  { value: 'IMPORT', label: '임포트' },
  { value: 'EXECUTE', label: '실행' },
  { value: 'DATA_EXPORT', label: '데이터 내보내기' },
  { value: 'STATUS_CHANGE', label: '상태 변경' },
  { value: 'USER_TOKEN_ISSUED', label: 'PAT 발급' },
  { value: 'USER_TOKEN_REVOKED', label: 'PAT 회수' },
  { value: 'AGENT_KEY_ISSUED', label: 'AGENT 키 발급' },
  { value: 'AGENT_KEY_REVOKED', label: 'AGENT 키 회수' },
  { value: 'AGENT_OAUTH_TOKEN_REGISTERED', label: 'AGENT 프로바이더 자격증명 등록' },
  { value: 'AGENT_OAUTH_TOKEN_REVOKED', label: 'AGENT 프로바이더 자격증명 회수' },
  { value: 'PLATFORM_LOGIN', label: '운영자 로그인' },
  { value: 'PLATFORM_LOGOUT', label: '운영자 로그아웃' },
  // WP-1560: 운영자 로그인 실패(LoginFailureAuditor) — 라벨이 없어 영문 코드로 보이던 값.
  { value: 'PLATFORM_LOGIN_FAILED', label: '운영자 로그인 실패' },
  { value: 'AGENT_CREATED', label: 'AGENT 유저 생성' },
  { value: 'AGENT_DELETED', label: 'AGENT 유저 삭제' },
  { value: 'AGENT_RENAMED', label: 'AGENT 유저 변경' },
  // WP-2916: 에이전트 그룹(목록 묶음) 변경.
  { value: 'AGENT_GROUP_CREATED', label: '에이전트 그룹 만듦' },
  { value: 'AGENT_GROUP_RENAMED', label: '에이전트 그룹 이름 바꿈' },
  { value: 'AGENT_GROUP_REORDERED', label: '에이전트 그룹 순서 바꿈' },
  { value: 'AGENT_GROUP_DELETED', label: '에이전트 그룹 삭제' },
  { value: 'AGENT_GROUP_CHANGED', label: '에이전트 그룹 옮김' },
  { value: 'MEMBER_CREATED', label: '구성원 계정 생성' },
  { value: 'MEMBER_ROLES_CHANGED', label: '구성원 역할 변경' },
  { value: 'MEMBER_SUSPENDED', label: '구성원 정지' },
  { value: 'MEMBER_REACTIVATED', label: '구성원 정지 해제' },
  { value: 'PASSWORD_CHANGED', label: '비밀번호 변경' },
  { value: 'PASSWORD_SET', label: '비밀번호 설정' },
  { value: 'PASSWORD_CHANGE_FAILED', label: '비밀번호 변경 실패' },
  { value: 'LOGIN_FAILED', label: '로그인 실패' },
  { value: 'USER_SSO_LINK', label: 'SSO 계정 연결' },
  { value: 'SSO_SETTING_CHANGED', label: 'SSO 설정 변경' },
  // WP-3037 회사 휴무일 등록·삭제.
  { value: 'COMPANY_HOLIDAY_CREATED', label: '회사 휴무일 등록' },
  { value: 'COMPANY_HOLIDAY_DELETED', label: '회사 휴무일 삭제' },
  { value: 'AGENT_RUNTIME_CHANGED', label: 'AGENT 실행 방식 변경' },
  { value: 'WORKSPACE_ASSISTANT_SET', label: '공용 비서 지정' },
  { value: 'WORKSPACE_ASSISTANT_CLEARED', label: '공용 비서 해제' },
  { value: 'WORKSPACE_ASSISTANT_SETTINGS_CHANGED', label: '공용 비서 설정 변경' },
  // WP-3175 관리자가 구성원의 AI 비서 웹 검색 허용을 바꿈.
  { value: 'WORKSPACE_AI_SETTINGS_CHANGED', label: 'AI 비서 웹 검색 설정 변경' },
  { value: 'ROLE_CREATED', label: '역할 생성' },
  { value: 'ROLE_UPDATED', label: '역할 수정' },
  { value: 'ROLE_DELETED', label: '역할 삭제' },
  { value: 'ROLE_PERMISSIONS_CHANGED', label: '역할 권한 변경' },
  { value: 'FILE_UPLOAD', label: '파일 업로드' },
  // WP-3310: SharePoint 라이브러리에 파일 올리기(SharePointUploadService) — 성공·실패 모두 남는다.
  { value: 'SHAREPOINT_FILE_UPLOAD', label: 'SharePoint 파일 업로드' },
  // WP-3356·WP-3357: SharePoint 라이브러리 정리(SharePointEditService) — 성공·실패 모두 남는다.
  { value: 'SHAREPOINT_FOLDER_CREATE', label: 'SharePoint 새 폴더' },
  { value: 'SHAREPOINT_ITEM_RENAME', label: 'SharePoint 이름 변경' },
  { value: 'SHAREPOINT_ITEM_DELETE', label: 'SharePoint 삭제' },
  { value: 'SHAREPOINT_ITEM_MOVE', label: 'SharePoint 이동' },
  { value: 'SHAREPOINT_ITEM_COPY', label: 'SharePoint 복사' },
  { value: 'FILE_VERSION_CREATED', label: '파일 새 버전 생성' },
  { value: 'FILE_RENAME', label: '파일 이름 변경' },
  { value: 'FILE_DELETE', label: '파일 삭제' },
  { value: 'FILE_ROLLBACK', label: '파일 롤백' },
  // WP-1532: 드라이브 영상·오디오 재생 주소 발급(= 열람) — 범위 요청마다가 아니라 발급 때 한 번 남는다.
  { value: 'FILE_PLAYBACK', label: '파일 재생' },
  { value: 'FILE_SHARE', label: '공유 링크 생성' },
  // 드라이브 공간을 넘는 이동·복사(WP-3316).
  { value: 'DRIVE_SPACE_MOVE', label: '드라이브 공간 이동' },
  { value: 'DRIVE_SPACE_COPY', label: '드라이브 공간 복사' },
  { value: 'FOLDER_SHARE', label: '폴더 공유 링크 생성' },
  { value: 'SHARE_LINK_LOCKED', label: '공유 링크 잠금' },
  { value: 'TRANSFER_LINK_CREATE', label: '전송 링크 발급' },
  { value: 'TRANSFER_LINK_USE', label: '전송 링크 사용' },
  { value: 'WIKI_SHARE_CREATED', label: '노트 공유 생성' },
  { value: 'WIKI_SHARE_UPDATED', label: '노트 공유 변경' },
  { value: 'WIKI_SHARE_PEOPLE_CHANGED', label: '노트 공유 대상 변경' },
  { value: 'WIKI_SHARE_REGENERATED', label: '노트 공유 링크 재발급' },
  { value: 'WIKI_SHARE_REVOKED', label: '노트 공유 해제' },
  { value: 'WIKI_SHARE_ACCESS_DENIED', label: '노트 공유 요청 거절' },
  { value: 'WIKI_SHARE_POLICY_CHANGED', label: '노트 외부 공유 설정 변경' },
  // WP-2271: 노트 팀 스페이스 이름 바꾸기(WikiSpaceAudit).
  { value: 'WIKI_SPACE_RENAMED', label: '노트 스페이스 이름 변경' },
  // WP-3232: 노트 회의 녹음 올리기 완료(RecordingUploadService)·내려받기 주소 발급(RecordingPlaybackService)·삭제(RecordingService) — 재생은 감사하지 않는다.
  { value: 'WIKI_RECORDING_UPLOAD', label: '노트 녹음 올리기' },
  { value: 'WIKI_RECORDING_DOWNLOAD', label: '노트 녹음 내려받기' },
  { value: 'WIKI_RECORDING_DELETE', label: '노트 녹음 삭제' },
  // WP-1560: 라벨이 빠져 영문 코드로 보이던 액션 — 메일 연결·이슈 가져오기/변환·임시 업로드 링크·AI 실행/계정/저장소/위치/작업 화면·관계 유형.
  { value: 'MAIL_OAUTH_STATE_MISMATCH', label: '메일 연결 인증 상태 불일치' },
  // WP-1685: Claude 앱 커넥터 등 OAuth 앱 연결(OAuthAudit) — 새 연결·끊기(직접·비밀번호 변경)·refresh/code 재사용 감지(연결 토큰 전체 폐기).
  { value: 'OAUTH_CONNECTION_CREATED', label: '앱 연결' },
  { value: 'OAUTH_CONNECTION_REVOKED', label: '앱 연결 끊기' },
  { value: 'OAUTH_REFRESH_REUSE_DETECTED', label: '앱 연결 토큰 재사용 감지' },
  { value: 'ISSUE_IMPORTED', label: '이슈 가져오기' },
  { value: 'ISSUE_RELATIONS_IMPORTED', label: '이슈 관계 가져오기' },
  { value: 'ISSUE_PARENT_EPIC_LINKS_CONVERTED', label: '상위 에픽 연결 변환' },
  { value: 'STAGED_LINK_USE', label: '임시 업로드 링크 사용' },
  { value: 'STAGED_FILE_COPY', label: '임시 파일 복사' },
  { value: 'ISSUE_RELATION_TYPE_CREATED', label: '이슈 관계 유형 추가' },
  { value: 'ISSUE_RELATION_TYPE_UPDATED', label: '이슈 관계 유형 편집' },
  { value: 'ISSUE_RELATION_TYPE_HIDDEN', label: '이슈 관계 유형 숨김 변경' },
  { value: 'ISSUE_RELATION_TYPE_DELETED', label: '이슈 관계 유형 삭제' },
  { value: 'AGENT_RUNTIME_SETTING_CHANGED', label: 'AGENT 실행 설정 변경' },
  { value: 'AGENT_RUNTIME_SETTING_DELETED', label: 'AGENT 실행 설정 삭제' },
  { value: 'AGENT_RUNTIME_APPLIED_NOW', label: 'AGENT 바뀐 설정 지금 적용' },
  { value: 'AGENT_RUNTIME_STARTED', label: 'AGENT 켜기' },
  { value: 'AGENT_RUNTIME_STOPPED', label: 'AGENT 끄기' },
  { value: 'AGENT_RUNTIME_RESTARTED', label: 'AGENT 다시 시작' },
  { value: 'AGENT_RUNTIME_ACCEPT_NEW_WORK_CHANGED', label: 'AGENT 새 작업 받기 변경' },
  { value: 'AGENT_RUNTIME_SLOT_LIMIT_CHANGED', label: 'AI 동시 진행 변경' },
  { value: 'AGENT_LOCATION_CREATED', label: 'AGENT 실행 위치 등록' },
  { value: 'AGENT_LOCATION_DELETED', label: 'AGENT 실행 위치 삭제' },
  { value: 'AGENT_LOCATION_TOKEN_ROTATED', label: 'AGENT 실행 위치 토큰 재발급' },
  { value: 'AGENT_REPO_TOKEN_REGISTERED', label: 'AGENT 저장소 토큰 등록' },
  { value: 'AGENT_REPO_TOKEN_REVOKED', label: 'AGENT 저장소 토큰 폐기' },
  { value: 'AGENT_SCREEN_OPENED', label: 'AGENT 작업 화면 열기' },
  { value: 'AGENT_SCREEN_INPUT_ENABLED', label: 'AGENT 작업 화면 입력 허용' },
  { value: 'AGENT_ACCOUNT_REGISTERED', label: 'AGENT 계정 등록' },
  { value: 'AGENT_ACCOUNT_UPDATED', label: 'AGENT 계정 수정' },
  { value: 'AGENT_ACCOUNT_REVOKED', label: 'AGENT 계정 폐기' },
  { value: 'AGENT_ACCOUNT_BOUND', label: 'AGENT 계정 연결' },
  { value: 'AGENT_ACCOUNT_UNBOUND', label: 'AGENT 계정 연결 해제' },
  { value: 'AGENT_ACCOUNT_REORDERED', label: 'AGENT 계정 순서 변경' },
  { value: 'AGENT_ACCOUNT_GROUP_CREATED', label: 'AGENT 계정 그룹 만듦' },
  { value: 'AGENT_ACCOUNT_GROUP_RENAMED', label: 'AGENT 계정 그룹 이름 바꿈' },
  { value: 'AGENT_ACCOUNT_GROUP_REORDERED', label: 'AGENT 계정 그룹 순서 바꿈' },
  { value: 'AGENT_ACCOUNT_GROUP_DELETED', label: 'AGENT 계정 그룹 삭제' },
  { value: 'AGENT_ACCOUNT_GROUP_CHANGED', label: 'AGENT 계정 그룹 옮김' },
  { value: 'AGENT_REORDERED', label: 'AGENT 목록 순서 변경' },
  // WP-3446: 테넌트 관리자가 게시글의 작성자·작성일을 정함(BoardAudit).
  { value: 'BOARD_POST_AUTHORSHIP_CHANGED', label: '게시글 작성자·작성일 변경' },
];

/**
 * 리소스 유형 옵션 목록
 * - 백엔드 호출부(AuthService/PipelineExecutionService/DatasetService/DataImportService/DataExportService/ApiConnectionNotifier)에서
 *   실제 사용 중인 resource 값 전수: auth/system/api_connection/pipeline/dataset (data_import는 dataimport 도메인에서 dataset으로 기록).
 * - #109 회귀: auth/system/api_connection 매핑 누락으로 영문 raw 값 노출되던 문제 해소.
 * - #778 회귀: user_api_token/agent_api_key/ai_agent_credential/platform/drive 매핑 누락 보강.
 * - WP-811: 프로젝트 상태 추가·수정·순서 변경·삭제(ProjectStatusService) — 리소스 project_status, 액션 CREATE/UPDATE/DELETE.
 */
export const AUDIT_RESOURCES = [
  { value: 'auth', label: '인증' },
  { value: 'audit_log', label: '감사 로그' },
  { value: 'workspace_ai_setting', label: '워크스페이스 AI 설정' }, // WP-3175: WorkspaceAiSettingService.update 가 남기는 리소스
  { value: 'user', label: '사용자' },
  { value: 'role', label: '역할' },
  { value: 'dataset', label: '데이터셋' },
  { value: 'pipeline', label: '파이프라인' },
  { value: 'data_import', label: '데이터 임포트' },
  { value: 'api_connection', label: 'API 연결' },
  { value: 'system', label: '시스템' },
  { value: 'user_api_token', label: 'API 토큰' },
  { value: 'oauth_connection', label: '연결된 앱' },
  { value: 'agent_api_key', label: 'AGENT API 키' },
  { value: 'company_holiday', label: '회사 휴무일' },
  { value: 'agent_group', label: '에이전트 그룹' },
  { value: 'ai_agent_credential', label: 'AGENT 자격증명' },
  { value: 'platform', label: '플랫폼' },
  { value: 'drive', label: '드라이브' },
  { value: 'tenant', label: '워크스페이스' },
  { value: 'workspace_assistant', label: '공용 비서' },
  { value: 'wiki', label: '노트' },
  { value: 'wiki_space', label: '노트 스페이스' },
  { value: 'wiki_recording', label: '노트 녹음' },
  { value: 'project_status', label: '프로젝트 상태' },
  // WP-1560: 라벨이 빠져 있던 리소스.
  { value: 'issue', label: '이슈' },
  { value: 'file', label: '파일' },
  { value: 'email_account', label: '메일 계정' },
  { value: 'agent_location', label: 'AGENT 실행 위치' },
  { value: 'agent_repo_credential', label: 'AGENT 저장소 자격증명' },
  { value: 'issue_relation_type', label: '이슈 관계 유형' },
  { value: 'agent_account', label: 'AGENT 계정' },
  { value: 'agent_account_binding', label: 'AGENT 계정 연결' },
  { value: 'agent_account_group', label: 'AGENT 계정 그룹' },
  { value: 'board', label: '게시판' },
  { value: 'board_post', label: '게시글' },
];

/**
 * 액션 유형 enum → 한글 라벨 매핑 (#109)
 * - 테이블 컬럼/상세 다이얼로그가 영문 raw 값을 그대로 표시하던 문제 해소.
 * - 알 수 없는(미래 추가) enum은 raw 값을 fallback으로 노출 + 콘솔 경고.
 */
const ACTION_LABEL_MAP: Record<string, string> = Object.fromEntries(AUDIT_ACTION_TYPES.map((t) => [t.value, t.label]));

/** 리소스 enum → 한글 라벨 매핑 (#109) */
const RESOURCE_LABEL_MAP: Record<string, string> = Object.fromEntries(AUDIT_RESOURCES.map((r) => [r.value, r.label]));

/** 액션 enum 값을 한글 라벨로 변환. 매핑 없으면 raw 반환 + 경고. */
export function formatAuditAction(action: string | null | undefined): string {
  if (!action) return '-';
  const label = ACTION_LABEL_MAP[action];
  if (!label) {
    console.warn(`[AuditLog] Unknown actionType: ${action}`);
    return action;
  }
  return label;
}

/** 감사 로그 결과 값과 한글 라벨 — 목록 배지·결과 필터가 같이 쓴다(WP-2081) */
export const AUDIT_RESULTS = [
  { value: 'SUCCESS', label: '성공' },
  { value: 'FAILURE', label: '실패' },
] as const;

/** 결과 값을 한글 라벨로 변환 — SUCCESS 가 아니면 실패로 본다(목록 배지의 기존 규칙 그대로) */
export function formatAuditResult(result: string): string {
  return result === 'SUCCESS' ? '성공' : '실패';
}

/** 리소스 enum 값을 한글 라벨로 변환. 매핑 없으면 raw 반환 + 경고. */
export function formatAuditResource(resource: string | null | undefined): string {
  if (!resource) return '-';
  const label = RESOURCE_LABEL_MAP[resource];
  if (!label) {
    console.warn(`[AuditLog] Unknown resource: ${resource}`);
    return resource;
  }
  return label;
}

/**
 * FacetFilter onChange 값 → 단일값 상태. FacetFilter 의 toggle 은 멀티셀렉트(append)지만 백엔드(.eq())는 단일값만 받으므로
 * 마지막에 추가된 값만 남겨 "교체" 의미를 만든다(이전 값 자동 해제). 비었으면 ''(필터 없음).
 */
export function lastFacetValue(values: (string | number)[] | undefined): string {
  return values && values.length ? String(values[values.length - 1]) : '';
}
