package com.workplace.audit.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.audit.dto.AuditLogExportKey;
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
    ReflectionTestUtils.setField(service, "pageSize", 1_000);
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

  /** 준비 결과의 행을 키셋 페이지(readPage)로 이어 읽어 응답 목록으로 모은다. */
  private List<AuditLogResponse> rowsOf(AuditLogExportService.Prepared p) {
    List<AuditLogResponse> out = new java.util.ArrayList<>();
    AuditLogExportKey after = null;
    while (out.size() < p.count()) {
      List<AuditLogResponse> page = service.readPage(p, after);
      if (page.isEmpty()) break;
      out.addAll(page);
      AuditLogResponse last = page.get(page.size() - 1);
      after = new AuditLogExportKey(last.actionTime(), last.id());
    }
    return out;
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
      List<AuditLogResponse> rows = rowsOf(service.prepare(f, null));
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
        rowsOf(service.prepare(filter(null, null, null, null, null, null), null));
    assertThat(rows.get(0).id()).isEqualTo(second);
    assertThat(rows.get(1).id()).isEqualTo(first);
  }

  @Test
  void export_actionTimeConvertedToKst() {
    seed(null, "a", "CREATE", "x", "SUCCESS", LocalDateTime.of(2026, 1, 1, 15, 30, 0));
    AuditLogResponse r =
        rowsOf(service.prepare(filter(null, null, null, null, null, null), null)).get(0);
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
        rowsOf(service.prepare(filter(null, null, null, null, null, null), null)).get(0);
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
        rowsOf(service.prepare(filter("%", null, null, null, null, null), null));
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
  void countForExport_cappedAtMax() {
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    AuditLogFilter f = filter(null, null, null, null, null, null);
    AuditLogExportKey anchor = repository.findFirstExportKey(f, Long.MAX_VALUE).orElseThrow();
    assertThat(repository.countForExport(f, anchor, Long.MAX_VALUE, 2)).isEqualTo(2);
    assertThat(repository.countForExport(f, anchor, Long.MAX_VALUE, 10)).isEqualTo(3);
  }

  @Test
  void prepare_noRows_countZeroAnchorNull() {
    var p = service.prepare(filter("no-such-text", null, null, null, null, null), null);
    assertThat(p.count()).isZero();
    assertThat(p.anchor()).isNull();
    assertThat(service.readPage(p, null)).isEmpty();
  }

  @Test
  void readPage_keysetPagesWithoutGapOrDuplicate_acrossSameActionTime() {
    ReflectionTestUtils.setField(service, "pageSize", 3);
    LocalDateTime same = LocalDateTime.of(2026, 5, 1, 0, 0);
    // 경계(3·4번째)에 걸리도록 일부 행의 시각을 같게 둔다.
    List<Long> ids = new java.util.ArrayList<>();
    ids.add(seed(null, "a", "CREATE", "r0", "SUCCESS", LocalDateTime.of(2026, 5, 1, 9, 0)));
    ids.add(seed(null, "a", "CREATE", "r1", "SUCCESS", same));
    ids.add(seed(null, "a", "CREATE", "r2", "SUCCESS", same));
    ids.add(seed(null, "a", "CREATE", "r3", "SUCCESS", same));
    ids.add(seed(null, "a", "CREATE", "r4", "SUCCESS", same));
    ids.add(seed(null, "a", "CREATE", "r5", "SUCCESS", LocalDateTime.of(2026, 4, 1, 0, 0)));
    ids.add(seed(null, "a", "CREATE", "r6", "SUCCESS", LocalDateTime.of(2026, 3, 1, 0, 0)));
    var p = service.prepare(filter(null, null, "CREATE", null, null, null), null);
    assertThat(p.count()).isEqualTo(7);
    // 실제 내보내기 경로(AuditLogExportRows)로도 7행이 나온다.
    List<List<String>> cells = new java.util.ArrayList<>();
    new AuditLogExportRows(service, p).forEach(cells::add);
    assertThat(cells).hasSize(7);
    List<AuditLogResponse> rows = rowsOf(p);
    assertThat(rows)
        .extracting(AuditLogResponse::id)
        .containsExactly(
            ids.get(0), ids.get(4), ids.get(3), ids.get(2), ids.get(1), ids.get(5), ids.get(6));
  }

  // WP-2666: count 는 상한이 아니다 — count 를 일부러 줄여도 범위(anchor·maxId) 안 모든 행이 나온다(정상 행을 자르지 않는다).
  @Test
  void rows_withReducedCount_stillEmitAllRowsInRange() {
    ReflectionTestUtils.setField(service, "pageSize", 2);
    for (int i = 0; i < 5; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    var p = service.prepare(filter(null, null, "CREATE", null, null, null), null);
    var smaller =
        new AuditLogExportService.Prepared(p.filename(), p.filter(), p.anchor(), p.maxId(), 2);
    int n = 0;
    for (var row : new AuditLogExportRows(service, smaller)) {
      n++;
    }
    assertThat(n).isEqualTo(5);
  }

  // WP-2666: maxId 를 먼저 잡고 anchor 도 그 범위에서 구한다 — maxId 뒤에 들어온 행이 anchor 가 되지 않는다.
  @Test
  void findFirstExportKey_respectsMaxId() {
    long early = seed(null, "a", "CREATE", "e", "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    seed(null, "a", "CREATE", "later", "SUCCESS", LocalDateTime.of(2026, 6, 1, 0, 0));
    var key = repository.findFirstExportKey(filter(null, null, null, null, null, null), early);
    assertThat(key).isPresent();
    assertThat(key.get().id()).isEqualTo(early);
  }

  // WP-2666: 필터 없이 내보내도 이번 DATA_EXPORT 행(prepare 안에서 기록)은 파일에 들어가지 않는다.
  @Test
  void rows_excludeOwnDataExportRow_withoutActionFilter() {
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    var p = service.prepare(filter(null, null, null, null, null, null), null);
    assertThat(p.count()).isEqualTo(3);
    assertThat(rowsOf(p)).extracting(AuditLogResponse::actionType).doesNotContain("DATA_EXPORT");
  }

  // WP-2666: prepare 뒤에 action_time 을 과거로 둔 행이 늦게 들어와도(id 가 maxId 초과) 파일에 없다.
  @Test
  void rows_excludeLateRowWithPastActionTime() {
    ReflectionTestUtils.setField(service, "pageSize", 2);
    // 서로 다른 시각의 원래 행 3개 — 늦은 행을 그 사이 시각에 넣어, 정렬상 끝이 아니라 중간에 끼게 한다(maxId 조건만이 걸러낼 수 있다).
    List<Long> original = new java.util.ArrayList<>();
    for (int i = 1; i <= 3; i++) {
      original.add(
          seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, i, 0, 0)));
    }
    var p = service.prepare(filter(null, null, "CREATE", null, null, null), null);
    long late = seed(null, "a", "CREATE", "late", "SUCCESS", LocalDateTime.of(2026, 1, 2, 12, 0));
    List<AuditLogResponse> rows = rowsOf(p);
    assertThat(rows).hasSize(p.count()).extracting(AuditLogResponse::id).doesNotContain(late);
    assertThat(rows).extracting(AuditLogResponse::id).containsExactlyInAnyOrderElementsOf(original);
    List<List<String>> cells = new java.util.ArrayList<>();
    new AuditLogExportRows(service, p).forEach(cells::add);
    assertThat(cells).hasSize(p.count());
  }

  @Test
  void rows_excludeRowsAddedAfterPrepare() {
    ReflectionTestUtils.setField(service, "pageSize", 2);
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    var p = service.prepare(filter(null, null, "CREATE", null, null, null), null);
    // 시작 뒤에 더 최근 행이 쌓여도 count 만큼만, 새 행 없이 읽는다.
    long late = seed(null, "a", "CREATE", "late", "SUCCESS", LocalDateTime.of(2027, 1, 1, 0, 0));
    List<List<String>> cells = new java.util.ArrayList<>();
    new AuditLogExportRows(service, p).forEach(cells::add);
    assertThat(cells).hasSize(3);
    assertThat(rowsOf(p)).extracting(AuditLogResponse::id).doesNotContain(late);
  }

  @Test
  void export_logsDataExport() throws Exception {
    for (int i = 0; i < 3; i++) {
      seed(null, "a", "CREATE", "x" + i, "SUCCESS", LocalDateTime.of(2026, 1, 1, 0, 0));
    }
    List<AuditLogResponse> rows =
        rowsOf(service.prepare(filter(null, null, "CREATE", null, null, null), null));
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
        rowsOf(service.prepare(filter(null, null, "CREATE", null, null, null), null));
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
