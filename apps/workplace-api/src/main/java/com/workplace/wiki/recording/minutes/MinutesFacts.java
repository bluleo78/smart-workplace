package com.workplace.wiki.recording.minutes;

import java.util.List;

/**
 * 회의록 머리의 사실 줄 값 — 일시·장소·참석. 비어 있으면(null·공백·빈 목록) 그 줄을 뺀다. 값은 meetingNote.ts 의 틀(「- 일시: …」「- 장소:
 * …」「- 참석: …」)과 같은 글자로 본문에 들어간다.
 */
public record MinutesFacts(String when, String place, List<String> attendees) {}
