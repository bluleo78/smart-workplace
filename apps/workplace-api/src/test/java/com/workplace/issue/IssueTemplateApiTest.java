package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;

/**
 * 이슈 템플릿(WP-2310) 통합 테스트 — OWNER 쓰기·구성원 추가(본인 것만 수정·삭제, WP-2355), 기본 템플릿 단일화, 기본 라벨 검증, 유형·라벨 삭제 시
 * 함께 삭제, 유형 목록의 templateCount.
 */
class IssueTemplateApiTest extends IssueComponentTestSupport {

  private String base() {
    return "/api/v1/projects/" + key + "/issue-templates";
  }

  private long typeId(String name) {
    return dsl.fetchOne(
            "SELECT id FROM issue_type_def WHERE project_id = ? AND name = ?", projectId, name)
        .get("id", Long.class);
  }

  private long label(String name) {
    return dsl.fetchOne(
            "INSERT INTO label (project_id, name, color_token) VALUES (?, ?, 'RED') RETURNING id",
            projectId,
            name)
        .get("id", Long.class);
  }

  private ResultActions save(long caller, Map<String, Object> fields) throws Exception {
    var body = new LinkedHashMap<String, Object>();
    body.put("name", "기능 결함");
    body.put("body", "## 재현 절차\n1. ");
    body.putAll(fields);
    return call(post(base()).content(om.writeValueAsString(body)), caller);
  }

  @Test
  void owner_creates_two_templates_first_is_default_with_label_and_priority() throws Exception {
    long bug = typeId("BUG");
    long bugLabel = label("버그");

    JsonNode a =
        json(
            save(
                    ownerId,
                    Map.of("typeId", bug, "defaultPriority", "HIGH", "labelIds", List.of(bugLabel)))
                .andExpect(status().isOk()));
    JsonNode b =
        json(save(ownerId, Map.of("typeId", bug, "name", "성능 결함")).andExpect(status().isOk()));

    assertThat(a.get("isDefault").asBoolean()).isTrue();
    assertThat(a.get("defaultPriority").asText()).isEqualTo("HIGH");
    assertThat(a.get("labels").get(0).get("name").asText()).isEqualTo("버그");
    assertThat(b.get("isDefault").asBoolean()).isFalse();
    assertThat(b.get("position").asInt()).isEqualTo(1);

    JsonNode list = json(call(get(base()), woodyId).andExpect(status().isOk()));
    assertThat(list).hasSize(2);
    assertThat(list.get(0).get("name").asText()).isEqualTo("기능 결함");
  }

  /** 구성원도 템플릿을 만들 수 있고, 응답에 만든 사람과 수정 가능 여부가 실린다(WP-2355). */
  @Test
  void member_can_create_and_response_has_createdBy() throws Exception {
    long bug = typeId("BUG");
    JsonNode created = json(save(woodyId, Map.of("typeId", bug)).andExpect(status().isOk()));
    String woodyUsername =
        dsl.fetchOne("SELECT username FROM \"user\" WHERE id = ?", woodyId)
            .get("username", String.class);
    assertThat(created.get("createdBy").get("username").asText()).isEqualTo(woodyUsername);
    assertThat(created.get("createdBy").get("kind").asText()).isEqualTo("HUMAN");
    assertThat(created.get("createdBy").get("name").asText()).isNotBlank();
    assertThat(created.get("viewerCanManage").asBoolean()).isTrue();
    // 목록(OWNER 시점)에서도 만든 사람이 보이고 OWNER 는 관리할 수 있다.
    JsonNode list = json(call(get(base()), ownerId).andExpect(status().isOk()));
    assertThat(list.get(0).get("createdBy").get("username").asText()).isEqualTo(woodyUsername);
    assertThat(list.get(0).get("viewerCanManage").asBoolean()).isTrue();
  }

  @Test
  void outsider_cannot_create() throws Exception {
    save(outsiderId, Map.of("typeId", typeId("BUG"))).andExpect(status().isForbidden());
  }

  @Test
  void member_cannot_edit_or_delete_others() throws Exception {
    long id = json(save(ownerId, Map.of("typeId", typeId("BUG")))).get("id").asLong();
    call(patch(base() + "/" + id).content("{\"name\":\"x\"}"), woodyId)
        .andExpect(status().isForbidden());
    call(delete(base() + "/" + id), woodyId).andExpect(status().isForbidden());
    JsonNode list = json(call(get(base()), woodyId).andExpect(status().isOk()));
    assertThat(list.get(0).get("viewerCanManage").asBoolean()).isFalse();
  }

  @Test
  void member_can_edit_and_delete_own() throws Exception {
    long id = json(save(woodyId, Map.of("typeId", typeId("BUG")))).get("id").asLong();
    call(patch(base() + "/" + id).content("{\"name\":\"고침\"}"), woodyId).andExpect(status().isOk());
    call(delete(base() + "/" + id), woodyId).andExpect(status().isNoContent());
  }

