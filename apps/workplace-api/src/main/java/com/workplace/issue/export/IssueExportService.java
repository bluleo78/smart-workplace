package com.workplace.issue.export;

import com.workplace.global.util.AppWebLinks;
import com.workplace.issue.dto.IssueDueWindow;
import com.workplace.issue.dto.IssueFieldDefResponse;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.exception.InvalidIssueFilterException;
import com.workplace.issue.service.IssueFieldDefService;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.issue.service.SearchParams;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 이슈 목록 내보내기 대상 수집(WP-2313).
 *
 * <p>필터 모드는 화면 목록과 같은 필터·정렬을 쓰려고 별도 쿼리를 만들지 않고 {@link IssueSearchService#search} 를 커서로 이어 부른다 — 읽기
 * 권한 검사도 거기서 같이 이뤄진다. 한 번에 너무 큰 파일이 만들어지지 않게 {@link #LIMIT} 건까지만 모으고, 넘으면 truncated 로 알린다. ids 모드는
 * 필터·정렬을 무시하고 고른 번호를 바로 읽는다({@link IssueSearchService#findByNumbers}).
 */
@Service
@RequiredArgsConstructor
public class IssueExportService {

  /** 고른 이슈(ids) 최대 건수 — GET 쿼리 길이 때문에 따로 낮춘다(500건 ≈ 3KB, Tomcat 헤더 한도 8KB 안). */
  public static final int IDS_LIMIT = 500;

  /** 파일 이름에 붙는 시각 표기. */
  private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmm");

  /** 한 번에 내보내는 최대 이슈 수. */
  public static final int LIMIT = 5000;

  /** 검색 한 페이지 크기 — 검색 서비스의 상한(100)과 같다. */
  private static final int PAGE = 100;

  /** 사용자 정의 필드 열 키 형식 — "cf" + 필드 정의 id(IssueExportColumns 가 만든다). */
  private static final Pattern CF_KEY = Pattern.compile("^cf\\d+$");

  /** 내 작업 내보내기 파일 이름 접두(WP-2314). */
  private static final String MINE_FILENAME = "내-작업-";

  /** 검색 필터가 아닌 내보내기 전용 파라미터 — 검색에 넘기지 않는다. */
  private static final Set<String> EXPORT_ONLY =
      Set.of("cursor", "size", "format", "fields", "cols", "ids");

  private final IssueSearchService issueSearchService;

  /**
   * 실제로 적용하는 상한 — 기본은 {@link #LIMIT}. 통합 테스트가 5,000건을 심지 않고 잘림을 확인하도록 바꿀 수 있게 상수와 따로 둔다(대량 시드는 테스트
   * DB 통계가 낡으면 실행 계획이 무너져 멈췄다).
   */
  private int limit = LIMIT;

  /** 검색 한 페이지 크기 — 기본 {@link #PAGE}. 통합 테스트가 커서 이어 읽기를 적은 건수로 확인하도록 상수와 따로 둔다. */
  private int pageSize = PAGE;

  private final IssueFieldDefService fieldDefService;
  private final AppWebLinks webLinks;

  /** 내보내기 한 건의 결과물 — 컨트롤러가 HTTP 응답으로만 바꾸도록 행·열·형식·파일 이름·잘림 여부를 묶는다. */
  public record Prepared(
      List<IssueResponse> rows,
      List<IssueExportColumn> columns,
      IssueExportFormat format,
      String filename,
      boolean truncated) {}

  /**
   * 요청 파라미터로 내보낼 행·열·파일 이름을 정한다. 형식 오류는 검색 전에 400 으로 거른다. fields=all 이면 모든 항목, 아니면 화면 열(cols). 커스텀
   * 필드 정의는 fields=all 이거나 cols 에 cf<id> 열이 있을 때만 읽는다(불필요한 조회를 피함).
   */
  public Prepared prepare(Long callerId, String projectKey, Map<String, String> params) {
    IssueExportFormat format = IssueExportFormat.parse(params.get("format"));
    IssueExportResult result = collect(callerId, projectKey, params);

    boolean all = isAll(params);
    // cols 가 아예 없으면 null(기본 열), 빈 값이면 빈 목록(선택 열 없음) — 둘을 갈라 숨긴 열이 파일에 들어가지 않게 한다.
    List<String> cols = params.containsKey("cols") ? SearchParams.csv(params.get("cols")) : null;
    boolean needDefs = all || (cols != null && cols.stream().anyMatch(IssueExportService::isCfKey));
    List<IssueFieldDefResponse> defs =
        needDefs ? fieldDefService.list(callerId, projectKey) : List.of();
    return new Prepared(
        result.rows(),
        columnsFor(all, cols, defs, linkOf()),
        format,
        filename(projectKey.toUpperCase() + "-이슈-", format),
        result.truncated());
  }

  /**
   * 내보낼 이슈를 모은다.
   *
   * <p>ids(쉼표 이슈 번호)가 있으면 필터·정렬 파라미터를 무시하고 그 번호의 이슈만 ids 순서대로 읽는다(없는 번호는 건너뜀, 잘림 없음). 없으면 목록과 같은
   * 필터·정렬로 {@link #LIMIT} 건을 모으고, 그 뒤에 더 있으면 truncated.
   */
  public IssueExportResult collect(Long callerId, String projectKey, Map<String, String> params) {
    List<Integer> ids = parseIds(params.get("ids"));
    if (ids != null) {
      return new IssueExportResult(
          issueSearchService.findByNumbers(callerId, projectKey, ids), false);
    }
    return collectPaged(params, q -> issueSearchService.search(callerId, projectKey, q));
  }

  /**
   * 내 작업(프로젝트 횡단) 내보내기 준비(WP-2314) — /me/issues 와 같은 파라미터·정렬(group 포함)을 따른다. ids 는 지원하지 않아 400. 열은
   * 화면 열(visible) 이면 cols 에서 사용자 정의 필드(cf) 키를 빼고, 전체(all)여도 프로젝트가 여럿이라 사용자 정의 필드 열은 없다(defs 빈 목록).
   */
  public Prepared prepareMine(Long callerId, Map<String, String> params) {
    IssueExportFormat format = IssueExportFormat.parse(params.get("format"));
    // 빈 값(ids=)은 필터 모드와 같으므로 막지 않고, 값이 있을 때만 거절한다.
    String ids = params.get("ids");
    if (ids != null && !ids.isBlank()) {
      throw new InvalidIssueFilterException("ids", "내 작업 내보내기는 고른 이슈를 받지 않습니다");
    }
    // projectKey 가 오면 searchMine 이 단일 프로젝트 검색으로 넘겨 「내 작업」 파일이 아니게 된다 — 내 작업 범위만 쓰도록 뺀다.
    Map<String, String> mine = new HashMap<>(params);
    mine.remove("projectKey");
    IssueExportResult result = collectPaged(mine, q -> issueSearchService.searchMine(callerId, q));

    List<String> cols =
        params.containsKey("cols")
            ? SearchParams.csv(params.get("cols")).stream().filter(c -> !isCfKey(c)).toList()
            : null;
    return new Prepared(
        result.rows(),
        columnsFor(isAll(params), cols, List.of(), linkOf()),
        format,
        filename(MINE_FILENAME, format),
        result.truncated());
  }

  /** fields=all 여부 — 모든 항목을 내보낸다. */
  private static boolean isAll(Map<String, String> params) {
    return "all".equalsIgnoreCase(params.get("fields"));
  }

  /** 사용자 정의 필드 열 키(cf<id>)인지 — 프로젝트 모드는 정의 조회 여부, 내 작업 모드는 열 제외 판단에 쓴다. */
  private static boolean isCfKey(String col) {
    return CF_KEY.matcher(col).matches();
  }

  /** 이슈 웹 링크 계산 — 링크 열이 쓴다. */
  private Function<IssueResponse, String> linkOf() {
    return i -> webLinks.issueOrPath(i.projectKey(), i.number());
  }

  /** 전체(all)면 모든 열, 아니면 화면 열(cols) — 두 모드가 같은 규칙으로 열을 정한다. */
  private static List<IssueExportColumn> columnsFor(
      boolean all,
      List<String> cols,
      List<IssueFieldDefResponse> defs,
      Function<IssueResponse, String> linkOf) {
    return all
        ? IssueExportColumns.all(defs, linkOf)
        : IssueExportColumns.visible(cols, defs, linkOf);
  }

  /** 파일 이름 — 접두 + 시각 + 형식 확장자. */
  private static String filename(String prefix, IssueExportFormat format) {
    return prefix
        + STAMP.format(ZonedDateTime.now(IssueDueWindow.ZONE))
        + "."
        + (format == IssueExportFormat.CSV ? "csv" : "xlsx");
  }

  /** 검색 함수를 커서로 이어 부르며 {@link #limit} 건까지 모은다 — 프로젝트 모드·내 작업 모드가 함께 쓴다. */
  private IssueExportResult collectPaged(
      Map<String, String> params, Function<Map<String, String>, IssueSearchResponse> searcher) {
    Map<String, String> q = new HashMap<>(params);
    EXPORT_ONLY.forEach(q::remove);
    q.put("size", String.valueOf(pageSize));

    List<IssueResponse> rows = new ArrayList<>();
    String cursor = null;
    while (true) {
      if (cursor != null) {
        q.put("cursor", cursor);
      }
      IssueSearchResponse page = searcher.apply(q);
      for (IssueResponse item : page.items()) {
        if (rows.size() >= limit) {
          // 상한을 채운 뒤에도 항목이 남아 있다 — 잘렸다.
          return new IssueExportResult(rows, true);
        }
        rows.add(item);
      }
      if (!page.hasMore() || page.nextCursor() == null) {
        return new IssueExportResult(rows, false);
      }
      cursor = page.nextCursor();
    }
  }

  /** ids 쿼리를 입력 순서의 번호 목록으로 — 비면 null(필터 모드). 숫자가 아닌 값이나 {@link #IDS_LIMIT} 초과는 400. */
  private static List<Integer> parseIds(String raw) {
    List<Integer> out = new ArrayList<>();
    for (String s : SearchParams.csv(raw)) {
      try {
        out.add(Integer.parseInt(s));
      } catch (NumberFormatException e) {
        throw new InvalidIssueFilterException("ids", "이슈 번호는 숫자여야 합니다: " + s);
      }
    }
    // 상한은 다 읽은 뒤 한 번만 본다.
    if (out.size() > IDS_LIMIT) {
      throw new InvalidIssueFilterException("ids", "고른 이슈는 " + IDS_LIMIT + "건까지 내보낼 수 있습니다");
    }
    return out.isEmpty() ? null : out;
  }
}
