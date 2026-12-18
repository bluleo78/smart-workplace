package com.workplace.drive.m365;

import com.workplace.drive.m365.exception.SharePointNotFoundException;
import com.workplace.mail.outbound.GraphApiClient;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.databind.JsonNode;

/**
 * Graph 목록 응답의 {@code @odata.nextLink} 페이징과 경로 조각 인코딩을 한곳에 모은 도우미(WP-2991). 폴더 목록·라이브러리 목록 서비스가 같은
 * 규칙(Graph 주소 검증, 상한)을 쓰게 해 한쪽만 어긋나는 일을 막는다.
 */
@Slf4j
final class GraphPager {

  /** Graph 주소 접두 — nextLink 는 여기서 시작해야만 따라간다(Bearer 토큰이 Graph 밖으로 나가지 않게). */
  static final String GRAPH_ORIGIN = "https://graph.microsoft.com/";

  /** 목록 하나에서 따라갈 최대 항목 수 — 무한 nextLink·거대 목록에서 멈추는 상한. */
  static final int MAX_ITEMS = 1000;

  private GraphPager() {}

  /**
   * 모은 value 항목과 잘림 여부.
   *
   * @param truncated 상한·낯선 nextLink 때문에 뒤의 항목을 버렸으면 true
   */
  record PagedValues(List<JsonNode> values, boolean truncated) {}

  /**
   * {@code url} 의 value 를 {@code @odata.nextLink} 를 따라 {@code max} 개까지 모은다. Graph 주소로 시작하지 않는 링크는
   * 따르지 않고 잘린 것으로 본다.
   */
  static PagedValues collect(GraphApiClient api, String token, String url, int max) {
    List<JsonNode> out = new ArrayList<>();
    boolean truncated = false;
    String next = url;
    while (next != null && out.size() < max) {
      JsonNode page = api.get(token, next, JsonNode.class);
      if (page != null) {
        for (JsonNode v : page.path("value")) {
          if (out.size() >= max) {
            truncated = true;
            break;
          }
          out.add(v);
        }
      }
      next = nextLink(page);
      if (next != null && !next.startsWith(GRAPH_ORIGIN)) {
        // 낯선 주소로는 토큰을 보내지 않는다(상태만 로그)
        log.warn("SharePoint nextLink 가 Graph 주소가 아니라 목록을 여기서 멈춘다");
        truncated = true;
        next = null;
      }
    }
    // 상한에 도달했는데 뒤에 더 있으면 잘린 것
    if (next != null && out.size() >= max) {
      truncated = true;
    }
    return new PagedValues(out, truncated);
  }

  /** 응답의 nextLink 원문(없거나 비어 있으면 null). */
  private static String nextLink(JsonNode page) {
    if (page == null || !page.has("@odata.nextLink")) {
      return null;
    }
    String next = page.path("@odata.nextLink").asString("");
    return next.isEmpty() ? null : next;
  }

  /**
   * 경로 조각 인코딩 — 영문·숫자와 {@code - . _ *} 말고는 모두 퍼센트 인코딩해(공백은 %20) 호출자가 준 id 가 Graph 의 경로·OData
   * 문법({@code :}·괄호·따옴표·{@code ?} 등)으로 읽히지 않게 하고, SharePoint 사이트 id 의 쉼표 구분만 그대로 둔다. 경로를 한 단계 올리는
   * {@code .}·{@code ..} 는 조각으로 쓸 수 없으니 없는 항목(404)으로 거절한다(WP-2991 리뷰 후속).
   */
  static String enc(String id) {
    if (".".equals(id) || "..".equals(id)) {
      throw new SharePointNotFoundException();
    }
    return URLEncoder.encode(id, StandardCharsets.UTF_8).replace("+", "%20").replace("%2C", ",");
  }
}
