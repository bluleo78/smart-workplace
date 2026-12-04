package com.workplace.issue.service;

import com.workplace.global.ai.AgentWakeSnapshotSource;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.repository.AgentWakeSnapshotRepository;
import com.workplace.issue.repository.AgentWakeSnapshotRepository.ProjectRef;
import com.workplace.issue.repository.AgentWakeSnapshotRepository.TargetIssue;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.dto.MyWorkflowTurn;
import com.workplace.issue.workflow.service.WorkflowRunQueryService;
import com.workplace.project.service.ProjectAccessGuard;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 깨우기 판정 스냅샷(WP-2328)의 issue 쪽 입력을 모은다 — 대상 이슈(담당 ∪ 내 진행 행)·남의 마지막 글·나를 멘션한 마지막 글·내 차례 노드·대기열 이슈를
 * 줄로 만들고 dueAt 을 계산한다. 판정(할 일이 있나)은 하지 않는다 — 값만 모아 지문이 「바뀌었나」만 보게 한다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AgentWakeSnapshotSourceImpl implements AgentWakeSnapshotSource {

  /** WORKING 행이 이만큼 갱신되지 않으면 다시 볼 때가 된 것으로 본다(dueAt). */
  static final Duration WORKING_STALE_AFTER = Duration.ofMinutes(30);

  /**
   * mention 줄이 보는 기간 — 지금부터 이만큼 전 이후에 쓴 글만 본다(WP-2328 리뷰 후속 — 프로젝트의 모든 글을 훑지 않게). work-loop 가 끝난
   * 이슈의 멘션(반영 안내 보충)을 받는 기간(닫힌 지 30일)과 맞췄다.
   */
  static final Duration MENTION_WINDOW = Duration.ofDays(30);

  private final AgentWakeSnapshotRepository repository;
  private final WorkflowRunQueryService workflowRunQueryService;
  private final ProjectAccessGuard accessGuard;
  private final IssueClock clock;

  /**
   * 프로젝트가 없거나 삭제됐거나 AI 가 읽을 수 없으면 빈 값. 줄 형식은 계획의 「줄 형식」을 정확히 따른다(칸 구분 {@code |}, 시각은 UTC ISO-8601,
   * null 은 빈 칸).
   */
  @Override
  public Optional<WakeInputs> collect(long agentId, String projectKey, String queueLabel) {
    if (projectKey == null || projectKey.isBlank()) {
      return Optional.empty();
    }
    Optional<ProjectRef> found = repository.findProject(projectKey.trim());
    if (found.isEmpty()) {
      return Optional.empty();
    }
    ProjectRef project = found.get();
    // 읽을 수 없는 프로젝트는 없는 프로젝트처럼 숨긴다 — 내 차례(myTurns)와 같은 읽기 판정을 쓴다.
    if (!accessGuard.canRead(project.id(), agentId)) {
      return Optional.empty();
    }
    List<String> items = new ArrayList<>();

    // 1. 대상 이슈 줄 + dueAt — 내 진행 행은 대상 이슈 위의 것만 본다(닫힌·삭제된 이슈의 남은 행은 깨울 이유가 아니다).
    List<TargetIssue> targets = repository.findTargetIssues(project.id(), agentId);
    Instant dueAt = null;
    for (TargetIssue t : targets) {
      items.add(
          String.join(
              "|",
              "issue",
              key(project, t.number()),
              t.status(),
              String.valueOf(t.statusId()),
              text(t.rowState()),
              time(t.rowUpdatedAt()),
              time(t.rowNextRunAt()),
              escaped(t.rowNote())));
      dueAt = earlier(dueAt, dueOf(t));
    }

    // 2. 내 차례 — AI 노드와 사람 노드 둘 다(AI 가 사람 노드 담당일 수도 있어 넣는 쪽이 보수적이다).
    List<MyWorkflowTurn> turns = new ArrayList<>();
    for (String type : List.of(NodeTypes.AGENT_TASK, NodeTypes.HUMAN_TASK)) {
      turns.addAll(workflowRunQueryService.myTurns(agentId, type, project.key()));
    }

    // 3. 남의 마지막 글 — 대상 이슈와 내 차례 이슈(노드 담당만 넘겨받아 이슈 담당·진행 행이 없는 이슈 포함, WP-2328 리뷰 후속). 내가 쓴 글은
    // 지문을 바꾸지 않게 뺀다. 이슈 id → 번호를 한 맵으로 모아 같은 이슈가 두 곳에 있어도 줄은 하나다.
    Map<Long, Integer> postIssues = new LinkedHashMap<>();
    for (TargetIssue t : targets) {
      postIssues.put(t.issueId(), t.number());
    }
    for (MyWorkflowTurn turn : turns) {
      postIssues.putIfAbsent(turn.issueId(), turn.issueNumber());
    }
    Map<Long, OffsetDateTime> posts = repository.lastOtherPostAt(postIssues.keySet(), agentId);
    postIssues.forEach(
        (issueId, number) -> {
          OffsetDateTime at = posts.get(issueId);
          if (at != null) {
            items.add("post|" + key(project, number) + "|" + time(at));
          }
        });

    // 4. 프로젝트 전체(닫힌 이슈 포함)에서 최근 MENTION_WINDOW 안에 남이 나를 멘션한 마지막 글 — 없어도 줄은 하나 둔다.
    OffsetDateTime mentionSince = clock.now().minus(MENTION_WINDOW).atOffset(ZoneOffset.UTC);
    items.add("mention|" + time(repository.lastMentionAt(project.id(), agentId, mentionSince)));

    // 5. 내 차례 줄.
    for (MyWorkflowTurn turn : turns) {
      items.add(
          String.join(
              "|",
              "turn",
              String.valueOf(turn.runId()),
              turn.nodeKey(),
              turn.enteredAt() == null ? "" : turn.enteredAt().toString(),
              String.valueOf(turn.asking())));
    }

    // 6. 대기열 — 라벨이 주어졌을 때만.
    if (queueLabel != null && !queueLabel.isBlank()) {
      for (int number : repository.queueIssueNumbers(project.id(), queueLabel)) {
        items.add("queue|" + key(project, number));
      }
    }
    return Optional.of(new WakeInputs(items, dueAt));
  }

  /** 진행 행 하나의 다시 볼 시각 — SCHEDULED 는 next_run_at, WORKING 은 updated_at+30분, 그 밖은 없음. */
  private static Instant dueOf(TargetIssue t) {
    if (AgentWorkState.SCHEDULED.equals(t.rowState()) && t.rowNextRunAt() != null) {
      return t.rowNextRunAt().toInstant();
    }
    if (AgentWorkState.WORKING.equals(t.rowState()) && t.rowUpdatedAt() != null) {
      return t.rowUpdatedAt().toInstant().plus(WORKING_STALE_AFTER);
    }
    return null;
  }

  private static Instant earlier(Instant a, Instant b) {
    if (a == null) return b;
    if (b == null) return a;
    return a.isBefore(b) ? a : b;
  }

  /** 이슈 키 「프로젝트 키-번호」. */
  private static String key(ProjectRef project, int number) {
    return project.key() + "-" + number;
  }

  private static String text(String s) {
    return s == null ? "" : s;
  }

  /**
   * 자유 글 칸(note) — 구분자 「|」와 줄바꿈을 백슬래시로 감싼다. 감싸지 않으면 note 하나가 줄·칸을 나눠 다른 상태와 같은 지문이 될 수 있고 디버그 줄도 가짜
   * 줄처럼 보인다. null 은 빈 칸.
   */
  public static String escaped(String s) {
    if (s == null) return "";
    return s.replace("\\", "\\\\").replace("|", "\\|").replace("\n", "\\n").replace("\r", "\\r");
  }

  /** 시각 칸 — UTC ISO-8601, null 은 빈 칸. */
  private static String time(OffsetDateTime at) {
    return at == null ? "" : at.toInstant().toString();
  }
}
