package com.workplace.file.controller;

import com.workplace.file.dto.CopyStagedFileRequest;
import com.workplace.file.dto.CreateStagedLinkRequest;
import com.workplace.file.dto.CreateStagedTextRequest;
import com.workplace.file.dto.StagedFileResponse;
import com.workplace.file.dto.StagedTextResponse;
import com.workplace.file.dto.StagedUploadLinkResponse;
import com.workplace.file.service.StagedFileCopyService;
import com.workplace.file.service.StagedUploadService;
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

/**
 * 스테이징 파일 API(WP-421) — 이슈·메시지·노트 등에 붙일 파일을 먼저 올려 두는 임시 첨부. 인증만 요구하고 권한 어노테이션은 두지 않는다: 파일을 묶는 쪽
 * 도메인이 클레임 때 자기 권한을 본다(복사 경로의 읽기 권한은 출처 도메인 리졸버가 본다). 서비스만 주입하므로 컨트롤러에 {@code @Transactional} 이 필요
 * 없다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/staged-files")
public class StagedFileController {
  private final StagedUploadService service;
  private final StagedFileCopyService copyService;

  /** 텍스트로 스테이징 파일 만들기 → 201 + fileId(24시간 안에 클레임하지 않으면 지워진다). */
  @PostMapping("/text")
  public ResponseEntity<StagedFileResponse> createText(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody CreateStagedTextRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.createText(callerId, req.name(), req.content()));
  }

  /** 일회용 PUT 링크 발급 → 201 + 10분짜리 URL(평문 토큰 포함, 이 응답에서만). {@code curl -T 파일 URL} 로 올린다. */
  @PostMapping("/upload-link")
  public ResponseEntity<StagedUploadLinkResponse> createUploadLink(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody CreateStagedLinkRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED).body(service.issueLink(callerId, req.name()));
  }

  /** 내가 올린 스테이징 텍스트 파일의 내용 읽기(WP-2228) → 200. 파일은 그대로 두므로 같은 fileId 를 여러 번 읽을 수 있다. */
  @GetMapping("/{fileId}/text")
  public StagedTextResponse readText(
      @AuthenticationPrincipal Long callerId, @PathVariable long fileId) {
    return service.readText(callerId, fileId);
  }

  /** 읽을 수 있는 첨부를 스테이징 파일로 복사(WP-1705) → 201 + fileId. 읽기 권한은 source 의 도메인 리졸버가 본다. */
  @PostMapping("/copy")
  public ResponseEntity<StagedFileResponse> copy(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody CopyStagedFileRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(copyService.copy(callerId, req.toSource(), req.name()));
  }
}
