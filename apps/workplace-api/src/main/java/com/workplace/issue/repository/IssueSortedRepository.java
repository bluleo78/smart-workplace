package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_WORKLOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.USER;
import static org.jooq.impl.DSL.coalesce;
import static org.jooq.impl.DSL.greatest;
import static org.jooq.impl.DSL.inline;
import static org.jooq.impl.DSL.lateral;
import static org.jooq.impl.DSL.min;
import static org.jooq.impl.DSL.noCondition;
import static org.jooq.impl.DSL.select;
import static org.jooq.impl.DSL.sum;
import static org.jooq.impl.DSL.trueCondition;
import static org.jooq.impl.DSL.when;

import com.workplace.global.util.NameOrder;
import com.workplace.issue.dto.CursorTimes;
import com.workplace.issue.dto.IssuePriorities;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueSearchQuery;
import com.workplace.issue.dto.IssueSort;
import com.workplace.issue.dto.IssueSortCursor;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.InvalidCursorException;
import com.workplace.issue.repository.KeysetSeek.SeekKey;
import com.workplace.jooq.tables.Project;
import com.workplace.jooq.tables.User;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.Function;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Result;
import org.jooq.SelectField;
import org.jooq.SortField;
import org.jooq.Table;
import org.jooq.impl.SQLDataType;
import org.springframework.stereotype.Repository;

/**
 * 이슈 목록 사용자 지정 정렬 한 페이지(WP-1238, {@link IssueSort}). 프로젝트 목록·보드 컬럼(같은 목록 API)·/me/issues 가 범위·필터
 * 조건만 달리 넘기고 정렬·커서는 여기 한 곳에서 만든다.
 *
 * <p>정렬 키는 파생 테이블 없이 바깥 질의(ISSUE + 상태 조인)에 바로 건다 — 범위 전체를 파생 테이블로 먼저 계산하지 않고, 마감·생성·수정 시각처럼 issue
 * 컬럼 키는 그 컬럼에 바로 ORDER BY·seek 가 걸려 인덱스(예: 보드 컬럼의 (project_id, status_id, updated_at))를 쓸 수 있다. 상태
 * position 은 행 모양이 이미 들고 있는 상태 LEFT JOIN 의 컬럼을, 담당자 이름은 담당자 정렬일 때만 붙이는 LATERAL 한 번을 읽는다. 우선순위·범주
 * 순위는 행 단위 CASE 라 추가 조회가 없다. 계산 키(우선순위·상태·담당자)로 정렬하면 그 순서에 맞는 인덱스가 없어 범위 행을 정렬해야 하는 것은 피할 수
 * 없다(top-N 정렬).
 *
 * <p>정렬 키 값에는 NULL 이 없다 — {@link KeysetSeek} 의 lt·eq 비교가 NULL 이 되지 않게. 비어 있을 수 있는 키(마감·담당자)는 「비어 있음
 * 플래그(0/1, 항상 ASC)」와 「coalesce 값(요청 방향)」 두 칸으로 나눈다: 센티널 하나로는 ASC·DESC 모두에서 맨 뒤에 둘 수 없지만, 플래그가 먼저 갈라
 * 두면 비어 있는 행은 방향과 무관하게 맨 뒤이고 그 안에서 센티널끼리의 비교는 동률이라 해가 없다. ORDER BY 와 seek 는 같은 키 목록에서 만든다(따로 적으면
 * 방향이 어긋나 페이지 경계에서 누락·중복이 숨는다).
 */
@Repository
@RequiredArgsConstructor
public class IssueSortedRepository {

  /** 비어 있는 마감 자리 — 플래그가 먼저 가르므로 값 자체는 아무 날짜여도 된다. */
  private static final LocalDate NO_DATE = LocalDate.of(1, 1, 1);

  /** 상태 position 이 없을 때(이론상 없음 — status_id NOT NULL) 범주 안 맨 뒤. */
  private static final int NO_POSITION = Integer.MAX_VALUE;

