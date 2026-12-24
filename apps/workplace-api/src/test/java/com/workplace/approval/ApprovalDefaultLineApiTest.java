package com.workplace.approval;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.StepKind;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** WP-3191 조직도 기본 결재선 조회 — 조직은 회사 > 본부 > 팀이고 기안자는 팀 구성원이다. 테스트마다 리더를 지정해 결재자 순서를 정확히 확인한다. */
@Transactional
class ApprovalDefaultLineApiTest extends IntegrationTestBase {

  private static final String FORMS = "/api/v1/approval/forms";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

  private long drafter;
  private long formId;
  private long company;
  private long hq;
  private long team;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    company = dept("회사", null, 0);
    hq = dept("본부", company, 0);
    team = dept("팀", hq, 2);
    join(team, drafter);
    formId =
        formRepository
            .insert(
                drafter, "기본선 양식", "", "", List.of(), new DefaultLine(true, List.of()), true, 99)
            .id();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void usualLine_teamLeaderThenParentLeader() throws Exception {
    long t = member();
    long b = member();
    long c = member();
    leader(team, t);
    leader(hq, b);
    leader(company, c);
    rename(t, "김팀장");

    JsonNode res = suggest(null);
    assertThat(userIds(res)).containsExactly(t, b);
    res.get("steps").forEach(s -> assertThat(s.get("kind").asText()).isEqualTo("APPROVAL"));
    assertThat(res.get("departmentId").asLong()).isEqualTo(team);
    assertThat(res.get("steps").get(0).get("userName").asText()).isEqualTo("김팀장");
  }

  @Test
  void drafterIsTeamLeader_startsFromParent() throws Exception {
    long b = member();
    long c = member();
    leader(team, drafter);
    leader(hq, b);
    leader(company, c);
    assertThat(userIds(suggest(null))).containsExactly(b);

    // 팀에 공동 리더가 있어도 팀 단계는 통째로 건너뛴다.
    leader(team, member());
    assertThat(userIds(suggest(null))).containsExactly(b);
  }

  @Test
  void drafterCoLeadsParent_skipsThatDepartment() throws Exception {
    long t = member();
    long c = member();
    leader(team, t);
    leader(hq, drafter);
    leader(hq, member());
    leader(company, c);
    assertThat(userIds(suggest(team))).containsExactly(t, c);
  }

  @Test
  void teamHasNoLeader_climbs() throws Exception {
    long b = member();
    long c = member();
    leader(company, c);
    // 팀·본부 모두 리더가 없으면 그 위에서 한 명.
    assertThat(userIds(suggest(null))).containsExactly(c);

    // 팀 단계가 비면 결재자는 상위에서 처음 나오는 한 명뿐이다.
    leader(hq, b);
    assertThat(userIds(suggest(null))).containsExactly(b);
  }

  @Test
  void parentHasNoLeader_secondStepClimbs() throws Exception {
    long t = member();
    long c = member();
    leader(team, t);
    leader(company, c);
    assertThat(userIds(suggest(null))).containsExactly(t, c);
  }

  @Test
  void multipleLeaders_firstByName() throws Exception {
    long later = member();
    long earlier = member();
    rename(later, "하늘");
    rename(earlier, "가람");
    leader(team, later);
    leader(team, earlier);
    assertThat(userIds(suggest(null))).containsExactly(earlier);
  }

  @Test
  void sameNameLeaders_lowerIdFirst() throws Exception {
    long lower = member();
    long higher = member();
    rename(lower, "가람");
    rename(higher, "가람");
    // id 가 큰 사람을 먼저 지정해 넣은 순서로는 통과하지 않게 한다.
    leader(team, higher);
    leader(team, lower);
    assertThat(userIds(suggest(null))).containsExactly(lower);
  }

  /** WP-3449: 같은 부서의 리더는 한글 먼저 이름순 — 앞사람을 빼며 다음 차례를 확인한다. */
  @Test
  void multipleLeaders_koreanFirst() throws Exception {
    long zed = member();
    long ha = member();
    long kang = member();
    rename(zed, "Zed");
    rename(ha, "하준");
    rename(kang, "강민서");
    leader(team, zed);
    leader(team, ha);
    leader(team, kang);

    assertThat(userIds(suggest(null))).containsExactly(kang);
    deactivate(kang);
    assertThat(userIds(suggest(null))).containsExactly(ha);
    deactivate(ha);
    assertThat(userIds(suggest(null))).containsExactly(zed);
  }

  @Test
  void inactiveLeader_isSkipped() throws Exception {
    long suspended = member();
    long disabled = member();
    long active = member();
    long b = member();
    rename(suspended, "가");
    rename(disabled, "나");
    rename(active, "다");
    leader(team, suspended);
    leader(team, disabled);
    leader(team, active);
    leader(hq, b);
    TestFixtures.suspendMember(dsl, suspended, 1L);
    deactivate(disabled);
    assertThat(userIds(suggest(null))).containsExactly(active, b);

    // 남은 리더까지 비활성이면 팀 단계를 건너뛰고 위에서 찾는다.
    deactivate(active);
    assertThat(userIds(suggest(null))).containsExactly(b);
  }

