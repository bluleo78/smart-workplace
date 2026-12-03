package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.export.IssueExportDriveService;
import com.workplace.issue.export.IssueExportResponses;
import com.workplace.issue.export.IssueExportService;
import com.workplace.issue.export.SavedIssueExport;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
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

  private final IssueExportService exportService;
  private final IssueExportDriveService driveService;

  /** 파일 본문을 만들어 내려준다. 상한을 넘으면 X-Export-Truncated: true 를 단다. */
  @GetMapping("/export")
  @RequirePermission("project:read")
  public ResponseEntity<StreamingResponseBody> export(
      Authentication auth, @PathVariable String key, @RequestParam Map<String, String> params) {
    return IssueExportResponses.file(
        exportService.prepare((Long) auth.getPrincipal(), key, params));
  }

  /** 같은 파일을 내려주는 대신 내 드라이브 「내보낸 파일」 폴더에 저장하고 열기 링크를 돌려준다(WP-2315). */
  @PostMapping("/export/drive")
  @RequirePermission("project:read")
  public SavedIssueExport saveToDrive(
      Authentication auth, @PathVariable String key, @RequestParam Map<String, String> params) {
    Long me = (Long) auth.getPrincipal();
    return driveService.save(me, exportService.prepare(me, key, params));
  }
}
