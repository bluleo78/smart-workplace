package com.workplace.issue.export;

import static com.workplace.issue.export.IssueExportTestFixtures.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.IssueFieldDefResponse;
import com.workplace.issue.dto.IssueFieldEntry;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueTypeSummary;
import com.workplace.issue.dto.MrSummary;
import com.workplace.issue.dto.ParentRef;
import com.workplace.issue.exception.InvalidIssueFilterException;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/** 내보내기 열 구성·값 표기 단위 테스트(DB 불필요). */
class IssueExportColumnsTest {

  private static List<String> headers(List<IssueExportColumn> cols) {
    return cols.stream().map(IssueExportColumn::header).toList();
  }

  private static final List<IssueFieldDefResponse> DEFS =
      List.of(def(7, "고객사", "TEXT", 0), def(9, "영향도", "MULTI_SELECT", 1));

  @Test
  void visibleColumnsFollowScreenOrder() {
    var cols =
        IssueExportColumns.visible(List.of("due", "priority", "assignee"), List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "우선순위", "ID", "제목", "담당자", "마감", "링크");
  }

  /** cols 파라미터가 없으면(null) 기본 열(우선순위·담당자·마감). */
  @Test
  void missingColsMeansDefaultColumns() {
    var cols = IssueExportColumns.visible(null, List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "우선순위", "ID", "제목", "담당자", "마감", "링크");
  }

  /** cols 가 빈 값이면(선택 열을 모두 끔) 고정 열만 — 숨긴 기본 열이 들어가지 않는다(WP-2313 리뷰 후속). */
  @Test
  void emptyColsMeansFixedColumnsOnly() {
    var cols = IssueExportColumns.visible(List.of(), List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "ID", "제목", "링크");
  }

  /** MR 상태 열(WP-2342) — 화면 열과 같은 자리(버전 뒤·시간 앞)에 오고, 값은 대표 라벨(+MR 이 여럿이면 건수), 없으면 빈 칸. */
  @Test
  void mrStateColumnFollowsScreenOrderAndFormatsCell() {
    var cols =
        IssueExportColumns.visible(List.of("estimate", "mrState", "due"), List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "ID", "제목", "마감", "MR 상태", "예상", "링크");
    var mr = cols.get(4);
    var base = issue(1, "t");
    assertThat(mr.value().apply(base)).isEmpty();
    assertThat(mr.value().apply(base.withMrSummary(MrSummary.of(List.of("MERGED")))))
        .isEqualTo("머지됨");
    assertThat(
            mr.value()
                .apply(base.withMrSummary(MrSummary.of(List.of("CLOSED", "OPENED", "MERGED")))))
        .isEqualTo("열림 (MR 3건)");
    assertThat(headers(IssueExportColumns.all(DEFS, i -> "L"))).contains("MR 상태");
  }

  @Test
  void allFieldsAddsEveryField() {
    var h = headers(IssueExportColumns.all(DEFS, i -> "L"));
    assertThat(h)
        .contains(
            "유형", "라벨", "상위 이슈", "에픽", "보고자", "생성일", "수정일", "시작일", "완료일", "사이클", "마일스톤", "구성요소",
            "수정 버전", "영향 버전", "예상", "쓴 시간", "남은 시간", "고객사", "영향도");
    assertThat(new HashSet<>(h)).hasSameSizeAs(h);
    assertThat(h.get(h.size() - 1)).isEqualTo("링크");
  }

  @Test
  void allFieldsKeepsDuplicateNamedCustomFields() {
    var defs =
        List.of(
            def(1, "링크", "TEXT", 0),
            def(2, "링크", "TEXT", 1),
            def(3, "비고", "TEXT", 2),
            def(4, "비고", "TEXT", 3));
    var cols = IssueExportColumns.all(defs, i -> "http://x/" + i.number());
    var h = headers(cols);
    assertThat(h.stream().filter("비고"::equals)).hasSize(2);
    assertThat(h.stream().filter("링크"::equals)).hasSize(3);
    assertThat(h.subList(0, 4)).containsExactly("상태", "우선순위", "ID", "제목");
    IssueExportColumn last = cols.get(cols.size() - 1);
    assertThat(last.header()).isEqualTo("링크");
    assertThat(last.value().apply(issue(5, "t"))).isEqualTo("http://x/5");
  }

  @Test
  void unknownColumnKeysAreSkipped() {
    var cols = IssueExportColumns.visible(List.of("nope", "cf999"), List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "ID", "제목", "링크");
  }

  @Test
  void customFieldsFollowDefinitionOrderAfterBuiltins() {
    var cols = IssueExportColumns.visible(List.of("cf9", "cf7", "due"), DEFS, i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "ID", "제목", "마감", "고객사", "영향도", "링크");
  }

