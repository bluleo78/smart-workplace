package com.workplace.agentaccount;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_GROUP;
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

import com.workplace.agentaccount.dto.AgentAccountRequest;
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
 * WP-2905 AI 계정 그룹 API 통합 테스트 — 만든 순서대로 조회되는지, 이름 규칙(대소문자 무시 유일·예약어·길이)이 지켜지는지, 이름 바꾸기·순서 저장·불일치
 * 409·삭제, 워크스페이스 격리, 에이전트 그룹과의 분리, 관리자 권한, 감사 로그, 그리고 계정 소속(옮기기·순서와 함께 저장·만들 때 넣기·삭제 시 그룹 없음 맨 끝).
 */
@Transactional
class AgentAccountGroupApiTest extends IntegrationTestBase {

  private static final String GROUPS = "/api/v1/admin/agent-account-groups";
  private static final String AGENT_GROUPS = "/api/v1/admin/agent-groups";
  private static final String ACCOUNTS = "/api/v1/admin/agent-accounts";
  private static final String TAKEN = "AGENT_ACCOUNT_GROUP_NAME_TAKEN";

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

  private ResultActions createAt(String url, String name) throws Exception {
    return call(
        post(url)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", name))));
  }

  private ResultActions create(String name) throws Exception {
    return createAt(GROUPS, name);
  }

  private long createOk(String name) throws Exception {
    String body =
        create(name).andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
    return om.readTree(body).get("id").asLong();
  }

  private JsonNode listAt(String url) throws Exception {
    return om.readTree(
        call(get(url)).andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
  }

  private JsonNode list() throws Exception {
    return listAt(GROUPS);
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

  private ResultActions rename(long id, String name) throws Exception {
    return call(
        patch(GROUPS + "/" + id)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", name))));
  }

  /** 감사 기록 개수 — 동작·대상 종류·대상 id 로 센다. */
  private int auditCount(String action, long resourceId) {
    return dsl.fetchCount(
        AUDIT_LOG,
        AUDIT_LOG
            .ACTION_TYPE
            .eq(action)
            .and(AUDIT_LOG.RESOURCE.eq("agent_account_group"))
            .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(resourceId))));
  }

  @Test
  void create_returns201_andListsInOrder() throws Exception {
    long a = createOk("그룹A");
    long b = createOk("그룹B");
    JsonNode l = list();
    assertThat(l.size()).isEqualTo(2);
    assertThat(l.get(0).get("id").asLong()).isEqualTo(a);
    assertThat(l.get(0).get("name").asText()).isEqualTo("그룹A");
    assertThat(l.get(0).get("sortOrder").asLong()).isEqualTo(0);
    assertThat(l.get(1).get("id").asLong()).isEqualTo(b);
    assertThat(l.get(1).get("sortOrder").asLong()).isEqualTo(1);
  }

  @Test
  void create_duplicateCaseInsensitive_is409() throws Exception {
    createOk("개발용");
    for (String dup : List.of("개발용", "개발용 ", " 개발용 ")) {
      create(dup)
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value(TAKEN));
    }
    createOk("Dev");
    create("dEV")
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value(TAKEN));
  }

