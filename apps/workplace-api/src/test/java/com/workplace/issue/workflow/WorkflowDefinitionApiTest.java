package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_ASSIGNMENT;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectMemberGroupService;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.repository.UserRepository;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WP-1984 워크플로우 정의 REST 의 계약(경로·필드·상태·{@code errors.code})과 권한 경계. 요청은 시험 트랜잭션에 합류하고 끝나면 롤백된다 — 그래서
 * 실제 유일 위반·경합은 여기서 만들지 않고 {@code WorkflowPublishRaceTest} 가 커밋되는 트랜잭션으로 본다.
 */
@Transactional
class WorkflowDefinitionApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";
  private static final String HIDDEN_PROJECT = "프로젝트를 찾을 수 없거나 볼 수 없습니다";

  /** JSON 이스케이프 앞의 역슬래시 하나 — 자바 소스의 유니코드 이스케이프로 읽히지 않게 따로 둔다. */
  private static final String BS = "\\";

  private static final int MAX_BYTES = 256 * 1024;

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberGroupService memberGroupService;
  @Autowired WorkflowRepository repo;
  @Autowired WorkflowRunRepository runRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired UserRepository userRepository;

  private long ownerId;
  private long memberId;
  private String key;
  private long projectId;

  /** OWNER·일반 멤버가 있는 TEAM 프로젝트 하나(TEAM 이라야 못 봄·AI OWNER 를 시험할 수 있다). */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human("USER");
    memberId = human("USER");
    key = newKey();
    projectId = newProject(key, "TEAM");
    projectService.addMember(ownerId, key, new AddMemberRequest(memberId, "MEMBER"));
  }

  /** 스레드에 심은 테넌트 문맥을 지워 다음 시험으로 새지 않게 한다. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ───────────────────────── 만들기·읽기 ─────────────────────────

  @Test
  @DisplayName("만들기만 201 이고 Detail 을 돌려준다 — 이름은 요청 값(앞뒤 공백 제거)이지 YAML 의 name 이 아니다")
  void createReturns201() {
    String yaml = valid();
    Instant before = Instant.now().truncatedTo(ChronoUnit.MILLIS);
    Res res = send(createReq(projectId, "  요청한 이름  ", yaml), ownerId);

    assertThat(res.status()).isEqualTo(201);
    JsonNode d = res.body();
    assertThat(fields(d))
        .containsExactlyInAnyOrder(
            "id",
            "projectId",
            "name",
            "enabled",
            "activeVersion",
            "draftYaml",
            "draftUpdatedAt",
            "draftProblems",
            "assignments");
    assertThat(d.get("projectId").asLong()).isEqualTo(projectId);
    assertThat(d.get("name").asString()).isEqualTo("요청한 이름");
    assertThat(d.get("enabled").asBoolean()).isFalse();
    assertThat(d.get("activeVersion").isNull()).isTrue();
    assertThat(d.get("draftYaml").asString()).isEqualTo(yaml);
    assertThat(d.get("draftProblems").isArray()).isTrue();
    // 만든 직후에는 담당 지정이 아직 없다(지정은 만든 정의에 따로 정한다, WP-2230) — 지정 전이라 게시를 막는 오류(초안 저장은 막지 않음) 하나뿐이다.
    assertThat(codes(d.get("draftProblems"))).containsExactly("ASSIGNMENT_MISSING");
    assertThat(problem(d.get("draftProblems"), "ASSIGNMENT_MISSING").get("severity").asString())
        .isEqualTo("ERROR");
    Instant at = Instant.parse(d.get("draftUpdatedAt").asString());
    assertThat(at).isAfterOrEqualTo(before);
    assertThat(at.getNano() % 1_000_000).as("밀리초 단위").isZero();

    long id = d.get("id").asLong();
    // 만든 뒤 지정을 정하면(시험용 다리가 members 를 옮김) 조회의 문제 목록에서 지정 없음이 사라진다. 그 밖의 칸은 만들기 응답과 같다.
    JsonNode got = ok(get(path(id)), ownerId);
    assertThat(codes(got.get("draftProblems"))).isEmpty();
    ObjectNode gotRest = ((ObjectNode) got).deepCopy();
    gotRest.remove("draftProblems");
    gotRest.remove("assignments");
    ObjectNode madeRest = ((ObjectNode) d).deepCopy();
    madeRest.remove("draftProblems");
    madeRest.remove("assignments");
    assertThat(gotRest).isEqualTo(madeRest);
    assertThat(
            dsl.select(WORKFLOW.DRAFT_UPDATED_BY)
                .from(WORKFLOW)
                .where(WORKFLOW.ID.eq(id))
                .fetchSingle()
                .value1())
        .isEqualTo(ownerId);
  }

  @Test
  @DisplayName("목록은 요약만, 이름순이고 draftChanged 는 활성 버전의 원문을 따른다")
  void draftChanged_followsActiveVersion() {
    String first = valid();
    String second = first + "# 고침\n";
    long id = create("b 흐름", first);
    long other = create("A 흐름", first);

    JsonNode list = ok(get(listPath(projectId)), memberId);
    assertThat(list).hasSize(2);
    assertThat(list.get(0).get("id").asLong()).isEqualTo(other);
    JsonNode row = list.get(1);
    assertThat(fields(row))
        .containsExactlyInAnyOrder(
            "id",
            "name",
            "enabled",
            "activeVersionNo",
            "draftChanged",
            "manualStart",
            "assignedStart");
    assertThat(row.get("name").asString()).isEqualTo("b 흐름");
    assertThat(row.get("enabled").asBoolean()).isFalse();
    assertThat(row.get("activeVersionNo").isNull()).isTrue();
    assertThat(row.get("draftChanged").asBoolean()).as("활성 없음").isTrue();

    assertSummary(id, publish(id), false);
    save(id, second);
    assertSummary(id, 1, true);
    save(id, first);
    assertSummary(id, 1, false);
    save(id, second);
    assertSummary(id, publish(id), false);
    ok(post(path(id) + "/versions/1/restore-draft"), ownerId);
    assertSummary(id, 2, true);
  }

  @Test
  @DisplayName("버전 목록은 새 번호가 먼저인 요약이고, 게시자가 없어졌으면 createdBy 는 null")
  void versions_summaryNewestFirst() {
    long id = create("흐름", valid());
    publish(id);
    publish(id);
    dsl.update(WORKFLOW_VERSION)
        .setNull(WORKFLOW_VERSION.CREATED_BY)
        .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(id).and(WORKFLOW_VERSION.VERSION_NO.eq(1)))
        .execute();

    publish(id);
    clearInvocations(userRepository);

    JsonNode list = ok(get(path(id) + "/versions"), memberId);

    verify(userRepository, times(1)).findAssigneeInfos(any(), eq(1L));
    assertThat(list).hasSize(3);
    JsonNode newest = list.get(0);
    assertThat(fields(newest))
        .containsExactlyInAnyOrder("versionNo", "createdAt", "createdBy", "activeRuns");
    assertThat(newest.get("versionNo").asInt()).isEqualTo(3);
    assertThat(newest.get("activeRuns").isNumber()).isTrue();
    assertThat(newest.get("activeRuns").asInt()).isZero();
    assertThat(Instant.parse(newest.get("createdAt").asString())).isNotNull();
    assertActor(newest.get("createdBy"), ownerId);
    assertThat(list.get(1).get("versionNo").asInt()).isEqualTo(2);
    assertThat(list.get(2).get("versionNo").asInt()).isEqualTo(1);
    assertThat(list.get(2).get("createdBy").isNull()).isTrue();

    JsonNode active = ok(get(path(id)), memberId).get("activeVersion");
    assertThat(fields(active)).containsExactlyInAnyOrder("no", "createdAt", "createdBy");
    assertThat(active.get("no").asInt()).isEqualTo(3);
    assertActor(active.get("createdBy"), ownerId);

    // 활성 버전의 게시자가 없어진 경우도 null 로 남는다.
    dsl.update(WORKFLOW_VERSION)
        .setNull(WORKFLOW_VERSION.CREATED_BY)
        .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(id))
        .execute();
    assertThat(ok(get(path(id)), memberId).get("activeVersion").get("createdBy").isNull()).isTrue();
  }

  @Test
  @DisplayName("버전 상세의 model 은 저장한 JSON 글 그대로(문자열이 아니라 객체, nodes 는 key 든 배열)")
  void versionDetail_modelIsStoredJson() {
    String yaml = valid();
    long id = create("흐름", yaml);
    publish(id);

    Res res = send(get(path(id) + "/versions/1"), memberId);

    assertThat(res.status()).isEqualTo(200);
    JsonNode v = res.body();
    assertThat(fields(v)).containsExactlyInAnyOrder("versionNo", "sourceYaml", "model");
    assertThat(v.get("versionNo").asInt()).isEqualTo(1);
    assertThat(v.get("sourceYaml").asString()).isEqualTo(yaml);
    assertThat(v.get("model").isObject()).isTrue();
    JsonNode nodes = v.get("model").get("nodes");
    assertThat(nodes.isArray()).isTrue();
    List<String> keys = new ArrayList<>();
    nodes.forEach(n -> keys.add(n.get("key").asString()));
    assertThat(keys).containsExactly("start", "work", "end");
    // 다시 읽고 쓰면 JSONB 글의 띄어쓰기가 사라진다 — DB 글이 본문에 그대로 들어 있어야 한다.
    String stored =
        dsl.select(WORKFLOW_VERSION.MODEL)
            .from(WORKFLOW_VERSION)
            .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(id))
            .fetchSingle()
            .value1()
            .data();
    assertThat(res.text()).contains(stored);
  }

  // ───────────────────────── 초안 ─────────────────────────

  @Test
  @DisplayName("초안은 오류가 있어도 원문 그대로 저장하고 문제를 함께 돌려준다")
  void draftSave_keepsYamlEvenWithErrors() {
    long id = create("흐름", valid());
    String yaml = broken();

    JsonNode saved = ok(putDraft(id, yaml, null), ownerId);

    assertThat(fields(saved)).containsExactlyInAnyOrder("draftUpdatedAt", "problems");
    assertBrokenLink(saved.get("problems"));
    JsonNode d = ok(get(path(id)), ownerId);
    assertThat(d.get("draftYaml").asString()).isEqualTo(yaml);
    assertThat(d.get("draftUpdatedAt")).isEqualTo(saved.get("draftUpdatedAt"));
    assertThat(d.get("draftProblems")).isEqualTo(saved.get("problems"));

    // 만들기도 같다.
    JsonNode made = expect(createReq(projectId, "오류 초안", yaml), ownerId, 201);
    assertThat(made.get("draftYaml").asString()).isEqualTo(yaml);
    assertBrokenLink(made.get("draftProblems"));
  }

  @Test
  @DisplayName("초안 시각이 다르면 저장·게시 모두 409 이고 아무것도 바뀌지 않는다")
  void draftConflict_409() {
    String first = valid();
    long id = create("흐름", first);
    String stale = time(id);
    String second = first + "# 먼저 저장\n";
    save(id, second);

    JsonNode onSave = expect(putDraft(id, first + "# 늦은 저장\n", stale), ownerId, 409);
    assertCode(onSave, "WORKFLOW_DRAFT_CONFLICT");
    assertThat(ok(get(path(id)), ownerId).get("draftYaml").asString()).isEqualTo(second);

    assertCode(expect(publishReq(id, stale), ownerId, 409), "WORKFLOW_DRAFT_CONFLICT");
    assertThat(versionCount(id)).isZero();

    // 충돌 검사가 내용 검증보다 먼저다 — 남의 초안을 검증한 422 를 주지 않는다.
    save(id, broken());
    assertCode(expect(publishReq(id, stale), ownerId, 409), "WORKFLOW_DRAFT_CONFLICT");
  }

  @Test
  @DisplayName("expectedDraftUpdatedAt 이 없거나 null 이면 검사를 건너뛴다(게시는 본문이 없어도 된다)")
  void nullExpected_skipsCheck() {
    String yaml = valid();
    long id = create("흐름", yaml);

    expect(put(path(id) + "/draft").content(body("yaml", yaml + "# 1\n")), ownerId, 200);
    expect(putDraft(id, yaml + "# 2\n", null), ownerId, 200);
    assertThat(expect(publishReq(id, null), ownerId, 200).get("versionNo").asInt()).isEqualTo(1);
    assertThat(expect(post(path(id) + "/publish").content("{}"), ownerId, 200).get("versionNo"))
        .hasToString("2");
    // 본문도 Content-Type 도 없는 요청.
    Res bare = sendRaw(post(path(id) + "/publish"), ownerId);
    assertThat(bare.status()).isEqualTo(200);
    assertThat(bare.body().get("versionNo").asInt()).isEqualTo(3);
  }

  @Test
  @DisplayName("초안 시각은 늘 앞으로 가는 밀리초이고, 돌려받은 값을 되보내면 거짓 충돌이 없다")
  void draftUpdatedAt_roundTripsWithoutFalseConflict() {
    String yaml = valid();
    JsonNode made = expect(createReq(projectId, "흐름", yaml), ownerId, 201);
    long id = made.get("id").asLong();
    String t0 = made.get("draftUpdatedAt").asString();

    // 같은 글이어도 저장하면 시각이 바뀐다.
    String t1 = ok(putDraft(id, yaml, t0), ownerId).get("draftUpdatedAt").asString();
    assertThat(Instant.parse(t1)).isAfter(Instant.parse(t0));
    assertThat(time(id)).isEqualTo(t1);
    String t2 = ok(putDraft(id, yaml, t1), ownerId).get("draftUpdatedAt").asString();
    assertThat(Instant.parse(t2)).isAfter(Instant.parse(t1));
    ok(publishReq(id, t2), ownerId);
    assertThat(time(id)).as("게시는 초안 시각을 바꾸지 않는다").isEqualTo(t2);

    // 시계가 뒤처졌고 DB 값에 마이크로초가 있어도: 밀리초로 비교하고, 이전(밀리초로 자름) + 1ms 로 저장한다.
    Instant ahead = Instant.now().truncatedTo(ChronoUnit.SECONDS).plus(1, ChronoUnit.HOURS);
    Instant micros = ahead.plusNanos(123_456_000);
    dsl.update(WORKFLOW)
        .set(WORKFLOW.DRAFT_UPDATED_AT, OffsetDateTime.ofInstant(micros, ZoneOffset.UTC))
        .where(WORKFLOW.ID.eq(id))
        .execute();
    String millisOnly = ahead.plusMillis(123).toString();
    ok(publishReq(id, millisOnly), ownerId);
    JsonNode saved = ok(putDraft(id, yaml, millisOnly), ownerId);
    assertThat(Instant.parse(saved.get("draftUpdatedAt").asString()))
        .isEqualTo(ahead.plusMillis(124));
    assertThat(time(id)).isEqualTo(saved.get("draftUpdatedAt").asString());
  }

  @Test
  @DisplayName("지원 범위 밖의 expectedDraftUpdatedAt 은 400")
  void expectedOutOfRange_400() {
    long id = create("흐름", valid());
    String old = "0001-01-01T00:00:00Z";

    assertThat(expect(putDraft(id, valid(), old), ownerId, 400).get("errors").propertyNames())
        .containsExactly("expectedDraftUpdatedAt");
    assertThat(expect(publishReq(id, old), ownerId, 400).get("errors").propertyNames())
        .containsExactly("expectedDraftUpdatedAt");
  }

  // ───────────────────────── 검증·게시 ─────────────────────────

  @Test
  @DisplayName("ERROR 가 있으면 게시 422 — 경고까지 줄과 함께 돌려주고 버전을 만들지 않는다")
  void publish_rejectedWhenErrors_422() {
    long id = create("흐름", broken());

    Res res = send(publishReq(id, null), ownerId);

    assertThat(res.status()).isEqualTo(422);
    JsonNode b = res.body();
    assertThat(fields(b))
        .containsExactlyInAnyOrder(
            "status", "error", "message", "errors", "timestamp", "path", "problems");
    assertThat(b.get("status").asInt()).isEqualTo(422);
    assertThat(b.get("error").asString()).isNotBlank();
    assertThat(b.get("path").asString()).isEqualTo(path(id) + "/publish");
    assertCode(b, "WORKFLOW_INVALID");
    assertBrokenLink(b.get("problems"));
    JsonNode warning = problem(b.get("problems"), "CAPABILITY_UNKNOWN");
    assertThat(warning.get("severity").asString()).isEqualTo("WARNING");
    assertThat(warning.get("line").asInt()).isEqualTo(7);
    assertThat(versionCount(id)).isZero();
    assertThat(ok(get(path(id)), ownerId).get("activeVersion").isNull()).isTrue();
  }

  @Test
  @DisplayName("이미 게시된 뒤 활성 버전 없음(0)을 봤다며 게시하면 409 WORKFLOW_PUBLISH_CONFLICT, 버전은 늘지 않는다")
  void publish_staleActiveVersionNo_conflict() {
    long id = create("흐름", task(username(ownerId), "gpu", "end"));
    ok(publishReq(id, null), ownerId);

    assertCode(expect(publishReqAt(id, 0), ownerId, 409), "WORKFLOW_PUBLISH_CONFLICT");
    assertThat(versionCount(id)).isEqualTo(1);
  }

  @Test
  @DisplayName("본 활성 버전 번호가 지금과 같으면 다시 게시되어 번호가 는다")
  void publish_matchingActiveVersionNo_ok() {
    long id = create("흐름", task(username(ownerId), "gpu", "end"));
    ok(publishReq(id, null), ownerId);

    assertThat(expect(publishReqAt(id, 1), ownerId, 200).get("versionNo").asInt()).isEqualTo(2);
  }

  @Test
  @DisplayName("첫 게시에 활성 버전 없음(0)을 보냈으면 통과해 번호 1")
  void publish_firstPublish_zeroExpected_ok() {
    long id = create("흐름", task(username(ownerId), "gpu", "end"));

    assertThat(expect(publishReqAt(id, 0), ownerId, 200).get("versionNo").asInt()).isEqualTo(1);
  }

  @Test
  @DisplayName("경고는 게시를 막지 않고, 같은 내용을 다시 게시해도 번호가 1 → 2 로 는다")
  void publish_allowedWithWarnings_versionIncrements() {
    long id = create("흐름", task(username(ownerId), "gpu", "end"));
    JsonNode problems = ok(get(path(id)), ownerId).get("draftProblems");
    assertThat(codes(problems)).contains("CAPABILITY_UNKNOWN");
    problems.forEach(p -> assertThat(p.get("severity").asString()).isEqualTo("WARNING"));

    JsonNode first = ok(publishReq(id, null), ownerId);
    JsonNode second = ok(publishReq(id, null), ownerId);

    assertThat(fields(first)).containsExactlyInAnyOrder("versionNo", "runningRunsOnOlderVersions");
    assertThat(first.get("versionNo").asInt()).isEqualTo(1);
    assertThat(first.get("runningRunsOnOlderVersions").isNumber()).isTrue();
    assertThat(first.get("runningRunsOnOlderVersions").asInt()).isZero();
    assertThat(second.get("versionNo").asInt()).isEqualTo(2);
    assertThat(ok(get(path(id)), ownerId).get("activeVersion").get("no").asInt()).isEqualTo(2);
  }

  @Test
  @DisplayName("게시 응답의 runningRunsOnOlderVersions 는 새 버전 밖 버전의 활성 실행만 센다(끝난 실행 제외)")
  void publish_countsRunsOnOlderVersions() {
    long id = create("흐름", valid());
    publish(id);
    long v1 = versionId(id, 1);
    // v1: RUNNING·WAITING·SUSPENDED 각 하나(활성), COMPLETED·CANCELED 각 하나(끝남)
    seedRuns(v1, "RUNNING", "WAITING", "SUSPENDED", "COMPLETED", "CANCELED");

    JsonNode second = ok(publishReq(id, null), ownerId);
    assertThat(second.get("versionNo").asInt()).isEqualTo(2);
    assertThat(second.get("runningRunsOnOlderVersions").asInt()).isEqualTo(3);

    // v2 의 활성 실행은 v3 게시에서 옛 버전으로 센다 — 게시한 버전 자신의 것은 세지 않는다.
    seedRuns(versionId(id, 2), "RUNNING", "COMPLETED");
    JsonNode third = ok(publishReq(id, null), ownerId);
    assertThat(third.get("runningRunsOnOlderVersions").asInt()).isEqualTo(4);
  }

  @Test
  @DisplayName("버전 목록의 activeRuns 는 그 버전의 활성 실행 수 — 끝난 실행은 세지 않는다")
  void versions_countActiveRuns() {
    long id = create("흐름", valid());
    publish(id);
    publish(id);
    publish(id);
    seedRuns(versionId(id, 1), "RUNNING", "CANCELED", "COMPLETED");
    seedRuns(versionId(id, 2), "COMPLETED", "CANCELED");
    seedRuns(versionId(id, 3), "WAITING", "SUSPENDED");

    JsonNode list = ok(get(path(id) + "/versions"), memberId);

    assertThat(list.get(0).get("versionNo").asInt()).isEqualTo(3);
    assertThat(list.get(0).get("activeRuns").asInt()).isEqualTo(2);
    assertThat(list.get(1).get("activeRuns").asInt()).isZero();
    assertThat(list.get(2).get("activeRuns").asInt()).isEqualTo(1);
  }

  @Test
  @DisplayName("버전 목록의 activeRuns 는 삭제된 이슈의 실행을 세지 않는다 — 실행 목록·노드 배지와 같은 기준")
  void versions_activeRunsExcludeDeletedIssues() {
    long id = create("흐름", valid());
    publish(id);
    publish(id);
    List<Long> v1Issues = seedRuns(versionId(id, 1), "RUNNING", "WAITING");
    List<Long> v2Issues = seedRuns(versionId(id, 2), "RUNNING");
    softDeleteIssue(v1Issues.get(0));
    softDeleteIssue(v2Issues.get(0));

    JsonNode list = ok(get(path(id) + "/versions"), memberId);
    assertThat(list.get(0).get("versionNo").asInt()).isEqualTo(2);
    assertThat(list.get(0).get("activeRuns").asInt()).isZero();
    assertThat(list.get(1).get("activeRuns").asInt()).isEqualTo(1);
  }

  @Test
  @DisplayName("게시 응답의 runningRunsOnOlderVersions 는 삭제된 이슈의 실행을 세지 않는다")
  void publish_olderRunsExcludeDeletedIssues() {
    long id = create("흐름", valid());
    publish(id);
    List<Long> issues = seedRuns(versionId(id, 1), "RUNNING", "WAITING", "SUSPENDED");
    softDeleteIssue(issues.get(0));

    JsonNode second = ok(publishReq(id, null), ownerId);
    assertThat(second.get("runningRunsOnOlderVersions").asInt()).isEqualTo(2);
  }

  @Test
  @DisplayName("저장하지 않고 검증만 할 수 있다")
  void validate_returnsProblemsWithoutSaving() {
    JsonNode clean = ok(validateReq(projectId, valid()), memberId);
    assertThat(fields(clean)).containsExactly("problems");
    assertThat(codes(clean.get("problems"))).isEmpty();

    assertBrokenLink(ok(validateReq(projectId, broken()), memberId).get("problems"));
    assertThat(workflowCount(projectId)).isZero();
  }

  @Test
  @DisplayName("비정상 YAML 은 저장·검증 200, 게시 422 이고 어디서도 500 이 아니다")
  void abnormalYaml_not500() {
    String deep = "a: " + "[".repeat(60) + "]".repeat(60) + "\n";
    // YAML 이스케이프로 적은 깨진 문자는 저장할 수 있는 글이고, 문구에 되비쳐도 응답을 쓸 수 있어야 한다.
    String escaped = "\"x" + BS + "uD800\": 1\n\"x" + BS + "uD800\": 2\n";
    Map<String, List<String>> cases = new LinkedHashMap<>();
    cases.put("빈 문서", List.of("", "YAML_EMPTY"));
    cases.put("중복 키", List.of("schema: a\nschema: b\n", "YAML_DUPLICATE_KEY"));
    cases.put("별칭", List.of("a: &x 1\nb: *x\n", "YAML_ALIAS"));
    cases.put("깊이", List.of(deep, "YAML_TOO_DEEP"));
    cases.put("스칼라 최상위", List.of("hello\n", "SCHEMA_TYPE"));
    cases.put("깨진 문자 이스케이프", List.of(escaped, "YAML_INVALID_TEXT"));

    cases.forEach(
        (label, c) -> {
          String yaml = c.get(0);
          String code = c.get(1);
          JsonNode made = expect(createReq(projectId, label, yaml), ownerId, 201);
          long id = made.get("id").asLong();
          assertThat(codes(made.get("draftProblems"))).as(label).contains(code);
          assertThat(codes(ok(putDraft(id, yaml, null), ownerId).get("problems")))
              .as(label)
              .contains(code);
          assertThat(codes(ok(validateReq(projectId, yaml), ownerId).get("problems")))
              .as(label)
              .contains(code);
          assertThat(codes(ok(get(path(id)), ownerId).get("draftProblems")))
              .as(label)
              .contains(code);
          JsonNode rejected = expect(publishReq(id, null), ownerId, 422);
          assertCode(rejected, "WORKFLOW_INVALID");
          assertThat(codes(rejected.get("problems"))).as(label).contains(code);
          assertThat(versionCount(id)).as(label).isZero();
        });
  }

  @Test
  @DisplayName("지정된 구성원이 빠지면 초안에 ASSIGNMENT_NO_ACTIVE 경고가 뜨지만 게시된 버전은 그대로다(WP-2230)")
  void memberLeaves_draftErrors_versionUnchanged() {
    // 옛 시험은 YAML members 의 ROLE_MEMBER_NOT_IN_PROJECT(ERROR)를 봤다. 이제 사람은 지정표에 있어, 지정된 사람이 모두 나가면 그
    // 역할은
    // 막힌다는 경고(WARNING)다 — 게시를 막지 않는다.
    String yaml = humanTask(username(memberId));
    long id = create("흐름", yaml);
    publish(id);
    JsonNode version = ok(get(path(id) + "/versions/1"), ownerId);
    JsonNode active = ok(get(path(id)), ownerId).get("activeVersion");

    projectService.removeMember(ownerId, key, memberId);
    TenantContext.set(1L);

    String code = "ASSIGNMENT_NO_ACTIVE";
    JsonNode d = ok(get(path(id)), ownerId);
    assertThat(codes(d.get("draftProblems"))).containsExactly(code);
    assertThat(problem(d.get("draftProblems"), code).get("severity").asString())
        .isEqualTo("WARNING");
    assertThat(d.get("activeVersion")).isEqualTo(active);
    assertThat(codes(ok(validateReq(projectId, yaml, id), ownerId).get("problems")))
        .containsExactly(code);
    assertThat(codes(ok(validateReq(projectId, yaml), ownerId).get("problems")))
        .as("워크플로우 id 없는 자유 YAML 은 지정 검사를 하지 않는다")
        .isEmpty();
    assertThat(codes(ok(putDraft(id, yaml, null), ownerId).get("problems"))).containsExactly(code);
    assertThat(versionCount(id)).isEqualTo(1);
    assertThat(ok(get(path(id) + "/versions/1"), ownerId)).isEqualTo(version);
  }

  @Test
  @DisplayName("워크스페이스에서 정지된 구성원은 활성 구성원이 아니다(지정은 있으나 활성 없음)")
  void suspendedMember_isNotProjectMember() {
    long id = create("흐름", humanTask(username(memberId)));
    assertThat(codes(ok(get(path(id)), ownerId).get("draftProblems"))).isEmpty();

    TestFixtures.suspendMember(dsl, memberId, 1L);

    assertThat(codes(ok(get(path(id)), ownerId).get("draftProblems")))
        .containsExactly("ASSIGNMENT_NO_ACTIVE");
  }

  @Test
  @DisplayName("조직도 부서로 들어온 사람도 구성원이다(지정된 사람이 부서로 들어오면 활성 후보)")
  void departmentMember_isProjectMember() {
    long person = human("USER");
    long id = create("흐름", humanTask(username(person)));
    assertThat(codes(ok(get(path(id)), ownerId).get("draftProblems")))
        .containsExactly("ASSIGNMENT_NO_ACTIVE");
    long group =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "부서-" + UUID.randomUUID().toString().substring(0, 8))
            .set(USER_GROUP.VISIBILITY, "SHARED")
            .returning(USER_GROUP.ID)
            .fetchSingle()
            .getId();
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, group)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, person)
        .execute();

    memberGroupService.add(ownerId, key, group, "MEMBER");

    assertThat(codes(ok(get(path(id)), ownerId).get("draftProblems"))).isEmpty();
  }

  // 「게시 모델에 정확한 username 이 남는다」·「대소문자만 다른 두 구성원(모호하면 422)」 두 시험은 지웠다 — 사람은 YAML members 가 아니라
  // 담당 지정표(사용자 id)에 있어 게시 모델이 username 을 담지 않고, 이름 해석(모호·겹침)도 없어졌다(WP-2230).

  @Test
  @DisplayName(
      "지정 없는 역할로 지정 없음 노드에 넘기는 정의는 게시가 422 ASSIGNMENT_MISSING 이다(빈 역할이 전체로 열리지 않게, WP-2230)")
  void publish_emptyAssignRoleTowardAnyone_422() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 빈 역할
        roles:
          owner: { members: ["%s"] }
          nobody: { name: 아무도 }
        nodes:
          start: { type: start }
          work: { type: human_task, role: owner, outcomes: { done: { to: anyone, assignTo: nobody, name: 완료 } } }
          anyone: { type: human_task, outcomes: { done: { to: end, name: 완료 } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: owner }, to: work }
        """
            .formatted(username(ownerId));
    long id = create("빈 역할", yaml);

    JsonNode rejected = expect(publishReq(id, null), ownerId, 422);

    assertThat(codes(rejected.get("problems"))).containsExactly("ASSIGNMENT_MISSING");
    assertThat(problem(rejected.get("problems"), "ASSIGNMENT_MISSING").get("message").asString())
        .contains("nobody");
    assertThat(versionCount(id)).isZero();
  }

  @Test
  @DisplayName(
      "members 를 쓴 YAML 은 MEMBERS_DEPRECATED 경고만 내고 읽지 않는다 — 지정이 없으면 게시 때 ASSIGNMENT_MISSING(ERROR)(WP-2230)")
  void membersDeprecated_warnsButIsIgnored() {
    String yaml = humanTask(username(memberId));
    JsonNode free = ok(validateReq(projectId, yaml), ownerId);
    JsonNode deprecated = problem(free.get("problems"), "MEMBERS_DEPRECATED");
    assertThat(deprecated.get("severity").asString()).isEqualTo("WARNING");
    assertThat(deprecated.get("message").asString())
        .isEqualTo("members 는 더 쓰지 않습니다 — 담당 지정으로 옮겨졌습니다");

    long id = create("흐름", yaml);
    // members 는 지정이 아니다 — 시험용 다리가 옮겨 둔 지정을 지우면 지정 없음이 게시를 막는다.
    dsl.deleteFrom(WORKFLOW_ASSIGNMENT).where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id)).execute();
    assertThat(
            problem(ok(get(path(id)), ownerId).get("draftProblems"), "ASSIGNMENT_MISSING")
                .get("severity")
                .asString())
        .as("조회도 게시 기준과 같다")
        .isEqualTo("ERROR");
    assertThat(
            problem(
                    ok(validateReq(projectId, yaml, id), ownerId).get("problems"),
                    "ASSIGNMENT_MISSING")
                .get("severity")
                .asString())
        .as("id 가 있는 검증은 게시 기준")
        .isEqualTo("ERROR");
    JsonNode rejected = expect(publishReq(id, null), ownerId, 422);
    assertThat(codes(rejected.get("problems"))).containsExactly("ASSIGNMENT_MISSING");
    assertThat(versionCount(id)).isZero();
  }

  @Test
  @DisplayName("담당 지정 없음은 검증·초안 저장·조회·게시 모두 ERROR 다 — 초안은 그래도 저장된다(WP-2572)")
  void assignmentMissing_isErrorEverywhere() {
    // 역할에 members 를 적지 않는다 — 적으면 시험용 다리가 초안 저장 때 지정표로 다시 옮겨 지정 없음이 사라진다.
    String yaml =
        """
        schema: genia/workflow@1
        name: 지정 없음
        roles:
          owner: { name: 주인 }
        nodes:
          start: { type: start }
          work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: owner }, to: work }
        """;
    long id = create("흐름", yaml);

    JsonNode validated =
        problem(
            ok(validateReq(projectId, yaml, id), ownerId).get("problems"), "ASSIGNMENT_MISSING");
    JsonNode saved = ok(putDraft(id, yaml, null), ownerId);
    assertThat(saved.has("draftUpdatedAt")).as("오류가 있어도 초안은 저장된다").isTrue();
    JsonNode savedProblem = problem(saved.get("problems"), "ASSIGNMENT_MISSING");
    JsonNode detail = ok(get(path(id)), ownerId);
    // 상세의 draftUpdatedAt 이 저장 응답과 같아야 실제로 저장된 것이다.
    assertThat(detail.get("draftUpdatedAt")).isEqualTo(saved.get("draftUpdatedAt"));
    JsonNode got = problem(detail.get("draftProblems"), "ASSIGNMENT_MISSING");
    JsonNode rejected = expect(publishReq(id, null), ownerId, 422);
    JsonNode published = problem(rejected.get("problems"), "ASSIGNMENT_MISSING");

    assertThat(validated.get("severity").asString()).isEqualTo("ERROR");
    assertThat(savedProblem.get("severity").asString()).isEqualTo("ERROR");
    assertThat(got.get("severity").asString()).isEqualTo("ERROR");
    String message = validated.get("message").asString();
    assertThat(savedProblem.get("message").asString()).isEqualTo(message);
    assertThat(got.get("message").asString()).isEqualTo(message);
    assertThat(published.get("message").asString()).isEqualTo(message);
  }

  @Test
  @DisplayName("사람의 agent_runtime 이 INTERNAL 이어도 내부 AI 로 보지 않는다(지정된 담당 후보로 판정)")
  void humanWithInternalRuntime_hasNoLocalRepoWarning() {
    assertThat(TestFixtures.runtimeOf(dsl, memberId)).isEqualTo("INTERNAL");
    long agent = agentOwner();
    assertThat(TestFixtures.runtimeOf(dsl, agent)).isEqualTo("INTERNAL");

    long human = create("사람", task(username(memberId), "local-repo", "end"));
    long ai = create("AI", task(username(agent), "local-repo", "end"));

    assertThat(codes(ok(get(path(human)), ownerId).get("draftProblems")))
        .doesNotContain("CAPABILITY_MISSING");
    assertThat(codes(ok(get(path(ai)), ownerId).get("draftProblems")))
        .as("내부 AI 는 경고")
        .contains("CAPABILITY_MISSING");

    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(agent)).execute();
    assertThat(codes(ok(get(path(ai)), ownerId).get("draftProblems")))
        .doesNotContain("CAPABILITY_MISSING");
  }

  // ───────────────────────── 되돌리기·켜기·이름 ─────────────────────────

  @Test
  @DisplayName("되돌리기는 그 버전 원문을 초안에 쓰기만 하고 게시하지 않는다")
  void restoreDraft_doesNotPublish() {
    String first = valid();
    String second = first + "# 둘째\n";
    long id = create("흐름", first);
    publish(id);
    save(id, second);
    publish(id);
    JsonNode before = ok(get(path(id)), ownerId);
    long admin = human("ADMIN");

    JsonNode after = ok(post(path(id) + "/versions/1/restore-draft"), admin);

    assertThat(after.get("draftYaml").asString()).isEqualTo(first);
    assertThat(after.get("activeVersion")).isEqualTo(before.get("activeVersion"));
    assertThat(after.get("activeVersion").get("no").asInt()).isEqualTo(2);
    assertThat(Instant.parse(after.get("draftUpdatedAt").asString()))
        .isAfter(Instant.parse(before.get("draftUpdatedAt").asString()));
    assertThat(versionCount(id)).isEqualTo(2);
    assertThat(
            dsl.select(WORKFLOW.DRAFT_UPDATED_BY)
                .from(WORKFLOW)
                .where(WORKFLOW.ID.eq(id))
                .fetchSingle()
                .value1())
        .as("되돌린 사람이 초안 저장자")
        .isEqualTo(admin);
    assertThat(ok(get(path(id)), ownerId)).isEqualTo(after);
  }

  @Test
  @DisplayName("본 뒤 남이 저장한 초안은 되돌리기로 덮이지 않는다(409, 초안·시각·활성 그대로)")
  void restoreDraft_staleExpected_409() {
    String first = valid();
    long id = create("흐름", first);
    publish(id);
    String stale = time(id);
    ok(putDraft(id, first + "# 남이 저장\n", null), human("ADMIN"));
    JsonNode before = ok(get(path(id)), ownerId);

    assertCode(expect(restoreReq(id, 1, stale), ownerId, 409), "WORKFLOW_DRAFT_CONFLICT");
    // 충돌 검사가 내용(버전 찾기)보다 먼저다 — 없는 버전이어도 409.
    assertCode(expect(restoreReq(id, 9, stale), ownerId, 409), "WORKFLOW_DRAFT_CONFLICT");

    assertThat(ok(get(path(id)), ownerId)).isEqualTo(before);
  }

  @Test
  @DisplayName("본 초안 시각이 맞으면(밀리초 비교) 되돌린다")
  void restoreDraft_matchingExpected_200() {
    String first = valid();
    long id = create("흐름", first);
    publish(id);
    save(id, first + "# 고침\n");
    Instant ahead = Instant.now().truncatedTo(ChronoUnit.SECONDS).plus(1, ChronoUnit.HOURS);
    dsl.update(WORKFLOW)
        .set(
            WORKFLOW.DRAFT_UPDATED_AT,
            OffsetDateTime.ofInstant(ahead.plusNanos(123_456_000), ZoneOffset.UTC))
        .where(WORKFLOW.ID.eq(id))
        .execute();

    JsonNode after = ok(restoreReq(id, 1, ahead.plusMillis(123).toString()), ownerId);

    assertThat(after.get("draftYaml").asString()).isEqualTo(first);
    assertThat(Instant.parse(after.get("draftUpdatedAt").asString()))
        .isEqualTo(ahead.plusMillis(124));
    ok(restoreReq(id, 1, after.get("draftUpdatedAt").asString()), ownerId);
  }

  @Test
  @DisplayName("되돌리기는 본문이 없거나 expected 가 null 이면 검사를 건너뛴다")
  void restoreDraft_noExpected_200() {
    String first = valid();
    long id = create("흐름", first);
    publish(id);
    String route = path(id) + "/versions/1/restore-draft";

    save(id, first + "# 1\n");
    assertThat(ok(restoreReq(id, 1, null), ownerId).get("draftYaml").asString()).isEqualTo(first);
    save(id, first + "# 2\n");
    assertThat(ok(post(route).content("{}"), ownerId).get("draftYaml").asString()).isEqualTo(first);
    save(id, first + "# 3\n");
    // 본문도 Content-Type 도 없는 요청.
    Res bare = sendRaw(post(route), ownerId);
    assertThat(bare.status()).isEqualTo(200);
    assertThat(bare.body().get("draftYaml").asString()).isEqualTo(first);
  }

  @Test
  @DisplayName("되돌리기도 지원 범위 밖의 expectedDraftUpdatedAt 은 400")
  void restoreDraft_expectedOutOfRange_400() {
    long id = createPublished(projectId);

    assertFieldError(
        expect(restoreReq(id, 1, "0001-01-01T00:00:00Z"), ownerId, 400), "expectedDraftUpdatedAt");
  }

  @Test
  @DisplayName("버전 번호는 그 워크플로우 안에서만 찾는다")
  void otherWorkflowsVersion_404() {
    String mine = valid();
    long a = create("가", mine);
    publish(a);
    long b = create("나", mine + "# 나\n");
    publish(b);
    publish(b);

    JsonNode read = expect(get(path(a) + "/versions/2"), ownerId, 404);
    JsonNode restore = expect(post(path(a) + "/versions/2/restore-draft"), ownerId, 404);

    assertCode(read, "WORKFLOW_VERSION_NOT_FOUND");
    assertCode(restore, "WORKFLOW_VERSION_NOT_FOUND");
    assertThat(codes(read.get("problems"))).isEmpty();
    assertThat(ok(get(path(a)), ownerId).get("draftYaml").asString()).isEqualTo(mine);
    assertThat(ok(get(path(a) + "/versions/1"), ownerId).get("sourceYaml").asString())
        .isEqualTo(mine);
  }

  @Test
  @DisplayName("게시 전에는 켤 수 없고, 거절된 PATCH 는 이름도 바꾸지 않는다")
  void enableBeforePublish_409() {
    long id = create("원래 이름", valid());

    JsonNode b = expect(patchReq(id, "enabled", true, "name", "새 이름"), ownerId, 409);

    assertCode(b, "WORKFLOW_NOT_PUBLISHED");
    assertThat(codes(b.get("problems"))).isEmpty();
    JsonNode d = ok(get(path(id)), ownerId);
    assertThat(d.get("enabled").asBoolean()).isFalse();
    assertThat(d.get("name").asString()).isEqualTo("원래 이름");

    publish(id);
    JsonNode on = ok(patchReq(id, "enabled", true, "name", "새 이름"), ownerId);
    assertThat(on.get("enabled").asBoolean()).isTrue();
    assertThat(on.get("name").asString()).isEqualTo("새 이름");
    assertThat(repo.existsEnabledPublished(projectId)).isTrue();
  }

  @Test
  @DisplayName("끄기는 활성 버전이 있든 없든 언제나 된다")
  void disable_alwaysAllowed() {
    long id = create("흐름", valid());
    assertThat(ok(patchReq(id, "enabled", false), ownerId).get("enabled").asBoolean()).isFalse();

    publish(id);
    ok(patchReq(id, "enabled", true), ownerId);
    assertThat(ok(patchReq(id, "enabled", false), ownerId).get("enabled").asBoolean()).isFalse();

    // 켜진 채 활성 버전이 사라진 정의도 끌 수 있어야 한다.
    ok(patchReq(id, "enabled", true), ownerId);
    dsl.update(WORKFLOW).setNull(WORKFLOW.ACTIVE_VERSION_ID).where(WORKFLOW.ID.eq(id)).execute();
    assertThat(ok(patchReq(id, "enabled", false), ownerId).get("enabled").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("켜기는 켜진 다른 정의와 시작 역할 구성원이 겹치면 409 이고 이름도 쓰지 않는다")
  void enable_rejectsWhenStartRoleOverlapsEnabledWorkflow() {
    long a = create("가 흐름", valid());
    publish(a);
    ok(patchReq(a, "enabled", true), ownerId);
    long b = create("나 흐름", valid());
    publish(b);

    JsonNode body = expect(patchReq(b, "enabled", true, "name", "바꾼 이름"), ownerId, 409);

    assertCode(body, "WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(body.get("message").asString()).contains("가 흐름");
    JsonNode d = ok(get(path(b)), ownerId);
    assertThat(d.get("enabled").asBoolean()).isFalse();
    assertThat(d.get("name").asString()).isEqualTo("나 흐름");
  }

  @Test
  @DisplayName("시작 역할 구성원이 서로 다르면 둘 다 켤 수 있다")
  void enable_allowedWhenStartRolesDisjoint() {
    long a = create("가 흐름", valid());
    publish(a);
    ok(patchReq(a, "enabled", true), ownerId);
    long b = create("나 흐름", humanTask(username(memberId)));
    publish(b);

    assertThat(ok(patchReq(b, "enabled", true), ownerId).get("enabled").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("꺼진 정의는 겹쳐도 켜기를 막지 않는다")
  void enable_ignoresDisabledWorkflows() {
    long a = create("가 흐름", valid());
    publish(a);
    long b = create("나 흐름", valid());
    publish(b);

    assertThat(ok(patchReq(b, "enabled", true), ownerId).get("enabled").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("겹침 상태로 켜져 있어도 끄기는 언제나 된다")
  void disable_alwaysAllowedEvenWhenOverlapping() {
    long a = create("가 흐름", valid());
    publish(a);
    long b = create("나 흐름", valid());
    publish(b);
    // API 는 겹침을 막으므로 DB 로 겹친 채 켜진 상태를 만든다.
    repo.updateEnabled(a, true);
    repo.updateEnabled(b, true);

    assertThat(ok(patchReq(b, "enabled", false), ownerId).get("enabled").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("enable=true 로 게시하면 같은 요청에서 켜진다")
  void publish_withEnable_enablesInSameRequest() {
    long id = create("흐름", valid());

    ok(post(path(id) + "/publish").content(body("enable", true)), ownerId);

    assertThat(ok(get(path(id)), ownerId).get("enabled").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("이미 게시 버전이 있으면 enable=true 를 보내도 켜지 않는다 — 다른 관리자가 끈 채 둔 선택을 덮지 않는다")
  void publish_withEnable_ignoredAfterFirstPublish() {
    long id = create("흐름", valid());
    publish(id);

    ok(post(path(id) + "/publish").content(body("enable", true)), ownerId);

    assertThat(ok(get(path(id)), ownerId).get("enabled").asBoolean()).isFalse();
    assertThat(versionCount(id)).isEqualTo(2);
  }

  @Test
  @DisplayName("enable 이 없으면 게시해도 꺼진 채다")
  void publish_withoutEnable_keepsDisabled() {
    long id = create("흐름", valid());

    publish(id);

    assertThat(ok(get(path(id)), ownerId).get("enabled").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("enable=true 게시가 겹치면 409 이고 버전도 쌓지 않고 꺼진 채다")
  void publish_withEnable_overlap_rejectsWholePublish() {
    long a = create("가 흐름", valid());
    publish(a);
    ok(patchReq(a, "enabled", true), ownerId);
    long b = create("나 흐름", valid());

    JsonNode res = expect(post(path(b) + "/publish").content(body("enable", true)), ownerId, 409);

    assertCode(res, "WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(versionCount(b)).isZero();
    assertThat(ok(get(path(b)), ownerId).get("enabled").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("켜진 정의를 다른 켜진 정의와 겹치게 재게시하면 409 이고 활성 버전은 그대로다")
  void republish_enabledWorkflow_creatingOverlap_rejected() {
    long a = create("가 흐름", valid());
    publish(a);
    ok(patchReq(a, "enabled", true), ownerId);
    long b = create("나 흐름", humanTask(username(memberId)));
    publish(b);
    ok(patchReq(b, "enabled", true), ownerId);
    save(b, valid());

    JsonNode res = expect(publishReq(b, null), ownerId, 409);

    assertCode(res, "WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(versionCount(b)).isEqualTo(1);
    assertThat(ok(get(path(b)), ownerId).get("activeVersion").get("no").asInt()).isEqualTo(1);
  }

  @Test
  @DisplayName("PATCH 는 보낸 칸만 바꾸고, 빈 본문이면 그대로 Detail")
  void patch_changesOnlySentFields() {
    long id = create("흐름", valid());
    publish(id);
    ok(patchReq(id, "enabled", true), ownerId);
    JsonNode before = ok(get(path(id)), ownerId);

    assertThat(ok(patchReq(id), ownerId)).isEqualTo(before);
    assertThat(ok(patchReq(id, "enabled", null, "name", null), ownerId)).isEqualTo(before);

    JsonNode renamed = ok(patchReq(id, "name", "  다른 이름 "), ownerId);
    assertThat(renamed.get("name").asString()).isEqualTo("다른 이름");
    assertThat(renamed.get("enabled").asBoolean()).isTrue();
    assertThat(renamed.get("draftYaml")).isEqualTo(before.get("draftYaml"));
    assertThat(renamed.get("draftUpdatedAt")).isEqualTo(before.get("draftUpdatedAt"));
  }

  @Test
  @DisplayName("같은 프로젝트의 같은 이름(대소문자·앞뒤 공백 무시)은 만들기·PATCH 모두 400")
  void nameTaken_400() {
    long flow = create("Flow", valid());
    long other = create("Other", valid());

    JsonNode made = expect(createReq(projectId, " fLOW ", valid()), ownerId, 400);
    assertCode(made, "WORKFLOW_NAME_TAKEN");
    assertThat(codes(made.get("problems"))).isEmpty();
    assertCode(expect(patchReq(other, "name", "FLOW"), ownerId, 400), "WORKFLOW_NAME_TAKEN");
    assertThat(workflowCount(projectId)).isEqualTo(2);
    assertThat(ok(get(path(other)), ownerId).get("name").asString()).isEqualTo("Other");

    // 자기 이름의 대소문자 바꾸기와 다른 프로젝트의 같은 이름은 된다.
    assertThat(ok(patchReq(flow, "name", "FLOW"), ownerId).get("name").asString())
        .isEqualTo("FLOW");
    expect(createReq(newProject(newKey(), "TEAM"), "flow", valid()), ownerId, 201);
  }

  // ───────────────────────── 트리거(WP-2182) ─────────────────────────

  @Test
  @DisplayName("같은 이슈 생성 트리거(유형 버그)를 가진 두 정의는 함께 켤 수 없고 문구에 겹친 트리거가 보인다")
  void enable_overlappingIssueCreatedTriggers_409() {
    String yaml = valid() + "triggers:\n  - { on: issueCreated, type: 버그 }\n";
    long a = create("가 흐름", yaml);
    publish(a);
    ok(patchReq(a, "enabled", true), ownerId);
    long b = create("나 흐름", yaml);
    publish(b);

    JsonNode body = expect(patchReq(b, "enabled", true), ownerId, 409);

    assertCode(body, "WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(body.get("message").asString()).contains("가 흐름").contains("(이슈 생성 · 버그)");
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  @DisplayName("라벨 추가 흐름은 라벨로 나눌 수 있다 — 서로 다른 라벨 추가 트리거는 함께 켜고, 같은 라벨이면 겹침 409")
  void labelAdded_differentLabelFilters_canEnableTogether(boolean reverse) {
    label("Queue");
    label("Review");
    String queue = labelStart("Queue") + "triggers: [{ on: labelAdded, label: Queue }]\n";
    String review = labelStart("Review") + "triggers: [{ on: labelAdded, label: Review }]\n";
    long enabled = create("켜진 흐름", reverse ? review : queue);
    ok(post(path(enabled) + "/publish").content(body("enable", true)), ownerId);
    long other = create("다른 라벨 흐름", reverse ? queue : review);

    // WP-2186 리뷰 후속 — 두 라벨을 한꺼번에 붙인 드문 사건은 먼저 만든 정의 하나만 시작하므로 켜기를 막지 않는다.
    ok(post(path(other) + "/publish").content(body("enable", true)), ownerId);
    assertThat(ok(get(path(other)), ownerId).path("enabled").asBoolean()).isTrue();

    long same = create("같은 라벨 흐름", reverse ? review : queue);
    JsonNode blocked =
        expect(post(path(same) + "/publish").content(body("enable", true)), ownerId, 409);
    assertCode(blocked, "WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(versionCount(same)).isZero();
  }

  @Test
  @DisplayName("게시한 라벨의 이름만 바뀌면 경고만 내고 켜기·다시 게시는 옛 ID 로 계속 된다(WP-2186 리뷰 후속)")
  void startLabel_renamedPublishedLabel_warnsAndKeepsId() {
    long original = label("Queue");
    long id = create("라벨 흐름", labelStart("Queue"));
    publish(id);

    dsl.update(LABEL).set(LABEL.NAME, "Moved").where(LABEL.ID.eq(original)).execute();

    JsonNode problems = ok(get(path(id)), ownerId).path("draftProblems");
    assertThat(codes(problems)).containsExactly("START_ISSUE_LABEL_RENAMED");
    JsonNode renamedProblem = problem(problems, "START_ISSUE_LABEL_RENAMED");
    assertThat(renamedProblem.path("severity").asString()).isEqualTo("WARNING");
    assertThat(renamedProblem.path("message").asString())
        .isEqualTo(
            "시작 단계 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 시작은 계속 되지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.");
    assertThat(ok(patchReq(id, "enabled", true), ownerId).path("enabled").asBoolean()).isTrue();

    // YAML 을 고치지 않고 다시 게시해도 옛 ID 를 지킨다. 지금 이름으로 고치면 같은 ID 로 경고가 사라진다.
    assertThat(publish(id)).isEqualTo(2);
    assertThat(publishedLabelId(id, 2)).isEqualTo(original);
    assertThat(codes(ok(putDraft(id, labelStart("Moved"), null), ownerId).path("problems")))
        .isEmpty();
    assertThat(publish(id)).isEqualTo(3);
    assertThat(publishedLabelId(id, 3)).isEqualTo(original);
  }

  @Test
  @DisplayName("게시한 라벨이 이름만 바뀐 채 남아 있으면 다른 라벨이 옛 이름을 가져가도 옛 ID 를 유지한다(WP-2186 리뷰 후속)")
  void startLabel_renamedPublishedLabel_keepsIdEvenIfOldNameReused() {
    long original = label("Queue");
    long id = create("라벨 흐름", labelStart("Queue"));
    publish(id);

    dsl.update(LABEL).set(LABEL.NAME, "Moved").where(LABEL.ID.eq(original)).execute();
    label("Queue");

    assertThat(codes(ok(get(path(id)), ownerId).path("draftProblems")))
        .containsExactly("START_ISSUE_LABEL_RENAMED");
    assertThat(publish(id)).isEqualTo(2);
    assertThat(publishedLabelId(id, 2)).isEqualTo(original);
  }

  @Test
  @DisplayName("게시한 라벨이 사라지면 거절하고, 같은 이름으로 새로 만든 라벨에는 초안 저장·검사·게시로 다시 연결한다")
  void startLabel_stalePublishedReference_relinksToRecreatedLabel() {
    long original = label("Queue");
    String yaml = labelStart("Queue");
    long id = create("라벨 흐름", yaml);
    publish(id);

    dsl.deleteFrom(LABEL).where(LABEL.ID.eq(original)).execute();
    assertThat(codes(ok(get(path(id)), ownerId).path("draftProblems")))
        .contains("START_ISSUE_LABEL_UNKNOWN");
    JsonNode whenMissing = expect(patchReq(id, "enabled", true), ownerId, 422);
    assertThat(codes(whenMissing.path("problems"))).contains("START_ISSUE_LABEL_UNKNOWN");

    // 옛 ID 가 그 이름으로 더는 없으므로 같은 이름의 새 라벨로 다시 연결된다(WP-2186 리뷰) — 영영 막히지 않아야 한다.
    long recreated = label("Queue");
    String unchangedRef = labelStart("\"  qUeUe  \"");
    assertThat(codes(ok(putDraft(id, unchangedRef, null), ownerId).path("problems"))).isEmpty();
    assertThat(codes(ok(get(path(id)), ownerId).path("draftProblems"))).isEmpty();
    JsonNode validation =
        ok(
            post(API + "/workflows/validate")
                .content(body("projectId", projectId, "workflowId", id, "yaml", unchangedRef)),
            ownerId);
    assertThat(codes(validation.path("problems"))).isEmpty();
    // 켜기는 아직 옛 ID 를 가리키는 게시본을 보므로, 다시 게시하기 전까지는 거절한다.
    JsonNode beforeRepublish = expect(patchReq(id, "enabled", true), ownerId, 422);
    assertThat(codes(beforeRepublish.path("problems"))).contains("START_ISSUE_LABEL_UNKNOWN");
    // 켜기 거절 문구는 같은 이름의 라벨이 있으니 다시 게시하면 이어진다고 알린다(WP-2186 리뷰 후속).
    assertThat(beforeRepublish.path("problems").get(0).path("message").asString())
        .contains("다시 게시하면 그 라벨로 이어집니다");

    assertThat(publish(id)).isEqualTo(2);
    assertThat(publishedLabelId(id, 2)).isEqualTo(recreated);
    assertThat(ok(patchReq(id, "enabled", true), ownerId).path("enabled").asBoolean()).isTrue();
  }

  /** 게시본 모델에 저장된 첫 시작 조건의 라벨 ID — API 를 거치지 않고 읽는다. */
  private long publishedLabelId(long id, int versionNo) {
    String model =
        dsl.select(WORKFLOW_VERSION.MODEL)
            .from(WORKFLOW_VERSION)
            .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(id))
            .and(WORKFLOW_VERSION.VERSION_NO.eq(versionNo))
            .fetchSingle()
            .value1()
            .data();
    return om.readTree(model).path("start").get(0).path("issueLabelId").asLong();
  }

  @Test
  @DisplayName("공백을 무시하면 같은 이름인 라벨이 둘일 때 기존 연결은 유지하고 새 연결은 거절한다")
  void startLabel_ambiguousNormalizedName_keepsExistingIdentity() {
    label("Queue");
    String yaml = labelStart("Queue");
    long published = create("기존 연결", yaml);
    publish(published);
    label("\u2003Queue");

    assertThat(codes(ok(get(path(published)), ownerId).path("draftProblems"))).isEmpty();
    assertThat(ok(patchReq(published, "enabled", true), ownerId).path("enabled").asBoolean())
        .isTrue();
    JsonNode problems = ok(validateReq(projectId, yaml), ownerId).path("problems");
    assertThat(codes(problems)).contains("START_ISSUE_LABEL_UNKNOWN");
  }

  @Test
  @DisplayName("트리거 라벨 이름이 바뀌면 START_TRIGGER_LABEL_RENAMED 경고만 나오고 켜기는 막지 않는다(WP-2225)")
  void labelTrigger_renamedLabel_warnsAndStillEnables() {
    long original = label("Queue");
    long id = create("트리거 라벨", valid() + "triggers:\n  - { on: labelAdded, label: Queue }\n");
    publish(id);
    assertThat(ok(patchReq(id, "enabled", true), ownerId).path("enabled").asBoolean()).isTrue();

    dsl.update(LABEL).set(LABEL.NAME, "Moved").where(LABEL.ID.eq(original)).execute();

    JsonNode problems = ok(get(path(id)), ownerId).path("draftProblems");
    assertThat(codes(problems)).contains("START_TRIGGER_LABEL_RENAMED");
    assertThat(problems.get(0).path("severity").asString()).isEqualTo("WARNING");
    assertThat(ok(patchReq(id, "enabled", false), ownerId).path("enabled").asBoolean()).isFalse();
    assertThat(ok(patchReq(id, "enabled", true), ownerId).path("enabled").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("게시한 트리거 라벨이 지워지면 켜기를 거절하고, 같은 이름으로 새로 만든 뒤 다시 게시하면 켠다(WP-2225)")
  void labelTrigger_deletedLabel_enableRejected() {
    long original = label("Queue");
    long id = create("트리거 라벨", valid() + "triggers:\n  - { on: labelAdded, label: Queue }\n");
    publish(id);

    dsl.deleteFrom(LABEL).where(LABEL.ID.eq(original)).execute();
    label("Queue");

    JsonNode rejected = expect(patchReq(id, "enabled", true), ownerId, 422);
    assertThat(codes(rejected.path("problems"))).contains("START_TRIGGER_LABEL_UNKNOWN");

    assertThat(publish(id)).isEqualTo(2);
    assertThat(ok(patchReq(id, "enabled", true), ownerId).path("enabled").asBoolean()).isTrue();
  }

  /** 라벨 조건만으로 시작하는 정의. 이름에는 YAML 에 넣을 스칼라 원문을 넘긴다. */
  private String labelStart(String yamlLabel) {
    return valid().replace("assigneeRole: owner", "issueLabel: " + yamlLabel);
  }

  /** 프로젝트에 현재 등록된 라벨 하나를 준비한다. */
  private long label(String name) {
    return dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, projectId)
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "blue")
        .returningResult(LABEL.ID)
        .fetchSingle()
        .value1();
  }

  @Test
  @DisplayName("검증은 프로젝트에 없는 라벨·유형·상태 이름을 경고하고, 있는 이름(시스템 유형의 화면 이름 포함)은 지나간다")
  void validate_unknownLabel_warning() {
    String yaml =
        valid()
            + "triggers:\n"
            + "  - { on: labelAdded, label: 없는라벨 }\n"
            + "  - { on: issueCreated, type: 버그 }\n"
            + "  - { on: statusChanged, status: 할 일 }\n";

    JsonNode problems = ok(validateReq(projectId, yaml), ownerId).get("problems");

    JsonNode p = problem(problems, "START_TRIGGER_VALUE_UNKNOWN");
    assertThat(p.get("severity").asString()).isEqualTo("WARNING");
    assertThat(p.get("message").asString()).isEqualTo("프로젝트에 '없는라벨' 라벨이 없습니다.");
    assertThat(codes(problems)).containsOnlyOnce("START_TRIGGER_VALUE_UNKNOWN");

    String typed =
        valid().replace("start:\n", "start:\n  - { when: { issueType: 없는유형 }, to: work }\n");
    JsonNode typeProblem =
        problem(
            ok(validateReq(projectId, typed), ownerId).get("problems"), "START_ISSUE_TYPE_UNKNOWN");
    assertThat(typeProblem.get("severity").asString()).isEqualTo("WARNING");
    assertThat(typeProblem.get("message").asString()).isEqualTo("프로젝트에 '없는유형' 유형이 없습니다.");
  }

  @Test
  @DisplayName("목록의 manualStart 는 활성 게시본에 수동 시작 트리거가 있는지다(키 없음 = 있음, 게시 전 = 없음)")
  void list_manualStartFlag() {
    long legacy = create("가 기본", valid());
    publish(legacy);
    long autoOnly = create("나 담당만", valid() + "triggers:\n  - { on: assigned }\n");
    publish(autoOnly);
    long manualOnly = create("라 수동만", valid() + "triggers:\n  - { on: manual }\n");
    publish(manualOnly);
    long draft = create("다 초안", valid());

    Map<Long, Boolean> manual = new LinkedHashMap<>();
    Map<Long, Boolean> assigned = new LinkedHashMap<>();
    for (JsonNode row : ok(get(listPath(projectId)), memberId)) {
      manual.put(row.get("id").asLong(), row.get("manualStart").asBoolean());
      assigned.put(row.get("id").asLong(), row.get("assignedStart").asBoolean());
    }

    assertThat(manual).containsEntry(legacy, true).containsEntry(autoOnly, false);
    assertThat(manual).containsEntry(manualOnly, true).containsEntry(draft, false);
    // assignedStart — 키 없음 = 있음, 담당만 = 있음, 수동만 = 없음, 게시 전 = 없음
    assertThat(assigned)
        .containsEntry(legacy, true)
        .containsEntry(autoOnly, true)
        .containsEntry(manualOnly, false)
        .containsEntry(draft, false);
  }

  // ───────────────────────── 입력 ─────────────────────────

  @Test
  @DisplayName("256 KiB(UTF-8 바이트)를 넘으면 만들기·저장 400, 검증은 문제로")
  void tooLarge_400() {
    String tooLarge = "# " + "가".repeat(MAX_BYTES / 3 + 1);
    assertThat(tooLarge.length()).as("글자 수는 상한보다 적다").isLessThan(MAX_BYTES);
    String original = valid();
    long id = create("흐름", original);

    JsonNode made = expect(createReq(projectId, "큰 것", tooLarge), ownerId, 400);
    assertCode(made, "WORKFLOW_YAML_TOO_LARGE");
    assertThat(codes(made.get("problems"))).isEmpty();
    assertCode(expect(putDraft(id, tooLarge, null), ownerId, 400), "WORKFLOW_YAML_TOO_LARGE");
    assertThat(workflowCount(projectId)).isEqualTo(1);
    assertThat(ok(get(path(id)), ownerId).get("draftYaml").asString()).isEqualTo(original);
    assertThat(codes(ok(validateReq(projectId, tooLarge), ownerId).get("problems")))
        .containsExactly("YAML_TOO_LARGE");

    // 딱 상한은 저장된다.
    expect(createReq(projectId, "딱 맞음", "#" + "a".repeat(MAX_BYTES - 1)), ownerId, 201);
  }

  @Test
  @DisplayName("NUL 은 만들기·초안에서 필드 400, validate 는 줄·열이 든 문제")
  void nulInYaml_400() {
    assertUnstorableYaml(BS + "u0000");
  }

  @Test
  @DisplayName("짝 없는 서로게이트도 만들기·초안에서 필드 400, validate 는 줄·열이 든 문제")
  void surrogateInYaml_400() {
    assertUnstorableYaml(BS + "ud800");
    assertUnstorableYaml(BS + "udc00");
  }

  @Test
  @DisplayName("짝이 맞는 서로게이트(이모지 등)는 저장되고 그대로 돌아온다")
  void pairedSurrogate_allowed() {
    String astral = new String(Character.toChars(0x1F600));
    String yaml = valid() + "# " + astral + "\n";

    JsonNode d = expect(createReq(projectId, "이름" + astral, yaml), ownerId, 201);

    assertThat(d.get("name").asString()).isEqualTo("이름" + astral);
    assertThat(d.get("draftYaml").asString()).isEqualTo(yaml);
  }

  @Test
  @DisplayName("이름은 다듬은 뒤 1~100자 — 보이는 글자 없음·짝 없는 서로게이트는 400(만들기 필수)")
  void invalidName_400() {
    long id = create("원래", valid());
    String yaml = "\"yaml\":\"a\"";
    List<String> bad =
        List.of(
            "\"\"",
            "\"   \"",
            "\"" + "가".repeat(101) + "\"",
            // 다듬으면 보이는 글자가 남지 않는 이름들(제로폭·채움, 방향 제어, NUL·줄 바꿈, 결합 문자).
            "\"" + BS + "u200b" + BS + "u3164\"",
            "\"" + BS + "u202e\"",
            "\"" + BS + "u0000" + BS + "n\"",
            "\"" + BS + "ufe0f\"",
            "\"a" + BS + "ud800b\"",
            "\"" + BS + "udc00\"");
    for (String json : bad) {
      String field = "\"name\":" + json;
      assertFieldError(
          expect(post(listPath(projectId)).content("{" + field + "," + yaml + "}"), ownerId, 400),
          "name");
      assertFieldError(expect(patch(path(id)).content("{" + field + "}"), ownerId, 400), "name");
    }
    assertFieldError(
        expect(post(listPath(projectId)).content("{" + yaml + "}"), ownerId, 400), "name");
    assertThat(ok(get(path(id)), ownerId).get("name").asString()).isEqualTo("원래");
    assertThat(workflowCount(projectId)).isEqualTo(1);

    expect(createReq(projectId, " " + "나".repeat(100) + " ", "a"), ownerId, 201);
  }

  @Test
  @DisplayName("이름은 프로젝트·버전 이름과 같은 규칙으로 다듬어 저장한다(만들기·PATCH)")
  void name_normalized() {
    Map<String, String> cases = new LinkedHashMap<>();
    cases.put("첫" + BS + "n줄", "첫 줄");
    cases.put("탭" + BS + "r" + BS + "n" + BS + "t다음", "탭 다음");
    cases.put("문단" + BS + "u2028구분", "문단 구분");
    cases.put("가운데" + BS + "u0000널", "가운데 널");
    cases.put("방향" + BS + "u202e제어", "방향제어");
    cases.put("격리" + BS + "u2066제어" + BS + "u2069", "격리제어");
    cases.put(BS + "u200b제로폭" + BS + "ufeff", "제로폭");
    cases.put(BS + "u3000전각 공백" + BS + "u00a0", "전각 공백");
    cases.put(BS + "u1100" + BS + "u1161 조합", "가 조합");
    // 만든 것과 PATCH 한 것이 같은 이름이라 서로 다른 프로젝트에서 본다.
    long other = newProject(newKey(), "TEAM");
    long patched = expect(createReq(other, "바꾸기 전", "a"), ownerId, 201).get("id").asLong();

    cases.forEach(
        (sent, saved) -> {
          String field = "\"name\":\"" + sent + "\"";
          JsonNode made =
              expect(
                  post(listPath(projectId)).content("{" + field + ",\"yaml\":\"a\"}"),
                  ownerId,
                  201);
          assertThat(made.get("name").asString()).as("만들기 %s", sent).isEqualTo(saved);
          JsonNode renamed = ok(patch(path(patched)).content("{" + field + "}"), ownerId);
          assertThat(renamed.get("name").asString()).as("PATCH %s", sent).isEqualTo(saved);
        });

    // 길이도 다듬은 뒤로 센다: 풀어 쓴 「가」 100자(200 코드 단위) + 앞뒤 제로폭.
    String decomposed = (BS + "u1100" + BS + "u1161").repeat(100);
    String field = "\"name\":\"" + BS + "u200b" + decomposed + BS + "u200b\"";
    JsonNode made =
        expect(post(listPath(projectId)).content("{" + field + ",\"yaml\":\"a\"}"), ownerId, 201);
    assertThat(made.get("name").asString()).isEqualTo("가".repeat(100));
  }

  @Test
  @DisplayName("다듬은 뒤 겹치는 이름은 만들기·PATCH 모두 WORKFLOW_NAME_TAKEN")
  void nameTaken_afterNormalization_400() {
    long first = create("Flow Two", valid());
    create("가 흐름", valid());
    long other = create("Other", valid());
    List<String> same =
        List.of(
            "Flow" + BS + "nTwo",
            "fl" + BS + "u202eow two",
            BS + "u200bFLOW TWO" + BS + "ufeff",
            "Flow" + BS + "u0000Two",
            BS + "u1100" + BS + "u1161 흐름");

    for (String sent : same) {
      String field = "\"name\":\"" + sent + "\"";
      assertCode(
          expect(post(listPath(projectId)).content("{" + field + ",\"yaml\":\"a\"}"), ownerId, 400),
          "WORKFLOW_NAME_TAKEN");
      assertCode(
          expect(patch(path(other)).content("{" + field + "}"), ownerId, 400),
          "WORKFLOW_NAME_TAKEN");
    }
    assertThat(workflowCount(projectId)).isEqualTo(3);
    assertThat(ok(get(path(other)), ownerId).get("name").asString()).isEqualTo("Other");

    // 자기 이름으로 다듬어지는 값은 겹침이 아니다.
    String own = "{\"name\":\"" + BS + "u200bFlow" + BS + "nTwo\"}";
    assertThat(ok(patch(path(first)).content(own), ownerId).get("name").asString())
        .isEqualTo("Flow Two");
  }

  @Test
  @DisplayName("만들기: 이름 원문 1,000자는 다듬어 통과, 1,001자는 다듬으면 짧아도 400")
  void createNameRawLimit() {
    rawNames(1001)
        .forEach(
            (trimmed, raw) ->
                assertFieldError(expect(createReq(projectId, raw, "a"), ownerId, 400), "name"));
    assertThat(workflowCount(projectId)).isZero();

    rawNames(1000)
        .forEach(
            (trimmed, raw) -> {
              JsonNode made = expect(createReq(projectId, raw, "a"), ownerId, 201);
              assertThat(made.get("name").asString()).isEqualTo(trimmed);
            });
  }

  @Test
  @DisplayName("PATCH: 이름 원문 1,000자는 다듬어 통과, 1,001자는 다듬으면 짧아도 400")
  void patchNameRawLimit() {
    long id = create("원래", valid());
    rawNames(1001)
        .forEach(
            (trimmed, raw) ->
                assertFieldError(
                    expect(patch(path(id)).content(body("name", raw)), ownerId, 400), "name"));
    assertThat(ok(get(path(id)), ownerId).get("name").asString()).isEqualTo("원래");

    rawNames(1000)
        .forEach(
            (trimmed, raw) -> {
              JsonNode renamed = ok(patch(path(id)).content(body("name", raw)), ownerId);
              assertThat(renamed.get("name").asString()).isEqualTo(trimmed);
            });
  }

  @Test
  @DisplayName("필수 칸이 없으면 400")
  void missingRequired_400() {
    long id = create("흐름", valid());

    assertFieldError(
        expect(post(listPath(projectId)).content(body("name", "x")), ownerId, 400), "yaml");
    assertFieldError(expect(put(path(id) + "/draft").content("{}"), ownerId, 400), "yaml");
    String validate = API + "/workflows/validate";
    assertFieldError(
        expect(post(validate).content(body("projectId", projectId)), ownerId, 400), "yaml");
    assertFieldError(expect(post(validate).content(body("yaml", "a")), ownerId, 400), "projectId");
  }

  // ───────────────────────── 권한 ─────────────────────────

  @Test
  @DisplayName("OPEN 프로젝트의 비멤버는 읽기·검증만 되고 쓰기 다섯은 403")
  void nonManager_cannotEdit_403() {
    long pid = newProject(newKey(), "OPEN");
    long id = createPublished(pid);

    assertWritesForbidden(pid, id, human("USER"), "프로젝트 멤버가 아닙니다");
  }

  @Test
  @DisplayName("OWNER 라도 AGENT 역할뿐이면(project:manage 없음) 쓰기 다섯은 403")
  void agentRoleOwner_cannotWrite_403() {
    long id = createPublished(projectId);

    assertWritesForbidden(projectId, id, agentOwner(), "project:manage");
  }

  @Test
  @DisplayName("project:manage 가 있어도 OWNER 가 아니면 쓰기 다섯은 403")
  void manageButNotOwner_cannotWrite_403() {
    long id = createPublished(projectId);

    assertWritesForbidden(projectId, id, memberId, "OWNER 필요");
  }

  @Test
  @DisplayName("OWNER 와 테넌트 ADMIN 은 쓰기 다섯이 모두 된다(위 403 시험들의 짝)")
  void ownerAndAdmin_canWrite() {
    long admin = human("ADMIN");
    for (long caller : List.of(ownerId, admin)) {
      long id = createPublished(projectId);
      List<MockHttpServletRequestBuilder> writes = writes(projectId, id);
      assertThat(send(writes.get(0), caller).status()).isEqualTo(201);
      for (int i = 1; i < writes.size(); i++) {
        assertThat(send(writes.get(i), caller).status()).as("쓰기 %d", i).isEqualTo(200);
      }
      // 같은 프로젝트의 다음 순회가 앞 정의와 시작 조건이 겹쳐 켜기에서 막히지 않게 끈다.
      ok(patchReq(id, "enabled", false), ownerId);
    }
  }

  @Test
  @DisplayName("project:read 가 없으면 읽기·검증도 403")
  void withoutReadPermission_403() {
    long pid = newProject(newKey(), "OPEN");
    long id = createPublished(pid);
    long caller = withMembership(TestFixtures.createHuman(dsl));

    for (MockHttpServletRequestBuilder read : reads(pid, id)) {
      assertThat(expect(read, caller, 403).get("message").asString()).contains("project:read");
    }
  }

  @Test
  @DisplayName("못 보는 워크플로우는 없는 것과 같은 404 본문이고, 쓰기 권한·내용 검사보다 먼저다")
  void unreadable_sameBodyAsMissing() {
    long id = createPublished(projectId);
    // project:manage 는 있고 프로젝트는 못 보는 사람 — 그래야 인터셉터가 아니라 서비스의 순서를 본다.
    long outsider = human("USER");
    long missing = id + 1_000_000;

    List<Supplier<MockHttpServletRequestBuilder>> hidden = idRoutes(id);
    List<Supplier<MockHttpServletRequestBuilder>> absent = idRoutes(missing);
    List<JsonNode> missingBodies = new ArrayList<>();
    for (int i = 0; i < hidden.size(); i++) {
      JsonNode none = stable(expect(absent.get(i).get(), outsider, 404));
      JsonNode unseen = stable(expect(hidden.get(i).get(), outsider, 404));
      assertCode(none, "WORKFLOW_NOT_FOUND");
      assertThat(unseen).as("경로 %d", i).isEqualTo(none);
      assertThat(none.get("message").asString()).doesNotContain(String.valueOf(missing));
      missingBodies.add(none);
    }
    assertThat(versionCount(id)).isEqualTo(1);

    // 지운 프로젝트의 것도 OWNER 에게 같은 404.
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(PROJECT.ID.eq(projectId))
        .execute();
    for (int i = 0; i < hidden.size(); i++) {
      assertThat(stable(expect(hidden.get(i).get(), ownerId, 404)))
          .as("지운 프로젝트, 경로 %d", i)
          .isEqualTo(missingBodies.get(i));
    }
  }

  @Test
  @DisplayName("못 보는·없는 프로젝트의 validate 는 프로젝트 404(목록·만들기도 같다)")
  void validate_unreadableProject_404() {
    create("이미 있는 이름", valid());
    long outsider = human("USER");
    long missing = projectId + 1_000_000;

    for (long pid : List.of(projectId, missing)) {
      List<MockHttpServletRequestBuilder> requests =
          List.of(
              validateReq(pid, valid()), get(listPath(pid)), createReq(pid, "이미 있는 이름", valid()));
      for (MockHttpServletRequestBuilder req : requests) {
        JsonNode b = expect(req, outsider, 404);
        assertThat(b.get("message").asString()).isEqualTo(HIDDEN_PROJECT);
        assertThat(b.get("errors").isNull()).as("WORKFLOW_NOT_FOUND 가 아니다").isTrue();
      }
    }
  }

  @Test
  @DisplayName("내용 검사(크기·이름·충돌·켜기)는 권한 확인 뒤에 한다")
  void contentChecks_afterPermission() {
    create("겹치는 이름", valid());
    long id = create("흐름", valid());
    String tooLarge = "a".repeat(MAX_BYTES + 1);
    String stale = "2020-01-01T00:00:00Z";

    expect(createReq(projectId, "겹치는 이름", valid()), memberId, 403);
    expect(createReq(projectId, "새 이름", tooLarge), memberId, 403);
    expect(putDraft(id, tooLarge, null), memberId, 403);
    expect(putDraft(id, valid(), stale), memberId, 403);
    expect(publishReq(id, stale), memberId, 403);
    expect(patchReq(id, "enabled", true), memberId, 403);
    expect(patchReq(id, "name", "겹치는 이름"), memberId, 403);
    expect(restoreReq(id, 9, stale), memberId, 403);
  }

  @Test
  @DisplayName("다른 테넌트의 것은 OPEN 프로젝트여도 ADMIN 에게조차 없는 것이다")
  void otherTenant_cannotSee() {
    long admin = human("ADMIN");
    long tid2 = ensureFixtureTenant("wf-api-rls");
    useTenant(tid2);
    long p2 =
        dsl.insertInto(PROJECT)
            .set(PROJECT.KEY, newKey())
            .set(PROJECT.NAME, "남의 프로젝트")
            .set(PROJECT.TYPE, "OPEN")
            .set(PROJECT.OWNER_ID, ownerId)
            .returning(PROJECT.ID)
            .fetchSingle()
            .getId();
    long w2 = repo.insert(p2, "남의 것", "a", ownerId, Instant.now());
    repo.insertVersion(w2, "a", "{}", ownerId);
    useTenant(1L);

    for (Supplier<MockHttpServletRequestBuilder> route : idRoutes(w2)) {
      assertCode(expect(route.get(), admin, 404), "WORKFLOW_NOT_FOUND");
    }
    for (MockHttpServletRequestBuilder req :
        List.of(get(listPath(p2)), createReq(p2, "침범", "a"), validateReq(p2, "a"))) {
      assertThat(expect(req, admin, 404).get("message").asString()).isEqualTo(HIDDEN_PROJECT);
    }

    useTenant(tid2);
    assertThat(workflowCount(p2)).isEqualTo(1);
    assertThat(repo.findById(w2).orElseThrow().draftYaml()).isEqualTo("a");
    useTenant(1L);
  }

  // ───────────────────────── 숨김 삭제(WP-2180) ─────────────────────────

  @Test
  @DisplayName("삭제는 204 — 목록에서 빠지고 같은 이름으로 다시 만들 수 있다")
  void delete_hidesFromListAndFreesName() {
    long id = create("지울 흐름", valid());

    assertThat(send(delete(path(id)), ownerId).status()).isEqualTo(204);

    for (JsonNode row : ok(get(listPath(projectId)), ownerId)) {
      assertThat(row.get("id").asLong()).isNotEqualTo(id);
    }
    assertThat(send(createReq(projectId, "지울 흐름", valid()), ownerId).status()).isEqualTo(201);
  }

  @Test
  @DisplayName("진행 중인 실행이 있으면 409 WORKFLOW_HAS_ACTIVE_RUNS 이고 목록에 남는다")
  void delete_activeRun_409() {
    long id = createPublished(projectId);
    seedRuns(versionId(id, 1), "RUNNING");

    JsonNode b = expect(delete(path(id)), ownerId, 409);

    assertCode(b, "WORKFLOW_HAS_ACTIVE_RUNS");
    assertThat(b.get("message").asString()).isEqualTo("진행 중인 실행이 있어 삭제할 수 없습니다");
    boolean listed = false;
    for (JsonNode row : ok(get(listPath(projectId)), ownerId)) {
      listed |= row.get("id").asLong() == id;
    }
    assertThat(listed).isTrue();
    assertThat(ok(get(path(id)), ownerId).get("id").asLong()).isEqualTo(id);
  }

  @Test
  @DisplayName(
      "휴지통 이슈에만 남은 활성 실행도 삭제를 막고, 실행 목록에 안 보이므로 409 WORKFLOW_HAS_TRASHED_ACTIVE_RUNS 로 알린다")
  void delete_activeRunOnTrashedIssue_409() {
    long id = createPublished(projectId);
    List<Long> issues = seedRuns(versionId(id, 1), "SUSPENDED");
    // 이슈만 휴지통으로 — 실행은 활성 그대로라 이슈를 되살리면 다시 돈다.
    softDeleteIssue(issues.get(0));

    JsonNode b = expect(delete(path(id)), ownerId, 409);

    assertCode(b, "WORKFLOW_HAS_TRASHED_ACTIVE_RUNS");
    assertThat(ok(get(path(id)), ownerId).get("id").asLong()).isEqualTo(id);
  }

  @Test
  @DisplayName("끝난 실행만 있으면 삭제되고, 지난 실행·버전 기록은 계속 읽힌다")
  void delete_finishedRun_historyStillReadable() {
    long id = createPublished(projectId);
    long versionId = versionId(id, 1);
    seedRuns(versionId, "COMPLETED", "CANCELED");

    assertThat(send(delete(path(id)), ownerId).status()).isEqualTo(204);

    assertThat(send(get(path(id) + "/runs"), ownerId).status()).isEqualTo(200);
    assertThat(send(get(path(id) + "/versions/1"), ownerId).status()).isEqualTo(200);
    assertThat(send(get(path(id) + "/versions"), ownerId).status()).isEqualTo(200);
    // 다른 시험이 남긴 실행을 집지 않도록 이 정의의 버전으로 거른다.
    long runId =
        dsl.select(WORKFLOW_RUN.ID)
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.WORKFLOW_VERSION_ID.eq(versionId))
            .fetchAny()
            .value1();
    assertThat(send(get(API + "/workflow-runs/" + runId), ownerId).status()).isEqualTo(200);
  }

  @Test
  @DisplayName("켜 둔 것을 삭제하면 꺼지고, 켜진 정의 판정에서 빠지며, 쓰기·단건 읽기는 404")
  void delete_disablesAndBlocksWrites() {
    long id = createPublished(projectId);
    ok(patchReq(id, "enabled", true), ownerId);
    assertThat(repo.existsEnabledPublished(projectId)).isTrue();

    assertThat(send(delete(path(id)), ownerId).status()).isEqualTo(204);

    assertThat(
            dsl.select(WORKFLOW.ENABLED)
                .from(WORKFLOW)
                .where(WORKFLOW.ID.eq(id))
                .fetchSingle()
                .value1())
        .isFalse();
    assertThat(repo.existsEnabledPublished(projectId)).isFalse();
    assertThat(repo.findEnabledPublishedDefs(projectId)).isEmpty();
    assertThat(send(get(path(id)), ownerId).status()).isEqualTo(404);
    assertThat(send(patchReq(id, "enabled", true), ownerId).status()).isEqualTo(404);
    assertThat(send(putDraft(id, valid() + "# 쓰기\n", null), ownerId).status()).isEqualTo(404);
    assertThat(send(publishReq(id, null), ownerId).status()).isEqualTo(404);
    assertThat(send(delete(path(id)), ownerId).status()).isEqualTo(404);
  }

  @Test
  @DisplayName("삭제도 OWNER·project:manage 가 필요하다 — 일반 멤버·AGENT 역할 OWNER 는 403")
  void delete_forbiddenForNonManager() {
    long id = createPublished(projectId);

    assertThat(send(delete(path(id)), memberId).status()).isEqualTo(403);
    assertThat(send(delete(path(id)), agentOwner()).status()).isEqualTo(403);
    assertThat(ok(get(path(id)), ownerId).get("id").asLong()).isEqualTo(id);
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  /** 정의의 그 번호 버전 id. */
  private long versionId(long workflowId, int no) {
    return repo.findVersion(workflowId, no).orElseThrow().id();
  }

  /**
   * 버전에 실행 행을 직접 심는다 — 상태마다 이슈 하나(활성 실행은 이슈당 하나라). 끝난 상태는 RUNNING 으로 넣은 뒤 상태·끝난 시각을 바꾼다(CANCELED 는
   * 아직 API 로 만들 수 없다).
   */
  private List<Long> seedRuns(long versionId, String... statuses) {
    List<Long> issues = new ArrayList<>();
    for (String status : statuses) {
      Res res =
          send(post(API + "/projects/" + key + "/issues").content(body("title", "실행 이슈")), ownerId);
      assertThat(res.status()).as("%s", res.text()).isBetween(200, 201);
      long issue = res.body().get("id").asLong();
      issues.add(issue);
      long run =
          runRepository
              .insertRun(issue, versionId, "RUNNING", "work", "{}", ownerId, Instant.now())
              .orElseThrow()
              .id();
      if (!"RUNNING".equals(status)) {
        dsl.update(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.STATUS, status)
            .set(
                WORKFLOW_RUN.ENDED_AT,
                "COMPLETED".equals(status) || "CANCELED".equals(status)
                    ? OffsetDateTime.now(ZoneOffset.UTC)
                    : null)
            .where(WORKFLOW_RUN.ID.eq(run))
            .execute();
      }
    }
    return issues;
  }

  /**
   * 이슈의 deleted_at 만 채운다(저장소 softDelete) — 실행은 활성 그대로 둔다. 삭제 API 는 실행을 닫으므로, 닫히지 않고 남은 실행(삭제 경로가
   * 실행을 닫지 않은 경우·예전 데이터)을 집계가 빼는지 보려고 API 를 거치지 않는다.
   */
  private void softDeleteIssue(long issueId) {
    issueRepository.softDelete(issueId, Instant.now());
  }

  /** 응답 하나(상태·본문 글·읽은 JSON). */
  private record Res(int status, String text, JsonNode body) {}

  /** 시스템 역할을 가진 테넌트 1 의 사람. */
  private long human(String role) {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, role);
    return id;
  }

  /** 기본 AGENT 역할만 가진 AI 를 시험 프로젝트(TEAM)의 OWNER 로 넣는다. */
  private long agentOwner() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, id, "AGENT");
    projectService.addMember(ownerId, key, new AddMemberRequest(id, "OWNER"));
    return id;
  }

  /** 다른 시험과 겹치지 않는 프로젝트 키. */
  private static String newKey() {
    return uniqueProjectKey("WA");
  }

  /** ownerId 가 OWNER 인 프로젝트를 만든다. */
  private long newProject(String projectKey, String type) {
    long id =
        projectService
            .create(ownerId, new CreateProjectRequest(projectKey, "워크플로우", "x", type))
            .id();
    TenantContext.set(1L);
    return id;
  }

  /** YAML 의 members 에 넣을 실제 username(아니면 구성원 오류로 엉뚱하게 실패한다). */
  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** OWNER 만으로 된, 문제 없는 정의. */
  private String valid() {
    return humanTask(username(ownerId));
  }

  /** 역할 구성원이 {@code member} 한 명인 사람 작업 정의. */
  private static String humanTask(String member) {
    return """
    schema: genia/workflow@1
    name: YAML 안의 이름
    roles:
      owner: { members: ["%s"] }
    nodes:
      start: { type: start }
      work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: owner }, to: work }
    """
        .formatted(member);
  }

  /** AI 작업 하나(7행 work)짜리 정의 — 능력과 가는 곳을 바꿔 경고·오류를 만든다. */
  private static String task(String member, String capability, String to) {
    return """
    schema: genia/workflow@1
    name: YAML 안의 이름
    roles:
      owner: { members: ["%s"] }
    nodes:
      start: { type: start }
      work: { type: agent_task, role: owner, instructions: 일, requires: [%s], outcomes: { done: { to: %s } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: owner }, to: work }
    """
        .formatted(member, capability, to);
  }

  /** 7행에 없는 노드로 가는 선(ERROR)과 모르는 능력(WARNING)이 함께 있는 정의. */
  private String broken() {
    return task(username(ownerId), "gpu", "nowhere");
  }

  /** 문제 한 건의 모양과 줄·열·노드까지 본다(편집기가 쓰는 계약). */
  private void assertBrokenLink(JsonNode problems) {
    JsonNode p = problem(problems, "REF_NODE_UNKNOWN");
    assertThat(fields(p))
        .containsExactlyInAnyOrder("severity", "code", "message", "line", "column", "nodeKey");
    assertThat(p.get("severity").asString()).isEqualTo("ERROR");
    assertThat(p.get("line").asInt()).isEqualTo(7);
    assertThat(p.get("column").asInt()).isGreaterThan(1);
    assertThat(p.get("nodeKey").asString()).isEqualTo("work");
  }

  /** 저장할 수 없는 글자(JSON 이스케이프로 보낸다 — 글로 보내면 UTF-8 변환이 바꿔 버린다). */
  private void assertUnstorableYaml(String escape) {
    long id = create("흐름" + UUID.randomUUID(), valid());
    String original = ok(get(path(id)), ownerId).get("draftYaml").asString();
    int count = workflowCount(projectId);
    String yaml = "\"yaml\":\"a: b" + BS + "nc: x" + escape + "y\"";

    assertFieldError(
        expect(post(listPath(projectId)).content("{\"name\":\"n\"," + yaml + "}"), ownerId, 400),
        "yaml");
    assertFieldError(
        expect(put(path(id) + "/draft").content("{" + yaml + "}"), ownerId, 400), "yaml");
    assertThat(workflowCount(projectId)).isEqualTo(count);
    assertThat(ok(get(path(id)), ownerId).get("draftYaml").asString()).isEqualTo(original);

    JsonNode checked =
        ok(
            post(API + "/workflows/validate")
                .content("{\"projectId\":" + projectId + "," + yaml + "}"),
            ownerId);
    JsonNode p = problem(checked.get("problems"), "YAML_INVALID_TEXT");
    assertThat(p.get("severity").asString()).isEqualTo("ERROR");
    assertThat(p.get("line").asInt()).isEqualTo(2);
    assertThat(p.get("column").asInt()).isEqualTo(5);
  }

  /** 쓰기 다섯: 만들기·초안·게시·되돌리기·PATCH(요청은 한 번씩만 쓴다). */
  private List<MockHttpServletRequestBuilder> writes(long pid, long id) {
    return List.of(
        createReq(pid, "새로 " + UUID.randomUUID(), valid()),
        putDraft(id, valid() + "# 쓰기\n", null),
        publishReq(id, null),
        post(path(id) + "/versions/1/restore-draft"),
        patchReq(id, "enabled", true, "name", "바꾼 이름 " + id));
  }

  /** 읽기 넷과 validate. */
  private List<MockHttpServletRequestBuilder> reads(long pid, long id) {
    return List.of(
        get(listPath(pid)),
        get(path(id)),
        validateReq(pid, valid()),
        get(path(id) + "/versions"),
        get(path(id) + "/versions/1"));
  }

  /** {id} 경로 일곱 — 쓰기에는 내용 검사에 걸릴 값을 실어, 404 가 먼저임을 함께 본다. */
  private List<Supplier<MockHttpServletRequestBuilder>> idRoutes(long id) {
    String stale = "2020-01-01T00:00:00Z";
    return List.of(
        () -> get(path(id)),
        () -> get(path(id) + "/versions"),
        () -> get(path(id) + "/versions/1"),
        () -> putDraft(id, "a".repeat(MAX_BYTES + 1), stale),
        () -> publishReq(id, stale),
        () -> restoreReq(id, 1, stale),
        () -> patchReq(id, "enabled", true, "name", "침범"));
  }

  /** 읽기·validate 는 200, 쓰기 다섯은 각각 403 이고 아무것도 바뀌지 않았음을 본다. */
  private void assertWritesForbidden(long pid, long id, long caller, String message) {
    for (MockHttpServletRequestBuilder read : reads(pid, id)) {
      ok(read, caller);
    }
    JsonNode before = ok(get(path(id)), ownerId);
    int count = workflowCount(pid);
    List<MockHttpServletRequestBuilder> writes = writes(pid, id);
    assertThat(writes).hasSize(5);
    for (int i = 0; i < writes.size(); i++) {
      Res res = send(writes.get(i), caller);
      assertThat(res.status()).as("쓰기 %d: %s", i, res.text()).isEqualTo(403);
      assertThat(res.body().get("message").asString()).as("쓰기 %d", i).contains(message);
    }
    assertThat(ok(get(path(id)), ownerId)).isEqualTo(before);
    assertThat(workflowCount(pid)).isEqualTo(count);
    assertThat(versionCount(id)).isEqualTo(1);
  }

  /** OWNER 로 만들고 id 를 돌려준다. */
  private long create(String name, String yaml) {
    return expect(createReq(projectId, name, yaml), ownerId, 201).get("id").asLong();
  }

  /** 되돌리기·버전 읽기까지 부를 수 있게 1 번 버전이 있는 정의. */
  private long createPublished(long pid) {
    long id =
        expect(createReq(pid, "흐름 " + UUID.randomUUID(), valid()), ownerId, 201).get("id").asLong();
    publish(id);
    return id;
  }

  /** OWNER 로 충돌 검사 없이 게시한다. */
  private int publish(long id) {
    return ok(publishReq(id, null), ownerId).get("versionNo").asInt();
  }

  /** OWNER 로 충돌 검사 없이 초안을 저장한다. */
  private void save(long id, String yaml) {
    ok(putDraft(id, yaml, null), ownerId);
  }

  /** GET 이 돌려준 초안 시각 글(클라이언트가 되보내는 값). */
  private String time(long id) {
    return ok(get(path(id)), ownerId).get("draftUpdatedAt").asString();
  }

  /** 목록에서 그 정의의 활성 번호와 draftChanged 를 본다. */
  private void assertSummary(long id, int activeNo, boolean changed) {
    for (JsonNode row : ok(get(listPath(projectId)), ownerId)) {
      if (row.get("id").asLong() == id) {
        assertThat(row.get("activeVersionNo").asInt()).isEqualTo(activeNo);
        assertThat(row.get("draftChanged").asBoolean()).isEqualTo(changed);
        return;
      }
    }
    throw new AssertionError("목록에 없다: " + id);
  }

  /** createdBy 가 세 칸짜리 요약인지 본다. */
  private void assertActor(JsonNode actor, long userId) {
    assertThat(fields(actor)).containsExactlyInAnyOrder("id", "username", "name");
    assertThat(actor.get("id").asLong()).isEqualTo(userId);
    assertThat(actor.get("username").asString()).isEqualTo(username(userId));
    assertThat(actor.get("name").asString()).isNotBlank();
  }

  /** 오류 코드는 {@code errors.code} 에 있다. */
  private static void assertCode(JsonNode body, String code) {
    assertThat(body.path("errors").path("code").asString("")).as("%s", body).isEqualTo(code);
  }

  /** 입력 검증 400 은 전역 본문에 필드 이름·한국어 문구로 나온다. */
  private static void assertFieldError(JsonNode body, String field) {
    assertThat(body.get("errors").propertyNames()).as("%s", body).containsExactly(field);
    assertThat(body.get("errors").get(field).asString()).containsPattern("[가-힣]");
  }

  /**
   * 다듬으면 짧아지는, 원문이 {@code length} 자(UTF-16)인 이름들(다듬은 값 → 원문) — 셈이 코드 포인트나 다듬은 뒤 길이면 경계가 어긋나게 뒤
   * 공백·가운데 방향 제어·보조 평면 글자를 하나씩 쓴다.
   */
  private static Map<String, String> rawNames(int length) {
    String bidi = Character.toString(0x202E);
    String zeroWidth = Character.toString(0x200B);
    String emoji = Character.toString(0x1F600);
    return Map.of(
        "흐름",
        "흐름" + " ".repeat(length - 2),
        "방향제어",
        "방향" + bidi.repeat(length - 4) + "제어",
        emoji,
        emoji + zeroWidth.repeat(length - 2));
  }

  /** 그 코드의 첫 문제(없으면 실패). */
  private static JsonNode problem(JsonNode problems, String code) {
    for (JsonNode p : problems) {
      if (p.get("code").asString().equals(code)) {
        return p;
      }
    }
    throw new AssertionError(code + " 문제가 없다: " + problems);
  }

  /**
   * 문제 목록의 코드들 — MEMBERS_DEPRECATED 는 뺀다. 왜: 시험 문서는 옛 members 를 적어 담당 지정표로 옮겨 쓰므로(시험용 다리, WP-2230)
   * 그 줄마다 그 경고가 난다. 그 경고 자체는 {@code membersDeprecated_warnsButIsIgnored} 가 본다.
   */
  private static List<String> codes(JsonNode problems) {
    List<String> out = new ArrayList<>();
    problems.forEach(p -> out.add(p.get("code").asString()));
    out.removeIf("MEMBERS_DEPRECATED"::equals);
    return out;
  }

  /** 응답 칸 이름들 — 빠지거나 더해진 칸을 잡는다. */
  private static List<String> fields(JsonNode node) {
    return new ArrayList<>(node.propertyNames());
  }

  /** 404 본문에서 요청마다 다른 두 칸만 뺀다. */
  private static JsonNode stable(JsonNode body) {
    ObjectNode copy = (ObjectNode) body.deepCopy();
    copy.remove("timestamp");
    copy.remove("path");
    return copy;
  }

  /** API 를 거치지 않고 센 버전 수. */
  private int versionCount(long id) {
    return dsl.fetchCount(WORKFLOW_VERSION, WORKFLOW_VERSION.WORKFLOW_ID.eq(id));
  }

  /** API 를 거치지 않고 센 정의 수. */
  private int workflowCount(long pid) {
    return dsl.fetchCount(WORKFLOW, WORKFLOW.PROJECT_ID.eq(pid));
  }

  /** 워크플로우 한 건의 경로. */
  private static String path(long id) {
    return API + "/workflows/" + id;
  }

  /** 프로젝트 아래 목록·만들기 경로. */
  private static String listPath(long pid) {
    return API + "/projects/" + pid + "/workflows";
  }

  /** 만들기 요청. */
  private MockHttpServletRequestBuilder createReq(long pid, String name, String yaml) {
    return post(listPath(pid)).content(body("name", name, "yaml", yaml));
  }

  /** 초안 저장 요청(expected 는 null 이어도 실어 보낸다). */
  private MockHttpServletRequestBuilder putDraft(long id, String yaml, String expected) {
    return put(path(id) + "/draft").content(body("yaml", yaml, "expectedDraftUpdatedAt", expected));
  }

  /** 게시 요청. */
  private MockHttpServletRequestBuilder publishReq(long id, String expected) {
    return post(path(id) + "/publish").content(body("expectedDraftUpdatedAt", expected));
  }

  /** 게시 요청 — 게시 직전에 본 활성 버전 번호(0 = 없음)를 함께 싣는다(WP-3071). */
  private MockHttpServletRequestBuilder publishReqAt(long id, int expectedActiveVersionNo) {
    return post(path(id) + "/publish")
        .content(body("expectedActiveVersionNo", expectedActiveVersionNo));
  }

  /** 되돌리기 요청(expected 는 null 이어도 실어 보낸다 — 본문 없는 호출은 경로로 바로 부른다). */
  private MockHttpServletRequestBuilder restoreReq(long id, int no, String expected) {
    return post(path(id) + "/versions/" + no + "/restore-draft")
        .content(body("expectedDraftUpdatedAt", expected));
  }

  /** 저장 없는 검증 요청. */
  private MockHttpServletRequestBuilder validateReq(long pid, String yaml) {
    return post(API + "/workflows/validate").content(body("projectId", pid, "yaml", yaml));
  }

  /** 편집 중인 정의 id 를 실은 검증 요청 — 그 정의의 담당 지정표로 게시 기준 검사를 한다(WP-2230). */
  private MockHttpServletRequestBuilder validateReq(long pid, String yaml, long workflowId) {
    return post(API + "/workflows/validate")
        .content(body("projectId", pid, "yaml", yaml, "workflowId", workflowId));
  }

  /** 보낼 칸만 실은 PATCH 요청. */
  private MockHttpServletRequestBuilder patchReq(long id, Object... pairs) {
    return patch(path(id)).content(body(pairs));
  }

  /** 이름·값 쌍을 JSON 본문으로(null 값도 실린다). */
  private String body(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  /** 200 을 기대하고 본문을 돌려준다. */
  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return expect(req, caller, 200);
  }

  /** 상태를 확인하고 본문을 돌려준다(실패 때 본문을 보인다). */
  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
    Res res = send(req, caller);
    assertThat(res.status()).as("%s", res.text()).isEqualTo(status);
    return res.body();
  }

  /** JSON 본문으로 부른다. */
  private Res send(MockHttpServletRequestBuilder req, long caller) {
    return sendRaw(req.contentType(MediaType.APPLICATION_JSON), caller);
  }

  /** 실제 인증 필터를 지나게 Bearer 로 부른다. */
  private Res sendRaw(MockHttpServletRequestBuilder req, long caller) {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      return new Res(response.getStatus(), text, text.isBlank() ? null : om.readTree(text));
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
      TenantContext.set(1L);
    }
  }
}
