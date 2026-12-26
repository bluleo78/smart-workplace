package com.workplace.board.service;

import com.workplace.board.dto.BoardDetail;
import com.workplace.board.dto.BoardSummary;
import com.workplace.board.dto.DeleteBoardRequest;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.SaveBoardRequest;
import com.workplace.board.exception.BoardConflictException;
import com.workplace.board.exception.BoardNotFoundException;
import com.workplace.board.outbound.BoardChangeNotifier;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PersonRefs;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.MembershipGuard;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.SequencedMap;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 게시판 목록·상세·만들기·설정·삭제·알림 끄기. 권한 판정은 {@link BoardPermissions} 를 거친다. */
@Service
@RequiredArgsConstructor
public class BoardService {

  private final BoardRepository boards;
  private final PersonRefs people;
  private final BoardPermissions permissions;
  private final MembershipGuard membershipGuard;
  private final BoardAudit audit;
  private final BoardFileRepository files;
  private final BoardChangeNotifier changes;

  /** 내가 읽을 수 있는 게시판. */
  @Transactional(readOnly = true)
  public List<BoardSummary> list(long userId) {
    return boards.findReadable(userId, permissions.hasManagePermission(userId)).stream()
        .map(BoardRow::toSummary)
        .toList();
  }

  /** 게시판 상세(읽기 권한). */
  @Transactional(readOnly = true)
  public BoardDetail get(long userId, long boardId) {
    return detail(permissions.requireRead(boardId, userId));
  }

  /**
   * 게시판을 만든다. {@code board:manage} 는 컨트롤러가 확인한다. 관리자를 비우면 만든 사람이 관리자다. 만든 사람이 범위 밖이고 관리자도 아닐 수 있어
   * 응답은 읽기 확인 없이 만든다.
   */
  @Transactional
  public BoardDetail create(long userId, SaveBoardRequest req) {
    Targets targets = targets(req, Set.of(), Set.of());
    List<Long> adminIds = req.adminUserIds().isEmpty() ? List.of(userId) : req.adminUserIds();
    long boardId = boards.insert(req, targets.departmentId(), userId);
    boards.replaceTargets(boardId, adminIds, targets.memberIds(), targets.groupIds());
    audit.created(boardId, userId, req.name());
    changes.boardChanged(ResourceChangedEvent.OP_CREATED, boardId, userId, List.of());
    return saved(boardId, userId);
  }

  /**
   * 설정 저장(관리 권한). 연 때의 version 이 지금과 다르면 409 — 옛 화면의 저장이 남이 좁힌 범위를 되살리지 않게. 저장한 뒤 내가 관리자에서 빠지거나 범위
   * 밖이 될 수 있어 응답은 읽기 확인 없이 만든다.
   */
  @Transactional
  public BoardDetail update(long userId, long boardId, SaveBoardRequest req) {
    BoardRow current = lockManaged(boardId, userId);
    if (req.version() == null) {
      throw new IllegalArgumentException("게시판 버전이 필요합니다");
    }
    if (req.version() != current.version()) {
      throw new BoardConflictException();
    }
    if (req.adminUserIds().isEmpty()) {
      throw new IllegalArgumentException("게시판 관리자를 한 명 이상 지정해 주세요");
    }
    // 이미 그 역할로 있는 사람은 다시 확인하지 않는다 — 정지된 관리자·지정 사람이 있어도 설정을 저장할 수 있게. 다른 역할로 옮기는 것은 새로 지정이다.
    Targets targets = targets(req, boards.adminIds(boardId), boards.memberIds(boardId));
    // 범위를 좁혀 빠지는 사람도 신호를 받아야 하므로 쓰기 전 명단을 떠 둔다(WP-3633).
    List<Long> before = boards.audienceIds(boardId);
    boards.update(boardId, req, targets.departmentId(), current);
    boards.replaceTargets(boardId, req.adminUserIds(), targets.memberIds(), targets.groupIds());
    audit.updated(boardId, userId, req.name());
    changes.boardChanged(ResourceChangedEvent.OP_UPDATED, boardId, userId, before);
    return saved(boardId, userId);
  }

  /** 게시판 삭제(관리 권한) — 입력한 이름이 게시판 이름과 같아야 한다. */
  @Transactional
  public void delete(long userId, long boardId, DeleteBoardRequest req) {
    BoardRow row = lockManaged(boardId, userId);
    if (!row.name().equals(req.confirmName())) {
      throw new IllegalArgumentException("게시판 이름이 일치하지 않습니다");
    }
    // 지운 뒤에는 명단을 구할 수 없다(WP-3633).
    List<Long> before = boards.audienceIds(boardId);
    files.expireFilesOfBoard(boardId);
    boards.delete(boardId);
    audit.deleted(boardId, userId, row.name());
    changes.boardChanged(ResourceChangedEvent.OP_DELETED, boardId, userId, before);
  }

