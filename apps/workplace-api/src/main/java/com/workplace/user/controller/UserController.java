package com.workplace.user.controller;

import com.workplace.auth.web.RefreshTokenCookies;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.security.RequireWebSession;
import com.workplace.global.security.WebSessionGuard;
import com.workplace.user.dto.*;
import com.workplace.user.service.AvatarService;
import com.workplace.user.service.UserService;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

/**
 * 사용자 REST API. @Validated 로 쿼리 파라미터 Bean Validation 활성화.
 *
 * <p>계정 관리용이지만 {@code GET /users} 는 설정 › 구성원 목록(역할 열·역할 필터, WP-2633)과 받는 사람·구성원 고르기 검색이 함께 쓴다 — 모든
 * 호출자가 이름순 정렬(검색어와 정확히 일치하는 행 먼저)과 행별 역할을 받는다.
 */
@RestController
@RequestMapping("/api/v1/users")
@RequiredArgsConstructor
@Validated
public class UserController {

  private final UserService userService;
  private final RefreshTokenCookies refreshTokenCookies;
  // WP-1222 프로필 아바타
  private final AvatarService avatarService;
  // WP-3587 활성화 요청의 웹 로그인 검사
  private final WebSessionGuard webSessionGuard;

  /**
   * 구성원(계정) 추가 — 테넌트 ADMIN 셀프서비스.
   *
   * <p>생성=user:write + 역할부여=role:assign 두 권한을 모두 요구한다(둘 다 필요). user:write 만으로 ADMIN 역할 구성원을 만들어내는
   * 권한 상승을 막기 위함. callerId 는 감사 로그용으로 서비스에 전달.
   */
  @PostMapping
  @RequireWebSession
  @RequirePermission({"user:write", "role:assign"})
  public ResponseEntity<MemberResponse> createMember(
      Authentication authentication, @Valid @RequestBody CreateMemberRequest req) {
    Long callerId = (Long) authentication.getPrincipal();
    MemberResponse created = userService.createMember(req, callerId);
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @GetMapping("/me")
  public ResponseEntity<UserDetailResponse> getMyProfile(Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    UserDetailResponse user = userService.getMyProfile(userId);
    return ResponseEntity.ok(user);
  }

  @PutMapping("/me")
  @RequirePermission("user:write:self")
  public ResponseEntity<Void> updateMyProfile(
      Authentication authentication, @Valid @RequestBody UpdateProfileRequest request) {
    Long userId = (Long) authentication.getPrincipal();
    userService.updateProfile(userId, request.name(), request.email());
    return ResponseEntity.noContent().build();
  }

  /**
   * 내 아바타 바꾸기(WP-1222) — multipart {@code file} + 선택 자를 영역(cropX·cropY·cropSize, 원본 픽셀·정사각). 사람과
   * AI(에이전트 토큰) 모두 쓴다 — AGENT 역할도 user:write:self 를 가진다.
   */
  @PutMapping(value = "/me/avatar", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  @RequirePermission("user:write:self")
  public ResponseEntity<AvatarResponse> updateMyAvatar(
      Authentication authentication,
      @RequestPart("file") MultipartFile file,
      @RequestParam(value = "cropX", required = false) Integer cropX,
      @RequestParam(value = "cropY", required = false) Integer cropY,
      @RequestParam(value = "cropSize", required = false) Integer cropSize) {
    Long userId = (Long) authentication.getPrincipal();
    String url = avatarService.setAvatar(userId, file, new AvatarCrop(cropX, cropY, cropSize));
    return ResponseEntity.ok(new AvatarResponse(url));
  }

  /** 내 아바타를 기본(이니셜·색)으로 되돌린다(WP-1222). */
  @DeleteMapping("/me/avatar")
  @RequirePermission("user:write:self")
  public ResponseEntity<Void> deleteMyAvatar(Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    avatarService.deleteAvatar(userId);
    return ResponseEntity.noContent().build();
  }

  /**
   * 지금 워크스페이스 구성원(사람·AI) 중 아바타가 있는 사람 목록(WP-1222). 로그인만 필요하다 — 아바타는 화면 곳곳의 이름 옆에 보이므로 구성원 목록 권한과
   * 무관하게 모두 받는다.
   */
  @GetMapping("/avatars")
  public ResponseEntity<List<UserAvatarResponse>> listAvatars() {
    return ResponseEntity.ok(avatarService.listWorkspaceAvatars());
  }

  /**
   * 본인 비밀번호 변경. WP-566: 바꾸면 다른 기기·브라우저 세션의 refresh 가 모두 폐기되므로, 바꾼 브라우저 세션에는 새 refresh 쿠키를 실어 로그인이
   * 이어지게 한다.
   */
  @PutMapping("/me/password")
  @RequirePermission("user:write:self")
  public ResponseEntity<Void> changeMyPassword(
      Authentication authentication,
      @Valid @RequestBody ChangePasswordRequest request,
      HttpServletResponse response) {
    Long userId = (Long) authentication.getPrincipal();
    String refreshToken =
        userService.changePassword(
            userId,
            request.currentPassword(),
            request.newPassword(),
            AuthDetails.methodOf(authentication),
            // WP-3542: 끊긴 로그인의 최초 설정을 서비스가 가려낼 수 있게 세션 id 를 넘긴다.
            AuthDetails.sessionIdOf(authentication));
    if (refreshToken != null) {
      response.addHeader(
          HttpHeaders.SET_COOKIE, refreshTokenCookies.issue(refreshToken).toString());
    }
    return ResponseEntity.noContent().build();
  }

  /**
   * 사용자 목록/검색. 정렬은 정확 일치 → 이름 → id 순이다(모든 호출자 공통). 각 행에 역할 이름(roles)을 싣고 {@code roleId} 로 거를 수
   * 있다(WP-2633). {@code kind} 미지정 시 HUMAN 만 노출(설정 > 사용자 관리 기존 동작 유지). DM 수신자 검색·멘션 등 에이전트를 포함해야 하는
   * 화면은 {@code kind=AGENT} 또는 {@code kind=ALL} 을 명시적으로 넘긴다(#691).
   */
  @GetMapping
  @RequirePermission("user:read")
  public ResponseEntity<PageResponse<UserListItemResponse>> getUsers(
      @RequestParam(required = false) String search,
      @Min(value = 0, message = "page는 0 이상이어야 합니다") @RequestParam(defaultValue = "0") int page,
      // 한 번에 받는 양 상한(WP-644) — 구성원 목록(WP-552)과 같은 100. 상한이 없어 size=999999 로 수십만 행을 끌어올 수 있었다.
      @Min(value = 1, message = "size 는 1~100 이어야 합니다")
          @Max(value = 100, message = "size 는 1~100 이어야 합니다")
          @RequestParam(defaultValue = "20")
          int size,
      @jakarta.validation.constraints.Pattern(
              regexp = "HUMAN|AGENT|ALL",
              message = "kind는 HUMAN, AGENT, ALL 중 하나여야 합니다")
          @RequestParam(defaultValue = "HUMAN")
          String kind,
      // 역할 필터(WP-2633) — 그 역할을 가진 사람만. 설정 › 구성원 목록의 「역할」 필터가 보낸다.
      @RequestParam(required = false) Long roleId) {
    PageResponse<UserListItemResponse> users =
        userService.getUserList(search, page, size, kind, roleId);
    return ResponseEntity.ok(users);
  }

  @GetMapping("/{id}")
  @RequirePermission("user:read")
  public ResponseEntity<UserDetailResponse> getUserById(@PathVariable Long id) {
    UserDetailResponse user = userService.getUserById(id);
    return ResponseEntity.ok(user);
  }

  @PutMapping("/{id}/roles")
  @RequireWebSession
  @RequirePermission("role:assign")
  public ResponseEntity<Void> setUserRoles(
      Authentication authentication,
      @PathVariable Long id,
      @Valid @RequestBody SetRolesRequest request) {
    Long callerId = (Long) authentication.getPrincipal();
    userService.setUserRoles(id, request.roleIds(), callerId, request.expectedRoleIds());
    return ResponseEntity.noContent().build();
  }

  /**
   * 구성원 정지·활성화. WP-3587: 활성화는 닫아 둔 접근을 다시 여는 동작이라 살아 있는 웹 로그인 세션에서만 받는다(끊긴 로그인 401, 개인 API 토큰·AI 키
   * 403). 정지는 접근을 줄일 뿐이라 개인 API 토큰으로도 되게 둔다(WP-1718 기준) — 본문 값에 따라 갈리므로 {@code @RequireWebSession}
   * 을 붙이지 않고 여기서 검사한다.
   */
  @PutMapping("/{id}/active")
  @RequirePermission("user:write")
  public ResponseEntity<Void> setUserActive(
      Authentication authentication,
      @PathVariable Long id,
      @Valid @RequestBody SetActiveRequest request) {
    // WP-567: 정지·복구 감사 로그의 행위자.
    Long callerId = (Long) authentication.getPrincipal();
    if (request.active()) {
      webSessionGuard.require(authentication);
    }
    userService.setUserActive(id, request.active(), callerId, request.expectedActive());
    return ResponseEntity.noContent().build();
  }
}
