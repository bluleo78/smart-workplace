package com.workplace.wiki.recording.minutes;

import com.workplace.airun.context.AiRunContext;

/**
 * 회의록 작업을 만들었다 — 커밋 뒤 바로 한 번 진행한다(WP-3233). actor 는 요청 스레드에서 잡은 실행 주체(AI 처리 기록용)다 — 실행기 스레드에는
 * SecurityContext 가 없어서다.
 */
public record MinutesAdvanceRequested(long tenantId, long jobId, AiRunContext actor) {}
