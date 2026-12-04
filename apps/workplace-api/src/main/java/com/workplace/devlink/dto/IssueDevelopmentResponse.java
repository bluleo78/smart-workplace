package com.workplace.devlink.dto;

import java.time.Instant;
import java.util.List;

/**
 * 이슈 개발 정보 응답(WP-2340) — 이슈 키가 든 GitLab 브랜치·커밋·MR 과 프로젝트 동기화 상태.
 *
 * <p>토큰은 어디에도 싣지 않는다. {@code lastError} 는 동기화가 DB 에 남긴 문구 그대로다(저장할 때 이미 토큰을 걷어 낸다).
 *
 * @param connected 그 프로젝트가 조회 대상인가(저장소가 GitLab 이고 동기화가 켜져 있다) — false 면 세 목록은 빈 배열
 * @param enabled 프로젝트 동기화 켬 여부(project_dev_sync.enabled, 행이 없으면 true)
 * @param lastSyncedAt 마지막 성공 시각 — 동기화한 적 없으면 null
 * @param lastError 마지막 실패 사유 — 정상이면 null. 성공했지만 일부만 읽었을 때(커밋 목록이 쪽 상한에서 잘림)는 그 경고 문구
 */
public record IssueDevelopmentResponse(
    boolean connected,
    boolean enabled,
    Instant lastSyncedAt,
    String lastError,
    List<MergeRequestView> mergeRequests,
    List<BranchView> branches,
    List<CommitView> commits) {

  /** 머지 리퀘스트 — {@code state} 는 OPENED | MERGED | CLOSED, {@code updatedAt} 은 GitLab 갱신 일시. */
  public record MergeRequestView(
      long iid,
      String title,
      String state,
      String sourceBranch,
      String targetBranch,
      String pipelineStatus,
      String url,
      String author,
      Instant updatedAt) {}

  /** 브랜치 — {@code committedAt} 은 브랜치 마지막 커밋 일시. */
  public record BranchView(String name, String url, Instant committedAt) {}

  /** 커밋 — {@code title} 은 커밋 메시지 첫 줄. */
  public record CommitView(
      String sha, String title, String author, String url, Instant committedAt) {}
}
