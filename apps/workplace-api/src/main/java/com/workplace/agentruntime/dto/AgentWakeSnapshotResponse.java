package com.workplace.agentruntime.dto;

import java.time.Instant;
import java.util.List;

/**
 * 깨우기 판정용 스냅샷(WP-2328) — work-loop 감시 창이 모델 없이 「지난 빈 회차 뒤로 서버 쪽 입력이 바뀌었나 / 시각이 된 일이 있나」를 보는 값.
 *
 * @param fingerprint items 를 줄바꿈으로 이은 UTF-8 의 SHA-256 소문자 hex(64자) — 감시 창은 지난 값과 같은지만 본다
 * @param dueAt 이 프로젝트의 내 진행 행 중 SCHEDULED 의 next_run_at·WORKING 의 updated_at+30분 중 가장 이른 시각(없으면
 *     null)
 * @param items 지문의 재료 줄(정렬됨) — 무엇이 바뀌었는지 사람이 볼 때 쓰는 디버그용
 */
public record AgentWakeSnapshotResponse(String fingerprint, Instant dueAt, List<String> items) {}
