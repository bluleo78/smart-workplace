package com.workplace.board.dto;

/** 본문 멘션 후보 — 게시판 범위 안 활성 사람. */
public record MentionCandidate(long userId, String username, String name, String kind) {}
