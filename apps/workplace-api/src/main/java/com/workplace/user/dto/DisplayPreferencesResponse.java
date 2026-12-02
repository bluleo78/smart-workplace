package com.workplace.user.dto;

/** 사용자 화면 설정(WP-2269). bodyFontSize — 본문 글자 크기 단계, 미설정이면 MEDIUM. */
public record DisplayPreferencesResponse(BodyFontSize bodyFontSize) {}
