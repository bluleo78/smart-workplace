// WP-139 AI 추천 질문 계약 — 백엔드 AiPreferencesResponse·AiSuggestionRequest/Response 와 1:1.
import type { AiScreenContext } from './aiScreenContext';

/** 사용자 AI 사용 설정(GET|PUT /users/me/ai-preferences). PUT 은 보낸 필드만 바꾼다(WP-55). */
export interface AiPreferences {
  suggestionsEnabled: boolean;
  /** WP-55: 메모리 사용 — 끄면 저장도 반영도 하지 않는다(목록은 남는다). */
  memoryEnabled: boolean;
  /** WP-3175: 웹 검색 개인 스위치(기본 꺼짐). 관리자가 허용하지 않아도 저장된 값은 그대로 오므로 화면은 webSearchAllowed 와 함께 판단한다. */
  webSearchEnabled: boolean;
  /** WP-3175: 관리자 허용(읽기 전용, 기본 켜짐). false 면 개인 스위치를 켤 수 없다. */
  webSearchAllowed: boolean;
}

/** PUT 본문 — 바꿀 필드만 보낸다(생략 = 그대로). 관리자 허용 값은 개인 API 로 바꾸지 않는다. */
export type AiPreferencesUpdate = Partial<Omit<AiPreferences, 'webSearchAllowed'>>;

/** 관리자 워크스페이스 AI 설정(GET|PUT /admin/workspace-ai-settings, WP-3175). */
export interface WorkspaceAiSettings {
  webSearchAllowed: boolean;
}

/** 빈 대화 추천 요청 — 화면 참고 칩이 켜져 있을 때만 screenContext 를 싣는다. */
export interface StarterSuggestionsRequest {
  screenContext?: AiScreenContext;
}

/** 빈 대화 추천 응답 — enabled=false 면 사용자가 추천을 껐다. */
export interface StarterSuggestionsResponse {
  items: string[];
  enabled: boolean;
}
