package com.workplace.help.controller;

import com.workplace.help.dto.HelpSectionResponse;
import com.workplace.help.exception.HelpSectionNotFoundException;
import com.workplace.help.service.HelpAccess;
import com.workplace.help.service.HelpAccessResolver;
import com.workplace.help.service.HelpManualCatalog;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 매뉴얼 절 조회 API(WP-1510) — 로그인한 누구나. MCP manual 도구가 검색 결과의 id 로 절 본문을 읽는다. 관리자 전용 장의 절은 관리자 역할에게만
 * 보이고(권한으로 그 장의 화면을 여는 구성원 포함, WP-3127), 아니면 없는 id 와 같은 404 다(검색과 같은 판단 — HelpAccess). 응답 links 에서도
 * 그런 절 id 는 뺀다.
 *
 * <p>id 는 경로 한 칸이다. 대체 id {@code <chapter>#<slug>} 의 {@code #} 은 호출자가 %23 으로 인코딩해
 * 보내고(encodeURIComponent), 스프링이 풀어 준다. PathPatternParser 는 {@code .} 을 확장자로 떼지 않아 {@code
 * agents.token} 도 통째로 잡힌다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/help")
public class HelpSectionController {

  private final HelpManualCatalog catalog;
  private final HelpAccessResolver accessResolver;

  /** 절 하나를 돌려준다. 없거나 볼 수 없으면 404. */
  @GetMapping("/sections/{id}")
  public ResponseEntity<HelpSectionResponse> section(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") String id) {
    // 접근은 요청에 한 번 만든다(WP-3127) — 절 조회와 links 거르기가 같은 판을 쓴다
    HelpAccess access = accessResolver.resolve(callerId);
    return catalog
        // links 도 같은 판단·같은 목록 판으로 거른다 — 관리자 장 절 id 를 구성원에게 드러내지 않게
        .lookup(id, access)
        .map(f -> HelpSectionResponse.from(f.entry(), f.links()))
        .map(ResponseEntity::ok)
        .orElseThrow(HelpSectionNotFoundException::new);
  }
}