  @Test
  void owner_can_edit_and_delete_members() throws Exception {
    long id = json(save(woodyId, Map.of("typeId", typeId("BUG")))).get("id").asLong();
    call(patch(base() + "/" + id).content("{\"name\":\"고침\"}"), ownerId).andExpect(status().isOk());
    call(delete(base() + "/" + id), ownerId).andExpect(status().isNoContent());
  }

  /** 기본 템플릿 지정은 OWNER 전용 — 구성원은 켜기·바꾸기 모두 403, 첫 템플릿 자동 기본은 그대로. */
  @Test
  void member_cannot_set_default() throws Exception {
    long bug = typeId("BUG");
    save(woodyId, Map.of("typeId", bug, "isDefault", true)).andExpect(status().isForbidden());
    // 첫 템플릿은 isDefault 를 안 보내도 자동으로 기본이 된다.
    JsonNode first = json(save(woodyId, Map.of("typeId", bug)).andExpect(status().isOk()));
    assertThat(first.get("isDefault").asBoolean()).isTrue();
    long id = first.get("id").asLong();
    // 기본인 본인 템플릿에 isDefault:false 를 보내도(창을 연 사이 기본이 넘어온 경우 등) 403 이 아니라 무시 — 기본 유지.
    JsonNode kept =
        json(
            call(
                    patch(base() + "/" + id)
                        .content(
                            om.writeValueAsString(Map.of("name", "기능 결함", "isDefault", false))),
                    woodyId)
                .andExpect(status().isOk()));
    assertThat(kept.get("isDefault").asBoolean()).isTrue();
    // 같은 값이면 통과(이름만 바꾸는 수정).
    call(
            patch(base() + "/" + id)
                .content(om.writeValueAsString(Map.of("name", "다른 이름", "isDefault", true))),
            woodyId)
        .andExpect(status().isOk());
    // 기본이 아닌 본인 템플릿을 기본으로 올리는 것도 403.
    long second = json(save(woodyId, Map.of("typeId", bug, "name", "둘째"))).get("id").asLong();
    call(
            patch(base() + "/" + second)
                .content(om.writeValueAsString(Map.of("name", "둘째", "isDefault", true))),
            woodyId)
        .andExpect(status().isForbidden());
  }

  @Test
  void member_cannot_reorder() throws Exception {
    long bug = typeId("BUG");
    long id = json(save(woodyId, Map.of("typeId", bug))).get("id").asLong();
    call(
            put(base() + "/order")
                .content(om.writeValueAsString(Map.of("typeId", bug, "ids", List.of(id)))),
            woodyId)
        .andExpect(status().isForbidden());
  }

  /** 만든 사람 기록이 없는(이전 데이터·탈퇴자) 템플릿 — createdBy null, OWNER 만 관리. */
  @Test
  void legacy_null_created_by() throws Exception {
    long id = json(save(woodyId, Map.of("typeId", typeId("BUG")))).get("id").asLong();
    dsl.execute("UPDATE issue_template SET created_by = NULL WHERE id = ?", id);
    JsonNode list = json(call(get(base()), woodyId).andExpect(status().isOk()));
    assertThat(list.get(0).get("createdBy").isNull()).isTrue();
    assertThat(list.get(0).get("viewerCanManage").asBoolean()).isFalse();
    call(patch(base() + "/" + id).content("{\"name\":\"x\"}"), woodyId)
        .andExpect(status().isForbidden());
    call(patch(base() + "/" + id).content("{\"name\":\"x\"}"), ownerId).andExpect(status().isOk());
  }

  @Test
  void making_another_template_default_demotes_the_old_one() throws Exception {
    long bug = typeId("BUG");
    JsonNode first = json(save(ownerId, Map.of("typeId", bug)).andExpect(status().isOk()));
    JsonNode second =
        json(
            save(ownerId, Map.of("typeId", bug, "name", "성능 결함", "isDefault", true))
                .andExpect(status().isOk()));
    assertThat(second.get("isDefault").asBoolean()).isTrue();
    JsonNode list = json(call(get(base() + "?typeId=" + bug), ownerId));
    long defaults = 0;
    for (JsonNode t : list) if (t.get("isDefault").asBoolean()) defaults++;
    assertThat(defaults).isEqualTo(1);
    assertThat(first.get("id").asLong()).isNotEqualTo(second.get("id").asLong());
  }

  @Test
  void duplicate_name_in_same_type_is_409_case_insensitive_but_other_type_is_ok() throws Exception {
    long bug = typeId("BUG");
    save(ownerId, Map.of("typeId", bug, "name", "Crash")).andExpect(status().isOk());
    save(ownerId, Map.of("typeId", bug, "name", "crash")).andExpect(status().isConflict());
    save(ownerId, Map.of("typeId", typeId("TASK"), "name", "Crash")).andExpect(status().isOk());
  }

