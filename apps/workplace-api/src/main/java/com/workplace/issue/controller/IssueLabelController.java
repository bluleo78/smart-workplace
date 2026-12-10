package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.service.IssueLabelService;
import com.workplace.label.dto.LabelSummary;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 이슈 라벨 변경 — PUT(집합 교체)과 PATCH(증분 추가·삭제, WP-2642). */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues/{number}/labels")
@RequiredArgsConstructor
public class IssueLabelController {

  private final IssueLabelService issueLabelService;

  /**
   * 라벨 집합 교체 요청 본문. labelNames(선택, WP-394)는 이름으로 붙일 라벨 — 없으면 만들어 labelIds 와 합친다. labelIds 의 원소도
   * null 이면 검증 오류(400)로 막는다 — 서비스까지 들어가면 NPE 로 500 이 난다(WP-500). labelNames 의 null 원소도 서비스 깊숙이 들어가기
   * 전에 PATCH addNames 와 같은 규칙(Bean Validation 필드 오류 400)으로 막는다(WP-2657).
   */
  public record ReplaceLabelsRequest(
      @NotNull List<@NotNull Long> labelIds, List<@NotNull String> labelNames) {}

  /**
   * 라벨 증분 변경 요청 본문(WP-2642). add·remove 는 바꾼 것만 — 서버가 지금 집합 기준으로 반영한다. addNames 는 이름으로 붙일 라벨(없으면
   * 만든다). 원소가 null 이면 검증 오류(400) — add·remove·addNames 모두(WP-2657).
   */
  public record PatchLabelsRequest(
      List<@NotNull Long> add, List<@NotNull Long> remove, List<@NotNull String> addNames) {}

  /** 라벨 집합 통째로 교체. */
  @PutMapping
  @RequirePermission("issue:write")
  public ResponseEntity<List<LabelSummary>> replace(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody ReplaceLabelsRequest req) {
    return ResponseEntity.ok(
        issueLabelService.replace(
            (Long) auth.getPrincipal(), key, number, req.labelIds(), req.labelNames()));
  }

  /** 라벨 증분 변경 — 그사이 다른 세션이 붙인 라벨을 지우지 않고 add/remove 한 것만 반영하며, 갱신 뒤 라벨 목록을 돌려준다. */
  @PatchMapping
  @RequirePermission("issue:write")
  public ResponseEntity<List<LabelSummary>> patch(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody PatchLabelsRequest req) {
    return ResponseEntity.ok(
        issueLabelService.patch(
            (Long) auth.getPrincipal(), key, number, req.add(), req.remove(), req.addNames()));
  }
}
