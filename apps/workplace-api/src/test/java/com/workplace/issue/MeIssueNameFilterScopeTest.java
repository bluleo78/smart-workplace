package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_LABEL;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.PROJECT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2317 최종 리뷰: /me/issues 의 label 은 CSV 한 값이고 토큰마다 AND 그룹이다(여러 프로젝트의 같은 이름은 그룹 안 OR). 이름 해석 범위는
 * 선택지와 같다 — 멤버 프로젝트 + OPEN 프로젝트에 내가 올린 이슈가 있는 프로젝트.
 */
@Transactional
class MeIssueNameFilterScopeTest extends IntegrationTestBase {

  @Autowired MeIssuesTestFixtures fx;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired DSLContext dsl;
  @Autowired IssueRepository issueRepository;

  private long label(ProjectRef p, String name) {
    return dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, p.id())
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "gray")
        .returning(LABEL.ID)
        .fetchOne()
        .getId();
  }

  /** 이슈를 만들어 라벨을 붙인다 — 새 이슈 id. */
  private long issue(ProjectRef p, int number, long reporter, long... labelIds) {
    long id =
        IssueSeeds.insert(
                issueRepository, dsl, p.id(), number, "t" + number, null, "MID", null, reporter)
            .id();
    for (long l : labelIds) {
      dsl.insertInto(ISSUE_LABEL)
          .set(ISSUE_LABEL.ISSUE_ID, id)
          .set(ISSUE_LABEL.LABEL_ID, l)
          .execute();
    }
    return id;
  }

  private JsonNode get200(long user, String url) throws Exception {
    var res =
        mvc.perform(
                get(url)
                    .header(
                        "Authorization",
                        "Bearer " + jwtTokenProvider.generateAccessToken(user, "user-" + user)))
            .andReturn()
            .getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }

  private static List<Long> ids(JsonNode page) {
    List<Long> out = new ArrayList<>();
    page.get("items").forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  @Test
  void label_csv_is_and_across_projects() throws Exception {
    long me = fx.loginUser("ln");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    long aBug = label(a, "버그");
    long aUx = label(a, "UX");
    long bBug = label(b, "버그");
    long bUx = label(b, "UX");
    long both = issue(a, 1, me, aBug, aUx);
    issue(a, 2, me, aBug);
    long bothB = issue(b, 1, me, bBug, bUx);
    issue(b, 2, me, bUx);
    // 다른 쪽 프로젝트의 같은 이름 라벨은 그룹 안 OR — 이슈마다 자기 프로젝트의 두 라벨을 모두 가져야 통과한다.
    var page = get200(me, "/api/v1/me/issues?label=" + "버그,UX");
    assertThat(ids(page)).containsExactlyInAnyOrder(both, bothB);
    // 이름과 id 토큰 섞기 — id 토큰도 같은 AND 그룹으로 읽힌다.
    var mixed = get200(me, "/api/v1/me/issues?label=" + aBug + ",UX");
    assertThat(ids(mixed)).containsExactlyInAnyOrder(both);
  }

  @Test
  void open_project_label_name_resolves_for_reporter_and_is_offered() throws Exception {
    long me = fx.loginUser("ln");
    long owner = fx.loginUser("ow");
    ProjectRef open = fx.project(owner, "O");
    dsl.update(PROJECT).set(PROJECT.TYPE, "OPEN").where(PROJECT.ID.eq(open.id())).execute();
    long only = label(open, "오직여기");
    long mine = issue(open, 1, me, only);
    issue(open, 2, owner, only);
    // 비멤버지만 내가 올린 이슈가 있는 OPEN 프로젝트 — 선택지에 이름이 있고, 그 이름으로 걸러도 400 이 아니다.
    var options = get200(me, "/api/v1/me/issue-filter-options");
    List<String> names = new ArrayList<>();
    options.get("labels").forEach(n -> names.add(n.get("name").asString()));
    assertThat(names).contains("오직여기");
    var page = get200(me, "/api/v1/me/issues?label=" + "오직여기");
    assertThat(ids(page)).containsExactly(mine);
    assertThat(dsl.fetchCount(ISSUE, ISSUE.ID.eq(mine))).isEqualTo(1);
  }
}
