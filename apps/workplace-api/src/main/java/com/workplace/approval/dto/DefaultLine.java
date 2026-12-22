package com.workplace.approval.dto;

import com.workplace.approval.domain.StepKind;
import java.util.List;

/**
 * 양식의 기본 결재선 규칙(WP-3189) — approval_form.default_line JSONB 의 모양.
 *
 * @param orgApprovers 기안자의 조직도 상위자를 결재선에 자동으로 넣을지 — 요청에서 빠지면 기본값 true(원시 boolean 이면 빠질 때 false 가 되어
 *     기본과 어긋난다)
 * @param steps 고정으로 넣을 단계 목록(순서대로)
 */
public record DefaultLine(Boolean orgApprovers, List<Step> steps) {

  /** 빠진 orgApprovers 를 기본값 true 로 맞춘다. */
  public DefaultLine {
    orgApprovers = orgApprovers == null ? Boolean.TRUE : orgApprovers;
  }

  /**
   * 고정 단계 하나.
   *
   * @param kind 단계 종류
   * @param userId 대상 사용자 id — 요청에서 빠지면 null 이고 검증기가 400 으로 거절한다(원시 long 이면 0 으로 들어와 "없는 사용자 0" 으로
   *     보였다)
   */
  public record Step(StepKind kind, Long userId) {}
}
