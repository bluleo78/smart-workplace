package com.workplace.user;

import static com.workplace.jooq.Tables.AGENT_LIST_POSITION;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2915 에이전트 목록 순서 API 통합 테스트 — 저장한 순서가 모든 관리자의 목록에 같게 나오는지, 새 에이전트는 맨 끝에 붙는지, 집합이 맞지 않는 요청은 409
 * 로 막고 순서를 그대로 두는지, 사용 중지 에이전트도 순서에 들어가는지, 개인 비서는 비개인 뒤에 이름순인지, 다른 워크스페이스의 순서와 섞이지 않는지.
 */
@Transactional
class AgentOrderApiTest extends IntegrationTestBase {

  private static final String AGENTS = "/api/v1/admin/agents";
  private static final String ORDER = AGENTS + "/order";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;

  private long admin;
  private long a;
  private long b;
  private long c;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    // 이름순이 a, b, c 가 되도록 이름을 고정한다(다른 시드 에이전트와 섞이지 않게 접두어를 붙인다).
    a = named("zz-ord-a");
    b = named("zz-ord-b");
    c = named("zz-ord-c");
  }

  /** 이름을 정한 에이전트 + 현재 워크스페이스 멤버십. */
  private long named(String name) {
    long id = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(id)).execute();
    return id;
  }

  /** 주어진 사용자로 부른다 — 필터가 TenantContext 를 비우므로 앞뒤로 다시 맞춘다. */
  private ResultActions callAs(long user, String authority, MockHttpServletRequestBuilder b)
      throws Exception {
    return callAsIn(1L, user, authority, b);
  }

  /** 워크스페이스를 정해 부른다. */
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
    return callAs(admin, "user:write", b);
  }

  /** 목록(비개인 또는 개인 포함)의 id 순서. */
  private List<Long> listIds(boolean includePersonal) throws Exception {
    String body =
        call(get(AGENTS).param("includePersonal", String.valueOf(includePersonal)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return ids(om.readTree(body));
  }

  private static List<Long> ids(JsonNode arr) {
    List<Long> out = new ArrayList<>();
    arr.forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  /** 전체 목록에서 내 세 에이전트만 뽑은 순서. */
  private List<Long> mine(List<Long> all) {
    return all.stream().filter(id -> id == a || id == b || id == c).toList();
  }

  /** 전체 목록의 순서를 PUT 한다 — 내 세 에이전트를 given 순서로 바꾸고 나머지는 그 자리 그대로. */
  private ResultActions putMine(List<Long> given) throws Exception {
    List<Long> all = new ArrayList<>(listIds(false));
    int k = 0;
    for (int i = 0; i < all.size(); i++) {
      long id = all.get(i);
      if (id == a || id == b || id == c) all.set(i, given.get(k++));
    }
    return putIds(all);
  }

  private ResultActions putIds(List<Long> ids) throws Exception {
    return call(
        put(ORDER)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(java.util.Map.of("agentIds", ids))));
  }

  /** 저장 → 응답·목록·다른 관리자의 목록이 같은 순서, 새 에이전트는 맨 끝. */
  @Test
  void reorder_persistsAndShownToEveryAdmin_newAgentAtEnd() throws Exception {
    assertThat(mine(listIds(false))).containsExactly(a, b, c);

    String body =
        putMine(List.of(c, a, b))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    assertThat(mine(ids(om.readTree(body)))).containsExactly(c, a, b);
    assertThat(mine(listIds(false))).containsExactly(c, a, b);

    long other = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, other, "ADMIN");
    String otherBody =
        callAs(other, "user:write", get(AGENTS)).andReturn().getResponse().getContentAsString();
    assertThat(mine(ids(om.readTree(otherBody)))).containsExactly(c, a, b);

    long d = named("zz-ord-0-new");
    List<Long> after = listIds(false);
    assertThat(after.getLast()).isEqualTo(d);
    assertThat(mine(after)).containsExactly(c, a, b);
  }

  /** 빠진 id·남는 id·중복 id·개인 비서 id 는 409 AGENT_ORDER_MISMATCH 이고 순서는 그대로다. */
  @Test
  void reorder_mismatch_returns409_andKeepsOrder() throws Exception {
    List<Long> all = listIds(false);
    long personal = personalAssistant();

    List<Long> missing = new ArrayList<>(all);
    missing.remove(a);
    List<Long> extra = new ArrayList<>(all);
    extra.add(999_999_999L);
    List<Long> dup = new ArrayList<>(all);
    dup.set(dup.indexOf(b), a);
    List<Long> withPersonal = new ArrayList<>(all);
    withPersonal.add(personal);

    for (List<Long> bad : List.of(missing, extra, dup, withPersonal)) {
      putIds(bad)
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value("AGENT_ORDER_MISMATCH"));
    }
    assertThat(listIds(false)).isEqualTo(all);
  }

  /** 사용 중지(멤버십 정지)한 에이전트도 목록에 나오므로 순서 집합에 들어 있어야 저장된다. */
  @Test
  void reorder_includesSuspendedAgent() throws Exception {
    TestFixtures.suspendMember(dsl, b, 1L);
    assertThat(mine(listIds(false))).containsExactly(a, b, c);

    putMine(List.of(c, b, a)).andExpect(status().isOk());
    assertThat(mine(listIds(false))).containsExactly(c, b, a);
  }

  /**
   * 멤버십이 빠졌다가 다시 들어온 에이전트는 옛 자리가 아니라 맨 끝에 온다(WP-2915 리뷰 후속, V396 트리거). 빠진 동안 남은 위치 행을 맨 위(-1)로 심어
   * 두고 멤버십을 다시 넣으면 그 행이 지워져 새 에이전트처럼 맨 끝에 놓인다.
   */
  @Test
  void rejoinedAgent_goesToEnd_notOldPosition() throws Exception {
    long d = TestFixtures.createAgentNoToken(dsl);
    dsl.update(USER).set(USER.NAME, "zz-ord-rejoin").where(USER.ID.eq(d)).execute();
    useTenant(1L);
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, 1L)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, d)
        .set(AGENT_LIST_POSITION.SORT_ORDER, -1L)
        .execute();

    TestFixtures.ensureActiveMember(dsl, d, 1L);

    assertThat(listIds(false).getLast()).isEqualTo(d);
    assertThat(
            dsl.fetchCount(
                AGENT_LIST_POSITION,
                AGENT_LIST_POSITION.TENANT_ID.eq(1L).and(AGENT_LIST_POSITION.AGENT_USER_ID.eq(d))))
        .isZero();
  }

  /** 이미 멤버인 에이전트의 멤버십을 다시 넣어도(충돌로 건너뜀) 순서 행은 그대로다 — 트리거는 실제로 생긴 멤버십에만 돈다. */
  @Test
  void existingMembershipReinsert_keepsOrder() throws Exception {
    putMine(List.of(c, a, b)).andExpect(status().isOk());
    TestFixtures.ensureActiveMember(dsl, a, 1L);
    assertThat(mine(listIds(false))).containsExactly(c, a, b);
  }

  /** V396 의 남은 행 정리 SQL 을 마이그레이션 파일에서 읽어 다시 돌린다 — 멤버십 없는 위치 행만 지우고 멤버의 행은 둔다. */
  @Test
  void v396Cleanup_removesOnlyRowsWithoutMembership() throws Exception {
    putMine(List.of(c, a, b)).andExpect(status().isOk());
    long outsider = TestFixtures.createAgentNoToken(dsl);
    useTenant(1L);
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, 1L)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, outsider)
        .set(AGENT_LIST_POSITION.SORT_ORDER, 0L)
        .execute();

    String migration =
        new String(
            new ClassPathResource("db/migration/V396__agent_list_position_membership_cleanup.sql")
                .getInputStream()
                .readAllBytes(),
            java.nio.charset.StandardCharsets.UTF_8);
    int start = migration.indexOf("DELETE FROM agent_list_position p");
    int end = migration.indexOf(';', start);
    assertThat(start).isGreaterThanOrEqualTo(0);
    dsl.execute(migration.substring(start, end));

    assertThat(
            dsl.fetchCount(
                AGENT_LIST_POSITION,
                AGENT_LIST_POSITION
                    .TENANT_ID
                    .eq(1L)
                    .and(AGENT_LIST_POSITION.AGENT_USER_ID.eq(outsider))))
        .isZero();
    assertThat(mine(listIds(false))).containsExactly(c, a, b);
  }

  /**
   * 감사 AGENT_REORDERED 는 특정 에이전트를 대상으로 두지 않고(움직이지 않은 첫 에이전트를 가리키지 않게) 바꾸기 전·후 전체 순서를 메타로
   * 남긴다(WP-2915 리뷰 후속).
   */
  @Test
  void reorder_audit_hasNoTarget_andKeepsBeforeAfterOrder() throws Exception {
    List<Long> before = listIds(false);
    putMine(List.of(c, a, b)).andExpect(status().isOk());
    List<Long> after = listIds(false);

    useTenant(1L);
    var row =
        dsl.selectFrom(AUDIT_LOG)
            .where(AUDIT_LOG.ACTION_TYPE.eq("AGENT_REORDERED"))
            .orderBy(AUDIT_LOG.ID.desc())
            .limit(1)
            .fetchOne();
    assertThat(row).isNotNull();
    assertThat(row.getResourceId()).isNull();
    JsonNode meta = om.readTree(row.getMetadata().data());
    assertThat(meta.get("previous_agent_ids").asText()).isEqualTo(before.toString());
    assertThat(meta.get("agent_ids").asText()).isEqualTo(after.toString());
  }

  /** 개인 비서는 includePersonal=true 목록에서 비개인 뒤에 이름순으로 온다. */
  @Test
  void includePersonal_putsPersonalAssistantsAfterOthers_byName() throws Exception {
    long p2 = personalAssistantNamed("__assistant_u9002", "zz-personal-b");
    long p1 = personalAssistantNamed("__assistant_u9001", "zz-personal-a");
    putMine(List.of(c, a, b)).andExpect(status().isOk());

    List<Long> all = listIds(true);
    List<Long> nonPersonal = listIds(false);
    assertThat(all.subList(0, nonPersonal.size())).isEqualTo(nonPersonal);
    List<Long> tail = all.subList(nonPersonal.size(), all.size());
    assertThat(tail).contains(p1, p2);
    assertThat(tail.indexOf(p1)).isLessThan(tail.indexOf(p2));
  }

  /** 관리자가 아닌 사용자는 403. */
  @Test
  void reorder_nonAdmin_forbidden() throws Exception {
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    callAs(
            member,
            "issue:read",
            put(ORDER).contentType(MediaType.APPLICATION_JSON).content("{\"agentIds\":[]}"))
        .andExpect(status().isForbidden());
  }

  /** 여러 워크스페이스에 속한 에이전트 — 한 워크스페이스의 저장이 다른 워크스페이스의 순서를 바꾸지 않는다. */
  @Test
  void reorder_isIndependentPerWorkspace() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    TestFixtures.ensureActiveMember(dsl, a, tenant2);
    TestFixtures.ensureActiveMember(dsl, b, tenant2);
    // RLS 때문에 다른 워크스페이스 행은 그 워크스페이스 GUC 로 넣고 읽는다.
    useTenant(tenant2);
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, tenant2)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, a)
        .set(AGENT_LIST_POSITION.SORT_ORDER, 0L)
        .execute();
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, tenant2)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, b)
        .set(AGENT_LIST_POSITION.SORT_ORDER, 1L)
        .execute();

    useTenant(1L);
    putMine(List.of(c, b, a)).andExpect(status().isOk());

    useTenant(tenant2);
    assertThat(
            dsl.select(AGENT_LIST_POSITION.AGENT_USER_ID)
                .from(AGENT_LIST_POSITION)
                .where(AGENT_LIST_POSITION.TENANT_ID.eq(tenant2))
                .orderBy(AGENT_LIST_POSITION.SORT_ORDER)
                .fetch(AGENT_LIST_POSITION.AGENT_USER_ID))
        .containsExactly(a, b);
  }

  /** 비개인 에이전트가 하나도 없는 워크스페이스는 빈 목록 저장이 200, 에이전트가 있으면 빈 목록은 409. */
  @Test
  void reorder_emptyList() throws Exception {
    // 에이전트가 있는 워크스페이스에서 빈 목록은 집합 불일치.
    putIds(List.of())
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ORDER_MISMATCH"));

    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    long admin2 = TestFixtures.createHuman(dsl);
    useTenant(tenant2);
    // 역할은 워크스페이스마다 따로라 새 워크스페이스에는 ADMIN 역할부터 만든다(tenant_id 는 GUC 기본값).
    dsl.execute("INSERT INTO role (name, description, is_system) VALUES ('ADMIN', 'admin', true)");
    TestFixtures.ensureActiveMember(dsl, admin2, tenant2);
    TestFixtures.grantRole(dsl, admin2, "ADMIN");
    callAsIn(
            tenant2,
            admin2,
            "user:write",
            put(ORDER).contentType(MediaType.APPLICATION_JSON).content("{\"agentIds\":[]}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(0));
  }

  /**
   * V395 백필 SQL 을 실제 마이그레이션 파일에서 읽어 다시 돌린다 — 위치 행을 지운 뒤 목록이 이름순·id 순이고 개인 비서는 행이 없는지 본다. 이름 순서와 id
   * 순서가 다르도록 에이전트를 만든다.
   */
  @Test
  void v395Backfill_ordersByNameThenId_andSkipsPersonalAssistant() throws Exception {
    // id 는 z → y → x 순으로 커지지만 이름순은 x, y, z 다. 같은 이름이면 id 순.
    long z = named("zz-bf-3");
    long y = named("zz-bf-2");
    long x = named("zz-bf-1");
    long dupLater = named("zz-bf-1");
    long personal = personalAssistantNamed("__assistant_u9100", "aa-personal-first");

    useTenant(1L);
    dsl.deleteFrom(AGENT_LIST_POSITION).where(AGENT_LIST_POSITION.TENANT_ID.eq(1L)).execute();

    String migration =
        new String(
            new ClassPathResource("db/migration/V395__agent_list_position.sql")
                .getInputStream()
                .readAllBytes(),
            java.nio.charset.StandardCharsets.UTF_8);
    int start = migration.indexOf("INSERT INTO agent_list_position");
    int end = migration.indexOf(';', start);
    assertThat(start).isGreaterThanOrEqualTo(0);
    dsl.execute(migration.substring(start, end));

    assertThat(
            dsl.fetchCount(
                AGENT_LIST_POSITION,
                AGENT_LIST_POSITION
                    .TENANT_ID
                    .eq(1L)
                    .and(AGENT_LIST_POSITION.AGENT_USER_ID.eq(personal))))
        .isZero();
    List<Long> sorted =
        dsl.select(AGENT_LIST_POSITION.AGENT_USER_ID)
            .from(AGENT_LIST_POSITION)
            .join(USER)
            .on(USER.ID.eq(AGENT_LIST_POSITION.AGENT_USER_ID))
            .where(AGENT_LIST_POSITION.TENANT_ID.eq(1L))
            .orderBy(AGENT_LIST_POSITION.SORT_ORDER)
            .fetch(AGENT_LIST_POSITION.AGENT_USER_ID);
    assertThat(sorted.stream().filter(id -> id == x || id == y || id == z || id == dupLater))
        .containsExactly(x, dupLater, y, z);
    // 목록 API 도 같은 순서로 보여 준다(백필 값이 0 부터 이어지는지 포함).
    assertThat(
            listIds(false).stream().filter(id -> id == x || id == y || id == z || id == dupLater))
        .containsExactly(x, dupLater, y, z);
    assertThat(
            dsl.select(DSL.min(AGENT_LIST_POSITION.SORT_ORDER))
                .from(AGENT_LIST_POSITION)
                .where(AGENT_LIST_POSITION.TENANT_ID.eq(1L))
                .fetchOne(0, Long.class))
        .isZero();
  }

  private long personalAssistant() {
    return personalAssistantNamed("__assistant_u9000", "zz-personal");
  }

  private long personalAssistantNamed(String username, String name) {
    long id = named(name);
    dsl.update(USER).set(USER.USERNAME, username).where(USER.ID.eq(id)).execute();
    return id;
  }

  // ---- WP-2916: 순서 저장의 소속 groupIds ----

  private long createGroup(String name) throws Exception {
    String body =
        call(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                    "/api/v1/admin/agent-groups")
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(java.util.Map.of("name", name))))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return om.readTree(body).get("id").asLong();
  }

  private ResultActions putIdsWithGroups(List<Long> ids, List<Long> groupIds) throws Exception {
    java.util.Map<String, Object> req = new java.util.HashMap<>();
    req.put("agentIds", ids);
    req.put("groupIds", groupIds);
    return call(
        put(ORDER).contentType(MediaType.APPLICATION_JSON).content(om.writeValueAsString(req)));
  }

  /** id → groupId(null 가능) 를 전체 목록에서 읽는다. */
  private java.util.Map<Long, Long> groupsOfAll() throws Exception {
    String body =
        call(get(AGENTS)).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    java.util.Map<Long, Long> out = new java.util.HashMap<>();
    for (JsonNode n : om.readTree(body)) {
      JsonNode g = n.get("groupId");
      out.put(n.get("id").asLong(), g == null || g.isNull() ? null : g.asLong());
    }
    return out;
  }

  @Test
  void reorder_withGroupIds_setsMembership() throws Exception {
    long g = createGroup("G");
    List<Long> all = new ArrayList<>(listIds(false));
    List<Long> groups = new ArrayList<>();
    for (long id : all) groups.add(id == a || id == c ? g : null);
    putIdsWithGroups(all, groups).andExpect(status().isOk());
    java.util.Map<Long, Long> m = groupsOfAll();
    assertThat(m.get(a)).isEqualTo(g);
    assertThat(m.get(c)).isEqualTo(g);
    assertThat(m.get(b)).isNull();
  }

  /** 옛 웹이 groupIds 없이 순서만 저장해도 소속이 지워지지 않는다. */
  @Test
  void reorder_withoutGroupIds_keepsMembership() throws Exception {
    long g = createGroup("G");
    List<Long> all = new ArrayList<>(listIds(false));
    List<Long> groups = new ArrayList<>();
    for (long id : all) groups.add(id == b ? g : null);
    putIdsWithGroups(all, groups).andExpect(status().isOk());
    putMine(List.of(c, b, a)).andExpect(status().isOk());
    assertThat(groupsOfAll().get(b)).isEqualTo(g);
    assertThat(mine(listIds(false))).containsExactly(c, b, a);
  }

  @Test
  void reorder_groupIdsLengthMismatch_400() throws Exception {
    List<Long> all = new ArrayList<>(listIds(false));
    putIdsWithGroups(all, new ArrayList<>()).andExpect(status().isBadRequest());
  }

  @Test
  void reorder_unknownGroupId_404() throws Exception {
    List<Long> all = new ArrayList<>(listIds(false));
    List<Long> groups = new ArrayList<>();
    for (int i = 0; i < all.size(); i++) groups.add(999_999_999L);
    putIdsWithGroups(all, groups)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_GROUP_NOT_FOUND"));
  }
}
