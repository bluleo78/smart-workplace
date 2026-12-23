package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.outbound.ApprovalNotifyEvent;
import com.workplace.approval.outbound.ApprovalNotifyKind;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.service.ApprovalNotifier;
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
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** WP-3196 결재 알림 이벤트 발행 — 상신·승인·반려·보류·회수·결재자 처리 불가에서 어떤 이벤트가 누구에게 나가는지 확인한다. */
@Transactional
@RecordApplicationEvents
class ApprovalNotifyEventTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApplicationEvents events;
  @Autowired ApprovalNotifier notifier;

  private long drafter;
  private long a;
  private long b;
  private long c;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    a = member();
    b = member();
    c = member();
    formId =
        formRepository
            .insert(
                drafter,
                "알림 양식",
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
  void submit_publishes_turn_and_reference() throws Exception {
    submitted(step("AGREEMENT", a), step("APPROVAL", b), step("REFERENCE", c));
    List<ApprovalNotifyEvent> es = notifyEvents();
    assertThat(es).hasSize(2);
    assertThat(es.get(0).kind()).isEqualTo(ApprovalNotifyKind.TURN);
    assertThat(es.get(0).recipientIds()).containsExactly(a);
    assertThat(es.get(0).actorId()).isEqualTo(drafter);
    assertThat(es.get(1).kind()).isEqualTo(ApprovalNotifyKind.REFERENCE);
    assertThat(es.get(1).recipientIds()).containsExactly(c);
    assertThat(es.get(1).actorId()).isEqualTo(drafter);
  }

  @Test
  void approve_moves_turn() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b), step("REFERENCE", c));
    int before = notifyEvents().size();
    act(id, "agree", a, 1, null).andExpect(status().isOk());
    List<ApprovalNotifyEvent> es = notifyEvents().subList(before, notifyEvents().size());
    assertThat(es).hasSize(1);
    assertThat(es.get(0).kind()).isEqualTo(ApprovalNotifyKind.TURN);
    assertThat(es.get(0).recipientIds()).containsExactly(b);
    assertThat(es.get(0).actorId()).isEqualTo(a);
  }

  @Test
  void last_approve_publishes_approved_only() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b), step("REFERENCE", c));
    act(id, "agree", a, 1, null).andExpect(status().isOk());
    int before = notifyEvents().size();
    act(id, "approve", b, 2, null).andExpect(status().isOk());
    List<ApprovalNotifyEvent> es = notifyEvents().subList(before, notifyEvents().size());
    assertThat(es).hasSize(1);
    assertThat(es.get(0).kind()).isEqualTo(ApprovalNotifyKind.APPROVED);
    assertThat(es.get(0).recipientIds()).containsExactly(drafter);
    assertThat(es.get(0).actorId()).isEqualTo(b);
  }

  @Test
  void reject_and_disagree_publish_rejected() throws Exception {
    long r = submitted(step("APPROVAL", a));
    int before = notifyEvents().size();
    act(r, "reject", a, 1, "다시").andExpect(status().isOk());
    long d = submitted(step("AGREEMENT", b), step("APPROVAL", c));
    int mid = notifyEvents().size();
    act(d, "disagree", b, 1, "반대").andExpect(status().isOk());
    List<ApprovalNotifyEvent> all = notifyEvents();
    assertThat(all.get(before).kind()).isEqualTo(ApprovalNotifyKind.REJECTED);
    assertThat(all.get(before).recipientIds()).containsExactly(drafter);
    assertThat(all.get(mid).kind()).isEqualTo(ApprovalNotifyKind.REJECTED);
    assertThat(all.get(mid).actorId()).isEqualTo(b);
    assertThat(all).hasSize(mid + 1);
  }

  @Test
  void hold_publishes_held() throws Exception {
    long id = submitted(step("APPROVAL", a));
    int before = notifyEvents().size();
    act(id, "hold", a, 1, "확인 중").andExpect(status().isOk());
    List<ApprovalNotifyEvent> es = notifyEvents().subList(before, notifyEvents().size());
    assertThat(es).hasSize(1);
    assertThat(es.get(0).kind()).isEqualTo(ApprovalNotifyKind.HELD);
    assertThat(es.get(0).recipientIds()).containsExactly(drafter);
  }

  @Test
  void withdraw_publishes_nothing() throws Exception {
    long id = submitted(step("APPROVAL", a));
    int before = notifyEvents().size();
    act(id, "withdraw", drafter, 1, null).andExpect(status().isOk());
    assertThat(notifyEvents()).hasSize(before);
  }

  @Test
  void suspended_turn_user_publishes_unavailable() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    TestFixtures.suspendMember(dsl, b, 1L);
    int before = notifyEvents().size();
    act(id, "agree", a, 1, null).andExpect(status().isOk());
    List<ApprovalNotifyEvent> es = notifyEvents().subList(before, notifyEvents().size());
    // 정지된 사람에게는 차례 알림(푸시 제목 포함)을 보내지 않고 기안자에게만 알린다.
    assertThat(es).hasSize(1);
    assertThat(es.get(0).kind()).isEqualTo(ApprovalNotifyKind.APPROVER_UNAVAILABLE);
    assertThat(es.get(0).recipientIds()).containsExactly(drafter);
    assertThat(es.get(0).actorId()).isNull();
    assertThat(
            dsl.select(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ)
                .from(APPROVAL_DOCUMENT)
                .where(APPROVAL_DOCUMENT.ID.eq(id))
                .fetchOne(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ))
        .isEqualTo(1);
  }

  /** 정지된 기안자·참조자에게는 결과·참조 알림(문서 제목이 담긴 푸시)을 보내지 않는다. */
  @Test
  void suspended_drafter_and_reference_get_nothing() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, drafter, 1L);
    int before = notifyEvents().size();
    act(id, "approve", a, 1, null).andExpect(status().isOk());
    assertThat(notifyEvents()).hasSize(before);

    notifier.references(id, a, List.of(b, drafter, c));
    assertThat(notifyEvents().getLast().recipientIds()).containsExactly(b, c);
  }

  private List<ApprovalNotifyEvent> notifyEvents() {
    return events.stream(ApprovalNotifyEvent.class).toList();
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
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "제목");
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("line", new ArrayList<>(List.of(line)));
    long id =
        om.readTree(
                call(post(DOCS).content(om.writeValueAsString(m)), drafter)
                    .andReturn()
                    .getResponse()
                    .getContentAsString())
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
}
