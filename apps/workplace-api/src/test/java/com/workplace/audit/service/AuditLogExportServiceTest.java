package com.workplace.audit.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.exception.AuditLogExportLimitException;
import com.workplace.audit.repository.AuditLogRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 감사 로그 CSV 내보내기 서비스(WP-2656) — 목록과 같은 필터·정렬, 시각 변환, 상한, 감사 기록, 격리. */
@Transactional
class AuditLogExportServiceTest extends IntegrationTestBase {

  @Autowired private AuditLogExportService service;
  @Autowired private AuditLogService auditLogService;
  @Autowired private AuditLogRepository repository;
  @Autowired private DSLContext dsl;

  @BeforeEach
  void setUp() {
    // 다른 테스트 클래스가 커밋한 잔류 행 제거
    dsl.deleteFrom(AUDIT_LOG).execute();
    ReflectionTestUtils.setField(service, "limit", 50_000);
  }

  /** 행을 남기고 action_time 을 지정한 값으로 맞춘다. */
  private long seed(
      Long userId,
      String username,
      String action,
      String description,
      String result,
      LocalDateTime time) {
    long id =
        auditLogService.log(
            userId,
            username,
            action,
            "dataset",
            "1",
            description,
            "1.1.1.1",
            "ua",
            result,
            null,
            null);
    dsl.update(AUDIT_LOG).set(AUDIT_LOG.ACTION_TIME, time).where(AUDIT_LOG.ID.eq(id)).execute();
    return id;
  }

  private static AuditLogFilter filter(
      String search,
      Long userId,
      String action,
      String result,
      LocalDateTime start,
      LocalDateTime end) {
    return new AuditLogFilter(search, userId, action, null, result, start, end);
  }

