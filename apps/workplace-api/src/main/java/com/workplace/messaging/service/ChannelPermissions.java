package com.workplace.messaging.service;

import com.workplace.global.security.PermissionChecker;
import com.workplace.messaging.exception.ChannelForbiddenException;
import com.workplace.messaging.exception.ChannelNotFoundException;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 채널 권한 판정 일원화. 채널 역할(OWNER/ADMIN/MEMBER) + 시스템 ADMIN 오버라이드.
 *
 * <p>시스템 ADMIN 오버라이드는 DM 에는 통하지 않는다(WP-3526) — 참여자만의 대화라 비참여 ADMIN 은 다른 비멤버처럼 404, 참여 중인 ADMIN 은 다른
 * 참여자처럼 403 이다.
 *
 * <p>비공개 채널 비멤버는 존재 은닉을 위해 404(ChannelNotFoundException)로 처리한다.
 */
@Component
@RequiredArgsConstructor
public class ChannelPermissions {

  private final ChannelRepository channelRepo;
  private final ChannelMemberRepository memberRepo;
  private final PermissionChecker permissionChecker;

  /** 시스템 ADMIN 여부. */
  private boolean isSystemAdmin(long userId) {
    return permissionChecker.userHasRole(userId, "ADMIN");
  }

  /**
   * 멤버 접근 보장. 멤버면 통과. 비멤버일 때: 공개 채널은 호출처가 별도 처리하도록 false 반환이 아니라, 여기서는 "멤버여야 하는 동작" 전용이므로 비공개·공개 모두
   * 비멤버면 차단한다. 단 존재 은닉을 위해 비공개·비멤버는 404, 공개·비멤버는 403(ChannelNotMember 는 호출처에서 사용) — 여기선 비공개 404 처리.
   */
  public void requireMember(long channelId, long userId) {
    if (memberRepo.isMember(channelId, userId)) return;
    // 비멤버 — 비공개면 존재 은닉(404), 공개면 채널 없음과 구분되도록 동일하게 404 로 은닉하지 않고
    // 채널이 존재하면 ChannelNotFound 가 아닌 NotMember 의미가 필요하나, requireMember 사용처는
    // 비공개 상세/메시지뿐이므로 404 로 은닉한다.
    throw new ChannelNotFoundException(channelId);
  }

  /**
   * 채널 내용(메시지·스레드·첨부·반응자)을 읽을 수 있는지(멤버 목록은 더 넓은 {@link #canListMembers}) — 멤버, 또는 보관된 공개 채널이면
   * 워크스페이스 구성원 누구나(WP-621). 보관된 공개 채널은 원래 누구나 들어와 읽던 대화의 기록이라, 나간 사람·처음 보는 사람도 읽기 전용으로 본다(쓰기는 각 쓰기
   * 경로의 보관 검사가 막는다). 비공개 채널·DM 은 보관돼도 멤버만.
   */
  public boolean canRead(long channelId, long userId) {
    return memberRepo.isMember(channelId, userId) || channelRepo.isArchivedPublicChannel(channelId);
  }

  /**
   * 멤버 목록을 볼 수 있는지 — 멤버 또는 공개 채널의 누구나({@link #canRead} 의 보관된 공개 채널 열람도 여기 포함된다). 공개 채널은 누구나 참여할 수
   * 있어 참여 전에도 명단을 보여 준다(WP-2453). 비공개 채널·DM 비멤버는 그대로 거절돼 존재가 숨겨진다 — DM 은 공개 범위 값과 상관없이 종류로 거른다. 메시지
   * 읽기 권한({@link #canRead})은 바꾸지 않는다.
   */
  public boolean canListMembers(long channelId, long userId) {
    return memberRepo.isMember(channelId, userId) || channelRepo.isPublicChannel(channelId);
  }

