package com.workplace.drive.service;

import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveInvalidRoleException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.exception.DriveSpaceTypeNotEditableException;
import com.workplace.drive.repository.DriveSpaceMemberRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 공간 역할 검증. 실효 역할(직접 멤버 행 drive_space_member 와 멤버로 둔 조직도 부서 행 drive_space_member_group 중 가장 높은 것,
 * WP-1056) + drive_space(archived 확인) 사용.
 */
@Component
@RequiredArgsConstructor
public class DrivePermissions {
  private final DriveSpaceMemberRepository members;

  /** archived 여부 확인용 공간 저장소. */
  private final DriveSpaceRepository spaces;

  private static final Map<String, Integer> RANK = Map.of("VIEWER", 1, "EDITOR", 2, "OWNER", 3);

  /** 유효 역할 검증(요청 DTO 검증용). */
  public void validateRole(String role) {
    if (!RANK.containsKey(role)) {
      throw new DriveInvalidRoleException(role);
    }
  }

  /**
   * 호출자가 공간 멤버이고 최소 역할 이상인지 검증. 멤버가 아니면 NotFound(존재 은닉), 멤버지만 역할 미달이면 Forbidden.
   *
   * @return 호출자의 실제 역할
   */
  public String requireRole(long spaceId, long userId, String minRole) {
    String role = requireRoleEvenIfArchived(spaceId, userId, minRole);
    // 보관된 공간은 읽기전용 — 쓰기 역할(EDITOR 이상=RANK>VIEWER) 요구 시 차단.
    if (RANK.get(minRole) > RANK.get("VIEWER") && spaces.isArchived(spaceId)) {
      throw new DriveForbiddenException(spaceId, userId);
    }
    return role;
  }

  /**
   * 파일을 볼 수 있는지(스페이스 VIEWER 이상) 검증하되, 비멤버는 「공간 없음」 대신 「파일 없음」({@link DriveFileNotFoundException})으로
   * 돌려준다. 공간 없음과 파일 없음은 문구가 달라, 호출자가 파일 id 를 넣어 보는 것만으로 그 id 의 파일이 있는지 알 수 있었다(WP-1165 파일 카드 이름,
   * WP-1421 메시지·이슈 드라이브 링크). VIEWER 는 가장 낮은 역할이라 멤버이면 항상 통과하므로, 막히는 경우는 비멤버뿐이다.
   */
  public void requireFileViewer(long spaceId, long userId, long driveFileId) {
    requireFileRole(spaceId, userId, driveFileId, "VIEWER");
  }

  /**
   * 파일 id 로 들어오는 요청의 역할 검증. {@link #requireRole} 과 같되 비멤버의 「공간 없음」을 「파일 없음」으로 바꿔, 파일 id 를 넣어 보는
   * 것만으로 존재 여부가 새지 않게 한다(WP-1424). 멤버의 역할 부족·보관 공간 쓰기 403 은 그대로 둔다.
   *
   * @return 호출자의 실제 역할
   */
  public String requireFileRole(long spaceId, long userId, long driveFileId, String minRole) {
    return hidingNonMember(
        () -> requireRole(spaceId, userId, minRole),
        () -> new DriveFileNotFoundException(driveFileId));
  }

  /**
   * 폴더 id 로 들어오는 요청의 역할 검증 — {@link #requireFileRole} 의 폴더판. 비멤버의 「공간 없음」을 「폴더 없음」으로 바꿔, 폴더 id 를 넣어
   * 보는 것만으로 폴더가 있는지·어느 공간에 있는지 알 수 없게 한다(WP-3316, WP-3341). 멤버의 역할 부족·보관 공간 쓰기 403 은 그대로 둔다.
   *
   * @return 호출자의 실제 역할
   */
  public String requireFolderRole(long spaceId, long userId, long folderId, String minRole) {
    return hidingNonMember(
        () -> requireRole(spaceId, userId, minRole),
        () -> new DriveFolderNotFoundException(folderId));
  }

  /**
   * {@link #requireFileRole} 의 보관 공간 허용판 — 공유 링크 목록처럼 보관 공간에서도 봐야 하는 파일 범위 작업용(WP-1424, WP-526).
   */
  public String requireFileRoleEvenIfArchived(
      long spaceId, long userId, long driveFileId, String minRole) {
    return hidingNonMember(
        () -> requireRoleEvenIfArchived(spaceId, userId, minRole),
        () -> new DriveFileNotFoundException(driveFileId));
  }

  /**
   * 역할 검증을 돌리되 비멤버의 「공간 없음」을 호출 경로가 다루는 대상의 「없음」 예외로 바꾼다 — 파일·링크처럼 공간이 아닌 id 로 들어오는 요청이 없는 id 와 같은
   * 404 를 내 존재 여부가 새지 않게 하는 한 곳(WP-1424). 멤버의 역할 부족·보관 공간 403 은 그대로 둔다.
   *
   * @param roleCheck {@link #requireRole} 또는 {@link #requireRoleEvenIfArchived} 호출
   * @param hiddenAs 비멤버에게 대신 던질 「없음」 예외
   * @return 호출자의 실제 역할
   */
  public String hidingNonMember(
      Supplier<String> roleCheck, Supplier<? extends RuntimeException> hiddenAs) {
    try {
      return roleCheck.get();
    } catch (DriveSpaceNotFoundException e) {
      throw hiddenAs.get();
    }
  }

