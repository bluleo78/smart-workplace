package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_DOC_SEQUENCE;
import static com.workplace.jooq.Tables.APPROVAL_FORM;
import static com.workplace.jooq.Tables.APPROVAL_HISTORY;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.approval.domain.FieldType;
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
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3190 결재 문서 동시 처리 — 같은 version 으로 두 처리가 동시에 오면 문서 행의 version 조건 UPDATE 로 하나만 반영되고 다른 하나는 409 다.
 * 실제 커밋끼리 겨뤄야 하므로 트랜잭션 없이 돌리고, 만든 행·사용자·문서 순번은 끝나면 되돌린다(다른 테스트에 남기지 않게).
 */
class ApprovalDocumentConcurrencyTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

  private final List<Long> users = new ArrayList<>();
  private final int year = OffsetDateTime.now(ApprovalSettingService.SEOUL).getYear();
  private Integer sequenceBefore;
  private long drafter;
  private long approver;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    // 상신이 커밋하며 올리는 올해 문서 순번을 끝나고 되돌리려고 지금 값을 적어 둔다.
    sequenceBefore =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER)
                    .from(APPROVAL_DOC_SEQUENCE)
                    .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                    .fetchOne(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER));
    drafter = member();
    approver = member();
    formId =
        callInTenant(
            1L,
            () ->
                formRepository
                    .insert(
                        drafter,
                        "동시 처리 양식",
                        "",
                        "",
                        List.of(new FormField("memo", "메모", FieldType.TEXT, false, List.of(), "")),
                        new DefaultLine(true, List.of()),
                        true,
                        99)
                    .id());
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          // 결재선·이력은 문서 FK CASCADE 로 함께 지워진다.
          baseDsl
              .deleteFrom(APPROVAL_DOCUMENT)
              .where(APPROVAL_DOCUMENT.DRAFTER_ID.in(users))
              .execute();
          baseDsl.deleteFrom(APPROVAL_FORM).where(APPROVAL_FORM.ID.eq(formId)).execute();
          if (sequenceBefore == null) {
            baseDsl
                .deleteFrom(APPROVAL_DOC_SEQUENCE)
                .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                .execute();
          } else {
            baseDsl
                .update(APPROVAL_DOC_SEQUENCE)
                .set(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER, sequenceBefore)
                .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                .execute();
          }
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 승인과_회수를_동시에_보내면_하나만_반영된다() throws Exception {
    long id = submittedDocument();

    CountDownLatch ready = new CountDownLatch(2);
    CountDownLatch go = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<MvcResult> approve = pool.submit(racer(ready, go, id, "approve", approver));
      Future<MvcResult> withdraw = pool.submit(racer(ready, go, id, "withdraw", drafter));
      assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
      go.countDown();
      int approveStatus = approve.get(30, TimeUnit.SECONDS).getResponse().getStatus();
      int withdrawStatus = withdraw.get(30, TimeUnit.SECONDS).getResponse().getStatus();

      assertThat(List.of(approveStatus, withdrawStatus)).containsExactlyInAnyOrder(200, 409);
      String expectedStatus = approveStatus == 200 ? "APPROVED" : "WITHDRAWN";
      String expectedAction = approveStatus == 200 ? "APPROVE" : "WITHDRAW";

      Map<String, Object> state =
          callInTenant(
              1L,
              () -> {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put(
                    "status",
                    baseDsl
                        .select(APPROVAL_DOCUMENT.STATUS)
                        .from(APPROVAL_DOCUMENT)
                        .where(APPROVAL_DOCUMENT.ID.eq(id))
                        .fetchOne(APPROVAL_DOCUMENT.STATUS));
                m.put(
                    "actions",
                    baseDsl
                        .select(APPROVAL_HISTORY.ACTION)
                        .from(APPROVAL_HISTORY)
                        .where(APPROVAL_HISTORY.DOCUMENT_ID.eq(id))
                        .orderBy(APPROVAL_HISTORY.ID)
                        .fetch(APPROVAL_HISTORY.ACTION));
                return m;
              });
      assertThat(state.get("status")).isEqualTo(expectedStatus);
      // 상신 한 줄 뒤에 이긴 쪽 처리 한 줄만 남는다.
      assertThat(state.get("actions")).isEqualTo(List.of("SUBMIT", expectedAction));
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  @Test
  void 재기안을_동시에_두_번_보내면_하나만_만들어진다() throws Exception {
    long id = submittedDocument();
    MvcResult rejected =
        mvc.perform(
                post(DOCS + "/" + id + "/reject")
                    .header("Authorization", bearer(approver))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(om.writeValueAsString(Map.of("version", 1, "comment", "다시"))))
            .andReturn();
    assertThat(rejected.getResponse().getStatus()).isEqualTo(200);

    CountDownLatch ready = new CountDownLatch(2);
    CountDownLatch go = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<MvcResult> first = pool.submit(racer(ready, go, id, "redraft", drafter));
      Future<MvcResult> second = pool.submit(racer(ready, go, id, "redraft", drafter));
      assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
      go.countDown();
      int firstStatus = first.get(30, TimeUnit.SECONDS).getResponse().getStatus();
      int secondStatus = second.get(30, TimeUnit.SECONDS).getResponse().getStatus();

      // 원문서 행 잠금으로 줄을 서 뒤 요청은 앞이 만든 재기안을 보고 409 — 임시 저장은 하나만.
      assertThat(List.of(firstStatus, secondStatus)).containsExactlyInAnyOrder(201, 409);
      int redrafts =
          callInTenant(
              1L,
              () ->
                  baseDsl
                      .selectCount()
                      .from(APPROVAL_DOCUMENT)
                      .where(APPROVAL_DOCUMENT.SOURCE_DOCUMENT_ID.eq(id))
                      .fetchOne(0, int.class));
      assertThat(redrafts).isEqualTo(1);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 두 스레드가 모두 준비된 뒤 같은 신호로 같은 version(1)의 처리를 보낸다. */
  private Callable<MvcResult> racer(
      CountDownLatch ready, CountDownLatch go, long id, String action, long caller) {
    return () -> {
      ready.countDown();
      if (!go.await(10, TimeUnit.SECONDS)) {
        throw new AssertionError("시작 신호가 오지 않았다");
      }
      try {
        return mvc.perform(
                post(DOCS + "/" + id + "/" + action)
                    .header("Authorization", bearer(caller))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(om.writeValueAsString(Map.of("version", 1))))
            .andReturn();
      } finally {
        TenantContext.clear();
      }
    };
  }

  /** 결재자 한 명(approver)으로 상신해 커밋된 문서(version 1). */
  private long submittedDocument() throws Exception {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("formId", formId);
    body.put("title", "동시 처리");
    body.put("line", List.of(Map.of("kind", "APPROVAL", "userId", approver)));
    MvcResult created =
        mvc.perform(
                post(DOCS)
                    .header("Authorization", bearer(drafter))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(om.writeValueAsString(body)))
            .andReturn();
    assertThat(created.getResponse().getStatus()).isEqualTo(201);
    long id = om.readTree(created.getResponse().getContentAsString()).get("id").asLong();
    MvcResult submitted =
        mvc.perform(
                post(DOCS + "/" + id + "/submit")
                    .header("Authorization", bearer(drafter))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(om.writeValueAsString(Map.of("version", 0))))
            .andReturn();
    assertThat(submitted.getResponse().getStatus()).isEqualTo(200);
    return id;
  }

  private String bearer(long userId) {
    return "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L);
  }

  /** 테넌트 1 의 활성 구성원(USER 역할) — 끝나면 지우려고 id 를 모은다. */
  private long member() {
    long id = TestFixtures.createHuman(baseDsl);
    users.add(id);
    TestFixtures.ensureActiveMember(baseDsl, id, 1L);
    TestFixtures.grantRole(baseDsl, id, "USER");
    return id;
  }
}
