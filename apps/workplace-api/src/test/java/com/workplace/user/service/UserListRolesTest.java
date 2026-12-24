package com.workplace.user.service;

import static com.workplace.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.role.dto.RoleNameResponse;
import com.workplace.role.repository.RoleRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.UserListItemResponse;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.annotation.Transactional;

/** 설정 › 구성원 목록(GET /users) — 행마다 역할 이름·역할 필터·총 인원(WP-2633). */
@Transactional
class UserListRolesTest extends IntegrationTestBase {

  private static final Long TENANT_ID = 1L;

  @Autowired private UserService userService;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private DSLContext dsl;

  @MockitoSpyBean private RoleRepository roleRepository;

  private String tag;
  private Long adminRole;
  private Long userRole;
  private Long both;
  private Long onlyUser;
  private Long none;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
    tag = "rl" + System.nanoTime();
    adminRole = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);
    userRole = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    both = seed("a", adminRole, userRole);
    onlyUser = seed("b", userRole);
    none = seed("c");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 태그가 든 이름의 사용자를 만들어 이 테넌트 멤버로 두고 역할을 준다. */
  private Long seed(String suffix, Long... roleIds) {
    String username = tag + suffix + "@example.com";
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, username)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, tag + suffix)
            .set(USER.EMAIL, username)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    membershipRepository.create(id, TENANT_ID, "ACTIVE");
    for (Long roleId : roleIds) {
      dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    }
    return id;
  }

  private List<Long> ids(PageResponse<UserListItemResponse> page) {
    return page.content().stream().map(UserListItemResponse::id).toList();
  }

  @Test
  void 행마다_역할이_붙고_역할이_없으면_빈_목록이다() {
    PageResponse<UserListItemResponse> page = userService.getUserList(tag, 0, 20, "HUMAN", null);

    assertThat(ids(page)).containsExactly(both, onlyUser, none);
    assertThat(page.content().get(0).roles().stream().map(RoleNameResponse::name))
        .containsExactly("ADMIN", "USER");
    assertThat(page.content().get(1).roles().stream().map(RoleNameResponse::name))
        .containsExactly("USER");
    assertThat(page.content().get(2).roles()).isEmpty();
    assertThat(page.totalElements()).isEqualTo(3);
  }

  @Test
  void roleId_필터는_목록과_총_인원에_모두_걸린다() {
    PageResponse<UserListItemResponse> admins =
        userService.getUserList(tag, 0, 20, "HUMAN", adminRole);
    assertThat(ids(admins)).containsExactly(both);
    assertThat(admins.totalElements()).isEqualTo(1);

    PageResponse<UserListItemResponse> users =
        userService.getUserList(tag, 0, 20, "HUMAN", userRole);
    assertThat(ids(users)).containsExactly(both, onlyUser);
    assertThat(users.totalElements()).isEqualTo(2);
    // 필터에 걸려도 그 사람의 다른 역할까지 모두 보인다 — 배지는 거른 역할만이 아니다
    assertThat(users.content().get(0).roles()).hasSize(2);
  }

  @Test
  void 없는_역할로_거르면_빈_결과다() {
    PageResponse<UserListItemResponse> page =
        userService.getUserList(tag, 0, 20, "HUMAN", 999_999L);
    assertThat(page.content()).isEmpty();
    assertThat(page.totalElements()).isZero();
  }

  @Test
  void 역할_필터와_검색어를_함께_걸면_둘_다_맞는_사람만_나온다() {
    PageResponse<UserListItemResponse> page =
        userService.getUserList(tag + "b", 0, 20, "HUMAN", userRole);
    assertThat(ids(page)).containsExactly(onlyUser);
    assertThat(userService.getUserList(tag + "c", 0, 20, "HUMAN", userRole).content()).isEmpty();
  }

  @Test
  void NFD_로_붙여_넣은_한글_검색어도_찾는다() {
    String nfcName = "가나다" + tag;
    Long id = seed("k");
    dsl.update(USER).set(USER.NAME, nfcName).where(USER.ID.eq(id)).execute();
    String nfd = java.text.Normalizer.normalize("가나다", java.text.Normalizer.Form.NFD) + tag;
    assertThat(ids(userService.getUserList(nfd, 0, 20, "HUMAN", null))).containsExactly(id);
  }

  @Test
  void 검색어와_정확히_일치하는_행이_먼저_나오고_나머지는_이름순이다() {
    // tag+"a" 로 검색하면 부분일치는 tag+"a" 하나뿐이라, 이름이 더 앞서는 행을 따로 만든다
    Long exact = seed("zz");
    dsl.update(USER).set(USER.NAME, tag + "x").where(USER.ID.eq(exact)).execute();
    Long partial = seed("yy");
    dsl.update(USER).set(USER.NAME, tag + "x-partial").where(USER.ID.eq(partial)).execute();
    Long early = seed("ww");
    dsl.update(USER).set(USER.NAME, tag + "x-aaa").where(USER.ID.eq(early)).execute();
    // 이름순이면 early, partial, exact 지만 정확 일치가 앞선다
    assertThat(ids(userService.getUserList(tag + "x", 0, 20, "HUMAN", null)))
        .containsExactly(exact, early, partial);
  }

  /** WP-3449: 이름순은 「기호 → 숫자 → 한글 → 영문」이고, 똑같은 이름이 쪽 경계에 걸려도 빠지거나 겹치지 않는다. */
  @Test
  void 이름순은_한글이_영문보다_앞이고_쪽을_나눠도_차례가_같다() {
    String search = tag + "n";
    List<String> names = NameOrderSamples.INPUT_WITH_TWINS;
    for (int i = 0; i < names.size(); i++) {
      // 검색은 아이디의 태그로 좁히고 이름은 표본 그대로 둔다.
      Long id = seed("n" + i);
      dsl.update(USER).set(USER.NAME, names.get(i)).where(USER.ID.eq(id)).execute();
    }

    List<UserListItemResponse> all =
        userService.getUserList(search, 0, 50, "HUMAN", null).content();
    assertThat(all)
        .extracting(UserListItemResponse::name)
        .containsExactlyElementsOf(NameOrderSamples.SORTED_WITH_TWINS);

    for (int size : new int[] {1, 3}) {
      List<Long> paged = new ArrayList<>();
      for (int page = 0; page * size < names.size(); page++) {
        paged.addAll(ids(userService.getUserList(search, page, size, "HUMAN", null)));
      }
      assertThat(paged)
          .containsExactlyElementsOf(all.stream().map(UserListItemResponse::id).toList());
    }
  }

  @Test
  void 역할은_페이지의_사용자를_한_번에_읽는다() {
    clearInvocations(roleRepository);
    userService.getUserList(tag, 0, 20, "HUMAN", null);
    // 사용자 수(3)만큼이 아니라 한 번
    verify(roleRepository, times(1)).findRoleNamesByUserIds(eq(TENANT_ID), anyCollection());
  }
}
