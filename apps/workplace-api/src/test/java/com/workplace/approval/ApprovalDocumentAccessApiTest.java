package com.workplace.approval;

import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3190 결재 열람 권한·목록함·상세의 내 동작 — 사람별 단건·목록 열람, box 별 소속, 다른 회사 문서 404(RLS), myActions,
 * currentApproverUnavailable, 쪽 크기 상한을 확인한다.
 */
@Transactional
class ApprovalDocumentAccessApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApprovalDocumentRepository documentRepository;

  private long drafter;
  private long a;
  private long b;
  private long ref;
  private long deptMate;
  private long upperDept;
  private long admin;
  private long deptId;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    a = member();
    b = member();
    ref = member();
    deptMate = member();
    upperDept = member();
    admin = member();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    long parent = group("상위-" + drafter, null);
    deptId = group("개발-" + drafter, parent);
    join(deptId, drafter);
    join(deptId, deptMate);
    join(parent, upperDept);
    formId =
        formRepository
            .insert(
                drafter,
                "열람 양식",
                "",
                "",
                List.of(new FormField("memo", "메모", FieldType.TEXT, true, List.of(), "")),
                new DefaultLine(true, List.of()),
                true,
                99)
            .id();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 사람별_열람_권한_단건과_목록() throws Exception {
    long inProgress = submitted(step("APPROVAL", a), step("AGREEMENT", b), step("REFERENCE", ref));
    // 진행 중 — 기안자·결재선 사람(결재·합의·참조)만. 같은 부서·상위 부서·관리자(결재선 밖)는 404.
    for (long who : new long[] {drafter, a, b, ref}) {
      call(get(DOCS + "/" + inProgress), who).andExpect(status().isOk());
    }
    for (long who : new long[] {deptMate, upperDept, admin}) {
      call(get(DOCS + "/" + inProgress), who).andExpect(status().isNotFound());
      assertThat(ids(list(who, "REFERENCE"))).doesNotContain(inProgress);
    }
    assertThat(ids(list(ref, "REFERENCE"))).contains(inProgress);

    // 완료(APPROVED) — 같은 직접 부서 사람은 열람, 상위 부서·관리자는 여전히 404.
    long done = submitted(step("APPROVAL", a));
    act(done, "approve", a, 1, null).andExpect(status().isOk());
    call(get(DOCS + "/" + done), deptMate).andExpect(status().isOk());
    call(get(DOCS + "/" + done), upperDept).andExpect(status().isNotFound());
    call(get(DOCS + "/" + done), admin).andExpect(status().isNotFound());

    // 남의 임시 저장 — 결재선에 넣어도(상신 전) 404.
    long draft = createDraft(step("APPROVAL", a));
    call(get(DOCS + "/" + draft), a).andExpect(status().isNotFound());
    call(get(DOCS + "/" + draft), drafter).andExpect(status().isOk());
  }

  @Test
  void box_마다_들어갈_문서와_안_들어갈_문서() throws Exception {
    long d1 = submitted(step("APPROVAL", a), step("APPROVAL", b), step("REFERENCE", ref));
    long draft = createDraft(step("APPROVAL", a));

    // a 차례 — a 는 PENDING, b 는 UPCOMING, ref 는 REFERENCE.
    assertThat(ids(list(a, "PENDING"))).containsExactly(d1);
    assertThat(ids(list(a, "UPCOMING"))).isEmpty();
    assertThat(ids(list(b, "PENDING"))).isEmpty();
    assertThat(ids(list(b, "UPCOMING"))).containsExactly(d1);
    assertThat(ids(list(ref, "REFERENCE"))).containsExactly(d1);
    assertThat(ids(list(ref, "PENDING"))).isEmpty();
    assertThat(ids(list(drafter, "MY_IN_PROGRESS"))).containsExactly(d1);
    assertThat(ids(list(drafter, "MY_DRAFTS"))).containsExactly(draft);
    assertThat(ids(list(a, "DONE"))).isEmpty();

    act(d1, "approve", a, 1, null).andExpect(status().isOk());
    assertThat(ids(list(a, "DONE"))).containsExactly(d1);
    assertThat(ids(list(a, "PENDING"))).isEmpty();
    assertThat(ids(list(b, "PENDING"))).containsExactly(d1);
    assertThat(ids(list(b, "UPCOMING"))).isEmpty();

    // 진행 n/m 은 참조를 뺀 단계 기준.
    JsonNode item = list(drafter, "MY_IN_PROGRESS").get("items").get(0);
    assertThat(item.get("doneSteps").asInt()).isEqualTo(1);
    assertThat(item.get("totalSteps").asInt()).isEqualTo(2);
    assertThat(item.get("formName").asText()).isEqualTo("열람 양식");
    assertThat(item.get("drafterName").asText()).isNotBlank();

    act(d1, "approve", b, 2, null).andExpect(status().isOk());
    assertThat(ids(list(drafter, "MY_APPROVED"))).containsExactly(d1);
    assertThat(ids(list(drafter, "MY_IN_PROGRESS"))).isEmpty();

    long rej = submitted(step("APPROVAL", a));
    act(rej, "reject", a, 1, "사유").andExpect(status().isOk());
    assertThat(ids(list(drafter, "MY_REJECTED"))).containsExactly(rej);
    assertThat(ids(list(a, "DONE"))).contains(rej, d1);

    long wd = submitted(step("APPROVAL", a));
    act(wd, "withdraw", drafter, 1, null).andExpect(status().isOk());
    assertThat(ids(list(drafter, "MY_WITHDRAWN"))).containsExactly(wd);
    assertThat(ids(list(a, "PENDING"))).doesNotContain(wd);

    call(get(DOCS + "?box=NOPE"), drafter).andExpect(status().isBadRequest());
  }

  @Test
  void 다른_회사_문서는_단건과_처리_모두_404() throws Exception {
    long otherTenant = TestFixtures.createTenant(dsl, "ACTIVE");
    TenantContext.set(otherTenant);
    long foreignUser = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, foreignUser, otherTenant);
    long foreignForm =
        formRepository
            .insert(
                foreignUser, "타사 양식", "", "", List.of(), new DefaultLine(true, List.of()), true, 99)
            .id();
    long foreignDoc =
        documentRepository.insertDraft(foreignUser, foreignForm, "t", "b", Map.of(), false, null);
    TenantContext.set(1L);

    call(get(DOCS + "/" + foreignDoc), drafter).andExpect(status().isNotFound());
    act(foreignDoc, "approve", drafter, 0, null).andExpect(status().isNotFound());
    call(delete(DOCS + "/" + foreignDoc + "?version=0"), drafter).andExpect(status().isNotFound());
  }

  @Test
  void pending_list_has_my_turn_kind() throws Exception {
    long d1 = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    // 차례인 합의자 a 의 받은 함 행 — 종류 AGREEMENT. 기안자의 기안함 행·차례 아닌 b 의 예정함 행은 null.
    assertThat(list(a, "PENDING").get("items").get(0).get("myTurnKind").asText())
        .isEqualTo("AGREEMENT");
    assertThat(list(drafter, "MY_IN_PROGRESS").get("items").get(0).get("myTurnKind").isNull())
        .isTrue();
    assertThat(list(b, "UPCOMING").get("items").get(0).get("myTurnKind").isNull()).isTrue();
    // 차례가 b 로 넘어가면 b 는 APPROVAL, a 의 완료함 행은 null.
    act(d1, "agree", a, 1, null).andExpect(status().isOk());
    assertThat(list(b, "PENDING").get("items").get(0).get("myTurnKind").asText())
        .isEqualTo("APPROVAL");
    assertThat(list(a, "DONE").get("items").get(0).get("myTurnKind").isNull()).isTrue();
  }

  @Test
  void myActions_는_역할과_상태에_맞는다() throws Exception {
    long draft = createDraft(step("APPROVAL", a));
    assertThat(actions(draft, drafter)).containsExactly("EDIT", "DELETE", "SUBMIT");

    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b), step("REFERENCE", ref));
    assertThat(actions(id, a)).containsExactlyInAnyOrder("AGREE", "DISAGREE", "HOLD");
    // 합의자의 부정은 반려가 아니라 반대다.
    assertThat(actions(id, a)).doesNotContain("REJECT");
    assertThat(actions(id, b)).isEmpty();
    assertThat(actions(id, ref)).isEmpty();
    assertThat(actions(id, drafter)).containsExactly("WITHDRAW");

    act(id, "agree", a, 1, null).andExpect(status().isOk());
    assertThat(actions(id, a)).isEmpty();
    assertThat(actions(id, b)).containsExactlyInAnyOrder("APPROVE", "REJECT", "HOLD");
    // 첫 동의 뒤에는 회수할 수 없다.
    assertThat(actions(id, drafter)).isEmpty();

    act(id, "reject", b, 2, "다시").andExpect(status().isOk());
    assertThat(actions(id, drafter)).containsExactly("REDRAFT");
    assertThat(actions(id, b)).isEmpty();

    long wd = submitted(step("APPROVAL", a));
    act(wd, "withdraw", drafter, 1, null).andExpect(status().isOk());
    assertThat(actions(wd, drafter)).containsExactly("REDRAFT");

    long ok = submitted(step("APPROVAL", a));
    act(ok, "approve", a, 1, null).andExpect(status().isOk());
    assertThat(actions(ok, drafter)).isEmpty();
  }

  @Test
  void 차례인_결재자가_정지되면_currentApproverUnavailable() throws Exception {
    long id = submitted(step("APPROVAL", a));
    call(get(DOCS + "/" + id), drafter)
        .andExpect(jsonPath("$.currentApproverUnavailable").value(false));

    TestFixtures.suspendMember(dsl, a, 1L);
    call(get(DOCS + "/" + id), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.currentApproverUnavailable").value(true))
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"));
  }

  @Test
  void 임시_저장_결재선에_본인을_참조로_넣어도_참조함에_DRAFT_가_없다() throws Exception {
    long draft = createDraft(step("APPROVAL", a), step("REFERENCE", drafter));
    assertThat(ids(list(drafter, "REFERENCE"))).doesNotContain(draft);
    assertThat(ids(list(drafter, "MY_DRAFTS"))).contains(draft);
  }

  @Test
  void 쪽_크기는_100을_넘지_않는다() throws Exception {
    createDraft(step("APPROVAL", a));
    call(get(DOCS + "?box=MY_DRAFTS&size=500"), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.size").value(100))
        .andExpect(jsonPath("$.total").value(1));
    call(get(DOCS + "?box=MY_DRAFTS"), drafter).andExpect(jsonPath("$.size").value(20));
  }

  // ---- 도우미 ----

  private List<String> actions(long id, long caller) throws Exception {
    List<String> out = new ArrayList<>();
    json(call(get(DOCS + "/" + id), caller)).get("myActions").forEach(n -> out.add(n.asText()));
    return out;
  }

  private JsonNode list(long caller, String box) throws Exception {
    return json(call(get(DOCS + "?box=" + box), caller).andExpect(status().isOk()));
  }

  private List<Long> ids(JsonNode page) {
    List<Long> out = new ArrayList<>();
    page.get("items").forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  private long group(String name, Long parentId) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name)
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.PARENT_ID, parentId)
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  private void join(long groupId, long userId) {
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, userId)
        .execute();
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 결재선을 넣어 임시 저장한 문서(기안 부서 = deptId, version 0). */
  @SafeVarargs
  private long createDraft(Map<String, Object>... line) throws Exception {
    return json(call(post(DOCS).content(om.writeValueAsString(body(line))), drafter))
        .get("id")
        .asLong();
  }

  /** 임시 저장 뒤 상신한 문서(version 1). */
  @SafeVarargs
  private long submitted(Map<String, Object>... line) throws Exception {
    long id = createDraft(line);
    call(
            post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(Map.of("version", 0))),
            drafter)
        .andExpect(status().isOk());
    return id;
  }

  private ResultActions act(long id, String action, long caller, int version, String comment)
      throws Exception {
    Map<String, Object> req = new LinkedHashMap<>();
    req.put("version", version);
    if (comment != null) {
      req.put("comment", comment);
    }
    return call(post(DOCS + "/" + id + "/" + action).content(om.writeValueAsString(req)), caller);
  }

  @SafeVarargs
  private Map<String, Object> body(Map<String, Object>... line) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "제목");
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("draftDeptId", deptId);
    m.put("line", new ArrayList<>(List.of(line)));
    return m;
  }

  private static Map<String, Object> step(String kind, long userId) {
    return Map.of("kind", kind, "userId", userId);
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }
}
