package com.workplace.board.controller;

import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.dto.PostDraftDetail;
import com.workplace.board.dto.PostDraftRow;
import com.workplace.board.service.BoardPostDraftService;
import com.workplace.global.dto.PageResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 게시글 초안 API(WP-3169) — 권한(게시판·확인할 사람)은 서비스가 확인한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1")
public class BoardPostDraftController {

  private final BoardPostDraftService draftService;

  /** 초안 만들기(201). */
  @PostMapping("/boards/{boardId}/post-drafts")
  public ResponseEntity<PostDraftDetail> create(
      @AuthenticationPrincipal Long userId,
      @PathVariable long boardId,
      @Valid @RequestBody CreatePostDraftRequest request) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(draftService.create(boardId, userId, request));
  }

  /** 내가 확인할 초안. */
  @GetMapping("/board-post-drafts")
  public PageResponse<PostDraftRow> list(
      @AuthenticationPrincipal Long userId,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return draftService.list(userId, page, size);
  }

  /** 초안 상세. */
  @GetMapping("/board-post-drafts/{id}")
  public PostDraftDetail get(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    return draftService.get(id, userId);
  }

  /** 초안 버리기(204). */
  @DeleteMapping("/board-post-drafts/{id}")
  public ResponseEntity<Void> discard(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    draftService.discard(id, userId);
    return ResponseEntity.noContent().build();
  }
}