  @Test
  void export_filtersMatchList() {
    seed(null, "alice", "CREATE", "a1", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    seed(null, "bob", "DELETE", "b1", "FAILURE", LocalDateTime.of(2026, 1, 5, 0, 0));
    seed(null, "alice", "DELETE", "a2", "SUCCESS", LocalDateTime.of(2026, 1, 10, 0, 0));
    seed(null, "bob", "CREATE", "b2", "SUCCESS", LocalDateTime.of(2026, 1, 15, 0, 0));

    List<AuditLogFilter> filters =
        List.of(
            filter(null, null, null, null, null, null),
            filter("alice", null, null, null, null, null),
            filter(null, null, "DELETE", null, null, null),
            filter(null, null, null, "SUCCESS", null, null),
            filter(
                null,
                null,
                null,
                null,
                LocalDateTime.of(2026, 1, 5, 0, 0),
                LocalDateTime.of(2026, 1, 10, 0, 0)),
            filter("bob", null, "DELETE", "FAILURE", null, null));
    for (AuditLogFilter f : filters) {
      long listTotal =
          repository
              .findAll(
                  f.search(),
                  f.userId(),
                  f.actionType(),
                  f.resource(),
                  f.result(),
                  f.startDate(),
                  f.endDate(),
                  0,
                  100)
              .totalElements();
      // 내보내기가 DATA_EXPORT 행을 남기므로 목록 총 건수는 내보내기 전에 센다(위 listTotal).
      List<AuditLogResponse> rows = service.prepare(f, null).rows();
      assertThat(rows).hasSize((int) listTotal);
      if (f.actionType() != null) {
        assertThat(rows).allMatch(r -> r.actionType().equals(f.actionType()));
      }
      if (f.result() != null) {
        assertThat(rows).allMatch(r -> r.result().equals(f.result()));
      }
      if (f.startDate() != null) {
        assertThat(rows)
            .allMatch(
                r ->
                    !r.actionTime().isBefore(f.startDate())
                        && !r.actionTime().isAfter(f.endDate()));
      }
    }
  }

  @Test
  void export_orderedNewestFirst() {
    LocalDateTime t = LocalDateTime.of(2026, 3, 1, 0, 0);
    long first = seed(null, "a", "CREATE", "x", "SUCCESS", t);
    long second = seed(null, "a", "CREATE", "y", "SUCCESS", t);
    List<AuditLogResponse> rows =
        service.prepare(filter(null, null, null, null, null, null), null).rows();
    assertThat(rows.get(0).id()).isEqualTo(second);
    assertThat(rows.get(1).id()).isEqualTo(first);
  }

  @Test
  void export_actionTimeConvertedToKst() {
    seed(null, "a", "CREATE", "x", "SUCCESS", LocalDateTime.of(2026, 1, 1, 15, 30, 0));
    AuditLogResponse r =
        service.prepare(filter(null, null, null, null, null, null), null).rows().get(0);
    assertThat(AuditLogCsv.toRow(r).get(0)).isEqualTo("2026-01-02 00:30:00");
    assertThat(AuditLogCsv.HEADERS)
        .containsExactly(
            "시각(KST)",
            "사용자",
            "액션",
            "리소스",
            "리소스 ID",
            "설명",
            "결과",
            "IP",
            "User-Agent",
            "오류 메시지",
            "메타데이터");
  }

  @Test
  void export_rowWithNewlineAndNullMetadata() throws Exception {
    seed(null, "a", "CREATE", "a,b\nc", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    AuditLogResponse r =
        service.prepare(filter(null, null, null, null, null, null), null).rows().get(0);
    List<String> row = AuditLogCsv.toRow(r);
    assertThat(row.get(5)).isEqualTo("a,b\nc");
    assertThat(row.get(10)).isEmpty();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    com.workplace.global.export.CsvWriter.write(AuditLogCsv.HEADERS, List.of(row), out);
    assertThat(out.toString(StandardCharsets.UTF_8)).contains("\"a,b\nc\"");
  }

  @Test
  void export_searchWithPercent_matchesLiterally() {
    seed(null, "a", "CREATE", "100%", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    seed(null, "a", "CREATE", "1000", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    List<AuditLogResponse> rows =
        service.prepare(filter("%", null, null, null, null, null), null).rows();
    assertThat(rows).extracting(AuditLogResponse::description).containsExactly("100%");
  }

  @Test
  void export_overLimit_throwsAndDoesNotLog() {
    ReflectionTestUtils.setField(service, "limit", 2);
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    AuditLogFilter f = filter(null, null, null, null, null, null);
    assertThatThrownBy(() -> service.prepare(f, null))
        .isInstanceOf(AuditLogExportLimitException.class)
        .hasMessage("내보낼 감사 로그가 50,000건을 넘습니다 — 기간을 좁혀 주세요")
        .extracting(e -> ((AuditLogExportLimitException) e).status().value())
        .isEqualTo(400);
    assertThat(dsl.fetchCount(AUDIT_LOG, AUDIT_LOG.ACTION_TYPE.eq("DATA_EXPORT"))).isZero();
  }

  @Test
  void findAllForExport_appliesLimit() {
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    assertThat(repository.findAllForExport(filter(null, null, null, null, null, null), 2))
        .hasSize(2);
  }

  @Test
  void export_logsDataExport() throws Exception {
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    List<AuditLogResponse> rows =
        service.prepare(filter(null, null, "CREATE", null, null, null), null).rows();
    assertThat(rows).hasSize(3);
    var logs = dsl.selectFrom(AUDIT_LOG).where(AUDIT_LOG.ACTION_TYPE.eq("DATA_EXPORT")).fetch();
    assertThat(logs).hasSize(1);
    assertThat(logs.get(0).getResource()).isEqualTo("audit_log");
    assertThat(logs.get(0).getDescription()).isEqualTo("감사 로그 CSV 내보내기: 3건");
    // 메타데이터를 JSON 으로 파싱해 count 와 필터 값을 정확히 단언한다.
    JsonNode meta = new ObjectMapper().readTree(logs.get(0).getMetadata().data());
    assertThat(meta.get("count").asInt()).isEqualTo(3);
    assertThat(meta.get("actionType").asText()).isEqualTo("CREATE");
    assertThat(meta.has("search")).isFalse();
    // 행위자 userId 가 없으면 서비스가 system 으로 기록한다.
    assertThat(logs.get(0).getUsername()).isEqualTo("system");
    assertThat(rows).noneMatch(r -> r.id().equals(logs.get(0).getId()));
  }

  @Test
  void export_excludesOtherTenant() {
    long other = TestFixtures.createTenant(dsl, "ACTIVE");
    long mine = com.workplace.global.tenant.TenantContext.require();
    useTenant(other);
    seed(null, "other-tenant", "CREATE", "hidden", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    useTenant(mine);
    seed(null, "mine", "CREATE", "visible", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    List<AuditLogResponse> rows =
        service.prepare(filter(null, null, "CREATE", null, null, null), null).rows();
    assertThat(rows).extracting(AuditLogResponse::username).containsExactly("mine");
  }

  @Test
  void export_filenamePattern() {
    var p = service.prepare(filter(null, null, null, null, null, null), null);
    assertThat(p.filename()).matches("^감사-로그-\\d{8}-\\d{4}\\.csv$");
  }

  @Test
  void filter_toMetadata_skipsBlankAndFormatsDates() {
    Map<String, Object> m =
        new AuditLogFilter("", 5L, " ", "dataset", null, LocalDateTime.of(2026, 1, 1, 0, 0), null)
            .toMetadata();
    assertThat(m)
        .containsOnlyKeys("userId", "resource", "startDate")
        .containsEntry("startDate", "2026-01-01T00:00");
  }
}
