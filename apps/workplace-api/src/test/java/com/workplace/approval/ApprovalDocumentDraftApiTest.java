package com.workplace.approval;

import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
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

/** WP-3190 결재 문서 임시 저장 API — 만들기·고치기·삭제·단건 조회, 열람 권한, 입력 검증, 기안 부서. */
@Transactional
class ApprovalDocumentDraftApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";
  private static final String STALE = "문서가 방금 바뀌었습니다 — 새로 불러옵니다";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

  private long drafter;
  private long approver;
  private long outsider;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    approver = member();
    outsider = member();
    formId =
        formRepository
            .insert(
                drafter,
                "테스트 양식",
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

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  @Test
  void 임시_저장을_만들고_고치고_지운다() throws Exception {
    JsonNode created =
        json(
            call(post(DOCS).content(om.writeValueAsString(body("첫 제목", approver))), drafter)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.docNumber").doesNotExist())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.formName").value("테스트 양식"))
                .andExpect(jsonPath("$.line[0].userId").value(approver))
                .andExpect(jsonPath("$.line[0].kind").value("APPROVAL"))
                .andExpect(jsonPath("$.line[0].state").value("WAITING"))
                .andExpect(jsonPath("$.fieldValues.memo").value("메모값")));
    long id = created.get("id").asLong();

    Map<String, Object> edit = body("고친 제목", approver);
    edit.put("version", 0);
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.version").value(1))
        .andExpect(jsonPath("$.title").value("고친 제목"));

    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(STALE));

    call(delete(DOCS + "/" + id + "?version=1"), drafter).andExpect(status().isNoContent());
    call(get(DOCS + "/" + id), drafter).andExpect(status().isNotFound());
  }

  @Test
  void 같은_양식을_다시_보내고_칸_값이_없으면_저장된_값을_유지한다() throws Exception {
    long id = create();
    Map<String, Object> edit = new LinkedHashMap<>();
    edit.put("formId", formId);
    edit.put("title", "제목만 고침");
    edit.put("version", 0);
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("제목만 고침"))
        .andExpect(jsonPath("$.fieldValues.memo").value("메모값"));
  }

  @Test
  void 남의_임시_저장은_못_본다() throws Exception {
    long id = create();
    call(get(DOCS + "/" + id), outsider).andExpect(status().isNotFound());
    call(get(DOCS + "/" + id), approver)
        .andExpect(status().isNotFound()); // 결재선에 든 사람도 DRAFT 는 못 본다
    Map<String, Object> edit = body("가로채기", approver);
    edit.put("version", 0);
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), outsider)
        .andExpect(status().isNotFound());
    call(get(DOCS + "/" + id), drafter).andExpect(status().isOk());
  }

  @Test
  void version_없는_고치기는_400() throws Exception {
    long id = create();
    call(put(DOCS + "/" + id).content(om.writeValueAsString(body("x", approver))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("version 이 필요합니다"));
    call(delete(DOCS + "/" + id), drafter).andExpect(status().isBadRequest());
  }

  @Test
  void 사용_안_하는_양식으로_만들면_400() throws Exception {
    ApprovalForm form = formRepository.findById(formId).orElseThrow();
    formRepository.update(
        drafter,
        formId,
        form.version(),
        form.name(),
        "",
        "",
        form.fields(),
        form.defaultLine(),
        false,
        form.sortOrder());
    call(post(DOCS).content(om.writeValueAsString(body("t", approver))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("사용하지 않는 양식입니다"));
  }

  @Test
  void 기안_부서는_내_직접_부서만() throws Exception {
    long mine = dept("내 부서", 2);
    long first = dept("첫 부서", 1);
    long other = dept("남의 부서", 3);
    join(first, drafter);
    join(mine, drafter);
    join(other, outsider);

    // 안 주면 첫 소속(sort_order 순)
    call(post(DOCS).content(om.writeValueAsString(body("a", approver))), drafter)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.draftDeptId").value(first))
        .andExpect(jsonPath("$.draftDeptName").value("첫 부서"));

    Map<String, Object> pick = body("b", approver);
    pick.put("draftDeptId", mine);
    call(post(DOCS).content(om.writeValueAsString(pick)), drafter)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.draftDeptId").value(mine));

    Map<String, Object> bad = body("c", approver);
    bad.put("draftDeptId", other);
    call(post(DOCS).content(om.writeValueAsString(bad)), drafter)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 칸_값과_결재선_모양이_틀리면_400() throws Exception {
    Map<String, Object> longText = body("t", approver);
    longText.put("fieldValues", Map.of("memo", "x".repeat(201)));
    call(post(DOCS).content(om.writeValueAsString(longText)), drafter)
        .andExpect(status().isBadRequest());

    Map<String, Object> badLine = body("t", approver);
    badLine.put("line", List.of(Map.of("kind", StepKind.APPROVAL.name(), "userId", 999_999_999L)));
    call(post(DOCS).content(om.writeValueAsString(badLine)), drafter)
        .andExpect(status().isBadRequest());

    // 임시 저장은 필수 칸이 비어도, 제목이 비어도 된다
    Map<String, Object> empty = body("", approver);
    empty.put("fieldValues", Map.of());
    call(post(DOCS).content(om.writeValueAsString(empty)), drafter).andExpect(status().isCreated());
  }

  private long create() throws Exception {
    return json(call(post(DOCS).content(om.writeValueAsString(body("제목", approver))), drafter))
        .get("id")
        .asLong();
  }

  private Map<String, Object> body(String title, long approverId) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", title);
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값", "ignored", "버림"));
    m.put("urgent", false);
    m.put("line", List.of(Map.of("kind", "APPROVAL", "userId", approverId)));
    return m;
  }

  private long dept(String name, int sort) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name)
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.SORT_ORDER, sort)
        .returning(USER_GROUP.ID)
        .fetchOne(USER_GROUP.ID);
  }

  private void join(long group, long user) {
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, group)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, user)
        .execute();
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
