package com.workplace.agentaccount.genialogin;

import com.workplace.agentaccount.dto.GeniaLoginResponse;
import com.workplace.agentaccount.dto.GeniaLoginStartRequest;
import com.workplace.agentaccount.genialogin.GeniaLoginService.SaveTarget;
import com.workplace.agentaccount.genialogin.dto.MyGeniaLoginStartRequest;
import com.workplace.global.security.RequireWebSession;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 개인 비서 Gen:iA 로그인 API(WP-2174) — 관리자 없이 본인이 브라우저로 Gen:iA 에 로그인해 얻은 accessToken 을 개인 비서 등록에 쓰게 한다.
 * 등록 화면이 토큰을 바로 받으므로 진행 성공 응답에 accessToken 을 한 번 실어 주고(그 뒤 세션 행에서 회수) 계정(agent_account)은 만들지 않는다.
 *
 * <p>권한은 웹 로그인 세션만 — 누구나 자기 진행만 시작·조회·취소할 수 있다(진행 조회가 로그인 주소·성공 토큰을 싣므로 남의 것은 404). 대상은 언제나 {@link
 * SaveTarget#MY_ASSISTANT} 라 관리자(AGENT_ACCOUNT) 흐름과 진행이 섞이지 않는다.
 */
@RestController
@RequestMapping("/api/v1/users/me/assistant/genia-logins")
@RequiredArgsConstructor
@RequireWebSession
public class MyGeniaLoginController {

  private final GeniaLoginService service;

  /**
   * 로그인 시작(201) — 인증 주소와 진행 id, 설정 주소 baseURL 을 돌려준다. 본문은 언제나 {} (accountId·label 이면 400). Gen:iA
   * 서버에 닿지 못하면 502.
   */
  @PostMapping
  public ResponseEntity<GeniaLoginResponse> start(
      @AuthenticationPrincipal Long userId, @RequestBody MyGeniaLoginStartRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(
            service.start(userId, new GeniaLoginStartRequest(null, null), SaveTarget.MY_ASSISTANT));
  }

  /**
   * 진행 상태 — 웹이 2초마다 부른다. 이 호출 안에서 간격이 됐을 때만 Gen:iA 를 폴링하고, 성공이면 accessToken 을 응답에 한 번 실어 준다(다음
   * 조회부터는 회수됨). 없음·남의 것·관리자(AGENT_ACCOUNT) 진행 404 — 개인 비서 경로가 관리자 진행을 읽지 못한다(WP-2174 리뷰 후속).
   */
  @GetMapping("/{loginId}")
  public GeniaLoginResponse status(
      @AuthenticationPrincipal Long userId, @PathVariable String loginId) {
    return service.status(userId, loginId, SaveTarget.MY_ASSISTANT);
  }

  /** 진행 취소(204) — 없어도 204(창 닫기 취소는 멱등). 다른 대상(관리자) 진행은 지우지 않고 404(WP-2174 리뷰 후속). */
  @DeleteMapping("/{loginId}")
  public ResponseEntity<Void> cancel(
      @AuthenticationPrincipal Long userId, @PathVariable String loginId) {
    service.cancel(userId, loginId, SaveTarget.MY_ASSISTANT);
    return ResponseEntity.noContent().build();
  }
}
