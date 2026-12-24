package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointCopyStatusResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * SharePoint 복사 결과 확인 API(WP-3357). 주소는 {@code copies/current} 로 고정하고 토큰은 헤더로 받는다 — 주소에 넣으면 접근 로그에
 * 남는다.
 */
@RestController
@RequestMapping("/api/v1/drive/m365/copies")
@RequiredArgsConstructor
class SharePointCopyController {

  private final SharePointCopyService copies;

  /** 복사 상태 — 토큰 헤더가 없으면 서비스가 만료(404)로 답한다. */
  @GetMapping("/current")
  public SharePointCopyStatusResponse status(
      @AuthenticationPrincipal Long callerId,
      @RequestHeader(value = "X-Copy-Token", required = false) String token) {
    return copies.status(callerId, token);
  }
}
