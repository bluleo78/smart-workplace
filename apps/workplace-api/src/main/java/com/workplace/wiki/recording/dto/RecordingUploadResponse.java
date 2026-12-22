package com.workplace.wiki.recording.dto;

/** 올리기 진행 상태(이어 올리기) — size 는 전체 바이트 수. */
public record RecordingUploadResponse(long id, long chunkSize, long receivedBytes, long size) {}