  /**
   * 관리 권한을 확인한 뒤 게시판 행을 잠그고 다시 읽는다. 권한 없는 요청(403)은 행을 잠그지 않는다. 잠금 뒤의 값으로 버전을 견줘야 동시에 온 두 저장 중 나중 것이
   * 앞의 결과를 보고 거절되고, 기다리는 사이 관리자에서 빠졌거나 게시판이 지워진 것도 걸러진다.
   */
  private BoardRow lockManaged(long boardId, long userId) {
    permissions.requireManage(boardId, userId);
    boards.lock(boardId);
    return permissions.requireManage(boardId, userId);
  }

  /** 이 게시판의 새 글 알림 끄기(읽을 수 있는 게시판만). */
  @Transactional
  public void mute(long userId, long boardId) {
    permissions.requireRead(boardId, userId);
    boards.mute(boardId, userId);
  }

  /** 알림 다시 켜기. */
  @Transactional
  public void unmute(long userId, long boardId) {
    permissions.requireRead(boardId, userId);
    boards.unmute(boardId, userId);
  }

  /** 범위에 맞게 걸러 낸 저장 대상 — 부서 범위가 아니면 departmentId 가 null, 지정 범위가 아니면 사람·부서가 비어 있다. */
  private record Targets(Long departmentId, List<Long> memberIds, List<Long> groupIds) {}

  /**
   * 요청의 범위 규칙과 대상(부서는 조직도 부서, 사람은 이 워크스페이스의 활성 구성원)을 확인한다. storedAdmins·storedMembers 는 이미 그 역할로 있어
   * 다시 확인하지 않는 사람이다.
   */
  private Targets targets(SaveBoardRequest req, Set<Long> storedAdmins, Set<Long> storedMembers) {
    Long departmentId = null;
    List<Long> memberIds = List.of();
    List<Long> groupIds = List.of();
    if ("DEPARTMENT".equals(req.scope())) {
      departmentId = req.departmentId();
      if (departmentId == null) {
        throw new IllegalArgumentException("부서를 골라 주세요");
      }
      requireDepartments(List.of(departmentId));
    } else if ("MEMBERS".equals(req.scope())) {
      memberIds = req.memberUserIds();
      groupIds = req.memberGroupIds();
      if (memberIds.isEmpty() && groupIds.isEmpty()) {
        throw new IllegalArgumentException("사람이나 부서를 한 명(곳) 이상 지정해 주세요");
      }
      requireDepartments(groupIds);
    }
    List<Long> added = new ArrayList<>(memberIds);
    added.removeAll(storedMembers);
    req.adminUserIds().stream().filter(id -> !storedAdmins.contains(id)).forEach(added::add);
    if (!added.isEmpty() && !membershipGuard.foreignUserIds(added).isEmpty()) {
      throw new IllegalArgumentException("이 워크스페이스의 구성원만 지정할 수 있습니다");
    }
    return new Targets(departmentId, memberIds, groupIds);
  }

  /** 모두 이 워크스페이스의 조직도 부서여야 한다(개인 그룹·없는 그룹은 400). */
  private void requireDepartments(List<Long> groupIds) {
    if (!groupIds.isEmpty() && boards.countDepartments(groupIds) != groupIds.size()) {
      throw new IllegalArgumentException("조직도 부서만 지정할 수 있습니다");
    }
  }

  /** 방금 저장한 게시판의 상세 — 읽기 확인 없이(저장한 사람이 범위 밖일 수 있다). */
  private BoardDetail saved(long boardId, long userId) {
    return detail(
        boards
            .find(boardId, userId, permissions.hasManagePermission(userId))
            .orElseThrow(BoardNotFoundException::new));
  }

  /** 행에 관리자·지정 대상·인원 수를 붙인다. 사람 표시는 한 번에 읽는다. */
  private BoardDetail detail(BoardRow row) {
    Set<Long> adminIds = boards.adminIds(row.id());
    Set<Long> memberIds = boards.memberIds(row.id());
    Set<Long> all = new HashSet<>(adminIds);
    all.addAll(memberIds);
    SequencedMap<Long, PersonRef> refs = people.byIds(all);
    return new BoardDetail(
        row.id(),
        row.name(),
        row.description(),
        row.scope(),
        row.departmentId(),
        row.departmentName(),
        row.writePolicy(),
        row.commentsEnabled(),
        row.listLayout(),
        row.mustReadEnabled(),
        row.readStatusEnabled(),
        row.pinEnabled(),
        row.canManage(),
        row.canWrite(),
        row.muted(),
        row.version(),
        sorted(adminIds, refs),
        sorted(memberIds, refs),
        boards.memberGroups(row.id()),
        boards.countHumansInScope(row.id()));
  }

  /** ids 에 든 사람만, refs 의 차례(이름순) 그대로. */
  private static List<PersonRef> sorted(Set<Long> ids, SequencedMap<Long, PersonRef> refs) {
    return refs.values().stream().filter(p -> ids.contains(p.userId())).toList();
  }
}
