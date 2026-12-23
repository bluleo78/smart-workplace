package com.workplace.board.dto;

import java.time.OffsetDateTime;

/** 내가 확인할 초안 목록 한 줄(WP-3169) — 본문은 싣지 않는다. */
public record PostDraftRow(
    long id,
    long boardId,
    String boardName,
    String title,
    PersonRef createdBy,
    OffsetDateTime createdAt) {}
