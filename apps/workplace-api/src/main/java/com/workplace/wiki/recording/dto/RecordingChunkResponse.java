package com.workplace.wiki.recording.dto;

/** 조각 받기 응답 — 이 조각까지 받은 바이트. */
public record RecordingChunkResponse(long receivedBytes) {}
