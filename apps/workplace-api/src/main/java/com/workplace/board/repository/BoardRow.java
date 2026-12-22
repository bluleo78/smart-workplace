package com.workplace.board.repository;

import com.workplace.board.dto.BoardSummary;

/** 게시판 한 행과 요청한 사람 기준의 판정(canManage·canWrite·muted). 뒤의 글·댓글 처리도 이 행을 쓴다. */
public record BoardRow(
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
    int version) {

  /** 목록 응답으로 옮긴다. */
  public BoardSummary toSummary() {
    return new BoardSummary(
        id,
        name,
        description,
        scope,
        departmentId,
        departmentName,
        writePolicy,
        commentsEnabled,
        listLayout,
        mustReadEnabled,
        readStatusEnabled,
        pinEnabled,
        canManage,
        canWrite,
        muted);
  }
}
