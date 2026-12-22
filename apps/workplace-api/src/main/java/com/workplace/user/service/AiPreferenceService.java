package com.workplace.user.service;

import com.workplace.global.share.WorkspaceAiPolicyPort;
import com.workplace.user.dto.AiPreferencesResponse;
import com.workplace.user.repository.UserRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * 사용자 AI 사용 설정 — 추천 질문(WP-139)과 메모리(WP-55) 켜기/끄기. 홈 채팅(추천·후속 질문·메모리 주입)과 메모리 대행 쓰기가 이 값을 본다.
 *
 * <p>추천·메모리 값은 "user" 표(RLS 비대상)라 어느 스레드에서 불러도 같지만, 웹 검색 허용(WP-3175)은 RLS 표 workspace_ai_setting 을
 * 읽어 테넌트 컨텍스트가 있어야 한다 — 컨텍스트가 없으면 허용하지 않음(false)으로 본다.
 */
@Service
@RequiredArgsConstructor
public class AiPreferenceService {

  /** 관리자가 막았을 때 개인 웹 검색 저장을 거절하는 문구(WP-3175). */
  static final String WEB_SEARCH_BLOCKED_MESSAGE = "관리자가 허용하지 않음";

  private final UserRepository userRepository;
  private final WorkspaceAiPolicyPort workspaceAiSettings;

  /** 추천 질문을 보일지 — 미설정이면 켜짐. */
  @Transactional(readOnly = true)
  public boolean suggestionsEnabled(long userId) {
    return userRepository.isAiSuggestionsEnabled(userId);
  }

  /** 메모리를 쓸지(WP-55) — 미설정이면 켜짐. 끄면 주입하지 않고 AI 대행 쓰기를 409 로 막는다. */
  @Transactional(readOnly = true)
  public boolean memoryEnabled(long userId) {
    return userRepository.isAiMemoryEnabled(userId);
  }

  /** AI 비서가 웹 검색을 쓸지(WP-3175) — 관리자 허용 AND 본인 스위치. 홈 채팅 요청이 ai-agent 로 싣는 값이다. */
  @Transactional(readOnly = true)
  public boolean webSearchEnabled(long userId) {
    return workspaceAiSettings.webSearchAllowed()
        && userRepository.findAiFlags(userId).webSearchEnabled();
  }

  /** 설정을 한 번에(설정 화면 조회·저장 응답) — 같은 행을 한 번만 읽는다. 웹 검색은 개인 저장값과 관리자 허용을 따로 싣는다. */
  @Transactional(readOnly = true)
  public AiPreferencesResponse current(long userId) {
    UserRepository.AiFlags f = userRepository.findAiFlags(userId);
    return new AiPreferencesResponse(
        f.suggestionsEnabled(),
        f.memoryEnabled(),
        f.webSearchEnabled(),
        workspaceAiSettings.webSearchAllowed());
  }

  /** 부분 저장 — null 인 값은 건드리지 않는다(present-flag, 판정 3). */
  @Transactional
  public void update(
      long userId, Boolean suggestionsEnabled, Boolean memoryEnabled, Boolean webSearchEnabled) {
    // 관리자가 막은 동안 웹 검색을 "켜는" 저장만 409 — 끄는 저장(false)은 허용한다(WP-3175 코드 리뷰: 다시 허용돼도 동의 없이 켜지지 않게).
    // 다른 값도 함께 바꾸지 않도록 쓰기 전에 먼저 확인한다.
    if (Boolean.TRUE.equals(webSearchEnabled) && !workspaceAiSettings.webSearchAllowed()) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, WEB_SEARCH_BLOCKED_MESSAGE);
    }
    if (suggestionsEnabled != null) {
      userRepository.updateAiSuggestionsEnabled(userId, suggestionsEnabled);
    }
    if (memoryEnabled != null) userRepository.updateAiMemoryEnabled(userId, memoryEnabled);
    if (webSearchEnabled != null) {
      userRepository.updateAiWebSearchEnabled(userId, webSearchEnabled);
    }
  }
}
