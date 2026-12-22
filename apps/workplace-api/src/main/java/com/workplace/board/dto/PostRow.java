package com.workplace.board.dto;

import java.time.OffsetDateTime;

/** 게시판·최근·북마크 목록의 한 줄. hasAttachment 는 첨부 파일이 있는가다(본문 그림은 세지 않는다). */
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
    boolean bookmarked) {}
