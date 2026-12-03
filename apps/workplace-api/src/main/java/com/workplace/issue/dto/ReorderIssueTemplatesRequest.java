package com.workplace.issue.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/** 한 유형 안의 템플릿 순서 변경 요청(WP-2310) — ids 는 그 유형 템플릿 전부를 원하는 순서로 담는다. */
public record ReorderIssueTemplatesRequest(@NotNull Long typeId, @NotNull List<Long> ids) {}
