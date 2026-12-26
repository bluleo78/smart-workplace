package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.WORKFLOW_ASSIGNMENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.jooq.DSLContext;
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
 * WP-2230 담당 지정 API — 조회·바꾸기(멱등·검증·권한)·키 옮기기(초안 저장과 한 트랜잭션)·경고(NO_ASSIGNEE·UNUSED·RENAMED_KEY). 요청은
 * 시험 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class WorkflowAssignmentApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;

  private long ownerId;
  private long memberId;
  private long otherId;
  private String key;
  private long projectId;

  /** OWNER·일반 멤버·다른 멤버가 있는 TEAM 프로젝트. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human();
    memberId = human();
    otherId = human();
    key = uniqueProjectKey("WS");
    projectId =
        projectService.create(ownerId, new CreateProjectRequest(key, "지정", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(ownerId, key, new AddMemberRequest(memberId, "MEMBER"));
    projectService.addMember(ownerId, key, new AddMemberRequest(otherId, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 역할 owner(지정 표로만 사람이 정해진다)와 지정 직접 노드 pick 이 있는 정의 — members 를 쓰지 않아 다리가 개입하지 않는다. */
  private static String yaml(String roleKey) {
    return """
    schema: genia/workflow@1
    name: 지정 시험
    roles:
      %s: { name: 주인 }
    nodes:
      start: { type: start }
      pick: { type: human_task, assign: direct, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: %s }, to: pick }
    """
        .formatted(roleKey, roleKey);
  }

  @Test
  @DisplayName("PUT 후 GET 이 같은 지정을 돌려주고, 같은 PUT 을 되풀이해도 결과가 같다(멱등) — 중복 id 는 한 번만")
  void roundTripAndIdempotent() {
    long id = create(yaml("owner"));
    JsonNode first =
        ok(putAssign(id, "ROLE", "owner", List.of(memberId, memberId, otherId)), ownerId);
    JsonNode again = ok(putAssign(id, "ROLE", "owner", List.of(otherId, memberId)), ownerId);

    assertThat(ids(first.get("roles").get(0))).containsExactlyInAnyOrder(memberId, otherId);
    assertThat(again).isEqualTo(first);
    assertThat(ok(get(path(id) + "/assignments"), ownerId)).isEqualTo(first);
    assertThat(dsl.fetchCount(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id)))
        .isEqualTo(2);
    JsonNode role = first.get("roles").get(0);
    assertThat(role.get("key").asString()).isEqualTo("owner");
    assertThat(role.get("unused").asBoolean()).isFalse();
    assertThat(fields(role.get("users").get(0)))
        .containsExactlyInAnyOrder("id", "username", "name", "active");
    // 지정 직접 노드는 YAML 에 있어 지정이 없어도 나오고 NO_ASSIGNEE 경고가 붙는다.
    assertThat(first.get("nodes").get(0).get("key").asString()).isEqualTo("pick");
    assertThat(warnings(first)).containsExactly("NO_ASSIGNEE:pick");
    // WorkflowDetail 에도 같은 요약이 실린다.
    assertThat(ok(get(path(id)), ownerId).get("assignments")).isEqualTo(first);
  }

  @Test
  @DisplayName("NODE 지정도 같은 길로 바꾸고, 빈 목록이면 지운다")
  void nodeAssignAndClear() {
    long id = create(yaml("owner"));
    JsonNode set = ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    assertThat(ids(set.get("nodes").get(0))).containsExactly(memberId);
    JsonNode cleared = ok(putAssign(id, "NODE", "pick", List.of()), ownerId);
    assertThat(ids(cleared.get("nodes").get(0))).isEmpty();
    assertThat(warnings(cleared)).contains("NO_ASSIGNEE:pick");
  }

  @Test
  @DisplayName("구성원이 아닌 사용자·잘못된 kind·빈 key·YAML 에 없는 키는 400 이고 아무것도 바뀌지 않는다")
  void invalidRequests() {
    long id = create(yaml("owner"));
    long stranger = human();
    assertThat(
            expect(putAssign(id, "ROLE", "owner", List.of(stranger)), ownerId, 400)
                .path("errors")
                .path("code")
                .asString(""))
        .isEqualTo("WORKFLOW_ASSIGNMENT_INVALID");
    expect(putAssign(id, "TEAM", "owner", List.of(memberId)), ownerId, 400);
    expect(putAssign(id, "ROLE", " ", List.of(memberId)), ownerId, 400);
    expect(putAssign(id, "ROLE", "ghost", List.of(memberId)), ownerId, 400);
    // pick 은 NODE 키이지 ROLE 키가 아니다.
    expect(putAssign(id, "ROLE", "pick", List.of(memberId)), ownerId, 400);
    assertThat(dsl.fetchCount(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id)))
        .isZero();
  }

  @Test
  @DisplayName("편집 권한이 없는 구성원은 PUT 이 403, GET 은 된다")
  void nonEditorForbidden() {
    long id = create(yaml("owner"));
    expect(putAssign(id, "ROLE", "owner", List.of(memberId)), memberId, 403);
    ok(get(path(id) + "/assignments"), memberId);
    assertThat(dsl.fetchCount(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id)))
        .isZero();
  }

  @Test
  @DisplayName("renames 에 null 원소가 있으면 500 이 아니라 400 이다")
  void renamesNullElement_is400() {
    long id = create(yaml("owner"));
    java.util.List<Map<String, String>> withNull = new java.util.ArrayList<>();
    withNull.add(null);
    expect(putDraft(id, yaml("owner"), withNull), ownerId, 400);
  }

  @Test
  @DisplayName("초안 저장의 renames 가 지정을 새 키로 옮기고 옛 키 행은 사라진다 — 경고도 풀린다")
  void renamesMoveRows() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);

    // 키만 바꾼 저장 전의 조회 — 아직 YAML 이 옛 키다.
    ok(
        putDraft(id, yaml("lead"), List.of(Map.of("kind", "ROLE", "from", "owner", "to", "lead"))),
        ownerId);

    JsonNode view = ok(get(path(id) + "/assignments"), ownerId);
    assertThat(view.get("roles")).hasSize(1);
    assertThat(view.get("roles").get(0).get("key").asString()).isEqualTo("lead");
    assertThat(ids(view.get("roles").get(0))).containsExactly(memberId);
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("owner"))))
        .isZero();
  }

  @Test
  @DisplayName("활성 게시본이 쓰는 옛 키는 초안 저장의 renames 가 옮기지 않고 복사한다 — 게시본의 옛 키 지정이 남는다")
  void renamesOfPublishedKey_copyAndKeepOld() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);

    ok(
        putDraft(id, yaml("lead"), List.of(Map.of("kind", "ROLE", "from", "owner", "to", "lead"))),
        ownerId);

    // 옛 키(게시본이 읽는 키)와 새 키(초안) 모두 같은 사람이 남는다.
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("owner"))))
        .isEqualTo(1);
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("lead"))))
        .isEqualTo(1);
  }

  @Test
  @DisplayName("keepOld 로 남은 옛 키 지정은 다음 게시(옛 버전 실행 없음) 때 정리된다")
  void publishCleansLeftoverOldKey() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);
    ok(
        putDraft(id, yaml("lead"), List.of(Map.of("kind", "ROLE", "from", "owner", "to", "lead"))),
        ownerId);

    ok(post(path(id) + "/publish").content("{}"), ownerId);

    // 새 키만 남고 옛 키 행은 지워진다. 노드 지정은 그대로다.
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("owner"))))
        .isZero();
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("lead"))))
        .isEqualTo(1);
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("pick"))))
        .isEqualTo(1);
  }

  @Test
  @DisplayName("YAML 에서 키를 그냥 지운 매핑은 게시해도 남는다(keepOld 로 남은 옛 키만 정리 대상)")
  void publishKeepsPlainRemovedKey() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);
    // 이름 바꾸기 없이 owner 를 지우고 lead 로 바꾼 YAML 을 저장·게시한다.
    ok(putDraft(id, yaml("lead"), List.of()), ownerId);
    ok(putAssign(id, "ROLE", "lead", List.of(memberId)), ownerId);

    ok(post(path(id) + "/publish").content("{}"), ownerId);

    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("owner"))))
        .isEqualTo(1);
  }

  @Test
  @DisplayName("게시한 모델 JSON 의 memberUsernames 에 지정표 username 이 계속 적힌다(롤링 배포 중 옛 파드 호환)")
  void publishKeepsMemberUsernamesForOldPods() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);

    Object model =
        dsl.fetchValue(
            "select model::text from workflow_version where workflow_id = ? order by version_no desc limit 1",
            id);
    Object username = dsl.fetchValue("select username from \"user\" where id = ?", memberId);

    assertThat(String.valueOf(model)).contains("\"memberUsernames\": [\"" + username + "\"]");
  }

  @Test
  @DisplayName("옮길 새 키에 이미 지정이 있으면 409 로 거절하고 초안도 저장되지 않는다")
  void renameConflictRollsBackDraft() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    // lead 키에 남은 지정을 만들어 둔다(YAML 에 없어도 행은 있을 수 있다).
    insertRow(id, "ROLE", "lead", otherId);
    String before = ok(get(path(id)), ownerId).get("draftYaml").asString();

    JsonNode res =
        expect(
            putDraft(
                id, yaml("lead"), List.of(Map.of("kind", "ROLE", "from", "owner", "to", "lead"))),
            ownerId,
            409);

    assertThat(res.path("errors").path("code").asString(""))
        .isEqualTo("WORKFLOW_ASSIGNMENT_RENAME_CONFLICT");
    assertThat(ok(get(path(id)), ownerId).get("draftYaml").asString()).isEqualTo(before);
    assertThat(
            dsl.select(WORKFLOW_ASSIGNMENT.USER_ID)
                .from(WORKFLOW_ASSIGNMENT)
                .where(
                    WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KEY.eq("owner")))
                .fetch(WORKFLOW_ASSIGNMENT.USER_ID))
        .containsExactly(memberId);
  }

  @Test
  @DisplayName("지정된 사람이 프로젝트를 나가면 warnings 에 NO_ASSIGNEE 가 뜨고 그 사용자는 active:false 다")
  void memberLeaves_noAssignee() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    assertThat(warnings(ok(get(path(id) + "/assignments"), ownerId)))
        .doesNotContain("NO_ASSIGNEE:owner");

    projectService.removeMember(ownerId, key, memberId);
    TenantContext.set(1L);

    JsonNode view = ok(get(path(id) + "/assignments"), ownerId);
    assertThat(warnings(view)).contains("NO_ASSIGNEE:owner");
    assertThat(view.get("roles").get(0).get("users").get(0).get("active").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("YAML 에서 역할을 지워도 지정 행은 남고 GET 이 unused:true 와 UNUSED 경고를 준다 — 지우거나 고칠 수 있다")
  void removedRole_keepsRowsAsUnused() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    // 역할 owner 를 YAML 에서 뺀다(시작 조건·키도 정리).
    ok(
        putDraft(
            id,
            """
            schema: genia/workflow@1
            name: 지정 시험
            roles:
              lead: { name: 다른 역할 }
            nodes:
              start: { type: start }
              pick: { type: human_task, assign: direct, outcomes: { done: { to: end } } }
              end: { type: end }
            start:
              - { when: { assigneeRole: lead }, to: pick }
            """,
            null),
        ownerId);

    JsonNode view = ok(get(path(id) + "/assignments"), ownerId);
    // YAML 의 lead(지정 없음) 다음에 지정만 남은 owner 가 unused 로 붙는다.
    assertThat(view.get("roles")).hasSize(2);
    JsonNode owner = view.get("roles").get(1);
    assertThat(owner.get("key").asString()).isEqualTo("owner");
    assertThat(owner.get("unused").asBoolean()).isTrue();
    assertThat(view.get("roles").get(0).get("unused").asBoolean()).isFalse();
    assertThat(ids(owner)).containsExactly(memberId);
    assertThat(warnings(view)).contains("UNUSED:owner");

    // 안 쓰는 키도 비울 수 있다.
    JsonNode cleared = ok(putAssign(id, "ROLE", "owner", List.of()), ownerId);
    // 지정이 비면 YAML 에 없는 키는 목록에서 사라진다.
    assertThat(cleared.get("roles")).hasSize(1);
    assertThat(cleared.get("roles").get(0).get("key").asString()).isEqualTo("lead");
    assertThat(warnings(cleared)).doesNotContain("UNUSED:owner");

    // 다른 사람이 먼저 비운 것을 낡은 화면에서 또 비워도 400 이 아니라 지금 지정표를 준다(WP-3639).
    JsonNode again = ok(putAssignSeen(id, "ROLE", "owner", List.of(), List.of(memberId)), ownerId);
    assertThat(again).isEqualTo(cleared);
    // 사람을 넣는 것은 여전히 초안에 없는 키라 거절한다.
    expect(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId, 400);
    // 비우는 요청이라도 잘못된 kind 는 거절한다.
    expect(putAssign(id, "TEAM", "owner", List.of()), ownerId, 400);
  }

  @Test
  @DisplayName("옛 키에 지정이 남고 YAML 의 새 키는 비어 있으면 RENAMED_KEY 경고가 뜬다")
  void renamedKeyWarning() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    // renames 없이 키만 바꿔 저장 — 지정이 옛 키에 남는다.
    ok(putDraft(id, yaml("lead"), null), ownerId);

    JsonNode view = ok(get(path(id) + "/assignments"), ownerId);
    assertThat(warnings(view)).contains("UNUSED:owner", "RENAMED_KEY:owner", "NO_ASSIGNEE:lead");
    JsonNode w = null;
    for (JsonNode x : view.get("warnings")) {
      if (x.get("kind").asString().equals("RENAMED_KEY")) {
        w = x;
      }
    }
    assertThat(w.get("message").asString()).contains("renames");
  }

  @Test
  @DisplayName("게시한 뒤에도 PUT 으로 지정을 바꾸면 재게시 없이 반영되고 게시 버전은 그대로다")
  void changeAfterPublishWithoutRepublish() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);

    ok(putAssign(id, "ROLE", "owner", List.of(otherId)), ownerId);

    JsonNode d = ok(get(path(id)), ownerId);
    assertThat(d.get("activeVersion").get("no").asInt()).isEqualTo(1);
    assertThat(ids(d.get("assignments").get("roles").get(0))).containsExactly(otherId);
    assertThat(
            dsl.select(WORKFLOW_ASSIGNMENT.USER_ID)
                .from(WORKFLOW_ASSIGNMENT)
                .where(
                    WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(id).and(WORKFLOW_ASSIGNMENT.KIND.eq("ROLE")))
                .fetch(WORKFLOW_ASSIGNMENT.USER_ID))
        .containsExactly(otherId);
  }

  @Test
  @DisplayName("원본 키에 지정이 없으면 새 키에 지정이 있어도 renames 는 아무것도 바꾸지 않고 초안은 저장된다")
  void renameOfNeverAssignedKey_isNoop() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    String next = yaml("owner").replace("지정 시험", "지정 시험 2");

    ok(
        putDraft(id, next, List.of(Map.of("kind", "ROLE", "from", "ghost", "to", "owner"))),
        ownerId);

    JsonNode d = ok(get(path(id)), ownerId);
    assertThat(d.get("draftYaml").asString()).isEqualTo(next);
    assertThat(ids(d.get("assignments").get("roles").get(0))).containsExactly(memberId);
  }

  @Test
  @DisplayName("켜진 게시 정의의 지정을 바꿔 다른 켜진 정의와 시작 조건이 겹치면 409 이고 지정 행은 그대로다")
  void assignmentChangeCreatingStartOverlap_isRejected() {
    long a = enabledPublished("가 흐름", memberId);
    long b = enabledPublished("나 흐름", otherId);
    int rowsBefore = dsl.fetchCount(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(b));

    JsonNode res = expect(putAssign(b, "ROLE", "owner", List.of(otherId, memberId)), ownerId, 409);

    assertThat(res.path("errors").path("code").asString(""))
        .isEqualTo("WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(dsl.fetchCount(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(b)))
        .isEqualTo(rowsBefore);
    assertThat(ids(ok(get(path(b) + "/assignments"), ownerId).get("roles").get(0)))
        .containsExactly(otherId);

    // 겹치지 않는 변경(둘 다 아닌 새 사람)은 된다.
    ok(putAssign(b, "ROLE", "owner", List.of(otherId, ownerId)), ownerId);
    assertThat(a).isNotEqualTo(b);
  }

  @Test
  @DisplayName("renames 로 담당이 옮겨져 겹치게 되는 저장도 409 이고 초안·지정은 그대로다")
  void renameCreatingStartOverlap_isRejected() {
    enabledPublished("가 흐름", memberId);
    long b = enabledPublished("나 흐름", otherId);
    // b 의 owner 지정(other)을 비우고 YAML 에 없던 lead 에 memberId 를 둔 채 lead→owner 로 옮기면 owner 가 member 로
    // 겹친다.
    insertRow(b, "ROLE", "lead", memberId);
    ok(putAssign(b, "ROLE", "owner", List.of()), ownerId);
    String before = ok(get(path(b)), ownerId).get("draftYaml").asString();

    JsonNode res =
        expect(
            putDraft(
                b,
                before.replace("지정 시험", "바뀜"),
                List.of(Map.of("kind", "ROLE", "from", "lead", "to", "owner"))),
            ownerId,
            409);

    assertThat(res.path("errors").path("code").asString(""))
        .isEqualTo("WORKFLOW_START_CONDITION_OVERLAP");
    assertThat(ok(get(path(b)), ownerId).get("draftYaml").asString()).isEqualTo(before);
    assertThat(
            dsl.fetchCount(
                WORKFLOW_ASSIGNMENT,
                WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(b).and(WORKFLOW_ASSIGNMENT.KEY.eq("lead"))))
        .isEqualTo(1);
  }

  @Test
  @DisplayName("꺼진 정의나 게시 전 정의의 지정 변경은 겹쳐도 막히지 않는다")
  void disabledOrUnpublished_notBlocked() {
    enabledPublished("가 흐름", memberId);
    // 게시했지만 꺼진 정의
    long off = create(yaml("owner"));
    ok(putAssign(off, "ROLE", "owner", List.of(otherId)), ownerId);
    ok(putAssign(off, "NODE", "pick", List.of(otherId)), ownerId);
    ok(post(path(off) + "/publish").content("{}"), ownerId);
    // 게시 전 정의
    long draft = create(yaml("owner"));

    ok(putAssign(off, "ROLE", "owner", List.of(otherId, memberId)), ownerId);
    ok(putAssign(draft, "ROLE", "owner", List.of(memberId)), ownerId);
  }

  // ───────────────────── 기준 담당 비교(WP-3639) ─────────────────────

  @Test
  @DisplayName("화면이 본 뒤 다른 사람이 담당을 넣었으면 409 이고 그 담당은 덮이지 않는다 — 역할·노드 모두")
  void staleExpected_conflict() {
    long id = create(yaml("owner"));
    for (var target : List.of(List.of("ROLE", "owner"), List.of("NODE", "pick"))) {
      String kind = target.get(0);
      String k = target.get(1);
      ok(putAssign(id, kind, k, List.of(memberId)), ownerId);

      JsonNode res = expect(putAssignSeen(id, kind, k, List.of(otherId), List.of()), ownerId, 409);

      assertThat(res.path("errors").path("code").asString(""))
          .isEqualTo("WORKFLOW_ASSIGNMENT_CONFLICT");
      JsonNode view = ok(get(path(id) + "/assignments"), ownerId);
      assertThat(ids(view.get(kind.equals("ROLE") ? "roles" : "nodes").get(0)))
          .containsExactly(memberId);
    }
  }

  @Test
  @DisplayName("그사이 다른 사람이 담당을 뺐으면 409 이고 뺀 사람이 되살아나지 않는다")
  void staleExpected_removedByOther_conflict() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId, otherId)), ownerId);
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);

    JsonNode res =
        expect(
            putAssignSeen(
                id,
                "ROLE",
                "owner",
                List.of(memberId, otherId, ownerId),
                List.of(memberId, otherId)),
            ownerId,
            409);

    assertThat(res.path("errors").path("code").asString(""))
        .isEqualTo("WORKFLOW_ASSIGNMENT_CONFLICT");
    assertThat(ids(ok(get(path(id) + "/assignments"), ownerId).get("roles").get(0)))
        .containsExactly(memberId);
  }

  @Test
  @DisplayName("본 담당이 지금과 같으면 저장된다 — 중복·순서는 따지지 않고, 다른 키의 변경은 충돌이 아니다")
  void freshExpected_ok() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);
    ok(
        putAssignSeen(id, "ROLE", "owner", List.of(memberId, otherId), List.of(memberId, memberId)),
        ownerId);

    ok(putAssign(id, "NODE", "pick", List.of(memberId)), ownerId);
    JsonNode view =
        ok(
            putAssignSeen(id, "ROLE", "owner", List.of(otherId), List.of(otherId, memberId)),
            ownerId);

    assertThat(ids(view.get("roles").get(0))).containsExactly(otherId);
    assertThat(ids(view.get("nodes").get(0))).containsExactly(memberId);
  }

  @Test
  @DisplayName("본 담당이 낡았어도 지금 담당이 요청 값과 같으면 성공한다(응답을 잃고 다시 보낸 요청)")
  void staleExpected_sameResult_ok() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId)), ownerId);

    JsonNode view = ok(putAssignSeen(id, "ROLE", "owner", List.of(memberId), List.of()), ownerId);

    assertThat(ids(view.get("roles").get(0))).containsExactly(memberId);
  }

  @Test
  @DisplayName("담당 중 프로젝트를 나간 사람까지 본 목록은 충돌이 아니다")
  void expectedIncludesLeftMember_ok() {
    long id = create(yaml("owner"));
    ok(putAssign(id, "ROLE", "owner", List.of(memberId, otherId)), ownerId);
    projectService.removeMember(ownerId, key, memberId);
    TenantContext.set(1L);

    JsonNode view =
        ok(
            putAssignSeen(
                id, "ROLE", "owner", List.of(otherId, ownerId), List.of(memberId, otherId)),
            ownerId);

    // 요청 값이 지금 담당과 달라, 나간 사람을 빼고 비교하면 409 가 된다.
    assertThat(ids(view.get("roles").get(0))).containsExactlyInAnyOrder(otherId, ownerId);
  }

  // ───────────────────────── 보조 ─────────────────────────

  private MockHttpServletRequestBuilder putAssignSeen(
      long id, String kind, String k, List<Long> users, List<Long> expected) {
    return put(path(id) + "/assignments")
        .content(body("kind", kind, "key", k, "userIds", users, "expectedUserIds", expected));
  }

  /** 그 사람을 owner 역할·pick 노드로 지정해 게시하고 켠 정의(기본 트리거: 담당 지정 시작). */
  private long enabledPublished(String name, long person) {
    long id =
        expect(
                post(API + "/projects/" + projectId + "/workflows")
                    .content(body("name", name, "yaml", yaml("owner"))),
                ownerId,
                201)
            .get("id")
            .asLong();
    ok(putAssign(id, "ROLE", "owner", List.of(person)), ownerId);
    ok(putAssign(id, "NODE", "pick", List.of(person)), ownerId);
    ok(post(path(id) + "/publish").content("{}"), ownerId);
    ok(patch(path(id)).content(body("enabled", true)), ownerId);
    return id;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private long create(String yaml) {
    return expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(body("name", "지정 " + System.nanoTime(), "yaml", yaml)),
            ownerId,
            201)
        .get("id")
        .asLong();
  }

  private void insertRow(long wf, String kind, String k, long userId) {
    long tenant = 1L;
    dsl.insertInto(WORKFLOW_ASSIGNMENT)
        .set(WORKFLOW_ASSIGNMENT.TENANT_ID, tenant)
        .set(WORKFLOW_ASSIGNMENT.WORKFLOW_ID, wf)
        .set(WORKFLOW_ASSIGNMENT.KIND, kind)
        .set(WORKFLOW_ASSIGNMENT.KEY, k)
        .set(WORKFLOW_ASSIGNMENT.USER_ID, userId)
        .execute();
  }

  private static String path(long id) {
    return API + "/workflows/" + id;
  }

  private MockHttpServletRequestBuilder putAssign(
      long id, String kind, String k, List<Long> users) {
    return put(path(id) + "/assignments").content(body("kind", kind, "key", k, "userIds", users));
  }

  private MockHttpServletRequestBuilder putDraft(
      long id, String yaml, List<Map<String, String>> renames) {
    return put(path(id) + "/draft").content(body("yaml", yaml, "renames", renames));
  }

  /** 항목의 사용자 id 들. */
  private static Set<Long> ids(JsonNode entry) {
    Set<Long> out = new java.util.LinkedHashSet<>();
    entry.get("users").forEach(u -> out.add(u.get("id").asLong()));
    return out;
  }

  /** 경고를 "종류:키" 글로. */
  private static List<String> warnings(JsonNode view) {
    List<String> out = new ArrayList<>();
    view.get("warnings")
        .forEach(w -> out.add(w.get("kind").asString() + ":" + w.get("key").asString()));
    return out;
  }

  private static List<String> fields(JsonNode node) {
    return new ArrayList<>(node.propertyNames());
  }

  private String body(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return expect(req, caller, 200);
  }

  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      if (e instanceof RuntimeException r) {
        throw r;
      }
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
