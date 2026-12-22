package com.workplace.auth.controller;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.WORKSPACE_AI_SETTING;
import static com.workplace.jooq.Tables.WORKSPACE_ASSISTANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3175 — AI 비서 웹 검색: 관리자 허용(기본 켜짐)과 개인 스위치(기본 꺼짐)의 API. 관리자 설정 저장·감사·권한, 개인 설정 응답·409·부분 저장, 공용
 * 비서 해제와의 독립성을 본다(테넌트 격리·홈 채팅 전달은 별도 테스트).
 */
@Transactional
class WorkspaceAiSettingControllerTest extends IntegrationTestBase {

  private static final String ADMIN_API = "/api/v1/admin/workspace-ai-settings";
  private static final String PREF_API = "/api/v1/users/me/ai-preferences";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired WorkspaceAssistantRepository assistantRepo;

  private long admin;
  private long member;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    TestFixtures.addMember(dsl, admin, 1L);
    member = TestFixtures.createHuman(dsl);
    TestFixtures.addMember(dsl, member, 1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private ResultActions as(long uid, MockHttpServletRequestBuilder req, String... authorities)
      throws Exception {
    // 요청 필터 체인이 끝나면 TenantContext 가 비워지므로 호출마다 tenant#1 로 다시 맞춘다.
    TenantContext.set(1L);
    var auths = java.util.Arrays.stream(authorities).map(SimpleGrantedAuthority::new).toList();
    return mvc.perform(
        req.with(authentication(WebSessionAuth.of(uid, auths)))
            .contentType(MediaType.APPLICATION_JSON));
  }

  private ResultActions asAdmin(MockHttpServletRequestBuilder req) throws Exception {
    return as(admin, req, "user:write");
  }

  private ResultActions asMember(MockHttpServletRequestBuilder req) throws Exception {
    return as(member, req);
  }

  @Test
  void 관리자_웹_검색_허용은_기본_켜짐이고_저장된다() throws Exception {
    asAdmin(get(ADMIN_API))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.webSearchAllowed").value(true));

    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.webSearchAllowed").value(false));
    asAdmin(get(ADMIN_API)).andExpect(jsonPath("$.webSearchAllowed").value(false));

    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("WORKSPACE_AI_SETTINGS_CHANGED")
                    .and(AUDIT_LOG.USER_ID.eq(admin))))
        .isEqualTo(1);
  }

  @Test
  void 허용_값이_없는_본문은_400() throws Exception {
    asAdmin(put(ADMIN_API).content("{}")).andExpect(status().isBadRequest());
  }

  @Test
  void 관리자가_아닌_구성원은_관리자_웹_검색_설정을_읽고_쓸_수_없다() throws Exception {
    // 권한(user:write)이 있어도 ADMIN 이 아니면 막힌다(@RequireAdmin), 권한이 없어도 막힌다.
    as(member, get(ADMIN_API), "user:write").andExpect(status().isForbidden());
    as(member, put(ADMIN_API).content("{\"webSearchAllowed\":false}"), "user:write")
        .andExpect(status().isForbidden());
    asMember(get(ADMIN_API)).andExpect(status().isForbidden());
    asMember(put(ADMIN_API).content("{\"webSearchAllowed\":false}"))
        .andExpect(status().isForbidden());
  }

  @Test
  void 개인_웹_검색은_기본_꺼짐이고_관리자_값을_함께_돌려준다() throws Exception {
    asMember(get(PREF_API))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.webSearchEnabled").value(false))
        .andExpect(jsonPath("$.webSearchAllowed").value(true));
  }

  @Test
  void 관리자가_막으면_개인_웹_검색_저장은_409_이고_다시_허용하면_켜_둔_값이_돌아온다() throws Exception {
    asMember(put(PREF_API).content("{\"webSearchEnabled\":true}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.webSearchEnabled").value(true));

    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}")).andExpect(status().isOk());
    // 막힌 동안에도 저장값(true)은 그대로 보이고 허용만 false 다.
    asMember(get(PREF_API))
        .andExpect(jsonPath("$.webSearchAllowed").value(false))
        .andExpect(jsonPath("$.webSearchEnabled").value(true));

    asMember(put(PREF_API).content("{\"webSearchEnabled\":true}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("관리자가 허용하지 않음"));
    // 409 뒤에도 값은 바뀌지 않았다.
    asMember(get(PREF_API)).andExpect(jsonPath("$.webSearchEnabled").value(true));

    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":true}")).andExpect(status().isOk());
    asMember(get(PREF_API))
        .andExpect(jsonPath("$.webSearchAllowed").value(true))
        .andExpect(jsonPath("$.webSearchEnabled").value(true));
  }

  @Test
  void 막힌_동안에도_웹_검색_끄기는_저장되고_다시_허용해도_꺼진_채다() throws Exception {
    asMember(put(PREF_API).content("{\"webSearchEnabled\":true}")).andExpect(status().isOk());
    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}")).andExpect(status().isOk());

    asMember(put(PREF_API).content("{\"webSearchEnabled\":false}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.webSearchEnabled").value(false))
        .andExpect(jsonPath("$.webSearchAllowed").value(false));

    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":true}")).andExpect(status().isOk());
    asMember(get(PREF_API))
        .andExpect(jsonPath("$.webSearchAllowed").value(true))
        .andExpect(jsonPath("$.webSearchEnabled").value(false));
  }

  @Test
  void 설정을_바꾼_사용자_행을_지워도_updated_by_가_null_이_된다() throws Exception {
    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}")).andExpect(status().isOk());
    assertThat(
            dsl.select(WORKSPACE_AI_SETTING.UPDATED_BY)
                .from(WORKSPACE_AI_SETTING)
                .where(WORKSPACE_AI_SETTING.TENANT_ID.eq(1L))
                .fetchOne(0, Long.class))
        .isEqualTo(admin);

    // 관리자 행을 지워도 FK 때문에 실패하지 않고 updated_by 만 비워진다.
    TenantContext.set(1L);
    dsl.deleteFrom(com.workplace.jooq.Tables.USER)
        .where(com.workplace.jooq.Tables.USER.ID.eq(admin))
        .execute();
    assertThat(
            dsl.select(WORKSPACE_AI_SETTING.UPDATED_BY)
                .from(WORKSPACE_AI_SETTING)
                .where(WORKSPACE_AI_SETTING.TENANT_ID.eq(1L))
                .fetchOne(0, Long.class))
        .isNull();
  }

  @Test
  void 추천_메모리만_저장해도_웹_검색_값은_그대로다() throws Exception {
    asMember(put(PREF_API).content("{\"webSearchEnabled\":true}")).andExpect(status().isOk());
    asMember(put(PREF_API).content("{\"suggestionsEnabled\":false}"))
        .andExpect(jsonPath("$.webSearchEnabled").value(true));
    asMember(put(PREF_API).content("{\"memoryEnabled\":false}"))
        .andExpect(jsonPath("$.webSearchEnabled").value(true))
        .andExpect(jsonPath("$.suggestionsEnabled").value(false));
    // 거꾸로 — 웹 검색만 저장해도 추천·메모리는 그대로다.
    asMember(put(PREF_API).content("{\"webSearchEnabled\":false}"))
        .andExpect(jsonPath("$.suggestionsEnabled").value(false))
        .andExpect(jsonPath("$.memoryEnabled").value(false));
  }

  @Test
  void 막힌_상태에서_추천_메모리_저장은_막히지_않는다() throws Exception {
    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}")).andExpect(status().isOk());
    asMember(put(PREF_API).content("{\"suggestionsEnabled\":false}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.suggestionsEnabled").value(false));
  }

  @Test
  void 세_값이_모두_없으면_400() throws Exception {
    asMember(
            put(PREF_API)
                .content(
                    "{\"suggestionsEnabled\":null,\"memoryEnabled\":null,\"webSearchEnabled\":null}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void 공용_비서를_해제해도_관리자_허용_값은_남는다() throws Exception {
    // 공용 비서 지정 행을 직접 만들고(지정 절차는 이 테스트의 관심사가 아니다) 허용을 끈 뒤 해제한다.
    long agent = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.addMember(dsl, agent, 1L);
    assistantRepo.upsert(agent, admin);
    asAdmin(put(ADMIN_API).content("{\"webSearchAllowed\":false}")).andExpect(status().isOk());

    assistantRepo.deleteAssistant();

    assertThat(dsl.fetchCount(WORKSPACE_ASSISTANT)).isZero();
    asAdmin(get(ADMIN_API)).andExpect(jsonPath("$.webSearchAllowed").value(false));
  }
}
