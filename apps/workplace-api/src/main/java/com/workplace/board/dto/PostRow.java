package com.workplace.board.dto;

import java.time.OffsetDateTime;

/**
 * 게시판·최근·북마크 목록의 한 줄. hasAttachment 는 첨부 파일이 있는가다(본문 그림은 세지 않는다). summary 는 본문 앞부분의 평문(최대 120자, 없으면
 * 빈 문자열), coverImageUrl 은 본문의 첫 그림(없으면 null).
 */
public record PostRow(
    long id,
    long boardId,
    String boardName,
    int postNo,
    String title,
    PersonRef author,
    OffsetDateTime createdAt,
    int viewCount,
    int commentCount,
    boolean hasAttachment,
    boolean bookmarked,
    String summary,
    String coverImageUrl) {}
