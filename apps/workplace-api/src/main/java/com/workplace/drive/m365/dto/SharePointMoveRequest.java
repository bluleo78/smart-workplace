package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotNull;

/** 이동 요청(WP-3357). {@code targetItemId} 가 없으면 라이브러리 루트로 옮긴다. */
public record SharePointMoveRequest(@NotNull Long accountId, String targetItemId) {}
