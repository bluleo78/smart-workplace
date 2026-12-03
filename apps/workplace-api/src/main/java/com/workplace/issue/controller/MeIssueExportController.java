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
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 내 작업 이슈 내보내기(WP-2314) — /me/issues 와 같은 필터·정렬로 거른, 내가 멤버인 모든 프로젝트의 이슈를 파일로 내려준다. 범위는 멤버십으로 제한하고,
 * 프로젝트 내보내기와 같은 project:read 권한을 요구한다 — 한 프로젝트는 못 받는 역할이 모든 프로젝트를 한 파일로 받는 길이 되지 않게.
 */
@RestController
@RequiredArgsConstructor
public class MeIssueExportController {

  private final IssueExportService exportService;
  private final IssueExportDriveService driveService;

  /** 파일 본문을 만들어 내려준다. 상한을 넘으면 X-Export-Truncated: true. */
  @GetMapping("/api/v1/me/issues/export")
  @RequirePermission("project:read")
  public ResponseEntity<StreamingResponseBody> export(
      Authentication auth, @RequestParam Map<String, String> params) {
    return IssueExportResponses.file(exportService.prepareMine((Long) auth.getPrincipal(), params));
  }

  /** 내 작업 내보내기를 내 드라이브 「내보낸 파일」 폴더에 저장한다(WP-2315). */
  @PostMapping("/api/v1/me/issues/export/drive")
  @RequirePermission("project:read")
  public SavedIssueExport saveToDrive(
      Authentication auth, @RequestParam Map<String, String> params) {
    Long me = (Long) auth.getPrincipal();
    return driveService.save(me, exportService.prepareMine(me, params));
  }
}
