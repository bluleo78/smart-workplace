package com.workplace.user.dto;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.workplace.role.dto.RoleNameResponse;
import java.time.LocalDateTime;
import java.util.List;

/**
 * 설정 › 구성원 목록(GET /users, ADMIN 전용) 한 행 — {@link UserResponse} 에 역할 이름 목록을 더한 것(WP-2633). 역할은 관리자만
 * 볼 수 있어야 하므로 구성원 디렉터리(/members) 응답이 아니라 이 목록 전용 응답에만 싣는다. UserResponse 는 여러 곳이 쓰므로 필드를 더하지 않고 목록
 * 전용으로 나눴다.
 */
public record UserListItemResponse(
    Long id,
    String username,
    String email,
    String name,
    boolean isActive,
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss") LocalDateTime createdAt,
    String kind,
    List<RoleNameResponse> roles) {

  /** 사용자 행과 그 사람의 역할(역할이 없으면 빈 목록)로 만든다. */
  public static UserListItemResponse of(UserResponse user, List<RoleNameResponse> roles) {
    return new UserListItemResponse(
        user.id(),
        user.username(),
        user.email(),
        user.name(),
        user.isActive(),
        user.createdAt(),
        user.kind(),
        roles);
  }
}
