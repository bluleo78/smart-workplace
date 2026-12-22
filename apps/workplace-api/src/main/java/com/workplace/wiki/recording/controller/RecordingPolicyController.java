package com.workplace.wiki.recording.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.wiki.recording.dto.RecordingExpiringResponse;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingPolicyResponse;
import com.workplace.wiki.recording.service.RecordingPolicyService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 노트 회의 녹음 정책 관리자 API(WP-3232) — 「설정 › 앱 설정 › 노트」의 「회의 녹음」 구역이 부른다. 노트 공유 관리와 같은 화면이라 같은 권한({@code
 * wiki_share:manage})을 쓴다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/admin/wiki/recording-policy")
@RequirePermission("wiki_share:manage")
public class RecordingPolicyController {

  private final RecordingPolicyService policyService;

  /** 지금 정책과 붙어 있는 엔진(종류·호스트). */
  @GetMapping
  public RecordingPolicyResponse get() {
    return policyService.get();
  }

  /** 정책 저장 — 보관 기간을 줄이면 바로 한 번 정리한다. */
  @PutMapping
  public RecordingPolicyResponse update(@RequestBody RecordingPolicy req) {
    return policyService.update(req);
  }

  /** 그 보관 기간으로 바꾸면 지금 소리가 지워질 녹음 수. 기간을 비우면(계속 보관) 0. */
  @GetMapping("/preview")
  public RecordingExpiringResponse preview(
      @RequestParam(name = "retentionDays", required = false) Integer retentionDays) {
    return policyService.preview(retentionDays);
  }
}
