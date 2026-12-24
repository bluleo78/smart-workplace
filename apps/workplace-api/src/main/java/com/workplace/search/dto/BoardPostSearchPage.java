package com.workplace.search.dto;

import java.util.List;

/**
 * 통합 검색 게시글 일치 한 페이지(WP-3444). 건수는 주지 않는다 — hasMore 는 size 보다 한 건 더 읽어 판정하고, 다음 쪽은 마지막 행의
 * (createdAt, id) 로 이어 받는다.
 */
public record BoardPostSearchPage(List<BoardPostSearchHit> items, boolean hasMore) {}
