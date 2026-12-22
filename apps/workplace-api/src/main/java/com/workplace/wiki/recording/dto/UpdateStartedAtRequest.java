package com.workplace.wiki.recording.dto;

import jakarta.validation.constraints.NotNull;
import java.time.OffsetDateTime;

/** 녹음 시작 시각 고치기 — 고치면 사람이 확인한 시각이 된다. */
public record UpdateStartedAtRequest(@NotNull OffsetDateTime startedAt) {}
