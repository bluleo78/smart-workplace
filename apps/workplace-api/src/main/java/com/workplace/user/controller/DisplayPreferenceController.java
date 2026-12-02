package com.workplace.user.controller;

import com.workplace.user.dto.DisplayPreferencesResponse;
import com.workplace.user.dto.UpdateDisplayPreferencesRequest;
import com.workplace.user.service.DisplayPreferenceService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** 본인 화면 설정(WP-2269). 권한 체크 없음 — 누구나 자기 설정만 바꾼다(AiPreferenceController 와 같은 self-service). */
@RestController
@RequestMapping("/api/v1/users/me/display-preferences")
@RequiredArgsConstructor
public class DisplayPreferenceController {

  private final DisplayPreferenceService service;

  /** 현재 설정. */
  @GetMapping
  public DisplayPreferencesResponse get(@AuthenticationPrincipal Long callerId) {
    return service.current(callerId);
  }

  /** 저장한 값을 그대로 돌려준다(다시 읽지 않는다 — 같은 호출이 쓴 값이 곧 현재 값). 값이 없으면 400. */
  @PutMapping
  public DisplayPreferencesResponse update(
      @AuthenticationPrincipal Long callerId, @RequestBody UpdateDisplayPreferencesRequest req) {
    if (req.bodyFontSize() == null) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "바꿀 설정이 없어요");
    }
    service.update(callerId, req.bodyFontSize());
    return new DisplayPreferencesResponse(req.bodyFontSize());
  }
}
