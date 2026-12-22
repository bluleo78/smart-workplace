package com.workplace.wiki.recording.controller;

import com.workplace.wiki.recording.dto.RecordingChunkResponse;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RecordingStartResponse;
import com.workplace.wiki.recording.dto.RecordingUploadResponse;
import com.workplace.wiki.recording.dto.StartRecordingRequest;
import com.workplace.wiki.recording.service.RecordingPipeline;
import com.workplace.wiki.recording.service.RecordingUploadService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 노트 녹음 API(WP-3231). 공유 링크 토큰 헤더는 읽지 않는다 — 공간 멤버만 쓴다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/wiki")
public class WikiRecordingController {

  private final RecordingUploadService uploads;
  private final RecordingPipeline pipeline;

  /** 올리기 시작 — 201. */
  @PostMapping("/pages/{pageId}/recordings")
  public ResponseEntity<RecordingStartResponse> start(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("pageId") long pageId,
      @Valid @RequestBody StartRecordingRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED).body(uploads.start(callerId, pageId, req));
  }

  /** 이어 올리기용 상태. */
  @GetMapping("/recordings/{id}/upload")
  public RecordingUploadResponse uploadStatus(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    return uploads.status(callerId, id);
  }

  /** 조각 PUT — 본문은 메모리에 올리지 않고 요청 스트림으로 받는다. */
  @PutMapping("/recordings/{id}/chunks")
  public RecordingChunkResponse putChunk(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @RequestParam("offset") long offset,
      HttpServletRequest request)
      throws IOException {
    return new RecordingChunkResponse(
        uploads.receiveChunk(
            callerId, id, offset, request.getContentLengthLong(), request.getInputStream()));
  }

  /** 올리기 완료. */
  @PostMapping("/recordings/{id}/complete")
  public RecordingResponse complete(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    return uploads.complete(callerId, id);
  }

  /** 실패한 녹음의 「다시 시도」, 준비된 녹음의 「다시 변환」 — 204. */
  @PostMapping("/recordings/{id}/retry")
  public ResponseEntity<Void> retry(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    pipeline.retry(callerId, id);
    return ResponseEntity.noContent().build();
  }
}
