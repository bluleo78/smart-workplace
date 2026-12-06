package com.workplace.issue.controller;

import com.workplace.issue.dto.UpdateReviewNotesRequest;
import com.workplace.issue.dto.UpdateReviewNotesResponse;
import com.workplace.issue.service.AgentWorkReviewNoteService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** REVIEW 상태 AI 작업 행의 note 만 일괄 교체(WP-2444) — 이슈 키 목록 + 새 문구. */
@RestController
@RequiredArgsConstructor
public class AgentWorkReviewNoteController {

  private final AgentWorkReviewNoteService service;

  /** 이슈 키 목록의 REVIEW 행 note 를 새 문구로 바꾸고, 실제로 바뀐 키를 돌려준다. */
  @PutMapping("/api/v1/agent-work/review-notes")
  public ResponseEntity<UpdateReviewNotesResponse> update(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody UpdateReviewNotesRequest req) {
    return ResponseEntity.ok(
        new UpdateReviewNotesResponse(service.update(callerId, req.issueKeys(), req.note())));
  }
}
