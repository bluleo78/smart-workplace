package com.workplace.approval.controller;

import com.workplace.approval.service.ApprovalAttachmentService;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.share.AttachmentFilePort;
import java.nio.charset.StandardCharsets;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** 결재 문서 첨부 API(WP-3193) — 임시 업로드와 내려받기. 붙이고 빼는 것은 문서 저장·상신의 attachmentFileIds 로 한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/approval")
@RequirePermission("approval:use")
public class ApprovalAttachmentController {

  private final ApprovalAttachmentService service;

  /** 첨부로 쓸 파일 임시 업로드(201) — 돌려준 fileId 를 attachmentFileIds 에 담는다. */
  @PostMapping(value = "/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<AttachmentFilePort.Attachment> upload(
      Authentication auth, @RequestParam(value = "file", required = false) MultipartFile file) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.upload((Long) auth.getPrincipal(), file));
  }

  /** 첨부 내려받기 — 문서를 볼 수 있고 그 문서에 붙은 파일이어야 한다. */
  @GetMapping("/documents/{id}/attachments/{fileId}/content")
  public ResponseEntity<Resource> content(
      Authentication auth, @PathVariable long id, @PathVariable long fileId) {
    AttachmentFilePort.Content file = service.load((Long) auth.getPrincipal(), id, fileId);
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(file.mimeType()));
    headers.setContentDisposition(
        ContentDisposition.attachment().filename(file.name(), StandardCharsets.UTF_8).build());
    headers.setContentLength(file.sizeBytes());
    // 올린 파일이 이 출처에서 실행되지 않게 — 다른 파일 내려받기와 같다(WP-1323).
    headers.set("Content-Security-Policy", "sandbox");
    return ResponseEntity.ok().headers(headers).body(new FileSystemResource(file.path()));
  }
}
