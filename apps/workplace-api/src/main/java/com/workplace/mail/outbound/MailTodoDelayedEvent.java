package com.workplace.mail.outbound;

/**
 * 담은 회신 대기 할 일이 3영업일 동안 답을 받지 못했다(WP-2394) — 메일 감시 작업이 제안에 지연 표시(delayed_at)를 찍은 바로 그 트랜잭션 안에서
 * 발행하고, 알림(notify) 도메인이 받아 그 사용자에게 「회신 대기 지연」 인박스 알림을 만든다. 메일이 notify 패키지를 직접 부르지 않게 이벤트로 나눈다.
 *
 * <p>{@link MailSendFailedEvent} 처럼 <b>동기·같은 트랜잭션</b>으로 소비한다 — 지연 표시와 알림이 함께 커밋되거나 함께 롤백돼야 「표시는 됐는데
 * 알림이 없는」 경우가 없다(표시가 한 번만 찍히므로 알림이 빠지면 다시 나가지 않는다).
 *
 * @param userId 할 일 주인(알림 받는 사람)
 * @param suggestionId 지연된 할 일 제안 id
 * @param title 제안 제목(기다리는 다음 행동) — 알림 본문에 싣는다
 */
public record MailTodoDelayedEvent(long userId, long suggestionId, String title) {}
