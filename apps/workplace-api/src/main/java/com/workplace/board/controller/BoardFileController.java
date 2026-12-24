package com.workplace.board.controller;

import com.workplace.board.dto.BoardImageResponse;
import com.workplace.board.dto.PostDetail;
import com.workplace.board.service.BoardAttachmentService;
import com.workplace.board.service.BoardFileContent;
import com.workplace.board.service.BoardImageService;
import com.workplace.fileai.controller.ViewImageResponses;
import com.workplace.fileai.dto.ExtractedTextSlice;
import com.workplace.fileai.service.AttachmentViewService;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** 게시글 첨부·본문 그림 API(WP-3158) — 권한은 게시판별이라 서비스가 확인한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1")
public class BoardFileController {

  private final BoardAttachmentService attachmentService;
  private final BoardImageService imageService;
  private final AttachmentViewService attachmentView;

  /** 첨부로 쓸 파일 임시 업로드(201) — 돌려준 fileId 를 글 저장의 attachmentFileIds 에 담는다. */
  @PostMapping(
      value = "/boards/{boardId}/attachments",
      consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<PostDetail.Attachment> uploadAttachment(
      @AuthenticationPrincipal Long userId,
      @PathVariable long boardId,
      @RequestParam(value = "file", required = false) MultipartFile file) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(attachmentService.upload(boardId, userId, file));
  }

  /** 첨부 내려받기 — 글을 읽을 수 있고 그 글에 붙은 파일이어야 한다. */
  @GetMapping("/board-posts/{postId}/attachments/{fileId}/content")
  public ResponseEntity<Resource> attachment(
      @AuthenticationPrincipal Long userId, @PathVariable long postId, @PathVariable long fileId) {
    BoardFileContent file = attachmentService.load(userId, postId, fileId);
    return ResponseEntity.ok()
        .headers(headers(file, ContentDisposition.attachment()))
        .body(new FileSystemResource(file.path()));
  }

  /** 첨부 추출 글자 구간 읽기(WP-3450) — 다른 첨부의 /text 와 같은 응답. limit 상한 32,000자(초과는 줄인다). */
  @GetMapping("/board-posts/{postId}/attachments/{fileId}/text")
  public ResponseEntity<ExtractedTextSlice> attachmentText(
      @AuthenticationPrincipal Long userId,
      @PathVariable long postId,
      @PathVariable long fileId,
      @RequestParam(defaultValue = "0") int offset,
      @RequestParam(defaultValue = "32000") int limit) {
    return ResponseEntity.ok(attachmentService.readText(userId, postId, fileId, offset, limit));
  }

  /** 첨부를 모델 입력용 이미지로 보여 준다(WP-3450) — 형식·쪽 규칙은 {@link AttachmentViewService} 참조. */
  @GetMapping("/board-posts/{postId}/attachments/{fileId}/view")
  public ResponseEntity<byte[]> attachmentView(
      @AuthenticationPrincipal Long userId,
      @PathVariable long postId,
      @PathVariable long fileId,
      @RequestParam(required = false) Integer page) {
    return ViewImageResponses.of(
        attachmentView.view(attachmentService.resolveViewFileId(userId, postId, fileId), page));
  }

  /** 본문 그림 올리기(201). */
  @PostMapping(value = "/boards/{boardId}/images", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<BoardImageResponse> uploadImage(
      @AuthenticationPrincipal Long userId,
      @PathVariable long boardId,
      @RequestParam(value = "file", required = false) MultipartFile file) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(imageService.upload(boardId, userId, file));
  }

  /** 본문 그림 — inline. 인증이 필요한 그림이라 브라우저만 5분 캐시한다. */
  @GetMapping("/boards/{boardId}/images/{fileId}")
  public ResponseEntity<Resource> image(
      @AuthenticationPrincipal Long userId, @PathVariable long boardId, @PathVariable long fileId) {
    BoardFileContent file = imageService.load(boardId, userId, fileId);
    HttpHeaders headers = headers(file, ContentDisposition.inline());
    headers.setCacheControl(CacheControl.maxAge(Duration.ofMinutes(5)).cachePrivate());
    return ResponseEntity.ok().headers(headers).body(new FileSystemResource(file.path()));
  }

  /** 형식·이름·길이 헤더. */
  private static HttpHeaders headers(
      BoardFileContent file, ContentDisposition.Builder disposition) {
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(file.mimeType()));
    headers.setContentDisposition(
        disposition.filename(file.name(), StandardCharsets.UTF_8).build());
    headers.setContentLength(file.sizeBytes());
    // 올린 파일이 이 출처에서 실행되지 않게 — 다른 파일 내려받기와 같다(WP-1323).
    headers.set("Content-Security-Policy", "sandbox");
    return headers;
  }
}
