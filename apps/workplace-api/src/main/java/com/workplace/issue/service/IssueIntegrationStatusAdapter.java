package com.workplace.issue.service;

import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.IssueHistoryEventType;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.project.repository.ProjectRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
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
  private final IssueChangeNotifier changeNotifier;
  private final ApplicationEventPublisher publisher;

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
    historyRepository.insert(
        issueId,
        null,
        actorLabel,
        IssueHistoryEventType.STATUS_CHANGED.name(),
        issue.statusName(),
        inProgress.name(),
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
}
