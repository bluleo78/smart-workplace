package com.workplace.user.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/** 에이전트 목록 순서 저장 요청(WP-2915) — 개인 비서를 뺀 이 워크스페이스의 모든 에이전트 id 를 보여 줄 순서대로 한 번씩 담는다. */
public record ReorderAgentsRequest(@NotNull List<@NotNull Long> agentIds) {}
