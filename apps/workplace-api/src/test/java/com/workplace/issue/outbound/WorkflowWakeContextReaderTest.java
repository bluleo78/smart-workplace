package com.workplace.issue.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * 워크플로우 노드 깨우기 발사 재료의 행위자(WP-2185) — 일정이 시작한 실행은 행위자가 없다(actorId null). 그때 actor 를 null 로 두면
 * ai-agent 가 payload 검증(actor 필수)에서 400 으로 거절해 내부 AI 가 깨지 않으므로, 시스템 주체 요약을 싣는지 본다.
 */
class WorkflowWakeContextReaderTest {

  private IssueRepository issues;
  private ProjectRepository projects;
  private UserRepository users;
  private IssueAssigneeRepository assignees;
  private WorkflowWakeContextReader reader;

  @BeforeEach
  void setUp() {
    issues = mock(IssueRepository.class);
    projects = mock(ProjectRepository.class);
    users = mock(UserRepository.class);
    assignees = mock(IssueAssigneeRepository.class);
    reader = new WorkflowWakeContextReader(issues, assignees, projects, users);
    IssueRow issue = mock(IssueRow.class);
    when(issue.id()).thenReturn(42L);
    when(issue.projectId()).thenReturn(10L);
    when(issue.number()).thenReturn(7);
    when(issue.title()).thenReturn("주간 점검 #1");
    ProjectRow project = mock(ProjectRow.class);
    when(project.key()).thenReturn("WP");
    when(issues.findById(42L)).thenReturn(Optional.of(issue));
    when(projects.findById(10L)).thenReturn(Optional.of(project));
    when(users.findAssigneeInfos(any(), any())).thenReturn(List.of());
    when(assignees.findByIssue(42L)).thenReturn(List.of());
  }

  @Test
  void 행위자가_없는_일정_시작_깨우기는_시스템_주체를_싣는다() {
    var ctx =
        reader.read(new WorkflowNodeWakeEvent(1L, 42L, 3L, "work", List.of(), Set.of(), null));

    assertThat(ctx).isPresent();
    assertThat(ctx.get().actor()).isEqualTo(UserSummary.system());
    assertThat(ctx.get().actor().id()).isNull();
    assertThat(ctx.get().actor().kind()).isEqualTo(UserSummary.SYSTEM_KIND);
    assertThat(ctx.get().issueKey()).isEqualTo("WP-7");
    // 시스템 주체는 사용자 행이 없으므로 사용자를 찾지 않는다.
    verify(users, never()).findById(any());
  }
}
