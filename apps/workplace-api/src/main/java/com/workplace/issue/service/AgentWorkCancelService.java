package com.workplace.issue.service;

import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.AgentWorkNotActiveException;
import com.workplace.issue.exception.AgentWorkNotUnresponsiveException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import java.util.Collection;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 끊긴 AI 작업 기록 정리(WP-2690) — 무소식(WORKING)·지난 예정(SCHEDULED)인 진행 행을 사람이 취소(CANCELED)로 닫는다. AI 가 죽거나
 * 일정이 밀려 영영 보고하지 않는 행이 이슈 상세·AI 위임 작업에 계속 남는 것을 사람이 치울 수 있게 한다. 행만 닫는다 — 이슈 상태·워크플로우 실행은 그대로다.
 *
 * <p>권한 규칙은 {@link #viewerCanCancel} 한 곳이 판정하고(상세 응답 플래그도 이것), 작업자 본인만 행마다 달라 {@link #cancel} 이
 * 더한다.
 */
@Service
@RequiredArgsConstructor
public class AgentWorkCancelService {

  /** 권한 거절 문구 — 웹이 그대로 보여 준다. */
  static final String DENIED = "작업 기록을 정리할 권한이 없습니다";

  private final ProjectAccessGuard accessGuard;
  private final IssueRepository issueRepository;
  private final AgentWorkRepository repository;
  private final AgentWorkService agentWorkService;
  private final IssueHistoryRecorder historyRecorder;
  private final UserRepository userRepository;
  private final IssueAssigneeRepository assigneeRepository;

  /**
   * 정리를 실행한다. 한 트랜잭션에서 이슈 행을 잠가 같은 요청의 동시 실행·닫기·AI 보고와 줄을 세우고, 닫는 문장 자체가 무소식·지난 예정을 다시 판정해 그새 새 보고가
   * 온 행은 닫지 않는다(409). 이력은 실제로 닫았을 때만 한 줄 남긴다.
   *
   * @throws ProjectAccessDeniedException 권한 없음(403)
   * @throws AgentWorkNotActiveException 진행 중 행이 없거나 닫힌 이슈(404)
   * @throws AgentWorkNotUnresponsiveException 무소식·지난 예정이 아님(409)
   */
  @Transactional
  public void cancel(long callerId, String projectKey, int number, long workerId) {
    // 읽을 수 없는 프로젝트는 여기서 이미 404 다(존재 여부를 드러내지 않는다).
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    // 이슈 행을 잠가 읽는다 — 보고(AgentWorkReportService)·완료와 같은 잠금 순서(이슈 행 먼저)라 서로 줄을 선다.
    IssueRow issue =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    // 자기 행(작업자 본인)은 누구든 정리한다. 남의 행은 viewerCanCancel 권한자 중 사람만 — AI 구성원은 담당자여도 남의 기록을 정리하지 못한다
    // (남의 끊긴 기록 정리는 사람 판단으로 둔다). 이 AI 제외는 요청 경로에서만 건다 — 상세 플래그는 사람 화면용이다.
    if (callerId != workerId) {
      boolean allowed =
          viewerCanCancel(
              project, issue, assigneeRepository.findUserIdsByIssue(issue.id()), callerId);
      if (!allowed || isAgent(callerId)) throw new ProjectAccessDeniedException(DENIED);
    }
    // 닫힌 이슈의 작업은 이미 닫혔다 — 진행 행이 없는 것과 같이 404.
    if (IssueStatuses.CLOSED.contains(issue.status())) throw new AgentWorkNotActiveException();
    var active =
        repository.findActive(issue.id(), workerId).orElseThrow(AgentWorkNotActiveException::new);
    if (!agentWorkService.cancelUnresponsive(issue, workerId, callerId)) {
      throw new AgentWorkNotUnresponsiveException();
    }
    // 작업자 요약은 이력에 당시 값으로 남긴다. 사용자 행이 없으면(삭제된 작업자) 이름 없이 남긴다.
    var worker = userRepository.findById(workerId).orElse(null);
    historyRecorder.recordAgentWorkCanceled(
        callerId,
        issue.id(),
        worker == null ? null : worker.username(),
        worker == null ? null : worker.name(),
        active.state());
  }

  /** 호출자가 AI 구성원인지 — 사용자 행을 못 찾으면 사람으로 본다(권한 판정은 위에서 이미 통과). */
  private boolean isAgent(long userId) {
    return userRepository.findById(userId).map(u -> UserKind.isAgent(u.kind())).orElse(false);
  }

  /**
   * 조회자가 이 이슈의 끊긴 AI 작업을 정리할 수 있는지 — 이슈 담당자 ∨ 보고자 ∨ 프로젝트 OWNER·회사 ADMIN. 상세 응답 플래그
   * (viewerCanCancelAgentWork)와 {@link #cancel} 이 같은 규칙을 쓴다. 작업자 본인은 행마다 달라 여기에 넣지 않는다({@link
   * #cancel} 이 더한다).
   */
  public boolean viewerCanCancel(
      ProjectRow project, IssueRow issue, Collection<Long> assigneeIds, long callerId) {
    if (assigneeIds.contains(callerId)) return true;
    if (issue.reporterId() != null && issue.reporterId() == callerId) return true;
    String role = accessGuard.viewerRole(project, callerId);
    return "OWNER".equals(role) || "ADMIN".equals(role);
  }
}
