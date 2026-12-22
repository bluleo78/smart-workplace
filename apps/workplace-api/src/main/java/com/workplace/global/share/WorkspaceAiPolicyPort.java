package com.workplace.global.share;

/**
 * 워크스페이스 AI 정책 읽기 포트(WP-3175 리뷰). 읽기만 하는 좁은 포트를 둬서 AiPreferenceService(user)가
 * WorkspaceAiSettingService(auth)에 의존하지 않게 한다 — 두 서비스가 서로를 물고 도는 상호 의존을 없애려는 것이다(user 가 auth 를 전혀
 * import 하지 않는다는 뜻은 아니다). 구현은 auth 쪽이 맡는다.
 */
public interface WorkspaceAiPolicyPort {

  /**
   * AI 비서 웹 검색을 워크스페이스가 허용하는지. 관리자가 설정하지 않았으면 허용(true)이지만, 테넌트 컨텍스트가 없어 정책을 읽을 수 없으면
   * false(fail-closed — 막은 값을 우회하지 않게).
   */
  boolean webSearchAllowed();
}
