package com.workplace.user;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2916 에이전트 그룹 API 통합 테스트 — 만든 순서대로 조회되는지, 이름 규칙(대소문자 무시 유일·예약어·길이)이 지켜지는지, 이름 바꾸기·순서 저장· 불일치
 * 409, 워크스페이스 격리, 관리자 권한, 감사 로그.
 */
@Transactional
class AgentGroupApiTest extends IntegrationTestBase {

  private static final String GROUPS = "/api/v1/admin/agent-groups";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;

  private long admin;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
  }

  /** 워크스페이스를 정해 부른다 — 필터가 TenantContext 를 비우므로 앞뒤로 다시 맞춘다. */
  private ResultActions callAsIn(
      long tenant, long user, String authority, MockHttpServletRequestBuilder b) throws Exception {
    TenantContext.set(tenant);
    ResultActions r =
        mvc.perform(
            b.with(
                authentication(
                    WebSessionAuth.of(user, List.of(new SimpleGrantedAuthority(authority))))));
    TenantContext.set(tenant);
    return r;
  }

  private ResultActions call(MockHttpServletRequestBuilder b) throws Exception {
    return callAsIn(1L, admin, "user:write", b);
  }

  private ResultActions create(String name) throws Exception {
    return call(
        post(GROUPS)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", name))));
  }

  private long createOk(String name) throws Exception {
    String body =
        create(name).andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
    return om.readTree(body).get("id").asLong();
  }

  private JsonNode list() throws Exception {
    return om.readTree(
        call(get(GROUPS))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  private List<Long> listIds() throws Exception {
    List<Long> out = new ArrayList<>();
    list().forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  private ResultActions putOrder(List<Long> ids) throws Exception {
    return call(
        put(GROUPS + "/order")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("groupIds", ids))));
  }

  @Test
  void create_thenListed_inCreationOrder() throws Exception {
    long a = createOk("그룹A");
    long b = createOk("그룹B");
    JsonNode l = list();
    assertThat(l.size()).isEqualTo(2);
    assertThat(l.get(0).get("id").asLong()).isEqualTo(a);
    assertThat(l.get(0).get("sortOrder").asLong()).isEqualTo(0);
    assertThat(l.get(1).get("id").asLong()).isEqualTo(b);
    assertThat(l.get(1).get("sortOrder").asLong()).isEqualTo(1);
  }

  @Test
  void create_sameNameIgnoringCase_409() throws Exception {
    createOk("개발");
    for (String dup : List.of("개발", " 개발 ")) {
      create(dup)
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NAME_TAKEN"));
    }
    createOk("Dev");
    create("dEV")
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NAME_TAKEN"));
  }

  @Test
  void create_reservedName_409() throws Exception {
    for (String reserved : List.of("그룹 없음", "개인 비서")) {
      create(reserved)
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NAME_TAKEN"));
    }
  }

  @Test
  void create_blankOrTooLong_400() throws Exception {
    create("").andExpect(status().isBadRequest());
    create("   ").andExpect(status().isBadRequest());
    create("가".repeat(41)).andExpect(status().isBadRequest());
    create("가".repeat(40)).andExpect(status().isCreated());
  }

  @Test
  void create_paddedNameWithin40AfterTrim_201() throws Exception {
    // 앞뒤 공백을 합치면 40자를 넘어도 다듬은 뒤 39자면 만들어진다.
    create("  " + "가".repeat(39) + " ").andExpect(status().isCreated());
  }

  @Test
  void rename_persists_and_sameName409() throws Exception {
    long a = createOk("가");
    createOk("나");
    call(patch(GROUPS + "/" + a)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "다"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("다"));
    assertThat(list().get(0).get("name").asText()).isEqualTo("다");
    call(patch(GROUPS + "/" + a)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "나"))))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NAME_TAKEN"));
    // 자기 이름을 대소문자만 바꾸는 것은 허용(영문으로 대소문자 비교 경로를 실제로 탄다)
    call(patch(GROUPS + "/" + a)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "Dev"))))
        .andExpect(status().isOk());
    call(patch(GROUPS + "/" + a)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "DEV"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("DEV"));
  }

  @Test
  void rename_unknown_404() throws Exception {
    call(patch(GROUPS + "/999999999")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "x"))))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NOT_FOUND"));
  }

  @Test
  void reorder_persists() throws Exception {
    long a = createOk("가");
    long b = createOk("나");
    long c = createOk("다");
    putOrder(List.of(c, a, b)).andExpect(status().isOk());
    assertThat(listIds()).containsExactly(c, a, b);
    assertThat(list().get(0).get("sortOrder").asLong()).isEqualTo(0);
  }

  @Test
  void reorder_mismatch_409() throws Exception {
    long a = createOk("가");
    long b = createOk("나");
    putOrder(List.of(a))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_ORDER_MISMATCH"));
    putOrder(List.of(a, a))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_ORDER_MISMATCH"));
    assertThat(listIds()).containsExactly(a, b);
  }

  @Test
  void groups_isolatedPerWorkspace() throws Exception {
    createOk("격리");
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    TenantContext.set(tenant2);
    long other = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, other, "ADMIN");
    String body =
        callAsIn(tenant2, other, "user:write", get(GROUPS))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    assertThat(om.readTree(body).size()).isZero();
  }

  @Test
  void nonAdmin_403() throws Exception {
    TenantContext.set(1L);
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    callAsIn(1L, member, "project:read", get(GROUPS)).andExpect(status().isForbidden());
  }

  @Test
  void audit_created() throws Exception {
    long id = createOk("감사");
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_GROUP_CREATED")
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(id)))))
        .isEqualTo(1);
  }

  // ---- WP-2916 Task 2: 소속·그룹 삭제 ----

  private static final String AGENTS = "/api/v1/admin/agents";

  /** 현재 워크스페이스의 활성 에이전트 하나. */
  private long agent() {
    return TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
  }

  private ResultActions putGroup(long agentId, Long groupId) throws Exception {
    Map<String, Object> body = new java.util.HashMap<>();
    body.put("groupId", groupId);
    return call(
        put(AGENTS + "/" + agentId + "/group")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(body)));
  }

  private JsonNode agents() throws Exception {
    return om.readTree(
        call(get(AGENTS))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  /** 목록에서 mine 에 든 에이전트만, 소속이 groupId 인 것(null = 그룹 없음)을 목록 순서대로. */
  private List<Long> membersOf(Long groupId, Long... mine) throws Exception {
    List<Long> mineList = List.of(mine);
    List<Long> out = new ArrayList<>();
    for (JsonNode n : agents()) {
      long id = n.get("id").asLong();
      if (!mineList.contains(id)) continue;
      JsonNode g = n.get("groupId");
      Long actual = g == null || g.isNull() ? null : g.asLong();
      if (java.util.Objects.equals(actual, groupId)) out.add(id);
    }
    return out;
  }

  @Test
  void list_includesGroupId_nullForNew() throws Exception {
    long a = agent();
    for (JsonNode n : agents()) {
      if (n.get("id").asLong() == a) {
        assertThat(n.has("groupId")).isTrue();
        assertThat(n.get("groupId").isNull()).isTrue();
      }
    }
  }

  @Test
  void setGroup_movesToGroupEnd() throws Exception {
    long g = createOk("G");
    long a = agent();
    long b = agent();
    long c = agent();
    putGroup(a, g).andExpect(status().isOk());
    putGroup(b, g).andExpect(status().isOk());
    putGroup(c, g).andExpect(status().isOk());
    assertThat(membersOf(g, a, b, c)).containsExactly(a, b, c);
    // 이미 속한 에이전트를 다시 옮기면 그 그룹의 맨 끝으로 간다
    putGroup(a, g).andExpect(status().isOk());
    assertThat(membersOf(g, a, b, c)).containsExactly(b, c, a);
  }

  @Test
  void setGroup_null_movesToUngroupedEnd() throws Exception {
    long g = createOk("G");
    long a = agent();
    long b = agent();
    putGroup(a, g).andExpect(status().isOk());
    putGroup(b, null).andExpect(status().isOk());
    putGroup(a, null).andExpect(status().isOk());
    assertThat(membersOf(null, a, b)).containsExactly(b, a);
    assertThat(membersOf(g, a, b)).isEmpty();
  }

  @Test
  void setGroup_null_withRowlessAgents_landsAfterThem() throws Exception {
    long g = createOk("G");
    // a, b 는 위치 행이 없다(목록에서 id 순으로 맨 끝). a 만 그룹을 거쳐 그룹 없음으로 돌아온다.
    long a = agent();
    long b = agent();
    putGroup(a, g).andExpect(status().isOk());
    putGroup(a, null).andExpect(status().isOk());
    // 행 없는 b 가 a 보다 앞이어야 한다(b 가 a 뒤로 밀리면 안 된다)
    assertThat(membersOf(null, a, b)).containsExactly(b, a);
  }

  @Test
  void deleteGroup_membersLandAfterRowlessAgents() throws Exception {
    long g = createOk("G");
    long a = agent();
    long b = agent();
    long c = agent();
    putGroup(a, g).andExpect(status().isOk());
    // b, c 는 위치 행이 없다 — 그룹 삭제 뒤 a 는 b, c 다음이어야 한다
    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());
    assertThat(membersOf(null, a, b, c)).containsExactly(b, c, a);
  }

  @Test
  void setGroup_personalAssistant_400() throws Exception {
    long g = createOk("G");
    long personal = TestFixtures.createPersonalAssistant(dsl, admin);
    TestFixtures.activeMemberOfCurrentTenant(dsl, personal);
    putGroup(personal, g).andExpect(status().isBadRequest());
  }

  @Test
  void setGroup_unknownGroup_404() throws Exception {
    long a = agent();
    putGroup(a, 999_999_999L)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NOT_FOUND"));
  }

  @Test
  void setGroup_otherTenantGroup_404() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    // 테스트 트랜잭션의 RLS 설정(app.tenant_id)을 잠시 타 워크스페이스로 돌려 그쪽 그룹을 직접 심는다
    dsl.execute("select set_config('app.tenant_id', ?, true)", String.valueOf(tenant2));
    long foreign =
        dsl.insertInto(com.workplace.jooq.Tables.AGENT_GROUP)
            .set(com.workplace.jooq.Tables.AGENT_GROUP.TENANT_ID, tenant2)
            .set(com.workplace.jooq.Tables.AGENT_GROUP.NAME, "타사")
            .set(com.workplace.jooq.Tables.AGENT_GROUP.SORT_ORDER, 0L)
            .returning(com.workplace.jooq.Tables.AGENT_GROUP.ID)
            .fetchOne()
            .getId();
    dsl.execute("select set_config('app.tenant_id', '1', true)");
    TenantContext.set(1L);
    long a = agent();
    putGroup(a, foreign).andExpect(status().isNotFound());
  }

  @Test
  void createWithAgent_movesAgentIntoNewGroup() throws Exception {
    long a = agent();
    String body =
        call(post(GROUPS)
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(Map.of("name", "새", "agentId", a))))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long id = om.readTree(body).get("id").asLong();
    assertThat(membersOf(id, a)).containsExactly(a);
  }

  @Test
  void deleteGroup_membersGoToUngroupedEnd_keepRelativeOrder() throws Exception {
    long g = createOk("G");
    long h = createOk("H");
    long a = agent();
    long b = agent();
    long c = agent();
    long d = agent();
    putGroup(c, null).andExpect(status().isOk());
    putGroup(a, g).andExpect(status().isOk());
    putGroup(b, g).andExpect(status().isOk());
    putGroup(d, h).andExpect(status().isOk());

    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());

    assertThat(membersOf(null, a, b, c, d)).containsExactly(c, a, b);
    assertThat(membersOf(h, a, b, c, d)).containsExactly(d);
    assertThat(listIds()).containsExactly(h);
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_GROUP_DELETED")
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(g)))))
        .isEqualTo(1);
  }

  @Test
  void deleteGroup_unknown_404() throws Exception {
    call(delete(GROUPS + "/999999999"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NOT_FOUND"));
  }

  @Test
  void audit_groupChanged() throws Exception {
    long g = createOk("G");
    long a = agent();
    putGroup(a, g).andExpect(status().isOk());
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_GROUP_CHANGED")
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(a)))))
        .isEqualTo(1);
  }

  @Test
  void rename_toReservedName_409() throws Exception {
    long a = createOk("가");
    for (String reserved : List.of("그룹 없음", "개인 비서")) {
      call(patch(GROUPS + "/" + a)
              .contentType(MediaType.APPLICATION_JSON)
              .content(om.writeValueAsString(Map.of("name", reserved))))
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NAME_TAKEN"));
    }
  }

  /** 밑줄·퍼센트는 와일드카드가 아니라 글자다 — a_b 와 axb 는 서로 다른 이름. */
  @Test
  void create_underscoreAndPercent_areLiteral() throws Exception {
    createOk("a_b");
    createOk("axb");
    createOk("c%d");
    createOk("cxxd");
    create("A_B").andExpect(status().isConflict());
    assertThat(listIds()).hasSize(4);
  }
}
