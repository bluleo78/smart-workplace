package com.workplace.wiki.recording.dto;

/** 녹음이 놓인 노트와 공간 — 알림·링크에서 녹음 id 만으로 노트를 찾아가게 한다. */
public record RecordingLocationResponse(long pageId, long spaceId) {}
