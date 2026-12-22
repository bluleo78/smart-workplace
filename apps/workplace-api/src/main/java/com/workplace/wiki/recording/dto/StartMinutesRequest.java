package com.workplace.wiki.recording.dto;

import jakarta.validation.constraints.Pattern;

/**
 * 회의록 작성 요청(WP-3233). mode 가 없으면 처음 쓰기(틀 채우기)이고, 이미 회의록이 있는 노트면 409 MINUTES_EXISTS 로 「새로 추가 / 바꾸기」를
 * 묻게 한다.
 *
 * @param mode ADD(아직 쓰지 않은 녹음만으로 새 틀 추가) 또는 REPLACE(AI 가 쓴 항목만 바꾸기)
 */
public record StartMinutesRequest(
    @Pattern(regexp = "ADD|REPLACE", message = "mode 는 ADD 또는 REPLACE 입니다") String mode) {}
