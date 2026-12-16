package com.workplace.project;

import static com.workplace.jooq.Tables.AGENT_GROUP;
import static com.workplace.jooq.Tables.AGENT_LIST_POSITION;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.AgentUsernames;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2917 프로젝트 구성원 목록(GET /projects/{key}/members)이 AI 를 에이전트 설정의 그룹·순서대로 보내고 그룹을 싣는지 검증한다 — 사람 행이
 * 먼저 받은 순서 그대로, 그다음 AI 가 그룹 순서 → 그룹 안 순서, 그룹 없는 AI·위치 행 없는 AI 는 뒤. 개인 프로젝트의 담당 가능 표시는 정렬 뒤에도 남는다.
 */
@Transactional
class ProjectMembersAgentOrderApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;

  private long owner;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = human();
  }

  /** 테넌트 멤버·USER 역할을 갖춘 사람. */
  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    grantUserRole(id);
    return id;
  }

  /** 이름을 정한 AI — 위치 행은 만들지 않는다(필요한 테스트가 place 로 넣는다). */
  private long agent(String name) {
    long id = createAgentUserWithMembership(name);
    dsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(id)).execute();
    return id;
  }

  private long group(String name, long sortOrder) {
    return dsl.insertInto(AGENT_GROUP)
        .set(AGENT_GROUP.TENANT_ID, 1L)
        .set(AGENT_GROUP.NAME, name)
        .set(AGENT_GROUP.SORT_ORDER, sortOrder)
        .returning(AGENT_GROUP.ID)
        .fetchOne()
        .getId();
  }

  /** AI 의 목록 자리를 심는다 — groupId 가 null 이면 그룹 없음. */
  private void place(long agent, Long groupId, long sortOrder) {
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, 1L)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, agent)
        .set(AGENT_LIST_POSITION.SORT_ORDER, sortOrder)
        .set(AGENT_LIST_POSITION.GROUP_ID, groupId)
        .execute();
  }

  private ProjectResponse team() {
    return projectService.create(
        owner, new CreateProjectRequest(TestFixtures.uniqueProjectKey("MO"), "구성원순서", null));
  }

  private void add(ProjectResponse p, long user) {
    projectService.addMember(owner, p.key(), new AddMemberRequest(user, "MEMBER"));
  }

  /** 구성원 목록 응답(JSON 배열). */
  private JsonNode members(String key) throws Exception {
    String body =
        mvc.perform(
                get("/api/v1/projects/{key}/members", key)
                    .header(
                        "Authorization",
                        "Bearer " + jwt.generateAccessToken(owner, "u-" + owner, 1L)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    TenantContext.set(1L);
    return om.readTree(body);
  }

  private List<Long> ids(JsonNode arr) {
    List<Long> out = new ArrayList<>();
    arr.forEach(n -> out.add(n.get("userId").asLong()));
    return out;
  }

  private JsonNode row(JsonNode arr, long userId) {
    for (JsonNode n : arr) if (n.get("userId").asLong() == userId) return n;
    throw new AssertionError("행 없음: " + userId);
  }

  /** 사람 먼저(받은 순서 그대로), AI 는 그룹 순서 → 그룹 안 순서 → 그룹 없음 — 응답에 그룹이 실린다. */
  @Test
  void listMembers_humansFirst_thenAgentsByGroupOrderThenPosition() throws Exception {
    long g1 = group("개발", 1);
    long g2 = group("운영", 2);
    long h2 = human();
    long a = agent("zz-a");
    long b = agent("zz-b");
    long c = agent("zz-c");
    long d = agent("zz-d");
    place(a, g2, 10);
    place(b, g1, 30);
    place(c, g1, 20);
    place(d, null, 5);
    ProjectResponse p = team();
    // 섞어서 추가 — AI 와 사람이 번갈아 들어온다(owner 가 가장 먼저).
    add(p, a);
    add(p, h2);
    add(p, b);
    add(p, d);
    add(p, c);

    JsonNode res = members(p.key());

    assertThat(ids(res)).containsExactly(owner, h2, c, b, a, d);
    JsonNode cg = row(res, c).get("agentGroup");
    assertThat(cg.get("id").asLong()).isEqualTo(g1);
    assertThat(cg.get("name").asString()).isEqualTo("개발");
    assertThat(cg.get("sortOrder").asLong()).isEqualTo(1);
    assertThat(row(res, a).get("agentGroup").get("id").asLong()).isEqualTo(g2);
    assertThat(row(res, owner).get("agentGroup").isNull()).isTrue();
    assertThat(row(res, d).get("agentGroup").isNull()).isTrue();
  }

  /** 그룹 순서값이 같으면 그룹 id 순 — 그룹끼리 동률이어도 같은 그룹 AI 가 흩어지지 않는다. */
  @Test
  void listMembers_sameGroupSortOrder_breaksTieById() throws Exception {
    long first = group("먼저", 7);
    long second = group("나중", 7);
    long a = agent("zz-ta");
    long b = agent("zz-tb");
    place(a, second, 1);
    place(b, first, 2);
    ProjectResponse p = team();
    add(p, a);
    add(p, b);

    assertThat(ids(members(p.key()))).containsExactly(owner, b, a);
  }

  /** 위치 행이 없는 AI(개인 비서 등)는 위치 있는 그룹 없는 AI 뒤에 온다. */
  @Test
  void listMembers_agentWithoutPosition_goesLast() throws Exception {
    long d = agent("zz-d2");
    long e = agent("zz-e2");
    place(d, null, 5);
    ProjectResponse p = team();
    add(p, e);
    add(p, d);

    JsonNode res = members(p.key());

    assertThat(ids(res)).containsExactly(owner, d, e);
    assertThat(row(res, e).get("agentGroup").isNull()).isTrue();
  }

  /**
   * 위치 행이 없는 AI 끼리는 user id 순 — 설정 목록(id 순)과 같아야 한다. 추가 순서를 id 와 거꾸로 두어도 id 순으로 나온다(WP-2917 리뷰 후속).
   */
  @Test
  void listMembers_agentsWithoutPosition_orderedByUserId_notAddedOrder() throws Exception {
    long low = agent("zz-np1");
    long high = agent("zz-np2");
    ProjectResponse p = team();
    add(p, high);
    add(p, low);
    // 나중에 만든(id 큰) AI 를 먼저 추가한 것으로 시각을 가른다 — 받은 순서는 high, low 가 된다.
    setAddedAt(p, high, "2026-01-01T00:00:00Z");
    setAddedAt(p, low, "2026-01-02T00:00:00Z");

    assertThat(ids(members(p.key()))).containsExactly(owner, low, high);
  }

  /** AI 가 없으면 사람만 받은 순서 그대로 — 자리 조회 없이도 같은 결과. */
  @Test
  void listMembers_noAgents_keepsHumanOrder() throws Exception {
    long h2 = human();
    long h3 = human();
    ProjectResponse p = team();
    add(p, h3);
    add(p, h2);
    // 한 트랜잭션에서 넣으면 추가 시각이 같아 user_id 순이 되므로(WP-1187) 시각을 갈라 「추가 순서」를 고정한다.
    setAddedAt(p, owner, "2026-10-01T00:00:00Z");
    setAddedAt(p, h3, "2026-10-02T00:00:00Z");
    setAddedAt(p, h2, "2026-10-03T00:00:00Z");

    assertThat(ids(members(p.key()))).containsExactly(owner, h3, h2);
  }

  /** 개인 프로젝트에서 허용 밖 AI 는 정렬 뒤에도 assignable=false, 개인 비서는 assignable=true. */
  @Test
  void listMembers_personal_keepsAssignableAfterSort() throws Exception {
    long g1 = group("개인그룹", 1);
    long outsider = agent("zz-out");
    long assistant = TestFixtures.createPersonalAssistant(dsl, owner);
    withMembership(assistant);
    place(outsider, g1, 1);
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    add(personal, assistant);
    add(personal, outsider);

    JsonNode res = members(personal.key());

    // 그룹 있는 허용 밖 AI 가 먼저, 위치 없는 개인 비서가 끝.
    assertThat(ids(res)).containsExactly(owner, outsider, assistant);
    assertThat(row(res, outsider).get("assignable").asBoolean()).isFalse();
    assertThat(row(res, outsider).get("agentGroup").get("id").asLong()).isEqualTo(g1);
    assertThat(row(res, assistant).get("assignable").asBoolean()).isTrue();
    assertThat(AgentUsernames.isPersonalAssistant(usernameOf(assistant))).isTrue();
  }

  private String usernameOf(long id) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchOne(USER.USERNAME);
  }

  /** 자리 조회는 현재 워크스페이스 조건을 쓴다 — 다른 tenant_id 로 부르면 같은 AI 라도 빈 맵. */
  @Test
  void findAgentPlacements_scopedToTenant() {
    long g1 = group("테넌트", 1);
    long a = agent("zz-tn");
    place(a, g1, 1);

    assertThat(memberRepository.findAgentPlacements(1L, List.of(a))).containsKey(a);
    long other = TestFixtures.createTenant(dsl, "ACTIVE");
    assertThat(memberRepository.findAgentPlacements(other, List.of(a))).isEmpty();
    assertThat(memberRepository.findAgentPlacements(1L, List.of())).isEmpty();
  }

  /** 프로젝트 멤버의 추가 시각을 정한다 — 한 트랜잭션에서 넣은 멤버는 추가 시각이 같아 user_id 순이 되므로(WP-1187) 「추가 순서」를 고정할 때 쓴다. */
  private void setAddedAt(ProjectResponse p, long userId, String instant) {
    dsl.update(PROJECT_MEMBER)
        .set(PROJECT_MEMBER.CREATED_AT, OffsetDateTime.parse(instant))
        .where(PROJECT_MEMBER.PROJECT_ID.eq(p.id()).and(PROJECT_MEMBER.USER_ID.eq(userId)))
        .execute();
  }
}
