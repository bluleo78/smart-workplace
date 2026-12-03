package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_FIELD_DEF;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.export.IssueExportService;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2314: 내 작업 내보내기 API(GET /me/issues/export) 통합 테스트.
 *
 * <p>목록과 같은 필터·정렬(묶음 커서 포함)을 따르는지, 고른 이슈(ids) 거절·상한 잘림·사용자 정의 필드 제외·인증을 검증한다. CSV 로 받아 줄 단위로 비교한다.
 */
@Transactional
class MeIssueExportApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueExportService exportService;

  private static final String H = "상태,우선순위,ID,제목,마감,링크";

  /** /me/issues 목록 조회가 돌려주는 제목 순서 — 내보내기 파일 순서의 기준. */
  private List<String> expectedTitles(String query, long me) throws Exception {
    String list =
        mvc.perform(
                get("/api/v1/me/issues?" + query + "&size=100").header("Authorization", auth(me)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    List<String> titles = new ArrayList<>();
    var m = Pattern.compile("\"title\":\"([^\"]+)\"").matcher(list);
    while (m.find()) titles.add(m.group(1));
    return titles;
  }

  /** 내 담당 CSV 의 ID 순서가 /me/issues(group=due) 와 같고 머리글·BOM·파일 이름이 맞다. */
  @Test
  void exportMine_assignedCsvMatchesMeIssuesOrder() throws Exception {
    long me = createUser("mx-a");
    var p1 = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    var p2 = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    seed(p1.id(), 1, "가", LocalDate.of(2026, 12, 20), me, me);
    seed(p2.id(), 1, "나", LocalDate.of(2026, 12, 5), me, me);
    seed(p1.id(), 2, "다", LocalDate.of(2026, 12, 10), me, me);
    seed(p2.id(), 2, "라", null, me, me);

    String q = "assignee=me&group=due";
    List<String> expected = expectedTitles(q, me);
    assertThat(expected).hasSize(4);

    MockHttpServletResponse res =
        mineResponse(q + "&format=csv&fields=visible&cols=priority,due", me);
    assertThat(res.getStatus()).isEqualTo(200);
    byte[] raw = res.getContentAsByteArray();
    assertThat(raw[0]).isEqualTo((byte) 0xEF);
    assertThat(raw[1]).isEqualTo((byte) 0xBB);
    assertThat(raw[2]).isEqualTo((byte) 0xBF);
    String cd = res.getHeader("Content-Disposition");
    assertThat(cd).contains(URLEncoder.encode("내-작업-", StandardCharsets.UTF_8).replace("+", "%20"));
    assertThat(cd).endsWith(".csv");
    List<String> lines = lines(res);
    assertThat(lines.get(0)).isEqualTo(H);
    assertThat(lines).hasSize(1 + expected.size());
    for (int i = 0; i < expected.size(); i++) {
      assertThat(lines.get(i + 1)).contains(expected.get(i));
    }
  }

  /** 페이지 크기를 2 로 낮춰도 묶음 커서로 이어 읽어 /me/issues 와 같은 순서로 다 담는다. */
  @Test
  void exportMine_pagesThroughGroupedCursor() throws Exception {
    long me = createUser("mx-b");
    var p1 = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    var p2 = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    seed(p1.id(), 1, "하나", LocalDate.of(2026, 12, 20), me, me);
    seed(p2.id(), 1, "둘", LocalDate.of(2026, 12, 5), me, me);
    seed(p1.id(), 2, "셋", LocalDate.of(2026, 12, 10), me, me);
    seed(p2.id(), 2, "넷", LocalDate.of(2026, 12, 6), me, me);
    seed(p1.id(), 3, "다섯", null, me, me);

    String q = "assignee=me&group=due";
    List<String> expected = expectedTitles(q, me);

    // 원래 값으로 되돌리도록 바꾸기 전 값을 쥐어 둔다(상수를 다시 적으면 기본값이 바뀔 때 어긋난다).
    Object savedPage = ReflectionTestUtils.getField(exportService, "pageSize");
    ReflectionTestUtils.setField(exportService, "pageSize", 2);
    try {
      List<String> lines = mineLines(q + "&format=csv", me);
      assertThat(lines).hasSize(6);
      for (int i = 0; i < 5; i++) assertThat(lines.get(i + 1)).contains(expected.get(i));
    } finally {
      ReflectionTestUtils.setField(exportService, "pageSize", savedPage);
    }
  }

  /** 멤버가 아닌 프로젝트의 내 담당 이슈는 나오지 않는다. */
  @Test
  void exportMine_excludesNonMemberProjects() throws Exception {
    long me = createUser("mx-c");
    long owner = createUser("mx-d");
    var mine =
        projectService.create(
            me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x", "TEAM"));
    var theirs =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x", "TEAM"));
    seed(mine.id(), 1, "보이는것", null, me, me);
    seed(theirs.id(), 1, "숨은것", null, owner, me);

    String body = String.join("\n", mineLines("assignee=me&format=csv", me));
    assertThat(body).contains("보이는것").doesNotContain("숨은것");
  }

  /** hideClosed=true 면 완료 이슈가 빠지고, 빼면 나온다. */
  @Test
  void exportMine_respectsHideClosed() throws Exception {
    long me = createUser("mx-e");
    var p = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    long open = seed(p.id(), 1, "열린것", null, me, me);
    long done = seed(p.id(), 2, "닫힌것", null, me, me);
    closeIssue(done);

    String base = "assignee=me&group=due&format=csv";
    assertThat(String.join("\n", mineLines(base + "&hideClosed=true", me)))
        .contains("열린것")
        .doesNotContain("닫힌것");
    assertThat(String.join("\n", mineLines(base, me))).contains("닫힌것");
  }

  /** fields=all 이어도 사용자 정의 필드 열은 없고 유형·라벨·생성일·완료일은 있다. */
  @Test
  void exportMine_allFieldsHasNoCustomFieldColumns() throws Exception {
    long me = createUser("mx-f");
    var p = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    seed(p.id(), 1, "하나", null, me, me);
    dsl.insertInto(ISSUE_FIELD_DEF)
        .set(ISSUE_FIELD_DEF.PROJECT_ID, p.id())
        .set(ISSUE_FIELD_DEF.NAME, "고객사코드")
        .set(ISSUE_FIELD_DEF.TYPE, "TEXT")
        .execute();

    String header = mineLines("assignee=me&format=csv&fields=all", me).get(0);
    assertThat(header).doesNotContain("고객사코드");
    assertThat(header).contains("유형", "라벨", "생성일", "완료일");
  }

  /** ids 값이 있으면 400(메시지 확인), 빈 값(ids=)은 막지 않는다. */
  @Test
  void exportMine_rejectsIds() throws Exception {
    long me = createUser("mx-g");
    mvc.perform(get("/api/v1/me/issues/export?format=csv&ids=1").header("Authorization", auth(me)))
        .andExpect(status().isBadRequest())
        .andExpect(
            jsonPath("$.errors.ids")
                .value(org.hamcrest.Matchers.containsString("내 작업 내보내기는 고른 이슈를 받지 않습니다")));
    mvc.perform(get("/api/v1/me/issues/export?format=csv&ids=").header("Authorization", auth(me)))
        .andExpect(status().isOk());
  }

  /** 상한을 3 으로 낮추고 4건이면 3줄과 잘림 헤더. */
  @Test
  void exportMine_truncatesAtLimit() throws Exception {
    long me = createUser("mx-h");
    var p = projectService.create(me, new CreateProjectRequest(uniqueProjectKey("MX"), "MX", "x"));
    for (int i = 1; i <= 4; i++) seed(p.id(), i, "건" + i, null, me, me);

    Object savedLimit = ReflectionTestUtils.getField(exportService, "limit");
    ReflectionTestUtils.setField(exportService, "limit", 3);
    try {
      MockHttpServletResponse res = mineResponse("assignee=me&format=csv", me);
      assertThat(res.getHeader("X-Export-Truncated")).isEqualTo("true");
      assertThat(lines(res)).hasSize(4);
    } finally {
      ReflectionTestUtils.setField(exportService, "limit", savedLimit);
    }
  }

  /** 토큰이 없으면 401. */
  @Test
  void exportMine_requiresAuth() throws Exception {
    mvc.perform(get("/api/v1/me/issues/export?format=csv")).andExpect(status().isUnauthorized());
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────

  private List<String> mineLines(String query, long userId) throws Exception {
    MockHttpServletResponse res = mineResponse(query, userId);
    assertThat(res.getStatus()).isEqualTo(200);
    return lines(res);
  }

  /** 내 작업 내보내기 요청 — 스트리밍 본문은 asyncDispatch 로 끝까지 받는다. */
  private MockHttpServletResponse mineResponse(String query, long userId) throws Exception {
    MvcResult started =
        mvc.perform(get("/api/v1/me/issues/export?" + query).header("Authorization", auth(userId)))
            .andReturn();
    if (started.getRequest().isAsyncStarted()) {
      return mvc.perform(asyncDispatch(started)).andReturn().getResponse();
    }
    return started.getResponse();
  }

  /** 이슈를 완료 상태로 만든다. */
  private void closeIssue(long issueId) {
    IssueSeeds.updateAll(
        issueRepository,
        dsl,
        issueId,
        "닫힌것",
        null,
        "DONE",
        "MID",
        null,
        null,
        null,
        java.time.Instant.now());
  }

  /** 응답 본문을 CSV 줄로 나눈다(BOM·빈 줄 제거). */
  private static List<String> lines(MockHttpServletResponse res) throws Exception {
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    if (body.startsWith("\uFEFF")) body = body.substring(1);
    List<String> out = new ArrayList<>();
    for (String l : body.split("\r\n")) if (!l.isEmpty()) out.add(l);
    return out;
  }

  /** 이슈 하나를 시드하고 담당자를 붙인다. 이슈 id 를 돌려준다. */
  private long seed(
      long projectId, int number, String title, LocalDate due, long reporter, long assignee) {
    var row =
        IssueSeeds.insert(
            issueRepository, dsl, projectId, number, title, null, "MID", due, reporter);
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, row.id())
        .set(ISSUE_ASSIGNEE.USER_ID, assignee)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, reporter)
        .execute();
    return row.id();
  }

  /** 테스트 사용자를 만들어 USER 역할·현재 테넌트 활성 구성원으로 등록한다. */
  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .set(USER.KIND, "HUMAN")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    return id;
  }

  /** 사용자 액세스 토큰 Bearer 헤더 값. */
  private String auth(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
