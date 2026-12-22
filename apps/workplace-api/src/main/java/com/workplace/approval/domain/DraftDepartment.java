package com.workplace.approval.domain;

import java.util.List;

/** 기안 부서 판정(WP-3191) — 문서 저장·상신과 기본 결재선 조회가 같은 규칙을 쓴다. */
public final class DraftDepartment {

  /** 내 직접 부서가 아닌 기안 부서를 줬을 때의 400 문구. */
  public static final String NOT_MY_DEPARTMENT = "기안 부서는 내가 속한 부서여야 합니다";

  private DraftDepartment() {}

  /**
   * 준 값은 내 직접 부서여야 한다(아니면 400). 안 줬으면 defaultToFirst 일 때 첫 소속, 아니면 null.
   *
   * @param myDepartmentIds 내 직접 부서 — 조직도 순서
   */
  public static Long resolve(List<Long> myDepartmentIds, Long requested, boolean defaultToFirst) {
    if (requested != null) {
      if (!myDepartmentIds.contains(requested)) {
        throw new IllegalArgumentException(NOT_MY_DEPARTMENT);
      }
      return requested;
    }
    return defaultToFirst && !myDepartmentIds.isEmpty() ? myDepartmentIds.get(0) : null;
  }
}
