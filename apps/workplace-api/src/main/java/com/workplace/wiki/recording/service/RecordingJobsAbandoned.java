package com.workplace.wiki.recording.service;

import java.util.List;

/** 노트와 함께 지워진 녹음의 엔진 작업들 — 커밋되면 엔진에 남은 소리·결과를 지운다. */
public record RecordingJobsAbandoned(List<String> jobIds) {}
