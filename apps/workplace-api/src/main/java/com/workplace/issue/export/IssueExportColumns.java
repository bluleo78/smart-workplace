package com.workplace.issue.export;

import com.workplace.component.dto.ComponentSummary;
import com.workplace.cycle.dto.CycleSummary;
import com.workplace.global.dto.UserSummary;
import com.workplace.issue.domain.IssueTypeNames;
import com.workplace.issue.dto.IssueDueWindow;
import com.workplace.issue.dto.IssueFieldDefResponse;
import com.workplace.issue.dto.IssueFieldEntry;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.ParentRef;
import com.workplace.label.dto.LabelSummary;
import com.workplace.version.dto.VersionSummary;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import tools.jackson.databind.JsonNode;

/**
 * 이슈 목록 내보내기의 열 정의(WP-2313) — 화면의 열 모델(웹 lib/issueListColumns.ts)과 같은 키·순서·표기를 서버에서 만든다.
 *
 * <p>화면에서 보이는 열만 내보내는 {@link #visible} 와, 거기에 이슈가 가진 모든 항목을 더한 {@link #all} 두 가지를 제공한다. 열 순서는 상태 ·
 * (우선순위) · ID · 제목 · 선택 열(내장 순서 → 커스텀 필드 정의 순서) · 링크.
 */
public final class IssueExportColumns {

  /** 내장 선택 열 표시 순서 — 웹 BUILTIN_ORDER 와 같다. */
  static final List<String> BUILTIN_ORDER =
      List.of(
          "priority",
          "assignee",
          "due",
          "closed",
          "start",
          "created",
          "updated",
          "reporter",
          "milestone",
          "cycle",
          "components",
          "fixVersions",
          "affectsVersions",
          // WP-2342 MR 상태 — 대표 상태(+MR 이 여럿이면 건수). 웹 BUILTIN_ORDER 와 같은 자리.
          "mrState",
          // WP-2307 시간 열 — 예상·쓴 시간·남은 시간(남은은 표시값).
          "estimate",
          "spent",
          "remaining");

  /** 설정이 없을 때의 기본 선택 열 — 웹 DEFAULT_COLUMNS 와 같다. */
  static final List<String> DEFAULT_COLUMNS = List.of("priority", "assignee", "due");

  private static final DateTimeFormatter DATE_TIME =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");

  /** 우선순위 코드 → 한글 라벨 — 웹 ISSUE_PRIORITY_LABEL 과 같다. */
  private static final Map<String, String> PRIORITY_LABEL =
      Map.of(
          "HIGHEST", "매우 높음",
          "HIGH", "높음",
          "MID", "보통",
          "LOW", "낮음",
          "LOWEST", "매우 낮음");

  /** MR 대표 상태 코드 → 한글 라벨 — 웹 lib/mrState.ts 의 MR_STATES 라벨과 같다. */
  private static final Map<String, String> MR_STATE_LABEL =
      Map.of("OPENED", "열림", "MERGED", "머지됨", "CLOSED", "닫힘");

  private IssueExportColumns() {}

  /**
   * 화면에 보이는 열 — 고정 열(상태·ID·제목·링크) + 선택 열. 모르는 키·정의 없는 커스텀 필드는 건너뛴다.
   *
   * <p>colKeys 가 null 이면(cols 파라미터 없음 — 열 설정을 보내지 않음) 기본 열을 넣고, 빈 목록이면(「열」 메뉴에서 선택 열을 모두 끔) 고정 열만
   * 담는다. 둘을 같게 읽으면 숨긴 기본 열이 「보이는 열만」 파일에 들어간다(WP-2313 리뷰 후속).
   *
   * @param colKeys 웹 `cols` 와 같은 열 키(순서 무관 — 표시 순서는 여기서 정한다). null 이면 기본 열
   * @param fieldDefs 프로젝트의 커스텀 필드 정의(표시 순서대로)
   * @param linkOf 이슈 → 상세 링크 URL
   */
  public static List<IssueExportColumn> visible(
      List<String> colKeys,
      List<IssueFieldDefResponse> fieldDefs,
      Function<IssueResponse, String> linkOf) {
    Set<String> selected = new HashSet<>(colKeys == null ? DEFAULT_COLUMNS : colKeys);
    return ordered(selected::contains, fieldDefs, List.of(), linkOf);
  }

  /**
   * 모든 항목 — 화면 선택과 무관하게 모든 내장 열·커스텀 필드를 화면 순서대로 만든다. 제목 바로 뒤에 유형·라벨·상위 이슈·에픽을 더하고, 링크는 맨 끝에 둔다. 머리글
   * 이름이 같은 열(같은 이름의 커스텀 필드 등)도 정의별 열이라 합쳐지지 않고 그대로 남는다.
   *
   * @param fieldDefs 프로젝트의 커스텀 필드 정의(표시 순서대로)
   * @param linkOf 이슈 → 상세 링크 URL
   */
  public static List<IssueExportColumn> all(
      List<IssueFieldDefResponse> fieldDefs, Function<IssueResponse, String> linkOf) {
    return ordered(k -> true, fieldDefs, extras(), linkOf);
  }

