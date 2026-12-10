package com.workplace.role.dto;

/** 역할 이름 표시용 최소 정보 — 구성원 목록 한 행에 붙는 역할 배지(WP-2633). 설명·권한은 싣지 않는다. */
public record RoleNameResponse(Long id, String name) {}
