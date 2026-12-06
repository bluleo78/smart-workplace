package com.workplace.issue.workflow.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 진행 중 워크플로우 실행을 최신 게시 버전으로 옮기는 요청(WP-2490).
 *
 * <p>expectedRevision 은 필수다 — 빠진 revision 이 0 으로 읽혀 남이 이미 바꾼 실행에 옮기기가 겹치지 않게(이동·조치와 같은 규칙).
 *
 * @param expectedRevision 요청자가 본 실행 revision
 * @param dryRun true 면 호환 검사만 하고 아무것도 쓰지 않는다(없거나 null 이면 false — Jackson 2 기본값을 따르는 설정이라 primitive
 *     에 null 이 와도 false)
 */
public record MigrateRequest(@NotNull Integer expectedRevision, boolean dryRun) {}
