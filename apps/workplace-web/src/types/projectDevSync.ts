// 프로젝트 개발 연동 설정 DTO(WP-2343) — 서버 DevSyncSettingsResponse 와 1:1(필드 이름 그대로).
// 시각은 ISO 문자열(없으면 null). 토큰·내부 주소는 응답에 없다.

/** 프로젝트의 GitLab 연동 설정과 마지막 조회 상태. */
export interface ProjectDevSyncSettings {
  /** GitLab 으로 연결된 저장소가 있는가 — 아니면 화면은 영역을 보이지 않는다. */
  connected: boolean;
  /** 이슈 키가 든 브랜치·커밋·MR 을 읽어 와 이슈에 연결한다(끄면 GitLab 조회를 멈춘다). */
  autoLink: boolean;
  /** MR 이 새로 열리거나 다시 열리면 할 일 이슈를 진행 중으로 바꾼다. */
  autoStatus: boolean;
  /** 마지막 조회 성공 시각. */
  lastSyncedAt: string | null;
  /** 마지막 조회 시도 시각(실패 포함). */
  lastAttemptAt: string | null;
  /** 마지막 조회가 실패한 이유 — 마지막 조회가 성공이면 null. */
  lastError: string | null;
}

/** 설정 변경 본문 — 바꿀 칸만 보낸다. */
export interface UpdateProjectDevSyncRequest {
  autoLink?: boolean;
  autoStatus?: boolean;
}
