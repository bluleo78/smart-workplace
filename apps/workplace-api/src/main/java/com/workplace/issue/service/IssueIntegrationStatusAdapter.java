package com.workplace.issue.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 연동의 이슈 상태 쓰기({@link IssueIntegrationStatusPort}) 구현(WP-2367). 할 일 이슈를 진행 중으로 옮기고 행위자 라벨이 든
 * STATUS_CHANGED 이력을 남기며, 사람이 바꾼 것과 같게 상태 변경 이벤트(알림·AI 요약)와 화면 갱신 이벤트를 낸다.
 *
 * <p>호출 트랜잭션에 합류한다(없으면 새로 연다). 이벤트는 커밋 뒤에 리스너로 나간다. 이벤트에 행위자 라벨을 실어, 워크플로우 트리거·ai-agent 리스너는 연동
 * 변경으로 새 실행을 시작하지 않는다.
 */
@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class IssueIntegrationStatusAdapter implements IssueIntegrationStatusPort {

  private final IssueRepository issueRepository;
  private final ProjectStatusRepository statusRepository;
  private final IssueHistoryRepository historyRepository;
  private final IssueAssigneeRepository assigneeRepository;
  private final ProjectRepository projectRepository;
  private final UserRepository userRepository;
  private final IssueChangeNotifier changeNotifier;
  private final ApplicationEventPublisher publisher;
  private final AgentWorkService agentWorkService;
  private final WorkflowAgentWorkBridge workflowBridge;

  /**
   * 이슈가 할 일이면 진행 중으로 옮긴다. UPDATE 가 {@code status='TODO'} 조건부라 읽은 뒤 사람이 먼저 바꾼 이슈를 덮어쓰지 않고 그때는
   * 이력·이벤트도 없다. 진행 중 범주 상태가 없으면 경고만 남기고 건너뛴다 — 연결 저장·동기화 전체를 실패시키지 않는다. 프로젝트 행이 없으면 아무것도 쓰지 않고
   * false 를 돌려준다 — 상태만 바뀌고 알림·화면 갱신이 없는 「조용한 변경」을 남기지 않으려고 쓰기 전에 읽는다.
   */
  @Override
  public boolean startIfTodo(long projectId, long issueId, String actorLabel, Instant at) {
    var issue = issueRepository.findById(issueId).orElse(null);
    if (issue == null || !IssueStatuses.TODO.equals(issue.status())) return false;
    var project = projectRepository.findById(projectId).orElse(null);
    if (project == null) {
      log.warn("연동 상태 변경 건너뜀 — 프로젝트 행이 없음: projectId={}", projectId);
      return false;
    }
    var inProgress =
        statusRepository.findDefault(projectId, IssueStatuses.IN_PROGRESS).orElse(null);
    if (inProgress == null) {
      log.warn("상태 자동 변경 건너뜀 — 진행 중 범주 상태가 없음: projectId={}", projectId);
      return false;
    }
    if (!issueRepository.startIfTodo(issueId, inProgress.id())) return false; // 그 사이 사람이 바꿈
    historyRepository.insertStatusChanged(
        issueId,
        null,
        actorLabel,
        issue.statusName(),
        inProgress.name(),
        inProgress.id(),
        OffsetDateTime.ofInstant(at, ZoneOffset.UTC));

    // 상태 변경 이벤트 — 행위자(사람)는 없고 라벨만 싣는다. 알림 수신자·AI 요약이 이 이벤트로 돈다.
    publisher.publishEvent(
        new IssueStatusChangedEvent(
            issueId,
            project.key(),
            IssueKeys.format(project.key(), issue.number()),
            issue.title(),
            null,
            assigneeRepository.findByIssue(issueId),
            // 이전 범주 — 위에서 TODO 로 확인한 값(조건부 UPDATE 가 TODO 일 때만 성공하므로 그대로다).
            issue.status(),
            IssueStatuses.IN_PROGRESS,
            issue.statusName(),
            inProgress.name(),
            at,
            actorLabel));
    // 화면 갱신 — AI 작업 터치 없는 갱신 알림.
    changeNotifier.updatedWithoutTouch(project, issue.number(), issueId, null);
    return true;
  }

  /**
   * 열린 이슈를 프로젝트 기본 완료 상태로 닫는다(WP-2394). 조건부 UPDATE(열림 범주 AND 읽은 status_id)라 동시 변경은 덮어쓰지 않고 empty.
   * 완료 범주 상태가 없거나 프로젝트 행이 없어도 아무것도 쓰지 않는다. 이력·이벤트·화면 갱신은 {@link #startIfTodo} 와 같은 모양이다.
   */
  @Override
  public Optional<Closed> closeIfOpen(long projectId, long issueId, String actorLabel, Instant at) {
    return close(projectId, issueId, IssueStatuses.DONE, null, actorLabel, at);
  }

  /**
   * 사람이 확정해 닫는다(WP-2395). {@link #closeIfOpen} 과 같은 닫기 경로를 쓰되 이력·이벤트 행위자를 사람(라벨 없음)으로 남긴다. 취소로 닫으면
   * 프로젝트 기본 취소 상태로 옮긴다 — 「취소된 듯」 확정이 완료로 집계되지 않게(리뷰 후속).
   */
  @Override
  public CloseResult closeIfOpenByUser(
      long projectId, long issueId, CloseAs closeAs, long actorUserId, Instant at) {
    String category = closeAs == CloseAs.CANCELED ? IssueStatuses.CANCELED : IssueStatuses.DONE;
    if (close(projectId, issueId, category, actorUserId, null, at).isPresent()) {
      return CloseResult.CLOSED;
    }
    // 못 닫은 이유를 가른다 — 그 범주 기본 상태가 없으면 설정 문제, 있으면 그 사이 바뀐 경합
    return statusRepository.findDefault(projectId, category).isEmpty()
        ? CloseResult.NO_TARGET_STATUS
        : CloseResult.CHANGED;
  }

  /**
   * 다음 일정 회차가 이전 실행을 취소하고 시작할 때의 닫기(WP-3364). 행위자 사람 없이 라벨만 남기고 프로젝트 기본 취소 상태로 옮긴 뒤, 사람이 취소하는
   * 경로({@code IssueService.applyUpdate})와 같은 순서로 AI 작업과 워크플로우 실행을 거둔다. 이미 닫힌 이슈면 상태·이력은 두고 뒤 둘만 한다.
   * 포트에는 없다 — 연동이 아니라 이슈 모듈 안(일정 서비스)만 쓴다.
   *
   * <p>부르는 쪽이 이슈 행을 잠근 트랜잭션 안에서 부른다.
   *
   * @throws IllegalStateException 열린 이슈를 닫지 못함(취소 상태 없음 등) — 호출 트랜잭션(회차)을 되돌린다
   */
  public void cancelBySystem(long projectId, long issueId, String actorLabel, Instant at) {
    boolean closed =
        close(projectId, issueId, IssueStatuses.CANCELED, null, actorLabel, at).isPresent();
    if (!closed
        && issueRepository
            .findById(issueId)
            .filter(i -> !IssueStatuses.isClosed(i.status()))
            .isPresent()) {
      throw new IllegalStateException("이전 이슈를 취소하지 못했습니다: issueId=" + issueId);
    }
    agentWorkService.cancelAllForIssues(List.of(issueId));
    workflowBridge.onIssuesClosed(List.of(issueId));
  }

  /**
   * 닫기 공통부 — 행위자는 사람(actorUserId) 또는 라벨 중 하나. 조건부 UPDATE(열림 범주 AND 읽은 status_id)라 동시 변경은 덮어쓰지 않고
   * empty.
   *
   * @param category 옮겨 갈 닫힘 범주(DONE·CANCELED) — 그 범주의 프로젝트 기본 상태로 닫는다
   */
  private Optional<Closed> close(
      long projectId,
      long issueId,
      String category,
      Long actorUserId,
      String actorLabel,
      Instant at) {
    var issue = issueRepository.findById(issueId).orElse(null);
    // statusId 가 비었으면(상태 미지정 이슈) 조건부 UPDATE 의 기준이 없어 닫지 않는다
    if (issue == null || issue.statusId() == null || IssueStatuses.isClosed(issue.status())) {
      return Optional.empty();
    }
    var project = projectRepository.findById(projectId).orElse(null);
    if (project == null) {
      log.warn("연동 상태 변경 건너뜀 — 프로젝트 행이 없음: projectId={}", projectId);
      return Optional.empty();
    }
    var target = statusRepository.findDefault(projectId, category).orElse(null);
    if (target == null) {
      log.warn("이슈 닫기 건너뜀 — {} 범주 상태가 없음: projectId={}", category, projectId);
      return Optional.empty();
    }
    var closedAt = OffsetDateTime.ofInstant(at, ZoneOffset.UTC);
    if (!issueRepository.closeIfOpen(issueId, issue.statusId(), category, target.id(), closedAt)) {
      return Optional.empty(); // 그 사이 바뀜
    }
    historyRepository.insertStatusChanged(
        issueId, actorUserId, actorLabel, issue.statusName(), target.name(), target.id(), closedAt);
    // 행위자가 사람이면 이벤트에 요약을 싣고, 라벨 행위자면 null
    UserSummary actor =
        actorUserId == null
            ? null
            : userRepository
                .findById(actorUserId)
                .map(u -> new UserSummary(u.id(), u.username(), u.name(), u.kind()))
                .orElse(null);
    publishStatusChanged(
        project, issue, actor, issue.status(), category, target.name(), at, actorLabel);
    changeNotifier.updatedWithoutTouch(project, issue.number(), issueId, actorUserId);
    return Optional.of(new Closed(issue.statusId(), target.id()));
  }

  /**
   * 자동 완료를 사람이 되돌린다(WP-2394). 이슈가 아직 닫은 상태(doneStatusId)이고 닫은 시각 뒤에 STATUS_CHANGED 이력이 없을 때만 이전 상태로
   * 연다 — 이전 상태가 프로젝트에서 사라졌으면 기본 할 일 상태로. 이력·이벤트는 사람 행위자로 남긴다.
   */
  @Override
  public boolean reopenIfUnchanged(
      long projectId,
      long issueId,
      long prevStatusId,
      long doneStatusId,
      Instant closedAt,
      long actorUserId,
      Instant at) {
    var issue = issueRepository.findById(issueId).orElse(null);
    if (issue == null || issue.statusId() == null || issue.statusId() != doneStatusId) return false;
    var project = projectRepository.findById(projectId).orElse(null);
    if (project == null) return false;
    if (historyRepository.existsStatusChangedAfter(
        issueId, OffsetDateTime.ofInstant(closedAt, ZoneOffset.UTC))) {
      return false; // 닫은 뒤 사람이 이미 상태를 바꿈
    }
    var prev =
        statusRepository
            .findById(prevStatusId)
            .filter(s -> s.projectId() == projectId)
            .or(() -> statusRepository.findDefault(projectId, IssueStatuses.TODO))
            .orElse(null);
    if (prev == null) return false;
    if (!issueRepository.reopenIfStatus(issueId, doneStatusId, prev.id(), prev.category())) {
      return false;
    }
    historyRepository.insertStatusChanged(
        issueId,
        actorUserId,
        null,
        issue.statusName(),
        prev.name(),
        prev.id(),
        OffsetDateTime.ofInstant(at, ZoneOffset.UTC));
    var actor =
        userRepository
            .findById(actorUserId)
            .map(u -> new UserSummary(u.id(), u.username(), u.name(), u.kind()))
            .orElse(null);
    publishStatusChanged(
        project, issue, actor, issue.status(), prev.category(), prev.name(), at, null);
    changeNotifier.updatedWithoutTouch(project, issue.number(), issueId, actorUserId);
    return true;
  }

  /** 상태 변경 이벤트 발행 공통부 — 이전 상태는 읽어 둔 이슈 값, 새 상태는 인자. */
  private void publishStatusChanged(
      ProjectRow project,
      IssueRow issue,
      UserSummary actor,
      String previousCategory,
      String newCategory,
      String newStatusName,
      Instant at,
      String actorLabel) {
    publisher.publishEvent(
        new IssueStatusChangedEvent(
            issue.id(),
            project.key(),
            IssueKeys.format(project.key(), issue.number()),
            issue.title(),
            actor,
            assigneeRepository.findByIssue(issue.id()),
            previousCategory,
            newCategory,
            issue.statusName(),
            newStatusName,
            at,
            actorLabel));
  }
}
