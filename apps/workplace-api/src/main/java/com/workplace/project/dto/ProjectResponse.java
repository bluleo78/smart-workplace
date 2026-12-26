package com.workplace.project.dto;

import java.time.Instant;
import java.util.List;

/** 프로젝트 API 응답 DTO. */
public record ProjectResponse(
    Long id,
    String key,
    String name,
    String description,
    Long ownerId,
    String type,
    boolean isDefault,
    Instant createdAt,
    Instant updatedAt,
    int issueTotal, // 분모(전체 − CANCELED)
    int issueDone, // DONE 개수
    int memberCount, // 멤버 수(멤버 없으면 소유자 1명으로 폴백)
    List<String> memberNames, // 상위 3명 이름(프론트가 이니셜 도출)
    List<Long> memberIds, // memberNames 와 같은 길이·순서의 user id — 화면이 사람 색·프로필 이미지를 정한다(WP-3643)
    boolean viewerIsMember, // 현재 요청자가 멤버(MEMBER/OWNER) 또는 ADMIN 인지 — 보드 DnD·생성 버튼 게이트
    String
        viewerRole, // 현재 요청자의 실제 멤버 역할(OWNER/MEMBER, 아니면 null) — ADMIN 우회 없이 「내가 속한 프로젝트」(WP-1011)
    String repositoryUrl, // 연결된 저장소 주소(WP-1011) — AI 가 이 프로젝트 이슈를 처리할 때 clone. 없으면 null
    String repositoryBranch, // 연결된 저장소의 기본 브랜치 — 없으면 저장소의 기본 브랜치
    boolean nonMemberComment, // OPEN 프로젝트에서 비멤버도 이슈에 댓글을 달 수 있는지(WP-1495)
    boolean viewerComment, // 보기 전용 멤버도 이슈 댓글·반응을 쓸 수 있는지(WP-3067)
    String statusSummaryInterval, // 개요 상태 요약 갱신 간격 H1|H2|H4|DAILY(WP-1479)
    boolean viewerCanManageVersions) { // 요청자가 버전을 만들고 고칠 수 있는지(WP-2264) — 서버 판정, 버전 화면 버튼 게이트

  /**
   * 집계 없는 단건 응답(상세/생성 등) — 카운트 0/빈값. viewerIsMember·viewerRole·viewerCanManageVersions 는 호출자가 명시적으로
   * 지정.
   */
  public static ProjectResponse from(
      ProjectRow row, boolean viewerIsMember, String viewerRole, boolean viewerCanManageVersions) {
    return from(
        row, 0, 0, 0, List.of(), List.of(), viewerIsMember, viewerRole, viewerCanManageVersions);
  }

  /** 목록 응답 — 이슈 진행률/멤버 집계 포함. */
  public static ProjectResponse from(
      ProjectRow row,
      int issueTotal,
      int issueDone,
      int memberCount,
      List<String> memberNames,
      List<Long> memberIds,
      boolean viewerIsMember,
      String viewerRole,
      boolean viewerCanManageVersions) {
    return new ProjectResponse(
        row.id(),
        row.key(),
        row.name(),
        row.description(),
        row.ownerId(),
        row.type(),
        row.isDefault(),
        row.createdAt(),
        row.updatedAt(),
        issueTotal,
        issueDone,
        memberCount,
        memberNames,
        memberIds,
        viewerIsMember,
        viewerRole,
        row.repositoryUrl(),
        row.repositoryBranch(),
        row.nonMemberComment(),
        row.viewerComment(),
        row.statusSummaryInterval(),
        viewerCanManageVersions);
  }
}