  @Test
  void noLeaderAnywhere_emptySteps() throws Exception {
    JsonNode res = suggest(null);
    assertThat(userIds(res)).isEmpty();
    assertThat(res.get("departmentId").asLong()).isEqualTo(team);
  }

  @Test
  void samePersonLeadsBothLevels_notDuplicated() throws Exception {
    long t = member();
    long c = member();
    leader(team, t);
    leader(hq, t);
    leader(company, c);
    assertThat(userIds(suggest(null))).containsExactly(t, c);

    // 상위 부서에 다른 리더가 있으면 이미 넣은 사람을 빼고 그 사람이 2단계다.
    long b = member();
    rename(t, "가");
    rename(b, "나");
    leader(hq, b);
    assertThat(userIds(suggest(null))).containsExactly(t, b);
  }

  @Test
  void multipleDepartments_defaultFirstAndSelectable() throws Exception {
    long other = dept("겸직부서", company, 1);
    long notMine = dept("남의부서", company, 3);
    join(other, drafter);
    long t = member();
    long o = member();
    leader(team, t);
    leader(other, o);

    JsonNode res = suggest(null);
    List<Long> depts = new ArrayList<>();
    res.get("departments").forEach(d -> depts.add(d.get("id").asLong()));
    assertThat(depts).containsExactly(other, team);
    assertThat(res.get("departments").get(0).get("name").asText()).startsWith("겸직부서");
    assertThat(res.get("departmentId").asLong()).isEqualTo(other);
    assertThat(userIds(res)).containsExactly(o);

    JsonNode picked = suggest(team);
    assertThat(picked.get("departmentId").asLong()).isEqualTo(team);
    assertThat(userIds(picked)).containsExactly(t);

    call(line(notMine), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("기안 부서는 내가 속한 부서여야 합니다"));
  }

  @Test
  void noDepartment_emptyDepartmentsAndSteps() throws Exception {
    long loner = member();
    leader(team, member());
    JsonNode res = om.readTree(body(call(line(null), loner).andExpect(status().isOk())));
    assertThat(res.get("departments").size()).isZero();
    assertThat(res.get("departmentId").isNull()).isTrue();
    assertThat(res.get("steps").size()).isZero();
  }

  @Test
  void personalGroupAndAgentLeaderIgnored() throws Exception {
    long agent = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.ensureActiveMember(dsl, agent, 1L);
    leader(team, agent);
    long personal =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "개인-" + drafter)
            .set(USER_GROUP.VISIBILITY, "PERSONAL")
            .set(USER_GROUP.OWNER_ID, drafter)
            .returning(USER_GROUP.ID)
            .fetchOne(USER_GROUP.ID);
    join(personal, drafter);
    leader(personal, member());

