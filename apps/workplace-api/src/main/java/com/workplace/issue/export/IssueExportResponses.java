package com.workplace.issue.export;

import java.nio.charset.StandardCharsets;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** 내보내기 결과를 HTTP 파일 응답으로 바꾼다 — 프로젝트 내보내기와 내 작업 내보내기 컨트롤러가 함께 쓴다(WP-2314). */
public final class IssueExportResponses {

  private static final MediaType XLSX =
      MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  private static final MediaType CSV = MediaType.parseMediaType("text/csv; charset=UTF-8");

  private IssueExportResponses() {}

  /** 형식별 콘텐츠 타입 — 다운로드 응답과 드라이브 저장(WP-2315)이 같은 값을 쓴다. */
  static MediaType mediaType(IssueExportFormat format) {
    return format == IssueExportFormat.CSV ? CSV : XLSX;
  }

  /** 드라이브 업로드용 콘텐츠 타입 문자열. */
  static String contentType(IssueExportFormat format) {
    return mediaType(format).toString();
  }

  /** 준비된 결과를 파일 응답으로 만든다. 상한을 넘었으면 X-Export-Truncated: true 를 단다. */
  public static ResponseEntity<StreamingResponseBody> file(IssueExportService.Prepared p) {
    ResponseEntity.BodyBuilder b =
        ResponseEntity.ok()
            .contentType(mediaType(p.format()))
            .header(
                HttpHeaders.CONTENT_DISPOSITION,
                ContentDisposition.attachment()
                    .filename(p.filename(), StandardCharsets.UTF_8)
                    .build()
                    .toString());
    if (p.truncated()) {
      b.header("X-Export-Truncated", "true");
    }
    // 행은 이미 모았으므로(잘림 헤더 때문) 파일 본문만 응답 스트림에 바로 쓴다 — 바이트 배열로 한 번 더 담지 않는다.
    return b.body(out -> IssueExportWriter.write(p.format(), p.columns(), p.rows(), out));
  }
}
