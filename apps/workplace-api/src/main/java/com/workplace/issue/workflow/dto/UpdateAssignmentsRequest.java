package com.workplace.issue.workflow.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.util.List;

/**
 * 한 키의 담당 지정을 통째로 바꾸는 요청(WP-2230). 같은 값을 다시 보내도 결과가 같다(멱등), 빈 목록이면 그 키의 지정을 모두 지운다.
 *
 * @param kind ROLE | NODE
 * @param key 역할 키 또는 {@code assign: direct} 노드 키
 * @param userIds 담당할 사용자 id(프로젝트의 활성 구성원이어야 한다)
 * @param expectedUserIds 선택 — 화면이 본 그 키의 담당. 지금 담당과 다르면 409 다(지금 담당이 이미 userIds 와 같으면 통과).
 *     없으면(null) 검사하지 않는다(WP-3639)
 */
public record UpdateAssignmentsRequest(
    @NotNull(message = "kind 를 보내 주세요")
        @Pattern(regexp = "ROLE|NODE", message = "kind 는 ROLE 또는 NODE 입니다")
        String kind,
    @NotBlank(message = "key 를 보내 주세요") String key,
    @NotNull(message = "userIds 를 보내 주세요") List<@NotNull Long> userIds,
    List<@NotNull Long> expectedUserIds) {}
