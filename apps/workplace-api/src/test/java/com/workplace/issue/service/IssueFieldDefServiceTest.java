package com.workplace.issue.service;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.dto.CreateIssueFieldDefRequest;
import com.workplace.issue.exception.FieldDefConflictException;
import com.workplace.issue.exception.FieldNameDuplicatedException;
import com.workplace.issue.exception.FieldOptionInUseException;
import com.workplace.issue.exception.InvalidFieldOptionsException;
import com.workplace.issue.exception.InvalidFieldTypeException;
import com.workplace.issue.exception.TypeImmutableException;
import com.workplace.issue.repository.IssueFieldDefRepository;
import com.workplace.issue.repository.IssueFieldValueRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** IssueFieldDefService — OWNER 가드, 5 타입 생성, type immutable, 중복/유효성, 삭제 cascade. */
@Transactional
class IssueFieldDefServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueFieldDefService service;
  @Autowired IssueFieldDefRepository defRepo;
  @Autowired IssueFieldValueRepository valueRepo;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;
  @Autowired ObjectMapper om;

  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    // 테넌트#1 ACTIVE 멤버십 — MembershipGuard(#713) 가 addMember 대상의 테넌트 소속을 검증하므로 필요.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private ProjectResponse newProject(Long ownerId, String prefix) {
    return projectService.create(
        ownerId, new CreateProjectRequest(uniqueKey(prefix), "P-" + prefix, "x"));
  }

  @Test
  void owner_creates_all_five_types() {
    Long owner = createUser("a");
    var p = newProject(owner, "FSA");
    var opts = om.createArrayNode().add("x").add("y");

    var t = service.create(owner, p.key(), new CreateIssueFieldDefRequest("텍", "TEXT", null));
    var n = service.create(owner, p.key(), new CreateIssueFieldDefRequest("숫", "NUMBER", null));
    var d = service.create(owner, p.key(), new CreateIssueFieldDefRequest("날", "DATE", null));
    var s = service.create(owner, p.key(), new CreateIssueFieldDefRequest("선", "SELECT", opts));
    var m =
        service.create(owner, p.key(), new CreateIssueFieldDefRequest("다", "MULTI_SELECT", opts));

    assertThat(t.type()).isEqualTo("TEXT");
    assertThat(n.type()).isEqualTo("NUMBER");
    assertThat(d.type()).isEqualTo("DATE");
    assertThat(s.type()).isEqualTo("SELECT");
    assertThat(m.type()).isEqualTo("MULTI_SELECT");
  }

  @Test
  void member_create_forbidden() {
    Long owner = createUser("b");
    Long member = createUser("b-m");
    var p = newProject(owner, "FSB");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));

    assertThatThrownBy(
            () ->
                service.create(member, p.key(), new CreateIssueFieldDefRequest("x", "TEXT", null)))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  /** 만들기·고치기 모두 다듬은 옵션으로 저장한다(WP-610) — 앞뒤 공백 옵션이 그대로 남지 않는다. */
  @Test
  void options_are_saved_trimmed_on_create_and_update() {
    Long owner = createUser("trim");
    var p = newProject(owner, "FTR");
    var created =
        service.create(
            owner,
            p.key(),
            new CreateIssueFieldDefRequest(
                "단계", "SELECT", om.createArrayNode().add(" 기획 ").add("개발\t")));
    assertThat(created.options()).isEqualTo(om.createArrayNode().add("기획").add("개발"));
    var updated =
        service.update(
            owner,
            p.key(),
            created.id(),
            new CreateIssueFieldDefRequest(
                "단계", "SELECT", om.createArrayNode().add("기획").add("개발").add("  배포")));
    assertThat(updated.options()).isEqualTo(om.createArrayNode().add("기획").add("개발").add("배포"));
  }

  @Test
  void select_without_options_throws_400() {
    Long owner = createUser("c");
    var p = newProject(owner, "FSC");

    assertThatThrownBy(
            () ->
                service.create(owner, p.key(), new CreateIssueFieldDefRequest("선", "SELECT", null)))
        .isInstanceOf(InvalidFieldOptionsException.class);
  }

  @Test
  void text_with_options_throws_400() {
    Long owner = createUser("d");
    var p = newProject(owner, "FSD");
    var opts = om.createArrayNode().add("x");

    assertThatThrownBy(
            () -> service.create(owner, p.key(), new CreateIssueFieldDefRequest("텍", "TEXT", opts)))
        .isInstanceOf(InvalidFieldOptionsException.class);
  }

  @Test
  void patch_type_change_throws_400() {
    Long owner = createUser("e");
    var p = newProject(owner, "FSE");
    var created = service.create(owner, p.key(), new CreateIssueFieldDefRequest("x", "TEXT", null));

    assertThatThrownBy(
            () ->
                service.update(
                    owner,
                    p.key(),
                    created.id(),
                    new CreateIssueFieldDefRequest("x", "NUMBER", null)))
        .isInstanceOf(TypeImmutableException.class);
  }

  @Test
  void duplicate_name_throws_409() {
    Long owner = createUser("f");
    var p = newProject(owner, "FSF");
    service.create(owner, p.key(), new CreateIssueFieldDefRequest("공통", "TEXT", null));

    assertThatThrownBy(
            () ->
                service.create(
                    owner, p.key(), new CreateIssueFieldDefRequest("공통", "NUMBER", null)))
        .isInstanceOf(FieldNameDuplicatedException.class);
  }

  /** WP-911 — 대소문자만 다른 이름도 같은 이름으로 막는다. */
  @Test
  void case_only_different_name_throws_409() {
    Long owner = createUser("fc");
    var p = newProject(owner, "FSC");
    service.create(owner, p.key(), new CreateIssueFieldDefRequest("Num", "NUMBER", null));

    assertThatThrownBy(
            () ->
                service.create(
                    owner, p.key(), new CreateIssueFieldDefRequest("num", "NUMBER", null)))
        .isInstanceOf(FieldNameDuplicatedException.class);
  }

  @Test
  void invalid_type_throws_400() {
    Long owner = createUser("g");
    var p = newProject(owner, "FSG");

    assertThatThrownBy(
            () ->
                service.create(owner, p.key(), new CreateIssueFieldDefRequest("x", "EMAIL", null)))
        .isInstanceOf(InvalidFieldTypeException.class);
  }

  @Test
  void delete_cascades_values() {
    Long owner = createUser("h");
    var p = newProject(owner, "FSH");
    var def = service.create(owner, p.key(), new CreateIssueFieldDefRequest("x", "TEXT", null));
    var issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    valueRepo.upsert(issue.id(), def.id(), om.valueToTree("v"));

    service.delete(owner, p.key(), def.id());

    assertThat(defRepo.findById(def.id())).isEmpty();
    assertThat(valueRepo.findValuesByIssue(issue.id())).isEmpty();
  }

  // --- #707: 참조 중인 옵션 삭제 하드 블록 ---

  @Test
  void patch_removing_referenced_select_option_throws_and_keeps_options() {
    Long owner = createUser("i");
    var p = newProject(owner, "FSI");
    var opts = om.createArrayNode().add("옵션A").add("옵션B").add("옵션C");
    var def = service.create(owner, p.key(), new CreateIssueFieldDefRequest("선", "SELECT", opts));
    var issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    valueRepo.upsert(issue.id(), def.id(), om.valueToTree("옵션C"));

    var shrunk = om.createArrayNode().add("옵션A").add("옵션B");
    assertThatThrownBy(
            () ->
                service.update(
                    owner,
                    p.key(),
                    def.id(),
                    new CreateIssueFieldDefRequest("선", "SELECT", shrunk)))
        .isInstanceOf(FieldOptionInUseException.class)
        .hasMessageContaining("옵션C");

    // 삭제가 차단되었으므로 정의는 원래 옵션 3개를 그대로 유지해야 한다.
    assertThat(defRepo.findById(def.id()).orElseThrow().options().size()).isEqualTo(3);
    assertThat(valueRepo.findValuesByIssue(issue.id()).get(def.id()).asString()).isEqualTo("옵션C");
  }

  @Test
  void patch_removing_referenced_multi_select_option_throws() {
    Long owner = createUser("j");
    var p = newProject(owner, "FSJ");
    var opts = om.createArrayNode().add("라벨1").add("라벨2").add("라벨3");
    var def =
        service.create(owner, p.key(), new CreateIssueFieldDefRequest("다", "MULTI_SELECT", opts));
    var issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    valueRepo.upsert(issue.id(), def.id(), om.createArrayNode().add("라벨2").add("라벨3"));

    var shrunk = om.createArrayNode().add("라벨1").add("라벨2");
    assertThatThrownBy(
            () ->
                service.update(
                    owner,
                    p.key(),
                    def.id(),
                    new CreateIssueFieldDefRequest("다", "MULTI_SELECT", shrunk)))
        .isInstanceOf(FieldOptionInUseException.class)
        .hasMessageContaining("라벨3");
  }

  @Test
  void patch_removing_unreferenced_option_succeeds() {
    Long owner = createUser("k");
    var p = newProject(owner, "FSK");
    var opts = om.createArrayNode().add("옵션A").add("옵션B").add("옵션C");
    var def = service.create(owner, p.key(), new CreateIssueFieldDefRequest("선", "SELECT", opts));
    var issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    valueRepo.upsert(issue.id(), def.id(), om.valueToTree("옵션A"));

    var shrunk = om.createArrayNode().add("옵션A").add("옵션B");
    var updated =
        service.update(
            owner, p.key(), def.id(), new CreateIssueFieldDefRequest("선", "SELECT", shrunk));

    assertThat(updated.options().size()).isEqualTo(2);
  }

  /** WP-691 — 삭제된 이슈만 쓰던 옵션은 「쓰는 이슈」가 없으므로 뺄 수 있다(삭제 이슈는 되살릴 수 없고 보이지도 않는다). */
  @Test
  void patch_removing_option_used_only_by_deleted_issue_succeeds() {
    Long owner = createUser("l");
    var p = newProject(owner, "FSL");
    var opts = om.createArrayNode().add("기획").add("개발").add("폐기");
    var def = service.create(owner, p.key(), new CreateIssueFieldDefRequest("단계", "SELECT", opts));
    var issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    valueRepo.upsert(issue.id(), def.id(), om.valueToTree("폐기"));
    issueRepository.softDelete(issue.id(), java.time.Instant.now());

    var shrunk = om.createArrayNode().add("기획").add("개발");
    var updated =
        service.update(
            owner, p.key(), def.id(), new CreateIssueFieldDefRequest("단계", "SELECT", shrunk));

    assertThat(updated.options().size()).isEqualTo(2);
  }

  /** WP-2645 — 낡은 version 으로 저장하면 409 예외이고 행은 그대로다. */
  @Test
  void update_staleVersion_throwsConflict_andKeepsRow() {
    Long owner = createUser("ver");
    var p = newProject(owner, "FVA");
    var created =
        service.create(
            owner,
            p.key(),
            new CreateIssueFieldDefRequest("우선", "SELECT", om.createArrayNode().add("보통"), null));
    assertThat(created.version()).isEqualTo(1);
    var updated =
        service.update(
            owner,
            p.key(),
            created.id(),
            new CreateIssueFieldDefRequest(
                "우선", "SELECT", om.createArrayNode().add("보통").add("긴급"), 1));
    assertThat(updated.version()).isEqualTo(2);

    assertThatThrownBy(
            () ->
                service.update(
                    owner,
                    p.key(),
                    created.id(),
                    new CreateIssueFieldDefRequest(
                        "우선", "SELECT", om.createArrayNode().add("보통"), 1)))
        .isInstanceOfSatisfying(
            FieldDefConflictException.class,
            e -> assertThat(e.errors().get("code")).isEqualTo("FIELD_DEF_VERSION_CONFLICT"));

    var after = service.list(owner, p.key()).get(0);
    assertThat(after.options()).isEqualTo(om.createArrayNode().add("보통").add("긴급"));
    assertThat(after.version()).isEqualTo(2);
  }

  /** WP-2645 — 이름만 바꿔도 version 이 오른다. */
  @Test
  void update_renameOnly_bumpsVersion() {
    Long owner = createUser("ver2");
    var p = newProject(owner, "FVB");
    var created =
        service.create(owner, p.key(), new CreateIssueFieldDefRequest("원래", "TEXT", null, null));
    var updated =
        service.update(
            owner, p.key(), created.id(), new CreateIssueFieldDefRequest("바뀜", "TEXT", null, 1));
    assertThat(updated.version()).isEqualTo(2);
  }

  /** WP-2645 — version 을 안 보내면 검사하지 않고 저장마다 +1. */
  @Test
  void update_nullVersion_skipsCheck() {
    Long owner = createUser("ver3");
    var p = newProject(owner, "FVC");
    var created = service.create(owner, p.key(), new CreateIssueFieldDefRequest("가", "TEXT", null));
    var u1 =
        service.update(
            owner, p.key(), created.id(), new CreateIssueFieldDefRequest("나", "TEXT", null));
    var u2 =
        service.update(
            owner, p.key(), created.id(), new CreateIssueFieldDefRequest("다", "TEXT", null));
    assertThat(u1.version()).isEqualTo(2);
    assertThat(u2.version()).isEqualTo(3);
  }

  /** WP-2645 — 생성은 요청 version 을 무시하고 1 로 시작한다. */
  @Test
  void create_returnsVersionOne() {
    Long owner = createUser("ver4");
    var p = newProject(owner, "FVD");
    var created =
        service.create(owner, p.key(), new CreateIssueFieldDefRequest("가", "TEXT", null, 99));
    assertThat(created.version()).isEqualTo(1);
  }
}
