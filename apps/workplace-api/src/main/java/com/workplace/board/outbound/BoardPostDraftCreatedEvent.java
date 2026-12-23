package com.workplace.board.outbound;

/**
 * 다른 사람(주로 AI)이 확인을 부탁하는 글 초안을 만들었음(WP-3169). 확인할 사람이 만든 쪽과 같으면 내지 않는다. 커밋 뒤에 받으므로 롤백된 초안은 알리지 않는다.
 *
 * @param tenantId 커밋 뒤 비동기 스레드가 RLS 를 다시 세울 워크스페이스
 * @param actorId 초안을 만든 쪽
 * @param reviewerId 확인할 사람(알림을 받을 사람)
 */
public record BoardPostDraftCreatedEvent(
    long tenantId, long boardId, long draftId, long actorId, long reviewerId) {}
