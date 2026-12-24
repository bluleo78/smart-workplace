package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.util.NameOrder;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.metrics.IssueMetricsRepository;
import com.workplace.user.dto.UserKind;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 「내 작업 · 개요」(WP-1484) 전용 조회 — 지표 모듈({@code IssueMetricsService})이 주지 않는 값만 가져온다: 열린 이슈(오늘·맡은 이슈),
 * 늦게 완료한 이슈의 표시 정보(키·제목), 맡은 이슈에 지금 담당인 AI 이름, 추정 대비 실제 카드의 후보(예상을 적고 최근 끝낸 내 이슈).
 *
 * <p>읽을 수 있는 범위는 지표 모듈과 같은 {@link IssueMetricsRepository#readableBy} 를 쓴다 — 두 숫자가 다른 범위에서 나오면 「오늘
 * 기한 지남」과 「끝낸 이슈」가 서로 다른 프로젝트 집합을 보게 된다. 쿼리 수는 이슈 수와 무관하게 고정이고, id 목록은 {@code = ANY(?)} 배열 하나로
 * 바인딩한다.
 */
@Repository
@RequiredArgsConstructor
public class MeOverviewRepository {

  private final DSLContext dsl;
  private final IssueMetricsRepository metricsRepository;

  /**
   * 열린 이슈 한 건 — 「오늘 할 일」·「앞으로 할 일」 계산 원재료.
   *
   * @param assignedToMe 내가 지금 담당인가(아니면 보고자로만 걸린 「나를 기다림」 이슈)
   * @param waiting AI 작업이 답변 필요 상태로 진행 중인가
   * @param waitingSince 답변 필요로 바뀐 가장 이른 시각(waiting 일 때)
   */
  public record OpenIssueRow(
      long issueId,
      String projectKey,
      int number,
      String title,
      LocalDate dueDate,
      OffsetDateTime updatedAt,
      boolean assignedToMe,
      boolean waiting,
      OffsetDateTime waitingSince) {}

  /** 추정 대비 실제 후보 한 건 — 지금 내가 담당인, 예상을 적은 DONE 이슈(WP-2309). 쓴 시간은 서비스가 기록 합으로 따로 붙인다. */
  public record EstimateCandidate(
      long issueId,
      String projectKey,
      int number,
      String title,
      int estimateMinutes,
      OffsetDateTime closedAt) {}

  /** 완료한 이슈 표시 정보 — 키·제목만(마감 준수 카드의 늦게 완료한 이슈 줄). */
  public record IssueDisplay(long issueId, String projectKey, int number, String title) {}

  /**
   * 살아 있는 이슈 — 이슈도 소속 프로젝트도 삭제되지 않았다. 지표 모듈 조회와 같은 규칙(프로젝트 soft-delete 는 소속 이슈를 정리하지 않는다, WP-786).
   */
  private static Condition alive() {
    return ISSUE.DELETED_AT.isNull().and(PROJECT.DELETED_AT.isNull());
  }

  /**
   * 내 열린 이슈 — 지금 담당인 열린 이슈 전부와, 보고자이면서 AI 답변을 기다리는 열린 이슈. 한 사람이 맡은 열린 이슈는 많아야 수백 건이라 전부 가져와 자바에서
   * 타일·상위 목록을 나눈다(타일 넷 × 상위 3건을 쿼리 넷으로 나누지 않게).
   */
  public List<OpenIssueRow> findOpenIssues(long userId) {
    Field<Boolean> assigned = DSL.field(assignedTo(userId));
    // 「AI 답변 기다림」 정의는 프로젝트 개요 「기다리는 중」과 같은
    // IssueAttentionConditions.inputRequiredWork·awaitingAgentInput 를
    // 쓴다(WP-1478).
    Field<OffsetDateTime> waitingSince =
        DSL.field(
            DSL.select(DSL.min(AGENT_WORK.STATE_CHANGED_AT))
                .from(AGENT_WORK)
                .where(IssueAttentionConditions.inputRequiredWork()));
    Field<Boolean> waiting = DSL.field(IssueAttentionConditions.awaitingAgentInput());
    return dsl.select(
            ISSUE.ID,
            PROJECT.KEY,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            ISSUE.DUE_DATE,
            ISSUE.UPDATED_AT,
            assigned,
            waiting,
            waitingSince)
        .from(ISSUE)
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(metricsRepository.readableBy(userId))
        .and(alive())
        .and(ISSUE.STATUS.in(IssueStatuses.OPEN))
        .and(
            DSL.condition(assigned)
                .or(
                    ISSUE
                        .REPORTER_ID
                        .eq(userId)
                        .and(IssueAttentionConditions.awaitingAgentInput())))
        .fetch(
            r ->
                new OpenIssueRow(
                    r.get(ISSUE.ID),
                    r.get(PROJECT.KEY),
                    r.get(ISSUE.NUMBER),
                    r.get(ISSUE.TITLE),
                    r.get(ISSUE.DUE_DATE),
                    r.get(ISSUE.UPDATED_AT),
                    Boolean.TRUE.equals(r.get(assigned)),
                    Boolean.TRUE.equals(r.get(waiting)),
                    r.get(waitingSince)));
  }

  /** 이슈에 지금 그 사람이 담당자로 걸려 있다 — 열린 이슈·추정 대비 실제 후보가 같은 「지금 담당」 정의를 쓴다. */
  private static Condition assignedTo(long userId) {
    return DSL.exists(
        DSL.selectOne()
            .from(ISSUE_ASSIGNEE)
            .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID))
            .and(ISSUE_ASSIGNEE.USER_ID.eq(userId)));
  }

  /**
   * 추정 대비 실제 후보(WP-2309) — 지금 내가 담당이고, DONE 으로 [since, until) 안에 닫혔고, 예상을 적은 이슈. CANCELED 는 상태로
   * 빠진다. 읽을 수 있는 범위·살아 있는 이슈 규칙은 열린 이슈 조회와 같다. 28일 안 내 완료 이슈라 건수가 작아 전부 가져와 자바에서 합·정렬한다.
   *
   * @param since 창의 시작 시각(포함)
   * @param until 창의 끝 시각(제외) — 서울 오늘 다음 날 자정. 개요의 다른 숫자처럼 [from, toExclusive) 로 닫는다
   */
  public List<EstimateCandidate> findDoneWithEstimate(
      long userId, OffsetDateTime since, OffsetDateTime until) {
    return dsl.select(
            ISSUE.ID,
            PROJECT.KEY,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            ISSUE.ESTIMATE_MINUTES,
            ISSUE.CLOSED_AT)
        .from(ISSUE)
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(metricsRepository.readableBy(userId))
        .and(alive())
        .and(ISSUE.STATUS.eq(IssueStatuses.DONE))
        .and(ISSUE.CLOSED_AT.ge(since))
        .and(ISSUE.CLOSED_AT.lt(until))
        .and(ISSUE.ESTIMATE_MINUTES.isNotNull())
        .and(assignedTo(userId))
        .fetch(
            r ->
                new EstimateCandidate(
                    r.get(ISSUE.ID),
                    r.get(PROJECT.KEY),
                    r.get(ISSUE.NUMBER),
                    r.get(ISSUE.TITLE),
                    r.get(ISSUE.ESTIMATE_MINUTES),
                    r.get(ISSUE.CLOSED_AT)));
  }

  /**
   * 완료한 이슈들의 키·제목. 권한은 지표 모듈이 이미 거른 id 만 들어온다. 지표 모듈이 센 뒤 이슈·프로젝트가 지워진 경합이면 그 id 는 빠진다 — 서비스가 표시 정보
   * 없는 건을 목록에서 뺀다.
   */
  public Map<Long, IssueDisplay> findDisplays(Collection<Long> issueIds) {
    Map<Long, IssueDisplay> out = new HashMap<>();
    if (issueIds.isEmpty()) return out;
    dsl.select(ISSUE.ID, PROJECT.KEY, ISSUE.NUMBER, ISSUE.TITLE)
        .from(ISSUE)
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(ISSUE.ID.eq(DSL.any(issueIds.toArray(Long[]::new))))
        .and(alive())
        .forEach(
            r ->
                out.put(
                    r.get(ISSUE.ID),
                    new IssueDisplay(
                        r.get(ISSUE.ID),
                        r.get(PROJECT.KEY),
                        r.get(ISSUE.NUMBER),
                        r.get(ISSUE.TITLE))));
    return out;
  }

  /** 이슈별 지금 담당인 AI 이름 — 맡은 이슈 줄에 지금 누가 함께 하는지 보인다. 이름 순으로 중복 없이. */
  public Map<Long, List<String>> findCurrentAiNames(Collection<Long> issueIds) {
    Map<Long, List<String>> out = new HashMap<>();
    if (issueIds.isEmpty()) return out;
    Long[] ids = issueIds.toArray(Long[]::new);
    Field<Long> issueId = DSL.field("pair_issue_id", Long.class);
    Field<Long> userId = DSL.field("pair_user_id", Long.class);
    var t =
        DSL.select(
                ISSUE_ASSIGNEE.ISSUE_ID.as("pair_issue_id"),
                ISSUE_ASSIGNEE.USER_ID.as("pair_user_id"))
            .from(ISSUE_ASSIGNEE)
            .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(DSL.any(ids)))
            .asTable("ai_pairs");
    Map<Long, Set<String>> names = new LinkedHashMap<>();
    dsl.select(t.field(issueId), USER.NAME)
        .from(t)
        .join(USER)
        .on(USER.ID.eq(t.field(userId)))
        .where(USER.KIND.eq(UserKind.AGENT))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .forEach(
            r ->
                names
                    .computeIfAbsent(r.get(t.field(issueId)), k -> new LinkedHashSet<>())
                    .add(r.get(USER.NAME)));
    names.forEach((k, v) -> out.put(k, new ArrayList<>(v)));
    return out;
  }
}
