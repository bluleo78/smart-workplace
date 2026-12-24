package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotNull;

/** 이름 변경 요청(WP-3356). 이름 규칙은 서비스가 본다. */
public record SharePointRenameRequest(@NotNull Long accountId, @NotNull String name) {}
