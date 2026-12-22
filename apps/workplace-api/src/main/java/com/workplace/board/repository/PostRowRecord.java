package com.workplace.board.repository;

/** 글 접근 판정에 필요한 최소 행 — 어느 게시판의 누가 쓴 글인지. authorId 는 글쓴이가 지워졌으면 null. */
public record PostRowRecord(long id, long boardId, Long authorId) {}
