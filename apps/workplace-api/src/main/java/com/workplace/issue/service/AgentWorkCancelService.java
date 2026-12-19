package com.workplace.issue.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.AgentWorkView;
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
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 끊긴 AI 작업 기록 정리(WP-2690) — 무소식(WORKING)·지난 예정(SCHEDULED)인 진행 행을 사람이 취소(CANCELED)로 닫는다. AI 가 죽거나
 * 일정이 밀려 영영 보고하지 않는 행이 이슈 상세·AI 위임 작업에 계속 남는 것을 사람이 치울 수 있게 한다. 행만 닫는다 — 이슈 상태·워크플로우 실행은 그대로다.
 *
 * <p>권한 규칙은 {@link #canCancelWork} 한 곳이 판정하고(상세 응답 플래그는 그 안의 {@link #viewerCanCancel}), 작업자 본인만 행마다
 * 달라 canCancelWork 가 더한다. 목록 행 플래그는 {@link #flagCancelable} 이 일괄로 채운다.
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
  private final ProjectRepository projectRepository;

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
    // 닫힌 이슈의 작업은 이미 닫혔다 — 진행 행이 없는 것과 같이 404. 권한 판정보다 먼저 봐 403 이 아닌 404 로 답한다.
    if (IssueStatuses.isClosed(issue.status())) throw new AgentWorkNotActiveException();
    // 권한 판정은 canCancelWork 한 곳이다 — 목록 행 플래그(flagCancelable)도 같은 규칙을 쓴다. AI 구성원 여부는 남의 행일 때만 읽는다.
    boolean allowed =
        canCancelWork(
            project,
            issue,
            assigneeRepository.findUserIdsByIssue(issue.id()),
            callerId,
            workerId,
            callerId != workerId && isAgent(callerId),
            () -> accessGuard.viewerRole(project, callerId));
    if (!allowed) throw new ProjectAccessDeniedException(DENIED);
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
   * 호출자가 이 작업자의 행을 정리할 수 있는지(WP-2834) — 자기 행(작업자 본인)은 누구든 되고, 남의 행은 {@link #viewerCanCancel} 권한자 중
   * 사람만 된다. AI 구성원은 담당자여도 남의 기록을 정리하지 못한다(남의 끊긴 기록 정리는 사람 판단으로 둔다). 닫힌 이슈(완료·취소)는 아무도 못 한다 — 정리 API
   * 가 404 로 거절하므로 목록에 단추를 보이지 않는다. 정리 요청({@link #cancel})과 목록 행 플래그({@link #flagCancelable})가 이 한
   * 규칙을 쓴다.
   *
   * @param callerIsAgent 호출자가 AI 구성원인지 — 자기 행이면 쓰지 않는다
   * @param project 이슈의 프로젝트 — 보기 전용(VIEWER) 막힘 판정(OPEN 은 막지 않는다)에 쓴다
   * @param role 호출자의 프로젝트 역할 공급자 — OPEN 프로젝트에서 담당자·보고자로 이미 통과하면 부르지 않는다
   */
  boolean canCancelWork(
      ProjectRow project,
      IssueRow issue,
      Collection<Long> assigneeIds,
      long callerId,
      long workerId,
      boolean callerIsAgent,
      Supplier<String> role) {
    // 자기 행은 viewerCanCancel 을 거치지 않으므로 닫힌 이슈를 여기서 거른다(남의 행은 viewerCanCancel 이 거른다).
    if (callerId == workerId) return !IssueStatuses.isClosed(issue.status());
    return !callerIsAgent && viewerCanCancel(project, issue, assigneeIds, callerId, role);
  }

  /**
   * 조회자가 이 이슈의 끊긴 AI 작업을 정리할 수 있는지 — 열린 이슈이고 보기 전용(VIEWER, OPEN 밖) 멤버가 아니며 이슈 담당자 ∨ 보고자 ∨ 프로젝트
   * OWNER·회사 ADMIN. 상세 응답 플래그(viewerCanCancelAgentWork)와 {@link #canCancelWork} 가 이 규칙을 쓴다. 작업자 본인은
   * 행마다 달라 여기에 넣지 않는다. 역할(회사 ADMIN 조회 + 멤버십 조회가 비싸다)은 공급자로 받아 한 번만 읽는다 — OPEN 프로젝트에서는 담당자·보고자가 아닐
   * 때만 읽는다.
   */
  public boolean viewerCanCancel(
      ProjectRow project,
      IssueRow issue,
      Collection<Long> assigneeIds,
      long callerId,
      Supplier<String> role) {
    // 닫힌 이슈는 정리 API 가 404 로 거절한다 — 상세 플래그도 같은 규칙으로 false.
    if (IssueStatuses.isClosed(issue.status())) return false;
    // 역할은 아래에서 다시 볼 수 있어 한 번만 읽는다.
    Supplier<String> once = new Memo<>(role);
    // 보기 전용(VIEWER) 멤버는 담당자·보고자여도 정리하지 못한다(WP-3065 리뷰) — 데이터를 바꾸는 쓰기라서다. 접수함(OPEN)은 VIEWER 를 막지
    // 않으므로 역할을 읽지 않는다.
    if (!"OPEN".equals(project.type())
        && ProjectAccessGuard.isViewerBlockedAs(project, once.get())) {
      return false;
    }
    if (assigneeIds.contains(callerId)) return true;
    if (issue.reporterId() != null && issue.reporterId() == callerId) return true;
    String r = once.get();
    return "OWNER".equals(r) || "ADMIN".equals(r);
  }

  /**
   * 목록 행의 AI 작업마다 조회자가 「작업 기록 정리」를 할 수 있는지 싣는다(WP-2834). 정리할 행({@link AgentWorkView#cleanable} —
   * 무소식·지난 예정)만 판정하고 나머지는 false 로 둔다 — 단추가 없는 대부분의 행에 권한 조회를 더하지 않으려는 것이다. 정리할 행이 없거나 조회자를
   * 모르면(null) 입력 맵을 그대로 돌려준다(복사 없음). 프로젝트 행·조회자의 프로젝트 역할(없는 프로젝트·비멤버 결과도)·호출자 AI 여부는 목록 전체에서
   * 프로젝트당·한 번씩만 읽는다(역할 조회는 회사 ADMIN·멤버십 쿼리라 행마다 부르면 최대 100행 × 2쿼리).
   *
   * @param assigneesByIssue 이슈별 담당자 — 목록이 이미 읽은 것
   * @param viewsByIssue 이슈별 AI 작업 뷰
   * @return 정리 가능 여부를 채운 이슈별 뷰(정리할 행이 있는 이슈만 새 목록)
   */
  public Map<Long, List<AgentWorkView>> flagCancelable(
      Long viewerId,
      List<IssueRow> rows,
      Map<Long, List<UserSummary>> assigneesByIssue,
      Map<Long, List<AgentWorkView>> viewsByIssue) {
    if (viewerId == null) return viewsByIssue;
    boolean any =
        viewsByIssue.values().stream()
            .anyMatch(ws -> ws.stream().anyMatch(AgentWorkView::cleanable));
    if (!any) return viewsByIssue;
    // 없는 프로젝트도 Optional.empty 로 저장해 행마다 다시 읽지 않는다.
    Map<Long, Optional<ProjectRow>> projects = new HashMap<>();
    // 프로젝트별 조회자 역할 — 이슈와 무관하니 한 번만 읽는다(비멤버 null 도 Optional.empty 로 저장).
    Map<Long, Optional<String>> roles = new HashMap<>();
    // 호출자 AI 여부 — 남의 행을 판정할 때 처음 한 번만 읽는다.
    Memo<Boolean> callerIsAgent = new Memo<>(() -> isAgent(viewerId));
    Map<Long, List<AgentWorkView>> out = new HashMap<>(viewsByIssue);
    for (IssueRow row : rows) {
      List<AgentWorkView> works = viewsByIssue.get(row.id());
      if (works == null || works.stream().noneMatch(AgentWorkView::cleanable)) continue;
      ProjectRow project =
          projects
              .computeIfAbsent(row.projectId(), id -> projectRepository.findById(id))
              .orElse(null);
      if (project == null) continue;
      // 담당자·보고자로 이미 통과하는 행은 역할을 읽지 않는다(공급자는 필요할 때만 불린다).
      Supplier<String> role =
          () ->
              roles
                  .computeIfAbsent(
                      row.projectId(),
                      id -> Optional.ofNullable(accessGuard.viewerRole(project, viewerId)))
                  .orElse(null);
      List<Long> assigneeIds =
          assigneesByIssue.getOrDefault(row.id(), List.of()).stream().map(UserSummary::id).toList();
      out.put(
          row.id(),
          works.stream()
              .map(
                  w ->
                      w.cleanable()
                          ? w.withViewerCanCancel(
                              canCancelWork(
                                  project,
                                  row,
                                  assigneeIds,
                                  viewerId,
                                  w.worker().id(),
                                  // Long 참조 비교(!=)는 캐시 밖(128 이상) id 에서 같은 사람도 다르다고 본다 — 값으로 비교한다.
                                  !viewerId.equals(w.worker().id()) && callerIsAgent.get(),
                                  role))
                          : w)
              .toList());
    }
    return out;
  }

  /** 처음 부를 때 한 번만 계산해 두는 공급자 — 조회자 AI 여부·역할처럼 비싼 값을 한 번만 읽으려는 것이다. */
  private static final class Memo<T> implements Supplier<T> {
    private final Supplier<T> source;
    private T value;
    private boolean done;

    Memo(Supplier<T> source) {
      this.source = source;
    }

    @Override
    public T get() {
      if (!done) {
        value = source.get();
        done = true;
      }
      return value;
    }
  }
}
