package com.workplace.board.outbound;

import java.util.List;

/**
 * 게시글이 새로 올라왔음(WP-3158). 받는 사람은 게시판이 정해 싣는다 — 범위 안 활성 사람과 사람 게시판 관리자에서 쓴 사람·그 게시판 알림을 끈 사람을 뺀 것(AI
 * 제외: 전사 글 하나가 모든 AI 작업 루프를 깨우지 않게). 알림 설정 스위치는 받는 쪽(notify)이 건다. 커밋 뒤에 받으므로 롤백된 글은 알리지 않는다.
 *
 * @param tenantId 커밋 뒤 비동기 스레드가 RLS 를 다시 세울 워크스페이스
 * @param actorId 글쓴이
 */
public record BoardPostCreatedEvent(
    long tenantId, long boardId, long postId, long actorId, List<Long> recipientIds) {}
