package com.workplace.wiki.service;

import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.repository.WikiSpaceMemberGroupRepository;
import com.workplace.wiki.repository.WikiSpaceRepository;
import java.util.stream.LongStream;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 노트를 바꾸는 경로가 함께 쓰는 「권한 행을 잠그는」 순서(WP-3489·WP-3498). 잠금 순서는 조직도 트리 공유 락(WP-3497) → 호출자
 * 소속(membership) 행 FOR SHARE(WP-3512) → 스페이스 트리 락(id 순) → 공간 행 KEY SHARE(id 순) → 스페이스 id 순으로 [부서 행
 * FOR SHARE → 호출자 직접 멤버 행 FOR SHARE]({@link WikiPermissions#lockMembership}) 이고, 공유 행·노트 행은 부르는 쪽이
 * 그 뒤에 잠근다. 저장({@link WikiShareAccess#lockForEdit})은 저장끼리 줄 서지 않게 소속 행·스페이스 트리 락 없이 조직도 트리 공유 락 →
 * 공간·부서·멤버 행 → 토큰의 공유 행 FOR SHARE → 노트 행만 쓴다(WP-3525). 잠금은 트랜잭션 끝까지 남으므로 반드시 트랜잭션 안에서 부른다.
 *
 * <p>조직도 트리 락을 잡는 경로에서 그것이 맨 앞이어야 하는 까닭: 조직도 변경은 그 배타 락을 쥔 채 커밋 직전에 공유 행, 프로젝트·공간·부서 행을 잠근다. 노트 쪽이
 * 그중 하나라도 쥐고 조직도 락을 기다리면 교착한다.
 *
 * <p>소속 행이 그다음이어야 하는 까닭: 구성원 정지는 그 행을 쥔 채 커밋 직전에 프로젝트·공유 행을 잠근다. 노트 쪽이 그중 하나라도 쥐고 소속 행을 기다리면 교착한다.
 * 잠가 읽어야 겹친 정지를 기다려 거절하고, 이쪽이 먼저면 정지가 기다렸다가 이 공유까지 해제한다.
 *
 * <p>공간의 사람 멤버·부서 행을 바꾸거나 팀 공간을 지우는 쪽({@link #lockForMemberChange})도 같은 순서의 앞부분에 선다(WP-3512) — 조직도
 * 공유 락으로 부서를 떠나는 변경과, 소속 행으로 호출자의 정지와, 스페이스 트리 락으로 노트 쓰기 및 다른 멤버 변경과 줄 선다.
 *
 * <p>AI 에이전트 삭제({@code UserService#deleteAgent})는 조직도 락·스페이스 트리 락 없이 그 에이전트의 소속 행 FOR UPDATE → 멤버 행
 * → 공유 행 순으로 잠근다(WP-3512). 소속 행이 먼저라야 그 에이전트의 노트 쓰기와 교착하지 않는다 — 삭제 끝의 CASCADE 가 소속 행을 지운다.
 */
@Component
@RequiredArgsConstructor
class WikiEditorLocks {
  private final WikiPageRepository pages;
  private final WikiSpaceRepository spaces;
  private final WikiSpaceMemberGroupRepository groups;
  private final WikiPermissions perms;
  private final MembershipGuard memberships;

  /**
   * 스페이스들을 잠그고 호출자가 모두에서 EDITOR 이상인지 잠근 뒤의 역할로 판정한다. 락을 기다리기 전의 권한 확인은 부르는 쪽이 한다 — 권한 없는 사람이 락 대기열에
   * 서지 않게.
   *
   * <p>공간 행을 멤버 행보다 먼저 잠근다 — 스페이스 삭제는 공간 행 → 멤버 행 순이라, 멤버 행을 쥔 채 FK 로 공간 행을 기다리면 교착한다.
   */
  void lockSpaces(long callerId, long... spaceIds) {
    lockCaller(callerId);
    pages.lockSpaceTrees(spaceIds);
    lockRows(callerId, spaceIds);
  }

  /**
   * 노트가 지금 있는 스페이스를 잠그고 편집 권한을 판정한다. 역할 판정은 멤버 행을 잠근 <b>뒤</b> 읽은 값으로 한다:
   *
   * <ul>
   *   <li>조직도에서 부서를 떠나는 변경(구성원 빼기·부서 옮기기·삭제)과의 경합(WP-3497) — 조직도 트리 락을 맨 앞에서 잡아, 그 커밋을 기다린 뒤의 트리로
   *       판정한다. 이쪽이 먼저면 조직도 변경이 기다렸다가 커밋 직전 정리에서 이 공유까지 본다.
   *   <li>스페이스 사이 이동과의 경합(WP-3458) — 이동이 맨 먼저 잡는 트리 락을 여기서도 맨 먼저 잡아 완전히 줄 선다. 이동이 먼저면 옮겨진 뒤의 스페이스
   *       권한으로 판정하고, 이쪽이 먼저면 이동이 그 커밋을 기다린다(공유는 함께 옮기거나 해제하고, 삭제된 노트는 없는 것으로 끝난다). 권한 없는 사람은 락을
   *       기다리기 전에 거절한다.
   *   <li>강등·제거와의 경합 — 커밋 전 강등이 있으면 그 커밋을 기다려 바뀐 역할로 판정한다(잠그기 전에 읽으면 옛 역할로 통과해 강등이 정리하지 못한 공유가
   *       남는다). 역할 변경(멤버 행 → 공유 행, {@code WikiSpaceService#changeRole})과 같은 순서라 교착이 없다.
   *   <li>스페이스 삭제와의 경합 — 삭제(공간 FOR UPDATE → 공유 → 페이지)와 첫 공유 저장(공유 INSERT 의 FK 가 뒤늦게 공간 KEY SHARE)이
   *       서로 기다리던 교착을 공간 잠금을 행 잠금 중 맨 앞에 둬 없앤다.
   * </ul>
   *
   * @return 노트의 스페이스 id
   * @throws WikiPageNotFoundException 없는 노트
   * @throws WikiConflictException 기다리는 사이 옮겨졌는데 새 스페이스의 트리 락을 바로 잡지 못했다(409 — 다시 시도)
   */
  long lockPage(long callerId, long pageId) {
    // 권한 없는 사람은 락을 기다리지 않는다.
    long spaceId = spaceOf(pageId);
    perms.requireRole(spaceId, callerId, "EDITOR");
    lockCaller(callerId);
    pages.lockSpaceTree(spaceId);
    long current = spaceOf(pageId);
    if (current != spaceId) {
      perms.requireRole(current, callerId, "EDITOR");
      // 옛 스페이스 락을 쥔 채라 기다리면 이동(id 순)과 교착할 수 있다 — 시도만 한다.
      if (!pages.tryLockSpaceTree(current) || spaceOf(pageId) != current) {
        throw new WikiConflictException(pageId);
      }
    }
    lockRows(callerId, current);
    return current;
  }

  /**
   * 공간의 사람 멤버·부서 행을 바꾸거나 팀 공간을 지우기 전의 잠금 — 조직도 공유 락 → 호출자 소속 행 → 스페이스 트리 락. 권한을 거두는 두 변경이 서로의 커밋 전
   * 상태를 보고 둘 다 「아직 편집자」로 판정하면 공유가 남으므로, 나중 변경이 앞 변경의 커밋을 기다리게 한다(WP-3512). 공간 행·멤버 행보다 앞이어야 하니 다른
   * 잠금보다 먼저 부른다.
   *
   * <p>OWNER 가 아닌 사람은 락을 기다리기 전에 거절하고, 기다리는 사이 정지됐거나 소유자가 아니게 됐을 수 있어 잠근 뒤 다시 확인한다.
   */
  void lockForMemberChange(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "OWNER");
    lockCaller(callerId);
    pages.lockSpaceTree(spaceId);
    perms.requireRole(spaceId, callerId, "OWNER");
  }

  /**
   * 잠금 순서의 맨 앞 두 단계 — 조직도 공유 락 → 호출자 소속 행 잠금(WP-3512). 다른 잠금(프로젝트 락 등)을 먼저 잡는 경로는 그보다 앞에서 이것을 부른다.
   * 조직도 공유 락끼리(노트 쓰기·멤버 변경)는 기다리지 않고 조직도 변경과만 줄 선다(WP-3497). 남의 정지와는 서로 다른 행이라 기다리지 않는다.
   *
   * @throws WikiForbiddenException 정지됐거나 이 워크스페이스 소속이 없는 호출자
   */
  void lockCaller(long callerId) {
    lockDepartments();
    if (!memberships.lockActive(callerId)) {
      throw new WikiForbiddenException("이 워크스페이스의 활성 구성원만 노트를 바꿀 수 있습니다");
    }
  }

  /** 조직도 트리 공유 락(WP-3497) — 커밋 전인 부서 이탈을 기다린다. 다른 행·트리 잠금보다 먼저 잡는다. */
  void lockDepartments() {
    groups.lockDepartmentTreeShared(TenantContext.require());
  }

  /** 한 스페이스의 공간 행과 호출자 멤버 행을 잠근다(WP-3498). 판정하지 않는다 — 부르는 쪽이 잠근 뒤에 한다. */
  void lockMembership(long callerId, long spaceId) {
    spaces.lockForKeyShare(spaceId);
    perms.lockMembership(spaceId, callerId);
  }

  /**
   * {@link #lockMembership} 을 기다리지 않고 시도한다 — 노트 행을 쥔 채 기다리면 스페이스 삭제와 교착한다.
   *
   * @return 모두 잠갔으면 true
   */
  boolean tryLockMembership(long callerId, long spaceId) {
    return spaces.tryLockForKeyShare(spaceId) && perms.tryLockMembership(spaceId, callerId);
  }

  /** 트리 락 다음의 행 잠금 — 공간 행을 모두 잠근 뒤(id 순, 중복 없이) 스페이스마다 멤버 행을 잠가 판정한다. */
  private void lockRows(long callerId, long... spaceIds) {
    long[] ordered = LongStream.of(spaceIds).distinct().sorted().toArray();
    for (long spaceId : ordered) {
      spaces.lockForKeyShare(spaceId);
    }
    for (long spaceId : ordered) {
      perms.requireRoleLocked(spaceId, callerId, "EDITOR");
    }
  }

  /** 페이지가 지금 있는 스페이스 — 지워졌으면 없는 노트(404). */
  private long spaceOf(long pageId) {
    return pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
  }
}
