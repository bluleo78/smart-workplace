package com.workplace.wiki.recording.service;

/** 다음 주기를 기다리지 말고 이 녹음을 바로 진행해 달라는 요청 — 쓰기 트랜잭션 안에서 내고, 커밋된 뒤에 처리된다. */
public record RecordingAdvanceRequested(long tenantId, long recordingId) {}
