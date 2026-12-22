package com.workplace.wiki.recording.minutes;

/** 번호를 붙인 발화 한 줄(WP-3233) — AI 가 항목의 근거를 이 번호(n)로 가리킨다. speaker 는 모르면 null. */
public record NumberedUtterance(int n, String speaker, String text) {}
