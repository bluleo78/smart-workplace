package com.workplace.issue.dto;

import java.util.List;

/** REVIEW 행 note 일괄 갱신 결과(WP-2444) — 실제로 note 가 바뀐 이슈 키(요청 순서, 중복 없음). */
public record UpdateReviewNotesResponse(List<String> updated) {}
