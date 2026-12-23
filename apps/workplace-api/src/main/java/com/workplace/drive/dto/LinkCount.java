package com.workplace.drive.dto;

/** 쓸 수 있는 공유 링크 수 — 외부(external)·사내(internal) 따로(WP-3316). */
public record LinkCount(int external, int internal) {}
