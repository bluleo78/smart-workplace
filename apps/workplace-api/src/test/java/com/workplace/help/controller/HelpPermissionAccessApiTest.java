package com.workplace.help.controller;

import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.help.outbound.HelpBundle;
import com.workplace.help.outbound.HelpBundle.Chapter;
import com.workplace.help.outbound.HelpBundle.Section;
import com.workplace.help.service.HelpManualCatalog;
import com.workplace.help.service.HelpManualIndexer;
import com.workplace.role.service.RoleService;
import com.workplace.support.FakeTextEmbedder;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.Arrays;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3127 — 권한으로 관리 화면을 여는 구성원이 그 화면의 관리자 장을 서버 검색·절 조회에서 보는지. 규칙에 안 맞으면(관련 없는 권한·권한으로 열리지 않는 화면의
 * 장·권한 없음) 검색에서 빠지고 절 조회는 없는 id 와 같은 404 다. ADMIN 은 모두 본다.
 */
@Transactional
class HelpPermissionAccessApiTest extends IntegrationTestBase {

  private static final long TENANT_ID = 1L;

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired RoleService roleService;
  @Autowired HelpManualIndexer indexer;
  @Autowired HelpManualCatalog catalog;
  @Autowired FakeTextEmbedder fake;

  private long admin;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
    admin = member();
    grant(admin, roleId("ADMIN"));
    fake.reset();
    baseDsl.execute("DELETE FROM help_manual_section");
    HelpBundle bundle =
        new HelpBundle(
            List.of(
                adminChapter("members", "/settings/users", "m.sec", "구성원목록관리", "/settings/roles"),
                adminChapter("sso", "/settings/sso", "s.sec", "싱글사인온관리"),
                adminChapter("audit", "/settings/audit-logs", "a.sec", "감사기록관리"),
                // 권한으로 열리지 않는 화면(에이전트) — 권한 보유자에게도 안 보인다
                adminChapter("agents", "/settings/agents", "g.sec", "에이전트관리"),
                // routes 가 없는 관리자 장 — 깨지지 않고 ADMIN 만 본다
                new Chapter(
                    "noroutes",
                    "장 noroutes",
                    List.of("admin"),
                    List.of(new Section("n.sec", "", "경로없음관리", "본문 경로없음관리")),
                    null)));
    indexer.sync(bundle);
    catalog.replace(bundle);
    indexer.embedMissing(50);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 관리자 장 — routes 는 장이 다루는 화면 경로(구성원 장은 구성원·역할 화면을 함께 다룬다). */
  private static Chapter adminChapter(
      String chapter, String route, String id, String word, String... moreRoutes) {
    List<String> routes = new java.util.ArrayList<>(List.of(route));
    routes.addAll(List.of(moreRoutes));
    return new Chapter(
        chapter,
        "장 " + chapter,
        List.of("admin"),
        List.of(new Section(id, "", word, "본문 " + word)),
        routes);
  }

  /** 주어진 권한만 가진 역할의 구성원. */
  private long memberWith(String... perms) {
    long uid = member();
    Long role = roleService.createRole("R-" + uid, null, admin).id();
    roleService.setRolePermissions(
        role,
        dsl.select(PERMISSION.ID)
            .from(PERMISSION)
            .where(PERMISSION.CODE.in(Arrays.asList(perms)))
            .fetch(PERMISSION.ID),
        admin);
    grant(uid, role);
    return uid;
  }

  private ResultActions search(long uid, String q) throws Exception {
    return mvc.perform(
        get("/api/v1/help/search")
            .param("q", q)
            .with(authentication(new UsernamePasswordAuthenticationToken(uid, "n/a", List.of()))));
  }

  private ResultActions section(long uid, String id) throws Exception {
    return mvc.perform(
        get("/api/v1/help/sections/" + id)
            .with(authentication(new UsernamePasswordAuthenticationToken(uid, "n/a", List.of()))));
  }

  @Test
  void userReadSeesMembersChapterOnly() throws Exception {
    long uid = memberWith("user:read");
    search(uid, "구성원목록관리")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.results[0].sectionId").value("m.sec"));
    section(uid, "m.sec").andExpect(status().isOk());
    // 다른 화면의 관리자 장은 그대로 숨는다
    search(uid, "싱글사인온관리").andExpect(jsonPath("$.results.length()").value(0));
    section(uid, "s.sec").andExpect(status().isNotFound());
  }

  @Test
  void roleReadSeesMembersChapter() throws Exception {
    section(memberWith("role:read"), "m.sec").andExpect(status().isOk());
  }

  @Test
  void ssoManageSeesSsoChapter() throws Exception {
    long uid = memberWith("sso:manage");
    search(uid, "싱글사인온관리").andExpect(jsonPath("$.results[0].sectionId").value("s.sec"));
    section(uid, "s.sec").andExpect(status().isOk());
  }

  @Test
  void auditReadSeesAuditChapter() throws Exception {
    long uid = memberWith("audit:read");
    search(uid, "감사기록관리").andExpect(jsonPath("$.results[0].sectionId").value("a.sec"));
    section(uid, "a.sec").andExpect(status().isOk());
  }

  @Test
  void unrelatedPermissionSeesNoAdminChapter() throws Exception {
    long uid = memberWith("holiday:manage");
    search(uid, "구성원목록관리").andExpect(jsonPath("$.results.length()").value(0));
    section(uid, "m.sec").andExpect(status().isNotFound());
    section(uid, "a.sec").andExpect(status().isNotFound());
  }

  @Test
  void agentsChapterIsNotOpenedByAnyPermission() throws Exception {
    long uid = memberWith("user:read", "role:read", "sso:manage", "audit:read");
    search(uid, "에이전트관리").andExpect(jsonPath("$.results.length()").value(0));
    section(uid, "g.sec").andExpect(status().isNotFound());
    section(uid, "n.sec").andExpect(status().isNotFound());
  }

  /** 역할이 하나도 없는 평범한 구성원 — 관리자 장은 검색·절 조회 모두 숨는다. */
  @Test
  void memberWithoutAnyRoleSeesNoAdminChapter() throws Exception {
    long plain = member();
    search(plain, "구성원목록관리").andExpect(jsonPath("$.results.length()").value(0));
    for (String id : List.of("m.sec", "s.sec", "a.sec", "g.sec", "n.sec")) {
      section(plain, id).andExpect(status().isNotFound());
    }
  }

  /** ADMIN 은 모든 관리자 장을 검색·절 조회로 본다. */
  @Test
  void adminSeesEveryAdminChapter() throws Exception {
    for (String id : List.of("m.sec", "s.sec", "a.sec", "g.sec", "n.sec")) {
      section(admin, id).andExpect(status().isOk());
    }
    search(admin, "구성원목록관리").andExpect(jsonPath("$.results[0].sectionId").value("m.sec"));
    search(admin, "에이전트관리").andExpect(jsonPath("$.results[0].sectionId").value("g.sec"));
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.addMember(dsl, id, TENANT_ID);
    return id;
  }

  private void grant(long userId, Long roleId) {
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  private Long roleId(String name) {
    return dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(name)).fetchOne(ROLE.ID);
  }
}
