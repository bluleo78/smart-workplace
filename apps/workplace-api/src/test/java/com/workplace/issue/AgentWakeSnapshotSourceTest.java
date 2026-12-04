package com.workplace.issue;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.CHAT_THREAD;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.ISSUE_LABEL;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.ai.AgentWakeSnapshotSource;
import com.workplace.global.ai.AgentWakeSnapshotSource.WakeInputs;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.MentionParser;
import com.workplace.issue.service.AgentWakeSnapshotSourceImpl;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 깨우기 판정 스냅샷(WP-2328)의 issue 쪽 입력 {@link AgentWakeSnapshotSource} 통합 테스트 — 대상 이슈(담당 ∪ 내 진행 행)·남의
 * 마지막 글·나를 멘션한 마지막 글·내 차례·대기열 줄과 dueAt 이 계획의 줄 형식대로 나오고, 내 글·다른 프로젝트·삭제·닫힘은 빠지는지 본다. 시드는 jOOQ 로 직접
 * 넣고(시각을 정확히 정하려고), 내 차례만 워크플로우 정의를 게시해 실행·방문 행을 저장소로 심는다.
 */
@Transactional
class AgentWakeSnapshotSourceTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  /** 시각 기준 — 고정 값이라 줄의 시각 문자열을 그대로 비교할 수 있다. */
  private static final OffsetDateTime T0 =
      OffsetDateTime.of(2026, 1, 1, 0, 0, 0, 0, ZoneOffset.UTC);

  @Autowired AgentWakeSnapshotSource source;
  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired WorkflowRunRepository runRepository;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired IssueClock issueClock;

  private long pm;
  private long agent;
  private long other;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, pm, "USER");
    other = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    key = uniqueProjectKey("WK");
    projectId = newProject(key);
    // 깨우기 스냅샷은 AI 가 읽을 수 있는 프로젝트만 모으므로 기본 시드는 AI 를 멤버로 둔다.
    projectService.addMember(pm, key, new AddMemberRequest(agent, "MEMBER"));
    TenantContext.set(1L);
    // mention 줄은 「지금」부터 30일 안에 쓴 글만 보므로, 시드 시각(T0 근처)이 그 안에 들게 지금을 T0 다음 날로 고정한다.
    doReturn(T0.plusDays(1).toInstant()).when(issueClock).now();
  }

  @Test
  @DisplayName("AI 가 멤버가 아닌 TEAM 프로젝트는 없는 프로젝트처럼 빈 값(읽을 수 없는 프로젝트를 숨긴다)")
  void unreadableProjectIsHidden() {
    String hiddenKey = uniqueProjectKey("WH");
    newProject(hiddenKey);

    assertThat(source.collect(agent, hiddenKey, null)).isEmpty();
    // 멤버인 프로젝트는 그대로 모인다.
    assertThat(source.collect(agent, key, null)).isPresent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("같은 상태를 두 번 모으면 줄 집합과 dueAt 이 같다")
  void sameStateSameItems() {
    long a = issue(projectId, "TODO");
    TestFixtures.seedAssignees(dsl, pm, a, agent);
    work(issue(projectId, "IN_PROGRESS"), "SCHEDULED", T0, T0.plusHours(1), "다음 회차");
    chat(a, other, T0.plusMinutes(5), List.of(agent));

    WakeInputs first = collect(null);
    WakeInputs second = collect(null);

    assertThat(second.items()).containsExactlyInAnyOrderElementsOf(first.items());
    assertThat(second.dueAt()).isEqualTo(first.dueAt());
  }

  @Test
  @DisplayName("담당인 열린 이슈는 issue 줄(행 칸 빈칸)이 되고, 닫힌·삭제된 담당 이슈는 빠진다")
  void assignedOpenIssueLine() {
    long open = issue(projectId, "TODO");
    long done = issue(projectId, "DONE");
    long deleted = issue(projectId, "TODO");
    TestFixtures.seedAssignees(dsl, pm, open, agent);
    TestFixtures.seedAssignees(dsl, pm, done, agent);
    TestFixtures.seedAssignees(dsl, pm, deleted, agent);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(deleted))
        .execute();

    WakeInputs in = collect(null);

    assertThat(issueLines(in))
        .containsExactly("issue|" + keyOf(open) + "|TODO|" + statusIdOf(open) + "||||");
    assertThat(in.dueAt()).isNull();
  }

  @Test
  @DisplayName("담당이 아니어도 내 진행 행이 있으면 issue 줄에 행 상태가 실리고 dueAt 은 그 next_run_at")
  void myRowWithoutAssignment() {
    long i = issue(projectId, "IN_PROGRESS");
    OffsetDateTime next = T0.plusHours(2);
    work(i, "SCHEDULED", T0, next, "내일 이어서");

    WakeInputs in = collect(null);

    assertThat(issueLines(in))
        .containsExactly(
            "issue|"
                + keyOf(i)
                + "|IN_PROGRESS|"
                + statusIdOf(i)
                + "|SCHEDULED|"
                + T0.toInstant()
                + "|"
                + next.toInstant()
                + "|내일 이어서");
    assertThat(in.dueAt()).isEqualTo(next.toInstant());
  }

  @Test
  @DisplayName("WORKING 행은 updated_at+30분이 dueAt, SCHEDULED 행이 더 이르면 그쪽")
  void workingDueAt() {
    long w = issue(projectId, "IN_PROGRESS");
    work(w, "WORKING", T0, null, null);
    assertThat(collect(null).dueAt()).isEqualTo(T0.plusMinutes(30).toInstant());

    long s = issue(projectId, "TODO");
    work(s, "SCHEDULED", T0, T0.plusMinutes(10), null);
    assertThat(collect(null).dueAt()).isEqualTo(T0.plusMinutes(10).toInstant());
  }

  @Test
  @DisplayName("post 줄은 남의 마지막 글만 — 내 글은 빼고, 삭제된 남의 글은 시각을 바꾸지 않는다")
  void postOnlyOthers() {
    long i = issue(projectId, "TODO");
    TestFixtures.seedAssignees(dsl, pm, i, agent);
    comment(i, agent, "내 댓글", T0.plusMinutes(1));
    assertThat(lines(collect(null), "post|")).isEmpty();

    chat(i, other, T0.plusMinutes(2), List.of());
    assertThat(lines(collect(null), "post|"))
        .containsExactly("post|" + keyOf(i) + "|" + T0.plusMinutes(2).toInstant());

    long gone = comment(i, other, "지운 댓글", T0.plusMinutes(3));
    dsl.update(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE_COMMENT.ID.eq(gone))
        .execute();
    comment(i, agent, "또 내 댓글", T0.plusMinutes(4));
    assertThat(lines(collect(null), "post|"))
        .containsExactly("post|" + keyOf(i) + "|" + T0.plusMinutes(2).toInstant());
  }

  @Test
  @DisplayName("글을 고치면 post·mention 시각이 고친 시각으로 바뀐다 — 고쳐서 멘션을 넣어도 깨운다")
  void editedPostsMoveTimes() {
    long i = issue(projectId, "TODO");
    TestFixtures.seedAssignees(dsl, pm, i, agent);
    long c = comment(i, other, "처음 글", T0.plusMinutes(1));
    assertThat(lines(collect(null), "post|"))
        .containsExactly("post|" + keyOf(i) + "|" + T0.plusMinutes(1).toInstant());
    assertThat(lines(collect(null), "mention|")).containsExactly("mention|");

    dsl.update(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.BODY, "고친 글 " + MentionParser.token(agent))
        .set(ISSUE_COMMENT.UPDATED_AT, T0.plusMinutes(5))
        .where(ISSUE_COMMENT.ID.eq(c))
        .execute();
    assertThat(lines(collect(null), "post|"))
        .containsExactly("post|" + keyOf(i) + "|" + T0.plusMinutes(5).toInstant());
    assertThat(lines(collect(null), "mention|"))
        .containsExactly("mention|" + T0.plusMinutes(5).toInstant());

    long m = chat(i, other, T0.plusMinutes(6), List.of());
    dsl.update(CHAT_MESSAGE)
        .set(CHAT_MESSAGE.MENTIONS, JSONB.valueOf("[" + agent + "]"))
        .set(CHAT_MESSAGE.EDITED_AT, T0.plusMinutes(9))
        .where(CHAT_MESSAGE.ID.eq(m))
        .execute();
    assertThat(lines(collect(null), "mention|"))
        .containsExactly("mention|" + T0.plusMinutes(9).toInstant());
  }

  @Test
  @DisplayName("note 의 구분자·줄바꿈은 감싸 줄 하나·칸 여덟을 지킨다")
  void noteIsEscaped() {
    assertThat(AgentWakeSnapshotSourceImpl.escaped("a|b\nslots|0\\"))
        .isEqualTo("a\\|b\\nslots\\|0\\\\");
    assertThat(AgentWakeSnapshotSourceImpl.escaped(null)).isEmpty();
  }

  @Test
  @DisplayName("mention 줄은 닫힌 이슈까지 남이 나를 멘션한 가장 늦은 글 — 없으면 빈 칸")
  void mentionAcrossClosedIssues() {
    long closed = issue(projectId, "DONE");
    assertThat(lines(collect(null), "mention|")).containsExactly("mention|");

    chat(closed, other, T0.plusMinutes(1), List.of(other)); // 나를 멘션하지 않음
    chat(closed, agent, T0.plusMinutes(2), List.of(agent)); // 내 글
    assertThat(lines(collect(null), "mention|")).containsExactly("mention|");

    chat(closed, other, T0.plusMinutes(3), List.of(agent));
    assertThat(lines(collect(null), "mention|"))
        .containsExactly("mention|" + T0.plusMinutes(3).toInstant());

    long open = issue(projectId, "TODO");
    comment(open, other, "확인 부탁 <@" + agent + ">", T0.plusMinutes(4));
    assertThat(lines(collect(null), "mention|"))
        .containsExactly("mention|" + T0.plusMinutes(4).toInstant());
  }

  @Test
  @DisplayName("mention 줄은 지금부터 30일 안에 쓴 글만 본다 — 그보다 오래된 멘션은 빈 칸(프로젝트의 모든 글을 훑지 않게)")
  void mentionWindow() {
    long i = issue(projectId, "DONE");
    // 지금 = T0+1일 → 기간 시작 = T0-29일. 그 전에 쓴 멘션 챗·댓글은 보지 않는다.
    chat(i, other, T0.minusDays(30), List.of(agent));
    comment(i, other, "오래된 멘션 " + MentionParser.token(agent), T0.minusDays(29).minusMinutes(1));
    assertThat(lines(collect(null), "mention|")).containsExactly("mention|");

    comment(i, other, "기간 안 멘션 " + MentionParser.token(agent), T0.minusDays(29));
    assertThat(lines(collect(null), "mention|"))
        .containsExactly("mention|" + T0.minusDays(29).toInstant());
  }

  @Test
  @DisplayName("노드 담당만 넘겨받은 이슈(이슈 담당·진행 행 없음)도 남의 글이 오면 post 줄이 생긴다")
  void postForTurnOnlyIssue() {
    long wf = publish(projectId);
    long i = issue(projectId, "TODO");
    Instant entered = Instant.now().minus(1, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS);
    long run =
        runRepository
            .insertRun(i, versionOf(wf), "RUNNING", "dev", "{}", pm, entered.minusSeconds(600))
            .orElseThrow()
            .id();
    runRepository.insertNodeRun(run, "dev", 1, "ACTIVE", List.of(agent), List.of(), false, entered);
    assertThat(lines(collect(null), "issue|")).isEmpty();
    assertThat(lines(collect(null), "post|")).isEmpty();

    chat(i, other, T0.plusMinutes(2), List.of());
    assertThat(lines(collect(null), "post|"))
        .containsExactly("post|" + keyOf(i) + "|" + T0.plusMinutes(2).toInstant());
  }

  @Test
  @DisplayName("queue 줄은 이름이 대소문자·앞뒤 공백 무시로 같은 라벨의 열린 이슈마다, 라벨이 없으면 줄 없음")
  void queueLabel() {
    long label = label(projectId, " AI 개발팀 ");
    long a = issue(projectId, "TODO");
    long b = issue(projectId, "IN_PROGRESS");
    long closed = issue(projectId, "DONE");
    for (long i : List.of(a, b, closed)) {
      tag(i, label);
    }

    assertThat(lines(collect("ai 개발팀"), "queue|"))
        .containsExactlyInAnyOrder("queue|" + keyOf(a), "queue|" + keyOf(b));
    assertThat(lines(collect(null), "queue|")).isEmpty();
    assertThat(lines(collect("  "), "queue|")).isEmpty();
  }

  @Test
  @DisplayName("다른 프로젝트의 담당·멘션·대기열 라벨 이슈는 줄을 바꾸지 않는다")
  void otherProjectIgnored() {
    long mine = issue(projectId, "TODO");
    TestFixtures.seedAssignees(dsl, pm, mine, agent);
    List<String> before = collect("ai 개발팀").items();

    long otherProject = newProject(uniqueProjectKey("WO"));
    long elsewhere = issue(otherProject, "TODO");
    TestFixtures.seedAssignees(dsl, pm, elsewhere, agent);
    work(elsewhere, "SCHEDULED", T0, T0.plusMinutes(1), null);
    chat(elsewhere, other, T0.plusMinutes(5), List.of(agent));
    tag(elsewhere, label(otherProject, "AI 개발팀"));

    WakeInputs after = collect("ai 개발팀");
    assertThat(after.items()).containsExactlyInAnyOrderElementsOf(before);
    assertThat(after.dueAt()).isNull();
  }

  @Test
  @DisplayName("이 프로젝트에서 내 차례인 AI 노드가 turn 줄이 된다(실제 실행·방문 행 시드)")
  void turnLine() {
    long wf = publish(projectId);
    long i = issue(projectId, "TODO");
    Instant entered = Instant.now().minus(1, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS);
    long run =
        runRepository
            .insertRun(i, versionOf(wf), "RUNNING", "dev", "{}", pm, entered.minusSeconds(600))
            .orElseThrow()
            .id();
    runRepository.insertNodeRun(run, "dev", 1, "ACTIVE", List.of(agent), List.of(), false, entered);

    assertThat(lines(collect(null), "turn|"))
        .containsExactly("turn|" + run + "|dev|" + entered + "|false");
  }

  @Test
  @DisplayName("없는 프로젝트 키·삭제된 프로젝트는 빈 값")
  void unknownProject() {
    assertThat(source.collect(agent, "NOPE" + UUID.randomUUID().toString().substring(0, 4), null))
        .isEmpty();
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now())
        .where(PROJECT.ID.eq(projectId))
        .execute();
    assertThat(source.collect(agent, key, null)).isEmpty();
  }

  // ---------------------------------------------------------------- 도우미

  private WakeInputs collect(String queue) {
    return source.collect(agent, key, queue).orElseThrow();
  }

  private static List<String> lines(WakeInputs in, String prefix) {
    return in.items().stream().filter(s -> s.startsWith(prefix)).toList();
  }

  private static List<String> issueLines(WakeInputs in) {
    return lines(in, "issue|");
  }

  /** pm 소유 TEAM 프로젝트(상태·유형 기본 시드 포함). */
  private long newProject(String projectKey) {
    long id =
        projectService.create(pm, new CreateProjectRequest(projectKey, "깨우기", "x", "TEAM")).id();
    TenantContext.set(1L);
    return id;
  }

  /** 범주의 기본 상태로 TASK 이슈를 넣는다 — 담당 지정 이벤트·워크플로우 자동 시작을 피하려고 저장소를 거치지 않는다. */
  private long issue(long project, String category) {
    Long type =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(project).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
            .fetchSingle(ISSUE_TYPE_DEF.ID);
    Integer max =
        dsl.select(org.jooq.impl.DSL.max(ISSUE.NUMBER))
            .from(ISSUE)
            .where(ISSUE.PROJECT_ID.eq(project))
            .fetchOne(0, Integer.class);
    return dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, project)
        .set(ISSUE.NUMBER, max == null ? 1 : max + 1)
        .set(ISSUE.TITLE, "이슈")
        .set(ISSUE.STATUS, category)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(project, category))
        .set(ISSUE.TYPE_ID, type)
        .set(ISSUE.REPORTER_ID, pm)
        .returning(ISSUE.ID)
        .fetchOne()
        .getId();
  }

  /** 이슈 키 「프로젝트 키-번호」. */
  private String keyOf(long issueId) {
    var r =
        dsl.select(PROJECT.KEY, ISSUE.NUMBER)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(ISSUE.ID.eq(issueId))
            .fetchSingle();
    return r.value1() + "-" + r.value2();
  }

  private long statusIdOf(long issueId) {
    return dsl.select(ISSUE.STATUS_ID)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issueId))
        .fetchSingle()
        .value1();
  }

  /** 내 진행 행(ended_at null)을 넣는다. */
  private void work(
      long issueId, String state, OffsetDateTime updatedAt, OffsetDateTime nextRunAt, String note) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, agent)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt)
        .set(AGENT_WORK.NEXT_RUN_AT, nextRunAt)
        .set(AGENT_WORK.NOTE, note)
        .execute();
  }

  /** 이슈 챗 글 — 스레드가 없으면 만든다. */
  private long chat(long issueId, long author, OffsetDateTime at, List<Long> mentions) {
    Long thread =
        dsl.select(CHAT_THREAD.ID)
            .from(CHAT_THREAD)
            .where(CHAT_THREAD.ISSUE_ID.eq(issueId))
            .fetchOptional(CHAT_THREAD.ID)
            .orElseGet(
                () ->
                    dsl.insertInto(CHAT_THREAD)
                        .set(CHAT_THREAD.ISSUE_ID, issueId)
                        .returning(CHAT_THREAD.ID)
                        .fetchOne()
                        .getId());
    return dsl.insertInto(CHAT_MESSAGE)
        .set(CHAT_MESSAGE.THREAD_ID, thread)
        .set(CHAT_MESSAGE.AUTHOR_ID, author)
        .set(CHAT_MESSAGE.BODY, "글")
        .set(CHAT_MESSAGE.MENTIONS, JSONB.valueOf(mentions.toString()))
        .set(CHAT_MESSAGE.CREATED_AT, at)
        .returning(CHAT_MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  private long comment(long issueId, long author, String body, OffsetDateTime at) {
    return dsl.insertInto(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.ISSUE_ID, issueId)
        .set(ISSUE_COMMENT.AUTHOR_ID, author)
        .set(ISSUE_COMMENT.BODY, body)
        .set(ISSUE_COMMENT.CREATED_AT, at)
        // 실제 댓글은 쓸 때 updated_at 이 created_at 과 같다 — 고친 시각 판정(greatest)이 기본값 now() 에 끌리지 않게 맞춘다.
        .set(ISSUE_COMMENT.UPDATED_AT, at)
        .returning(ISSUE_COMMENT.ID)
        .fetchOne()
        .getId();
  }

  private long label(long project, String name) {
    return dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, project)
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "gray")
        .returning(LABEL.ID)
        .fetchOne()
        .getId();
  }

  private void tag(long issueId, long labelId) {
    dsl.insertInto(ISSUE_LABEL)
        .set(ISSUE_LABEL.ISSUE_ID, issueId)
        .set(ISSUE_LABEL.LABEL_ID, labelId)
        .execute();
  }

  // ---- 워크플로우 시드(MyWorkflowTurnsApiTest 와 같은 방식)

  /** spec-example.yaml 의 구성원을 모두 pm 으로 바꿔 게시·켠 정의 id. 노드 담당은 방문 행에 직접 심는다. */
  private long publish(long project) {
    String username =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(pm)).fetchSingle().value1();
    String yaml;
    try {
      yaml =
          Files.readString(
                  Path.of("src/test/resources/workflow/spec-example.yaml"), StandardCharsets.UTF_8)
              .replace("teamleader@iacloud.kr", username)
              .replace("planner@iacloud.kr", username)
              .replace("dev1@example.com", username)
              .replace("dev2@example.com", username)
              .replace("owner@example.com", username);
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
    JsonNode created =
        expect(
            post(API + "/projects/" + project + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            201);
    long id = created.get("id").asLong();
    expect(post(API + "/workflows/" + id + "/publish"), 200);
    expect(patch(API + "/workflows/" + id).content(json("enabled", true)), 200);
    return id;
  }

  private long versionOf(long wf) {
    return dsl.select(WORKFLOW_VERSION.ID)
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(wf))
        .orderBy(WORKFLOW_VERSION.VERSION_NO)
        .limit(1)
        .fetchSingle()
        .value1();
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  /** pm 의 JWT 로 부르고 상태를 확인한다 — 필터가 TenantContext 를 비우므로 되돌린다. */
  private JsonNode expect(MockHttpServletRequestBuilder req, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(pm, "u-" + pm, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
