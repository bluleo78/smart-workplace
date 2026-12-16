package com.workplace.project.dto;

/**
 * 프로젝트 구성원(AI)이 속한 에이전트 그룹(WP-2917) — 관리자가 에이전트 설정에서 정한 그룹이다. 구성원 목록 응답이 AI 행마다 싣고, 화면이 그룹 꼬리표를
 * 그린다. user 모듈의 그룹 DTO 를 끌어오지 않으려고 project 모듈에 따로 둔다.
 *
 * @param id 그룹 id
 * @param name 그룹 이름
 * @param sortOrder 그룹 표시 순서(작을수록 위)
 */
public record MemberAgentGroup(long id, String name, long sortOrder) {}
