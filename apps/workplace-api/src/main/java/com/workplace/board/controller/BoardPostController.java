package com.workplace.board.controller;

import com.workplace.board.dto.MentionCandidate;
import com.workplace.board.dto.PostDetail;
import com.workplace.board.dto.PostRow;
import com.workplace.board.dto.ReadStatus;
import com.workplace.board.dto.RemindResult;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.service.BoardPostService;
import com.workplace.board.service.BoardReadStatusService;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.dto.WithWebUrl;
import com.workplace.global.util.AppWebLinks;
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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 게시글 API(WP-3158) — 권한은 게시판별이라 서비스가 확인한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1")
public class BoardPostController {

  private final BoardPostService postService;
  private final BoardReadStatusService readStatusService;
  private final AppWebLinks webLinks;

  /** 게시판의 글 목록·검색. */
  @GetMapping("/boards/{boardId}/posts")
  public PageResponse<PostRow> list(
      @AuthenticationPrincipal Long userId,
      @PathVariable long boardId,
      @RequestParam(required = false) String q,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return postService.list(boardId, userId, q, page, size);
  }

  /** 글쓰기(201). */
  @PostMapping("/boards/{boardId}/posts")
  public ResponseEntity<WithWebUrl<PostDetail>> create(
      @AuthenticationPrincipal Long userId,
      @PathVariable long boardId,
      @Valid @RequestBody SavePostRequest request) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(withUrl(postService.create(boardId, userId, request)));
  }

  /** 본문 멘션 후보. */
  @GetMapping("/boards/{boardId}/mention-candidates")
  public List<MentionCandidate> mentionCandidates(
      @AuthenticationPrincipal Long userId, @PathVariable long boardId) {
    return postService.mentionCandidates(boardId, userId);
  }

  /** 최근 글. q 가 있으면 읽을 수 있는 모든 게시판에서 검색한다. */
  @GetMapping("/board-posts/recent")
  public PageResponse<PostRow> recent(
      @AuthenticationPrincipal Long userId,
      @RequestParam(required = false) String q,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return postService.recent(userId, q, page, size);
  }

  /** 내 북마크. */
  @GetMapping("/board-posts/bookmarks")
  public PageResponse<PostRow> bookmarks(
      @AuthenticationPrincipal Long userId,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return postService.bookmarks(userId, page, size);
  }

  /** 확인할 필독(WP-3167). */
  @GetMapping("/board-posts/must-read")
  public PageResponse<PostRow> mustRead(
      @AuthenticationPrincipal Long userId,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size) {
    return postService.mustRead(userId, page, size);
  }

  /** 필독 글 「확인」(멱등, 204). */
  @PostMapping("/board-posts/{id}/confirm")
  public ResponseEntity<Void> confirm(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    readStatusService.confirm(id, userId);
    return ResponseEntity.noContent().build();
  }

  /** 필독 글의 읽음 현황(WP-3167). */
  @GetMapping("/board-posts/{id}/read-status")
  public ReadStatus readStatus(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    return readStatusService.readStatus(id, userId);
  }

  /** 안 읽은 대상에게 다시 알림(WP-3167, 하루 한 번). */
  @PostMapping("/board-posts/{id}/remind")
  public RemindResult remind(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    return readStatusService.remind(id, userId);
  }

  /** 글 상세. */
  @GetMapping("/board-posts/{id}")
  public WithWebUrl<PostDetail> get(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    return withUrl(postService.get(id, userId));
  }

  /** 글 고치기. */
  @PutMapping("/board-posts/{id}")
  public WithWebUrl<PostDetail> update(
      @AuthenticationPrincipal Long userId,
      @PathVariable long id,
      @Valid @RequestBody SavePostRequest request) {
    return withUrl(postService.update(id, userId, request));
  }

  /** 글 지우기(204). */
  @DeleteMapping("/board-posts/{id}")
  public ResponseEntity<Void> delete(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    postService.delete(id, userId);
    return ResponseEntity.noContent().build();
  }

  /** 조회수 올리기(204). */
  @PostMapping("/board-posts/{id}/view")
  public ResponseEntity<Void> view(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    postService.view(id, userId);
    return ResponseEntity.noContent().build();
  }

  /** 북마크(멱등, 204). */
  @PutMapping("/board-posts/{id}/bookmark")
  public ResponseEntity<Void> bookmark(
      @AuthenticationPrincipal Long userId, @PathVariable long id) {
    postService.bookmark(id, userId);
    return ResponseEntity.noContent().build();
  }

  /** 북마크 빼기(멱등, 204). */
  @DeleteMapping("/board-posts/{id}/bookmark")
  public ResponseEntity<Void> unbookmark(
      @AuthenticationPrincipal Long userId, @PathVariable long id) {
    postService.unbookmark(id, userId);
    return ResponseEntity.noContent().build();
  }

  /** 글 화면 절대 주소를 덧붙인다(WP-3169). */
  private WithWebUrl<PostDetail> withUrl(PostDetail post) {
    return WithWebUrl.of(post, webLinks.boardPost(post.id()));
  }
}
