package com.workplace.search.service;

import com.workplace.board.service.BoardPostService;
import com.workplace.board.service.BoardPostService.SearchHits;
import com.workplace.global.util.UnicodeNames;
import com.workplace.search.dto.BoardPostSearchHit;
import com.workplace.search.dto.BoardPostSearchPage;
import java.time.Instant;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/** 통합 검색의 게시글 검색(WP-3444) — 읽을 수 있는 게시판을 거르는 권한과 검색 조건은 게시판 서비스가 갖고, 여기서는 검색어 길이와 쪽 나누기만 정한다. */
@Service
@RequiredArgsConstructor
public class SearchBoardPostService {

  /** 최소 검색어 길이(공백 뺀 길이 미만이면 빈 결과) — 다른 통합 검색 API 와 같다. */
  private static final int MIN_QUERY = 2;

  private final BoardPostService posts;

  /** 한 페이지. */
  public BoardPostSearchPage search(
      long callerId, String q, Instant beforeAt, Long beforeId, int size) {
    // 길이는 합성형으로 센다 — 분해형 한글 한 글자가 두 글자로 세어지지 않게.
    String query = q == null ? "" : UnicodeNames.toNfc(q).strip();
    if (query.replaceAll("\\s+", "").length() < MIN_QUERY) {
      return new BoardPostSearchPage(List.of(), false);
    }
    SearchHits hits = posts.search(callerId, query, beforeAt, beforeId, size);
    List<BoardPostSearchHit> items =
        hits.items().stream()
            .map(
                h ->
                    new BoardPostSearchHit(
                        h.id(),
                        h.boardId(),
                        h.boardName(),
                        h.title(),
                        h.authorName(),
                        h.excerpt(),
                        h.matchedAttachment(),
                        h.createdAt().toInstant()))
            .toList();
    return new BoardPostSearchPage(items, hits.hasMore());
  }
}