  /**
   * 이 채널에서 시스템 ADMIN 우회가 통하는지 — 시스템 ADMIN 이고 DM 이 아닐 때만(WP-3526, 남의 대화를 지우거나 바꾸지 못하게). ADMIN 여부를 먼저
   * 물어 일반 사용자 경로에 쿼리를 더하지 않는다.
   */
  private boolean hasAdminOverride(long channelId, long userId) {
    return isSystemAdmin(userId) && !"DM".equals(channelRepo.findKind(channelId));
  }

  /** 관리 권한(OWNER/ADMIN, DM 이 아니면 시스템 ADMIN 도) 보장. */
  public void requireManage(long channelId, long userId, String action) {
    if (hasAdminOverride(channelId, userId)) return;
    String role = memberRepo.findRole(channelId, userId).orElse(null);
    if ("OWNER".equals(role) || "ADMIN".equals(role)) return;
    throw denied(channelId, userId, role, action);
  }

  /** 소유자 권한(OWNER, DM 이 아니면 시스템 ADMIN 도) 보장. */
  public void requireOwner(long channelId, long userId, String action) {
    if (hasAdminOverride(channelId, userId)) return;
    String role = memberRepo.findRole(channelId, userId).orElse(null);
    if ("OWNER".equals(role)) return;
    throw denied(channelId, userId, role, action);
  }

  /**
   * 권한 부족 예외. 비공개 채널(DM 포함)의 비멤버에게는 없는 채널과 같은 404 를 돌려 존재를 숨긴다(WP-511 — 403/404 차이로 비공개 채널 id 를 알아낼
   * 수 있었다). 멤버이거나 공개 채널이면 403.
   */
  private RuntimeException denied(long channelId, long userId, String role, String action) {
    if (isHiddenFrom(channelId, role)) {
      return new ChannelNotFoundException(channelId);
    }
    return new ChannelForbiddenException(channelId, userId, action);
  }

  /**
   * 이 역할(null = 비멤버)의 호출자에게 채널 존재를 숨겨야 하는지 — 비멤버 + 공개 채널 아님(비공개·DM). {@link #denied} 와 나가기가 같은 판정을
   * 쓰도록 한 곳에 모았다(WP-1402).
   */
  private boolean isHiddenFrom(long channelId, String role) {
    return role == null && !"PUBLIC".equals(channelRepo.findVisibility(channelId));
  }

  /**
   * 비공개 채널(DM 포함)의 비멤버면 없는 채널과 같은 404 를 던진다. 던지지 않으면 호출자는 멤버이거나 공개 채널 비멤버이거나 (DM 이 아닌 채널의) 시스템
   * ADMIN 이다. 나가기가 비공개 채널 비멤버에게 멱등 204 를 돌려 채널 id 존재가 드러나던 것을 막는다(WP-1402). 시스템 ADMIN 은 {@link
   * #requireManage} 등 다른 경로에서도 비공개 채널을 볼 수 있으므로 숨기지 않는다(DM 은 예외 — {@link #hasAdminOverride},
   * WP-3526). 가려질 때만 ADMIN 여부를 물어 평소 경로에 쿼리를 더하지 않는다.
   */
  public void hideIfInvisibleNonMember(long channelId, long userId, String role) {
    if (isHiddenFrom(channelId, role) && !hasAdminOverride(channelId, userId)) {
      throw new ChannelNotFoundException(channelId);
    }
  }

  /**
   * 시스템 ADMIN 보장(DM 은 ADMIN 이어도 거절, WP-3526). 거절은 다른 권한 검사와 같은 {@link #denied} 규칙을 따른다(WP-1419) —
   * 비공개 채널 비멤버에게는 없는 채널과 같은 404, 그 밖은 403. 그래서 채널 id 를 받는다.
   */
  public void requireSystemAdmin(long channelId, long userId, String action) {
    if (hasAdminOverride(channelId, userId)) return;
    throw denied(channelId, userId, memberRepo.findRole(channelId, userId).orElse(null), action);
  }

  /** caller 의 역할 조회(없으면 empty). */
  public Optional<String> roleOf(long channelId, long userId) {
    return memberRepo.findRole(channelId, userId);
  }
}
