package com.workplace.notify.outbound;

import java.util.List;

/**
 * 알림 모듈 안의 이벤트 — 반응 없음 멈춤이 풀린 재개 트랜잭션에서 잡아 둔 정리할 「조치 필요」(WORKFLOW_UNRESPONSIVE) 알림 id(WP-2351).
 * {@code NotificationService#requestWorkflowUnresponsiveResolve} 가 발행하고, 커밋 뒤 {@link
 * NotificationDispatcher#onUnresponsiveNoticesResolve} 가 그 알림만 읽음으로 바꾼다(롤백되면 버려진다). 시각이 아니라 id 로
 * 자르는 까닭은 {@link NotificationDispatcher#onWorkflowNodeResumed} 에 적었다.
 *
 * @param tenantId 비동기 스레드에서 다시 세울 테넌트(RLS)
 * @param issueId 로그용 이슈 id
 * @param notificationIds 정리할 알림 id
 */
public record UnresponsiveNoticesResolve(long tenantId, long issueId, List<Long> notificationIds) {}
