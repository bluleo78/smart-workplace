package com.workplace.wiki.recording.dto;

import jakarta.validation.constraints.NotBlank;

/**
 * 화자 이름 붙이기.
 *
 * @param name 표시 이름(앞뒤 공백을 떼고 1~80자)
 * @param userId 구성원을 골랐을 때만
 */
public record RenameSpeakerRequest(@NotBlank String name, Long userId) {}
