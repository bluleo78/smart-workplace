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

  /** 검색 필터가 아닌 내보내기 전용 파라미터 — 검색에 넘기지 않는다. */
  private static final Set<String> EXPORT_ONLY =
      Set.of("cursor", "size", "format", "fields", "cols", "ids");

  private final IssueSearchService issueSearchService;

  /**
   * 실제로 적용하는 상한 — 기본은 {@link #LIMIT}. 통합 테스트가 5,000건을 심지 않고 잘림을 확인하도록 바꿀 수 있게 상수와 따로 둔다(대량 시드는 테스트
   * DB 통계가 낡으면 실행 계획이 무너져 멈췄다).
   */
  private int limit = LIMIT;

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

    boolean all = "all".equalsIgnoreCase(params.get("fields"));
    // cols 가 아예 없으면 null(기본 열), 빈 값이면 빈 목록(선택 열 없음) — 둘을 갈라 숨긴 열이 파일에 들어가지 않게 한다.
    List<String> cols = params.containsKey("cols") ? SearchParams.csv(params.get("cols")) : null;
    boolean needDefs = all || (cols != null && cols.stream().anyMatch(c -> c.startsWith("cf")));
    List<IssueFieldDefResponse> defs =
        needDefs ? fieldDefService.list(callerId, projectKey) : List.of();
    Function<IssueResponse, String> linkOf = i -> webLinks.issueOrPath(i.projectKey(), i.number());
    List<IssueExportColumn> columns =
        all ? IssueExportColumns.all(defs, linkOf) : IssueExportColumns.visible(cols, defs, linkOf);

    String filename =
        projectKey.toUpperCase()
            + "-이슈-"
            + STAMP.format(ZonedDateTime.now(IssueDueWindow.ZONE))
            + "."
            + (format == IssueExportFormat.CSV ? "csv" : "xlsx");
    return new Prepared(result.rows(), columns, format, filename, result.truncated());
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
    Map<String, String> q = new HashMap<>(params);
    EXPORT_ONLY.forEach(q::remove);
    q.put("size", String.valueOf(PAGE));

    List<IssueResponse> rows = new ArrayList<>();
    String cursor = null;
    while (true) {
      if (cursor != null) {
        q.put("cursor", cursor);
      }
      IssueSearchResponse page = issueSearchService.search(callerId, projectKey, q);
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
