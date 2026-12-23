package com.workplace.issue.workflow.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.workplace.issue.outbound.ProjectAssigneesDepartedEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

/**
 * WP-2413 탈퇴 AI 노드 담당 정리의 실패 처리 — 탈퇴는 이미 커밋된 뒤라 정리 실패가 예외로 번지면 안 된다. 경고만 남기고 삼키는지, 이슈 단위로 격리되는지,
 * 일시적 DB 오류·실행 revision 충돌만 다시 시도하는지, 실행기가 거절하면 대체 실행기로 가는지 본다(통합 동작은 {@code
 * WorkflowProjectDepartureTest}).
 */
class WorkflowDepartureCleanupTest {

  private final ProjectMemberRepository memberRepository = mock(ProjectMemberRepository.class);
  private final IssueRepository issueRepository = mock(IssueRepository.class);
  private final IssueAssigneeRepository assigneeRepository = mock(IssueAssigneeRepository.class);
  private final WorkflowAgentWorkBridge bridge = mock(WorkflowAgentWorkBridge.class);
  private final PlatformTransactionManager txManager = mock(PlatformTransactionManager.class);

  private final ProjectAssigneesDepartedEvent event =
      new ProjectAssigneesDepartedEvent(1L, 10L, 7L, Map.of(100L, List.of(5L)));

