package com.workplace.file.controller;

import com.workplace.file.dto.FileUploadResponse;
import com.workplace.file.service.FileUploadService;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.service.MimeNormalizer;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

/**
 * 코어 임시 업로드 API — 인증만 요구하고 권한 어노테이션은 두지 않는다.
 *
 * <p>정보 조회·내려받기는 서비스가 업로더 본인({@code UPLOADED_BY})이고 내부 범주가 아닌 파일만 허용한다. 예전 {@code ai:write} 는 권한
 * 카탈로그에 없어 모든 계정이 403 이었다(WP-3241).
 */
@RestController
@RequestMapping("/api/v1/files")
@RequiredArgsConstructor
public class FileUploadController {

  private final FileUploadService fileUploadService;

  @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<List<FileUploadResponse>> uploadFiles(
      @RequestParam("files") List<MultipartFile> files, Authentication authentication)
      throws IOException {
    Long userId = (Long) authentication.getPrincipal();
    List<FileUploadResponse> responses = fileUploadService.uploadFiles(files, userId);
    return ResponseEntity.ok(responses);
  }

  @GetMapping("/{fileId}")
  public ResponseEntity<FileUploadResponse> getFileInfo(
      @PathVariable Long fileId, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    FileUploadResponse response = fileUploadService.getFileInfo(fileId, userId);
    return ResponseEntity.ok(response);
  }

  /**
   * 파일 콘텐츠 다운로드. OOM 방지를 위해 byte[] 대신 Resource(스트리밍)로 응답한다. Spring의 ResourceHttpMessageConverter가
   * 청크 단위로 전송하므로 대용량 파일(동영상 최대 1GB)도 힙 메모리를 과소비하지 않는다.
   */
  @GetMapping("/{fileId}/content")
  public ResponseEntity<Resource> getFileContent(
      @PathVariable Long fileId, Authentication authentication) throws IOException {
    Long userId = (Long) authentication.getPrincipal();
    FileContentResult result = fileUploadService.getFileContent(fileId, userId);

    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(result.mimeType()));
    // WP-1406: 이미지 4종만 inline, 그 외(html·svg 등)는 attachment 로 내려 API 출처에서 렌더되지 않게 한다.
    ContentDisposition.Builder disposition =
        MimeNormalizer.INLINE_CONTENT_MIMES.contains(result.mimeType())
            ? ContentDisposition.inline()
            : ContentDisposition.attachment();
    headers.setContentDisposition(
        disposition.filename(result.originalName(), StandardCharsets.UTF_8).build());
    headers.setContentLength(result.size());
    // WP-1323: 드라이브 파일 원본도 이 경로로 읽을 수 있다 — AI 가 만든 text/html·svg 가 이 출처로 실행되지 않게 샌드박스.
    headers.set("Content-Security-Policy", "sandbox");

    return ResponseEntity.ok().headers(headers).body(result.resource());
  }
}
