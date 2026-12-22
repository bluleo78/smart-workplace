package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.support.ProjectDepartmentFixtures.addToDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.department;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.ApprovalBox;
import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.service.ApprovalDocumentQueryService;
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
 * WP-3195 부서 문서함(box=DEPARTMENT) — 기안 부서가 내 직접 부서인 완료(APPROVED) 문서만 목록·단건에 보이고, 미완료 상태·하위/상위 부서·떠난
 * 사람·정지 사용자·다른 회사(RLS)에게는 보이지 않음을 확인한다.
 */
@Transactional
class ApprovalDepartmentBoxApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";
  private static final String BOX = "DEPARTMENT";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApprovalDocumentRepository documentRepository;
  @Autowired ApprovalDocumentQueryService queryService;

  private long drafter;
  private long a;
  private long mate;
  private long mate2;
  private long child;
  private long upper;
  private long other;
  private long multi;
  private long admin;
  private long deptD;
  private long deptO;
  private long deptC;
  private long deptP;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    a = member();
    mate = member();
    mate2 = member();
    child = member();
    upper = member();
    other = member();
    multi = member();
    admin = member();
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    // 상위 P ⊃ 부서 D ⊃ 하위 C, 별도 부서 O.
    deptP = department(dsl, "상위", null);
    deptD = department(dsl, "개발", deptP);
    deptC = department(dsl, "하위", deptD);
    deptO = department(dsl, "영업", null);
    addToDepartment(dsl, deptD, drafter);
    addToDepartment(dsl, deptD, mate);
    addToDepartment(dsl, deptD, mate2);
    addToDepartment(dsl, deptC, child);
    addToDepartment(dsl, deptP, upper);
    addToDepartment(dsl, deptO, other);
    addToDepartment(dsl, deptD, multi);
    addToDepartment(dsl, deptO, multi);
    formId =
        formRepository
            .insert(
                drafter,
                "부서함 양식",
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
  void 부서_동료는_완료_문서를_부서_문서함과_단건으로_본다() throws Exception {
    long done = approved(drafter, deptD);
    assertThat(ids(list(mate, BOX))).containsExactly(done);
    call(get(DOCS + "/" + done), mate).andExpect(status().isOk());
    // 기안자 본인도 조건(완료 + 내 직접 부서)이 맞으면 들어간다.
    assertThat(ids(list(drafter, BOX))).containsExactly(done);
  }

  @Test
  void 완료가_아닌_문서는_부서_동료에게_안_보인다() throws Exception {
    long inProgress = submitted(drafter, deptD);
    long rejected = submitted(drafter, deptD);
    act(rejected, "reject", a, 1, "사유").andExpect(status().isOk());
    long withdrawn = submitted(drafter, deptD);
    act(withdrawn, "withdraw", drafter, 1, null).andExpect(status().isOk());
    long draft = createDraft(drafter, deptD);

    assertThat(ids(list(mate, BOX))).isEmpty();
    for (long id : new long[] {inProgress, rejected, withdrawn, draft}) {
      call(get(DOCS + "/" + id), mate).andExpect(status().isNotFound());
    }
  }

  @Test
  void 하위_부서와_상위_부서_사람에게는_안_보인다() throws Exception {
    long done = approved(drafter, deptD);
    for (long who : new long[] {child, upper, other, admin}) {
      assertThat(ids(list(who, BOX))).isEmpty();
      call(get(DOCS + "/" + done), who).andExpect(status().isNotFound());
    }
  }

  @Test
  void 여러_부서_소속이면_모든_직접_부서의_완료_문서() throws Exception {
    long dDoc = approved(drafter, deptD);
    long oDoc = approved(other, deptO);
    assertThat(ids(list(multi, BOX))).containsExactlyInAnyOrder(dDoc, oDoc);
    assertThat(ids(list(mate, BOX))).containsExactly(dDoc);
  }

  @Test
  void 부서를_떠나면_더는_안_보인다() throws Exception {
    long done = approved(drafter, deptD);
    assertThat(ids(list(mate, BOX))).containsExactly(done);
    assertThat(ids(list(mate2, BOX))).containsExactly(done);

    // 구성원 행 삭제 — 바로 목록·단건에서 잃는다.
    dsl.deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.GROUP_ID.eq(deptD))
        .and(USER_GROUP_MEMBER.TARGET_ID.eq(mate))
        .execute();
    assertThat(ids(list(mate, BOX))).isEmpty();
    call(get(DOCS + "/" + done), mate).andExpect(status().isNotFound());

    // 정지(비활성) 사용자는 부서에 남아 있어도 못 본다 — 요청은 인증에서 401, 열람 규칙(저장소)도 비어 있다.
    assertThat(documentRepository.findVisible(done, mate2)).isPresent();
    TestFixtures.suspendMember(dsl, mate2, 1L);
    assertThat(documentRepository.findVisible(done, mate2)).isEmpty();
    call(get(DOCS + "/" + done), mate2).andExpect(status().isUnauthorized());
  }

  /**
   * 테스트 전체가 한 트랜잭션이라 회사(app.tenant_id)는 시작할 때 1 로 굳는다 — 다른 회사 토큰으로 요청해도 바뀌지 않으므로 GUC 를 직접 바꿔 확인한다.
   * 보는 사람은 부서 D 의 구성원이라 회사 1 에서는 보이고, 다른 회사에서 가리는 것은 RLS 다.
   */
  @Test
  void 다른_회사_문서는_부서_문서함에_없다() throws Exception {
    long done = approved(drafter, deptD);
    long otherTenant = TestFixtures.createTenant(dsl, "ACTIVE");
    TestFixtures.ensureActiveMember(dsl, mate, otherTenant);
    assertThat(queryService.list(mate, ApprovalBox.DEPARTMENT, 0, 20).total()).isEqualTo(1);

    setGuc(otherTenant);
    // 조건 없이 읽어도 행이 없다 — 문서 테이블의 RLS.
    assertThat(dsl.fetchCount(APPROVAL_DOCUMENT, APPROVAL_DOCUMENT.ID.eq(done))).isZero();
    // 서비스 목록·단건 열람도 비어 있다.
    assertThat(queryService.list(mate, ApprovalBox.DEPARTMENT, 0, 20).items()).isEmpty();
    assertThat(documentRepository.findVisible(done, mate)).isEmpty();
    setGuc(1L);
  }

  // ---- 도우미 ----

  /** 이 트랜잭션의 회사(app.tenant_id)를 바꾼다. */
  private void setGuc(long tenantId) {
    dsl.execute("SELECT set_config('app.tenant_id', '" + tenantId + "', true)");
  }

  private JsonNode list(long caller, String box) throws Exception {
    return json(call(get(DOCS + "?box=" + box), caller).andExpect(status().isOk()));
  }

  private List<Long> ids(JsonNode page) {
    List<Long> out = new ArrayList<>();
    page.get("items").forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 결재자 a 한 명짜리 결재선으로 임시 저장한 문서(version 0). */
  private long createDraft(long who, long dept) throws Exception {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "제목");
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("draftDeptId", dept);
    m.put("line", new ArrayList<>(List.of(Map.of("kind", "APPROVAL", "userId", a))));
    return json(call(post(DOCS).content(om.writeValueAsString(m)), who)).get("id").asLong();
  }

  /** 임시 저장 뒤 상신한 문서(version 1, 진행 중). */
  private long submitted(long who, long dept) throws Exception {
    long id = createDraft(who, dept);
    call(
            post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(Map.of("version", 0))),
            who)
        .andExpect(status().isOk());
    return id;
  }

  /** 상신 뒤 결재자 a 가 승인해 완료된 문서. */
  private long approved(long who, long dept) throws Exception {
    long id = submitted(who, dept);
    act(id, "approve", a, 1, null).andExpect(status().isOk());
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
