package com.workplace.issue.service;

import com.workplace.cycle.dto.CycleCompleteCandidatesResponse;
import com.workplace.cycle.dto.CycleRow;
import com.workplace.cycle.dto.CycleStatus;
import com.workplace.cycle.dto.CycleSummary;
import com.workplace.cycle.exception.CompletedCycleNotAssignableException;
import com.workplace.cycle.exception.InvalidCycleForProjectException;
import com.workplace.cycle.repository.CycleRepository;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.dto.CycleProgress;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.repository.IssueCycleRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 이슈에 사이클 집합을 통째로 교체. diff 만 INSERT/DELETE. (v1: history 기록 없음.) */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueCycleService {

  /** 완료 후보 조회 상한 — 응답이 커지지 않게 자른다(전체 수는 total 로 따로 준다). */
  private static final int COMPLETE_CANDIDATE_LIMIT = 200;

  private final IssueCycleRepository issueCycleRepository;
  private final IssueRepository issueRepository;
  private final CycleRepository cycleRepository;
  private final ProjectAccessGuard accessGuard;
  private final IssueChangeNotifier changeNotifier;
  private final ProjectChangeNotifier projectChangeNotifier;

  /** 이슈에 연결된 사이클 요약 조회 — 조회 가드(OPEN 은 테넌트 전원 개방, 상세 프로퍼티 레일 로드용). */
  @Transactional(readOnly = true)
  public List<CycleSummary> list(Long callerId, String projectKey, int number) {
    var project = accessGuard.assertReadable(projectKey, callerId);
    var issue =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    return issueCycleRepository.findCyclesByIssue(issue.id());
  }

  /**
   * 이슈 사이클 집합 교체 — 멤버 가드, 프로젝트 일관성 검증, diff INSERT/DELETE.
   *
   * <p>새로 붙는 사이클이 완료(COMPLETED)면 거절한다 — 사이클 보드 드래그(move)와 같은 규칙(WP-659). 이미 붙어 있던 완료 사이클은 그대로 두거나 뗄
   * 수 있다(완료 전에 배정된 이슈 기록).
   */
  public List<CycleSummary> replace(
      Long callerId, String projectKey, int number, List<Long> cycleIds) {
    var project = accessGuard.assertMember(projectKey, callerId);
    // 잠금 순서: 사이클 행(공유, WP-1945) → 이슈 행 → 매핑 행(라벨·담당자·구성요소·버전과 같다, WP-1932)
    // 요청한 사이클 행을 이슈 행보다 먼저 id 오름차순 공유 잠금으로 잡고 같은 프로젝트 소속인지 본다(WP-1945) — 사이클 완료(사이클 행 → 이슈 행)와 같은
    // 방향을 지켜 붙이기의 잠금 순서를 한 가지로 둔다. 완료가 먼저 잡았으면 그 커밋 뒤 상태(COMPLETED)로 판정하며, 완료 여부는 diff 뒤 새로 붙는 것만
    // 본다.
    // 요청 id 의 중복은 잠금·검증 전에 제거한다. 떼기만 하는 사이클(요청에 없는 현재 연결)은 잠그지 않는다 — 떼기는 사이클 행에 잠금을 걸지 않는다.
    Set<Long> requested = new HashSet<>(cycleIds == null ? List.of() : cycleIds);
    Set<Long> completedIds = new HashSet<>();
    if (!requested.isEmpty()) {
      for (var c : lockInProject(cycleRepository, project.id(), requested)) {
        if (CycleStatus.COMPLETED.equals(c.status())) completedIds.add(c.id());
      }
    }

    var issue =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));

    // 2) 현재 연결과 diff
    Set<Long> current = new HashSet<>(issueCycleRepository.findCycleIdsByIssue(issue.id()));
    Set<Long> toAdd = new HashSet<>(requested);
    toAdd.removeAll(current);
    Set<Long> toRemove = new HashSet<>(current);
    toRemove.removeAll(requested);
    if (toAdd.stream().anyMatch(completedIds::contains)) {
      throw new CompletedCycleNotAssignableException();
    }

    // id 오름차순으로 붙인다 — INSERT 가 사이클 행에 KEY SHARE 를 잡으므로 사이클 완료의 작은 id → 큰 id 잠금과 순서를 맞춰 교착을 피한다.
    for (Long id : new TreeSet<>(toAdd)) issueCycleRepository.add(issue.id(), id);
    for (Long id : toRemove) issueCycleRepository.remove(issue.id(), id);

    // 실시간 무효화 — diff 가 있을 때만(no-op 은 미발행)
    if (!toAdd.isEmpty() || !toRemove.isEmpty()) {
      // 최근 수정 순 정렬·최근 변동에 반영(WP-1932) — version 은 올리지 않음
      issueRepository.touchUpdatedAt(issue.id());
      changeNotifier.updatedWithoutTouch(project, number, issue.id(), callerId);
    }

    return issueCycleRepository.findCyclesByIssue(issue.id());
  }

  /**
   * 이 프로젝트의 사이클 행을 id 오름차순 공유 잠금으로 잡고, 하나라도 없거나 다른 프로젝트 것이면 거절한다(WP-1945).
   *
   * <p>사이클 → 이슈 행 잠금 순서 규칙(사이클 완료와 같은 방향)을 붙이기 경로(만들기·가져오기·교체·이동)가 한 곳에서 지키게 하는 공용 진입점이다. 이 프로젝트 것만
   * 잠가 오므로 읽힌 수가 요청 수보다 적으면 없거나 다른 프로젝트 사이클이 섞인 것이다. 완료(COMPLETED) 판정은 호출처 규칙이 달라 호출처가 돌려받은 행으로 한다.
   *
   * @param ids 중복 없는 사이클 id
   * @throws InvalidCycleForProjectException 읽힌 행 수가 ids 수와 다를 때
   */
  static List<CycleRow> lockInProject(
      CycleRepository cycleRepository, long projectId, Collection<Long> ids) {
    List<CycleRow> locked = cycleRepository.findInProjectForShare(projectId, ids);
    if (locked.size() != ids.size()) throw new InvalidCycleForProjectException();
    return locked;
  }

  /**
   * 사이클 간 이동 — 사이클 페이지 드래그 앤 드롭(#881).
   *
   * <p>from 연결만 끊고 to 연결만 추가한다(그 외 사이클 연결은 유지). null 은 백로그(사이클 없음)를 뜻한다. 집합 통째 교체(replace)를 쓰면
   * 클라이언트가 현재 집합을 알아야 하고 동시 변경을 덮어쓰므로, 차분 한 쌍을 서버에서 원자적으로 적용한다. 이미 끊긴 from·이미 붙은 to 는 멱등으로 건너뛴다(다른
   * 곳에서 먼저 바뀐 경우).
   *
   * <p>실제 적용한 차분(removedFrom·addedTo)을 함께 돌려준다 — 이동은 대칭이 아니라(예: {A,B} 에서 A→B 는 {B}), 클라이언트 되돌리기는
   * from/to 를 뒤집는 대신 이 차분만 역적용해야 원래 집합이 복원된다.
   */
  public MoveResult move(
      Long callerId, String projectKey, int number, Long fromCycleId, Long toCycleId) {
    var project = accessGuard.assertMember(projectKey, callerId);
    // 잠금 순서: 사이클 행(공유, WP-1945) → 이슈 행 → 매핑 행(라벨·담당자·구성요소·버전과 같다, WP-1932)
    // 대상 사이클 검증 — 같은 프로젝트 소속 + 완료 사이클 차단. 이슈 행보다 먼저 공유 잠금해 읽는다(WP-1945): 순서 규칙은
    // 사이클 행 → 이슈 행(사이클 완료와 같은 순서, lockInProject 참고). to=null(백로그)은 붙일 사이클이 없어 잠금이 없다.
    // from 은 끊기만 하므로 연결 여부로 충분하다. 같은 섹션 이동은 변화 없음이라 검증 없이 건너뛴다.
    if (toCycleId != null && !Objects.equals(fromCycleId, toCycleId)) {
      var to = lockInProject(cycleRepository, project.id(), List.of(toCycleId)).get(0);
      if (CycleStatus.COMPLETED.equals(to.status())) {
        throw new CompletedCycleNotAssignableException();
      }
    }

    var issue =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));

    // 같은 섹션으로의 이동은 변화 없음.
    if (Objects.equals(fromCycleId, toCycleId)) {
      return new MoveResult(issueCycleRepository.findCyclesByIssue(issue.id()), false, false);
    }

    // add/remove 는 멱등이고 영향 행 수를 돌려주므로 사전 조회 없이 실제 적용 여부를 얻는다.
    boolean removedFrom =
        fromCycleId != null && issueCycleRepository.remove(issue.id(), fromCycleId) > 0;
    boolean addedTo = toCycleId != null && issueCycleRepository.add(issue.id(), toCycleId) > 0;
    // 실시간 무효화 — 실제 변경이 있을 때만(no-op 은 미발행)
    if (removedFrom || addedTo) {
      // 최근 수정 순 정렬·최근 변동에 반영(WP-1932) — version 은 올리지 않음
      issueRepository.touchUpdatedAt(issue.id());
      changeNotifier.updatedWithoutTouch(project, number, issue.id(), callerId);
    }

    return new MoveResult(issueCycleRepository.findCyclesByIssue(issue.id()), removedFrom, addedTo);
  }

  /**
   * 사이클 완료(WP-1578) — from 사이클의 이 프로젝트 미완료 이슈를 to 사이클에 붙인다.
   *
   * <p>권한·대상 검증(같은 프로젝트·예정/새 사이클)은 호출자(CycleService.complete)가 이미 했다. from 연결은 끊지 않는다 — 완료된 사이클에 어떤
   * 이슈가 있었는지 이력으로 남긴다. 붙이기는 INSERT … SELECT 한 번이라 이슈 수와 무관하게 왕복이 일정하다. 이미 to 에 붙어 있던 이슈는 건너뛰고 알림도
   * 내지 않는다. 새로 붙인 이슈마다 사이클 붙이기와 같은 정리성 쓰기 알림을 내 이슈 화면·목록이 실시간으로 갱신되게 한다. 클래스 트랜잭션이 호출자 트랜잭션에 합류해 완료
   * 전체가 한 번에 커밋·롤백된다.
   *
   * <p>이슈 수정 시각(updated_at)은 올리지 않는다 — 사이클 마감의 일괄 부수 효과라, 올리면 미완료 이슈 전부가 최근 수정 순 맨 위로
   * 올라온다(WP-1932).
   */
  public void attachIncomplete(
      ProjectRow project, long fromCycleId, long toCycleId, Long callerId) {
    var attached =
        issueCycleRepository.attachIncompleteIssues(project.id(), fromCycleId, toCycleId);
    for (var issue : attached) {
      changeNotifier.updatedWithoutTouch(project, issue.number(), issue.id(), callerId);
    }
  }

  /**
   * 사이클 완료 후보(WP-2497) — 기간 안에 완료했지만 이 사이클에 없는 이슈. 사이클에 시작일·종료일 중 하나라도 없으면 후보 없음. 이슈별로 붙어 있는 다른 진행
   * 중·예정 사이클을 함께 준다(넣으면 그 사이클에서 빠진다는 안내용).
   */
  @Transactional(readOnly = true)
  public CycleCompleteCandidatesResponse completeCandidates(ProjectRow project, CycleRow cycle) {
    if (cycle.startDate() == null || cycle.endDate() == null) {
      return new CycleCompleteCandidatesResponse(0, List.of());
    }
    // 상한+1 건을 읽어 상한 이하면 그 길이가 곧 전체 — 넘칠 때만 전체 건수를 따로 센다.
    var fetched = findCandidates(project, cycle, null, COMPLETE_CANDIDATE_LIMIT + 1);
    int total = fetched.size();
    var rows = fetched;
    if (fetched.size() > COMPLETE_CANDIDATE_LIMIT) {
      total =
          issueCycleRepository.countCompleteCandidates(
              project.id(), cycle.id(), cycle.startDate(), cycle.endDate());
      rows = fetched.subList(0, COMPLETE_CANDIDATE_LIMIT);
    }
    var others =
        issueCycleRepository.findOpenOtherCycles(
            rows.stream().map(IssueCycleRepository.CompleteCandidateRow::issueId).toList(),
            cycle.id());
    var items =
        rows.stream()
            .map(
                r ->
                    new CycleCompleteCandidatesResponse.Candidate(
                        r.number(),
                        r.title(),
                        r.closedAt(),
                        others.getOrDefault(r.issueId(), List.of())))
            .toList();
    return new CycleCompleteCandidatesResponse(total, items);
  }

  /**
   * 사이클 완료 요청의 「기간 안에 완료한 이슈 넣기」(WP-2497) — 요청 번호를 후보 조건으로 다시 걸러(그새 되돌렸거나 이미 다른 사이클에서 완료 처리된 이슈, 없는
   * 번호는 건너뛴다) 이 사이클에 붙이고, 붙인 수를 돌려준다.
   *
   * <p>화면에서 본 목록이 오래됐을 수 있어 서버가 같은 후보 조건(조회와 공유)으로 다시 판정한다. 진행 중·예정 사이클에 붙어 있던 이슈는 그 연결을 끊고 옮긴다(안내
   * 문구 「다른 사이클 이슈를 넣으면 그 사이클에서 빠집니다」). 호출자(CycleService.complete)가 사이클을 완료로 바꾸기 전에, 같은 트랜잭션에서 부른다 —
   * 완료 뒤엔 이슈를 붙일 수 없고, 뒤 단계 실패 시 함께 롤백돼야 해서다. 이슈 수정 시각은 올리지 않는다(attachIncomplete 와 같은 일괄 부수 효과).
   *
   * @param numbers 넣을 이슈 번호 — 비거나 null 이면 0
   * @return 실제로 넣은 이슈 수
   */
  public int includeCompleted(
      ProjectRow project, CycleRow cycle, Collection<Integer> numbers, Long callerId) {
    if (numbers == null || numbers.isEmpty()) return 0;
    if (cycle.startDate() == null || cycle.endDate() == null) return 0;
    // 같은 번호가 여러 번 와도 한 번만 — 순서 유지
    Set<Integer> distinct = new LinkedHashSet<>(numbers);
    // 잠금 순서: 이 사이클 FOR UPDATE(호출자) → 다른 진행 중·예정 사이클 FOR SHARE(id 순) → 이슈 행(id 순) → 매핑 행.
    // replace/move/create 와 같은 「사이클 먼저, 이슈 나중」이다 — 이슈를 먼저 잠그면 같은 이슈를 넣는 다른 사이클의 동시 완료(그 사이클
    // FOR UPDATE 후 이슈 잠금)와 순서가 거꾸로 돼 피할 수 있는 교착이 난다. 다른 사이클을 FOR SHARE 로 잠가 두는 이유는, 잠그지 않으면 그
    // 사이클을 동시에 완료하는 요청이 「진행 중」으로 읽은 채 연결이 끊긴 뒤 COMPLETED 로 커밋돼 「완료된 사이클은 이슈를 잃지 않는다」가 깨지기
    // 때문이다. 완료가 먼저 쥐었으면 그 커밋을 기다렸다가 COMPLETED 를 읽고, 후보 조건(완료된 사이클에 붙은 이슈 제외)이 그 이슈를 건너뛴다.
    // 1) 잠금 없이 후보를 읽어 후보 이슈가 붙은 다른 진행 중·예정 사이클을 모은다.
    var preRows = findCandidates(project, cycle, distinct, COMPLETE_CANDIDATE_LIMIT);
    if (preRows.isEmpty()) return 0;
    var preIds = preRows.stream().map(IssueCycleRepository.CompleteCandidateRow::issueId).toList();
    // 2) 그 사이클들을 id 오름차순 FOR SHARE 로 잠근다(WP-1945 와 같은 도우미).
    var lockedCycleIds =
        new HashSet<>(issueCycleRepository.findLinkedOtherCycleIds(preIds, cycle.id()));
    cycleRepository.findInProjectForShare(project.id(), lockedCycleIds);
    // 3) 이슈 행을 id 오름차순으로 잠근다 — 이슈 수정·이동과 같은 잠금 종류.
    var preNumbers =
        preRows.stream().map(IssueCycleRepository.CompleteCandidateRow::number).toList();
    issueRepository.lockActiveByNumbers(project.id(), preNumbers);
    // 4) 3)에서 잠근 번호로만 다시 읽어 그새 바뀐 이슈를 걸러낸다 — 1) 뒤에 새로 후보가 된 이슈는 잠그지 않았으니 넣지 않고, 상한도 잠근 이슈를
    // 밀어내지 못한다.
    var rows = findCandidates(project, cycle, preNumbers, COMPLETE_CANDIDATE_LIMIT);
    if (rows.isEmpty()) return 0;
    var ids = rows.stream().map(IssueCycleRepository.CompleteCandidateRow::issueId).toList();
    // 드물게 2)~3) 사이에 이슈가 다른 사이클에 새로 붙었을 수 있다 — 그 사이클도 지우기 전에 FOR SHARE 로 잠근다(잠금 순서상 이슈 뒤라 이
    // 경우만 교착 여지가 남지만, 데드락은 GlobalExceptionHandler 가 재시도 안내로 매핑한다 — WP-1604).
    var lateCycleIds =
        new ArrayList<>(issueCycleRepository.findLinkedOtherCycleIds(ids, cycle.id()));
    lateCycleIds.removeAll(lockedCycleIds);
    cycleRepository.findInProjectForShare(project.id(), lateCycleIds);
    // 5) 상태 조건으로 연결을 끊는다 — 잠근 사이클 목록이 아니라 상태로 걸러 놓친 연결이 남지 않게 한다.
    var unlinkedCycleIds = issueCycleRepository.removeOpenOtherCycles(ids, cycle.id());
    // 이슈가 빠진 사이클마다 사이클 변경 알림 — 진행률·이슈 수를 다시 받게 한다
    for (long unlinked : unlinkedCycleIds) {
      projectChangeNotifier.changed(
          ProjectChangeNotifier.RESOURCE_CYCLE,
          ResourceChangedEvent.OP_UPDATED,
          project,
          unlinked,
          callerId);
    }
    for (var r : rows) {
      issueCycleRepository.add(r.issueId(), cycle.id());
      changeNotifier.updatedWithoutTouch(project, r.number(), r.issueId(), callerId);
    }
    return rows.size();
  }

  /** 완료 후보 조회 — 사이클 기간·프로젝트는 고정이고 번호 제한·상한만 다르다. */
  private List<IssueCycleRepository.CompleteCandidateRow> findCandidates(
      ProjectRow project, CycleRow cycle, Collection<Integer> onlyNumbers, int limit) {
    return issueCycleRepository.findCompleteCandidates(
        project.id(), cycle.id(), cycle.startDate(), cycle.endDate(), onlyNumbers, limit);
  }

  /** 이동 결과 — 이동 후 사이클 집합 + 실제로 from 을 끊었는지·to 를 붙였는지(되돌리기용 차분). */
  public record MoveResult(List<CycleSummary> cycles, boolean removedFrom, boolean addedTo) {}

  /** 프로젝트 전 사이클 진행 집계 — 멤버 가드. */
  @Transactional(readOnly = true)
  public List<CycleProgress> progress(Long callerId, String projectKey) {
    // 읽기 진입점 — 보기 전용(VIEWER) 멤버도 본다(WP-3065).
    var project = accessGuard.assertProjectReader(projectKey, callerId);
    return issueCycleRepository.progressByProject(project.id());
  }
}
