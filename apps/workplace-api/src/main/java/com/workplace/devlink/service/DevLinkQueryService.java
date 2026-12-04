package com.workplace.devlink.service;

import com.workplace.devlink.dto.IssueDevelopmentResponse;
import com.workplace.devlink.dto.IssueDevelopmentResponse.BranchView;
import com.workplace.devlink.dto.IssueDevelopmentResponse.CommitView;
import com.workplace.devlink.dto.IssueDevelopmentResponse.MergeRequestView;
import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.repository.DevLinkRepository.LinkRow;
import com.workplace.devlink.repository.DevLinkRepository.SyncState;
import com.workplace.issue.service.IssueService;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 개발 정보 조회(WP-2340). 이슈 접근은 기존 {@link IssueService#resolveAccessibleIssueId} 가 막고(비구성원·다른 테넌트는
 * 이슈 API 와 같은 404), 연결 여부는 동기화 서비스의 조회 대상 판정({@link DevLinkSyncService#isConnected})을 그대로 쓴다. 읽기 전용
 * 트랜잭션 안에서 저장된 연결 행만 읽고 GitLab 은 부르지 않는다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DevLinkQueryService {

  private final IssueService issueService;
  private final DevLinkSyncService syncService;
  private final DevLinkRepository repository;

  /**
   * 이슈의 개발 정보. 연결 대상이 아니면(저장소 없음·GitHub·동기화 끔) 세 목록은 빈 배열이다. 정렬: MR·커밋은 최신순, 브랜치는 이름순.
   *
   * @param callerId 요청자 — 이슈를 읽을 수 없으면 예외(404)
   */
  public IssueDevelopmentResponse get(Long callerId, String projectKey, int number) {
    long issueId = issueService.resolveAccessibleIssueId(callerId, projectKey, number);
    long projectId = repository.findProjectIdOfIssue(issueId).orElseThrow();
    SyncState sync = repository.findSync(projectId).orElse(null);
    // 행이 없으면 켬·동기화한 적 없음.
    boolean enabled = sync == null || sync.enabled();
    boolean connected = syncService.isConnected(projectId);

    List<MergeRequestView> mergeRequests = new ArrayList<>();
    List<BranchView> branches = new ArrayList<>();
    List<CommitView> commits = new ArrayList<>();
    if (connected) {
      for (LinkRow r : repository.findLinks(issueId)) {
        switch (r.kind()) {
          case DevLinkRepository.MR ->
              mergeRequests.add(
                  new MergeRequestView(
                      Long.parseLong(r.externalId()),
                      r.title(),
                      r.state(),
                      r.sourceBranch(),
                      r.targetBranch(),
                      r.pipelineStatus(),
                      r.url(),
                      r.author(),
                      r.occurredAt()));
          case DevLinkRepository.BRANCH ->
              branches.add(new BranchView(r.externalId(), r.url(), r.occurredAt()));
          case DevLinkRepository.COMMIT ->
              commits.add(
                  new CommitView(r.externalId(), r.title(), r.author(), r.url(), r.occurredAt()));
          default -> {}
        }
      }
    }
    return new IssueDevelopmentResponse(
        connected,
        enabled,
        sync == null ? null : sync.lastSyncedAt(),
        sync == null ? null : sync.lastError(),
        mergeRequests,
        branches,
        commits);
  }
}
