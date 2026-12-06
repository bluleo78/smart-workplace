package com.workplace.issue.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * REVIEW 상태 AI 작업 행의 note 일괄 갱신 요청(WP-2444). issueKeys 는 「WP-12」 형식 이슈 키(최대 100개), note 는 새 문구(최대
 * 120자 — agent_work.note 한도와 같다).
 */
public record UpdateReviewNotesRequest(
    @NotEmpty(message = "이슈 키를 하나 이상 보내세요")
        @Size(max = 100, message = "이슈 키는 한 번에 100개까지 보낼 수 있습니다")
        List<String> issueKeys,
    @NotBlank(message = "note 를 입력하세요") @Size(max = 120, message = "note 는 120자 이하여야 합니다")
        String note) {}
