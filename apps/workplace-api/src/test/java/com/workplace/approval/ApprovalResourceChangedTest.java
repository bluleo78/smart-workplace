package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.outbound.ApprovalAudienceResolver;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.realtime.ResourceChangedEvent;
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

/** WP-3633 결재 변경 신호 — 상신·처리·회수가 열린 화면을 갱신할 resource.changed(approval) 를 누구에게 내는지 확인한다. */
@Transactional
@RecordApplicationEvents
class ApprovalResourceChangedTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;
  @Autowired ApplicationEvents events;
  @Autowired ApprovalAudienceResolver resolver;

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
                "신호 양식",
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
  void withdraw_signals_drafter_and_line() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b), step("REFERENCE", c));
    int before = signals().size();

    act(id, "withdraw", drafter, 1, null).andExpect(status().isOk());

    List<ResourceChangedEvent> es = since(before);
    assertThat(es).hasSize(1);
    ResourceChangedEvent e = es.get(0);
    assertThat(e.op()).isEqualTo(ResourceChangedEvent.OP_UPDATED);
    assertThat(e.ids()).containsExactly(id);
    assertThat(e.actorId()).isEqualTo(drafter);
    assertThat(e.scopeType()).isEqualTo("APPROVAL_DOCUMENT").isEqualTo(resolver.scopeType());
    assertThat(e.scopeId()).isEqualTo(id);
    assertThat(e.attrs()).isEmpty();
    assertThat(e.extraRecipients()).isEmpty();
    assertThat(resolver.resolve(id))
        .containsExactlyInAnyOrder(drafter, a, b, c)
        .doesNotContain(outsider);
  }

  @Test
  void submit_and_every_action_signal_once() throws Exception {
    int start = signals().size();
    long id = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    assertOne(start, id, drafter);

    int before = signals().size();
    act(id, "agree", a, 1, null).andExpect(status().isOk());
    assertOne(before, id, a);

    before = signals().size();
    act(id, "hold", b, 2, "확인 중").andExpect(status().isOk());
    assertOne(before, id, b);

    before = signals().size();
    act(id, "approve", b, 3, null).andExpect(status().isOk());
    assertOne(before, id, b);

    long rejected = submitted(step("APPROVAL", a));
    before = signals().size();
    act(rejected, "reject", a, 1, "다시").andExpect(status().isOk());
    assertOne(before, rejected, a);

    long disagreed = submitted(step("AGREEMENT", a), step("APPROVAL", b));
    before = signals().size();
    act(disagreed, "disagree", a, 1, "반대").andExpect(status().isOk());
    assertOne(before, disagreed, a);
  }

  @Test
  void rejected_request_signals_nothing() throws Exception {
    long id = submitted(step("APPROVAL", a), step("APPROVAL", b));
    act(id, "approve", a, 1, null).andExpect(status().isOk());
    int before = signals().size();

    // 이미 승인한 사람이 있어 회수할 수 없고, 옛 version 의 승인도 거절된다.
    act(id, "withdraw", drafter, 2, null).andExpect(status().isConflict());
    act(id, "approve", b, 1, null).andExpect(status().isConflict());

    assertThat(since(before)).isEmpty();
  }

  @Test
  void draft_changes_signal_nothing() throws Exception {
    long id = draft(step("APPROVAL", a), step("REFERENCE", c));
    call(
            put(DOCS + "/" + id)
                .content(om.writeValueAsString(Map.of("version", 0, "title", "고친 제목"))),
            drafter)
        .andExpect(status().isOk());
    // 임시 저장은 결재선 사람이 아직 볼 수 없다.
    assertThat(resolver.resolve(id)).containsExactly(drafter);
    call(delete(DOCS + "/" + id + "?version=1"), drafter).andExpect(status().isNoContent());
    assertThat(signals()).isEmpty();
    assertThat(resolver.resolve(id)).isEmpty();

    // 재기안도 본인만 보는 임시 저장을 만들 뿐이라 신호가 없다.
    long withdrawn = submitted(step("APPROVAL", a));
    act(withdrawn, "withdraw", drafter, 1, null).andExpect(status().isOk());
    int before = signals().size();
    call(post(DOCS + "/" + withdrawn + "/redraft"), drafter).andExpect(status().is2xxSuccessful());
    assertThat(since(before)).isEmpty();
  }

  /** before 뒤에 그 문서의 신호가 정확히 1건(처리한 사람이 actor)인지 확인한다. */
  private void assertOne(int before, long id, long actor) {
    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.ids()).containsExactly(id);
              assertThat(e.actorId()).isEqualTo(actor);
            });
  }

  private List<ResourceChangedEvent> signals() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> "approval".equals(e.resource()))
        .toList();
  }

  private List<ResourceChangedEvent> since(int before) {
    List<ResourceChangedEvent> all = signals();
    return all.subList(before, all.size());
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 결재선을 넣은 임시 저장(version 0). */
  @SafeVarargs
  private long draft(Map<String, Object>... line) throws Exception {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "제목");
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("line", new ArrayList<>(List.of(line)));
    return om.readTree(
            call(post(DOCS).content(om.writeValueAsString(m)), drafter)
                .andReturn()
                .getResponse()
                .getContentAsString())
        .get("id")
        .asLong();
  }

  /** 임시 저장한 뒤 상신한 문서(version 1). */
  @SafeVarargs
  private long submitted(Map<String, Object>... line) throws Exception {
    long id = draft(line);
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