  /**
   * 주어진 공간 중 사용자가 볼 수 있는(어떤 역할이든 가진) 공간 — 보관 공간 포함, 판정은 {@link #requireRoleEvenIfArchived} 의 VIEWER
   * 와 같다. 여러 링크를 예외 없이 한 번에 가를 때 쓴다(WP-3317).
   */
  public Set<Long> viewableSpaceIds(long userId, Collection<Long> spaceIds) {
    return members.findMemberSpaceIds(spaceIds, userId);
  }

  /**
   * 보관 여부와 상관없이 역할만 검증. 공간 내용을 바꾸지 않고 바깥 노출을 줄이는 작업(공유 링크 목록·폐기)용 — 보관 공간이어도 이미 나간 링크는 끊을 수 있어야
   * 한다(WP-526).
   *
   * @return 호출자의 실제 역할
   */
  public String requireRoleEvenIfArchived(long spaceId, long userId, String minRole) {
    String role =
        members
            .findRole(spaceId, userId)
            .orElseThrow(() -> new DriveSpaceNotFoundException(spaceId));
    if (RANK.get(role) < RANK.get(minRole)) {
      throw new DriveForbiddenException(spaceId, userId);
    }
    return role;
  }

  /**
   * 공간에 새 행을 넣거나(WP-3337, 폴더·루트 업로드 링크 발급 포함) 여러 항목을 한꺼번에 바꾸는(WP-3382) 쓰기의 공간 행 선잠금 — 역할 확인 뒤,
   * 폴더·파일·링크 행을 잠그기 전에 부른다. 구조 잠금({@code lockSpaceTree})도 잡는 쓰기는 그 뒤에 부른다. 영구 삭제가 먼저였으면 그 끝을 기다린 뒤
   * 404.
   *
   * @throws DriveSpaceNotFoundException 공간이 지워짐
   */
  public void lockSpaceForInsert(long spaceId) {
    if (!spaces.lockForReference(spaceId)) {
      throw new DriveSpaceNotFoundException(spaceId);
    }
  }

  /**
   * 있는 파일에 새 버전을 더하거나 파일을 옮기거나 파일 지정 전송 링크를 발급하는 쓰기의 공간 행 선잠금(WP-3382) — 역할 확인 뒤, 폴더 행·할당량·파일·링크 행을
   * 잠그기 전에 부른다. 영구 삭제가 먼저였으면 그 끝을 기다린 뒤 404. 파일 id 로 들어온 요청이라 「공간 없음」이 아니라 「파일 없음」이다.
   *
   * @throws DriveFileNotFoundException 공간이 지워짐
   */
  public void lockSpaceOfFile(long spaceId, long driveFileId) {
    if (!spaces.lockForReference(spaceId)) {
      throw new DriveFileNotFoundException(driveFileId);
    }
  }

  /**
   * 소유자 전용 팀 공간 작업의 권한 확인 — OWNER 이고 TEAM 공간이어야 한다(WP-3403). 잠금은 잡지 않는다.
   *
   * @throws DriveSpaceNotFoundException 멤버가 아니거나 공간이 없음
   * @throws DriveForbiddenException 소유자가 아님
   */
  public void requireTeamOwner(long spaceId, long callerId) {
    requireRole(spaceId, callerId, "OWNER");
    requireTeamSpace(spaceId);
  }

  /**
   * 소유자 행을 잠근 뒤 소유자인지 다시 확인한다(WP-3403) — 앞서 잠금을 기다리는 사이 소유자에서 빠졌으면 거절한다. 공간 유형은 만든 뒤 바뀌지 않아 먼저 부른
   * {@link #requireTeamOwner} 로 충분하다. 이 잠금은 커밋까지 가므로 쥔 동안에는 아무도 호출자를 소유자에서 뺄 수 없다. 공간 행이 필요한 작업은 공간
   * 행 → 소유자 행 순으로 쥔다(거꾸로면 삭제와 교착한다).
   *
   * @return 잠근 소유자 id
   */
  public List<Long> lockOwnersAndRecheck(long spaceId, long callerId) {
    List<Long> owners = members.lockOwnerIds(spaceId);
    requireRole(spaceId, callerId, "OWNER");
    return owners;
  }

  /**
   * TEAM 공간이 아니면 거부(409) — PERSONAL("내 드라이브")/CHANNEL(채널 소유) 보호. rename·delete·사람 멤버 변경·부서 멤버
   * 변경(WP-1056)이 공유하는 단일 타입 가드. 개인 공간 멤버를 바꾸면 남에게 넘기거나 소유자가 빠져 영구히 열리지 않고, 채널 공간 멤버는 채널 멤버십을
   * 따른다(WP-495).
   */
  private void requireTeamSpace(long spaceId) {
    String type =
        spaces.findType(spaceId).orElseThrow(() -> new DriveSpaceNotFoundException(spaceId));
    if (!"TEAM".equals(type)) {
      throw new DriveSpaceTypeNotEditableException(spaceId, type);
    }
  }
}
