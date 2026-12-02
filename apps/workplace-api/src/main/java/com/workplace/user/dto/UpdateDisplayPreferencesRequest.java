package com.workplace.user.dto;

/** 사용자 화면 설정 저장(WP-2269). bodyFontSize 가 없으면 컨트롤러가 400, 네 값 밖의 문자열은 JSON 역직렬화 단계에서 400 이다. */
public record UpdateDisplayPreferencesRequest(BodyFontSize bodyFontSize) {}
