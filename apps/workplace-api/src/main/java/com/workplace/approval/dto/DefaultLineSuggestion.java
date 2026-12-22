package com.workplace.approval.dto;

import com.workplace.approval.domain.StepKind;
import java.util.List;

/**
 * 기안 화면에 미리 채울 기본 결재선(WP-3191) — 저장하지 않는 계산 결과다.
 *
 * @param departments 기안자가 직접 속한 조직도 부서(조직도 순서) — 「기안 부서」 선택지
 * @param departmentId 결재자를 계산한 기안 부서. 소속이 없으면 null
 * @param steps 결재선 단계(순서대로) — 조직도 결재자 뒤에 양식 고정 단계. 둘 다 없으면 비어 있다
 */
public record DefaultLineSuggestion(
    List<Department> departments, Long departmentId, List<Step> steps) {

  /** 기안 부서 선택지 하나. */
  public record Department(long id, String name) {}

  /** 결재선 단계 하나 — 종류와 담당자. */
  public record Step(StepKind kind, long userId, String userName) {}
}
