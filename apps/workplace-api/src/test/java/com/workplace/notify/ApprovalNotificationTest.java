package com.workplace.notify;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.NOTIFICATION;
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
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationType;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.push.InboxPushRequestedEvent;
import com.workplace.notify.push.PushContentService;
import com.workplace.notify.push.PushMessage;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.notify.service.NotificationService;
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
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 결재 알림(WP-3196) — 결재 API 로 상신·처리한 뒤 결재가 낸 {@link ApprovalNotifyEvent} 를 알림 리스너에 넘겨, 받는 사람별 알림 행·열람
 * 필드·알림 설정 필터·테넌트 격리·푸시 문구를 확인한다.
 *
 * <p>@Transactional: 커밋 뒤(AFTER_COMMIT) 리스너는 테스트 트랜잭션 안에서 발화하지 않으므로, 결재가 낸 이벤트를 꺼내 리스너 본문(@Async
 * 프록시를 벗긴 대상)을 같은 스레드에서 직접 부른다(게시판 BoardNotificationTest 와 같은 방식).
 */
@Transactional
@RecordApplicationEvents
class ApprovalNotificationTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApplicationEvents events;
  @Autowired NotificationDispatcher dispatcherProxy;
  @Autowired NotificationService notifications;
  @Autowired NotificationSettingRepository settings;
  @Autowired PushContentService pushContent;
  @Autowired ApprovalNotifier notifier;

  private NotificationDispatcher dispatcher;
  private long drafter;
  private long a;
  private long b;
  private long c;
  private long formId;

  /** 이미 알림 리스너에 넘긴 이벤트 수 — 같은 이벤트를 두 번 넘기지 않는다. */
  private int dispatched;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    dispatcher = AopTestUtils.getUltimateTargetObject(dispatcherProxy);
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
  void turn_notification_has_document_fields() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b), step("REFERENCE", c));
    flush();

    NotificationResponse n = notifications.listRecent(a, 20, 0).getFirst();
    assertThat(n.type()).isEqualTo("APPROVAL_TURN");
    assertThat(n.approvalDocumentId()).isEqualTo(id);
    assertThat(n.approvalTitle()).isEqualTo("제목");
    assertThat(n.approvalDocNumber()).isNotBlank();
    assertThat(n.approvalTurnKind()).isEqualTo("AGREEMENT");
    assertThat(n.actorId()).isEqualTo(drafter);
    // 결재 알림이 아닌 칸은 비어 있다.
    assertThat(n.issueId()).isNull();
    assertThat(n.boardPostId()).isNull();
  }

  @Test
  void turn_kind_null_after_handled() throws Exception {
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    flush();
    assertThat(notifications.listRecent(a, 20, 0).getFirst().approvalTurnKind())
        .isEqualTo("AGREEMENT");

    act(id, "agree", a, 1, null).andExpect(status().isOk());
    flush();

    // 내 차례가 지나간 알림은 바로 처리 단추를 못 쓰도록 차례 종류가 비고, 다음 사람 알림은 APPROVAL 이다.
    assertThat(notifications.listRecent(a, 20, 0).getFirst().approvalTurnKind()).isNull();
    assertThat(notifications.listRecent(b, 20, 0).getFirst().approvalTurnKind())
        .isEqualTo("APPROVAL");
  }

  @Test
  void reference_notified_on_submit() throws Exception {
    long id = submitted(step("APPROVAL", a), step("REFERENCE", c));
    flush();

    NotificationResponse n = notifications.listRecent(c, 20, 0).getFirst();
    assertThat(n.type()).isEqualTo("APPROVAL_REFERENCE");
    assertThat(n.approvalDocumentId()).isEqualTo(id);
    assertThat(n.approvalTurnKind()).isNull();
  }

  @Test
  void drafter_gets_approved_rejected_held() throws Exception {
    long approved = submitted(step("APPROVAL", a));
    act(approved, "approve", a, 1, null).andExpect(status().isOk());
    long rejected = submitted(step("APPROVAL", a));
    act(rejected, "reject", a, 1, "다시").andExpect(status().isOk());
    long held = submitted(step("APPROVAL", a));
    act(held, "hold", a, 1, "확인 중").andExpect(status().isOk());
    flush();

    Map<Long, String> types = new LinkedHashMap<>();
    for (NotificationResponse n : notifications.listRecent(drafter, 20, 0)) {
      types.put(n.approvalDocumentId(), n.type());
    }
    assertThat(types)
        .containsEntry(approved, "APPROVAL_APPROVED")
        .containsEntry(rejected, "APPROVAL_REJECTED")
        .containsEntry(held, "APPROVAL_HELD");
  }

  @Test
  void setting_off_suppresses() throws Exception {
    settings.upsertCell(b, NotificationSettingItem.APPROVAL_TURN, NotificationActor.HUMAN, false);
    submitted(step("APPROVAL", b), step("REFERENCE", c));
    flush();

    assertThat(notifications.listRecent(b, 20, 0)).isEmpty();
    // 다른 줄(참조)은 영향이 없다.
    assertThat(notifications.listRecent(c, 20, 0)).hasSize(1);
  }

  @Test
  void unavailable_uses_human_column() throws Exception {
    long id = submitted(step("APPROVAL", a));
    long off = member();
    settings.upsertCell(
        off, NotificationSettingItem.APPROVAL_APPROVER_UNAVAILABLE, NotificationActor.HUMAN, false);

    // 행위자 없는 이벤트 — 사람 칸으로 판정해 끈 사람만 빠진다.
    dispatcher.onApprovalNotify(
        new ApprovalNotifyEvent(
            1L, id, ApprovalNotifyKind.APPROVER_UNAVAILABLE, null, List.of(drafter, off)));

    NotificationResponse n = notifications.listRecent(drafter, 20, 0).getFirst();
    assertThat(n.type()).isEqualTo("APPROVAL_APPROVER_UNAVAILABLE");
    assertThat(n.actorId()).isNull();
    assertThat(notifications.listRecent(off, 20, 0)).isEmpty();
  }

  /** 처리 불가 알림은 문서가 그 차례에 멈춰 있는 동안만 approverUnavailable 이다 — 회수하면 거짓. */
  @Test
  void approver_unavailable_only_while_stuck() throws Exception {
    long id = submitted(step("APPROVAL", a));
    TestFixtures.suspendMember(dsl, a, 1L);
    assertThat(notifier.unavailable(id, drafter, 0)).isTrue();
    flush();
    assertThat(notifications.listRecent(drafter, 20, 0).getFirst().approverUnavailable()).isTrue();

    // 결재자가 복귀하면 주기 점검을 기다리지 않고 바로 꺼진다.
    setMembership(a, "ACTIVE");
    assertThat(notifications.listRecent(drafter, 20, 0).getFirst().approverUnavailable()).isFalse();
    setMembership(a, "SUSPENDED");
    assertThat(notifications.listRecent(drafter, 20, 0).getFirst().approverUnavailable()).isTrue();

    act(id, "withdraw", drafter, 1, null).andExpect(status().isOk());
    assertThat(notifications.listRecent(drafter, 20, 0).getFirst().approverUnavailable()).isFalse();
  }

  /** 결재자의 워크스페이스 멤버십 상태를 바꾼다(정지·복귀). */
  private void setMembership(long userId, String status) {
    dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, status)
        .where(MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.eq(1L)))
        .execute();
  }

  @Test
  void tenant_isolated() throws Exception {
    long id = submitted(step("APPROVAL", a));
    long otherTenant = TestFixtures.createTenant(dsl, "ACTIVE");
    long outsider = TestFixtures.createHuman(dsl);
    TestFixtures.addMember(dsl, outsider, otherTenant);
    // 커밋 뒤 비동기 스레드에는 테넌트가 없다 — 리스너가 이벤트의 테넌트를 다시 세워야 한다.
    TenantContext.clear();
    flush();
    TenantContext.set(1L);

    assertThat(notifications.listRecent(a, 20, 0)).hasSize(1);
    assertThat(notifications.listRecent(outsider, 20, 0)).isEmpty();
    assertThat(
            dsl.fetchValue("select tenant_id from notification where approval_document_id = ?", id))
        .isEqualTo(1L);
  }

  @Test
  void not_listed_once_recipient_leaves_the_line() throws Exception {
    long id = submitted(step("APPROVAL", a), step("REFERENCE", c));
    flush();
    assertThat(notifications.listRecent(c, 20, 0)).hasSize(1);
    assertThat(notifications.countUnread(c)).isEqualTo(1);

    // 결재선에서 빠진 사람에게는 문서 제목을 계속 보여 주지 않는다(기안자가 아니고 결재선에도 없다).
    dsl.execute("delete from approval_line_step where document_id = ? and user_id = ?", id, c);

    assertThat(notifications.listRecent(c, 20, 0)).isEmpty();
    assertThat(notifications.countUnread(c)).isZero();
    assertThat(dsl.fetchCount(NOTIFICATION, NOTIFICATION.RECIPIENT_ID.eq(c))).isEqualTo(1);
  }

  @Test
  void push_title_body_and_url() throws Exception {
    long id = submitted(step("APPROVAL", a));
    flush();

    InboxPushRequestedEvent push = events.stream(InboxPushRequestedEvent.class).toList().getLast();
    PushMessage message = pushContent.forInbox(push);
    assertThat(message.title()).isEqualTo("제목");
    assertThat(message.body()).isEqualTo("결재 차례입니다");
    assertThat(message.url()).isEqualTo("/approval/documents/" + id + "?box=pending");
    assertThat(message.tag()).isEqualTo("approval-" + id);
  }

  @Test
  void push_url_box_per_kind() throws Exception {
    long id = submitted(step("APPROVAL", a));
    Map<NotificationType, String> boxes =
        Map.of(
            NotificationType.APPROVAL_TURN, "pending",
            NotificationType.APPROVAL_REFERENCE, "reference",
            NotificationType.APPROVAL_APPROVED, "my-approved",
            NotificationType.APPROVAL_REJECTED, "my-rejected",
            NotificationType.APPROVAL_HELD, "my-in-progress",
            NotificationType.APPROVAL_APPROVER_UNAVAILABLE, "my-in-progress");
    boxes.forEach(
        (type, box) -> {
          PushMessage m =
              pushContent.forInbox(
                  InboxPushRequestedEvent.approval(1L, type, List.of(a), drafter, id));
          assertThat(m.url())
              .as(type.name())
              .isEqualTo("/approval/documents/" + id + "?box=" + box);
        });
  }

  /* ───────── 실행 ───────── */

  /** 결재가 낸 이벤트 중 아직 넘기지 않은 것을 알림 리스너에 순서대로 넘긴다. */
  private void flush() {
    List<ApprovalNotifyEvent> all = events.stream(ApprovalNotifyEvent.class).toList();
    for (ApprovalNotifyEvent e : all.subList(dispatched, all.size())) {
      dispatcher.onApprovalNotify(e);
    }
    dispatched = all.size();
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
