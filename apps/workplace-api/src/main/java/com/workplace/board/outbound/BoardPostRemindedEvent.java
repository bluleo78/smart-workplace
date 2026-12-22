package com.workplace.board.outbound;

import java.util.List;

/**
 * 필독 글의 확인을 다시 요청했음(WP-3167). 받는 사람은 게시판이 정해 싣는다 — 대상(범위 안 활성 사람)에서 확인한 사람과 보낸 사람을 뺀 것. 새 글 알림
 * 끄기(board_mute)는 「새 글」만이라 보지 않고, 알림 설정 스위치는 받는 쪽(notify)이 건다. 커밋 뒤에 받으므로 롤백된 요청은 알리지 않는다.
 *
 * @param tenantId 커밋 뒤 비동기 스레드가 RLS 를 다시 세울 워크스페이스
 * @param actorId 다시 알림을 보낸 사람
 */
public record BoardPostRemindedEvent(
    long tenantId, long boardId, long postId, long actorId, List<Long> recipientIds) {}
