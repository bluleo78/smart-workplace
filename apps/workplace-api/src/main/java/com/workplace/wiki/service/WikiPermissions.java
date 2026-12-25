package com.workplace.wiki.service;

import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiInvalidRoleException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiSpaceMemberGroupRepository;
import com.workplace.wiki.repository.WikiSpaceMemberRepository;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** 공간 역할 검증. 스페이스 실효 멤버십(직접 멤버 행 + 멤버로 둔 조직도 부서, WP-1052)만 사용(전역 RBAC 키 없음 — Drive 패턴). */
@Component
@RequiredArgsConstructor
public class WikiPermissions {
  private final WikiSpaceMemberRepository members;
  private final WikiSpaceMemberGroupRepository groups;

  private static final Map<String, Integer> RANK = Map.of("VIEWER", 1, "EDITOR", 2, "OWNER", 3);

  public void validateRole(String role) {
    if (!RANK.containsKey(role)) {
      throw new WikiInvalidRoleException(role);
    }
  }

  /**
   * 호출자가 공간 멤버이고 최소 역할 이상인지 검증. 멤버 아니면 NotFound(존재 은닉), 역할 미달이면 Forbidden.
   *
   * @return 호출자의 실제 역할
   */
  public String requireRole(long spaceId, long userId, String minRole) {
    String role =
        members
            .findRole(spaceId, userId)
            .orElseThrow(() -> new WikiSpaceNotFoundException(spaceId));
    if (!atLeast(role, minRole)) {
      throw new WikiForbiddenException(spaceId, userId);
    }
    return role;
  }

  /**
   * {@link #requireRole} 과 같되 {@link #lockMembership} 으로 잠근 뒤 읽는다(WP-579·WP-3489) — 커밋 전인 강등·제거가
   * 있으면 기다렸다가 바뀐 값으로 판정하고, 판정 뒤 트랜잭션이 끝날 때까지 끼어들지 못한다. 역할은 실효 역할(직접 + 조직도 부서, WP-1052)이다 — 부서로만
   * 편집자인 사람도 공유를 바꿀 수 있다.
   */
  public String requireRoleLocked(long spaceId, long userId, String minRole) {
    // 잠금을 먼저 잡는다 — 진행 중인 강등·제거가 있으면 그 커밋을 기다린 뒤 아래 실효 역할을 읽는다.
    lockMembership(spaceId, userId);
    return requireRole(spaceId, userId, minRole);
  }

  /**
   * 스페이스의 부서 행과 그 사람의 직접 멤버 행을 트랜잭션 끝까지 공유 잠금한다(FOR SHARE). 공유 잠금끼리는 부딪히지 않고, 진행 중인 강등·제거만 기다린다.
   *
   * <p>잠그는 순서는 부서 행 → 사람 행이다. 프로젝트 멤버 맞추기({@code ProjectNoteSpaceService#syncMembers})가 이 순서로 바꾸므로
   * 거꾸로 잠그면 서로 기다린다.
   *
   * <p>여기서 기다리는 것은 스페이스의 부서 행 변경까지다. 조직도에서 사람이 부서를 떠나는 변경(구성원 빼기·부서 옮기기·삭제)은 이 메서드가 기다리지 않으므로, 노트를
   * 바꾸는 쪽은 조직도 트리 락을 먼저 잡고 불러야 한다({@code WikiEditorLocks}, WP-3497·WP-3525) — 그러지 않으면 겹친 공유나 저장이 옛
   * 권한으로 남을 수 있다.
   */
  public void lockMembership(long spaceId, long userId) {
    groups.lockForShare(spaceId);
    members.findRoleForShare(spaceId, userId);
  }

  /**
   * {@link #lockMembership} 을 기다리지 않고 시도한다(WP-3498) — 노트 행을 쥔 채 부르는 쪽이 쓴다.
   *
   * @return 모두 잠갔으면 true
   */
  public boolean tryLockMembership(long spaceId, long userId) {
    return groups.tryLockForShare(spaceId) && members.tryLockForShare(spaceId, userId);
  }

  /** role 이 minRole 이상인지(VIEWER &lt; EDITOR &lt; OWNER). */
  static boolean atLeast(String role, String minRole) {
    return RANK.get(role) >= RANK.get(minRole);
  }

  /** 두 역할 중 높은 쪽 — 한쪽이 null(없음)이면 다른 쪽. 공유 판정이 멤버 역할과 공유 역할을 합칠 때 쓴다(WP-579). */
  static String higher(String a, String b) {
    if (a == null) return b;
    if (b == null) return a;
    return atLeast(a, b) ? a : b;
  }
}
