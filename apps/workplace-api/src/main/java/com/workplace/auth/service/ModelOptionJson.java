package com.workplace.auth.service;

import com.workplace.auth.dto.ModelOption;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * 저장하는 모델 목록 JSON 의 읽기·쓰기 한 곳(WP-3014) — Pod 가 보고한 목록({@link AgentReportedModelService})과 Gemini 계정
 * 받기 결과 (agentaccount 의 ModelProbeService)가 같은 저장 형식을 쓰므로 한 코덱으로 둔다. 쓰기는 같은 id 중복 제거·이름 채우기·개수 상한까지
 * 한 번에 하고, 읽기는 efforts 를 응답 계약({@link ModelOption})대로 대문자로 돌려준다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ModelOptionJson {

  /** 저장하는 모델 개수 상한 — 화면 선택지가 터무니없이 길어지지 않게. */
  public static final int MAX_MODELS = 100;

  /**
   * 저장 형식 — 응답 계약({@link ModelOption})이 바뀌어도 이미 저장된 JSON 이 깨지지 않게 저장용 레코드를 따로 둔다(지원 단계는 소문자 그대로).
   */
  private record Stored(String id, String label, List<String> efforts) {}

  private static final TypeReference<List<Stored>> STORED_LIST = new TypeReference<>() {};

  private final ObjectMapper objectMapper;

  /**
   * 저장 형식 JSON 으로 만든다 — id 없는 항목은 버리고, 같은 id 는 앞의 것만 남기며(순서 유지), 이름이 없으면 id 로 채우고, 최대 {@link
   * #MAX_MODELS} 개. null 은 빈 목록으로 본다.
   */
  public String toJson(List<ModelOption> models) {
    return serialize(normalize(models));
  }

  /** {@link #toJson} 의 앞 단계 — 저장할 목록을 정리만 한다(비었는지 보고 JSON 으로 쓸 때 정리를 두 번 하지 않게 따로 연다). */
  public List<ModelOption> normalize(List<ModelOption> models) {
    Map<String, ModelOption> byId = new LinkedHashMap<>();
    if (models != null) {
      for (ModelOption m : models) {
        if (m == null || m.id() == null || m.id().isBlank()) continue;
        byId.putIfAbsent(m.id(), ModelOption.withLabelFallback(m.id(), m.label(), m.efforts()));
      }
    }
    return byId.values().stream().limit(MAX_MODELS).toList();
  }

  /** {@link #normalize} 로 정리된 목록을 저장 형식 JSON 으로 쓴다. */
  public String serialize(List<ModelOption> normalized) {
    try {
      return objectMapper.writeValueAsString(
          normalized.stream().map(m -> new Stored(m.id(), m.label(), m.efforts())).toList());
    } catch (JacksonException e) {
      throw new IllegalStateException("모델 목록을 저장 형식으로 바꾸지 못했습니다", e);
    }
  }

  /**
   * 저장된 JSON 을 응답 계약({@link ModelOption})으로 읽는다 — efforts 는 대문자. JSON 이 없거나 읽지 못하면 빈 목록(드롭다운 전체가
   * 막히지 않게).
   */
  public List<ModelOption> read(String json) {
    if (json == null) return List.of();
    try {
      return objectMapper.readValue(json, STORED_LIST).stream()
          .map(
              s ->
                  ModelOption.withLabelFallback(
                      s.id(),
                      s.label(),
                      s.efforts() == null
                          ? null
                          : s.efforts().stream().map(e -> e.toUpperCase(Locale.ROOT)).toList()))
          .toList();
    } catch (JacksonException e) {
      // 저장 때 우리가 만든 JSON 이라 오지 않는다 — 와도 빈 목록으로.
      log.warn("저장된 모델 목록을 읽지 못해 빈 목록으로 대체");
      return List.of();
    }
  }
}
