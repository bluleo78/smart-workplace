package com.workplace.user.controller;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/** WP-2269: 개인 설정 「화면」 본문 글자 크기 — 기본 MEDIUM, PUT 왕복, 값 없음·모르는 값 400, 사용자별 격리. */
@Transactional
class DisplayPreferenceControllerTest extends IntegrationTestBase {

  private static final String URL = "/api/v1/users/me/display-preferences";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;

  private Authentication auth(long userId) {
    return new UsernamePasswordAuthenticationToken(userId, "n/a", List.of());
  }

  private void putBody(long uid, String body, int expected) throws Exception {
    mvc.perform(
            put(URL)
                .with(authentication(auth(uid)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().is(expected));
  }

  @Test
  void 설정한_적이_없으면_보통() throws Exception {
    long uid = TestFixtures.createHuman(dsl);
    mvc.perform(get(URL).with(authentication(auth(uid))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.bodyFontSize").value("MEDIUM"));
  }

  @Test
  void 크게로_바꾸고_다시_읽으면_크게() throws Exception {
    long uid = TestFixtures.createHuman(dsl);
    mvc.perform(
            put(URL)
                .with(authentication(auth(uid)))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"bodyFontSize\":\"LARGE\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.bodyFontSize").value("LARGE"));
    mvc.perform(get(URL).with(authentication(auth(uid))))
        .andExpect(jsonPath("$.bodyFontSize").value("LARGE"));
  }

  @Test
  void 값이_없으면_400() throws Exception {
    long uid = TestFixtures.createHuman(dsl);
    putBody(uid, "{}", 400);
  }

  @Test
  void 모르는_값이면_400() throws Exception {
    long uid = TestFixtures.createHuman(dsl);
    putBody(uid, "{\"bodyFontSize\":\"HUGE\"}", 400);
  }

  @Test
  void 다른_사용자_값은_영향_없음() throws Exception {
    long a = TestFixtures.createHuman(dsl);
    long b = TestFixtures.createHuman(dsl);
    putBody(a, "{\"bodyFontSize\":\"XLARGE\"}", 200);
    mvc.perform(get(URL).with(authentication(auth(b))))
        .andExpect(jsonPath("$.bodyFontSize").value("MEDIUM"));
  }

  @Test
  void 인증_없으면_401() throws Exception {
    mvc.perform(get(URL)).andExpect(status().isUnauthorized());
  }
}