  @Test
  void create_reservedName_is409() throws Exception {
    create("그룹 없음")
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value(TAKEN));
    // 「개인 비서」는 계정에 해당 없어 예약하지 않는다
    create("개인 비서").andExpect(status().isCreated());
  }

  @Test
  void create_blankOrTooLong_is400() throws Exception {
    create("").andExpect(status().isBadRequest());
    create("   ").andExpect(status().isBadRequest());
    create("가".repeat(41)).andExpect(status().isBadRequest());
    create("가".repeat(40)).andExpect(status().isCreated());
  }

  @Test
  void rename_changesName_andRejectsDuplicate() throws Exception {
    long a = createOk("가");
    createOk("나");
    rename(a, "다").andExpect(status().isOk()).andExpect(jsonPath("$.name").value("다"));
    assertThat(list().get(0).get("name").asText()).isEqualTo("다");
    rename(a, "나")
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value(TAKEN));
    // 자기 이름을 대소문자만 바꾸는 것은 허용
    rename(a, "Dev").andExpect(status().isOk());
    rename(a, "DEV").andExpect(status().isOk()).andExpect(jsonPath("$.name").value("DEV"));
    rename(a, "그룹 없음").andExpect(status().isConflict());
  }

  @Test
  void rename_unknown_is404() throws Exception {
    rename(999_999_999L, "x")
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_GROUP_NOT_FOUND"));
  }

  @Test
  void reorder_savesOrder_andMismatchIs409() throws Exception {
    long a = createOk("가");
    long b = createOk("나");
    long c = createOk("다");
    putOrder(List.of(c, a, b)).andExpect(status().isOk());
    assertThat(listIds()).containsExactly(c, a, b);
    assertThat(list().get(0).get("sortOrder").asLong()).isEqualTo(0);

    // id 빠짐·중복·모르는 id 는 409 이고 순서는 그대로
    for (List<Long> bad : List.of(List.of(a, b), List.of(a, a, b), List.of(a, b, 999_999_999L))) {
      putOrder(bad)
          .andExpect(status().isConflict())
          .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_GROUP_ORDER_MISMATCH"));
    }
    assertThat(listIds()).containsExactly(c, a, b);
  }

  @Test
  void delete_is204_andGone() throws Exception {
    long a = createOk("가");
    long b = createOk("나");
    call(delete(GROUPS + "/" + a)).andExpect(status().isNoContent());
    assertThat(listIds()).containsExactly(b);
    call(delete(GROUPS + "/" + a))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_GROUP_NOT_FOUND"));
  }

  @Test
  void nonAdmin_is403() throws Exception {
    TenantContext.set(1L);
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    callAsIn(1L, member, "project:read", get(GROUPS)).andExpect(status().isForbidden());
    callAsIn(
            1L,
            member,
            "project:read",
            post(GROUPS)
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(Map.of("name", "x"))))
        .andExpect(status().isForbidden());
  }

  @Test
  void tenantIsolation_otherTenantGroupsInvisible() throws Exception {
    long mine = createOk("격리");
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
    // 남의 그룹은 고치지도 지우지도 못한다
    callAsIn(tenant2, other, "user:write", delete(GROUPS + "/" + mine))
        .andExpect(status().isNotFound());
    TenantContext.set(1L);
    assertThat(listIds()).contains(mine);
  }

  @Test
  void separateFromAgentGroups() throws Exception {
    // 같은 이름 「개발용」을 에이전트 그룹·계정 그룹에 각각 만들 수 있고 서로의 목록에 섞이지 않는다
    createAt(AGENT_GROUPS, "개발용").andExpect(status().isCreated());
    long accountGroup = createOk("개발용");
    createAt(AGENT_GROUPS, "에이전트 전용").andExpect(status().isCreated());

    JsonNode accountGroups = list();
    assertThat(accountGroups.size()).isEqualTo(1);
    assertThat(accountGroups.get(0).get("id").asLong()).isEqualTo(accountGroup);
    List<String> agentNames = new ArrayList<>();
    listAt(AGENT_GROUPS).forEach(n -> agentNames.add(n.get("name").asText()));
    assertThat(agentNames).containsExactly("개발용", "에이전트 전용");
  }

  @Test
  void audit_createdRenamedDeletedReordered() throws Exception {
    long a = createOk("감사A");
    long b = createOk("감사B");
    assertThat(auditCount("AGENT_ACCOUNT_GROUP_CREATED", a)).isEqualTo(1);

    rename(a, "감사A2").andExpect(status().isOk());
    assertThat(auditCount("AGENT_ACCOUNT_GROUP_RENAMED", a)).isEqualTo(1);

    putOrder(List.of(b, a)).andExpect(status().isOk());
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_ACCOUNT_GROUP_REORDERED")
                    .and(AUDIT_LOG.RESOURCE.eq("agent_account_group"))))
        .isEqualTo(1);

    call(delete(GROUPS + "/" + a)).andExpect(status().isNoContent());
    assertThat(auditCount("AGENT_ACCOUNT_GROUP_DELETED", a)).isEqualTo(1);
  }

  // ---- 계정 소속(Task 2) ----

  /** 계정 한 건을 그룹으로 옮긴다 — groupId 가 null 이면 그룹 없음. Map.of 는 null 값을 못 담아 HashMap 을 쓴다. */
  private ResultActions putGroup(long accountId, Long groupId) throws Exception {
    Map<String, Object> body = new java.util.HashMap<>();
    body.put("groupId", groupId);
    return call(
        put(ACCOUNTS + "/" + accountId + "/group")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(body)));
  }

  /** 계정 순서 저장 — groupIds 가 null 이면 필드를 아예 보내지 않는다(옛 웹). */
  private ResultActions putAccountOrder(List<Long> accountIds, List<Long> groupIds)
      throws Exception {
    Map<String, Object> body = new java.util.HashMap<>();
    body.put("accountIds", accountIds);
    if (groupIds != null) body.put("groupIds", groupIds);
    return call(
        put(ACCOUNTS + "/order")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(body)));
  }

  /** 응답 한 건의 groupId — null 이거나 없으면 null. */
  private static Long groupIdIn(JsonNode n) {
    return n.hasNonNull("groupId") ? n.get("groupId").asLong() : null;
  }

  /** 목록 응답에서 한 계정의 groupId. */
  private Long listedGroupId(long accountId) throws Exception {
    for (JsonNode n : listAt(ACCOUNTS)) {
      if (n.get("id").asLong() == accountId) return groupIdIn(n);
    }
    throw new AssertionError("목록에 없는 계정 " + accountId);
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }

  /** 목록 응답에서 한 그룹의 소속 계정 id(응답 순서 그대로). */
  private List<Long> membersOf(JsonNode listing, Long groupId) {
    List<Long> out = new ArrayList<>();
    for (JsonNode n : listing) {
      if (java.util.Objects.equals(groupIdIn(n), groupId)) out.add(n.get("id").asLong());
    }
    return out;
  }

  /** 계정 감사 기록의 메타(JSON 문자열) — 동작·계정 id 로 찾는다. 없으면 null. */
  private String accountAuditMeta(String action, long accountId) {
    var rec =
        dsl.select(AUDIT_LOG.METADATA)
            .from(AUDIT_LOG)
            .where(
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq(action)
                    .and(AUDIT_LOG.RESOURCE.eq("agent_account"))
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(accountId))))
            .fetchOne();
    return rec == null ? null : rec.value1().data();
  }

  private int accountAuditCount(String action, long accountId) {
    return dsl.fetchCount(
        AUDIT_LOG,
        AUDIT_LOG
            .ACTION_TYPE
            .eq(action)
            .and(AUDIT_LOG.RESOURCE.eq("agent_account"))
            .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(accountId))));
  }

  @Test
  void existingAccounts_haveNullGroup() throws Exception {
    long a = registerAccount('A');
    assertThat(groupOfAccount(a)).isNull();
    // 등록 응답·목록·상세 모두 groupId 가 비어 있다
    assertThat(listedGroupId(a)).isNull();
    JsonNode detail = json(call(get(ACCOUNTS + "/" + a)).andExpect(status().isOk()));
    assertThat(groupIdIn(detail)).isNull();
  }

  @Test
  void list_returnsGroupId() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    setGroupDirect(b, g);
    assertThat(listedGroupId(a)).isNull();
    assertThat(listedGroupId(b)).isEqualTo(g);
    JsonNode detail = json(call(get(ACCOUNTS + "/" + b)).andExpect(status().isOk()));
    assertThat(groupIdIn(detail)).isEqualTo(g);
  }

  @Test
  void setGroup_movesToEndOfGroup_andNullToUngroupedEnd() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    long c = registerAccount('C');
    long d = registerAccount('D');

    // a, b, c 를 차례로 g 에 넣으면 들어간 순서가 그 그룹 안의 순서다(맨 끝에 붙는다)
    putGroup(a, g).andExpect(status().isOk());
    putGroup(b, g).andExpect(status().isOk());
    JsonNode res = json(putGroup(c, g).andExpect(status().isOk()));
    assertThat(membersOf(res, g)).containsExactly(a, b, c);
    assertThat(membersOf(res, null)).containsExactly(d);
    assertThat(groupOfAccount(c)).isEqualTo(g);

    // 이미 g 에 있는 a 를 그룹 없음으로 보내면 그룹 없음 줄의 맨 끝(d 뒤)
    JsonNode res2 = json(putGroup(a, null).andExpect(status().isOk()));
    assertThat(groupOfAccount(a)).isNull();
    assertThat(membersOf(res2, null)).containsExactly(d, a);
    assertThat(membersOf(res2, g)).containsExactly(b, c);

    // 그룹 안 계정을 같은 그룹이 아닌 다른 그룹으로 옮기면 그 그룹의 맨 끝
    long h = createOk("H");
    putGroup(d, h).andExpect(status().isOk());
    JsonNode res3 = json(putGroup(b, h).andExpect(status().isOk()));
    assertThat(membersOf(res3, h)).containsExactly(d, b);
  }

  @Test
  void setGroup_otherTenantGroup_is404() throws Exception {
    long a = registerAccount('A');
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    // 테스트 트랜잭션의 RLS 설정(app.tenant_id)을 잠시 타 워크스페이스로 돌려 그쪽 그룹을 직접 심는다
    dsl.execute("select set_config('app.tenant_id', ?, true)", String.valueOf(tenant2));
    long foreignGroup =
        dsl.insertInto(AGENT_ACCOUNT_GROUP)
            .set(AGENT_ACCOUNT_GROUP.TENANT_ID, tenant2)
            .set(AGENT_ACCOUNT_GROUP.NAME, "남의그룹")
            .set(AGENT_ACCOUNT_GROUP.SORT_ORDER, 0L)
            .returning(AGENT_ACCOUNT_GROUP.ID)
            .fetchOne()
            .getId();
    dsl.execute("select set_config('app.tenant_id', '1', true)");
    TenantContext.set(1L);

    putGroup(a, foreignGroup)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_GROUP_NOT_FOUND"));
    assertThat(groupOfAccount(a)).isNull();
  }

  @Test
  void setGroup_unknownAccount_is404() throws Exception {
    long g = createOk("G");
    putGroup(999_999_999L, g)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_NOT_FOUND"));
    // 폐기된 계정도 없는 것과 같다
    long a = registerAccount('A');
    call(delete(ACCOUNTS + "/" + a)).andExpect(status().isNoContent());
    putGroup(a, g).andExpect(status().isNotFound());
  }

  @Test
  void setGroup_sameGroup_isNoOp_noAudit() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    putGroup(a, g).andExpect(status().isOk());
    putGroup(b, g).andExpect(status().isOk());
    assertThat(accountAuditCount("AGENT_ACCOUNT_GROUP_CHANGED", a)).isEqualTo(1);
    List<Long> before = accountOrder();

    // 이미 있는 그룹으로 다시 보내면 순서도 감사 기록도 그대로인 성공
    JsonNode res = json(putGroup(a, g).andExpect(status().isOk()));
    assertThat(membersOf(res, g)).containsExactly(a, b);
    assertThat(accountOrder()).isEqualTo(before);
    assertThat(accountAuditCount("AGENT_ACCOUNT_GROUP_CHANGED", a)).isEqualTo(1);
    // 그룹 없음 → 그룹 없음도 같다
    long c = registerAccount('C');
    putGroup(c, null).andExpect(status().isOk());
    assertThat(accountAuditCount("AGENT_ACCOUNT_GROUP_CHANGED", c)).isZero();
  }

  @Test
  void reorder_withGroupIds_savesMembership() throws Exception {
    long g = createOk("G");
    long h = createOk("H");
    long a = registerAccount('A');
    long b = registerAccount('B');
    long c = registerAccount('C');

    // 새 순서 c, a, b — c 는 h, a 는 g, b 는 그룹 없음
    JsonNode res =
        json(
            putAccountOrder(List.of(c, a, b), java.util.Arrays.asList(h, g, null))
                .andExpect(status().isOk()));
    assertThat(res.get(0).get("id").asLong()).isEqualTo(c);
    assertThat(groupIdIn(res.get(0))).isEqualTo(h);
    assertThat(groupOfAccount(a)).isEqualTo(g);
    assertThat(groupOfAccount(b)).isNull();
    assertThat(accountOrder()).containsExactly(c, a, b);
    // 감사 meta 에 group_ids 가 실린다
    String meta = accountAuditMeta("AGENT_ACCOUNT_REORDERED", c);
    assertThat(meta).contains("group_ids");
  }

  @Test
  void reorder_withoutGroupIds_keepsMembership() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    setGroupDirect(a, g);

    putAccountOrder(List.of(b, a), null).andExpect(status().isOk());

    assertThat(accountOrder()).containsExactly(b, a);
    assertThat(groupOfAccount(a)).isEqualTo(g);
    assertThat(groupOfAccount(b)).isNull();
  }

  @Test
  void reorder_lengthMismatch_is400() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    putAccountOrder(List.of(a, b), List.of(g)).andExpect(status().isBadRequest());
    putAccountOrder(List.of(a, b), List.of(g, g, g)).andExpect(status().isBadRequest());
    assertThat(groupOfAccount(a)).isNull();
  }

  @Test
  void reorder_withDeletedGroup_savesOrder_andTreatsItAsUngrouped() throws Exception {
    // 다른 관리자가 지운 그룹 id 가 캐시에 남아 다시 와도 순서 저장은 성공하고 그 계정은 그룹 없음이 된다(리뷰 후속)
    long g = createOk("G");
    long h = createOk("H");
    long a = registerAccount('A');
    long b = registerAccount('B');
    setGroupDirect(a, g);
    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());

    putAccountOrder(List.of(b, a), List.of(h, g)).andExpect(status().isOk());

    assertThat(accountOrder()).containsExactly(b, a);
    assertThat(groupOfAccount(b)).isEqualTo(h);
    assertThat(groupOfAccount(a)).isNull();
  }

  @Test
  void create_withAccountId_putsAccountInNewGroup() throws Exception {
    long a = registerAccount('A');
    long b = registerAccount('B');
    long c = registerAccount('C');

    String body =
        call(post(GROUPS)
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(Map.of("name", "새 그룹", "accountId", a))))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long g = om.readTree(body).get("id").asLong();

    assertThat(groupOfAccount(a)).isEqualTo(g);
    assertThat(groupOfAccount(b)).isNull();
    // 옮긴 a 는 전체 순서의 맨 끝으로 간다
    assertThat(accountOrder()).containsExactly(b, c, a);
  }

  @Test
  void create_withUnknownAccountId_is404_andCreatesNoGroup() throws Exception {
    call(post(GROUPS)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("name", "고아", "accountId", 999_999_999L))))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_NOT_FOUND"));
    assertThat(list().size()).isZero();
  }

  @Test
  void delete_movesMembersToUngroupedEnd_keepingRelativeOrder() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    long c = registerAccount('C');
    long d = registerAccount('D');
    // 그룹 g 에 d, b 순으로 들어 있다(전역 순서가 a c 다음 d b)
    putGroup(d, g).andExpect(status().isOk());
    putGroup(b, g).andExpect(status().isOk());

    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());

    // 그룹 없음 줄: 기존 a, c 뒤에 옛 상대 순서(d → b) 그대로
    assertThat(accountOrder()).containsExactly(a, c, d, b);
    assertThat(groupOfAccount(d)).isNull();
    assertThat(groupOfAccount(b)).isNull();
    // 감사에 옮긴 계정 id 가 옛 순서로 남는다
    var meta =
        dsl.select(AUDIT_LOG.METADATA)
            .from(AUDIT_LOG)
            .where(
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_ACCOUNT_GROUP_DELETED")
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(g))))
            .fetchOne()
            .value1()
            .data();
    assertThat(meta).contains("[" + d + ", " + b + "]");
  }

  @Test
  void delete_withNullSortOrderAccount_putsMovedAfterIt() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long x = registerAccount('X'); // 그룹 없음, 순서가 아직 없는(롤링 배포 중 구 파드가 만든) 계정
    long b = registerAccount('B');
    long m = registerAccount('M'); // 소속 계정 중에도 순서 없는 것이 있다
    setGroupDirect(b, g);
    setGroupDirect(m, g);
    dsl.update(AGENT_ACCOUNT)
        .set(AGENT_ACCOUNT.SORT_ORDER, (Long) null)
        .where(AGENT_ACCOUNT.ID.in(x, m))
        .execute();

    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());

    // 옮긴 b·m 은 순서 없던 x 의 뒤에 서고(앞으로 끼어들지 않는다), 서로는 옛 순서(순서 있던 b 가 먼저)
    List<Long> order = accountOrder();
    assertThat(order.indexOf(a)).isLessThan(order.indexOf(x));
    assertThat(order.indexOf(x)).isLessThan(order.indexOf(b));
    assertThat(order.indexOf(b)).isLessThan(order.indexOf(m));
    assertThat(groupOfAccount(b)).isNull();
    assertThat(groupOfAccount(m)).isNull();
    // 순서 값이 모두 채워졌다
    assertThat(
            dsl.fetchCount(
                AGENT_ACCOUNT,
                AGENT_ACCOUNT.REVOKED_AT.isNull().and(AGENT_ACCOUNT.SORT_ORDER.isNull())))
        .isZero();
  }

  @Test
  void delete_countsOnlyActive_andClearsRevoked() throws Exception {
    long g = createOk("G");
    long a = registerAccount('A');
    long b = registerAccount('B');
    setGroupDirect(a, g);
    setGroupDirect(b, g);
    call(delete(ACCOUNTS + "/" + b)).andExpect(status().isNoContent()); // 폐기

    call(delete(GROUPS + "/" + g)).andExpect(status().isNoContent());

    assertThat(groupOfAccount(a)).isNull();
    // 폐기 계정은 FK 의 SET NULL 로 소속만 떼이고
    assertThat(groupOfAccount(b)).isNull();
    // 감사의 옮긴 계정 목록에는 활성 계정만 든다
    String meta =
        dsl.select(AUDIT_LOG.METADATA)
            .from(AUDIT_LOG)
            .where(
                AUDIT_LOG
                    .ACTION_TYPE
                    .eq("AGENT_ACCOUNT_GROUP_DELETED")
                    .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(g))))
            .fetchOne()
            .value1()
            .data();
    assertThat(meta).contains("[" + a + "]").doesNotContain(String.valueOf(b));
  }

  @Test
  void audit_groupChanged() throws Exception {
    long g = createOk("G");
    long h = createOk("H");
    long a = registerAccount('A');

    putGroup(a, g).andExpect(status().isOk());
    String first = accountAuditMeta("AGENT_ACCOUNT_GROUP_CHANGED", a);
    assertThat(first).contains("\"previous_group_id\": \"null\"").contains("\"group_id\": \"" + g);

    putGroup(a, h).andExpect(status().isOk());
    assertThat(accountAuditCount("AGENT_ACCOUNT_GROUP_CHANGED", a)).isEqualTo(2);
  }

  // ---- 계정 헬퍼 — 일부 테스트는 소속 열을 직접 써서 상태를 만든다 ----

  private static String tokenOf(char c) {
    return "sk-ant-oat01-" + String.valueOf(c).repeat(40);
  }

  private long registerAccount(char c) throws Exception {
    String body =
        call(post(ACCOUNTS)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    om.writeValueAsString(
                        new AgentAccountRequest(
                            "anthropic", tokenOf(c), null, "계정" + c, null, null))))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return om.readTree(body).get("id").asLong();
  }

  private void setGroupDirect(long accountId, long groupId) {
    dsl.update(AGENT_ACCOUNT)
        .set(AGENT_ACCOUNT.GROUP_ID, groupId)
        .where(AGENT_ACCOUNT.ID.eq(accountId))
        .execute();
  }

  private Long groupOfAccount(long accountId) {
    return dsl.select(AGENT_ACCOUNT.GROUP_ID)
        .from(AGENT_ACCOUNT)
        .where(AGENT_ACCOUNT.ID.eq(accountId))
        .fetchOne(AGENT_ACCOUNT.GROUP_ID);
  }

  /** 계정 목록 API 의 순서(응답 순서 그대로) id 들. */
  private List<Long> accountOrder() throws Exception {
    List<Long> out = new ArrayList<>();
    listAt(ACCOUNTS).forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }
}
