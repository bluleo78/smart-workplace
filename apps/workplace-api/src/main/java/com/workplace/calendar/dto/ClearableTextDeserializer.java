package com.workplace.calendar.dto;

import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.deser.std.StdDeserializer;

/**
 * 「안 보냄」과 「비움」을 가르는 문자열 역직렬화기(WP-3351) — JSON null 은 빈 문자열(비움)로, 키가 없으면 null(안 보냄)로 읽는다. 문자열은 그대로
 * 둔다.
 */
public final class ClearableTextDeserializer extends StdDeserializer<String> {

  public ClearableTextDeserializer() {
    super(String.class);
  }

  @Override
  public String deserialize(JsonParser p, DeserializationContext ctxt) {
    return ctxt.readValue(p, String.class);
  }

  /** 명시적 JSON null — 값을 비우겠다는 뜻. */
  @Override
  public String getNullValue(DeserializationContext ctxt) {
    return "";
  }

  /** 키 자체가 없음 — 기본 구현은 getNullValue 로 넘어가므로 따로 막는다. */
  @Override
  public Object getAbsentValue(DeserializationContext ctxt) {
    return null;
  }
}
