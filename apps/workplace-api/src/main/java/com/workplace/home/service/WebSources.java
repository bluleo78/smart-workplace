package com.workplace.home.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/**
 * WP-3188: WebSearch 결과 단계의 웹 출처(webSources) 검증기.
 *
 * <p>ai-agent 가 이미 거르지만 API 가 다시 거른다 — 웹이 링크로 그리므로 javascript: 같은 URL·과도한 개수·긴 문자열이 저장·발행되지 않게 하는
 * 마지막 관문이다. 규칙은 ai-agent 와 같다: http/https 만, 최대 10개, url ≤ 2000자, title ≤ 300자, URL 중복 제거.
 */
final class WebSources {

  static final int MAX_COUNT = 10;
  static final int MAX_URL = 2000;
  static final int MAX_TITLE = 300;

  private WebSources() {}

  /**
   * 원본 노드를 검증된 {title?, url} 목록으로 만든다. 배열이 아니거나 통과한 항목이 없으면 빈 목록(호출부가 키를 만들지 않는다).
   *
   * <p>title 이 문자열이 아니거나 앞뒤 공백을 걷어 비면 빼고(항목은 유지), 아니면 300자로 자른다.
   */
  static List<Map<String, String>> sanitize(JsonNode raw) {
    List<Map<String, String>> out = new ArrayList<>();
    if (raw == null || !raw.isArray()) return out;
    Set<String> seen = new LinkedHashSet<>();
    for (JsonNode item : raw) {
      if (out.size() >= MAX_COUNT) break;
      if (!item.isObject() || !item.path("url").isString()) continue;
      String url = item.path("url").asString("").trim();
      if (url.isEmpty() || url.length() > MAX_URL || !isHttp(url)) continue;
      if (!seen.add(url)) continue;
      Map<String, String> entry = new LinkedHashMap<>();
      JsonNode title = item.path("title");
      if (title.isString()) {
        String t = title.asString("").trim();
        if (!t.isEmpty())
          entry.put("title", t.length() > MAX_TITLE ? t.substring(0, MAX_TITLE) : t);
      }
      entry.put("url", url);
      out.add(entry);
    }
    return out;
  }

  /** scheme 이 http/https(대소문자 무시)인지 — URI 파싱 없이 접두어로 판별해 이상한 문자가 든 URL 도 예외 없이 거른다. */
  private static boolean isHttp(String url) {
    String lower = url.toLowerCase(java.util.Locale.ROOT);
    return lower.startsWith("http://") || lower.startsWith("https://");
  }
}