  @Test
  void valuesFormatted() {
    var type = new IssueTypeSummary(1L, "TASK", null, null);
    var epic =
        new ParentRef(
            1,
            "큰일",
            new IssueTypeSummary(2L, "EPIC", null, null),
            null,
            null,
            null,
            null,
            "WP",
            false,
            null,
            null);
    var task = new ParentRef(5, "중간", type, null, null, null, null, "WP", false, null, epic);
    var cf =
        List.of(
            new IssueFieldEntry(7L, "고객사", "TEXT", JSON.valueToTree("ACME")),
            new IssueFieldEntry(9L, "영향도", "MULTI_SELECT", JSON.valueToTree(List.of("A", "B"))));
    IssueResponse i =
        full(
            12,
            "제목",
            "HIGH",
            LocalDate.of(2026, 12, 3),
            Instant.parse("2026-12-03T15:30:00Z"),
            List.of(new UserSummary(1L, "a", "가", "HUMAN"), new UserSummary(2L, "b", "나", "HUMAN")),
            task,
            type,
            cf);
    var cols = IssueExportColumns.all(DEFS, x -> "http://x/" + x.number());
    java.util.function.Function<String, String> v =
        h ->
            cols.stream()
                .filter(c -> c.header().equals(h))
                .findFirst()
                .orElseThrow()
                .value()
                .apply(i);
    assertThat(v.apply("ID")).isEqualTo("WP-12");
    // 시스템 유형은 화면 이름으로(라이브 검증에서 TASK 가 그대로 찍히던 것)
    assertThat(v.apply("유형")).isEqualTo("태스크");
    assertThat(v.apply("상태")).isEqualTo("할 일");
    assertThat(v.apply("우선순위")).isEqualTo("높음");
    assertThat(v.apply("담당자")).isEqualTo("가, 나");
    assertThat(v.apply("마감")).isEqualTo("2026-12-03");
    assertThat(v.apply("생성일")).isEqualTo("2026-12-04 00:30");
    assertThat(v.apply("수정일")).isEmpty();
    assertThat(v.apply("영향도")).isEqualTo("A, B");
    assertThat(v.apply("고객사")).isEqualTo("ACME");
    assertThat(v.apply("상위 이슈")).isEqualTo("WP-5 중간");
    assertThat(v.apply("에픽")).isEqualTo("WP-1 큰일");
    assertThat(v.apply("링크")).isEqualTo("http://x/12");
    // 부모가 EPIC 이면 에픽 = 부모
    IssueResponse underEpic = full(13, "t", null, null, null, List.of(), epic, type, List.of());
    assertThat(
            cols.stream()
                .filter(c -> c.header().equals("에픽"))
                .findFirst()
                .orElseThrow()
                .value()
                .apply(underEpic))
        .isEqualTo("WP-1 큰일");
    // 값이 모두 없으면 빈 문자열
    IssueResponse empty = issue(14, "빈");
    assertThat(
            cols.stream()
                .filter(c -> c.header().equals("상위 이슈"))
                .findFirst()
                .orElseThrow()
                .value()
                .apply(empty))
        .isEmpty();
  }

  /**
   * WP-2307: 시간 열 셋 — 머리글·「5h 30m」 꼴 표기, 쓴 시간 0·값 없음은 빈 칸, 남은 0 은 「다 끝남」이라 「0m」, 모든 필드에서는 내장 열 맨
   * 끝(링크 앞).
   */
  @Test
  void time_columns() {
    var cols =
        IssueExportColumns.visible(List.of("remaining", "estimate", "spent"), List.of(), i -> "L");
    assertThat(headers(cols)).containsExactly("상태", "ID", "제목", "예상", "쓴 시간", "남은 시간", "링크");
    java.util.function.BiFunction<Integer, IssueResponse, String> cell =
        (idx, issue) -> cols.get(idx).value().apply(issue);

    IssueResponse a = timed(1, 330, 150, 180);
    assertThat(cell.apply(3, a)).isEqualTo("5h 30m");
    assertThat(cell.apply(4, a)).isEqualTo("3h");
    assertThat(cell.apply(5, a)).isEqualTo("2h 30m");

    IssueResponse b = timed(2, 480, 435, 45);
    assertThat(cell.apply(3, b)).isEqualTo("8h");
    assertThat(cell.apply(4, b)).isEqualTo("45m");
    assertThat(cell.apply(5, b)).isEqualTo("7h 15m");

    // 예상·남은 없음, 쓴 시간 0 → 모두 빈 칸.
    IssueResponse none = timed(3, null, null, 0);
    assertThat(cell.apply(3, none)).isEmpty();
    assertThat(cell.apply(4, none)).isEmpty();
    assertThat(cell.apply(5, none)).isEmpty();

    // 남은 0 은 값 없음이 아니라 다 끝남 — 「0m」. 쓴 시간이 예상을 넘어도 같다.
    IssueResponse finished = timed(4, 60, 0, 90);
    assertThat(cell.apply(4, finished)).isEqualTo("1h 30m");
    assertThat(cell.apply(5, finished)).isEqualTo("0m");

    var h = headers(IssueExportColumns.all(List.of(), i -> "L"));
    // 영향 버전 → MR 상태(WP-2342) → 시간 열 → 링크 — 웹 BUILTIN_ORDER 와 같은 순서.
    assertThat(h.subList(h.size() - 6, h.size()))
        .containsExactly("영향 버전", "MR 상태", "예상", "쓴 시간", "남은 시간", "링크");
  }

  @Test
  void formatParse() {
    assertThat(IssueExportFormat.parse(null)).isEqualTo(IssueExportFormat.XLSX);
    assertThat(IssueExportFormat.parse(" ")).isEqualTo(IssueExportFormat.XLSX);
    assertThat(IssueExportFormat.parse("CSV")).isEqualTo(IssueExportFormat.CSV);
    Executable bad = () -> IssueExportFormat.parse("pdf");
    assertThrows(InvalidIssueFilterException.class, bad);
  }
}
