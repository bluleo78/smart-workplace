package com.workplace.audit;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.audit.controller.AuditLogController;
import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.service.AuditLogExportRows;
import com.workplace.audit.service.AuditLogExportService;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import tools.jackson.databind.ObjectMapper;

/**
 * 감사 로그 CSV 내보내기 스트림(WP-2666) — 커밋되는(비 @Transactional) 시나리오. 본문은 요청 스레드 밖에서 쓰이므로 스트림 스레드에서도 테넌트가
 * 유지돼 자기 워크스페이스 행만 나오는지, 시작 뒤 쌓인 행이 파일에 들어가지 않고 기록의 count 와 파일 행 수가 같은지 본다.
 */
class AuditLogExportStreamTest extends IntegrationTestBase {

  @Autowired private AuditLogController controller;
  @Autowired private AuditLogExportService exportService;
  @Autowired private AuditLogService auditLogService;
  @Autowired private DSLContext dsl;

  private long tenantA;
  private long tenantB;
  private int originalPageSize;

  @BeforeEach
  void setUp() {
    tenantA = 1L;
    tenantB = ensureFixtureTenant("wp-2666-other");
    clean();
    // 공유 컨텍스트의 싱글톤 값을 바꾸므로 원래 값을 기억했다가 tearDown 에서 되돌린다(WP-2666 리뷰 후속) — 하드코딩 값에 기대지 않는다.
    originalPageSize = (int) ReflectionTestUtils.getField(exportService, "pageSize");
    ReflectionTestUtils.setField(exportService, "pageSize", 2);
  }

  @AfterEach
  void tearDown() {
    ReflectionTestUtils.setField(exportService, "pageSize", originalPageSize);
    // 테스트가 세운 테넌트 컨텍스트가 같은 스레드의 다른 테스트로 새지 않게 비운다(WP-2666).
    TenantContext.clear();
    clean();
  }

  private void clean() {
    cleanupInTenant(tenantA, () -> dsl.deleteFrom(AUDIT_LOG).execute());
    cleanupInTenant(tenantB, () -> dsl.deleteFrom(AUDIT_LOG).execute());
  }

  /** 지정 워크스페이스에 CREATE 행을 커밋한다. */
  private void seed(long tenant, String description) {
    callInTenant(
        tenant,
        () ->
            auditLogService.log(
                null,
                "u",
                "CREATE",
                "dataset",
                "1",
                description,
                "1.1.1.1",
                "ua",
                "SUCCESS",
                null,
                null));
  }

  private List<String> dataLines(String csv) {
    String[] lines = csv.substring(1).split("\r\n");
    List<String> out = new ArrayList<>(List.of(lines));
    out.remove(0); // 머리줄
    return out;
  }

  @Test
  void streamThread_seesOnlyOwnTenantRows() throws Exception {
    for (int i = 0; i < 3; i++) {
      seed(tenantA, "mine-" + i);
    }
    seed(tenantB, "other-hidden");

    Authentication auth = mock(Authentication.class);
    when(auth.getPrincipal()).thenReturn(null);
    // 요청 스레드 — 테넌트 A 로 컨트롤러를 부른다(준비는 여기서).
    TenantContext.set(tenantA);
    ResponseEntity<StreamingResponseBody> res =
        controller.export(auth, null, null, "CREATE", null, null, null, null);
    TenantContext.clear();

    // 본문은 별도 스레드(테넌트 컨텍스트가 비어 있는)에서 쓴다.
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    var pool = Executors.newSingleThreadExecutor();
    try {
      pool.submit(
              () -> {
                res.getBody().writeTo(out);
                return null;
              })
          .get();
    } finally {
      pool.shutdown();
    }
    List<String> lines = dataLines(out.toString(StandardCharsets.UTF_8));
    assertThat(lines).hasSize(3);
    assertThat(lines).allMatch(l -> l.contains("mine-"));
    assertThat(String.join("\n", lines)).doesNotContain("other-hidden");
  }

