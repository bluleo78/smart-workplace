package com.workplace.agentruntime.outbound;

import java.util.List;

/**
 * AI 실행 환경(agent-runner 노드)의 디스크가 차서 압박 신호가 올라왔다(WP-2361) — 알림(notify 모듈)이 커밋 뒤에 받아 관리자 인박스에 넣는다.
 * tenantId 는 발행 시점에 담는다 — 커밋 뒤 비동기 리스너는 요청의 TenantContext 를 볼 수 없다.
 *
 * @param recipientIds 알림 받는 사람들(워크스페이스 관리자)
 * @param message 알림 본문(서버가 노드·사용률까지 만든 문구)
 */
public record AgentNodeDiskNoticeEvent(long tenantId, List<Long> recipientIds, String message) {}
