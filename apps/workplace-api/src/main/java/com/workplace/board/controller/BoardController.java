package com.workplace.board.controller;

import com.workplace.board.dto.BoardDetail;
import com.workplace.board.dto.BoardSummary;
import com.workplace.board.dto.DeleteBoardRequest;
import com.workplace.board.dto.SaveBoardRequest;
import com.workplace.board.service.BoardPermissions;
import com.workplace.board.service.BoardService;
import com.workplace.global.security.RequirePermission;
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

/** 게시판 API(WP-3158) — 만들기만 {@code board:manage} 를 요구하고, 나머지는 게시판별 권한을 서비스가 확인한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/boards")
public class BoardController {

  private final BoardService boardService;

  /** 내가 읽을 수 있는 게시판 목록. */
  @GetMapping
  public List<BoardSummary> list(@AuthenticationPrincipal Long userId) {
    return boardService.list(userId);
  }

  /** 게시판 만들기(201). */
  @PostMapping
  @RequirePermission(BoardPermissions.MANAGE_PERMISSION)
  public ResponseEntity<BoardDetail> create(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody SaveBoardRequest request) {
    return ResponseEntity.status(HttpStatus.CREATED).body(boardService.create(userId, request));
  }

  /** 게시판 상세. */
  @GetMapping("/{id}")
  public BoardDetail get(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    return boardService.get(userId, id);
  }

  /** 설정 저장. */
  @PutMapping("/{id}")
  public BoardDetail update(
      @AuthenticationPrincipal Long userId,
      @PathVariable long id,
      @Valid @RequestBody SaveBoardRequest request) {
    return boardService.update(userId, id, request);
  }

  /** 게시판 삭제 — 본문의 게시판 이름으로 확인한다. */
  @DeleteMapping("/{id}")
  public ResponseEntity<Void> delete(
      @AuthenticationPrincipal Long userId,
      @PathVariable long id,
      @Valid @RequestBody DeleteBoardRequest request) {
    boardService.delete(userId, id, request);
    return ResponseEntity.noContent().build();
  }

  /** 새 글 알림 끄기(멱등, 204). */
  @PutMapping("/{id}/mute")
  public ResponseEntity<Void> mute(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    boardService.mute(userId, id);
    return ResponseEntity.noContent().build();
  }

  /** 새 글 알림 다시 켜기(멱등, 204). */
  @DeleteMapping("/{id}/mute")
  public ResponseEntity<Void> unmute(@AuthenticationPrincipal Long userId, @PathVariable long id) {
    boardService.unmute(userId, id);
    return ResponseEntity.noContent().build();
  }
}
