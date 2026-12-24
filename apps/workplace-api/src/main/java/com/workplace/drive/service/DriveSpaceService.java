package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.drive.dto.DriveMemberResponse;
import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNameDuplicatedException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveSpaceMemberRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 드라이브 공간/멤버. 소유자는 생성 시 OWNER 멤버로 등록되어 권한이 멤버십으로 일원화된다. */
@Service
@RequiredArgsConstructor
public class DriveSpaceService {
  private final DriveSpaceRepository spaces;
  private final DriveSpaceMemberRepository members;
  private final DrivePermissions perms;
  private final DriveFolderRepository folders;
  private final com.workplace.drive.repository.DriveFileRepository files;
  private final com.workplace.drive.repository.DriveFileVersionRepository versions;
  private final MembershipGuard membershipGuard;

  /** 스페이스·멤버 변경 resource.changed 발행(WP-63). */
  private final DriveChangeNotifier notifier;

  /** 개인 공간을 보장(없으면 생성). 멱등. */
  @Transactional
  public DriveSpaceResponse ensurePersonalSpace(long userId) {
    long spaceId =
        spaces
            .findPersonalSpaceId(userId)
            .orElseGet(
                () -> {
                  long id = spaces.insert("PERSONAL", "내 드라이브", userId);
                  members.add(id, userId, "OWNER");
                  return id;
                });
    return spaces
        .findForUser(spaceId, userId)
        .orElseThrow(() -> new DriveSpaceNotFoundException(spaceId));
  }

  /**
   * 독립 팀 공간 생성. 생성자가 OWNER. 이름은 만드는 사람이 볼 수 있는(멤버인) TEAM 공간과 겹칠 수 없다(#696 의 "컨테이너류 이름은 식별자" 정책을
   * WP-693 에서 볼 수 있는 범위로 좁힘 — 채널 WP-590 처럼 볼 수 없는 공간 존재를 숨기려고).
   */
  @Transactional
  public DriveSpaceResponse createTeamSpace(long callerId, String name) {
    // 워크스페이스가 정해지지 않은 세션은 공간을 둘 곳이 없다(WP-804) — tenant_id 없이 insert 해 500 이 나던 것을 한국어 403 으로 답한다.
    if (TenantContext.get() == null) {
      throw new DriveForbiddenException("워크스페이스를 고른 뒤에 드라이브 공간을 만들 수 있습니다");
    }
    // 같은 이름의 동시 생성·이름 변경과 차례를 세운 뒤 검사한다(WP-772 — 유니크 인덱스가 없어 검사만으로는 동시 요청이 모두 통과했다).
    spaces.lockTeamSpaceName(name);
    if (spaces.existsVisibleTeamSpaceName(name, callerId, null)) {
      throw new DriveSpaceNameDuplicatedException(name);
    }
    long id = spaces.insert("TEAM", name, callerId);
    members.add(id, callerId, "OWNER");
    notifier.spaceChanged(OP_CREATED, id, callerId, Set.of());
    return spaces.findForUser(id, callerId).orElseThrow(() -> new DriveSpaceNotFoundException(id));
  }

  /** 내 공간 목록(개인 자동생성 보장 + 멤버 팀). */
  @Transactional
  public List<DriveSpaceResponse> listMySpaces(long userId) {
    // 워크스페이스가 정해지지 않은 세션(정지된 구성원 로그인·SSO 선택 전 등)에는 개인 공간을 만들 곳이 없다(WP-804) — 만들려 하면 tenant_id
    // 없이 insert 해 500 이 났다. 같은 세션의 메시징·알림 목록처럼 빈 목록으로 답한다.
    if (TenantContext.get() == null) {
      return List.of();
    }
    ensurePersonalSpace(userId);
    return spaces.findMySpaces(userId);
  }

