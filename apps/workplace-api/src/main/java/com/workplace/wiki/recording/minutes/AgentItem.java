package com.workplace.wiki.recording.minutes;

import java.util.List;

/**
 * ai-agent POST /wiki/minutes 가 돌려주는 회의록 항목 한 건(WP-3233) — 응답 JSON 과 1:1 이다. section 은 소문자 글자 그대로
 * (agenda·decision·todo·check)이고, owner·due 는 말하지 않았으면 null, refs 는 근거 발화 번호다.
 */
public record AgentItem(
    String section, String text, String owner, String due, List<Integer> refs) {}
