package com.workplace.issue.workflow.dto;

import com.workplace.global.time.SupportedDateTime;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import java.time.Instant;
import java.util.List;

/**
 * 초안 저장 요청.
 *
 * @param expectedDraftUpdatedAt 편집을 시작할 때 본 초안 시각(밀리초로 비교, null 이면 충돌 검사 생략)
 * @param renames 이 저장과 같은 트랜잭션에서 옮길 담당 지정 키(없으면 null·빈 목록, WP-2230)
 */
public record SaveWorkflowDraftRequest(
    @NotNull(message = "YAML 내용을 보내 주세요") @StorableText String yaml,
    @SupportedDateTime Instant expectedDraftUpdatedAt,
    @Valid List<@NotNull @Valid AssignmentRename> renames) {

  /** 키 옮기기 없는 저장(옛 두 칸 꼴). */
  public SaveWorkflowDraftRequest(String yaml, Instant expectedDraftUpdatedAt) {
    this(yaml, expectedDraftUpdatedAt, null);
  }
}