  @BeforeEach
  void stubs() {
    when(txManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
    when(memberRepository.findMemberUserIdsByProjects(any())).thenReturn(Map.of(10L, Set.of()));
    when(issueRepository.lockActiveById(anyLong())).thenReturn(true);
    when(assigneeRepository.findUserIdsByIssue(anyLong())).thenReturn(List.of());
  }

  private WorkflowDepartureCleanup cleanup(Executor executor, Executor fallback) {
    return new WorkflowDepartureCleanup(
        memberRepository,
        issueRepository,
        assigneeRepository,
        bridge,
        executor,
        fallback,
        txManager);
  }

  private WorkflowDepartureCleanup cleanup() {
    return cleanup(Runnable::run, Runnable::run);
  }

  @Test
  void transaction_failure_is_swallowed() {
    when(txManager.getTransaction(any()))
        .thenThrow(new CannotCreateTransactionException("db down"));

    // 직접 실행기로 커밋 콜백 → 정리까지 한 번에 돈다 — 어느 단계에서도 예외가 나오지 않아야 한다.
    assertThatCode(() -> cleanup().onDeparted(event)).doesNotThrowAnyException();
    verifyNoInteractions(bridge);
  }

  @Test
  void rejected_submission_falls_back_to_fallback_executor() {
    Executor full =
        task -> {
          throw new RejectedExecutionException("queue full");
        };
    AtomicInteger ran = new AtomicInteger();
    Executor fallback =
        task -> {
          ran.incrementAndGet();
          task.run();
        };

    cleanup(full, fallback).onDeparted(event);

    assertThat(ran).hasValue(1);
    verify(bridge).removeAgentsAndSuspendIfUnassigned(eq(100L), eq(List.of(5L)), eq(7L));
  }

  @Test
  void rejected_by_both_executors_is_swallowed() {
    Executor full =
        task -> {
          throw new RejectedExecutionException("queue full");
        };

    assertThatCode(() -> cleanup(full, full).onDeparted(event)).doesNotThrowAnyException();
    verifyNoInteractions(bridge);
  }

  @Test
  void one_issue_failing_does_not_block_the_next() {
    var two =
        new ProjectAssigneesDepartedEvent(
            1L, 10L, 7L, Map.of(100L, List.of(5L), 200L, List.of(5L)));
    doThrow(new DataIntegrityViolationException("bad"))
        .when(bridge)
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());

    cleanup().run(two);

    verify(bridge).removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());
    verify(bridge).removeAgentsAndSuspendIfUnassigned(eq(200L), eq(List.of(5L)), eq(7L));
  }

  @Test
  void transient_error_is_retried_and_succeeds() {
    doThrow(new CannotAcquireLockException("deadlock"))
        .doNothing()
        .when(bridge)
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());

    cleanup().run(event);

    verify(bridge, times(2)).removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());
  }

  @Test
  void transient_error_gives_up_after_max_attempts() {
    doThrow(new CannotAcquireLockException("deadlock"))
        .when(bridge)
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());

    assertThatCode(() -> cleanup().run(event)).doesNotThrowAnyException();

    verify(bridge, times(WorkflowDepartureCleanup.MAX_ATTEMPTS))
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());
  }

  @Test
  void non_transient_error_is_not_retried() {
    doThrow(new DataIntegrityViolationException("bad"))
        .when(bridge)
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());

    cleanup().run(event);

    verify(bridge, times(1)).removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());
  }

  @Test
  void rejoined_member_and_reassigned_user_are_dropped() {
    var e = new ProjectAssigneesDepartedEvent(1L, 10L, 7L, Map.of(100L, List.of(5L, 6L, 8L)));
    when(memberRepository.findMemberUserIdsByProjects(any())).thenReturn(Map.of(10L, Set.of(5L)));
    when(assigneeRepository.findUserIdsByIssue(100L)).thenReturn(List.of(6L));

    cleanup().run(e);

    verify(bridge).removeAgentsAndSuspendIfUnassigned(eq(100L), eq(List.of(8L)), eq(7L));
  }

  @Test
  void everyone_rejoined_calls_nothing() {
    when(memberRepository.findMemberUserIdsByProjects(any())).thenReturn(Map.of(10L, Set.of(5L)));

    cleanup().run(event);

    verify(bridge, never()).removeAgentsAndSuspendIfUnassigned(anyLong(), any(), any());
  }

  /** 리뷰 후속 1: 실행을 먼저 잠그는 경로가 그 사이 revision 을 올려 단건 규칙이 충돌하면 새 트랜잭션에서 다시 읽어 적용한다. */
  @Test
  void revision_conflict_is_retried_and_succeeds() {
    doThrow(new IllegalStateException("이슈 행을 잠근 뒤인데 실행 revision 이 바뀌었다: run=1"))
        .doNothing()
        .when(bridge)
        .removeAgentsAndSuspendIfUnassigned(eq(100L), any(), any());

    cleanup().run(event);

    verify(bridge, times(2)).removeAgentsAndSuspendIfUnassigned(eq(100L), eq(List.of(5L)), eq(7L));
  }

  /** 리뷰 후속 2: 구성원 여부는 이슈마다 잠금 뒤에 다시 읽는다 — 정리 도중 다시 들어온 사람은 뒤 이슈에서 빠지지 않는다. */
  @Test
  void member_rejoining_mid_cleanup_is_kept_on_later_issues() {
    var two =
        new ProjectAssigneesDepartedEvent(
            1L, 10L, 7L, Map.of(100L, List.of(5L), 200L, List.of(5L)));
    when(memberRepository.findMemberUserIdsByProjects(any()))
        .thenReturn(Map.of(10L, Set.of()))
        .thenReturn(Map.of(10L, Set.of(5L)));

    cleanup().run(two);

    verify(bridge).removeAgentsAndSuspendIfUnassigned(eq(100L), eq(List.of(5L)), eq(7L));
    verify(bridge, never()).removeAgentsAndSuspendIfUnassigned(eq(200L), any(), any());
    verify(memberRepository, times(2)).findMemberUserIdsByProjects(any());
  }

  /** 리뷰 후속 3: 이벤트는 안쪽 목록까지 복사한다 — 발행자가 넘긴 목록을 나중에 고쳐도 이벤트는 그대로다. */
  @Test
  void event_copies_inner_lists() {
    List<Long> mutable = new java.util.ArrayList<>(List.of(5L));
    var e = new ProjectAssigneesDepartedEvent(1L, 10L, 7L, Map.of(100L, mutable));

    mutable.add(6L);

    assertThat(e.removedByIssue().get(100L)).containsExactly(5L);
    assertThatCode(() -> e.removedByIssue().get(100L).add(9L))
        .isInstanceOf(UnsupportedOperationException.class);
  }
}
