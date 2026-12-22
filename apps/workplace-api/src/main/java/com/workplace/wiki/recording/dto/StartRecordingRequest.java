package com.workplace.wiki.recording.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

/**
 * 녹음 올리기 시작 요청.
 *
 * @param fileName 원본 파일 이름
 * @param size 전체 바이트 수(0 보다 커야 한다)
 */
public record StartRecordingRequest(
    @NotBlank @Size(max = 1000) String fileName, @NotNull @Positive Long size) {}
