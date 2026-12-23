package com.workplace.approval.outbound;

import java.util.List;

/**
 * 결재 알림 이벤트(WP-3196) — 받는 사람은 결재가 정해 싣는다(행위자 본인은 이미 뺐다). 알림 설정 스위치는 받는 쪽(notify)이 건다. 커밋 뒤에 받으므로
 * 롤백된 처리는 알리지 않는다.
 *
 * @param tenantId 커밋 뒤 비동기 스레드가 RLS 를 다시 세울 워크스페이스
 * @param actorId 행위자(처리 불가 알림은 행위자가 없어 null)
 */
public record ApprovalNotifyEvent(
    long tenantId,
    long documentId,
    ApprovalNotifyKind kind,
    Long actorId,
    List<Long> recipientIds) {}
