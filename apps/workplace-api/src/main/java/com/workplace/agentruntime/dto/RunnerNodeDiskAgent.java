package com.workplace.agentruntime.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

/**
 * 노드 디스크 항목의 AI 한 명(WP-2361) — 많이 쓰는 AI(topAgents)와 압박 신호를 낸 AI(pressureAgents)가 함께 쓴다.
 *
 * @param agentUserId AI 사용자 id
 * @param bytes 이 AI 가 노드에서 쓰는 디스크 바이트(topAgents 만, pressureAgents 는 null)
 * @param reason 압박 신호 사유 — Evicted·disk-pressure(pressureAgents 만, topAgents 는 null)
 */
public record RunnerNodeDiskAgent(
    @NotNull Long agentUserId, @PositiveOrZero Long bytes, @Size(max = 50) String reason) {}
