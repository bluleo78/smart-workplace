package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.MEMBERSHIP;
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
import com.workplace.approval.service.ApprovalUnavailableSweeper;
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

/** WP-3196 차례인 동안 정지된 결재자 주기 점검 — 찾아서 한 번만, 단계가 바뀌면 다시 알리는지 확인한다. */
@Transactional
@RecordApplicationEvents
class ApprovalUnavailableSweepTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApprovalUnavailableSweeper sweeper;
  @Autowired ApprovalNotifier notifier;
  @Autowired ApplicationEvents events;

  private long drafter;
  private long a;
  private long b;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    drafter = member();
    a = member();
    b = member();
    formId =
        formRepository
            .insert(
                drafter,
                "점검 양식",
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
  void sweep_notifies_suspended_turn_user() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    int before = unavailableEvents().size();
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    List<ApprovalNotifyEvent> es = unavailableEvents().subList(before, unavailableEvents().size());
    assertThat(es).hasSize(1);
    assertThat(es.get(0).recipientIds()).containsExactly(drafter);
    assertThat(es.get(0).actorId()).isNull();
    assertThat(notifiedSeq(id)).isEqualTo(0);
  }

  @Test
  void sweep_is_idempotent() throws Exception {
    submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    int after = unavailableEvents().size();
    assertThat(sweeper.sweepTenant(1L)).isZero();
    assertThat(unavailableEvents()).hasSize(after);
  }

  @Test
  void sweep_renotifies_on_next_step() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    // 첫 단계(seq 0) 처리 불가를 이미 알린 상태에서 A 가 동의해 차례가 B(seq 1)로 넘어간다.
    TestFixtures.suspendMember(dsl, a, 1L);
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    assertThat(notifiedSeq(id)).isEqualTo(0);
    // 정지는 되돌리기 어려우니 알린 표시만 남기고, 실제 차례 이동은 다른 문서로 만들지 않고 차례를 직접 옮긴다.
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.CURRENT_SEQ, 1)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
    TestFixtures.suspendMember(dsl, b, 1L);
    int before = unavailableEvents().size();
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    assertThat(unavailableEvents()).hasSize(before + 1);
    assertThat(notifiedSeq(id)).isEqualTo(1);
  }

  /** 점검이 후보를 읽은 뒤 기안자가 회수한 문서 — 뒤늦은 처리 불가 알림을 보내지 않는다. */
  @Test
  void withdrawn_after_candidate_read_not_notified() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    call(
            post(DOCS + "/" + id + "/withdraw")
                .content(om.writeValueAsString(Map.of("version", 1))),
            drafter)
        .andExpect(status().isOk());
    assertThat(notifier.unavailable(id, drafter, 0)).isFalse();
    assertThat(unavailableEvents()).isEmpty();
    assertThat(notifiedSeq(id)).isNull();
  }

  /** 정지된 동안 차례가 넘어온 결재자 — 복귀하면 점검이 차례를 한 번 알리고 표시를 비운다. */
  @Test
  void recovered_turn_user_gets_turn_once() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    TestFixtures.suspendMember(dsl, b, 1L);
    act(id, "agree", a, 1).andExpect(status().isOk());
    assertThat(notifiedSeq(id)).isEqualTo(1);
    assertThat(turnEventsTo(b)).isEmpty();

    activate(b);
    assertThat(sweeper.sweepTenant(1L)).isZero();
    assertThat(turnEventsTo(b)).hasSize(1);
    assertThat(turnEventsTo(b).get(0).actorId()).isNull();
    assertThat(notifiedSeq(id)).isNull();

    sweeper.sweepTenant(1L);
    assertThat(turnEventsTo(b)).hasSize(1);
  }

  /** 복귀했다가 같은 단계에서 다시 정지되면 기안자에게 다시 알린다. */
  @Test
  void suspended_again_after_recovery_renotifies() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    activate(a);
    assertThat(sweeper.sweepTenant(1L)).isZero();
    TestFixtures.suspendMember(dsl, a, 1L);
    assertThat(sweeper.sweepTenant(1L)).isEqualTo(1);
    assertThat(unavailableEvents()).hasSize(2);
    assertThat(notifiedSeq(id)).isEqualTo(0);
  }

  /** 기안자도 정지됐으면 알림은 나가지 않지만 표시는 남아, 결재자가 복귀하면 차례를 알린다. */
  @Test
  void suspended_drafter_not_notified_but_marked() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    TestFixtures.suspendMember(dsl, drafter, 1L);
    sweeper.sweepTenant(1L);
    assertThat(unavailableEvents()).isEmpty();
    assertThat(notifiedSeq(id)).isEqualTo(0);
    int before = turnEventsTo(a).size();
    activate(a);
    sweeper.sweepTenant(1L);
    assertThat(turnEventsTo(a)).hasSize(before + 1);
  }

  @Test
  void active_turn_user_not_notified() throws Exception {
    submitted(step("APPROVAL", a));
    assertThat(sweeper.sweepTenant(1L)).isZero();
    assertThat(unavailableEvents()).isEmpty();
  }

  private List<ApprovalNotifyEvent> unavailableEvents() {
    return events.stream(ApprovalNotifyEvent.class)
        .filter(e -> e.kind() == ApprovalNotifyKind.APPROVER_UNAVAILABLE)
        .toList();
  }

  private List<ApprovalNotifyEvent> turnEventsTo(long userId) {
    return events.stream(ApprovalNotifyEvent.class)
        .filter(e -> e.kind() == ApprovalNotifyKind.TURN && e.recipientIds().contains(userId))
        .toList();
  }

  /** 정지된 구성원을 다시 활성으로. */
  private void activate(long userId) {
    dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .where(MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.eq(1L)))
        .execute();
  }

  private Integer notifiedSeq(long id) {
    return dsl.select(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ)
        .from(APPROVAL_DOCUMENT)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .fetchOne(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ);
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 결재선을 넣어 임시 저장한 뒤 상신한 문서. */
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

  private ResultActions act(long id, String action, long caller, int version) throws Exception {
    return call(
        post(DOCS + "/" + id + "/" + action)
            .content(om.writeValueAsString(Map.of("version", version))),
        caller);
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
