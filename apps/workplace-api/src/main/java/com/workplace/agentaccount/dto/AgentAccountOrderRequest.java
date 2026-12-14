package com.workplace.agentaccount.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/**
 * AI 계정 순서 저장 요청(WP-2822) — 살아 있는 계정 전부를 새 표시 순서대로 한 번씩. 부분 집합·중복·모르는 id 는 서비스가 409
 * (AGENT_ACCOUNT_ORDER_MISMATCH)로 거절한다.
 */
public record AgentAccountOrderRequest(@NotNull List<@NotNull Long> accountIds) {}
