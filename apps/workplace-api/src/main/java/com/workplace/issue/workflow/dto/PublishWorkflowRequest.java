package com.workplace.issue.workflow.dto;

import com.workplace.global.time.SupportedDateTime;
import jakarta.validation.constraints.Min;
import java.time.Instant;

/**
 * 게시 선택 본문(본문 자체가 없어도 된다).
 *
 * @param expectedDraftUpdatedAt 게시하려고 본 초안의 시각(밀리초로 비교, null 이면 충돌 검사 생략)
 * @param expectedActiveVersionNo 게시하려고 본 활성 버전 번호(null 이면 검사 생략, 0 이면 「활성 버전 없음을 봤다」, n 이면 「버전 n 을
 *     봤다」). 지금 활성 버전과 다르면 그사이 다른 게시가 끝난 것이라 409 로 거절한다(중복 게시 방지, WP-3071)
 * @param enable true 면 게시와 함께 켠다(이미 켜져 있으면 그대로, null·false 면 켜짐 상태를 건드리지 않는다)
 */
public record PublishWorkflowRequest(
    @SupportedDateTime Instant expectedDraftUpdatedAt,
    @Min(0) Integer expectedActiveVersionNo,
    Boolean enable) {}
