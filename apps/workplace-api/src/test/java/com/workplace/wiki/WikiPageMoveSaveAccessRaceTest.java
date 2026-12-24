package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.RevisionReason;
import com.workplace.wiki.dto.SaveHtmlPageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiRevisionRepository;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiRevisionService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 노트가 다른 스페이스로 옮겨지는 순간과 겹친 저장은 옮겨진 뒤의 권한과 상태로 판정한다(WP-3416).
 *
 * <p>이동을 트랜잭션을 연 채(커밋 전) 멈춰 두고 옛 스페이스에서만 확실히 편집할 수 있는 사람의 쓰기를 보내, 그 쓰기가 이동의 행 잠금을 기다리게 만들어 결정적으로
 * 재현한다.
 */
class WikiPageMoveSaveAccessRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiRevisionService revisionService;
  @Autowired WikiRevisionRepository revisions;
  @Autowired WikiShareService shareService;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();

  /** 원본(S1)·대상(S2) 스페이스의 소유자 — 이동을 한다. */
  private long owner;

  /** 원본 스페이스에만 EDITOR 인 사람 — 겹친 쓰기를 보낸다. */
  private long editor;

  private long sourceId;
  private long targetId;
  private long pageId;

  /** 이동 직전의 상세. */
  private WikiPageDetail seeded;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    editor = user();
    sourceId = space("원본");
    targetId = space("옮길곳");
    spaceService.addMember(owner, sourceId, editor, "EDITOR");
    WikiPageDetail created =
        pageService.create(owner, sourceId, new CreatePageRequest(null, "원래 제목"));
    pageId = created.id();
    seeded = pageService.save(owner, pageId, new SavePageRequest(null, "기준", 1, false));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.in(spaces)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  /** 이동과 겹쳐 보는 사람의 쓰기 경로들. */
  enum Write {
    제목_저장,
    본문_저장,
    전체_폭_저장,
    수정_잠금_켜기,
    HTML_저장,
    버전_복원
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 새_스페이스_권한이_없으면_겹친_쓰기는_거절되고_노트는_그대로다(Write write) throws Exception {
    Callable<Object> request = prepare(write);

    Object result = race(this::moveToTarget, request);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertMovedButUnchanged();
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 새_스페이스에서_보기만_할_수_있으면_겹친_쓰기는_거절된다(Write write) throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");
    Callable<Object> request = prepare(write);

    Object result = race(this::moveToTarget, request);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertMovedButUnchanged();
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 새_스페이스도_편집할_수_있으면_겹친_쓰기가_저장된다(Write write) throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    Callable<Object> request = prepare(write);

    Object result = race(this::moveToTarget, request);

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(((WikiPageDetail) result).spaceId()).isEqualTo(targetId);
    WikiPageDetail after = read();
    assertThat(after.spaceId()).isEqualTo(targetId);
    switch (write) {
      case 제목_저장 -> assertThat(after.title()).isEqualTo("새 제목");
      case 본문_저장 -> assertThat(after.body()).isEqualTo("새 본문");
      case 전체_폭_저장 -> assertThat(after.fullWidth()).isTrue();
      case 수정_잠금_켜기 -> assertThat(after.editLocked()).isTrue();
      case HTML_저장 -> assertThat(after.html()).isEqualTo("<p>새 원본</p>");
      case 버전_복원 -> assertThat(after.body()).isEqualTo("기준");
    }
  }

  @Test
  void 이동이_공유를_해제하면_겹친_공유_편집자의_제목_저장은_거절된다() throws Exception {
    // 공유를 만든 editor 는 대상 스페이스 편집자가 아니라 이동 때 공유가 해제된다.
    String token = editShare(editor);
    long outsider = user();

    Object result = race(this::moveToTarget, () -> renameWithToken(outsider, token));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
    assertThat(read().title()).isEqualTo("원래 제목");
  }

  @Test
  void 이동이_공유를_유지하면_겹친_공유_편집자의_제목_저장은_저장된다() throws Exception {
    String token = editShare(owner);
    long outsider = user();

    Object result = race(this::moveToTarget, () -> renameWithToken(outsider, token));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("새 제목");
  }

  @Test
  void 기다리는_사이_지워진_노트의_저장은_없는_노트로_거절된다() throws Exception {
    Object result =
        race(() -> pageService.delete(owner, pageId), () -> prepare(Write.제목_저장).call());

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
  }

  @Test
  void 처음부터_권한이_없으면_잠금을_기다리지_않고_거절된다() throws Exception {
    long outsider = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, this::moveToTarget, () -> renameWithToken(outsider, null));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
  }

  /** 쓰기에 필요한 노트 상태를 만들고(seeded 갱신) editor 가 보낼 요청을 돌려준다. */
  private Callable<Object> prepare(Write write) {
    return switch (write) {
      case 제목_저장 ->
          () -> pageService.save(editor, pageId, new SavePageRequest("새 제목", null, null, false));
      case 본문_저장 -> {
        int version = seeded.version();
        yield () ->
            pageService.save(editor, pageId, new SavePageRequest(null, "새 본문", version, false));
      }
      case 전체_폭_저장 ->
          () ->
              pageService.save(editor, pageId, new SavePageRequest(null, null, null, false, true));
      case 수정_잠금_켜기 -> () -> pageService.setEditLock(editor, pageId, true, null);
      case HTML_저장 -> {
        seeded =
            htmlPageService.create(
                owner, sourceId, new CreateHtmlPageRequest(null, "원래 제목", "<p>첫 원본</p>"));
        pageId = seeded.id();
        int version = seeded.version();
        yield () ->
            htmlPageService.save(
                editor, pageId, new SaveHtmlPageRequest(null, "<p>새 원본</p>", version), false);
      }
      case 버전_복원 -> {
        // 「기준」 판을 기록해 두고 본문을 바꾼다 — 시간 규칙에 기대지 않고 되돌릴 판을 만든다.
        WikiPageDetail base = seeded;
        callInTenant(
            1L,
            () ->
                revisions.snapshot(
                    base, RevisionReason.SESSION, List.of(owner), null, base.updatedAt()));
        seeded =
            pageService.save(
                owner, pageId, new SavePageRequest(null, "바뀐 본문", base.version(), false));
        yield () -> revisionService.restore(editor, pageId, base.version());
      }
    };
  }

  /** 경합의 앞쪽 — 대상 스페이스의 최상위로 옮긴다. */
  private void moveToTarget() {
    pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId));
  }

  /** creator 가 만든 워크스페이스 전체·편집 공유의 토큰. */
  private String editShare(long creator) {
    return shareService
        .save(
            creator,
            pageId,
            new WikiPageShareRequest("WORKSPACE", "EDIT", false, null, null, null, null))
        .token();
  }

  /** 공유 토큰(nullable)을 실은 제목만 저장. */
  private WikiPageDetail renameWithToken(long callerId, String token) {
    return pageService.save(
        callerId, pageId, new SavePageRequest("새 제목", null, null, false), false, token);
  }

  /** 노트는 대상 스페이스로 옮겨졌고 내용은 이동 전 그대로다. */
  private void assertMovedButUnchanged() {
    WikiPageDetail after = read();
    assertThat(after.spaceId()).isEqualTo(targetId);
    assertThat(after.title()).isEqualTo(seeded.title());
    assertThat(after.body()).isEqualTo(seeded.body());
    assertThat(after.html()).isEqualTo(seeded.html());
    assertThat(after.version()).isEqualTo(seeded.version());
    assertThat(after.fullWidth()).isEqualTo(seeded.fullWidth());
    assertThat(after.editLocked()).isEqualTo(seeded.editLocked());
  }

  /** 커밋된 지금 상태를 소유자로 새로 읽는다. */
  private WikiPageDetail read() {
    TenantContext.set(1L);
    return pageService.get(owner, pageId);
  }

  /** 소유자의 팀 스페이스를 만들고 끝난 뒤 지울 목록에 넣는다(커밋되는 테스트라 직접 지워야 한다). */
  private long space(String prefix) {
    long id = spaceService.createTeamSpace(owner, prefix + "-" + UUID.randomUUID()).id();
    spaces.add(id);
    return id;
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }

  /** first 를 커밋 전에 멈추고 second 가 first 의 잠금을 기다리는 것을 확인한 뒤 커밋한다. second 의 결과(값 또는 예외)를 돌려준다. */
  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
