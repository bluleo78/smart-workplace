package com.workplace.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.support.IntegrationTestBase;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * WP-2992 M365 연결 시작 — {@code sharepoint=true} 일 때만 SharePoint 읽기 범위가 인가 URL scope 에 더해지는지 고정한다.
 *
 * <p>기본은 메일·캘린더 범위 그대로여야 동의 전 테넌트에서 새 메일 연결이 막히지 않는다.
 */
@Transactional
class M365OAuthStartIntegrationTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;

  private static UsernamePasswordAuthenticationToken member() {
    return new UsernamePasswordAuthenticationToken(1L, null, List.of());
  }

  /** start 를 부르고 인가 URL 을 풀어 돌려준다. query 가 null 이면 쿼리 없이 부른다. */
  private org.springframework.web.util.UriComponents start(String query) throws Exception {
    String path = "/api/v1/mail/oauth/m365/start" + (query == null ? "" : "?" + query);
    String body =
        mvc.perform(get(path).with(authentication(member())))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    String url = JsonPath.read(body, "$.authorizeUrl");
    return UriComponentsBuilder.fromUriString(url).build();
  }

  private static String scopeOf(org.springframework.web.util.UriComponents uri) {
    return URLDecoder.decode(uri.getQueryParams().getFirst("scope"), StandardCharsets.UTF_8);
  }

  @Test
  void start_default_keepsMailCalendarScopeOnly() throws Exception {
    var uri = start(null);
    assertThat(scopeOf(uri)).isEqualTo(M365GraphProperties.SCOPE);
    assertThat(scopeOf(uri)).doesNotContain("Sites.Read.All");
    assertThat(uri.getQueryParams().getFirst("prompt")).isEqualTo("select_account");
  }

  @Test
  void start_sharepoint_addsSharePointScope() throws Exception {
    var uri = start("sharepoint=true");
    assertThat(scopeOf(uri))
        .isEqualTo(M365GraphProperties.SCOPE + " " + M365GraphProperties.SHAREPOINT_SCOPE);
    assertThat(uri.getQueryParams().getFirst("prompt")).isEqualTo("select_account");
  }

  @Test
  void start_sharepointFalse_sameAsDefault() throws Exception {
    var uri = start("sharepoint=false");
    assertThat(scopeOf(uri)).isEqualTo(M365GraphProperties.SCOPE);
    assertThat(uri.getQueryParams().getFirst("prompt")).isEqualTo("select_account");
  }
}
