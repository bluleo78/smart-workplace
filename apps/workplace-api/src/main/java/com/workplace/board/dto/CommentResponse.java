package com.workplace.board.dto;

import java.time.OffsetDateTime;

/** 댓글 한 건. edited 는 본문을 실제로 고쳤는지, canEdit·canDelete 는 요청한 사람 기준이다. */
public record CommentResponse(
    long id,
    PersonRef author,
    String body,
    OffsetDateTime createdAt,
    OffsetDateTime updatedAt,
    boolean edited,
    boolean canEdit,
    boolean canDelete) {}
