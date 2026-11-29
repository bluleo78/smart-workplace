package com.workplace.auth.dto;

import java.util.List;

/**
 * OpenAI 호환 모델 프로브 응답의 항목 원본 — ai-agent POST /models/list 이 옮긴 {@code { id, label?, efforts?, api?
 * }}.
 *
 * <p>{@code api}(WP-2174) 는 Gen:iA /v1/models 등 upstream 이 항목에 싣는 API 방식 표시 — 값이 {@code responses}
 * 면 chat completions 로 못 쓰는 모델이라 개인 비서 모델 목록에서 제외한다({@code
 * AssistantModelsController.isResponsesApi}). 필드가 없으면(null) 그대로 통과한다 — 샘플 없는 필터가 목록을 통째로 걸러내지
 * 않도록(Review Focus 5). 웹 응답 계약({@link ModelOption})에는 이 필드를 싣지 않는다.
 *
 * @param id 모델 식별자
 * @param label 표시명(없으면 null — 옵션 변환 시 id 로 채운다)
 * @param efforts 생각의 깊이 단계(WP-1322, 모르면 null)
 * @param api API 방식 표시(예: "responses") — 없으면 null
 */
public record ModelJson(String id, String label, List<String> efforts, String api) {

  /** 표시명이 없으면 id 로 채운 옵션 — 접두·표시 변환은 호출부(컨트롤러)가 한다. */
  public ModelOption toOption() {
    return ModelOption.withLabelFallback(id, label, efforts);
  }
}