  /**
   * 담당자 이름 최솟값 LATERAL — 이슈마다 한 번 계산해 플래그·값·seek 가 같은 열을 읽는다(스칼라 서브쿼리면 세 자리에서 세 번 돈다). 집계라 담당자가 없어도
   * NULL 한 행이 나와 행이 빠지지 않는다. issue_assignee 는 issue_id 로 찾는다(PK 선두 열).
   */
  private static final Table<?> ASSIGNEE_NAME =
      lateral(
              select(min(NameOrder.key(USER.NAME)).as("sk_assignee_name"))
                  .from(ISSUE_ASSIGNEE)
                  .join(USER)
                  .on(USER.ID.eq(ISSUE_ASSIGNEE.USER_ID))
                  .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID)))
          .as("sk_as");

  /**
   * 보고자 사용자(WP-2321) — 보고자는 이슈당 하나라 담당자처럼 LATERAL 집계가 필요 없고 LEFT JOIN 으로 이름을 읽는다. 보고자 없음(NULL, 시스템
   * 이슈)도 행이 빠지지 않고 이름이 NULL 로 남는다.
   */
  private static final User REPORTER_USER = USER.as("sk_rp");

  /**
   * 이슈의 프로젝트(WP-2316) — 프로젝트 정렬일 때만 붙여 키를 읽는다. 범위 조건(memberScopeCondition 등)이 project 를 서브쿼리로 쓰므로
   * 별칭으로 갈라 둔다. 이슈마다 프로젝트는 하나(project_id NOT NULL)라 행이 늘거나 빠지지 않는다.
   */
  private static final Project SORT_PROJECT = PROJECT.as("sk_pj");

  /**
   * 쓴 시간(작업 기록 분 합) LATERAL — 남은 정렬(WP-2307)일 때만 붙인다. 남은 표시값이 「저장 남은 ?? max(예상 − 쓴, 0)」이라 저장 칸만으로는
   * 화면과 같은 순서를 낼 수 없다. 담당자 LATERAL 과 같은 이유(플래그·값·seek 가 한 번 계산한 열을 읽는다)로 스칼라 서브쿼리 대신 쓴다. 기록이 없으면
   * NULL 한 행(집계)이라 행이 빠지지 않는다. issue_worklog 는 (issue_id, …) 인덱스로 찾는다.
   */
  private static final Table<?> SPENT =
      lateral(
              select(sum(ISSUE_WORKLOG.MINUTES).cast(SQLDataType.INTEGER).as("sk_spent_minutes"))
                  .from(ISSUE_WORKLOG)
                  .where(ISSUE_WORKLOG.ISSUE_ID.eq(ISSUE.ID)))
          .as("sk_sp");

  private final DSLContext dsl;
  private final IssueRepository issueRepository;

  /** 한 페이지 — 행과 마지막 행 다음부터 이어 읽는 커서(행이 없으면 null). 다음 페이지가 있는지는 호출자가 size 와 견줘 정한다. */
  public record SortedPage(List<IssueRow> rows, IssueSortCursor lastCursor) {}

  /**
   * 정렬 키 한 칸 — 읽기 별칭·식·방향, 커서 문자열 → 값 해석기.
   *
   * @param parse 커서에 적힌 값(문자열)을 이 칸의 비교 값으로 되돌린다 — 칸마다 형식(날짜·시각·숫자·문자열)이 달라 칸이 들고 다닌다
   */
  private record Part<T>(String alias, Field<T> expr, boolean desc, Function<String, T> parse) {

    /** 커서 값 → 이 칸의 seek 키. 형식이 틀리면 400. */
    SeekKey<T> seekKey(String cursorValue) {
      T value;
      try {
        value = cursorValue == null ? null : parse.apply(cursorValue);
      } catch (RuntimeException e) {
        throw new InvalidCursorException("cursor 디코딩 실패");
      }
      return new SeekKey<>(expr, value, desc);
    }
  }

  // 칸 값 해석기 — 시각은 Instant 문자열(마이크로초 보존)로 적혀 있다. 시각·날짜는 앱 공통 범위 밖이면 거절한다(WP-1586).
  private static final Function<String, Integer> INT = Integer::parseInt;
  private static final Function<String, Long> LONG = Long::parseLong;
  private static final Function<String, LocalDate> DATE = CursorTimes::date;
  private static final Function<String, OffsetDateTime> TIME =
      v -> KeysetSeek.utc(CursorTimes.instant(v));
  private static final Function<String, String> TEXT = Function.identity();

  /**
   * 사용자 지정 정렬 한 페이지. closedLast(WP-2103)면 맨 앞에 끝남 여부 칸(열림 → 끝남)이 붙는다. 키 뒤에 동률 깨기로 수정 시각 DESC(이미 키면
   * 생략) → id DESC 를 붙인다.
   *
   * <ul>
   *   <li>dueDate: 마감 없음은 방향과 무관하게 맨 뒤.
   *   <li>priority: 순위 HIGHEST 0 → HIGH 1 → MID 2 → LOW 3 → LOWEST 4({@link
   *       IssuePriorities#ORDER}). asc = 높은 우선순위 먼저(화면 표시 순서·체크리스트 정렬의 ASC 와 같은 뜻), desc 는 그 반대.
   *       체크리스트 정렬({@link IssueRepository#searchChecklist})도 같은 순위 식을 쓴다. 컬럼이 NOT NULL 이라 플래그가 없다.
   *   <li>createdAt·updatedAt: 시각 그대로(NOT NULL).
   *   <li>status: 범주 순위(TODO 0 → IN_PROGRESS 1 → DONE 2 → CANCELED 3) → 프로젝트 상태 position →
   *       status_id. 횡단 목록에서도 같은 식이라 프로젝트가 달라도 범주 순서가 먼저다. status_id 는 position 이 같은 다른 프로젝트 상태끼리
   *       섞이지 않게 묶는다.
   *   <li>assignee: 담당자 이름(user.name) 중 가장 앞서는 것(min) — 담당자가 여럿이어도 정해진 하나로 정렬하려고 「추가 순서」 대신 이름 최솟값을
   *       쓴다(추가 시각은 같은 트랜잭션에서 같을 수 있다). 앞서는 차례는 {@link NameOrder}(한글 → 영문, WP-3449). 담당자 없음은 방향과
   *       무관하게 맨 뒤.
   *   <li>reporter: 보고자 이름(user.name). 보고자 없음(시스템이 만든 이슈, reporter_id NULL)은 방향과 무관하게 맨 뒤(WP-2321).
   *   <li>estimate(WP-2307): 예상 분. 예상 없음은 방향과 무관하게 맨 뒤.
   *   <li>remaining(WP-2307): 남은 표시값 분({@link #remainingMinutes}) — 저장 남은 ?? max(예상 − 쓴, 0). 둘 다
   *       없으면 맨 뒤. 쓴 시간 LATERAL 은 이 정렬일 때만 붙는다.
   *   <li>project(WP-2316): 프로젝트 키 → 프로젝트 id. 「모든 이슈」 프로젝트 묶음이 맨 앞 키로 써서 한 프로젝트 행이 쪽을 넘어서도 연속으로 나오게
   *       한다(브라우저가 받은 행만 묶으면 다음 쪽에서 앞 묶음 사이로 행이 끼어든다). 키·id 모두 NOT NULL 이라 플래그가 없다.
   * </ul>
   *
   * @param cursor 이전 페이지 마지막 행의 커서, 첫 페이지면 null — 같은 정렬에서 나온 것이어야 한다({@link IssueSortCursor#fits})
   */
  public SortedPage searchProject(
      long projectId, IssueSearchQuery query, IssueSort sort, IssueSortCursor cursor) {
    return search(
        issueRepository.projectFilterCondition(projectId, query), sort, cursor, query.size());
  }

  /**
   * /me/issues 횡단 사용자 지정 정렬 한 페이지 — 범위는 {@link IssueRepository#memberOfFilterCondition}, 규칙은 {@link
   * #searchProject}.
   */
  public SortedPage searchMemberOf(
      long memberUserId, IssueSearchQuery query, IssueSort sort, IssueSortCursor cursor) {
    return search(
        issueRepository.memberOfFilterCondition(memberUserId, query), sort, cursor, query.size());
  }

  /** 범위·필터 조건(base, 커서 조건 제외) 위의 정렬 한 페이지 — 규칙은 {@link #searchProject}. */
  private SortedPage search(Condition base, IssueSort sort, IssueSortCursor cursor, int size) {
    List<Part<?>> parts = parts(sort);
    if (cursor != null && cursor.values().size() != parts.size()) {
      // 서명은 같은데 값 수가 다르면 손상된 커서 — 값 자리를 맞출 수 없다.
      throw new InvalidCursorException("cursor 형식 오류");
    }

    List<SeekKey<?>> keys = new ArrayList<>(parts.size());
    for (int i = 0; i < parts.size(); i++) {
      keys.add(parts.get(i).seekKey(cursor == null ? null : cursor.values().get(i)));
    }
    List<SortField<?>> orderBy = new ArrayList<>();
    for (SeekKey<?> k : keys) orderBy.add(k.desc() ? k.field().desc() : k.field().asc());
    Condition seek = cursor == null ? noCondition() : KeysetSeek.after(keys);

    // 정렬 키 값은 별칭으로 함께 읽어 다음 커서를 만든다(식 그대로 ORDER BY·seek 에 쓰고, SELECT 는 읽기용).
    List<SelectField<?>> fields = new ArrayList<>(Arrays.asList(IssueRepository.ROW_FIELDS));
    for (Part<?> p : parts) fields.add(p.expr().as(p.alias()));
    // ROW_FIELDS 의 상태 이름·색과 상태 position 은 같은 상태 조인에서 읽는다(WP-870).
    Table<?> from = IssueRepository.ISSUE_WITH_STATUS;
    if (sort.has(IssueSort.Field.ASSIGNEE)) {
      from = from.leftJoin(ASSIGNEE_NAME).on(trueCondition());
    }
    if (sort.has(IssueSort.Field.REPORTER)) {
      from = from.leftJoin(REPORTER_USER).on(REPORTER_USER.ID.eq(ISSUE.REPORTER_ID));
    }
    if (sort.has(IssueSort.Field.REMAINING)) {
      from = from.leftJoin(SPENT).on(trueCondition());
    }
    if (sort.has(IssueSort.Field.PROJECT)) {
      from = from.join(SORT_PROJECT).on(SORT_PROJECT.ID.eq(ISSUE.PROJECT_ID));
    }
    Result<Record> result =
        dsl.select(fields).from(from).where(base.and(seek)).orderBy(orderBy).limit(size).fetch();
    List<IssueRow> rows = result.map(issueRepository::mapToRow);
    if (result.isEmpty()) return new SortedPage(rows, null);
    // 다음 커서는 마지막 행 하나만 만든다.
    Record last = result.get(result.size() - 1);
    List<String> values = new ArrayList<>(parts.size());
    for (Part<?> p : parts) values.add(encode(last.get(p.alias())));
    return new SortedPage(rows, new IssueSortCursor(sort.signature(), List.copyOf(values)));
  }

  /** 정렬 → 키 칸 목록(사용자 키 → 동률 깨기 updatedAt DESC → id DESC). 마지막 칸은 항상 sk_id. */
  private static List<Part<?>> parts(IssueSort sort) {
    List<Part<?>> parts = new ArrayList<>();
    // WP-2103: 끝난 이슈(DONE·CANCELED)를 맨 뒤로 — 0(열림) → 1(끝남) 플래그를 모든 키보다 앞에 둔다.
    if (sort.closedLast()) {
      parts.add(
          new Part<>(
              "sk_closed",
              when(ISSUE.STATUS.in(IssueStatuses.CLOSED), inline(1)).otherwise(inline(0)),
              false,
              INT));
    }
    int n = 0;
    for (IssueSort.Key k : sort.keys()) {
      String a = "sk_" + (n++) + "_";
      boolean d = k.desc();
      switch (k.field()) {
        case DUE_DATE -> nullsLast(parts, a, ISSUE.DUE_DATE, NO_DATE, d, DATE);
        // 우선순위 순위 — IssuePriorities.ORDER 순서(HIGHEST 0 … LOWEST 4), 상태 범주 순위 — CATEGORY_ORDER(TODO
        // 0 …
        // CANCELED 3). 둘 다 상태 목록과 같은 CASE(ProjectStatusRepository.rank)를 쓴다.
        case PRIORITY ->
            parts.add(
                new Part<>(
                    a + "v",
                    ProjectStatusRepository.rank(ISSUE.PRIORITY, IssuePriorities.ORDER),
                    d,
                    INT));
        case CREATED_AT -> parts.add(new Part<>(a + "v", ISSUE.CREATED_AT, d, TIME));
        case UPDATED_AT -> parts.add(new Part<>(a + "v", ISSUE.UPDATED_AT, d, TIME));
        case STATUS -> {
          parts.add(
              new Part<>(a + "cat", ProjectStatusRepository.categoryRank(ISSUE.STATUS), d, INT));
          parts.add(new Part<>(a + "pos", statusPosition(), d, INT));
          parts.add(new Part<>(a + "sid", ISSUE.STATUS_ID, d, LONG));
        }
        // WP-3449 이름 칸은 모두 NameOrder 를 거친다 — ORDER BY 와 커서 비교가 같은 정렬 규칙이어야 쪽 경계에서 빠지거나 겹치지 않는다.
        case ASSIGNEE -> {
          Field<String> name = ASSIGNEE_NAME.field("sk_assignee_name", String.class);
          nullsLast(parts, a, NameOrder.key(name), "", d, TEXT);
        }
        case REPORTER -> nullsLast(parts, a, NameOrder.key(REPORTER_USER.NAME), "", d, TEXT);
        // WP-2307 예상(분) — 컬럼 그대로. 없으면 맨 뒤.
        case ESTIMATE -> nullsLast(parts, a, ISSUE.ESTIMATE_MINUTES, 0, d, INT);
        // WP-2307 남은(분) — 화면 표시값과 같은 식. 예상·저장 남은 둘 다 없으면 NULL → 맨 뒤.
        case REMAINING -> nullsLast(parts, a, remainingMinutes(), 0, d, INT);
        // WP-2316 프로젝트 — 키로 묶는다. 키는 테넌트 안에서 유일하고 NOT NULL 이라 따로 가르는 열이 필요 없다(마지막 id 가 행 순서를 확정).
        // WP-2317 상태 이름 — 범주 순 → 이름(한글 → 영문, 대소문자만 다른 이름은 이웃) → 상태 id. 같은 범주·같은 이름이면 프로젝트가 달라도 이웃해
        // 묶음이 쪽을 넘어 이어진다.
        // 알려진 한계: 범주가 먼저라 같은 이름이 서로 다른 범주(예: 프로젝트마다 「검토」가 진행 중/완료)에 있으면 두 덩어리로 갈라져 쪽을 가를 수 있는데
        // 클라이언트는 이름으로 합쳐 묶는다. 드문 경우이고, 프로젝트 목록의 범주 순 상태 정렬과 같게 두려고 정렬은 바꾸지 않는다.
        case STATUS_NAME -> {
          parts.add(
              new Part<>(a + "cat", ProjectStatusRepository.categoryRank(ISSUE.STATUS), d, INT));
          parts.add(
              new Part<>(
                  a + "name", NameOrder.key(coalesce(PROJECT_STATUS.NAME, inline(""))), d, TEXT));
          parts.add(new Part<>(a + "sid", ISSUE.STATUS_ID, d, LONG));
        }
        case PROJECT -> parts.add(new Part<>(a + "key", SORT_PROJECT.KEY, d, TEXT));
      }
    }
    if (!sort.has(IssueSort.Field.UPDATED_AT)) {
      parts.add(new Part<>("sk_updated", ISSUE.UPDATED_AT, true, TIME));
    }
    parts.add(new Part<>("sk_id", ISSUE.ID, true, LONG));
    return parts;
  }

  /**
   * 비어 있을 수 있는 키 두 칸 — 비어 있음 플래그(값 있음 0, 없음 1, 항상 ASC 라 비어 있는 행이 방향과 무관하게 맨 뒤)와 coalesce 값(요청 방향).
   * 플래그가 먼저 가르므로 빈자리 값(blank)은 아무 값이어도 된다.
   */
  private static <T> void nullsLast(
      List<Part<?>> parts,
      String a,
      Field<T> value,
      T blank,
      boolean desc,
      Function<String, T> parse) {
    parts.add(
        new Part<>(a + "null", when(value.isNull(), inline(1)).otherwise(inline(0)), false, INT));
    parts.add(new Part<>(a + "v", coalesce(value, inline(blank)), desc, parse));
  }

  /**
   * 남은 시간 표시값(분) — 저장 남은이 있으면 그 값, 없으면 max(예상 − 쓴, 0), 예상도 없으면 NULL. IssueResponse.displayRemaining
   * 과 같은 규칙을 SQL 로 옮긴 것이다. PostgreSQL GREATEST 는 NULL 인자를 건너뛰어 greatest(NULL, 0) = 0 이 되므로, 예상이 없을
   * 때는 CASE 로 먼저 NULL 을 낸다(빠뜨리면 예상 없는 이슈가 남은 0 으로 맨 앞에 선다). 쓴 시간은 {@link #SPENT} LATERAL 의 열이다.
   */
  private static Field<Integer> remainingMinutes() {
    return displayRemaining(coalesce(SPENT.field("sk_spent_minutes", Integer.class), inline(0)));
  }

  /**
   * 남은 시간 표시값 SQL 식 — {@link #remainingMinutes()} 의 규칙을 쓴 시간 열을 받아 만든다. 사이클 시간
   * 합(IssueCycleRepository, WP-2308)도 같은 식을 쓰도록 패키지 안에 연다(규칙이 SQL 로 한 곳에만 있게).
   */
  static Field<Integer> displayRemaining(Field<Integer> spent) {
    Field<Integer> fromEstimate =
        when(
            ISSUE.ESTIMATE_MINUTES.isNotNull(),
            greatest(ISSUE.ESTIMATE_MINUTES.minus(spent), inline(0)));
    return coalesce(ISSUE.REMAINING_MINUTES, fromEstimate);
  }

  /**
   * 이슈 프로젝트 상태의 보드 순서(position) — 행 모양의 상태 LEFT JOIN({@link IssueRepository#ISSUE_WITH_STATUS}) 열.
   */
  private static Field<Integer> statusPosition() {
    return coalesce(PROJECT_STATUS.POSITION, inline(NO_POSITION));
  }

  /** 정렬 키 값 → 커서 문자열. 시각은 마이크로초까지 보존한다(밀리초로 자르면 같은 시각 행 동률 비교가 어긋난다 — MeGroupedCursor 와 같은 이유). */
  private static String encode(Object v) {
    if (v instanceof OffsetDateTime t) return t.toInstant().toString();
    return String.valueOf(v);
  }
}
