package com.workplace.issue.dto;

/** 이슈 히스토리 이벤트 타입 enum. body 변경은 소음 방지를 위해 기록 대상에서 제외. */
public enum IssueHistoryEventType {
  TITLE_CHANGED,
  STATUS_CHANGED,
  PRIORITY_CHANGED,
  // 단일 assignee 시절의 legacy 이벤트 — 신규 기록은 ASSIGNEES_CHANGED 로 통합. 과거 row 렌더링 호환용.
  ASSIGNEE_CHANGED,
  ASSIGNEES_CHANGED,
  DUE_DATE_CHANGED,
  // 시작일 변경 — 타임라인 간트뷰. Phase 5.
  START_DATE_CHANGED,
  // 마일스톤 연결/해제 — 타임라인 간트뷰. Phase 5.
  MILESTONE_CHANGED,
  LABELS_CHANGED,
  // 구성요소 추가/제거(WP-933) — payload: {added:[{id,name}], removed:[{id,name}]}. 라벨과 같은 모양이며 화면은 저장된(당시)
  // 이름을 그대로 보여 준다.
  COMPONENTS_CHANGED,
  // 수정 버전·영향 버전 추가/제거(WP-888) — payload: {added:[{id,name}], removed:[{id,name}]}. 종류마다 한 건씩, 화면은
  // 저장된(당시) 이름을 그대로
  // 보여 준다.
  FIX_VERSIONS_CHANGED,
  AFFECTS_VERSIONS_CHANGED,
  ATTACHMENTS_CHANGED,
  TYPE_CHANGED,
  // 부모(SUBTASK) 변경/해제 — Phase 4a.
  PARENT_CHANGED,
  // 의존성 추가/제거 — Phase 4b.
  DEPENDENCY_ADDED,
  DEPENDENCY_REMOVED,
  // 프로젝트 custom field 값 변경 — Phase 4c. payload: {defId, name, type, from, to}
  CUSTOM_FIELD_CHANGED,
  // 상태 삭제로 이슈를 다른 상태로 옮김(WP-809) — 사용자가 이슈를 바꾼 것이 아니라 STATUS_CHANGED 와 구분한다. from/to 는 상태 이름.
  STATUS_MIGRATED,
  // 보고자 변경(WP-944) — from/to 는 이전·새 보고자 이름.
  REPORTER_CHANGED,
  // 이슈 사이 관계 추가/삭제(WP-887) — 두 이슈 모두에 각자 쪽 말로 남는다. payload: {typeId, label, other: {projectKey,
  // number, title}}. 상대 프로젝트를 읽을 수 없는 조회자에겐 other 가 {hidden: true} 로 가려져 나간다.
  RELATION_ADDED,
  RELATION_REMOVED,
  // 외부 링크 추가/수정/삭제(WP-887) — payload: {label, key, title, url}. UPDATED 의 fromValue 는 이전 값. 외부 주소라
  // 가리지 않는다.
  EXTERNAL_LINK_ADDED,
  EXTERNAL_LINK_UPDATED,
  EXTERNAL_LINK_REMOVED,
  // 예상 작업량 변경(WP-2306) — from/to 는 분 문자열(없으면 null).
  ESTIMATE_CHANGED,
  // 작업 기록 추가/고침/지움(WP-2306) — ADDED 는 to = 분, UPDATED 는 from = 옛 분·to = 새 분, DELETED 는 from = 분.
  WORKLOG_ADDED,
  WORKLOG_UPDATED,
  WORKLOG_DELETED,
  // GitLab MR 열림/머지/닫힘(WP-2340) — 조회기(DevLinkSyncService)가 시스템 이력(actor 없음)으로 남긴다.
  // payload(to_value) JSON: {iid, title, url, source, target}. 같은 MR 의 재열림도 MR_OPENED.
  MR_OPENED,
  MR_MERGED,
  MR_CLOSED,
  // 끊긴 AI 작업 기록을 사람이 취소로 정리함(WP-2690) — payload(to_value) JSON: {workerUsername, workerName,
  // fromState: WORKING|SCHEDULED}.
  AGENT_WORK_CANCELED
}
