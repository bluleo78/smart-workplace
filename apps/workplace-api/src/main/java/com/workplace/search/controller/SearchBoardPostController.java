package com.workplace.search.controller;

import com.workplace.global.time.SupportedDateTime;
import com.workplace.search.dto.BoardPostSearchPage;
import com.workplace.search.service.SearchBoardPostService;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 통합 검색의 게시글 검색 API(WP-3444). */
@Validated
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/search")
public class SearchBoardPostController {

  private final SearchBoardPostService service;

  /**
   * 호출자가 읽을 수 있는 모든 게시판의 글을 제목·본문·작성자 이름·첨부(파일 이름·추출 글자)로 찾는다(작성일 최신순). q 가 2자 미만이면 빈 결과. 다음 쪽은 이전
   * 쪽 마지막 행의 createdAt·id 를 beforeAt·beforeId 로 넘긴다(createdAt 은 받은 문자열 그대로).
   */
  @GetMapping("/board-posts")
  public ResponseEntity<BoardPostSearchPage> boardPosts(
      @AuthenticationPrincipal Long callerId,
      @RequestParam(value = "q", required = false) String q,
      @RequestParam(value = "beforeAt", required = false) @SupportedDateTime Instant beforeAt,
      @RequestParam(value = "beforeId", required = false) Long beforeId,
      @RequestParam(value = "size", required = false, defaultValue = "20")
          @Min(value = 1, message = "size 는 1~50 이어야 합니다")
          @Max(value = 50, message = "size 는 1~50 이어야 합니다")
          int size) {
    return ResponseEntity.ok(service.search(callerId, q, beforeAt, beforeId, size));
  }
}
