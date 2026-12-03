package com.workplace.issue;

import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2307 상세 「하위 포함」 시간 합계(timeRollup) — 이 이슈 자신 + 조회자가 읽을 수 있는 하위 1단계(완료·취소 포함)의 예상·쓴·남은 합. 남은은
 * 이슈마다 표시값(저장 남은 ?? max(예상 − 쓴, 0))을 더한다. 읽을 수 있는 하위가 없으면 null.
 *
 * <p>프로젝트 둘: TW(TEAM — alice 소유, bob 구성원), TX(TEAM — alice 소유, bob 비구성원 → bob 은 TX 를 못 읽는다).
 * {@code @Transactional} 이라 요청이 테스트 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class IssueTimeRollupApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired IssueTypeRepository typeRepository;

  private long alice;
  private long bob;
  private ProjectResponse tw;
  private ProjectResponse tx;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = user();
    bob = user();
    tw =
        projectService.create(
            alice, new CreateProjectRequest(uniqueProjectKey("TW"), "합계 TW", "x"));
    projectService.addMember(alice, tw.key(), new AddMemberRequest(bob, "MEMBER"));
    tx =
        projectService.create(
            alice, new CreateProjectRequest(uniqueProjectKey("TX"), "합계 TX", "x"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 예상 없는 상위 아래 하위 둘(예상 240·기록 60, 예상 120·기록 180) → 예상 360·쓴 240·남은 180+0, 하위 2. */
  @Test
  void rollup_sums_self_and_children() throws Exception {
    int parent = create(tw, "상위", null, null, null);
    int c1 = create(tw, "하위1", subtaskType(tw), parent, null);
    int c2 = create(tw, "하위2", subtaskType(tw), parent, null);
    estimate(tw, c1, 240);
    log(tw, c1, 60);
    estimate(tw, c2, 120);
    log(tw, c2, 180);

    JsonNode rollup = detail(alice, tw, parent).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").asInt()).isEqualTo(360);
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(240);
    // 하위1 표시 남은 180, 하위2 max(120 − 180, 0) = 0.
    assertThat(rollup.get("remainingMinutes").asInt()).isEqualTo(180);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(2);
  }

  /** 상위 자신의 예상 60·기록 30 도 더한다 → 예상 420·쓴 270·남은 30+180+0. */
  @Test
  void rollup_includes_self() throws Exception {
    int parent = create(tw, "상위", null, null, null);
    int c1 = create(tw, "하위1", subtaskType(tw), parent, null);
    int c2 = create(tw, "하위2", subtaskType(tw), parent, null);
    estimate(tw, parent, 60);
    log(tw, parent, 30);
    estimate(tw, c1, 240);
    log(tw, c1, 60);
    estimate(tw, c2, 120);
    log(tw, c2, 180);

    JsonNode rollup = detail(alice, tw, parent).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").asInt()).isEqualTo(420);
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(270);
    assertThat(rollup.get("remainingMinutes").asInt()).isEqualTo(210);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(2);
  }

  /**
   * 완료·취소 하위는 남은 일이 없다 — 예상·쓴은 그대로 더하되 남은은 0 으로 센다. 하위1(예상 240·기록 60 → 표시 남은 180)을 완료, 하위2(예상
   * 120·기록 0 → 120)를 취소하면 남은 합은 0, 열린 하위3(예상 60 → 60)만 남는다.
   */
  @Test
  void closed_children_count_zero_remaining() throws Exception {
    int parent = create(tw, "상위", null, null, null);
    int c1 = create(tw, "하위1", subtaskType(tw), parent, null);
    int c2 = create(tw, "하위2", subtaskType(tw), parent, null);
    int c3 = create(tw, "하위3", subtaskType(tw), parent, null);
    estimate(tw, c1, 240);
    log(tw, c1, 60);
    estimate(tw, c2, 120);
    estimate(tw, c3, 60);
    issueService.updateStatus(alice, tw.key(), c1, IssueStatuses.DONE);
    issueService.updateStatus(alice, tw.key(), c2, IssueStatuses.CANCELED);

    JsonNode rollup = detail(alice, tw, parent).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").asInt()).isEqualTo(420);
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(60);
    assertThat(rollup.get("remainingMinutes").asInt()).isEqualTo(60);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(3);

    // 상위 자신(예상 30)도 끝나면 같은 규칙 — 자신의 남은도 0 으로 센다.
    estimate(tw, parent, 30);
    assertThat(detail(alice, tw, parent).get("timeRollup").get("remainingMinutes").asInt())
        .isEqualTo(90);
    issueService.updateStatus(alice, tw.key(), parent, IssueStatuses.DONE);
    assertThat(detail(alice, tw, parent).get("timeRollup").get("remainingMinutes").asInt())
        .isEqualTo(60);
  }

  /** 에픽도 같은 규칙 — 끝난(완료) 하위도 합계에 든다. 하위 자신의 합계 칸은 하위가 없으니 null. */
  @Test
  void epic_children_rollup() throws Exception {
    int epic = create(tw, "에픽", epicType(tw), null, null);
    int c1 = create(tw, "하위1", null, epic, null);
    int c2 = create(tw, "하위2", null, epic, null);
    estimate(tw, c1, 240);
    log(tw, c1, 60);
    estimate(tw, c2, 120);
    log(tw, c2, 180);
    issueService.updateStatus(alice, tw.key(), c2, IssueStatuses.DONE);

    JsonNode rollup = detail(alice, tw, epic).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").asInt()).isEqualTo(360);
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(240);
    assertThat(rollup.get("remainingMinutes").asInt()).isEqualTo(180);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(2);
    assertThat(detail(alice, tw, c1).get("timeRollup").isNull()).isTrue();
  }

  /** 하위가 없으면 합계 없음(null) — 자신의 값이 있어도 「시간」 절 본 값과 같으므로 싣지 않는다. */
  @Test
  void no_children_rollup_null() throws Exception {
    int lone = create(tw, "혼자", null, null, null);
    estimate(tw, lone, 60);
    log(tw, lone, 30);

    JsonNode body = detail(alice, tw, lone);
    assertThat(body.has("timeRollup")).isTrue();
    assertThat(body.get("timeRollup").isNull()).isTrue();
  }

  /**
   * 조회자가 못 읽는 다른 프로젝트 하위의 값은 합계에 새지 않고 childCount 에도 안 센다. 읽을 수 있는 하위가 하나도 없으면 null. 다 읽는 소유자는 전부
   * 더한다.
   */
  @Test
  void unreadable_other_project_child_excluded() throws Exception {
    int epic = create(tw, "에픽", epicType(tw), null, null);
    int mine = create(tw, "TW 하위", null, epic, null);
    int hidden = create(tx, "TX 하위", null, null, tw.key() + "-" + epic);
    estimate(tw, mine, 60);
    estimate(tx, hidden, 600);
    log(tx, hidden, 100);

    JsonNode bobView = detail(bob, tw, epic).get("timeRollup");
    assertThat(bobView.get("estimateMinutes").asInt()).isEqualTo(60);
    assertThat(bobView.get("spentMinutes").asInt()).isZero();
    assertThat(bobView.get("remainingMinutes").asInt()).isEqualTo(60);
    assertThat(bobView.get("childCount").asInt()).isEqualTo(1);

    JsonNode aliceView = detail(alice, tw, epic).get("timeRollup");
    assertThat(aliceView.get("estimateMinutes").asInt()).isEqualTo(660);
    assertThat(aliceView.get("spentMinutes").asInt()).isEqualTo(100);
    assertThat(aliceView.get("remainingMinutes").asInt()).isEqualTo(560);
    assertThat(aliceView.get("childCount").asInt()).isEqualTo(2);

    // 못 읽는 하위만 있는 에픽 — bob 에게는 합계가 없다.
    int onlyHidden = create(tw, "에픽2", epicType(tw), null, null);
    int hidden2 = create(tx, "TX 하위2", null, null, tw.key() + "-" + onlyHidden);
    estimate(tx, hidden2, 120);
    assertThat(detail(bob, tw, onlyHidden).get("timeRollup").isNull()).isTrue();
    assertThat(detail(alice, tw, onlyHidden).get("timeRollup").get("childCount").asInt())
        .isEqualTo(1);
  }

  /** 하위·자신 모두 예상이 없으면 예상·남은은 null, 쓴 시간만 더한다. */
  @Test
  void children_without_estimate() throws Exception {
    int parent = create(tw, "상위", null, null, null);
    int c1 = create(tw, "하위1", subtaskType(tw), parent, null);
    create(tw, "하위2", subtaskType(tw), parent, null);
    log(tw, c1, 45);

    JsonNode rollup = detail(alice, tw, parent).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").isNull()).isTrue();
    assertThat(rollup.get("remainingMinutes").isNull()).isTrue();
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(45);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(2);
  }

  /** 하위 일부만 예상이 있으면 있는 것만 더한다(남은도 예상 있는 하위의 표시값만). */
  @Test
  void partial_estimates_sum_only_present() throws Exception {
    int parent = create(tw, "상위", null, null, null);
    int c1 = create(tw, "하위1", subtaskType(tw), parent, null);
    int c2 = create(tw, "하위2", subtaskType(tw), parent, null);
    estimate(tw, c1, 90);
    log(tw, c2, 30);

    JsonNode rollup = detail(alice, tw, parent).get("timeRollup");
    assertThat(rollup.get("estimateMinutes").asInt()).isEqualTo(90);
    assertThat(rollup.get("spentMinutes").asInt()).isEqualTo(30);
    assertThat(rollup.get("remainingMinutes").asInt()).isEqualTo(90);
    assertThat(rollup.get("childCount").asInt()).isEqualTo(2);
  }

  // ---- 도우미 ----

  private long user() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private Long subtaskType(ProjectResponse p) {
    return typeRepository.findByProjectAndName(p.id(), "SUBTASK").orElseThrow().id();
  }

  private Long epicType(ProjectResponse p) {
    return typeRepository.findByProjectAndName(p.id(), "EPIC").orElseThrow().id();
  }

  /** alice 가 이슈를 만든다 — 유형·같은 프로젝트 부모 번호·다른 프로젝트 부모 키만 고른다. */
  private int create(
      ProjectResponse p, String title, Long typeId, Integer parentNumber, String parentKey) {
    return issueService
        .create(
            alice,
            p.key(),
            new CreateIssueRequest(
                title,
                null,
                null,
                null,
                null,
                typeId,
                parentNumber,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                parentKey))
        .number();
  }

  private void estimate(ProjectResponse p, int number, int minutes) throws Exception {
    call(
            patch("/api/v1/projects/" + p.key() + "/issues/" + number)
                .content(om.writeValueAsString(Map.of("estimateMinutes", minutes))),
            alice)
        .andExpect(status().isOk());
  }

  private void log(ProjectResponse p, int number, int minutes) throws Exception {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("workDate", "2026-12-01");
    body.put("minutes", minutes);
    call(
            post("/api/v1/projects/" + p.key() + "/issues/" + number + "/worklogs")
                .content(om.writeValueAsString(body)),
            alice)
        .andExpect(status().isCreated());
  }

  private JsonNode detail(long caller, ProjectResponse p, int number) throws Exception {
    var r =
        call(get("/api/v1/projects/" + p.key() + "/issues/" + number), caller)
            .andExpect(status().isOk());
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
