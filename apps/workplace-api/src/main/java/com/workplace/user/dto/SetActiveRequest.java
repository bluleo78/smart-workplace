package com.workplace.user.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 구성원 활성 상태 변경 요청. WP-568: 원시 boolean 이면 필드가 빠진 빈 본문({@code {}})이 false 로 바뀌어 의도하지 않은 정지가 됐다 — 래퍼 +
 * {@code @NotNull} 로 누락을 400 으로 거절한다.
 *
 * <p>WP-2919: expectedActive 는 화면이 본 활성 여부(선택). 보내면 서버의 지금 멤버십 상태와 다를 때 409 MEMBER_CONFLICT 로 거절한다.
 * 생략(null)하면 기존대로 비교 없이 변경한다.
 */
public record SetActiveRequest(
    @NotNull(message = "활성 여부(active)를 보내 주세요") Boolean active, Boolean expectedActive) {}
