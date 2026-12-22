package com.workplace.board.controller;

import com.workplace.board.dto.CommentResponse;
import com.workplace.board.dto.SaveCommentRequest;
import com.workplace.board.service.BoardCommentService;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 게시글 댓글 API(WP-3158) — 권한은 게시판별이라 서비스가 확인한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1")
public class BoardCommentController {

  private final BoardCommentService commentService;

  /** 글의 댓글 전체(오래된 순). */
  @GetMapping("/board-posts/{postId}/comments")
  public List<CommentResponse> list(
      @AuthenticationPrincipal Long userId, @PathVariable long postId) {
    return commentService.list(postId, userId);
  }

  /** 댓글 쓰기(201). */
  @PostMapping("/board-posts/{postId}/comments")
  public ResponseEntity<CommentResponse> create(
      @AuthenticationPrincipal Long userId,
      @PathVariable long postId,
      @Valid @RequestBody SaveCommentRequest request) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(commentService.create(postId, userId, request.body()));
  }

  /** 댓글 고치기. */
  @PutMapping("/board-comments/{id}")
  public CommentResponse update(
      @AuthenticationPrincipal Long userId,
      @PathVariable long id,
      @Valid @RequestBody SaveCommentRequest request) {
    return commentService.update(id, userId, request.body());
  }

  /** 댓글 지우기(204). */
  @DeleteMapping("/board-comments/{id}")
  public ResponseEntity<Void> delete(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    commentService.delete(id, userId);
    return ResponseEntity.noContent().build();
  }
}
