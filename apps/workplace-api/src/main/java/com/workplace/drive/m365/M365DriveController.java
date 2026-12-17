package com.workplace.drive.m365;

import com.workplace.drive.m365.SharePointItemService.ContentStream;
import com.workplace.drive.m365.dto.M365LibrariesResponse;
import com.workplace.drive.m365.dto.SharePointFolderResponse;
import com.workplace.drive.m365.dto.SharePointItemResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** Microsoft 365 SharePoint 문서 라이브러리 탐색(읽기 전용) — 호출자 본인의 위임 토큰만 쓴다(WP-2991). */
@RestController
@RequestMapping("/api/v1/drive/m365")
@RequiredArgsConstructor
public class M365DriveController {

  private final SharePointLibraryService libraries;
  private final SharePointItemService items;

  /** 내 M365 계정별 Teams 팀·팔로우 사이트의 라이브러리 목록. */
  @GetMapping("/libraries")
  public M365LibrariesResponse libraries(@AuthenticationPrincipal Long callerId) {
    return libraries.list(callerId);
  }

  /** 폴더의 항목 목록 — itemId 가 없으면 라이브러리 루트. */
  @GetMapping("/drives/{driveId}/children")
  public SharePointFolderResponse children(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @RequestParam(required = false) String itemId,
      @RequestParam(required = false) Long accountId) {
    return items.children(callerId, driveId, itemId, accountId);
  }

  /** 항목 한 개의 메타와 경로. */
  @GetMapping("/drives/{driveId}/items/{itemId}")
  public SharePointItemResponse item(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @RequestParam(required = false) Long accountId) {
    return items.item(callerId, driveId, itemId, accountId);
  }

  /**
   * 파일 내용 중계. 스트림은 요청 스레드에서 먼저 열어(오류가 상태 코드로 나가게) 본문 복사만 비동기로 한다. {@code format=pdf} 는 Graph PDF
   * 변환, {@code download=true} 는 첨부 저장(아니면 inline). 파일명은 RFC 5987 {@code filename*=UTF-8''…} 로
   * 인코딩한다.
   */
  @GetMapping("/drives/{driveId}/items/{itemId}/content")
  public ResponseEntity<StreamingResponseBody> content(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @RequestParam(required = false) Long accountId,
      @RequestParam(required = false) String format,
      @RequestParam(defaultValue = "false") boolean download) {
    boolean pdf = "pdf".equalsIgnoreCase(format);
    ContentStream c = items.content(callerId, driveId, itemId, accountId, pdf);
    ResponseEntity.BodyBuilder b;
    try {
      b = contentHeaders(c, pdf, download);
    } catch (RuntimeException e) {
      // 본문 복사가 스트림을 넘겨받기 전에 실패하면 여기서 닫아 Graph 연결이 새지 않게 한다
      closeQuietly(c);
      throw e;
    }
    StreamingResponseBody body =
        out -> {
          try (var in = c.stream().body()) {
            in.transferTo(out);
          }
        };
    return b.body(body);
  }

  /**
   * 내용 응답 헤더를 만든다 — 파일명 disposition, 미디어 타입(해석 실패 시 octet-stream), 능동 콘텐츠 첨부 강제, CSP sandbox. PDF
   * 변환은 길이가 달라지므로 Content-Length 를 싣지 않는다.
   */
  private static ResponseEntity.BodyBuilder contentHeaders(
      ContentStream c, boolean pdf, boolean download) {
    String name = pdf && !c.name().toLowerCase().endsWith(".pdf") ? c.name() + ".pdf" : c.name();
    MediaType mediaType = pdf ? MediaType.APPLICATION_PDF : parseType(c.stream().contentType());
    // 남이 올린 html·svg 가 이 출처에서 문서로 열리지 않게 능동 콘텐츠는 항상 첨부로 내려 보낸다
    boolean attachment = download || isActiveContent(mediaType);
    ContentDisposition disposition =
        (attachment ? ContentDisposition.attachment() : ContentDisposition.inline())
            .filename(name, StandardCharsets.UTF_8)
            .build();
    ResponseEntity.BodyBuilder b =
        ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
            // 드라이브 원본과 같은 방어 — 직접 열어도 고유 출처 없는 샌드박스(nosniff 는 SecurityConfig 가 전역으로 붙인다)
            .header("Content-Security-Policy", "sandbox")
            .contentType(mediaType);
    if (c.stream().contentLength() != null && !pdf) {
      b.contentLength(c.stream().contentLength());
    }
    return b;
  }

  /** Content-Type 을 안전하게 해석한다 — 없거나 형식이 틀리면 octet-stream. */
  private static MediaType parseType(String type) {
    if (type == null || type.isBlank()) {
      return MediaType.APPLICATION_OCTET_STREAM;
    }
    try {
      return MediaType.parseMediaType(type);
    } catch (InvalidMediaTypeException e) {
      return MediaType.APPLICATION_OCTET_STREAM;
    }
  }

  /** 브라우저가 스크립트를 실행할 수 있는 형식(html·xhtml·svg·xml)인지. */
  private static boolean isActiveContent(MediaType t) {
    String s = t.getType() + "/" + t.getSubtype();
    return s.equals("text/html")
        || s.equals("application/xhtml+xml")
        || s.equals("image/svg+xml")
        || s.equals("text/xml")
        || s.equals("application/xml");
  }

  /** 스트림을 닫는다 — 이미 실패 중이라 닫기 오류는 무시한다. */
  private static void closeQuietly(ContentStream c) {
    try {
      c.stream().body().close();
    } catch (IOException | RuntimeException ignored) {
      // 원래 예외를 가리지 않는다
    }
  }
}
