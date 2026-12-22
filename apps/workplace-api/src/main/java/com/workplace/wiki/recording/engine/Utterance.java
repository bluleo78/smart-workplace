package com.workplace.wiki.recording.engine;

/**
 * 전문의 발화 한 줄.
 *
 * @param seq 녹음 안의 순번
 * @param startMs 시작 위치(밀리초)
 * @param endMs 끝 위치(밀리초)
 * @param speakerNo 화자 번호, 화자 구분이 없으면 null
 * @param text 말한 내용
 */
public record Utterance(int seq, long startMs, long endMs, Integer speakerNo, String text) {}
