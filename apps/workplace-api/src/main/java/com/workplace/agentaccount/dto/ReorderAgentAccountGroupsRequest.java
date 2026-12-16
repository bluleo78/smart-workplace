package com.workplace.agentaccount.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/** AI 계정 그룹 순서 저장 요청(WP-2905) — 이 워크스페이스의 모든 그룹 id 를 보여 줄 순서대로 한 번씩 담는다. */
public record ReorderAgentAccountGroupsRequest(@NotNull List<@NotNull Long> groupIds) {}
