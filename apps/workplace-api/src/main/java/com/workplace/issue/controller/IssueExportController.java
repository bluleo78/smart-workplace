package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.export.IssueExportFormat;
import com.workplace.issue.export.IssueExportService;
import com.workplace.issue.export.IssueExportWriter;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 이슈 목록 내보내기(WP-2313) — 목록과 같은 필터·정렬로 거른 이슈를 xlsx·CSV 파일로 내려준다.
 *
 * <p>리터럴 경로 {@code /export} 는 IssueController 의 {@code /{number}} 보다 구체적이라 먼저 매칭된다. 열·파일 이름 결정 같은
 * 업무 로직은 {@link IssueExportService#prepare} 가 맡고, 여기서는 HTTP 헤더와 본문 스트리밍만 한다.
 */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues")
@RequiredArgsConstructor
public class IssueExportController {

  private static final MediaType XLSX =
      MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  private static final MediaType CSV = MediaType.parseMediaType("text/csv; charset=UTF-8");

  private final IssueExportService exportService;

  /** 파일 본문을 만들어 내려준다. 상한을 넘으면 X-Export-Truncated: true 를 단다. */
  @GetMapping("/export")
  @RequirePermission("project:read")
  public ResponseEntity<StreamingResponseBody> export(
      Authentication auth, @PathVariable String key, @RequestParam Map<String, String> params) {
    IssueExportService.Prepared p = exportService.prepare((Long) auth.getPrincipal(), key, params);
    ResponseEntity.BodyBuilder b =
        ResponseEntity.ok()
            .contentType(p.format() == IssueExportFormat.CSV ? CSV : XLSX)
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
