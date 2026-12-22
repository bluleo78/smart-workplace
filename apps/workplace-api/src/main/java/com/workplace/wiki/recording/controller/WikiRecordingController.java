package com.workplace.wiki.recording.controller;

import com.workplace.global.security.RequireWebSession;
import com.workplace.wiki.recording.dto.RecordingChunkResponse;
import com.workplace.wiki.recording.dto.RecordingListResponse;
import com.workplace.wiki.recording.dto.RecordingLocationResponse;
import com.workplace.wiki.recording.dto.RecordingPlaybackUrlResponse;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RecordingStartResponse;
import com.workplace.wiki.recording.dto.RecordingUploadResponse;
import com.workplace.wiki.recording.dto.RenameSpeakerRequest;
import com.workplace.wiki.recording.dto.StartRecordingRequest;
import com.workplace.wiki.recording.dto.UpdateStartedAtRequest;
import com.workplace.wiki.recording.dto.UtterancePageResponse;
import com.workplace.wiki.recording.service.RecordingPipeline;
import com.workplace.wiki.recording.service.RecordingPlaybackService;
import com.workplace.wiki.recording.service.RecordingService;
import com.workplace.wiki.recording.service.RecordingUploadService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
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
  private final RecordingService recordingService;
  private final RecordingPlaybackService playbackService;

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

  /** 노트의 녹음 목록과 새 녹음 가능 여부. */
  @GetMapping("/pages/{pageId}/recordings")
  public RecordingListResponse list(
      @AuthenticationPrincipal Long callerId, @PathVariable("pageId") long pageId) {
    return recordingService.list(callerId, pageId);
  }

  /** 녹음이 놓인 노트·공간. */
  @GetMapping("/recordings/{id}")
  public RecordingLocationResponse locate(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    return recordingService.locate(callerId, id);
  }

  /** 전문 한 쪽 — after 는 마지막으로 받은 순번. */
  @GetMapping("/recordings/{id}/utterances")
  public UtterancePageResponse utterances(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @RequestParam(defaultValue = "0") int after,
      @RequestParam(defaultValue = "200") int limit) {
    return recordingService.utterances(callerId, id, after, limit);
  }

  /** 녹음 시작 시각 고치기. */
  @PatchMapping("/recordings/{id}")
  public RecordingResponse updateStartedAt(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @Valid @RequestBody UpdateStartedAtRequest req) {
    return recordingService.updateStartedAt(callerId, id, req.startedAt());
  }

  /** 화자 이름 붙이기. */
  @PutMapping("/recordings/{id}/speakers/{no}")
  public RecordingResponse renameSpeaker(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @PathVariable("no") int no,
      @Valid @RequestBody RenameSpeakerRequest req) {
    return recordingService.renameSpeaker(callerId, id, no, req);
  }

  /**
   * 소리를 듣거나 내려받을 봉인 주소(4시간). download=true 면 attachment 로 내주는 주소이고 감사 1건을 남긴다.
   *
   * <p>POST 인 이유 — 내려받기 발급이 감사를 남기는 쓰기이고, 링크 미리보기·프리페치가 GET 으로 불러 감사가 쌓이지 않게 한다. 웹 로그인 세션 전용({@link
   * RequireWebSession}) — 주소는 4시간 동안 인증 없이 열리는 자격이라, 회수할 수 있는 API 토큰으로 만들어 두면 토큰을 회수해도 주소가 남는다(드라이브
   * 재생과 같은 기준).
   */
  @RequireWebSession
  @PostMapping("/recordings/{id}/playback-url")
  public RecordingPlaybackUrlResponse playbackUrl(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @RequestParam(name = "download", defaultValue = "false") boolean download) {
    return playbackService.issue(callerId, id, download);
  }

  /** 녹음 삭제 — 소리·전문·화자까지 모두 지운다. 204. */
  @DeleteMapping("/recordings/{id}")
  public ResponseEntity<Void> delete(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    recordingService.delete(callerId, id);
    return ResponseEntity.noContent().build();
  }

  /** 실패한 녹음의 「다시 시도」, 준비된 녹음의 「다시 변환」 — 204. */
  @PostMapping("/recordings/{id}/retry")
  public ResponseEntity<Void> retry(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    pipeline.retry(callerId, id);
    return ResponseEntity.noContent().build();
  }
}
