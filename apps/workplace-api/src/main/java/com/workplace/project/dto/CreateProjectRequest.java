package com.workplace.project.dto;

import com.workplace.global.util.SingleLineTitles;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.EnumSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * 프로젝트 생성 요청. TEAM 은 key 필수(대문자/숫자 2~10자, 첫 글자 대문자) — null/형식 검증은 서비스에서 수행. PERSONAL 은 key 를 생략하면
 * 서버가 자동 생성하므로 {@code @NotBlank} 를 두지 않는다(@Pattern 은 null 을 허용). type 미지정(null) 시 TEAM 으로 간주. 형식 오류
 * 문구는 화면 칸 이름과 같게 「프로젝트 키」로 쓴다(WP-2959).
 *
 * <p>sourceKey·copyItems(WP-2975)는 새 프로젝트에 원본 프로젝트의 설정을 가져올 때만 쓴다. sourceKey 가 있고 copyItems 가 null
 * 이면 8가지 모두를 가져온다. 둘의 짝·원본 권한 검증은 서비스({@code validateCreatable})가 한국어 메시지로 수행한다.
 */
public record CreateProjectRequest(
    @Pattern(regexp = "^[A-Z][A-Z0-9]{1,9}$", message = "프로젝트 키는 대문자/숫자 2~10자, 첫 글자는 대문자여야 합니다")
        String key,
    @NotBlank(message = "프로젝트 이름을 입력해 주세요") @Size(max = 120) String name,
    @Size(max = 2000) String description,
    String type,
    String sourceKey,
    List<ProjectCopyItem> copyItems) {
  public CreateProjectRequest {
    // 이름은 한 줄로 다듬는다 — 앞뒤 공백·제로폭 문자만 남은 이름이 목록에 빈 줄로 보였다(WP-628). 다듬어 비면 아래 검증이 한국어로 거절한다
    name = SingleLineTitles.normalize(name);
  }

  /** 기존 4-인자 호출 호환용 — 원본·가져올 설정 없이 만든다. */
  public CreateProjectRequest(String key, String name, String description, String type) {
    this(key, name, description, type, null, null);
  }

  /** 기존 3-인자 호출 호환용. type 미지정 → null 로 위임(typeOrDefault 에서 TEAM 으로 해석). */
  public CreateProjectRequest(String key, String name, String description) {
    this(key, name, description, null);
  }

  /** 원본 프로젝트에서 설정을 가져오는 요청인가 — sourceKey 가 비어 있지 않을 때. */
  public boolean hasSource() {
    return sourceKey != null && !sourceKey.isBlank();
  }

  /**
   * 실제로 가져올 설정 집합. copyItems 가 null 이면 8가지 모두(웹의 기본 「모두 체크」와 같다), 아니면 고른 것(null 원소·중복은 버린다). 원본이
   * 없으면 빈 집합.
   */
  public Set<ProjectCopyItem> effectiveCopyItems() {
    if (!hasSource()) {
      return EnumSet.noneOf(ProjectCopyItem.class);
    }
    if (copyItems == null) {
      return EnumSet.allOf(ProjectCopyItem.class);
    }
    Set<ProjectCopyItem> picked = EnumSet.noneOf(ProjectCopyItem.class);
    copyItems.stream().filter(Objects::nonNull).forEach(picked::add);
    return picked;
  }

  /** type 미지정(null/blank) 시 TEAM 으로 해석. */
  public String typeOrDefault() {
    return (type == null || type.isBlank()) ? "TEAM" : type;
  }
}
