package com.workplace.project.dto;

/**
 * 새 프로젝트를 만들 때 원본 프로젝트에서 가져올 수 있는 「일하는 틀」 설정 8가지(WP-2975). 상수 이름은 API·MCP·AI 확인 카드가 그대로 쓰는 값이라 바꾸지
 * 않는다. 이슈·사이클·마일스톤·버전·저장소 연결 등은 가져오지 않는다.
 */
public enum ProjectCopyItem {
  /** 상태(이름·범주·순서·색). */
  STATUSES,
  /** 사용자 정의 이슈 유형(시스템 유형은 새 프로젝트 기본 그대로). */
  ISSUE_TYPES,
  /** 라벨(이름·색). */
  LABELS,
  /** 구성 요소(보관되지 않은 것). */
  COMPONENTS,
  /** 사용자 정의 필드. */
  FIELDS,
  /** 이슈 템플릿. */
  TEMPLATES,
  /** 멤버(멤버 그룹 포함). */
  MEMBERS,
  /** 워크플로우(꺼진 채로 복사). */
  WORKFLOWS
}
