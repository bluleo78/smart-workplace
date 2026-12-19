package com.workplace.issue.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.CreateIssueWorklogRequest;
import com.workplace.issue.dto.IssueHistoryEventType;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueWorklogResponse;
import com.workplace.issue.dto.UpdateIssueWorklogRequest;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.exception.IssueWorklogNotFoundException;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueWorklogRepository;
import com.workplace.issue.repository.IssueWorklogRepository.WorklogRow;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.service.ProjectAccessGuard;
import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 작업 기록(WP-2306) — 누가 어느 날 몇 분 일했는지를 남기고 고치고 지운다. 쓴 시간은 기록 합이라 따로 저장하지 않는다.
 *
 * <p>권한: 보기 = 이슈를 읽을 수 있으면. 남기기 = 이슈 워크플로 편집과 같은 구성원(멤버/ADMIN, {@code assertMember}). 고치기 = 남긴
 * 사람만(지금도 구성원일 때). 지우기 = 남긴 사람(지금도 구성원일 때) 또는 프로젝트 관리자 — 댓글 삭제와 같은 {@code assertWithRole(…,
 * "OWNER")} 판정(OWNER 멤버, ADMIN 우회). 주소 이슈의 기록이 아니면 404.
 *
 * <p>남은 시간: 남길 때 remainingMinutes 를 주면 그 값으로 저장하고, 없으면 저장된 남은 값이 있을 때만 max(그 값 − 이번 분, 0) 으로
 * 줄인다(없으면 계산값 그대로). 고치기에서 주면 그 값으로 저장하고, 안 주면 저장된 남은 값을 분 차이만큼 되돌려 맞춘다(분이 그대로면 손대지 않음). 지우면 지운 분만큼
 * 더한다. 보정은 사람이 정한 값을 깎지 않는다 — 예상 상한은 예상 안쪽 값을 올릴 때만 적용한다. 이력은 이 이슈에 남기고 실시간 갱신은 {@code
 * updatedWithoutTouch}(정리성 쓰기 — 알림·AI 작업 터치 없음)로 보낸다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueWorklogService {

  private static final String EDIT_DENIED = "본인이 남긴 작업 기록만 고칠 수 있습니다";
  private static final String DELETE_DENIED = "본인이 남긴 작업 기록이나 프로젝트 관리자만 지울 수 있습니다";

  private final IssueWorklogRepository worklogRepository;
  private final IssueRepository issueRepository;
  private final ProjectAccessGuard accessGuard;
  private final IssueHistoryRecorder historyRecorder;
  private final IssueChangeNotifier changeNotifier;

  /** 이슈의 작업 기록 전부(최신 먼저) — 조회자 기준 canEdit·canDelete 를 싣는다. OPEN 은 테넌트 전원이 읽는다. */
  @Transactional(readOnly = true)
  public List<IssueWorklogResponse> list(long callerId, String projectKey, int number) {
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    IssueRow issue = requireIssue(project, projectKey, number);
    Viewer viewer = viewerOf(project, callerId);
    return worklogRepository.findByIssue(issue.id()).stream()
        .map(r -> toResponse(r, viewer))
        .toList();
  }

  /**
   * 작업 기록 한 줄 남기기 — 구성원만. 이슈 행을 쓰기 잠금해 같은 이슈에 동시에 남기는 기록이 저장된 남은 값을 같은 옛 값에서 줄이지 않게 차례를 세운다.
   *
   * @return 남긴 기록(조회자 = 남긴 사람 기준 플래그)
   */
  public IssueWorklogResponse add(
      long callerId, String projectKey, int number, CreateIssueWorklogRequest req) {
    // 비구성원: 볼 수 있으면(OPEN) 403, 볼 수 없으면 404 — 이슈 PATCH 의 워크플로 칸과 같은 자격.
    ProjectRow project = accessGuard.assertMember(projectKey, callerId);
    IssueRow issue = lockIssue(project, projectKey, number);
    // 내용 쓰기 가능한 프로젝트인지 — 이슈 편집(applyUpdate)이 비멤버에게 쓰는 것과 같은 가드를 기록 쓰기 세 곳이 함께 쓴다.
    accessGuard.assertContentWritable(project, issue.reporterId(), callerId);
    long id =
        worklogRepository.insert(
            issue.id(), callerId, req.workDate(), req.minutes(), normalizeNote(req.note()));
    if (req.remainingMinutes() != null) {
      if (!req.remainingMinutes().equals(issue.remainingMinutes())) {
        issueRepository.updateRemaining(issue.id(), req.remainingMinutes());
      }
    } else {
      adjustRemaining(issue, -req.minutes());
    }
    historyRecorder.recordWorklog(
        IssueHistoryEventType.WORKLOG_ADDED, callerId, issue.id(), null, req.minutes());
    changeNotifier.updatedWithoutTouch(project, issue.number(), issue.id(), callerId);
    return toResponse(worklogRepository.findById(id).orElseThrow(), viewerOf(project, callerId));
  }

  /**
   * 작업 기록 고치기 — 남긴 사람만(지금도 구성원일 때). 바뀐 칸이 없으면 이력 없이 그대로. remainingMinutes 를 주면 이슈의 남은 시간을 그 값으로
   * 저장한다.
   */
  public IssueWorklogResponse update(
      long callerId, String projectKey, int number, long worklogId, UpdateIssueWorklogRequest req) {
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    // 이슈 행을 쓰기 잠금 — 같은 이슈의 동시 기록 추가(add 도 잠근다)와 차례를 세워, 둘 중 한쪽의 남은 값 갱신이 옛 값 위에 덮여 빠지지 않게.
    IssueRow issue = lockIssue(project, projectKey, number);
    WorklogRow old = requireWorklog(issue, worklogId);
    Viewer viewer = viewerOf(project, callerId);
    if (!viewer.canEdit(old)) {
      throw new ProjectAccessDeniedException(EDIT_DENIED);
    }
    accessGuard.assertContentWritable(project, issue.reporterId(), callerId);
    LocalDate workDate = req.workDate() != null ? req.workDate() : old.workDate();
    int minutes = req.minutes() != null ? req.minutes() : old.minutes();
    String note =
        Boolean.TRUE.equals(req.clearNote())
            ? null
            : (req.note() != null ? normalizeNote(req.note()) : old.note());
    boolean changed =
        !workDate.equals(old.workDate())
            || minutes != old.minutes()
            || !Objects.equals(note, old.note());
    if (changed) {
      if (worklogRepository.update(old.id(), workDate, minutes, note) == 0) {
        // 같은 순간 다른 요청이 먼저 지웠다 — 이력을 남기지 않고 404.
        throw new IssueWorklogNotFoundException();
      }
      historyRecorder.recordWorklog(
          IssueHistoryEventType.WORKLOG_UPDATED, callerId, issue.id(), old.minutes(), minutes);
    }
    // 남은 값: 요청이 주면 그 값, 아니면 저장값이 있을 때 분이 바뀐 만큼 되돌려 맞춘다(늘면 줄이고 줄면 더함).
    boolean remainingChanged;
    if (req.remainingMinutes() != null) {
      remainingChanged = !req.remainingMinutes().equals(issue.remainingMinutes());
      if (remainingChanged) {
        issueRepository.updateRemaining(issue.id(), req.remainingMinutes());
      }
    } else {
      remainingChanged = adjustRemaining(issue, old.minutes() - minutes);
    }
    if (changed || remainingChanged) {
      changeNotifier.updatedWithoutTouch(project, issue.number(), issue.id(), callerId);
    }
    return toResponse(worklogRepository.findById(old.id()).orElseThrow(), viewer);
  }

  /**
   * 작업 기록 지우기 — 남긴 사람(지금도 구성원일 때) 또는 프로젝트 관리자. 저장된 남은 값이 있으면 지운 분만큼 되돌려 더한다(예상이 있으면 예상까지만, 저장값이 없으면
   * 그대로). 이슈 행을 잠가 동시 기록과 차례를 세운다.
   */
  public void delete(long callerId, String projectKey, int number, long worklogId) {
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    IssueRow issue = lockIssue(project, projectKey, number);
    WorklogRow old = requireWorklog(issue, worklogId);
    if (!viewerOf(project, callerId).canDelete(old)) {
      throw new ProjectAccessDeniedException(DELETE_DENIED);
    }
    accessGuard.assertContentWritable(project, issue.reporterId(), callerId);
    if (worklogRepository.deleteById(old.id()) == 0) {
      // 같은 순간 다른 요청이 먼저 지웠다 — 이력·신호를 두 번 내지 않는다.
      return;
    }
    adjustRemaining(issue, old.minutes());
    historyRecorder.recordWorklog(
        IssueHistoryEventType.WORKLOG_DELETED, callerId, issue.id(), old.minutes(), null);
    changeNotifier.updatedWithoutTouch(project, issue.number(), issue.id(), callerId);
  }

  // ── 판정·변환 ───────────────────────────────────────────────────────────────────────────

  /**
   * 조회자 한 명의 권한 판정 — 역할을 한 번만 읽어 목록의 줄마다 다시 읽지 않는다. role 은 {@link ProjectAccessGuard#viewerRole}
   * ("ADMIN"·"OWNER"·"MEMBER"·null): 비구성원(null)은 남긴 사람이라도 고치거나 지울 수 없다(댓글 WP-492 와 같은 규칙).
   */
  private record Viewer(long userId, String role) {

    boolean isMember() {
      // 보기 전용(VIEWER)은 쓸 수 있는 구성원이 아니다 — 강등 전 기록도 못 고친다(WP-3065).
      return ProjectAccessGuard.isWriterRole(role);
    }

    /** 프로젝트 관리자 — 댓글 삭제의 assertWithRole(OWNER) 와 같다(OWNER 멤버, ADMIN 우회). */
    boolean isManager() {
      return "OWNER".equals(role) || "ADMIN".equals(role);
    }

    boolean canEdit(WorklogRow r) {
      return isMember() && r.userId() == userId;
    }

    boolean canDelete(WorklogRow r) {
      return canEdit(r) || isManager();
    }
  }

  private Viewer viewerOf(ProjectRow project, long callerId) {
    return new Viewer(callerId, accessGuard.viewerRole(project, callerId));
  }

  private static IssueWorklogResponse toResponse(WorklogRow r, Viewer viewer) {
    return new IssueWorklogResponse(
        r.id(),
        new UserSummary(r.userId(), r.username(), r.name(), r.kind()),
        r.workDate(),
        r.minutes(),
        r.note(),
        r.createdAt() == null ? null : r.createdAt().toInstant(),
        viewer.canEdit(r),
        viewer.canDelete(r));
  }

  /** 메모 다듬기 — 앞뒤 공백을 떼고, 비면 null(메모 없음). */
  private static String normalizeNote(String note) {
    if (note == null) {
      return null;
    }
    String trimmed = note.strip();
    return trimmed.isEmpty() ? null : trimmed;
  }

  private IssueRow requireIssue(ProjectRow project, String projectKey, int number) {
    return issueRepository
        .findByProjectAndNumber(project.id(), number)
        .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
  }

  /** 이슈 행을 쓰기 잠금으로 읽는다(남은 값을 고치는 기록 추가·고치기) — 없으면 404. */
  private IssueRow lockIssue(ProjectRow project, String projectKey, int number) {
    return issueRepository
        .findByProjectAndNumberForUpdate(project.id(), number)
        .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
  }

  /**
   * 저장된 남은 값을 deltaMinutes 만큼 보정한다(쓴 시간이 늘면 음수, 줄거나 기록을 지우면 양수). 저장값이 없거나 delta 가 0 이면(메모·날짜만 고침)
   * 그대로 둔다. 줄일 때는 0 까지만, 올릴 때는 지금 값이 예상 안쪽이면 예상까지만 — 사람이 예상보다 크게 정한 값은 상한 없이 되돌린다(이력 없이 예상으로 깎지
   * 않는다). 값이 달라졌을 때만 저장한다.
   *
   * @return 저장값을 바꿨으면 true
   */
  private boolean adjustRemaining(IssueRow issue, int deltaMinutes) {
    Integer current = issue.remainingMinutes();
    if (current == null || deltaMinutes == 0) {
      return false;
    }
    int next = Math.max(current + deltaMinutes, 0);
    if (deltaMinutes > 0 && issue.estimateMinutes() != null && current <= issue.estimateMinutes()) {
      // 올릴 때만 상한 — 예상 안쪽 값은 예상까지만. 사람이 예상보다 크게 정한 값은 상한 없이 되돌린다(깎지도 막지도 않는다).
      next = Math.min(next, issue.estimateMinutes());
    }
    if (next == current) {
      return false;
    }
    issueRepository.updateRemaining(issue.id(), next);
    return true;
  }

  /** 주소 이슈의 기록 — 없거나 다른 이슈(다른 프로젝트 포함)의 기록이면 404. */
  private WorklogRow requireWorklog(IssueRow issue, long worklogId) {
    return worklogRepository
        .findById(worklogId)
        .filter(w -> w.issueId() == issue.id())
        .orElseThrow(IssueWorklogNotFoundException::new);
  }
}
