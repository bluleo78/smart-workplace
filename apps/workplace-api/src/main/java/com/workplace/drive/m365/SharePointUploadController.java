package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointEmptyFileRequest;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointUploadCheckRequest;
import com.workplace.drive.m365.dto.SharePointUploadCheckResponse;
import com.workplace.drive.m365.dto.SharePointUploadChunkResponse;
import com.workplace.drive.m365.dto.SharePointUploadSessionResponse;
import com.workplace.drive.m365.dto.SharePointUploadStartRequest;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * SharePoint 라이브러리 업로드 API(WP-3310). 세션 호출은 주소를 {@code upload-sessions/current} 로 고정하고 토큰은 헤더로 받는다
 * — 주소에 넣으면 접근 로그에 남는다.
 */
@RestController
@RequestMapping("/api/v1/drive/m365")
@RequiredArgsConstructor
class SharePointUploadController {

  /** 업로드 토큰 헤더 — 없으면 서비스가 만료(404)로 답한다. */
  private static final String TOKEN_HEADER = "X-Upload-Token";

  private final SharePointUploadService uploads;

  /** 같은 이름의 파일 확인. */
  @PostMapping("/drives/{driveId}/upload-checks")
  public SharePointUploadCheckResponse check(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @Valid @RequestBody SharePointUploadCheckRequest req) {
    return uploads.check(callerId, driveId, req);
  }

  /** 업로드 세션 시작. */
  @PostMapping("/drives/{driveId}/upload-sessions")
  @ResponseStatus(HttpStatus.CREATED)
  public SharePointUploadSessionResponse start(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @Valid @RequestBody SharePointUploadStartRequest req) {
    return uploads.start(callerId, driveId, req);
  }

  /** 빈 파일 올리기. */
  @PostMapping("/drives/{driveId}/empty-files")
  @ResponseStatus(HttpStatus.CREATED)
  public SharePointItem createEmpty(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @Valid @RequestBody SharePointEmptyFileRequest req) {
    return uploads.createEmpty(callerId, driveId, req);
  }

  /** 세션 상태(이어 올리기). */
  @GetMapping("/upload-sessions/current")
  public SharePointUploadSessionResponse status(
      @AuthenticationPrincipal Long callerId,
      @RequestHeader(value = TOKEN_HEADER, required = false) String token) {
    return uploads.status(callerId, token);
  }

  /** 조각 PUT — 본문은 원시 바이트. */
  @PutMapping("/upload-sessions/current/chunks")
  public SharePointUploadChunkResponse putChunk(
      @AuthenticationPrincipal Long callerId,
      @RequestHeader(value = TOKEN_HEADER, required = false) String token,
      @RequestParam long offset,
      HttpServletRequest request)
      throws IOException {
    return uploads.putChunk(callerId, token, offset, request.getInputStream());
  }

  /** 업로드 완료. */
  @PostMapping("/upload-sessions/current/complete")
  @ResponseStatus(HttpStatus.CREATED)
  public SharePointItem complete(
      @AuthenticationPrincipal Long callerId,
      @RequestHeader(value = TOKEN_HEADER, required = false) String token) {
    return uploads.complete(callerId, token);
  }

  /** 업로드 취소. */
  @DeleteMapping("/upload-sessions/current")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void cancel(
      @AuthenticationPrincipal Long callerId,
      @RequestHeader(value = TOKEN_HEADER, required = false) String token) {
    uploads.cancel(callerId, token);
  }
}