  @Transactional(readOnly = true)
  public DriveSpaceResponse getSpace(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "VIEWER");
    return spaces
        .findForUser(spaceId, callerId)
        .orElseThrow(() -> new DriveSpaceNotFoundException(spaceId));
  }

  @Transactional(readOnly = true)
  public List<DriveMemberResponse> listMembers(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "VIEWER");
    return members.listMembers(spaceId);
  }

  /**
   * 멤버 추가. OWNER 권한 필요. 대상이 현재 테넌트의 활성 멤버가 아니면 거부한다 — 테넌트 경계를 넘는 드라이브 공간 멤버십 등록 차단 (messaging
   * ChannelMemberService.add() 와 동일 정책, #713).
   */
  @Transactional
  public void addMember(long callerId, long spaceId, long userId, String role) {
    perms.requireTeamOwner(spaceId, callerId);
    perms.validateRole(role);
    if (membershipGuard.isForeignUser(userId)) {
      throw new DriveForbiddenException(spaceId, userId);
    }
    // 공간 행을 소유자 행보다 먼저 쥔다(WP-3403) — 멤버 행의 외래 키가 잡는 공간 행 잠금이 소유자 행 뒤에 오면 영구 삭제(공간 행 → 멤버 행)와 교착한다.
    perms.lockSpaceForInsert(spaceId);
    List<Long> owners = perms.lockOwnersAndRecheck(spaceId, callerId);
    // 추가는 이미 멤버면 역할을 덮어쓰는 업서트라, 마지막 OWNER 강등도 역할 변경과 같은 가드를 거친다(WP-557).
    if (!"OWNER".equals(role)) requireAnotherOwner(spaceId, owners, userId);
    members.add(spaceId, userId, role);
    notifier.spaceChanged(OP_UPDATED, spaceId, callerId, Set.of());
  }

  @Transactional
  public void changeRole(long callerId, long spaceId, long userId, String role) {
    perms.requireTeamOwner(spaceId, callerId);
    perms.validateRole(role);
    // 소유자 행을 잠근 뒤 권한을 다시 확인한다(WP-3403).
    List<Long> owners = perms.lockOwnersAndRecheck(spaceId, callerId);
    // 멤버가 아니면 바꿀 행이 없다 — 0행 UPDATE 를 성공(204)으로 돌려주지 않고 거절한다(WP-667). 직접 멤버 행만 본다 — 조직도 부서로만
    // 들어온 사람(WP-1056)도 바꿀 직접 행이 없다.
    if (members.findDirectRole(spaceId, userId).isEmpty()) {
      throw new com.workplace.drive.exception.DriveSpaceMemberNotFoundException();
    }
    if (!"OWNER".equals(role)) requireAnotherOwner(spaceId, owners, userId);
    members.changeRole(spaceId, userId, role);
    notifier.spaceChanged(OP_UPDATED, spaceId, callerId, Set.of());
  }

  @Transactional
  public void removeMember(long callerId, long spaceId, long userId) {
    perms.requireTeamOwner(spaceId, callerId);
    List<Long> owners = perms.lockOwnersAndRecheck(spaceId, callerId);
    requireAnotherOwner(spaceId, owners, userId);
    members.remove(spaceId, userId);
    // 제거된 멤버는 커밋 후 명단에 없으므로 extra 로 넘겨 목록에서 사라지게 한다.
    notifier.spaceChanged(OP_UPDATED, spaceId, callerId, List.of(userId));
  }

  /**
   * 대상이 OWNER 이고 마지막 OWNER 면 제거·강등을 거부한다(WP-496) — 빠지면 멤버 관리·편집을 할 사람이 없는 공간이 남고, 공간 이름도 묶인다. 대상이
   * OWNER 가 아니면(또는 다른 OWNER 가 있으면) 그대로 진행한다.
   *
   * @param lockedOwners 호출 쪽이 잠근 소유자 id — 잠근 집합으로 판정해야 두 소유자가 동시에 스스로 빠져도 소유자 0명이 되지 않는다(WP-788)
   */
  private void requireAnotherOwner(long spaceId, List<Long> lockedOwners, long userId) {
    if (lockedOwners.contains(userId) && lockedOwners.size() <= 1) {
      throw new com.workplace.drive.exception.DriveLastOwnerException(spaceId);
    }
  }

  /**
   * TEAM 공간 이름 변경. OWNER 전용. 바꾸는 사람이 볼 수 있는 다른 TEAM 공간과 이름이 겹치면 차단(#696·WP-693). 잠금을 기다리는 사이 소유자에서
   * 빠졌으면 거절하고, 먼저 지워졌으면 404(WP-3403).
   */
  @Transactional
  public DriveSpaceResponse renameTeamSpace(long callerId, long spaceId, String name) {
    perms.requireTeamOwner(spaceId, callerId);
    spaces.lockTeamSpaceName(name); // WP-772 — 만들기와 같은 이름 잠금
    // 이름 잠금 → 공간 행 → 소유자 행 순으로 쥔 뒤 권한을 다시 확인한다(WP-3403).
    if (!spaces.lockForRename(spaceId)) {
      throw new DriveSpaceNotFoundException(spaceId);
    }
    perms.lockOwnersAndRecheck(spaceId, callerId);
    if (spaces.existsVisibleTeamSpaceName(name, callerId, spaceId)) {
      throw new DriveSpaceNameDuplicatedException(name);
    }
    spaces.rename(spaceId, name);
    notifier.spaceChanged(OP_UPDATED, spaceId, callerId, Set.of());
    return spaces
        .findForUser(spaceId, callerId)
        .orElseThrow(() -> new DriveSpaceNotFoundException(spaceId));
  }

  /**
   * TEAM 공간 즉시 하드삭제. OWNER 전용. 내용물(폴더/파일)이 있어도 통째 삭제한다. 잠금을 기다리는 사이 소유자에서 빠졌으면 거절하고, 먼저 지워졌으면
   * 404(WP-3403).
   *
   * <p>행 삭제 전 blob(현재 파일 + 전 버전)을 만료해 FileCleanupService 가 바이트를 회수하고, drive_space 행 삭제로
   * 멤버/폴더/파일/버전이 FK CASCADE 로 정리된다. 수집 SELECT 가 같은 tx 안에 있어야 RLS GUC 가 주입돼 fail-closed 누수가 없다.
   */
  @Transactional
  public void deleteTeamSpace(long callerId, long spaceId) {
    perms.requireTeamOwner(spaceId, callerId); // 권한 없는 사람이 잠금을 기다리거나 쥐지 않게 먼저 거른다.
    if (!lockForPurge(spaceId)) {
      throw new DriveSpaceNotFoundException(spaceId);
    }
    perms.lockOwnersAndRecheck(spaceId, callerId);
    purgeLocked(spaceId, callerId);
  }

  /**
   * 공간 영구 삭제(권한 확인 없음) — 채널 삭제에 따른 연동 공간 삭제(WP-525)용. 공간이 이미 없으면 아무것도 하지 않는다(채널 삭제는 성공해야 한다,
   * WP-3403). 권한·유형 확인은 호출측 책임.
   */
  @Transactional
  public void purgeSpace(long spaceId, long actorId) {
    if (lockForPurge(spaceId)) {
      purgeLocked(spaceId, actorId);
    }
  }

  /** 영구 삭제 전 잠금 — 구조 잠금 → 공간 행. 잠긴 공간이 있으면 true. */
  private boolean lockForPurge(long spaceId) {
    // 폴더 구조를 바꾸는 쓰기와는 구조 잠금으로 차례를 정한다(WP-3382) — 그 쓰기들은 폴더·파일 행을 여럿 잠그므로, 연쇄 삭제와 겹치면 교착한다.
    // 순서는 구조 잠금 → 공간 행이다(공간 이동·폴더 복사와 같은 순서).
    folders.lockSpaceTree(spaceId);
    // 진행 중인 공간 간 이동이 끝난 뒤 파일을 모은다(WP-3316) — 먼저 모으면 빠져나간 파일의 blob 까지 만료한다. 공간 행을 참조 잠금한 새 행·새
    // 버전 쓰기도 기다린다(WP-3337·WP-3382) — 먼저 모으면 그 blob 이 만료되지 않고 남는다.
    return spaces.lockForUpdate(spaceId);
  }

  /** 영구 삭제 본체 — {@link #lockForPurge} 뒤에만 부른다. 파일·버전 blob 을 만료 표시하고 공간 행을 지운다(나머지 행은 cascade). */
  private void purgeLocked(long spaceId, long actorId) {
    // 하드삭제 cascade 로 멤버 행(직접·부서)이 사라지므로 삭제 전에 실효 멤버 명단(부서 구성원 포함, WP-1056)을 확보한다. 공간 행을 쥔 뒤라 새
    // 멤버 행은 외래 키 잠금에서 막혀 이 명단이 마지막이다(WP-3403).
    List<Long> before = members.audienceUserIds(spaceId);
    // 현재 file 과 전 버전 blob 을 한 집합으로 모아 한 번에 만료(같은 id 가 양쪽에 있으므로 중복 제거).
    var fileIds = new HashSet<Long>(files.allFileIdsInSpace(spaceId));
    fileIds.addAll(versions.fileIdsForSpace(spaceId));
    files.expireFiles(fileIds);
    spaces.deleteSpace(spaceId);
    notifier.spaceChanged(OP_DELETED, spaceId, actorId, before);
  }
}
