package com.workplace.board.dto;

import com.workplace.global.util.SingleLineTitles;
import com.workplace.global.util.Texts;
import com.workplace.global.util.UnicodeNames;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 게시판 만들기·설정 요청. 부서·사람·지정 부서의 범위별 규칙과 구성원 확인은 {@code BoardService} 가 한다. 목록은 비워 보내면 빈 목록이고 중복 id 는
 * 한 번만 센다. adminUserIds 가 비면 만들 때는 만든 사람, 고칠 때는 거절이다. version 은 고칠 때만 쓴다 — 화면이 연 때의 버전이며, 그사이 다른
 * 사람이 저장했으면 409 다(고칠 때 비면 400 — {@code BoardService}). listLayout 은 비면 만들 때 TABLE, 고칠 때 기존 값 유지다(옛
 * 클라이언트).
 */
public record SaveBoardRequest(
    @NotBlank(message = "게시판 이름을 입력해 주세요") @Size(max = 50, message = "게시판 이름은 50자까지 입력할 수 있습니다")
        String name,
    @Size(max = 200, message = "게시판 설명은 200자까지 입력할 수 있습니다") String description,
    @NotNull(message = "게시판 범위를 골라 주세요")
        @Pattern(regexp = "COMPANY|DEPARTMENT|MEMBERS", message = "게시판 범위가 올바르지 않습니다")
        String scope,
    Long departmentId,
    List<@NotNull(message = "사람 지정이 올바르지 않습니다") Long> memberUserIds,
    List<@NotNull(message = "부서 지정이 올바르지 않습니다") Long> memberGroupIds,
    @NotNull(message = "글쓰기 권한을 골라 주세요")
        @Pattern(regexp = "ALL|ADMINS", message = "글쓰기 권한이 올바르지 않습니다")
        String writePolicy,
    @NotNull(message = "댓글 사용 여부를 골라 주세요") Boolean commentsEnabled,
    // 글 기능(WP-3167) — null 이면 만들 때는 끔, 고칠 때는 그대로.
    Boolean mustReadEnabled,
    Boolean readStatusEnabled,
    Boolean pinEnabled,
    List<@NotNull(message = "관리자 지정이 올바르지 않습니다") Long> adminUserIds,
    Integer version,
    @Pattern(regexp = "TABLE|CARD", message = "목록 모양이 올바르지 않습니다") String listLayout) {

  public SaveBoardRequest {
    // 이름은 한 줄로 다듬는다 — 보이지 않는 문자만 있는 이름은 비어 위 검증이 거절한다.
    name = SingleLineTitles.normalize(name);
    // 설명은 앞뒤 공백을 떼고 NFC, 비면 없음.
    description = UnicodeNames.toNfc(Texts.stripToNull(description));
    memberUserIds = distinct(memberUserIds);
    memberGroupIds = distinct(memberGroupIds);
    adminUserIds = distinct(adminUserIds);
  }

  private static List<Long> distinct(List<Long> ids) {
    return ids == null ? List.of() : ids.stream().distinct().toList();
  }
}