  @Test
  void label_of_other_project_is_400() throws Exception {
    String otherKey = com.workplace.support.TestFixtures.uniqueProjectKey("IT");
    long otherProject =
        projectService
            .create(
                ownerId,
                new com.workplace.project.dto.CreateProjectRequest(otherKey, "다른", "x", "OPEN"))
            .id();
    long foreign =
        dsl.fetchOne(
                "INSERT INTO label (project_id, name, color_token) VALUES (?, 'x', 'RED') RETURNING id",
                otherProject)
            .get("id", Long.class);
    save(ownerId, Map.of("typeId", typeId("BUG"), "labelIds", List.of(foreign)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void update_replaces_fields_and_labels_and_delete_hands_default_to_next() throws Exception {
    long bug = typeId("BUG");
    long l1 = label("a");
    long l2 = label("b");
    JsonNode first =
        json(
            save(ownerId, Map.of("typeId", bug, "labelIds", List.of(l1)))
                .andExpect(status().isOk()));
    JsonNode second = json(save(ownerId, Map.of("typeId", bug, "name", "두번째")));

    JsonNode updated =
        json(
            call(
                    patch(base() + "/" + first.get("id").asLong())
                        .content(
                            om.writeValueAsString(
                                Map.of("name", "고침", "body", "새 본문", "labelIds", List.of(l2)))),
                    ownerId)
                .andExpect(status().isOk()));
    assertThat(updated.get("name").asText()).isEqualTo("고침");
    assertThat(updated.get("labels")).hasSize(1);
    assertThat(updated.get("labels").get(0).get("name").asText()).isEqualTo("b");
    assertThat(updated.get("isDefault").asBoolean()).isTrue();

    call(delete(base() + "/" + first.get("id").asLong()), ownerId)
        .andExpect(status().isNoContent());
    JsonNode list = json(call(get(base()), ownerId));
    assertThat(list).hasSize(1);
    assertThat(list.get(0).get("id").asLong()).isEqualTo(second.get("id").asLong());
    assertThat(list.get(0).get("isDefault").asBoolean()).isTrue();
  }

  @Test
  void reorder_saves_new_order_and_rejects_partial_lists() throws Exception {
    long bug = typeId("BUG");
    long idA = json(save(ownerId, Map.of("typeId", bug, "name", "A2"))).get("id").asLong();
    long idB = json(save(ownerId, Map.of("typeId", bug, "name", "B"))).get("id").asLong();
    call(
            put(base() + "/order")
                .content(om.writeValueAsString(Map.of("typeId", bug, "ids", List.of(idB)))),
            ownerId)
        .andExpect(status().isConflict());
    // 이 유형 것이 아닌(없는) id 가 섞이면 404.
    call(
            put(base() + "/order")
                .content(
                    om.writeValueAsString(
                        Map.of("typeId", bug, "ids", List.of(idB, idA, 99999999L)))),
            ownerId)
        .andExpect(status().isNotFound());
    JsonNode out =
        json(
            call(
                    put(base() + "/order")
                        .content(
                            om.writeValueAsString(Map.of("typeId", bug, "ids", List.of(idB, idA)))),
                    ownerId)
                .andExpect(status().isOk()));
    assertThat(out.get(0).get("id").asLong()).isEqualTo(idB);
  }

  @Test
  void reorder_with_unknown_type_is_404_and_create_without_type_is_400() throws Exception {
    call(
            put(base() + "/order")
                .content(om.writeValueAsString(Map.of("typeId", 99999999L, "ids", List.of()))),
            ownerId)
        .andExpect(status().isNotFound());
    save(ownerId, Map.of()).andExpect(status().isBadRequest());
  }

  @Test
  void deleting_type_removes_its_templates_and_type_list_shows_count() throws Exception {
    // 사용자 유형을 만들고(OWNER) 템플릿 둘을 단다.
    JsonNode type =
        json(
            call(
                    post("/api/v1/projects/" + key + "/types")
                        .content("{\"name\":\"조사\",\"colorToken\":\"BLUE\",\"icon\":\"Circle\"}"),
                    ownerId)
                .andExpect(status().isOk()));
    long tid = type.get("id").asLong();
    save(ownerId, Map.of("typeId", tid, "name", "t1")).andExpect(status().isOk());
    save(ownerId, Map.of("typeId", tid, "name", "t2")).andExpect(status().isOk());

    JsonNode types = json(call(get("/api/v1/projects/" + key + "/types"), woodyId));
    int count = -1;
    for (JsonNode t : types)
      if (t.get("id").asLong() == tid) count = t.get("templateCount").asInt();
    assertThat(count).isEqualTo(2);

    call(delete("/api/v1/projects/" + key + "/types/" + tid), ownerId)
        .andExpect(status().isNoContent());
    assertThat(
            dsl.fetchOne("SELECT count(*) AS c FROM issue_template WHERE type_id = ?", tid)
                .get("c", Long.class))
        .isZero();
  }

  @Test
  void deleting_label_removes_template_label_link() throws Exception {
    long l = label("지울 라벨");
    long tid =
        json(save(ownerId, Map.of("typeId", typeId("BUG"), "labelIds", List.of(l))))
            .get("id")
            .asLong();
    call(delete("/api/v1/projects/" + key + "/labels/" + l), ownerId)
        .andExpect(status().isNoContent());
    JsonNode t = json(call(get(base()), ownerId)).get(0);
    assertThat(t.get("id").asLong()).isEqualTo(tid);
    assertThat(t.get("labels")).isEmpty();
  }
}
