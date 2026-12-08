package com.workplace.issue.domain;

/**
 * 부모 판정에서 본 자식 이슈의 단계(WP-2510) — 이니셔티브 → 에픽 → 일반 → 하위 태스크 순의 계층에서 자식이 어느 단계인지. 부모 규칙({@code
 * IssueService.checkParentRules})이 유형 이름 대신 이 단계로 갈래를 나눠, 생성·부모 지정·유형 변경·시스템 생성·링크 변환이 같은 판정을 쓰게
 * 한다.
 */
public enum ChildLevel {
  /** 하위 태스크 — 같은 프로젝트의 일반 이슈 아래에만 둔다. */
  SUBTASK,
  /** 일반 이슈(태스크·버그·스토리·사용자 유형 등) — 에픽 아래에만 둔다. */
  NORMAL,
  /** 에픽 — 이니셔티브 아래에만 둔다(다른 팀 프로젝트 이니셔티브 포함). */
  EPIC,
  /** 이니셔티브 — 최상위라 상위를 둘 수 없다. */
  INITIATIVE;

  /**
   * 유형 이름 → 단계. 시스템 유형 이름 SUBTASK·EPIC·INITIATIVE 는 그대로, 그 밖(사용자 유형 포함)은 모두 일반 이슈다.
   *
   * @param typeName 이슈 유형 이름(시스템 유형은 영문 코드)
   */
  public static ChildLevel of(String typeName) {
    if ("SUBTASK".equals(typeName)) return SUBTASK;
    if ("EPIC".equals(typeName)) return EPIC;
    if ("INITIATIVE".equals(typeName)) return INITIATIVE;
    return NORMAL;
  }

  /** 완료 연쇄 규칙(#710 완료 차단·WP-689 재열기)을 받는 담는 단계인가 — 에픽과 이니셔티브. */
  public boolean isContainer() {
    return this == EPIC || this == INITIATIVE;
  }
}
