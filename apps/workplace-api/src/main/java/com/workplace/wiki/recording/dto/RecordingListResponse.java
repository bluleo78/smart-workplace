package com.workplace.wiki.recording.dto;

import java.util.List;

/**
 * 노트의 녹음 목록.
 *
 * @param usable 지금 새 녹음을 올릴 수 있는지(기능 켬 + 엔진 있음) — 꺼져도 있는 녹음은 그대로 보인다
 */
public record RecordingListResponse(boolean usable, List<RecordingResponse> items) {}
