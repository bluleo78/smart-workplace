package com.workplace.drive.m365.dto;

/** 경로 막대(breadcrumb) 한 칸 — 조상 폴더의 id 와 이름(WP-2991). */
public record PathSegment(String id, String name) {}
