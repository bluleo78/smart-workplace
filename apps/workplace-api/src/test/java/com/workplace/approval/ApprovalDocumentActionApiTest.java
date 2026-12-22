package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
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
 * WP-3190 결재 문서 처리 API — 상태 전이 표의 줄마다(승인·동의·반대·반려·보류·회수·재기안)와 거절 응답(404·403·409 상태·400 의견)을 확인한다.
 */
@Transactional
class ApprovalDocumentActionApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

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
                "처리 양식",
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
  void 승인하면_다음_차례로_넘어가고_마지막_승인이면_APPROVED() throws Exception {
    long id = submitted(step("APPROVAL", a), step("REFERENCE", c), step("APPROVAL", b));

    act(id, "approve", a, 1, "확인했습니다")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
        .andExpect(jsonPath("$.line[0].state").value("APPROVED"))
        .andExpect(jsonPath("$.line[0].comment").value("확인했습니다"))
        .andExpect(jsonPath("$.line[0].actedAt").exists())
        .andExpect(jsonPath("$.line[1].state").value("REFERENCE"))
        .andExpect(jsonPath("$.line[2].state").value("CURRENT"))
        .andExpect(jsonPath("$.version").value(2))
        .andExpect(jsonPath("$.completedAt").doesNotExist());

    act(id, "approve", b, 2, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("APPROVED"))
        .andExpect(jsonPath("$.line[2].state").value("APPROVED"))
        .andExpect(jsonPath("$.completedAt").exists());
    assertThat(currentSeq(id)).isNull();
  }

  @Test
  void 동의는_승인과_같고_반대하면_REJECTED() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(id, "agree", a, 1, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.line[0].state").value("AGREED"))
        .andExpect(jsonPath("$.line[1].state").value("CURRENT"));

    long other = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(other, "disagree", a, 1, null)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("의견을 입력해 주세요"));
    act(other, "disagree", a, 1, "예산 초과")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("REJECTED"))
        .andExpect(jsonPath("$.line[0].state").value("DISAGREED"))
        .andExpect(jsonPath("$.line[1].state").value("WAITING"))
        .andExpect(jsonPath("$.completedAt").exists());
  }

  @Test
  void 반려는_의견이_필요하고_REJECTED() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "reject", a, 1, null)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("의견을 입력해 주세요"));
    act(id, "reject", a, 1, "   ")
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("의견을 입력해 주세요"));
    act(id, "reject", a, 1, "다시 써 주세요")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("REJECTED"))
        .andExpect(jsonPath("$.line[0].state").value("REJECTED"))
        .andExpect(jsonPath("$.line[0].comment").value("다시 써 주세요"))
        .andExpect(jsonPath("$.completedAt").exists());
    // 끝난 문서에는 더 처리할 수 없다
    act(id, "approve", b, 2, null)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
  }

  @Test
  void 합의자는_반려할_수_없다_부정은_반대다() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(id, "reject", a, 1, "안 됩니다")
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value("이 문서에서 할 수 없는 동작입니다"));
    // 거절된 요청은 문서를 바꾸지 않는다.
    call(get(DOCS + "/" + id), drafter)
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
        .andExpect(jsonPath("$.line[0].state").value("CURRENT"));
  }

  @Test
  void 결재선_끝이_합의_단계면_동의로_APPROVED() throws Exception {
    long id = submitted(step("APPROVAL", a), step("AGREEMENT", b));
    act(id, "approve", a, 1, null).andExpect(status().isOk());
    act(id, "agree", b, 2, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("APPROVED"))
        .andExpect(jsonPath("$.line[1].state").value("AGREED"))
        .andExpect(jsonPath("$.completedAt").exists());
    assertThat(currentSeq(id)).isNull();
  }

  @Test
  void 끝에_참조_단계가_있어도_마지막_결재로_APPROVED() throws Exception {
    long id = submitted(step("APPROVAL", a), step("REFERENCE", c));
    act(id, "approve", a, 1, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("APPROVED"))
        .andExpect(jsonPath("$.line[1].state").value("REFERENCE"));
    assertThat(currentSeq(id)).isNull();
  }

  @Test
  void 보류하면_차례와_상태는_그대로이고_같은_사람이_다시_승인하면_다음으로() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "hold", a, 1, null).andExpect(status().isBadRequest());
    act(id, "hold", a, 1, "자료 확인 중")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
        .andExpect(jsonPath("$.line[0].state").value("CURRENT"))
        .andExpect(jsonPath("$.line[0].held").value(true))
        .andExpect(jsonPath("$.line[0].comment").value("자료 확인 중"))
        .andExpect(jsonPath("$.line[1].state").value("WAITING"));
    assertThat(currentSeq(id)).isZero();

    act(id, "approve", a, 2, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.line[0].state").value("APPROVED"))
        .andExpect(jsonPath("$.line[0].held").value(false))
        .andExpect(jsonPath("$.line[1].state").value("CURRENT"));
  }

  @Test
  void 합의자도_보류할_수_있다() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(id, "hold", a, 1, "검토 중")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.line[0].held").value(true));
  }

  @Test
  void 아무도_처리하지_않았으면_회수된다() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "withdraw", drafter, 1, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("WITHDRAWN"))
        .andExpect(jsonPath("$.line[0].state").value("WAITING"))
        .andExpect(jsonPath("$.completedAt").exists());
    assertThat(currentSeq(id)).isNull();
    // 끝난(회수된) 문서는 다시 회수할 수 없다
    act(id, "withdraw", drafter, 2, null)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
  }

  @Test
  void 보류만_있으면_회수된다() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "hold", a, 1, "잠시").andExpect(status().isOk());
    act(id, "withdraw", drafter, 2, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("WITHDRAWN"))
        .andExpect(jsonPath("$.line[0].state").value("WAITING"))
        .andExpect(jsonPath("$.line[0].held").value(false));
  }

  @Test
  void 첫_승인_뒤_회수는_409_상태() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "approve", a, 1, null).andExpect(status().isOk());
    act(id, "withdraw", drafter, 2, null)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
  }

  @Test
  void 첫_동의_뒤_회수도_409_상태() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(id, "agree", a, 1, null).andExpect(status().isOk());
    act(id, "withdraw", drafter, 2, null).andExpect(status().isConflict());
  }

  @Test
  void 완료_문서_회수는_409_상태() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "approve", a, 1, null)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("APPROVED"));
    act(id, "withdraw", drafter, 2, null)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
  }

  @Test
  void 기안자가_아니면_회수는_403() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "withdraw", a, 1, null)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value("이 문서에서 할 수 없는 동작입니다"));
  }

  @Test
  void 반려된_문서를_재기안하면_내용과_결재선을_복사한_새_임시_저장() throws Exception {
    long id = submitted(step("APPROVAL", a), step("AGREEMENT", b), step("REFERENCE", c));
    act(id, "reject", a, 1, "다시").andExpect(status().isOk());

    JsonNode fresh =
        json(
            call(post(DOCS + "/" + id + "/redraft"), drafter)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.docNumber").doesNotExist())
                .andExpect(jsonPath("$.sourceDocumentId").value(id))
                .andExpect(jsonPath("$.title").value("제목"))
                .andExpect(jsonPath("$.body").value("본문"))
                .andExpect(jsonPath("$.fieldValues.memo").value("메모값"))
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.line.length()").value(3))
                .andExpect(jsonPath("$.line[0].userId").value(a))
                .andExpect(jsonPath("$.line[0].state").value("WAITING"))
                .andExpect(jsonPath("$.line[0].comment").doesNotExist())
                .andExpect(jsonPath("$.line[1].kind").value("AGREEMENT"))
                .andExpect(jsonPath("$.line[1].userId").value(b))
                .andExpect(jsonPath("$.line[2].state").value("REFERENCE"))
                .andExpect(jsonPath("$.history.length()").value(0)));
    assertThat(fresh.get("id").asLong()).isNotEqualTo(id);

    // 원문서는 그대로(상태·번호·결재선), 이력에 REDRAFT 한 줄
    call(get(DOCS + "/" + id), drafter)
        .andExpect(jsonPath("$.status").value("REJECTED"))
        .andExpect(jsonPath("$.docNumber").exists())
        .andExpect(jsonPath("$.version").value(2))
        .andExpect(jsonPath("$.line[0].state").value("REJECTED"))
        .andExpect(jsonPath("$.history[2].action").value("REDRAFT"))
        .andExpect(jsonPath("$.history[2].actorId").value(drafter));

    // 새 문서는 그대로 상신할 수 있다
    call(
            post(DOCS + "/" + fresh.get("id").asLong() + "/submit")
                .content(om.writeValueAsString(Map.of("version", 0))),
            drafter)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"));
  }

  @Test
  void 회수한_문서도_재기안된다() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "withdraw", drafter, 1, null).andExpect(status().isOk());
    call(post(DOCS + "/" + id + "/redraft"), drafter)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.status").value("DRAFT"))
        .andExpect(jsonPath("$.sourceDocumentId").value(id));
  }

  @Test
  void 재기안은_한_번만_되고_그_재기안을_지우면_다시_된다() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "reject", a, 1, "다시").andExpect(status().isOk());
    call(get(DOCS + "/" + id), drafter).andExpect(jsonPath("$.myActions[0]").value("REDRAFT"));

    long fresh =
        json(call(post(DOCS + "/" + id + "/redraft"), drafter).andExpect(status().isCreated()))
            .get("id")
            .asLong();
    // 이미 재기안했으면 단추가 사라지고, 다시 보내도(두 번 누름·다른 탭) 409 — 임시 저장이 둘 생기지 않는다.
    call(get(DOCS + "/" + id), drafter).andExpect(jsonPath("$.myActions.length()").value(0));
    call(post(DOCS + "/" + id + "/redraft"), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
    assertThat(
            dsl.selectCount()
                .from(APPROVAL_DOCUMENT)
                .where(APPROVAL_DOCUMENT.SOURCE_DOCUMENT_ID.eq(id))
                .fetchOne(0, int.class))
        .isEqualTo(1);

    // 재기안 임시 저장을 지우면 다시 재기안할 수 있다.
    call(delete(DOCS + "/" + fresh).param("version", "0"), drafter)
        .andExpect(status().isNoContent());
    call(get(DOCS + "/" + id), drafter).andExpect(jsonPath("$.myActions[0]").value("REDRAFT"));
    call(post(DOCS + "/" + id + "/redraft"), drafter).andExpect(status().isCreated());
  }

  @Test
  void 진행_중_문서의_재기안은_409_상태이고_남이_재기안하면_403() throws Exception {
    long id = submitted(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/redraft"), drafter)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("지금 상태에서는 할 수 없습니다"));
    act(id, "reject", a, 1, "다시").andExpect(status().isOk());
    call(post(DOCS + "/" + id + "/redraft"), a)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value("이 문서에서 할 수 없는 동작입니다"));
    call(post(DOCS + "/" + id + "/redraft"), outsider).andExpect(status().isNotFound());
  }

  @Test
  void 차례가_아닌_결재자의_승인은_403() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "approve", b, 1, null)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message").value("이 문서에서 할 수 없는 동작입니다"));
    // 기안자도 차례가 아니다
    act(id, "approve", drafter, 1, null).andExpect(status().isForbidden());
  }

  @Test
  void 결재선_밖_사람은_404() throws Exception {
    long id = submitted(step("APPROVAL", a));
    act(id, "approve", outsider, 1, null)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("결재 문서를 찾을 수 없습니다"));
    act(id, "withdraw", outsider, 1, null).andExpect(status().isNotFound());
  }

  @Test
  void 참조자의_승인은_403() throws Exception {
    long id = submitted(step("REFERENCE", c), step("APPROVAL", a));
    act(id, "approve", c, 1, null).andExpect(status().isForbidden());
  }

  @Test
  void 합의_단계에_승인하거나_결재_단계에_동의하면_403() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    act(id, "approve", a, 1, null).andExpect(status().isForbidden());

    long other = submitted(step("APPROVAL", a));
    act(other, "agree", a, 1, null).andExpect(status().isForbidden());
    act(other, "disagree", a, 1, "반대").andExpect(status().isForbidden());
  }

  @Test
  void version_없으면_400_낡으면_409() throws Exception {
    long id = submitted(step("APPROVAL", a));
    call(post(DOCS + "/" + id + "/approve").content("{}"), a)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("version 이 필요합니다"));
    call(post(DOCS + "/" + id + "/withdraw"), drafter)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("version 이 필요합니다"));
    act(id, "approve", a, 0, null)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("문서가 방금 바뀌었습니다 — 새로 불러옵니다"));
  }

  @Test
  void 처리마다_이력이_순서대로_남는다() throws Exception {
    long id = submitted(step("APPROVAL", a), step("AGREEMENT", b), step("APPROVAL", c));
    act(id, "hold", a, 1, "보류 의견").andExpect(status().isOk());
    act(id, "approve", a, 2, "승인 의견").andExpect(status().isOk());
    act(id, "agree", b, 3, null).andExpect(status().isOk());
    act(id, "reject", c, 4, "반려 의견").andExpect(status().isOk());

    call(get(DOCS + "/" + id), drafter)
        .andExpect(jsonPath("$.history.length()").value(5))
        .andExpect(jsonPath("$.history[0].action").value("SUBMIT"))
        .andExpect(jsonPath("$.history[1].action").value("HOLD"))
        .andExpect(jsonPath("$.history[1].actorId").value(a))
        .andExpect(jsonPath("$.history[1].stepSeq").value(0))
        .andExpect(jsonPath("$.history[1].comment").value("보류 의견"))
        .andExpect(jsonPath("$.history[2].action").value("APPROVE"))
        .andExpect(jsonPath("$.history[2].comment").value("승인 의견"))
        .andExpect(jsonPath("$.history[3].action").value("AGREE"))
        .andExpect(jsonPath("$.history[3].actorId").value(b))
        .andExpect(jsonPath("$.history[3].stepSeq").value(1))
        .andExpect(jsonPath("$.history[3].comment").doesNotExist())
        .andExpect(jsonPath("$.history[4].action").value("REJECT"))
        .andExpect(jsonPath("$.history[4].stepSeq").value(2))
        .andExpect(jsonPath("$.history[4].comment").value("반려 의견"));

    long w = submitted(step("APPROVAL", a));
    act(w, "withdraw", drafter, 1, "잘못 올림").andExpect(status().isOk());
    call(get(DOCS + "/" + w), drafter)
        .andExpect(jsonPath("$.history[1].action").value("WITHDRAW"))
        .andExpect(jsonPath("$.history[1].stepSeq").doesNotExist())
        .andExpect(jsonPath("$.history[1].comment").value("잘못 올림"));
  }

  private Integer currentSeq(long id) {
    return dsl.select(APPROVAL_DOCUMENT.CURRENT_SEQ)
        .from(APPROVAL_DOCUMENT)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .fetchOne(APPROVAL_DOCUMENT.CURRENT_SEQ);
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 결재선을 넣어 임시 저장한 뒤 상신한 문서(version 1). */
  @SafeVarargs
  private long submitted(Map<String, Object>... line) throws Exception {
    long id =
        json(call(post(DOCS).content(om.writeValueAsString(body(line))), drafter))
            .get("id")
            .asLong();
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
