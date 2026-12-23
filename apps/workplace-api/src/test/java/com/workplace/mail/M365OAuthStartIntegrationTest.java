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

  /** 업로드 권한 요청(WP-3310) — 읽기 범위에 쓰기 범위 하나를 더해 요청한다. */
  @Test
  void start_sharepointWrite_addsWriteScope() throws Exception {
    var uri = start("sharepointWrite=true");
    assertThat(scopeOf(uri))
        .isEqualTo(
            M365GraphProperties.SCOPE
                + " "
                + M365GraphProperties.SHAREPOINT_SCOPE
                + " Files.ReadWrite.All");
    assertThat(uri.getQueryParams().getFirst("prompt")).isEqualTo("select_account");
  }

  /*
   * 기존 주소 불변 — 요청 뒤 테넌트 컨텍스트가 지워져 테스트당 start 는 한 번만 부를 수 있어 경우마다 나눈다. 상수가 함께 바뀌어도 잡히도록 지금
   * 값을 그대로 적는다.
   */
  private static final String DEFAULT_SCOPE =
      "Mail.ReadWrite Mail.Send Calendars.ReadWrite offline_access openid profile email";

  @Test
  void start_noOption_scopeIsUnchanged() throws Exception {
    assertThat(scopeOf(start(null))).isEqualTo(DEFAULT_SCOPE);
  }

  @Test
  void start_sharepointOnly_scopeIsUnchanged() throws Exception {
    assertThat(scopeOf(start("sharepoint=true")))
        .isEqualTo(DEFAULT_SCOPE + " Sites.Read.All Files.Read.All Team.ReadBasic.All");
  }

  @Test
  void start_sharepointWriteFalse_sameAsDefault() throws Exception {
    assertThat(scopeOf(start("sharepointWrite=false"))).isEqualTo(DEFAULT_SCOPE);
  }
}
