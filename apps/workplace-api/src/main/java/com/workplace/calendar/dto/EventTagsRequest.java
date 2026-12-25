package com.workplace.calendar.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 일정의 내 태그를 바꾸는 요청(WP-714). baseTagIds 가 없으면 tagIds 집합으로 교체하고(연속 토글이 응답 순서에 흔들리지 않는다), 있으면 그것과
 * tagIds 의 차이만 반영한다(WP-3527).
 *
 * @param tagIds 붙일 태그 id(새로 더하는 태그는 모두 호출자 것이어야 함). baseTagIds 없이 빈 목록이면 내 태그를 모두 뗀다. 한 일정에 50개면
 *     충분해 상한을 둔다.
 * @param baseTagIds 화면이 고르기를 시작할 때 본 내 태그 id — null 이면 tagIds 로 전체 교체. 병합 결과가 50 을 넘으면 다음 저장의 base
 *     가 400 이 되므로 상한은 100 이다(WP-3527).
 */
public record EventTagsRequest(
    @NotNull @Size(max = 50) List<Long> tagIds, @Size(max = 100) List<Long> baseTagIds) {}
