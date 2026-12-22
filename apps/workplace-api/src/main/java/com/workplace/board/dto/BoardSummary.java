package com.workplace.board.dto;

/**
 * 게시판 목록 한 줄. canManage·canWrite·muted 는 요청한 사람 기준, departmentName 은 부서 범위일 때만, listLayout 은 {@code
 * TABLE|CARD}.
 */
public record BoardSummary(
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
    boolean muted) {}
