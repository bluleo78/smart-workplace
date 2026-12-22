package com.workplace.board.dto;

import java.util.List;

/**
 * 게시판 상세 — {@link BoardSummary} 의 필드에 관리자·지정 사람·지정 부서·인원 수를 더한다. memberCount 는 범위 안 활성 사람 수다(AI 제외,
 * 여러 길로 걸려도 한 번). version 은 설정 저장 때 그대로 돌려보낸다 — 그사이 다른 사람이 설정을 고쳤으면 409 다.
 */
public record BoardDetail(
    long id,
    String name,
    String description,
    String scope,
    Long departmentId,
    String departmentName,
    String writePolicy,
    boolean commentsEnabled,
    String listLayout,
    boolean mustReadEnabled,
    boolean readStatusEnabled,
    boolean pinEnabled,
    boolean canManage,
    boolean canWrite,
    boolean muted,
    int version,
    List<PersonRef> admins,
    List<PersonRef> members,
    List<MemberGroup> memberGroups,
    int memberCount) {

  /** 지정 범위의 멤버 부서. */
  public record MemberGroup(long id, String name) {}
}
