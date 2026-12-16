package com.workplace.user.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/** 에이전트 그룹 순서 저장 요청(WP-2916) — 이 워크스페이스의 모든 그룹 id 를 보여 줄 순서대로 한 번씩 담는다. */
public record ReorderAgentGroupsRequest(@NotNull List<@NotNull Long> groupIds) {}
