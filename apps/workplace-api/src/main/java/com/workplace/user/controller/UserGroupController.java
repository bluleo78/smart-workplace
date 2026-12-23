package com.workplace.user.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.user.dto.AddMemberRequest;
import com.workplace.user.dto.CreateUserGroupRequest;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.dto.UserGroupDetail;
import com.workplace.user.dto.UserGroupMemberCount;
import com.workplace.user.dto.UserGroupMemberHit;
import com.workplace.user.dto.UserGroupTreeResponse;
import com.workplace.user.service.UserGroupService;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 사용자 그룹·조직도 API. 조회는 contact:read(클래스 레벨). 쓰기 권한은 서비스에서 visibility 별로 판정 (PERSONAL=본인,
 * SHARED=user-group:manage) — 개인 그룹은 contact:read 사용자가 생성 가능해야 하므로 메서드 레벨 권한을 두지 않는다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/user-groups")
@RequirePermission("contact:read")
public class UserGroupController {
  private final UserGroupService service;

  /** 공유 조직도 + 내 개인 그룹 트리. */
  @GetMapping
  public ResponseEntity<UserGroupTreeResponse> tree(@AuthenticationPrincipal Long callerId) {
    return ResponseEntity.ok(service.getTree(callerId));
  }

  /** 그룹 상세 + 직속 멤버. */
  @GetMapping("/{id}")
  public ResponseEntity<UserGroupDetail> detail(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long id) {
    return ResponseEntity.ok(service.getDetail(callerId, id));
  }

  /**
   * 그룹과 하위 조직 전체에서 구성원 찾기(WP-1000) — 연락처 조직도에서 상위 조직을 보며 검색할 때. 각 행에 그 사람이 속한 그룹 id 를 싣는다. q 가 비면
   * 하위 조직 포함 전체.
   */
  @GetMapping("/{id}/members/search")
  public ResponseEntity<List<UserGroupMemberHit>> searchMembers(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @RequestParam(value = "q", required = false) String q) {
    return ResponseEntity.ok(service.searchMembers(callerId, id, q));
  }

  /**
   * 그룹마다 하위 조직 포함 구성원 수(WP-1135) — 구성원 찾기와 같은 규칙으로 센 수만 돌려준다. 메일 받는 사람 후보 줄의 「N명」용. ids 는 1~10개
   * (넘거나 비면, 「1,,2」처럼 빈 항목이 있어도 400), 읽을 수 없는 그룹이 하나라도 있으면 그 그룹 조회와 같은 오류다.
   */
  @GetMapping("/member-counts")
  public ResponseEntity<List<UserGroupMemberCount>> countMembers(
      @AuthenticationPrincipal Long callerId, @RequestParam("ids") List<Long> ids) {
    return ResponseEntity.ok(service.countMembers(callerId, ids));
  }

  /** 그룹 생성. */
  @PostMapping
  public ResponseEntity<UserGroupDetail> create(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody CreateUserGroupRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED).body(service.create(callerId, req));
  }

  /** 그룹 수정. */
  @PatchMapping("/{id}")
  public ResponseEntity<UserGroupDetail> update(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @Valid @RequestBody UpdateUserGroupRequest req) {
    return ResponseEntity.ok(service.update(callerId, id, req));
  }

  /**
   * 그룹 삭제(하위 포함). knownSubgroupIds 는 호출한 쪽이 본 하위 id 전부(쉼표로 이음) — 여기 없는 하위가 있으면 지우지 않고 409(WP-3360).
   * 빈 값은 「아는 하위 없음」, 생략하면 하위가 없을 때만 지운다.
   */
  @DeleteMapping("/{id}")
  public ResponseEntity<Void> delete(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @RequestParam(value = "knownSubgroupIds", required = false) List<Long> knownSubgroupIds) {
    service.delete(callerId, id, knownSubgroupIds);
    return ResponseEntity.noContent().build();
  }

  /** 멤버 편입. */
  @PostMapping("/{id}/members")
  public ResponseEntity<UserGroupDetail> addMember(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @Valid @RequestBody AddMemberRequest req) {
    return ResponseEntity.ok(service.addMember(callerId, id, req));
  }

  /** 조직 리더 지정(WP-1327) — 그 조직의 구성원(MEMBER)만. 응답은 갱신된 그룹 상세(리더가 먼저). */
  @PutMapping("/{id}/leaders/{userId}")
  public ResponseEntity<UserGroupDetail> addLeader(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @PathVariable("userId") long userId) {
    return ResponseEntity.ok(service.setLeader(callerId, id, userId, true));
  }

  /** 조직 리더 해제(WP-1327) — 구성원으로는 남는다. 응답은 갱신된 그룹 상세. */
  @DeleteMapping("/{id}/leaders/{userId}")
  public ResponseEntity<UserGroupDetail> removeLeader(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @PathVariable("userId") long userId) {
    return ResponseEntity.ok(service.setLeader(callerId, id, userId, false));
  }

  /** 멤버 제외. */
  @DeleteMapping("/{id}/members/{targetType}/{targetId}")
  public ResponseEntity<Void> removeMember(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long id,
      @PathVariable("targetType") String targetType,
      @PathVariable("targetId") long targetId) {
    service.removeMember(callerId, id, targetType, targetId);
    return ResponseEntity.noContent().build();
  }
}
