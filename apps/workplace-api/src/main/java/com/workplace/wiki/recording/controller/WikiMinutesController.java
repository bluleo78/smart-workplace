package com.workplace.wiki.recording.controller;

import com.workplace.wiki.recording.dto.MinutesState;
import com.workplace.wiki.recording.dto.StartMinutesRequest;
import com.workplace.wiki.recording.minutes.MinutesService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 노트 회의록 작성·되돌리기 API(WP-3233). 공유 링크 토큰 헤더는 읽지 않는다 — 공간 멤버만 쓴다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/wiki")
public class WikiMinutesController {

  private final MinutesService minutes;

  /** 회의록 작성 상태(보기 권한). 작업이 없어도 jobId: null 로 준다. */
  @GetMapping("/pages/{pageId}/minutes")
  public MinutesState state(
      @AuthenticationPrincipal Long callerId, @PathVariable("pageId") long pageId) {
    return minutes.state(callerId, pageId);
  }

  /** 회의록 작성 시작(편집 권한) — 202. 서버가 끝까지 쓰고, 상태가 바뀌면 녹음 알림으로 알린다. */
  @PostMapping("/pages/{pageId}/minutes")
  public ResponseEntity<MinutesState> start(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("pageId") long pageId,
      @Valid @RequestBody(required = false) StartMinutesRequest req) {
    return ResponseEntity.status(HttpStatus.ACCEPTED)
        .body(minutes.start(callerId, pageId, req == null ? null : req.mode()));
  }

  /** 회의록 되돌리기 — 누른 사람만. */
  @PostMapping("/pages/{pageId}/minutes/{jobId}/undo")
  public MinutesState undo(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("pageId") long pageId,
      @PathVariable("jobId") long jobId) {
    return minutes.undo(callerId, pageId, jobId);
  }
}
