package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_DOC_SEQUENCE;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.service.ApprovalSettingService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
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

/** WP-3190 결재 문서 상신 API — 번호·첫 차례, 상신 검증, 양식 복사, 상신 뒤 상태 거절과 열람. */
@Transactional
class ApprovalDocumentSubmitApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApprovalSettingService settingService;

  private long drafter;
  private long a;
  private long b;
  private long c;
  private long outsider;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    a = member();
    b = member();
    c = member();
    outsider = member();
    formId =
        formRepository
            .insert(
                drafter,
                "상신 양식",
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
  void 상신하면_번호가_붙고_첫_결재_단계가_차례다() throws Exception {
    int year = OffsetDateTime.now(ApprovalSettingService.SEOUL).getYear();
    String prefix = settingService.effectivePrefix();
    long id = draft(step("APPROVAL", a), step("AGREEMENT", b), step("REFERENCE", c));

    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
        .andExpect(jsonPath("$.docNumber").value(prefix + "-" + year + "-1"))
        .andExpect(jsonPath("$.line[0].state").value("CURRENT"))
        .andExpect(jsonPath("$.line[1].state").value("WAITING"))
        .andExpect(jsonPath("$.line[2].state").value("REFERENCE"))
        .andExpect(jsonPath("$.submittedAt").exists())
        .andExpect(jsonPath("$.history[0].action").value("SUBMIT"))
        .andExpect(jsonPath("$.history[0].actorId").value(drafter));

    long second = draft(step("APPROVAL", a));
    call(post(DOCS + "/" + second + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.docNumber").value(prefix + "-" + year + "-2"));
    // 같은 해 순번 표 한 행
    org.assertj.core.api.Assertions.assertThat(
            dsl.selectCount()
                .from(APPROVAL_DOC_SEQUENCE)
                .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                .fetchOne(0, int.class))
        .isEqualTo(1);
  }

  @Test
  void 결재자_없이_상신하면_400() throws Exception {
    long id = draft(step("AGREEMENT", a), step("REFERENCE", b));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("결재자를 지정해 주세요"));
    long empty = draft();
    call(post(DOCS + "/" + empty + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("결재자를 지정해 주세요"));
  }

  @Test
  void 바꾼_결재선_그대로_진행된다() throws Exception {
    long id = draft(step("APPROVAL", a), step("APPROVAL", b), step("APPROVAL", c));
    Map<String, Object> edit = new LinkedHashMap<>();
    edit.put("version", 0);
    edit.put("line", List.of(step("APPROVAL", c), step("APPROVAL", a)));
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isOk());

    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(1))), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.line.length()").value(2))
        .andExpect(jsonPath("$.line[0].userId").value(c))
        .andExpect(jsonPath("$.line[0].state").value("CURRENT"))
        .andExpect(jsonPath("$.line[1].userId").value(a));
  }

  @Test
  void 임시_저장_뒤_부서를_떠났으면_상신_때_첫_소속으로_바꾼다() throws Exception {
    long gone = deptOf("떠난 부서", 1);
    long id = draft(step("APPROVAL", a));
    // 임시 저장에 기안 부서를 직접 넣고(멤버였을 때 고른 것처럼) 그 뒤 부서를 떠난다.
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.DRAFT_DEPT_ID, gone)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.draftDeptId").doesNotExist());

    // 다른 부서에 소속돼 있으면 그 첫 소속으로 바뀐다.
    long now = deptOf("지금 부서", 2);
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, now)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, drafter)
        .execute();
    long id2 = draft(step("APPROVAL", a));
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.DRAFT_DEPT_ID, gone)
        .where(APPROVAL_DOCUMENT.ID.eq(id2))
        .execute();
    call(post(DOCS + "/" + id2 + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.draftDeptId").value(now));
  }

  private long deptOf(String name, int sort) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name)
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.SORT_ORDER, sort)
        .returning(USER_GROUP.ID)
        .fetchOne(USER_GROUP.ID);
  }

  @Test
  void 상신_요청에_내용을_주면_고친_뒤_상신한다() throws Exception {
    long id = draft(step("APPROVAL", a));
    Map<String, Object> req = version(0);
    req.put("title", "상신하며 고친 제목");
    req.put("line", List.of(step("APPROVAL", b)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("상신하며 고친 제목"))
        .andExpect(jsonPath("$.line[0].userId").value(b));
  }

  @Test
  void 양식을_고쳐도_상신한_문서의_칸은_그대로() throws Exception {
    long id = draft(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk());

    ApprovalForm form = formRepository.findById(formId).orElseThrow();
    formRepository.update(
        drafter,
        formId,
        form.version(),
        form.name(),
        "",
        "",
        List.of(
            new FormField("memo", "바뀐 이름", FieldType.TEXT, true, List.of(), ""),
            new FormField("extra", "추가 칸", FieldType.TEXT, false, List.of(), "")),
        form.defaultLine(),
        true,
        form.sortOrder());

    call(get(DOCS + "/" + id), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.fields.length()").value(1))
        .andExpect(jsonPath("$.fields[0].label").value("메모"));
    long fresh = draft(step("APPROVAL", a));
    call(get(DOCS + "/" + fresh), drafter)
        .andExpect(jsonPath("$.fields.length()").value(2))
        .andExpect(jsonPath("$.fields[0].label").value("바뀐 이름"));
  }

  @Test
  void 필수_칸이_비면_400() throws Exception {
    Map<String, Object> body = body("제목", step("APPROVAL", a));
    body.put("fieldValues", Map.of());
    long id =
        json(call(post(DOCS).content(om.writeValueAsString(body)), drafter)).get("id").asLong();
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest());
    // 제목이 비어도 400
    long noTitle =
        json(call(
                post(DOCS).content(om.writeValueAsString(body("", step("APPROVAL", a)))), drafter))
            .get("id")
            .asLong();
    call(post(DOCS + "/" + noTitle + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 기안자_본인은_결재선에_못_넣는다() throws Exception {
    long id = draft(step("APPROVAL", a));
    Map<String, Object> req = version(0);
    req.put("line", List.of(step("APPROVAL", a), step("AGREEMENT", drafter)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 같은_사람을_두_번_넣으면_400() throws Exception {
    long id = draft(step("APPROVAL", a));
    Map<String, Object> req = version(0);
    req.put("line", List.of(step("APPROVAL", a), step("AGREEMENT", a)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest());
    req.put("line", List.of(step("APPROVAL", a), step("REFERENCE", a)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest());
  }

  @Test
  void AI와_정지_사용자와_없는_사람은_400() throws Exception {
    long id = draft(step("APPROVAL", a));
    long agent = TestFixtures.createAgentNoToken(dsl);
    Map<String, Object> req = version(0);
    req.put("line", List.of(step("APPROVAL", agent)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest());
    req.put("line", List.of(step("APPROVAL", 999_999_999L)));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest());

    TestFixtures.suspendMember(dsl, a, 1L); // 임시 저장 뒤에 정지된 결재자
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 사용_안_하는_양식이면_400() throws Exception {
    long id = draft(step("APPROVAL", a));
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
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("사용하지 않는 양식입니다"));
  }

  @Test
  void 양식을_바꿔_상신하면_임시_저장된_칸_값을_새_양식에_쓰지_않는다() throws Exception {
    // 옛 양식과 같은 키(memo)의 필수 칸을 가진 새 양식 — 저장된 값을 그대로 쓰면 필수 검사를 통과해 버린다.
    long other =
        formRepository
            .insert(
                drafter,
                "다른 양식",
                "",
                "",
                List.of(new FormField("memo", "사유", FieldType.TEXT, true, List.of(), "")),
                new DefaultLine(true, List.of()),
                true,
                98)
            .id();
    long id = draft(step("APPROVAL", a));
    Map<String, Object> req = version(0);
    req.put("formId", other);
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.startsWith("필수 칸을 입력해 주세요")));

    // 새 양식의 값을 함께 보내면 상신되고, 문서의 양식·칸 값은 새 것이다.
    req.put("fieldValues", Map.of("memo", "새 사유"));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(req)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.formId").value(other))
        .andExpect(jsonPath("$.fieldValues.memo").value("새 사유"));

    // 양식이 그대로면(같은 id) 저장된 값을 쓴다.
    long same = draft(step("APPROVAL", a));
    Map<String, Object> sameReq = version(0);
    sameReq.put("formId", formId);
    call(post(DOCS + "/" + same + "/submit").content(om.writeValueAsString(sameReq)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.fieldValues.memo").value("메모값"));
  }

  @Test
  void 꺼진_양식의_임시_저장은_고칠_수_있고_상신_단추는_없다() throws Exception {
    long id = draft(step("APPROVAL", a));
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

    call(get(DOCS + "/" + id), drafter)
        .andExpect(jsonPath("$.myActions.length()").value(2))
        .andExpect(jsonPath("$.myActions[0]").value("EDIT"))
        .andExpect(jsonPath("$.myActions[1]").value("DELETE"));

    // 같은 양식 id 를 함께 보내도(화면은 늘 보낸다) 고치기는 된다 — 양식을 바꾸지 않았으니 켜짐 여부를 보지 않는다.
    Map<String, Object> edit = version(0);
    edit.put("formId", formId);
    edit.put("title", "고친 제목");
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("고친 제목"))
        .andExpect(jsonPath("$.fieldValues.memo").value("메모값"));

    // 상신은 여전히 400 — 꺼진 양식으로는 새 문서를 내지 않는다.
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(1))), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("사용하지 않는 양식입니다"));
  }

  @Test
  void version_없거나_낡으면_400_409() throws Exception {
    long id = draft(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/submit").content("{}"), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("version 이 필요합니다"));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(5))), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("문서가 방금 바뀌었습니다 — 새로 불러옵니다"));
  }

  @Test
  void 이미_상신한_문서를_다시_상신하면_409_상태() throws Exception {
    long id = draft(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk());
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(1))), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
  }

  @Test
  void 상신_뒤_고치기와_삭제는_409_상태이고_결재선_사람은_볼_수_있다() throws Exception {
    long id = draft(step("APPROVAL", a), step("REFERENCE", c));
    call(get(DOCS + "/" + id), a).andExpect(status().isNotFound()); // 상신 전에는 못 봄
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), drafter)
        .andExpect(status().isOk());

    Map<String, Object> edit = version(1);
    edit.put("title", "몰래 고침");
    call(put(DOCS + "/" + id).content(om.writeValueAsString(edit)), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
    call(delete(DOCS + "/" + id + "?version=1"), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));

    call(get(DOCS + "/" + id), a).andExpect(status().isOk());
    call(get(DOCS + "/" + id), c).andExpect(status().isOk());
    call(get(DOCS + "/" + id), outsider).andExpect(status().isNotFound());
  }

  @Test
  void 남이_상신하면_404() throws Exception {
    long id = draft(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), outsider)
        .andExpect(status().isNotFound());
    // 결재선에 든 사람도 DRAFT 는 못 본다
    call(post(DOCS + "/" + id + "/submit").content(om.writeValueAsString(version(0))), a)
        .andExpect(status().isNotFound());
  }

  private long draft(Map<String, Object>... line) throws Exception {
    return json(call(post(DOCS).content(om.writeValueAsString(body("제목", line))), drafter))
        .get("id")
        .asLong();
  }

  private Map<String, Object> body(String title, Map<String, Object>... line) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", title);
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("line", new ArrayList<>(List.of(line)));
    return m;
  }

  private static Map<String, Object> step(String kind, long userId) {
    return Map.of("kind", kind, "userId", userId);
  }

  private static Map<String, Object> version(int v) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("version", v);
    return m;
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