  /** 화면 열 모델에 없는 추가 항목 — 유형·라벨·상위 이슈·에픽. */
  private static List<IssueExportColumn> extras() {
    return List.of(
        // 시스템 유형은 저장 코드(TASK) 대신 화면과 같은 이름(태스크)으로 쓴다 — 사용자 정의 유형은 이름 그대로.
        new IssueExportColumn(
            "유형",
            i ->
                i.type() == null
                    ? ""
                    : IssueTypeNames.SYSTEM_TYPE_LABELS.getOrDefault(
                        i.type().name(), nz(i.type().name()))),
        new IssueExportColumn("라벨", i -> join(i.labels(), LabelSummary::name)),
        new IssueExportColumn("상위 이슈", i -> parentText(i.parent())),
        new IssueExportColumn("에픽", IssueExportColumns::epicText));
  }

  /**
   * 열을 표시 순서대로 만든다 — 상태 · (우선순위) · ID · 제목 · 추가 항목 · 나머지 내장 열(BUILTIN_ORDER) · 커스텀 필드(정의 순서) · 링크.
   * visible·all 이 선택 조건(pick)만 달리해 같은 순서를 쓰게 하는 단일 조립 지점이다. 커스텀 필드 열 키는 "cf" + 정의 id.
   *
   * @param pick 내장 열 키 또는 커스텀 열 키(cf<id>)를 넣을지 판정
   */
  private static List<IssueExportColumn> ordered(
      Predicate<String> pick,
      List<IssueFieldDefResponse> fieldDefs,
      List<IssueExportColumn> extra,
      Function<IssueResponse, String> linkOf) {
    List<IssueExportColumn> cols = new ArrayList<>();
    cols.add(new IssueExportColumn("상태", i -> nz(i.statusName())));
    // 우선순위는 ID 왼쪽에 둔다.
    if (pick.test("priority")) {
      cols.add(builtin("priority"));
    }
    cols.add(new IssueExportColumn("ID", i -> i.projectKey() + "-" + i.number()));
    cols.add(new IssueExportColumn("제목", i -> nz(i.title())));
    // 유형·라벨 등 추가 항목은 제목 바로 뒤 — 화면 열과 섞이지 않게 선택 열 앞에 둔다.
    cols.addAll(extra);
    for (String key : BUILTIN_ORDER) {
      if (!"priority".equals(key) && pick.test(key)) {
        cols.add(builtin(key));
      }
    }
    for (IssueFieldDefResponse def : fieldDefs) {
      if (pick.test("cf" + def.id())) {
        cols.add(customColumn(def));
      }
    }
    cols.add(new IssueExportColumn("링크", linkOf));
    return cols;
  }

  /** 내장 열 하나 — 머리글은 웹 열 정의와 같다. */
  private static IssueExportColumn builtin(String key) {
    return switch (key) {
      case "priority" ->
          new IssueExportColumn(
              "우선순위",
              i ->
                  i.priority() == null
                      ? ""
                      : PRIORITY_LABEL.getOrDefault(i.priority(), i.priority()));
      case "assignee" -> new IssueExportColumn("담당자", i -> join(i.assignees(), UserSummary::name));
      case "due" -> new IssueExportColumn("마감", i -> date(i.dueDate()));
      case "closed" -> new IssueExportColumn("완료일", i -> dateTime(i.closedAt()));
      case "start" -> new IssueExportColumn("시작일", i -> date(i.startDate()));
      case "created" -> new IssueExportColumn("생성일", i -> dateTime(i.createdAt()));
      case "updated" -> new IssueExportColumn("수정일", i -> dateTime(i.updatedAt()));
      case "reporter" ->
          new IssueExportColumn("보고자", i -> i.reporter() == null ? "" : nz(i.reporter().name()));
      case "milestone" -> new IssueExportColumn("마일스톤", i -> nz(i.milestoneName()));
      case "cycle" -> new IssueExportColumn("사이클", i -> join(i.cycles(), CycleSummary::name));
      case "components" ->
          new IssueExportColumn("구성요소", i -> join(i.components(), ComponentSummary::name));
      case "fixVersions" ->
          new IssueExportColumn("수정 버전", i -> join(i.fixVersions(), VersionSummary::name));
      case "affectsVersions" ->
          new IssueExportColumn("영향 버전", i -> join(i.affectsVersions(), VersionSummary::name));
      // MR 이 없으면 빈 칸, 여럿이면 목록 셀의 툴팁과 같은 「열림 (MR 3건)」.
      case "mrState" -> new IssueExportColumn("MR 상태", IssueExportColumns::mrStateText);
      case "estimate" -> new IssueExportColumn("예상", i -> durationShort(i.estimateMinutes()));
      // 쓴 시간 0 은 기록이 없다는 뜻이라 목록의 「—」처럼 빈 칸.
      case "spent" ->
          new IssueExportColumn(
              "쓴 시간", i -> i.spentMinutes() == 0 ? "" : durationShort(i.spentMinutes()));
      case "remaining" -> new IssueExportColumn("남은 시간", i -> durationShort(i.remainingMinutes()));
      default -> throw new IllegalArgumentException(key);
    };
  }

