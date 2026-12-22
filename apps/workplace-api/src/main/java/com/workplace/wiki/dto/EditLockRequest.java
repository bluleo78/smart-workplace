package com.workplace.wiki.dto;

import jakarta.validation.constraints.NotNull;

/** 수정 잠금 켬/끔 요청(WP-3210) — locked=true 면 잠그고 false 면 푼다. */
public record EditLockRequest(@NotNull Boolean locked) {}
