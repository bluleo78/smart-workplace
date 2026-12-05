package com.workplace.issue.service;

import com.workplace.global.share.IssueCreationPort;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.project.repository.ProjectRepository;
import java.time.LocalDate;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 다른 모듈의 이슈 생성({@link IssueCreationPort}) 구현(WP-2391). {@link IssueService#create} 에 그대로 위임해 멤버
 * 권한·번호 발급·이력·알림이 사람이 만든 것과 같게 돈다. 호출 트랜잭션에 합류한다(없으면 새로 연다).
 */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueCreationAdapter implements IssueCreationPort {

  private final IssueService issueService;
  private final ProjectRepository projectRepository;

  /** 제목·본문·마감·담당만 채워 생성한다. 권한 오류는 IssueService 예외 그대로 전파한다. */
  @Override
  public CreatedIssue create(
      long actorId,
      String projectKey,
      String title,
      String body,
      LocalDate dueDate,
      List<Long> assigneeIds) {
    var created =
        issueService.create(
            actorId,
            projectKey,
            new CreateIssueRequest(
                title,
                body,
                null,
                dueDate,
                assigneeIds == null ? List.of() : assigneeIds,
                null,
                null,
                null,
                null,
                null,
                null,
                null));
    // 응답에는 프로젝트 id 가 없다 — 방금 멤버 확인을 통과한 키라 활성 프로젝트가 반드시 있다.
    long projectId = projectRepository.findByKey(projectKey).orElseThrow().id();
    return new CreatedIssue(
        created.id(), projectId, IssueKeys.format(created.projectKey(), created.number()));
  }
}
