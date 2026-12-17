package com.workplace.drive.m365;

import com.workplace.drive.m365.SharePointItemService.ContentStream;
import com.workplace.drive.m365.dto.M365LibrariesResponse;
import com.workplace.drive.m365.dto.SharePointFolderResponse;
import com.workplace.drive.m365.dto.SharePointItemResponse;
import com.workplace.drive.m365.exception.SharePointContentAbortedException;
import com.workplace.file.service.MimeNormalizer;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Microsoft 365 SharePoint 문서 라이브러리 탐색(읽기 전용) — 호출자 본인의 위임 토큰만 쓴다(WP-2991). */
@Slf4j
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
   * 파일 내용 중계. Graph 스트림을 먼저 열어(오류가 상태 코드로 나가게) 헤더를 정한 뒤 요청 스레드에서 그대로 복사하고, 성공·실패·끊김 모두에서 스트림을 닫는다.
   * 비동기(StreamingResponseBody)는 전역 비동기 제한 300초에 큰 다운로드가 잘려 쓰지 않는다(WP-2991 리뷰 후속). 멈춘 원본은 {@link
   * com.workplace.mail.outbound.GraphApiClient#openStream} 의 읽기 멈춤 제한이 끊는다. {@code format=pdf} 는
   * Graph PDF 변환, {@code download=true} 는 첨부 저장(아니면 inline). 파일명은 RFC 5987 {@code
   * filename*=UTF-8''…} 로 인코딩한다.
   *
   * <p>첫 조각을 읽다 실패하면 내용 헤더를 붙이기 전이라 전역 핸들러의 오류 응답(JSON)이 그대로 나가고, 그 뒤의 실패는 {@link #copy} 가 정한 대로
   * 연결을 끊는다(원본 읽기) 또는 debug 로그만 남긴다(클라이언트가 끊음).
   */
  @GetMapping("/drives/{driveId}/items/{itemId}/content")
  public void content(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @RequestParam(required = false) Long accountId,
      @RequestParam(required = false) String format,
      @RequestParam(defaultValue = "false") boolean download,
      HttpServletResponse response)
      throws IOException {
    boolean pdf = "pdf".equalsIgnoreCase(format);
    ContentStream c = items.content(callerId, driveId, itemId, accountId, pdf);
    try (InputStream in = c.stream().body()) {
      byte[] buffer = new byte[8192];
      // 첫 조각을 헤더보다 먼저 읽는다 — 여기서 실패하면 첨부 파일명·길이·타입을 아직 붙이지 않았으니 전역 핸들러의 500 JSON 이 그대로 나가고,
      // response.reset() 으로 보안·CORS 헤더까지 지우지 않아도 된다(WP-2991 리뷰 후속)
      int n = in.read(buffer);
      writeHeaders(response, c, pdf, download);
      copy(in, buffer, n, response);
    }
  }

  /**
   * 이미 읽은 첫 조각({@code n} 바이트, 빈 파일이면 -1)부터 원본 끝까지 응답으로 복사한다. 읽기(원본 쪽)와 쓰기(클라이언트 쪽) 실패를 나눠
   * 처리한다(WP-2991 리뷰 후속).
   *
   * <ul>
   *   <li>읽기 실패: 응답이 이미 시작돼 상태를 바꿀 수 없으니 {@link SharePointContentAbortedException} 으로 감싸 던진다 — 전역
   *       핸들러가 JSON 을 덧붙이지 않고 다시 던져 연결이 끊기므로, 길이 없는 PDF 변환도 잘린 파일이 완료로 보이지 않는다.
   *   <li>쓰기 실패: 클라이언트가 끊은 것이라 debug 로그만 남기고 그대로 던진다.
   * </ul>
   */
  private static void copy(InputStream in, byte[] buffer, int n, HttpServletResponse response)
      throws IOException {
    OutputStream out = response.getOutputStream();
    while (n >= 0) {
      try {
        out.write(buffer, 0, n);
      } catch (IOException e) {
        log.debug("SharePoint 내용 중계 중 클라이언트 연결 끊김: cause={}", e.getClass().getSimpleName());
        throw e;
      }
      try {
        n = in.read(buffer);
      } catch (IOException e) {
        log.warn("SharePoint 내용 중계가 전송 중에 원본 읽기 실패로 끊김: cause={}", e.getClass().getSimpleName());
        throw new SharePointContentAbortedException(e);
      }
    }
  }

  /**
   * 내용 응답 헤더를 쓴다 — 파일명 disposition, 미디어 타입(해석 실패 시 octet-stream), 능동 콘텐츠 첨부 강제, CSP sandbox. PDF
   * 변환은 길이가 달라지므로 Content-Length 를 싣지 않는다.
   */
  private static void writeHeaders(
      HttpServletResponse response, ContentStream c, boolean pdf, boolean download) {
    String name = pdf && !c.name().toLowerCase().endsWith(".pdf") ? c.name() + ".pdf" : c.name();
    MediaType mediaType = pdf ? MediaType.APPLICATION_PDF : parseType(c.stream().contentType());
    // 남이 올린 html·svg 가 이 출처에서 문서로 열리지 않게 능동 콘텐츠는 항상 첨부로 내려 보낸다
    boolean attachment =
        download
            || MimeNormalizer.isActiveDocumentMime(
                mediaType.getType().toLowerCase() + "/" + mediaType.getSubtype().toLowerCase());
    ContentDisposition disposition =
        (attachment ? ContentDisposition.attachment() : ContentDisposition.inline())
            .filename(name, StandardCharsets.UTF_8)
            .build();
    response.setStatus(HttpServletResponse.SC_OK);
    response.setHeader(HttpHeaders.CONTENT_DISPOSITION, disposition.toString());
    // 드라이브 원본과 같은 방어 — 직접 열어도 고유 출처 없는 샌드박스(nosniff 는 SecurityConfig 가 전역으로 붙인다)
    response.setHeader("Content-Security-Policy", "sandbox");
    response.setContentType(mediaType.toString());
    if (c.stream().contentLength() != null && !pdf) {
      response.setContentLengthLong(c.stream().contentLength());
    }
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
}