  @Test
  void rowsAddedAfterFirstPage_notInFile_andCountMatchesRecord() throws Exception {
    for (int i = 0; i < 5; i++) {
      seed(tenantA, "row-" + i);
    }
    TenantContext.set(tenantA);
    AuditLogExportService.Prepared p =
        exportService.prepare(
            new AuditLogFilter(null, null, "CREATE", null, null, null, null), null);
    var it = new AuditLogExportRows(exportService, p).iterator();
    List<List<String>> rows = new ArrayList<>();
    rows.add(it.next());
    rows.add(it.next()); // 첫 페이지(2행)를 다 읽은 뒤
    seed(tenantA, "late-row"); // 새 행이 쌓인다
    while (it.hasNext()) {
      rows.add(it.next());
    }
    assertThat(rows).hasSize(5);
    assertThat(rows).noneMatch(r -> String.join(",", r).contains("late-row"));

    String metadata =
        callInTenant(
            tenantA,
            () ->
                dsl.select(AUDIT_LOG.METADATA)
                    .from(AUDIT_LOG)
                    .where(AUDIT_LOG.ACTION_TYPE.eq("DATA_EXPORT"))
                    .fetchOne(AUDIT_LOG.METADATA)
                    .data());
    assertThat(new ObjectMapper().readTree(metadata).get("count").asInt()).isEqualTo(rows.size());
  }

  // WP-2666: prepare 뒤 과거 시각으로 늦게 들어온 행은 파일에 없고, 행 수는 count 와 같다.
  @Test
  void lateRowWithPastActionTime_notInFile() throws Exception {
    for (int i = 0; i < 3; i++) {
      seed(tenantA, "row-" + i);
    }
    TenantContext.set(tenantA);
    AuditLogExportService.Prepared p =
        exportService.prepare(
            new AuditLogFilter(null, null, "CREATE", null, null, null, null), null);
    seed(tenantA, "late-past");
    callInTenant(
        tenantA,
        () ->
            dsl.update(AUDIT_LOG)
                .set(AUDIT_LOG.ACTION_TIME, java.time.LocalDateTime.of(2020, 1, 1, 0, 0))
                .where(AUDIT_LOG.DESCRIPTION.eq("late-past"))
                .execute());
    TenantContext.set(tenantA);
    List<List<String>> rows = new ArrayList<>();
    new AuditLogExportRows(exportService, p).forEach(rows::add);
    assertThat(rows).hasSize(p.count());
    assertThat(rows).noneMatch(r -> String.join(",", r).contains("late-past"));
  }

  // WP-2666: 행위 필터 없이 내보내도 이번 DATA_EXPORT 기록 행은 파일에 없다.
  @Test
  void ownDataExportRow_notInFile_withoutFilter() throws Exception {
    for (int i = 0; i < 3; i++) {
      seed(tenantA, "row-" + i);
    }
    TenantContext.set(tenantA);
    AuditLogExportService.Prepared p =
        exportService.prepare(new AuditLogFilter(null, null, null, null, null, null, null), null);
    List<List<String>> rows = new ArrayList<>();
    new AuditLogExportRows(exportService, p).forEach(rows::add);
    assertThat(rows).hasSize(3);
    assertThat(rows).noneMatch(r -> String.join(",", r).contains("DATA_EXPORT"));
  }

  // WP-2666: 본문을 쓴 뒤 스레드의 이전 테넌트 컨텍스트를 복원한다(비우지 않는다).
  @Test
  void body_restoresPreviousTenantContext() throws Exception {
    seed(tenantA, "row-0");
    Authentication auth = mock(Authentication.class);
    when(auth.getPrincipal()).thenReturn(null);
    TenantContext.set(tenantA);
    ResponseEntity<StreamingResponseBody> res =
        controller.export(auth, null, null, "CREATE", null, null, null, null);
    // 같은 스레드에서 본문을 쓴다 — 이전 값(tenantA)이 남아 있어야 한다.
    res.getBody().writeTo(new ByteArrayOutputStream());
    assertThat(TenantContext.get()).isEqualTo(tenantA);
  }
}
