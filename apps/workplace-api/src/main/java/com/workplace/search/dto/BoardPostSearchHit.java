package com.workplace.search.dto;

import com.workplace.board.dto.MatchedAttachment;
import java.time.Instant;

/**
 * 통합 검색 「게시판」 탭의 글 한 건(WP-3444). excerpt 는 본문에만 맞은 글의 맞은 곳 둘레 평문이며, 제목·작성자에 맞았거나 보이지 않는 곳에만 맞았으면
 * null. matchedAttachment 는 제목·본문·작성자가 아니라 첨부로만 맞은 글의 맞은 첨부이며 그 밖은 null(WP-3451).
 */
public record BoardPostSearchHit(
    long id,
    long boardId,
    String boardName,
    String title,
    String authorName,
    String excerpt,
    MatchedAttachment matchedAttachment,
    Instant createdAt) {}
