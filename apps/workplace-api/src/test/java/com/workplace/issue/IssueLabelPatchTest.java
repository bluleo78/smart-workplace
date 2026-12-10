package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.outbound.IssueLabelsAddedEvent;
import com.workplace.issue.service.IssueService;
import com.workplace.label.repository.LabelRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2642 라벨 증분 PATCH — 편집기가 열 때 본 집합이 아니라 바꾼 것(add/remove)만 보내므로, 그사이 다른 세션이 붙인 라벨이 남는지·400 두
 * 경우·no-op 이력 없음·이름 라벨·권한(403)을 본다.
 */
@Transactional
@RecordApplicationEvents
class IssueLabelPatchTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired LabelRepository labelRepository;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired ApplicationEvents events;

  private long user;
  private long projectId;
  private String key;
  private long issueId;
  private long labelA;
  private long labelB;
  private long labelC;

  /** 이슈 1번과 라벨 A·B·C 가 있는 프로젝트. */
  @BeforeEach
  void setUp() {
    user = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, user, "USER");
    TestFixtures.activeMemberOfCurrentTenant(dsl, user);
    key = uniqueProjectKey("LP");
    projectId = projectService.create(user, new CreateProjectRequest(key, "P", "x")).id();
    issueId =
        issueService
            .create(
                user,
                key,
                new CreateIssueRequest(
                    "t", null, null, null, null, null, null, null, null, null, null, null))
            .id();
    labelA = labelRepository.insert(projectId, "A", "GRAY", user).id();
    labelB = labelRepository.insert(projectId, "B", "GRAY", user).id();
    labelC = labelRepository.insert(projectId, "C", "GRAY", user).id();
  }

  @Test
  @DisplayName("열어 둔 사이 다른 세션이 붙인 라벨은 add 해도 남는다")
  void add_keeps_labels_attached_meanwhile() throws Exception {
    send(put(url()), user, Map.of("labelIds", List.of(labelA)), 200); // 다른 세션이 A 를 붙임

    JsonNode res = send(patch(url()), user, body(List.of(labelB), List.of(), null), 200);

    assertThat(names(res)).containsExactlyInAnyOrder("A", "B");
  }

  @Test
  @DisplayName("remove 는 그 라벨만 떼고 나머지는 남는다")
  void remove_only_removes_that_label() throws Exception {
    send(put(url()), user, Map.of("labelIds", List.of(labelA, labelB)), 200);

    JsonNode res = send(patch(url()), user, body(List.of(labelC), List.of(labelA), null), 200);

    assertThat(names(res)).containsExactlyInAnyOrder("B", "C");
  }

  @Test
  @DisplayName("add 와 remove 에 같은 id 가 있으면 400")
  void same_id_in_add_and_remove_is_400() throws Exception {
    send(patch(url()), user, body(List.of(labelA), List.of(labelA), null), 400);
  }

  @Test
  @DisplayName("addNames 원소가 null 이면 400 — 이름 없는 라벨은 만들 수 없다")
  void null_add_name_is_400() throws Exception {
    send(
        patch(url()),
        user,
        body(List.of(), List.of(), java.util.Collections.singletonList(null)),
        400);
    assertThat(labelsOf()).isEmpty();
  }

  @Test
  @DisplayName("다른 프로젝트 라벨 id 를 add 하면 400 — PUT 과 같다")
  void other_project_label_is_400() throws Exception {
    String otherKey = uniqueProjectKey("LQ");
    long otherProject =
        projectService.create(user, new CreateProjectRequest(otherKey, "Q", "x")).id();
    long foreign = labelRepository.insert(otherProject, "F", "GRAY", user).id();

    send(patch(url()), user, body(List.of(foreign), List.of(), null), 400);
    assertThat(labelsOf()).isEmpty();
  }

  @Test
  @DisplayName("이미 있는 라벨 add·없는 라벨 remove 는 200 이고 이력·이벤트가 남지 않는다")
  void noop_leaves_no_history() throws Exception {
    send(put(url()), user, Map.of("labelIds", List.of(labelA)), 200);
    int history = historyCount();
    int addedEvents = (int) events.stream(IssueLabelsAddedEvent.class).count();

    JsonNode res = send(patch(url()), user, body(List.of(labelA), List.of(labelB), null), 200);

    assertThat(names(res)).containsExactly("A");
    assertThat(historyCount()).isEqualTo(history);
    assertThat(events.stream(IssueLabelsAddedEvent.class).count()).isEqualTo(addedEvents);
  }

  @Test
  @DisplayName("둘 다 비면 아무것도 하지 않고 지금 목록을 돌려준다")
  void empty_returns_current() throws Exception {
    send(put(url()), user, Map.of("labelIds", List.of(labelA)), 200);
    int history = historyCount();

    JsonNode res = send(patch(url()), user, body(List.of(), List.of(), null), 200);

    assertThat(names(res)).containsExactly("A");
    assertThat(historyCount()).isEqualTo(history);
  }

  @Test
  @DisplayName("addNames 는 없으면 만들고, 이력 1건·IssueLabelsAddedEvent 가 난다")
  void add_names_creates_and_records() throws Exception {
    send(put(url()), user, Map.of("labelIds", List.of(labelA)), 200);
    int history = historyCount();

    JsonNode res = send(patch(url()), user, body(List.of(), List.of(), List.of("신규")), 200);

    assertThat(names(res)).containsExactlyInAnyOrder("A", "신규");
    assertThat(dsl.fetchCount(LABEL, LABEL.PROJECT_ID.eq(projectId).and(LABEL.NAME.eq("신규"))))
        .isEqualTo(1);
    assertThat(historyCount()).isEqualTo(history + 1);
    assertThat(events.stream(IssueLabelsAddedEvent.class).count()).isGreaterThanOrEqualTo(1);
  }

  @Test
  @DisplayName("비구성원은 PUT 과 같은 응답(보이지 않는 프로젝트라 404)")
  void non_member_is_hidden_404() throws Exception {
    long outsider = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, outsider, "USER");
    TestFixtures.activeMemberOfCurrentTenant(dsl, outsider);

    send(patch(url()), outsider, body(List.of(labelA), List.of(), null), 404);
  }

  @Test
  @DisplayName("issue:write 없는 구성원은 403")
  void without_write_permission_is_403() throws Exception {
    long reader = TestFixtures.createHuman(dsl); // 역할 없음 — issue:write 없음
    TestFixtures.activeMemberOfCurrentTenant(dsl, reader);
    memberRepository.insert(projectId, reader, "MEMBER");

    send(patch(url()), reader, body(List.of(labelA), List.of(), null), 403);
  }

  @Test
  @DisplayName("addNames 에 null 원소가 있으면 400 이고 errors['addNames[0]'] 로 알린다 (WP-2657)")
  void add_names_null_element_is_400() throws Exception {
    MvcResult r =
        mvc.perform(
                patch(url())
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(
                        "Authorization", "Bearer " + jwt.generateAccessToken(user, "u-" + user, 1L))
                    .content("{\"addNames\":[null]}"))
            .andReturn();
    String text = r.getResponse().getContentAsString(StandardCharsets.UTF_8);

    assertThat(r.getResponse().getStatus()).as("%s", text).isEqualTo(400);
    assertThat(om.readTree(text).get("errors").has("addNames[0]")).as("%s", text).isTrue();
  }

  private String url() {
    return "/api/v1/projects/" + key + "/issues/1/labels";
  }

  private Map<String, Object> body(List<Long> add, List<Long> remove, List<String> addNames) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("add", add);
    m.put("remove", remove);
    if (addNames != null) m.put("addNames", addNames);
    return m;
  }

  private JsonNode send(
      org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder req,
      long caller,
      Map<String, Object> content,
      int status)
      throws Exception {
    req.contentType(MediaType.APPLICATION_JSON)
        .header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .content(om.writeValueAsString(content));
    MvcResult r = mvc.perform(req).andReturn();
    String text = r.getResponse().getContentAsString(StandardCharsets.UTF_8);
    assertThat(r.getResponse().getStatus()).as("%s", text).isEqualTo(status);
    return text.isBlank() ? null : om.readTree(text);
  }

  private static List<String> names(JsonNode array) {
    List<String> out = new ArrayList<>();
    array.forEach(n -> out.add(n.get("name").asString()));
    return out;
  }

  private List<Long> labelsOf() {
    return labelRepository.findByIds(List.of(labelA, labelB, labelC)).isEmpty()
        ? List.of()
        : dsl.select(com.workplace.jooq.Tables.ISSUE_LABEL.LABEL_ID)
            .from(com.workplace.jooq.Tables.ISSUE_LABEL)
            .where(com.workplace.jooq.Tables.ISSUE_LABEL.ISSUE_ID.eq(issueId))
            .fetch(com.workplace.jooq.Tables.ISSUE_LABEL.LABEL_ID);
  }

  private int historyCount() {
    return dsl.fetchCount(
        ISSUE_HISTORY,
        ISSUE_HISTORY.ISSUE_ID.eq(issueId).and(ISSUE_HISTORY.EVENT_TYPE.eq("LABELS_CHANGED")));
  }
}
