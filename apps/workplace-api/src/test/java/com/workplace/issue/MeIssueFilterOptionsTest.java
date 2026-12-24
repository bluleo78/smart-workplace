package com.workplace.issue;

import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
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
 * WP-2317: GET /me/issue-filter-options — 「모든 이슈」 이름 칩 선택지 합집합. 이름 중복 제거(라벨·상태), project 교집합, 볼 수
 * 없는 키, 멤버 중복 제거를 본다.
 */
@Transactional
class MeIssueFilterOptionsTest extends IntegrationTestBase {

  @Autowired MeIssuesTestFixtures fx;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired DSLContext dsl;

  private void label(ProjectRef p, String name) {
    dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, p.id())
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "gray")
        .execute();
  }

  private void status(ProjectRef p, String name) {
    int position =
        dsl.select(org.jooq.impl.DSL.max(PROJECT_STATUS.POSITION))
                .from(PROJECT_STATUS)
                .where(PROJECT_STATUS.PROJECT_ID.eq(p.id()))
                .fetchOne(0, Integer.class)
            + 1;
    dsl.insertInto(PROJECT_STATUS)
        .set(PROJECT_STATUS.PROJECT_ID, p.id())
        .set(PROJECT_STATUS.NAME, name)
        .set(PROJECT_STATUS.CATEGORY, "IN_PROGRESS")
        .set(PROJECT_STATUS.POSITION, position)
        .set(PROJECT_STATUS.COLOR, "gray")
        .execute();
  }

  private JsonNode options(long user, String query) throws Exception {
    var res =
        mvc.perform(
                get("/api/v1/me/issue-filter-options" + query)
                    .header(
                        "Authorization",
                        "Bearer " + jwtTokenProvider.generateAccessToken(user, "user-" + user)))
            .andReturn()
            .getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }

  private static List<String> names(JsonNode arr, String field) {
    List<String> out = new ArrayList<>();
    arr.forEach(n -> out.add(n.get(field).asString()));
    return out;
  }

  @Test
  void labels_union_by_name_across_projects() throws Exception {
    long me = fx.loginUser("fo");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    label(a, "버그");
    label(b, "버그");
    label(b, "긴급");
    assertThat(names(options(me, "").get("labels"), "name")).containsExactly("긴급", "버그");
  }

  @Test
  void statuses_dedupe_case_insensitive() throws Exception {
    long me = fx.loginUser("fo");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    status(a, "검토 중");
    status(b, "검토 중");
    status(b, "Review");
    status(a, "review");
    List<String> names = names(options(me, "").get("statuses"), "name");
    assertThat(names.stream().filter(n -> n.equals("검토 중"))).hasSize(1);
    assertThat(names.stream().filter(n -> n.equalsIgnoreCase("review"))).hasSize(1);
    // 대표 표기는 이름 오름차순 첫 표기(대문자가 앞).
    assertThat(names).contains("Review").doesNotContain("review");
  }

  @Test
  void project_param_narrows_scope() throws Exception {
    long me = fx.loginUser("fo");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    label(a, "버그");
    label(b, "긴급");
    var json = options(me, "?project=" + a.key().toLowerCase());
    assertThat(names(json.get("labels"), "name")).containsExactly("버그");
  }

  @Test
  void invisible_project_keys_give_empty_lists() throws Exception {
    long me = fx.loginUser("fo");
    var foreign = fx.twoProjectsOneForeign();
    var json = options(me, "?project=" + foreign.projectCKey());
    assertThat(json.get("labels")).isEmpty();
    assertThat(json.get("statuses")).isEmpty();
    assertThat(json.get("types")).isEmpty();
    assertThat(json.get("members")).isEmpty();
  }

  @Test
  void members_dedupe_by_user_id() throws Exception {
    long me = fx.loginUser("fo");
    fx.project(me, "A");
    fx.project(me, "B");
    var members = options(me, "").get("members");
    assertThat(members).hasSize(1);
    assertThat(members.get(0).get("userId").asLong()).isEqualTo(me);
  }

  @Test
  void types_include_system_types_deduped_by_name() throws Exception {
    long me = fx.loginUser("fo");
    fx.project(me, "A");
    fx.project(me, "B");
    List<String> names = names(options(me, "").get("types"), "name");
    assertThat(names).doesNotHaveDuplicates().isNotEmpty();
  }

  /** WP-3449: 상태 선택지는 프로젝트를 합친 뒤에도 한글 먼저인 이름순이다. */
  @Test
  void statuses_ordered_korean_first() throws Exception {
    long me = fx.loginUser("fo");
    ProjectRef a = fx.project(me, "A");
    // 기본 상태가 섞이지 않게, 넣은 표본 이름만 골라 차례를 본다. 상태 이름은 대소문자만 달라도 겹쳐 Bob 은 뺀다.
    List<String> samples = NameOrderSamples.SORTED_CASE_UNIQUE;
    NameOrderSamples.INPUT_CASE_UNIQUE.forEach(n -> status(a, n));

    assertThat(names(options(me, "").get("statuses"), "name"))
        .filteredOn(samples::contains)
        .containsExactlyElementsOf(samples);
  }
}