    JsonNode res = suggest(null);
    assertThat(userIds(res)).isEmpty();
    assertThat(res.get("departments").size()).isEqualTo(1);
    call(line(personal), drafter).andExpect(status().isBadRequest());
  }

  @Test
  void foreignTenantDept_400() throws Exception {
    long otherTenant = TestFixtures.createTenant(dsl, "ACTIVE");
    guc(otherTenant);
    long foreign = dept("타사부서", null, 0);
    // 타사 부서에 내 소속 행이 있어도 지금 워크스페이스에서는 내 부서가 아니다.
    join(foreign, drafter);
    guc(1L);

    call(line(foreign), drafter).andExpect(status().isBadRequest());
  }

  @Test
  void formStepsAppendedAfterOrgApprovers() throws Exception {
    long t = member();
    long b = member();
    long a = member();
    long r = member();
    leader(team, t);
    leader(hq, b);
    rename(a, "박합의");
    useLine(true, step(StepKind.AGREEMENT, a), step(StepKind.REFERENCE, r));

    JsonNode res = suggest(null);
    assertThat(userIds(res)).containsExactly(t, b, a, r);
    assertThat(kinds(res)).containsExactly("APPROVAL", "APPROVAL", "AGREEMENT", "REFERENCE");
    assertThat(res.get("steps").get(2).get("userName").asText()).isEqualTo("박합의");
  }

  @Test
  void orgApproversFalse_onlyFormSteps() throws Exception {
    leader(team, member());
    leader(hq, member());
    long a = member();
    useLine(false, step(StepKind.APPROVAL, a));

    JsonNode res = suggest(null);
    assertThat(userIds(res)).containsExactly(a);
    assertThat(res.get("departmentId").asLong()).isEqualTo(team);
    assertThat(res.get("departments").size()).isEqualTo(1);
  }

  @Test
  void formStepsDropDrafterInactiveAndDuplicates() throws Exception {
    long t = member();
    long suspended = member();
    long disabled = member();
    long agent = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.ensureActiveMember(dsl, agent, 1L);
    long a = member();
    leader(team, t);
    TestFixtures.suspendMember(dsl, suspended, 1L);
    deactivate(disabled);
    useLine(
        true,
        step(StepKind.APPROVAL, drafter),
        step(StepKind.APPROVAL, suspended),
        step(StepKind.APPROVAL, disabled),
        step(StepKind.AGREEMENT, agent),
        step(StepKind.AGREEMENT, t),
        step(StepKind.AGREEMENT, a),
        step(StepKind.REFERENCE, a));

    JsonNode res = suggest(null);
    assertThat(userIds(res)).containsExactly(t, a);
    assertThat(kinds(res)).containsExactly("APPROVAL", "AGREEMENT");
  }

  @Test
  void noDepartment_stillReturnsFormSteps() throws Exception {
    long loner = member();
    long r = member();
    useLine(true, step(StepKind.REFERENCE, r));

    JsonNode res = om.readTree(body(call(line(null), loner).andExpect(status().isOk())));
    assertThat(res.get("departments").size()).isZero();
    assertThat(res.get("departmentId").isNull()).isTrue();
    assertThat(userIds(res)).containsExactly(r);
  }

  @Test
  void disabledForm_404() throws Exception {
    ApprovalForm form = formRepository.findById(formId).orElseThrow();
    formRepository.update(
        drafter,
        formId,
        form.version(),
        form.name(),
        "",
        "",
        form.fields(),
        form.defaultLine(),
        false,
        form.sortOrder());
    call(line(null), drafter).andExpect(status().isNotFound());
    call(FORMS + "/999999999/default-line", drafter).andExpect(status().isNotFound());
  }

  @Test
  void requiresApprovalUse() throws Exception {
    long noRole = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, noRole);
    call(line(null), noRole).andExpect(status().isForbidden());
  }

  // ---- 도우미 ----

  /** 지금 테스트 트랜잭션의 워크스페이스(RLS GUC)를 바꾼다. */
  private void guc(long tenantId) {
    dsl.execute("select set_config('app.tenant_id', ?, true)", String.valueOf(tenantId));
  }

  /** 주어진 기본 결재선 규칙을 가진 양식으로 바꾼다 — 검증을 거치지 않아 기안자·정지 사용자도 넣을 수 있다. */
  private void useLine(boolean orgApprovers, DefaultLine.Step... steps) {
    formId =
        formRepository
            .insert(
                drafter,
                "단계 양식",
                "",
                "",
                List.of(),
                new DefaultLine(orgApprovers, List.of(steps)),
                true,
                99)
            .id();
  }

  private static DefaultLine.Step step(StepKind kind, long userId) {
    return new DefaultLine.Step(kind, userId);
  }

  private static List<String> kinds(JsonNode res) {
    List<String> out = new ArrayList<>();
    res.get("steps").forEach(s -> out.add(s.get("kind").asText()));
    return out;
  }

  private String line(Long deptId) {
    return FORMS + "/" + formId + "/default-line" + (deptId == null ? "" : "?deptId=" + deptId);
  }

  private JsonNode suggest(Long deptId) throws Exception {
    return om.readTree(body(call(line(deptId), drafter).andExpect(status().isOk())));
  }

  private static String body(ResultActions r) throws Exception {
    return r.andReturn().getResponse().getContentAsString();
  }

  private static List<Long> userIds(JsonNode res) {
    List<Long> out = new ArrayList<>();
    res.get("steps").forEach(s -> out.add(s.get("userId").asLong()));
    return out;
  }

  private ResultActions call(String url, long caller) throws Exception {
    ResultActions r =
        mvc.perform(
            get(url)
                .header(
                    "Authorization",
                    "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L)));
    TenantContext.set(1L);
    return r;
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 조직도 부서 — 이름이 겹치지 않게 기안자 id 를 붙인다. */
  private long dept(String name, Long parentId, int sort) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name + "-" + drafter)
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.PARENT_ID, parentId)
        .set(USER_GROUP.SORT_ORDER, sort)
        .returning(USER_GROUP.ID)
        .fetchOne(USER_GROUP.ID);
  }

  private void join(long groupId, long userId) {
    addMember(groupId, userId, false);
  }

  private void leader(long groupId, long userId) {
    addMember(groupId, userId, true);
  }

  private void addMember(long groupId, long userId, boolean leader) {
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, userId)
        .set(USER_GROUP_MEMBER.IS_LEADER, leader)
        .onDuplicateKeyUpdate()
        .set(USER_GROUP_MEMBER.IS_LEADER, leader)
        .execute();
  }

  private void rename(long userId, String name) {
    dsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(userId)).execute();
  }

  private void deactivate(long userId) {
    dsl.update(USER).set(USER.IS_ACTIVE, false).where(USER.ID.eq(userId)).execute();
  }
}
