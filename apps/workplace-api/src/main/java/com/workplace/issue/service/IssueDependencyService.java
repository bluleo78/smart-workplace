package com.workplace.issue.service;

import com.workplace.issue.domain.IssueDependencyGraph;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.exception.DependencyCycleException;
import com.workplace.issue.exception.InvalidDependencyException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.exception.IssueRelationException;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.repository.IssueDependencyRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.Locale;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 의존성 라이프사이클 — 가드(멤버/상대 읽기 권한/자기 자신/없는 이슈) + DFS 사이클 검출 + history 기록. (Phase 4b)
 *
 * <p>(issue_id=A, blocks_issue_id=B) row 는 "A 가 B 를 차단" 을 의미. direction 인자로 호출자 관점의 방향을 받아 저장 시점에 두
 * 이슈를 from/to 로 정규화한다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueDependencyService {

  private final IssueDependencyRepository depRepository;
  private final IssueRepository issueRepository;
  private final ProjectAccessGuard accessGuard;
  private final ProjectRepository projectRepository;
  private final IssueHistoryRecorder historyRecorder;
  private final IssueChangeNotifier changeNotifier;

  /**
   * 의존성 추가. direction="blocks" → (this, other), direction="blockedBy" → (other, this). 상대 프로젝트 키가
   * 비었거나 이 프로젝트 키면 같은 프로젝트, 아니면 다른 프로젝트 이슈(WP-2508 — 이 프로젝트 멤버 + 상대 프로젝트 읽기 권한, 개인 프로젝트가 끼면 거절).
   * 중복은 멱등(no-op + history 미기록), 사이클은 409. history 는 양쪽 이슈에 남긴다 — 상대 이슈에는 반대 방향으로(WP-1125).
   */
  public void add(
      Long callerId,
      String projectKey,
      int number,
      String otherProjectKey,
      int otherNumber,
      String direction) {
    var project = accessGuard.assertMember(projectKey, callerId);
    requireDirection(direction);
    var thisRow =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    Other other = resolveOtherForAdd(project, thisRow, otherProjectKey, otherNumber, callerId);
    var otherRow = other.issue();

    // 관계는 늘 (막는 쪽 → 막히는 쪽) 으로 저장한다.
    boolean blockedBy = "blockedBy".equals(direction);
    Long fromId = blockedBy ? otherRow.id() : thisRow.id();
    Long toId = blockedBy ? thisRow.id() : otherRow.id();

    // 순환 검사와 저장 사이에 다른 추가가 끼지 않게 테넌트 단위로 잠근다(WP-758, WP-2508 — 의존성이
    // 프로젝트를 넘는다). 나중 요청은 앞 요청이 커밋한 관계까지 보고 판정한다.
    depRepository.lockTenantDependencies();
    if (depRepository.exists(fromId, toId)) {
      // 멱등 — history 미기록.
      return;
    }
    if (wouldCycle(fromId, toId)) {
      throw new DependencyCycleException();
    }
    depRepository.add(fromId, toId, callerId);
    recordBoth(
        historyRecorder::recordDependencyAdded, callerId, project, thisRow, other, blockedBy);
    notifyBoth(project, thisRow, other, callerId);
  }

  /** 상대 이슈와 그 프로젝트 — 이력(상대 프로젝트 키)·알림(각 이슈의 프로젝트)에 둘 다 필요하다. */
  private record Other(ProjectRow project, IssueRow issue) {}

  /** 같은 프로젝트의 없는 이슈 번호 문구 — 추가·삭제 모두 옛 문구 그대로 쓴다. */
  private static final String NO_SUCH_ISSUE_IN_PROJECT = "이 프로젝트에 없는 이슈 번호입니다";

  /** 상대 프로젝트 키가 비었거나 이 프로젝트 키(대소문자 무시)면 같은 프로젝트다. */
  private static boolean isSameProject(ProjectRow project, String otherProjectKey) {
    String key = normalizeKey(otherProjectKey);
    return key.isEmpty() || key.equals(project.key());
  }

  private static String normalizeKey(String otherProjectKey) {
    return otherProjectKey == null ? "" : otherProjectKey.trim().toUpperCase(Locale.ROOT);
  }

  /** 둘 중 한쪽이라도 개인 프로젝트인가 — 개인 프로젝트는 다른 프로젝트와 차단을 걸 수 없다. */
  private static boolean involvesPersonalProject(ProjectRow project, Other other) {
    return project.isPersonal() || other.project().isPersonal();
  }

  /**
   * 상대 이슈 조회 — 같은 프로젝트면 이 프로젝트에서, 아니면 호출자가 읽을 수 있는 다른 프로젝트에서 번호로 찾는다. 없는 프로젝트·읽을 수 없는 프로젝트·없는 번호는
   * 모두 빈 Optional 이라 존재가 드러나지 않는다(WP-2508). 추가·삭제가 공유하고, 빈 경우·개인 프로젝트 처리는 각 호출자가 정한다.
   */
  private Optional<Other> findOther(
      ProjectRow project, boolean same, String otherProjectKey, int otherNumber, Long callerId) {
    if (same) {
      return issueRepository
          .findByProjectAndNumber(project.id(), otherNumber)
          .map(row -> new Other(project, row));
    }
    return projectRepository
        .findByKey(normalizeKey(otherProjectKey))
        .filter(p -> accessGuard.canRead(p, callerId))
        .flatMap(
            p ->
                issueRepository
                    .findByProjectAndNumber(p.id(), otherNumber)
                    .map(row -> new Other(p, row)));
  }

  /**
   * 추가용 상대 이슈 확정 — 자기 자신 검사, 없는 이슈 거절(같은 프로젝트는 옛 문구, 다른 프로젝트는 존재를 숨기는 공통 문구), 읽기 확인 뒤 개인 프로젝트 거절
   * 순이다. 개인 프로젝트 검사는 읽기 확인 뒤에 해 남의 개인 프로젝트 이슈가 있는지 드러내지 않는다(관계와 같은 규칙).
   */
  private Other resolveOtherForAdd(
      ProjectRow project,
      IssueRow thisRow,
      String otherProjectKey,
      int otherNumber,
      Long callerId) {
    boolean same = isSameProject(project, otherProjectKey);
    if (same && otherNumber == thisRow.number()) {
      throw new InvalidDependencyException("자기 자신과는 연결할 수 없습니다");
    }
    Other other =
        findOther(project, same, otherProjectKey, otherNumber, callerId)
            .orElseThrow(
                () ->
                    new InvalidDependencyException(
                        same ? NO_SUCH_ISSUE_IN_PROJECT : "상대 이슈를 찾을 수 없습니다"));
    if (!same && involvesPersonalProject(project, other)) {
      throw IssueRelationException.crossProjectNotAllowed();
    }
    return other;
  }

  /** 이력 한 줄 기록 — recordDependencyAdded·recordDependencyRemoved 를 같은 모양으로 받는다. */
  @FunctionalInterface
  private interface DependencyHistory {
    void record(
        Long callerId,
        Long issueId,
        String otherProjectKey,
        int otherNumber,
        String otherTitle,
        String direction);
  }

  /**
   * 양쪽 이슈 이력에 남긴다(WP-1125) — 전에는 호출 이슈에만 남아 상대 이슈 활동에서 보이지 않았다. 상대 이슈에는 반대 방향으로 적는다(내가 막으면 상대는
   * 막힌다). 관계의 recordBoth 와 같은 규칙. 각 이슈 이력에는 상대 프로젝트 키를 싣는다(WP-2508).
   */
  private static void recordBoth(
      DependencyHistory history,
      Long callerId,
      ProjectRow project,
      IssueRow thisRow,
      Other other,
      boolean blockedBy) {
    var otherRow = other.issue();
    history.record(
        callerId,
        thisRow.id(),
        other.project().key(),
        otherRow.number(),
        otherRow.title(),
        blockedBy ? "blockedBy" : "blocks");
    history.record(
        callerId,
        otherRow.id(),
        project.key(),
        thisRow.number(),
        thisRow.title(),
        blockedBy ? "blocks" : "blockedBy");
  }

  /**
   * 의존성 제거. direction 에 따라 동일 정규화. 0건 삭제(이미 없음) 면 history 미기록 — 기록하면 양쪽 이슈에(add 와 같다). 컨트롤러는 항상 204
   * 응답. 다른 프로젝트 상대가 없거나 읽을 수 없으면 아무 일도 하지 않는다(WP-2508 — 관계 삭제와 같게, 존재를 드러내지 않는다).
   */
  public void remove(
      Long callerId,
      String projectKey,
      int number,
      String otherProjectKey,
      int otherNumber,
      String direction) {
    var project = accessGuard.assertMember(projectKey, callerId);
    requireDirection(direction);
    var thisRow =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    boolean same = isSameProject(project, otherProjectKey);
    var found = findOther(project, same, otherProjectKey, otherNumber, callerId);
    if (found.isEmpty()) {
      // 같은 프로젝트의 없는 번호는 옛 문구로 던지고, 다른 프로젝트는 존재를 드러내지 않게 아무 일도 하지 않는다.
      if (same) throw new InvalidDependencyException(NO_SUCH_ISSUE_IN_PROJECT);
      return;
    }
    Other other = found.get();
    // 개인 프로젝트가 낀 다른 프로젝트 차단은 삭제에서도 무동작(추가는 거절했으니 있을 수 없는 관계).
    if (!same && involvesPersonalProject(project, other)) {
      return;
    }
    var otherRow = other.issue();

    // 관계는 늘 (막는 쪽 → 막히는 쪽) 으로 저장한다.
    boolean blockedBy = "blockedBy".equals(direction);
    Long fromId = blockedBy ? otherRow.id() : thisRow.id();
    Long toId = blockedBy ? thisRow.id() : otherRow.id();

    int removed = depRepository.remove(fromId, toId);
    if (removed > 0) {
      recordBoth(
          historyRecorder::recordDependencyRemoved, callerId, project, thisRow, other, blockedBy);
      notifyBoth(project, thisRow, other, callerId);
    }
  }

  /**
   * direction 값 검사(WP-586) — blocks·blockedBy 만 받는다. 전에는 blockedBy 가 아니면 모두 blocks 로 보아 「blockedby」
   * 같은 오타가 반대 방향 관계로 저장·삭제되고 이력에 알 수 없는 값이 남았다(MCP·AI 도구도 같은 API). 멤버 검사 뒤에 둬 비멤버에게 다른 응답을 주지 않는다.
   */
  private static void requireDirection(String direction) {
    if (!"blocks".equals(direction) && !"blockedBy".equals(direction)) {
      throw new InvalidDependencyException("의존성 방향은 blocks 또는 blockedBy 만 쓸 수 있습니다");
    }
  }

  /**
   * 의존성은 양쪽 이슈 상세(차단/피차단)가 모두 바뀌므로 두 이슈 각각 알린다. 의존성 추가·제거는 정리성 쓰기라 어느 쪽 AI 작업도 시작·재개하지 않는다 (WP-425
   * — 전에는 호출자가 쓴 이슈만 터치했다).
   */
  private void notifyBoth(ProjectRow project, IssueRow thisRow, Other other, Long callerId) {
    changeNotifier.updatedWithoutTouch(project, thisRow.number(), thisRow.id(), callerId);
    // 상대 이슈는 그 이슈의 프로젝트로 알린다(WP-2508) — 다른 프로젝트 화면도 갱신돼야 한다.
    changeNotifier.updatedWithoutTouch(
        other.project(), other.issue().number(), other.issue().id(), callerId);
  }

  /**
   * (from, to) 추가 시 to → ... → from 경로가 존재하면 cycle. iterative DFS 로 방문 노드를 추적하여 무한 루프 방지. 기존 그래프는
   * 사이클 없음을 가정.
   */
  private boolean wouldCycle(Long fromId, Long toId) {
    return IssueDependencyGraph.reaches(toId, fromId, depRepository::findBlocksOf);
  }
}