  /** MR 상태 셀 — 대표 상태 라벨, MR 이 둘 이상이면 「라벨 (MR n건)」(n = 나머지 + 1). 대표가 없으면 빈 문자열. */
  private static String mrStateText(IssueResponse i) {
    if (i.mrState() == null) {
      return "";
    }
    String label = MR_STATE_LABEL.getOrDefault(i.mrState(), i.mrState());
    return i.mrExtra() != null && i.mrExtra() > 0
        ? label + " (MR " + (i.mrExtra() + 1) + "건)"
        : label;
  }

  /** 커스텀 필드 열 — 머리글은 필드 이름, 값은 이슈의 같은 정의 값(배열은 ", " 로 이음). */
  private static IssueExportColumn customColumn(IssueFieldDefResponse def) {
    return new IssueExportColumn(
        def.name(),
        i -> {
          if (i.customFields() == null) {
            return "";
          }
          for (IssueFieldEntry e : i.customFields()) {
            if (def.id().equals(e.defId())) {
              return jsonText(e.value());
            }
          }
          return "";
        });
  }

  /** 커스텀 필드 JSON 값을 셀 문자열로 — null·빈 값은 빈 문자열, 배열은 ", " 로 잇는다. */
  private static String jsonText(JsonNode v) {
    if (v == null || v.isNull() || v.isMissingNode()) {
      return "";
    }
    if (v.isArray()) {
      List<String> parts = new ArrayList<>();
      for (JsonNode n : v) {
        parts.add(jsonText(n));
      }
      return String.join(", ", parts);
    }
    return v.asString();
  }

  /** 상위 이슈 — "<키> <제목>", 없거나 볼 수 없으면 빈 값. */
  private static String parentText(ParentRef p) {
    if (p == null || p.hidden()) {
      return "";
    }
    return p.projectKey() + "-" + p.number() + " " + nz(p.title());
  }

  /** 에픽 — 부모가 EPIC 이면 부모, 아니면 부모의 epic. */
  private static String epicText(IssueResponse i) {
    ParentRef p = i.parent();
    if (p == null || p.hidden()) {
      return "";
    }
    if (p.type() != null && "EPIC".equals(p.type().name())) {
      return parentText(p);
    }
    return parentText(p.epic());
  }

  /** 목록을 이름 뽑는 함수로 바꿔 ", " 로 잇는다 — 비면 빈 문자열. */
  private static <T> String join(List<T> list, Function<T, String> name) {
    return list == null ? "" : list.stream().map(name).collect(Collectors.joining(", "));
  }

  /** 날짜를 yyyy-MM-dd 로 — null 이면 빈 문자열. */
  private static String date(LocalDate d) {
    return d == null ? "" : d.toString();
  }

  /** 시각을 한국 시간 yyyy-MM-dd HH:mm 으로 — null 이면 빈 문자열. */
  private static String dateTime(Instant t) {
    return t == null ? "" : DATE_TIME.format(t.atZone(IssueDueWindow.ZONE));
  }

  /**
   * 분 → 「5h 30m」 꼴(0시간이면 「45m」, 0분이면 「8h」, 0 이면 「0m」) — 웹 목록 셀 formatMinutesShort 와 같은 표기(WP-2307).
   * 값이 없으면(null) 빈 문자열. 남은 0 은 「다 끝남」이라 「0m」 으로 낸다 — 쓴 시간 0(기록 없음)을 비우는 것은 열 쪽({@link #builtin})이
   * 정한다.
   */
  static String durationShort(Integer minutes) {
    if (minutes == null) {
      return "";
    }
    int h = minutes / 60;
    int m = minutes % 60;
    if (h == 0) {
      return m + "m";
    }
    return m == 0 ? h + "h" : h + "h " + m + "m";
  }

  /** null 을 빈 문자열로 바꾼다 — 셀에 "null" 이 찍히지 않게. */
  private static String nz(String s) {
    return s == null ? "" : s;
  }
}
