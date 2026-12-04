package com.workplace.devlink.dto;

import java.time.Instant;

/**
 * GitLab 머지 리퀘스트 조회 결과(WP-2340).
 *
 * @param iid 프로젝트 안 MR 번호
 * @param state opened | merged | closed | locked
 * @param authorName 작성자 표시 이름
 * @param mergedAt 머지 시각, 머지 전이면 null
 * @param closedAt 닫힌 시각, 열려 있으면 null
 * @param pipelineStatus 최신 파이프라인 상태, 없으면 null(목록 응답에는 없고 단건 응답에만 있다)
 */
public record GitLabMergeRequest(
    long iid,
    String title,
    String state,
    String sourceBranch,
    String targetBranch,
    String webUrl,
    String authorName,
    Instant createdAt,
    Instant updatedAt,
    Instant mergedAt,
    Instant closedAt,
    String pipelineStatus) {}
