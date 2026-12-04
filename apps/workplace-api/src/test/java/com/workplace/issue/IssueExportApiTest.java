package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_WORKLOG;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.repository.DevLinkRepository.Link;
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
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2313: 이슈 목록 내보내기 API(GET /projects/{key}/issues/export) 통합 테스트.
 *
 * <p>목록과 같은 필터·정렬을 따르는지, 선택 내보내기(ids)·5,000건 상한·KST 날짜·권한·파일 머리글·형식 오류를 검증한다. CSV 로 받아 줄 단위로 비교한다.
 */
@Transactional
class IssueExportApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueExportService exportService;
  @Autowired DevLinkRepository devLinks;

  /** 담당자 필터 + 기한 오름차순 정렬로 받은 CSV 의 행(제목 순서)이 같은 파라미터의 목록 API 결과와 같다. */
  @Test
  void exportFollowsListFilterAndSort() throws Exception {
    long me = createUser("ex-a");
    long other = createUser("ex-b");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    seed(proj.id(), 1, "셋째", LocalDate.of(2026, 12, 30), me, me);
    seed(proj.id(), 2, "첫째", LocalDate.of(2026, 12, 1), me, me);
    seed(proj.id(), 3, "남의 것", LocalDate.of(2026, 12, 2), me, other);
    seed(proj.id(), 4, "둘째", LocalDate.of(2026, 12, 15), me, me);

    String q = "assignee=" + me + "&sort=dueDate&direction=asc";
    var list =
        mvc.perform(
                get("/api/v1/projects/" + key + "/issues?" + q).header("Authorization", auth(me)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    List<String> expected = new ArrayList<>();
    var m = java.util.regex.Pattern.compile("\"title\":\"([^\"]+)\"").matcher(list);
    while (m.find()) expected.add(m.group(1));

    List<String> lines = csvLines(key, q + "&format=csv", me);
    assertThat(lines).hasSize(1 + expected.size());
    assertThat(expected).containsExactly("첫째", "둘째", "셋째");
    for (int i = 0; i < expected.size(); i++) {
      assertThat(lines.get(i + 1)).contains(expected.get(i));
    }
  }

  /** ids 로 고른 번호만, ids 파라미터 순서대로 나온다(목록 정렬과 달라도). 잘림 헤더는 없다. */
  @Test
  void exportSelectedFollowsIdsOrder() throws Exception {
    long me = createUser("ex-c");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    for (int i = 1; i <= 4; i++) seed(proj.id(), i, "이슈" + i, null, me, me);

    MockHttpServletResponse res = csvResponse(key, "format=csv&ids=3,1", me);
    assertThat(res.getHeader("X-Export-Truncated")).isNull();
    List<String> lines = lines(res);
    assertThat(lines).hasSize(3);
    assertThat(lines.get(1)).contains("이슈3");
    assertThat(lines.get(2)).contains("이슈1");
  }

  /** ids 모드는 필터 파라미터를 무시한다 — 현재 필터에 안 맞는 이슈도 고른 대로 나온다. */
  @Test
  void exportSelectedIgnoresFilter() throws Exception {
    long me = createUser("ex-c2");
    long other = createUser("ex-c3");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    seed(proj.id(), 1, "내것", null, me, me);
    seed(proj.id(), 2, "남의것", null, me, other);

    List<String> lines = csvLines(key, "format=csv&assignee=" + me + "&ids=2,1", me);
    assertThat(lines).hasSize(3);
    assertThat(lines.get(1)).contains("남의것");
    assertThat(lines.get(2)).contains("내것");
  }

  /** ids 가 500건을 넘으면 400(GET 쿼리 길이 한도). */
  @Test
  void exportSelectedOverCapIs400() throws Exception {
    long me = createUser("ex-c4");
    String key = uniqueProjectKey("EX");
    projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    StringBuilder ids = new StringBuilder();
    for (int i = 1; i <= 501; i++) ids.append(i).append(',');
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/export?format=csv&ids=" + ids)
                .header("Authorization", auth(me)))
        .andExpect(status().isBadRequest());
  }

  /** 다른 프로젝트의 번호는 이 프로젝트 내보내기에 섞이지 않는다. */
  @Test
  void exportSelectedDoesNotLeakOtherProject() throws Exception {
    long me = createUser("ex-c5");
    String key = uniqueProjectKey("EX");
    String key2 = uniqueProjectKey("EX");
    var p1 = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    var p2 = projectService.create(me, new CreateProjectRequest(key2, "EX", "x"));
    seed(p1.id(), 1, "여기", null, me, me);
    seed(p2.id(), 2, "저기", null, me, me);

    List<String> lines = csvLines(key, "format=csv&ids=1,2", me);
    assertThat(lines).hasSize(2);
    assertThat(String.join("\n", lines)).doesNotContain("저기");
  }

  /** ids 모드에서도 비구성원은 목록과 같은 상태 코드로 거부된다. */
  @Test
  void exportSelectedForbiddenForNonMember() throws Exception {
    long owner = createUser("ex-c6");
    long stranger = createUser("ex-c7");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "EX", "x", "TEAM"));
    seed(proj.id(), 1, "비밀", null, owner, owner);

    int listStatus =
        mvc.perform(
                get("/api/v1/projects/" + key + "/issues").header("Authorization", auth(stranger)))
            .andReturn()
            .getResponse()
            .getStatus();
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/export?format=csv&ids=1")
                .header("Authorization", auth(stranger)))
        .andExpect(status().is(listStatus));
  }

  /** 없는 번호는 조용히 건너뛴다 — 200 에 한 줄. */
  @Test
  void exportSelectedIgnoresMissingNumbers() throws Exception {
    long me = createUser("ex-d");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    seed(proj.id(), 1, "하나", null, me, me);

    List<String> lines = csvLines(key, "format=csv&ids=1,99999", me);
    assertThat(lines).hasSize(2);
  }

  /**
   * 상한보다 많으면 상한까지만 담고 X-Export-Truncated: true 를 단다. 상한을 3 으로 낮춰 확인한다 — 5,001건을 심으면 테스트 DB 통계가 낡았을
   * 때 실행 계획이 무너져 수십 분 멈췄다.
   */
  @Test
  void exportCapsAtLimit() throws Exception {
    long me = createUser("ex-e");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    for (int i = 1; i <= 4; i++) {
      IssueSeeds.insert(issueRepository, dsl, proj.id(), i, "대량" + i, null, "MID", null, me);
    }

    ReflectionTestUtils.setField(exportService, "limit", 3);
    try {
      MockHttpServletResponse res = csvResponse(key, "format=csv", me);
      assertThat(res.getHeader("X-Export-Truncated")).isEqualTo("true");
      // 머리글 1줄 + 상한 3줄
      assertThat(lines(res)).hasSize(4);
    } finally {
      ReflectionTestUtils.setField(exportService, "limit", IssueExportService.LIMIT);
    }
  }

  /** 상한과 같은 수면 다 담고 잘림 헤더를 달지 않는다. */
  @Test
  void exportAtLimitIsNotTruncated() throws Exception {
    long me = createUser("ex-h");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    for (int i = 1; i <= 3; i++) {
      IssueSeeds.insert(issueRepository, dsl, proj.id(), i, "대량" + i, null, "MID", null, me);
    }

    ReflectionTestUtils.setField(exportService, "limit", 3);
    try {
      MockHttpServletResponse res = csvResponse(key, "format=csv", me);
      assertThat(res.getHeader("X-Export-Truncated")).isNull();
      assertThat(lines(res)).hasSize(4);
    } finally {
      ReflectionTestUtils.setField(exportService, "limit", IssueExportService.LIMIT);
    }
  }

  /**
   * 「보이는 열만」에서 선택 열을 모두 끄면 웹이 cols=(빈 값)을 보낸다 — 머리글은 고정 열(상태·ID·제목·링크)만이다. cols 가 아예 없으면 기본
   * 열(우선순위·담당자·마감)이 들어간다(WP-2313 리뷰 후속).
   */
  @Test
  void exportEmptyColsHasFixedColumnsOnly() throws Exception {
    long me = createUser("ex-c0");
    String key = uniqueProjectKey("EX");
    projectService.create(me, new CreateProjectRequest(key, "EX", "x"));

    assertThat(csvLines(key, "format=csv&fields=visible&cols=", me).get(0))
        .isEqualTo("상태,ID,제목,링크");
    assertThat(csvLines(key, "format=csv&fields=visible", me).get(0))
        .isEqualTo("상태,우선순위,ID,제목,담당자,마감,링크");
  }

  /** 맞는 이슈가 없으면 머리글 한 줄만. 잘림 헤더도 없다. */
  @Test
  void exportEmptyResultHasHeaderOnly() throws Exception {
    long me = createUser("ex-f");
    String key = uniqueProjectKey("EX");
    projectService.create(me, new CreateProjectRequest(key, "EX", "x"));

    MockHttpServletResponse res = csvResponse(key, "format=csv", me);
    assertThat(lines(res)).hasSize(1);
    assertThat(res.getHeader("X-Export-Truncated")).isNull();
  }

  /** UTC 15:30 에 만든 이슈의 생성일은 한국 시간 다음날 00:30 으로 나온다(모든 필드). */
  @Test
  void exportDatesInKst() throws Exception {
    long me = createUser("ex-g");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    var row = seed(proj.id(), 1, "날짜", null, me, me);
    dsl.update(ISSUE)
        .set(ISSUE.CREATED_AT, OffsetDateTime.parse("2026-12-03T15:30:00Z"))
        .where(ISSUE.ID.eq(row))
        .execute();

    List<String> lines = csvLines(key, "format=csv&fields=all", me);
    assertThat(lines).hasSize(2);
    assertThat(lines.get(1)).contains("2026-12-04 00:30");
  }

  /** WP-2307: 모든 필드 내보내기는 링크 앞에 예상·쓴 시간·남은 시간 세 열을 싣고, 값은 「5h 30m」 꼴(남은 = 예상 − 쓴)이다. */
  @Test
  void exportAllFieldsHasTimeColumns() throws Exception {
    long me = createUser("ex-t");
    String key = uniqueProjectKey("EX");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    long id = seed(proj.id(), 1, "시간", null, me, me);
    dsl.update(ISSUE).set(ISSUE.ESTIMATE_MINUTES, 330).where(ISSUE.ID.eq(id)).execute();
    dsl.insertInto(ISSUE_WORKLOG)
        .set(ISSUE_WORKLOG.ISSUE_ID, id)
        .set(ISSUE_WORKLOG.USER_ID, me)
        .set(ISSUE_WORKLOG.WORK_DATE, LocalDate.of(2026, 12, 1))
        .set(ISSUE_WORKLOG.MINUTES, 60)
        .execute();

    List<String> lines = csvLines(key, "format=csv&fields=all", me);
    assertThat(lines).hasSize(2);
    assertThat(lines.get(0)).endsWith("예상,쓴 시간,남은 시간,링크");
    assertThat(lines.get(1)).contains(",5h 30m,1h,4h 30m,");
  }

  /** TEAM 프로젝트 비구성원은 목록 API 와 같은 상태 코드를 받는다. */
  @Test
  void exportForbiddenForNonMember() throws Exception {
    long owner = createUser("ex-h");
    long stranger = createUser("ex-i");
    String key = uniqueProjectKey("EX");
    projectService.create(owner, new CreateProjectRequest(key, "EX", "x", "TEAM"));

    int listStatus =
        mvc.perform(
                get("/api/v1/projects/" + key + "/issues").header("Authorization", auth(stranger)))
            .andReturn()
            .getResponse()
            .getStatus();
    assertThat(listStatus).isGreaterThanOrEqualTo(400);
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/export?format=csv")
                .header("Authorization", auth(stranger)))
        .andExpect(status().is(listStatus));
  }

  /** 파일 이름은 filename*=UTF-8'' 로 퍼센트 인코딩되고 CSV 는 text/csv UTF-8 이다. */
  @Test
  void exportFileNameAndHeaders() throws Exception {
    long me = createUser("ex-j");
    String key = uniqueProjectKey("EX");
    projectService.create(me, new CreateProjectRequest(key, "EX", "x"));

    MockHttpServletResponse res = csvResponse(key, "format=csv", me);
    String cd = res.getHeader("Content-Disposition");
    assertThat(cd).startsWith("attachment");
    assertThat(cd).contains("filename*=UTF-8''");
    assertThat(cd)
        .contains(URLEncoder.encode(key + "-이슈-", StandardCharsets.UTF_8).replace("+", "%20"));
    assertThat(cd).contains(".csv");
    assertThat(res.getContentType()).isEqualToIgnoringCase("text/csv;charset=UTF-8");
  }

  /** 모르는 format 은 400. */
  @Test
  void exportBadFormatIs400() throws Exception {
    long me = createUser("ex-k");
    String key = uniqueProjectKey("EX");
    projectService.create(me, new CreateProjectRequest(key, "EX", "x"));
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/export?format=pdf")
                .header("Authorization", auth(me)))
        .andExpect(status().isBadRequest());
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────

  /** 내보내기 CSV 를 받아 줄로 나눈다(BOM 제거). 200 이어야 한다. */
  private List<String> csvLines(String key, String query, long userId) throws Exception {
    MockHttpServletResponse res = csvResponse(key, query, userId);
    assertThat(res.getStatus()).isEqualTo(200);
    return lines(res);
  }

  /** 내보내기 요청을 보낸다 — 본문을 스트리밍하므로 비동기 시작이면 asyncDispatch 로 끝까지 받는다. */
  private MockHttpServletResponse csvResponse(String key, String query, long userId)
      throws Exception {
    MvcResult started =
        mvc.perform(
                get("/api/v1/projects/" + key + "/issues/export?" + query)
                    .header("Authorization", auth(userId)))
            .andReturn();
    if (started.getRequest().isAsyncStarted()) {
      return mvc.perform(asyncDispatch(started)).andReturn().getResponse();
    }
    return started.getResponse();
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

  /** WP-2342: 「MR 상태」 열(cols=mrState)이 내보내기에 실린다 — 머리글·대표 상태·여럿이면 건수, MR 이 없으면 빈 칸. */
  @Test
  void exportsMrStateColumn() throws Exception {
    long me = createUser("ex-mr");
    String key = uniqueProjectKey("EM");
    var proj = projectService.create(me, new CreateProjectRequest(key, "EM", "x"));
    long withMr = seed(proj.id(), 1, "엠알있음", LocalDate.of(2026, 12, 1), me, me);
    seed(proj.id(), 2, "엠알없음", LocalDate.of(2026, 12, 2), me, me);
    int n = 0;
    for (String state : List.of("MERGED", "OPENED")) {
      n++;
      devLinks.upsertLink(
          proj.id(),
          new Link(
              withMr,
              DevLinkRepository.MR,
              String.valueOf(n),
              "MR " + n,
              "dev",
              "https://git.example/mr/" + n,
              state,
              "feat/x",
              "main",
              null,
              Instant.now()));
    }
    List<String> lines =
        csvLines(key, "format=csv&fields=visible&cols=mrState&sort=dueDate&direction=asc", me);
    assertThat(lines.get(0)).contains("MR 상태");
    assertThat(lines.get(1)).contains("엠알있음").contains("열림 (MR 2건)");
    assertThat(lines.get(2)).contains("엠알없음").doesNotContain("열림").doesNotContain("머지됨");
  }

  /** 사용자 액세스 토큰 Bearer 헤더 값. */
  private String auth(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
