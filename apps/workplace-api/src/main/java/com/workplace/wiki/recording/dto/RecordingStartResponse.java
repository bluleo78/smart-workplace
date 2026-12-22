package com.workplace.wiki.recording.dto;

/** 녹음 올리기 시작 응답 — 녹음 id, 화면이 한 번에 보낼 조각 크기, 받은 바이트. */
public record RecordingStartResponse(long id, long chunkSize, long receivedBytes) {}
