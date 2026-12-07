package com.workplace.issue.service;

import com.workplace.cycle.dto.CycleResponse;
import com.workplace.cycle.dto.CycleRow;
import com.workplace.cycle.dto.CycleStatus;
import com.workplace.cycle.dto.CycleSummary;
import com.workplace.cycle.exception.CycleNotFoundException;
import com.workplace.cycle.repository.CycleRepository;
import com.workplace.global.dto.UserSummary;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.CycleReviewResponse;
import com.workplace.issue.dto.CycleReviewResponse.CarriedCount;
import com.workplace.issue.dto.CycleReviewResponse.Item;
import com.workplace.issue.dto.CycleReviewResponse.Summary;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.IssueTypeSummary;
import com.workplace.issue.dto.ParentRef;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueCycleRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사이클 결과(완료·이월·남은) 조회(WP-2503). 웹(WP-2504)과 MCP 가 같은 수·목록을 쓰도록 서버가 한 번 가른다.
 *
 * <p><b>대상</b>: 그 사이클에 붙은(issue_cycle) 삭제되지 않은 이 프로젝트의 이슈 — 카드 집계({@code
 * IssueCycleRepository#progressByProject})와 같은 범위라 수가 어긋나지 않는다.
 *
 * <p><b>기준 시각</b>(끝난 사이클 = 상태 COMPLETED): max(종료일 23:59:59.999999 Asia/Seoul, 완료 처리 시각). 완료 처리 시각이
 * 없으면 종료일 끝, 종료일도 없으면(옛 데이터) 완료 처리 시각, 둘 다 없으면 기준 없음(끝난 이슈는 모두 완료). 프로젝트 시간대 칸이 없어 {@code
 * VersionService.RELEASE_ZONE} 처럼 Asia/Seoul 로 고정한다.
 *
 * <p><b>가르기</b>: 끝난 사이클은 이슈가 끝났고(범주 DONE·CANCELED) closedAt ≤ 기준 이면 completed, 나머지는 rest(이월). 진행
 * 중·예정 사이클은 지금 끝난 이슈 = completed, 나머지 = rest(남은)로 카드 집계(지금 상태)와 같다.
 *
 * <p><b>이월 결과(outcome)</b>: 끝난 사이클의 rest 행만. 이 사이클보다 늦은 사이클(start_date 가 더 늦거나, 같으면 id 가 큰 것 —
 * start_date 가 없는 사이클은 날짜를 안 잡은 예정 사이클로 보고 가장 뒤에 둔다)에 붙었으면 아직 안 끝난 이슈는 CARRIED(가장 이른 늦은 사이클), 끝난
 * 이슈는 DONE_LATER(끝낸 때 열려 있던 늦은 사이클, 없으면 마지막으로 닫힌 사이클이 넘긴 곳 — doneLaterTarget)다. 늦은 사이클이 없으면
 * NOT_CARRIED.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class CycleReviewService {

  /** 시간대 칸이 없어 종료일의 「하루 끝」을 재는 시간대를 고정한다(VersionService.RELEASE_ZONE 과 같은 이유). */
  static final ZoneId CYCLE_ZONE = ZoneId.of("Asia/Seoul");

  /** 이월 결과 값. */
  static final String CARRIED = "CARRIED";

  static final String DONE_LATER = "DONE_LATER";
  static final String NOT_CARRIED = "NOT_CARRIED";

  private final ProjectAccessGuard accessGuard;
  private final CycleRepository cycleRepository;
  private final IssueRepository issueRepository;
  private final IssueCycleRepository issueCycleRepository;
  private final IssueAssigneeRepository issueAssigneeRepository;
  private final IssueTypeRepository typeRepository;
  private final ParentRefReader parentRefReader;

  /** 사이클 하나의 결과. 프로젝트를 읽을 수 없으면 404(가드), 사이클이 그 프로젝트 것이 아니거나 없으면 사이클 404. */
  public CycleReviewResponse review(Long viewerId, String projectKey, Long cycleId) {
    var project = accessGuard.assertReadable(projectKey, viewerId);
    CycleRow cycle =
        cycleRepository
            .findById(cycleId)
            .filter(c -> c.projectId().equals(project.id()))
            .orElseThrow(() -> new CycleNotFoundException(cycleId));

    boolean ended = CycleStatus.COMPLETED.equals(cycle.status());
    Instant cutoff = ended ? cutoffOf(cycle) : null;

    List<Long> issueIds = issueCycleRepository.findIssueIdsByCycle(project.id(), cycleId);
    List<IssueRow> rows =
        issueRepository.findByIds(issueIds).stream()
            .sorted(Comparator.comparingInt(IssueRow::number))
            .toList();
    List<Long> ids = rows.stream().map(IssueRow::id).toList();
    if (rows.isEmpty()) {
      // 붙은 이슈가 없으면 담당자·유형·부모·사이클 일괄 조회를 건너뛴다
      return new CycleReviewResponse(
          CycleResponse.from(cycle),
          ended,
          cutoff,
          new Summary(0, 0, 0, 0, List.of()),
          List.of(),
          List.of());
    }

    // 일괄 조회(N+1 회피) — 담당자·유형·부모(조회자가 못 읽는 프로젝트의 부모는 가림)·붙은 사이클
    Map<Long, List<UserSummary>> assignees = issueAssigneeRepository.findByIssueIds(ids);
    Map<Long, IssueTypeSummary> types =
        typeRepository.findByIds(rows.stream().map(IssueRow::typeId).distinct().toList());
    Map<Long, ParentRef> parents =
        parentRefReader.redact(viewerId, rows, issueRepository.findParentRefsByIssueIds(ids));
    Map<Long, List<CycleSummary>> attached =
        ended ? issueCycleRepository.findCyclesByIssueIds(ids) : Map.of();
    Map<Long, CycleRow> cycleRows = ended ? cycleRowsOf(attached) : Map.of();

    List<Item> completed = new ArrayList<>();
    List<Item> rest = new ArrayList<>();
    int notCarried = 0;
    Map<Long, CarriedCount> carried = new LinkedHashMap<>();
    for (IssueRow r : rows) {
      boolean closed = IssueStatuses.isClosed(r.status());
      List<CycleRow> later =
          ended
              ? laterCycles(cycle, attached.getOrDefault(r.id(), List.of()), cycleRows)
              : List.of();
      boolean done =
          closed
              && (!ended
                  || (isWithin(r.closedAt(), cutoff)
                      && !closedAfterCarry(r.closedAt(), cycle.completedAt(), later)));
      String outcome = null;
      CycleSummary target = null;
      if (ended && !done) {
        if (later.isEmpty()) {
          outcome = NOT_CARRIED;
          notCarried++;
        } else {
          // 끝낸 곳 = 끝낸 때 열려 있던 늦은 사이클(doneLaterTarget), 넘긴 곳 = 가장 이른 늦은 사이클
          CycleRow t = closed ? doneLaterTarget(later, r.closedAt()) : later.get(0);
          outcome = closed ? DONE_LATER : CARRIED;
          target = new CycleSummary(t.id(), t.name(), t.status());
          CycleSummary key = target;
          carried.merge(
              t.id(), new CarriedCount(key, 1), (a, b) -> new CarriedCount(key, a.count() + 1));
        }
      }
      Item item =
          new Item(
              IssueKeys.format(project.key(), r.number()),
              r.number(),
              r.title(),
              types.get(r.typeId()),
              r.status(),
              r.statusId(),
              r.statusName(),
              r.statusColor(),
              r.closedAt(),
              assignees.getOrDefault(r.id(), List.of()),
              parents.get(r.id()),
              outcome,
              target);
      (done ? completed : rest).add(item);
    }

    List<CarriedCount> carriedTo =
        carried.values().stream()
            .sorted(
                Comparator.comparingInt(CarriedCount::count)
                    .reversed()
                    .thenComparing(c -> c.cycle().name()))
            .toList();
    Summary summary =
        new Summary(rows.size(), completed.size(), rest.size(), notCarried, carriedTo);
    return new CycleReviewResponse(
        CycleResponse.from(cycle), ended, cutoff, summary, completed, rest);
  }

  /**
   * 끝난 사이클의 기준 시각 — max(종료일 하루 끝(서울), 완료 처리 시각). 종료일이 없으면 완료 처리 시각, 둘 다 없으면 null(기준 없음). 종료일 뒤·완료
   * 처리 전에 끝낸 이슈도 이 사이클의 결과로 치려고 둘 중 늦은 쪽을 쓴다.
   */
  static Instant cutoffOf(CycleRow cycle) {
    Instant endOfDay = endOfDay(cycle.endDate());
    Instant at = cycle.completedAt();
    if (endOfDay == null) return at;
    if (at == null) return endOfDay;
    return at.isAfter(endOfDay) ? at : endOfDay;
  }

  /** 종료일 23:59:59.999999(서울) 순간. 종료일이 없으면 null. DB timestamptz 가 마이크로초라 그 정밀도로 맞춘다. */
  private static Instant endOfDay(LocalDate endDate) {
    if (endDate == null) return null;
    return endDate.plusDays(1).atStartOfDay(CYCLE_ZONE).toInstant().minusNanos(1_000);
  }

  /** 끝난 시각이 기준 이내인가 — 기준이 없거나 끝난 시각을 모르면(옛 데이터) 완료로 본다. */
  private static boolean isWithin(Instant closedAt, Instant cutoff) {
    return cutoff == null || closedAt == null || !closedAt.isAfter(cutoff);
  }

  /** 이슈들이 붙은 사이클들의 행(시작일 비교용) — 한 번에 읽는다. */
  private Map<Long, CycleRow> cycleRowsOf(Map<Long, List<CycleSummary>> attached) {
    Set<Long> cycleIds = new HashSet<>();
    attached.values().forEach(l -> l.forEach(c -> cycleIds.add(c.id())));
    Map<Long, CycleRow> byId = new HashMap<>();
    cycleRepository.findByIds(List.copyOf(cycleIds)).forEach(c -> byId.put(c.id(), c));
    return byId;
  }

  /**
   * 완료 처리 뒤 늦은 사이클로 넘어가 거기서 끝낸 이슈인가. 종료일 전에 일찍 완료 처리하면 기준 시각(종료일 끝)이 완료 처리보다 늦어, 넘긴 사이클에서 끝낸 일이 이
   * 사이클의 완료로 잡힌다 — 늦은 사이클에 붙었고 완료 처리 뒤에 끝났으면 이월 뒤 완료(DONE_LATER)로 본다.
   */
  static boolean closedAfterCarry(Instant closedAt, Instant completedAt, List<CycleRow> later) {
    return !later.isEmpty()
        && closedAt != null
        && completedAt != null
        && closedAt.isAfter(completedAt);
  }

  /**
   * 이월 뒤 끝낸 이슈를 끝낸 사이클 — 그 사이클 자신의 결과가 이 이슈를 완료로 세거나 이월 뒤 완료로 가리키는 곳과 같게 고른다.
   *
   * <ol>
   *   <li>늦은 사이클(순서대로) 가운데 끝낸 날(서울)에 이미 시작했고(예정 상태가 아니고 시작일 ≤ 끝낸 날) 끝낸 시각에 아직 열려 있던(끝나지 않았거나, 기준 시각
   *       안이고 완료 처리 뒤 더 늦은 사이클로 넘어가 끝낸 것이 아닌 — review 의 완료 판정과 같은 식) 가장 이른 것. 손으로 붙여 둔 미래 사이클은 여기서
   *       고르지 않는다.
   *   <li>열려 있던 것이 없으면 마지막으로 시작한(이미 닫힌) 사이클이 넘긴 곳 = 그 바로 다음 늦은 사이클 — 아직 시작 전(예정)이어도 그렇다. 그 사이클 자신의
   *       결과도 이 이슈를 그곳에서 이월 뒤 완료로 가리키므로 두 결과가 어긋나지 않게(리뷰 #2348). 다음이 없으면 그 사이클.
   *   <li>시작한 것이 없거나 끝낸 시각이 없으면 가장 이른 늦은 사이클(넘긴 곳).
   * </ol>
   */
  static CycleRow doneLaterTarget(List<CycleRow> later, Instant closedAt) {
    if (closedAt == null) return later.get(0);
    LocalDate closedDate = closedAt.atZone(CYCLE_ZONE).toLocalDate();
    int lastStarted = -1;
    for (int i = 0; i < later.size(); i++) {
      CycleRow c = later.get(i);
      boolean started =
          !CycleStatus.PLANNED.equals(c.status())
              && c.startDate() != null
              && !c.startDate().isAfter(closedDate);
      if (!started) continue;
      // 끝난 사이클이면 그 사이클 자신의 결과가 완료로 세는 식(review 의 done 판정)과 같게 — 기준 시각 안이고, 일찍 완료 처리 뒤 더 늦은 사이클로
      // 넘어가 끝낸 것이 아니어야 열려 있던 것으로 본다
      boolean open =
          !CycleStatus.COMPLETED.equals(c.status())
              || (isWithin(closedAt, cutoffOf(c))
                  && !closedAfterCarry(
                      closedAt, c.completedAt(), later.subList(i + 1, later.size())));
      if (open) return c;
      lastStarted = i;
    }
    if (lastStarted < 0) return later.get(0);
    // 시작한 사이클이 모두 닫힌 뒤 끝냈으면 마지막으로 닫힌 사이클이 넘긴 곳(바로 다음 늦은 사이클) — 그 사이클 자신의 결과가 가리키는 곳과 같다.
    // 다음이 없으면 마지막으로 시작한 사이클
    return lastStarted + 1 < later.size() ? later.get(lastStarted + 1) : later.get(lastStarted);
  }

  /** 사이클 순서 열쇠 — (시작일, id). 시작일 없는 사이클은 아직 날짜를 안 잡은 예정 사이클로 보고 가장 뒤에 둔다. */
  private static final Comparator<CycleRow> CYCLE_ORDER =
      Comparator.comparing(
              CycleRow::startDate, Comparator.nullsLast(Comparator.<LocalDate>naturalOrder()))
          .thenComparing(CycleRow::id);

  /** 이슈가 붙은 사이클 중 이 사이클보다 늦은 것을 (시작일, id) 오름차순으로(시작일 없음은 뒤). */
  private static List<CycleRow> laterCycles(
      CycleRow base, List<CycleSummary> attached, Map<Long, CycleRow> rowsById) {
    List<CycleRow> later = new ArrayList<>();
    for (CycleSummary s : attached) {
      CycleRow o = rowsById.get(s.id());
      if (o != null && isLater(o, base)) later.add(o);
    }
    later.sort(CYCLE_ORDER);
    return later;
  }

  /**
   * other 가 base 보다 늦은가 — (시작일, id) 순서에서 뒤에 있다. 시작일 없는 사이클은 날짜를 안 잡은 예정 사이클이라 가장 뒤로 본다(시작일 없는 예정
   * 사이클로 넘긴 이슈가 「넘기지 않음」이 되지 않게, 시작일 없는 base 보다 시작일 있는 과거 사이클이 늦은 것으로 잡히지 않게).
   */
  static boolean isLater(CycleRow other, CycleRow base) {
    return !other.id().equals(base.id()) && CYCLE_ORDER.compare(other, base) > 0;
  }
}
