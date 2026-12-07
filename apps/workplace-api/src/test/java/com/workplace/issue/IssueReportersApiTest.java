package com.workplace.issue;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2493: GET /projects/{key}/issues/reporters — 보고자 필터 후보. 이 프로젝트 이슈의 distinct 보고자(비멤버·AI 포함, 보고자
 * 없음 제외)가 검색·size 상한·ids 조회·접근 규칙과 함께 맞게 나오는지 검증한다. 보고자 필터가 프로젝트 멤버만 보여 비멤버 보고자가 빠지던 문제의 서버 쪽 근거다.
 */
@Transactional
class IssueReportersApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  /** 비멤버 사람·AI 보고자는 나오고, 여러 이슈를 올려도 한 번만, 보고자 아닌 멤버·보고자 없는 이슈는 제외된다. */
  @Test
  void reporters_includesNonMemberAndAgent_distinct_excludesNonReporterMember() throws Exception {
    long owner = createUser("로너", "owner-r", "HUMAN");
    long outsider = createUser("비멤버", "outsider-r", "HUMAN");
    long agent = createUser("봇", "bot-r", "AGENT");
    long viewer = createUser("무관", "unrel-r", "HUMAN");
    String key = uniqueProjectKey("RP");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RP", "x", "OPEN"));
    seed(proj.id(), 1, outsider);
    seed(proj.id(), 2, outsider);
    seed(proj.id(), 3, agent);
    seed(proj.id(), 4, null);

    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .header("Authorization", bearer(viewer)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[?(@.userId == " + outsider + ")].kind").value("HUMAN"))
        .andExpect(jsonPath("$[?(@.userId == " + outsider + ")].username").isNotEmpty())
        .andExpect(jsonPath("$[?(@.userId == " + agent + ")].kind").value("AGENT"))
        // 프로젝트 멤버(owner)라도 보고자가 아니면 나오지 않는다.
        .andExpect(jsonPath("$[?(@.userId == " + owner + ")]").isEmpty())
        // 이름 순 — 「봇」 < 「비멤버」
        .andExpect(jsonPath("$[0].name").value("봇"));
  }

  /** search 는 이름·username·이메일 부분일치(대소문자 무시)이고 % 와 _ 는 글자 그대로 다룬다. */
  @Test
  void reporters_search_nameUsernameEmail_wildcardsLiteral() throws Exception {
    long owner = createUser("로너", "owner-s", "HUMAN");
    long a = createUser("Alice Kim", "alice", "HUMAN");
    long b = createUser("Bob", "bobby", "HUMAN");
    long c = createUser("Carol", "carol", "HUMAN");
    dsl.update(USER).set(USER.EMAIL, "zzz.Bob@Mail.test").where(USER.ID.eq(b)).execute();
    dsl.update(USER).set(USER.NAME, "Car_ol").where(USER.ID.eq(c)).execute();
    String key = uniqueProjectKey("RS");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RS", "x", "OPEN"));
    seed(proj.id(), 1, a);
    seed(proj.id(), 2, b);
    seed(proj.id(), 3, c);

    // 이름(대소문자 무시)
    expectOnly(key, owner, "ALICE", a);
    // username
    expectOnly(key, owner, "BOBBY", b);
    // 이메일
    expectOnly(key, owner, "mail.TEST", b);
    // % 는 와일드카드가 아니라 글자 — 일치 없음
    expectOnly(key, owner, "%");
    // _ 는 한 글자 와일드카드가 아니라 글자 — "Car_ol" 만 일치하고 "Carol" 검색어 "r_o" 도 리터럴
    expectOnly(key, owner, "r_o", c);
    expectOnly(key, owner, "ca_ol");
  }

  /** ids 는 그 사용자 중 보고자인 사람만(size 와 별개로 전부), 잘못된 값은 무시, search 와 함께면 둘 다 만족. */
  @Test
  void reporters_ids_onlyReporters_ignoresInvalid() throws Exception {
    long owner = createUser("로너", "owner-i", "HUMAN");
    long a = createUser("가나", "ga-i", "HUMAN");
    long b = createUser("다라", "da-i", "HUMAN");
    long nonReporter = createUser("마바", "ma-i", "HUMAN");
    String key = uniqueProjectKey("RI");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RI", "x", "OPEN"));
    seed(proj.id(), 1, a);
    seed(proj.id(), 2, b);

    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("ids", b + ",abc,," + nonReporter + "," + a + ",-5")
                .param("size", "1")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[0].userId").value((int) a))
        .andExpect(jsonPath("$[1].userId").value((int) b));
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("ids", a + "," + b)
                .param("search", "다라")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(1))
        .andExpect(jsonPath("$[0].userId").value((int) b));
    // ids 가 전부 쓸 수 없는 값이면 조건 없음으로 풀리지 않고 빈 목록이다.
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("ids", "abc,,-5")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(0));
  }

  /** size 기본 20, 100 을 요청하면 50 으로 잘리고, 작게 지정하면 그만큼만 나온다. */
  @Test
  void reporters_sizeDefaultAndCap() throws Exception {
    long owner = createUser("로너", "owner-z", "HUMAN");
    String key = uniqueProjectKey("RZ");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RZ", "x", "OPEN"));
    for (int i = 1; i <= 55; i++) {
      seed(proj.id(), i, createUser("사용자" + i, "u" + i + "-z", "HUMAN"));
    }

    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(20));
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("size", "100")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(50));
    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("size", "3")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(3));
  }

  /** 삭제된 이슈의 보고자는 후보가 아니다(검색 목록과 같은 활성 이슈 기준). */
  @Test
  void reporters_excludesDeletedIssueReporter() throws Exception {
    long owner = createUser("로너", "owner-d", "HUMAN");
    long gone = createUser("삭제자", "gone-d", "HUMAN");
    String key = uniqueProjectKey("RD");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RD", "x", "OPEN"));
    var row = seed(proj.id(), 1, gone);
    dsl.execute("update issue set deleted_at = now() where id = ?", row.id());

    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .header("Authorization", bearer(owner)))
        .andExpect(jsonPath("$.length()").value(0));
  }

  /** 읽을 수 없는 TEAM 프로젝트는 비멤버에게 거절되고(404), 인증 없으면 401 이다. */
  @Test
  void reporters_inaccessibleOrUnauthenticated_rejected() throws Exception {
    long owner = createUser("로너", "owner-t", "HUMAN");
    long stranger = createUser("낯선", "stranger-t", "HUMAN");
    String key = uniqueProjectKey("RT");
    var proj = projectService.create(owner, new CreateProjectRequest(key, "RT", "x", "TEAM"));
    seed(proj.id(), 1, owner);

    mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .header("Authorization", bearer(stranger)))
        .andExpect(status().isNotFound());
    mvc.perform(get("/api/v1/projects/" + key + "/issues/reporters"))
        .andExpect(status().isUnauthorized());
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────

  /** search 결과가 정확히 expected 사용자들(이름 순 무관, 순서대로)뿐인지 확인한다. */
  private void expectOnly(String key, long caller, String search, long... expected)
      throws Exception {
    var req =
        mvc.perform(
            get("/api/v1/projects/" + key + "/issues/reporters")
                .param("search", search)
                .header("Authorization", bearer(caller)));
    req.andExpect(jsonPath("$.length()").value(expected.length));
    for (int i = 0; i < expected.length; i++) {
      req.andExpect(jsonPath("$[" + i + "].userId").value((int) expected[i]));
    }
  }

  /** 보고자 지정(null 이면 보고자 없음) 이슈 시드. */
  private com.workplace.issue.dto.IssueRow seed(long projectId, int number, Long reporterId) {
    return IssueSeeds.insert(
        issueRepository, dsl, projectId, number, "이슈 " + number, null, "MID", null, reporterId);
  }

  /** 테스트용 USER + USER_ROLE("USER") + 현재 테넌트 ACTIVE 멤버십 삽입. username·이메일은 접미사로 유일화. */
  private long createUser(String name, String username, String kind) {
    String suffix = UUID.randomUUID().toString().substring(0, 6);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, username + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, name)
            .set(USER.EMAIL, suffix + "@example.com")
            .set(USER.KIND, kind)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    return id;
  }

  private String bearer(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
