package com.workplace.user.dto;

import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import java.util.List;

/**
 * 사용자 역할 할당 요청 DTO. roleIds 는 null 및 빈 리스트 모두 거부 — 사용자에게 역할이 최소 1개 이상 있어야 한다.
 *
 * <p>WP-2919: expectedRoleIds 는 화면이 구성원을 읽었을 때 본 역할 id 들(선택, 순서 무관). 보내면 서버의 지금 역할과 다를 때 409
 * MEMBER_CONFLICT 로 거절해 다른 관리자의 먼저 된 변경을 덮어쓰지 않는다. 생략(null)하면 기존대로 비교 없이 저장한다.
 */
public record SetRolesRequest(
    @NotNull @NotEmpty(message = "역할은 최소 1개 이상 선택해야 합니다.") List<Long> roleIds,
    List<Long> expectedRoleIds) {}
