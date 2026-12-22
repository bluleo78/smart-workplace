package com.workplace.wiki.recording.engine;

import java.util.List;

/**
 * 음성 변환 요청.
 *
 * @param language 말의 언어(예: ko)
 * @param speakerCount 화자 수, 모르면 null(엔진이 정한다)
 * @param hints 잘 알아듣게 도울 낱말. HTTP 규격에는 아직 자리가 없어 보내지 않는다
 */
public record SpeechRequest(String language, Integer speakerCount, List<String> hints) {}
