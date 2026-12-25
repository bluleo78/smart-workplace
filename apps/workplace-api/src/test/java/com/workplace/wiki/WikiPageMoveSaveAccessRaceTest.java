package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_HTML_DRAFT;
import static com.workplace.jooq.Tables.WIKI_HTML_EDIT_LOCK;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.file.service.StagedUploadService;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.HtmlLockHeartbeatRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.RevisionReason;
import com.workplace.wiki.dto.SaveHtmlPageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiAttachmentResponse;
import com.workplace.wiki.dto.WikiHtmlLockAcquired;
import com.workplace.wiki.dto.WikiHtmlLockStatus;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiHtmlLockedException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiHtmlLockChangedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageDeletedEvent;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.repository.WikiRevisionRepository;
import com.workplace.wiki.repository.WikiSpaceRepository;
import com.workplace.wiki.service.WikiAttachmentService;
import com.workplace.wiki.service.WikiHtmlLockService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiRevisionService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/**
 * 노트가 옮겨지는 순간과 겹친 저장·삭제·첨부 가져오기는 옮겨진 뒤의 권한과 상태로 판정한다(WP-3416). 첨부 올리기·지우기, HTML 편집 시작·편집 중 신호, 트리
 * 락을 기다린 이동도 같다(WP-3458). 트리 락을 기다린 노트·HTML 문서 만들기도 락 뒤의 권한으로 판정하고, HTML 편집 잠금 강제 풀기도 같다(WP-3468).
 * 커밋 전인 내보내기·강등과 겹친 옮기기·삭제도 그 커밋을 기다려 판정한다(WP-3489).
 *
 * <p>이동을 트랜잭션을 연 채(커밋 전) 멈춰 두고 옛 스페이스에서만 확실히 편집할 수 있는 사람의 쓰기를 보내, 그 쓰기가 이동의 행 잠금을 기다리게 만들어 결정적으로
 * 재현한다.
 */
@RecordApplicationEvents
class WikiPageMoveSaveAccessRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiPageRepository pages;
  @Autowired WikiSpaceRepository spaceRepository;
  @Autowired org.jooq.DSLContext dsl;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiRevisionService revisionService;
  @Autowired WikiRevisionRepository revisions;
  @Autowired WikiShareService shareService;
  @Autowired WikiAttachmentService attachmentService;
  @Autowired StagedUploadService stagedUploadService;
  @Autowired WikiHtmlLockService htmlLockService;
  @Autowired FileStore fileStore;
  @Autowired ApplicationEvents events;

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
          // 올린 첨부의 바이너리도 지운다 — 커밋되는 테스트라 디스크에 남는다.
          baseDsl
              .select(FILE.STORAGE_PATH)
              .from(FILE)
              .where(FILE.UPLOADED_BY.in(users))
              .fetch(FILE.STORAGE_PATH)
              .forEach(path -> fileStore.deleteWithDerived(path, null));
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(users)).execute();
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
  void 같은_스페이스에서_공유_폴더_밖으로_옮기면_겹친_공유_편집자의_저장은_거절된다() throws Exception {
    String token = shareFolderAndPutPageInside();
    long outsider = user();

    Object result = race(this::moveToRootInSameSpace, () -> renameWithToken(outsider, token));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
    assertThat(read().title()).isEqualTo("원래 제목");
  }

  @Test
  void 같은_스페이스에서_공유_폴더_안에_남으면_겹친_공유_편집자의_저장은_저장된다() throws Exception {
    String token = shareFolderAndPutPageInside();
    Long folderId = callInTenant(1L, () -> pageService.get(owner, pageId).parentId());
    long outsider = user();

    Object result =
        race(
            () -> pageService.move(owner, pageId, new MovePageRequest(folderId, 0)),
            () -> renameWithToken(outsider, token));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("새 제목");
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_삭제는_거절되고_하위까지_남는다() throws Exception {
    long childId = child();

    Object result = race(this::moveToTarget, this::deleteAsEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertMovedButUnchanged();
    assertThat(pageService.get(owner, childId).spaceId()).isEqualTo(targetId);
    assertThat(events.stream(WikiPageDeletedEvent.class)).isEmpty();
  }

  @Test
  void 새_스페이스에서_보기만_할_수_있으면_겹친_삭제는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");

    Object result = race(this::moveToTarget, this::deleteAsEditor);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertMovedButUnchanged();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_삭제가_되고_새_스페이스에_알린다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    long childId = child();

    Object result = race(this::moveToTarget, this::deleteAsEditor);

    assertThat(result).isEqualTo("삭제됨");
    TenantContext.set(1L);
    assertThatThrownBy(() -> pageService.get(owner, pageId))
        .isInstanceOf(WikiPageNotFoundException.class);
    assertThatThrownBy(() -> pageService.get(owner, childId))
        .isInstanceOf(WikiPageNotFoundException.class);
    assertThat(events.stream(WikiPageDeletedEvent.class))
        .singleElement()
        .satisfies(e -> assertThat(e.spaceId()).isEqualTo(targetId));
  }

  @Test
  void 공유가_있는_노트의_이동과_겹친_삭제도_교착_없이_새_스페이스_권한으로_거절된다() throws Exception {
    // 공유 행이 있으면 삭제는 노트 행이 아니라 공유 행에서 먼저 기다린다 — 이동(공유 행 → 노트 행)과 같은 순서라 교착하지 않는다.
    String token = editShare(owner);

    Object result = race(this::moveToTarget, this::deleteAsEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertMovedButUnchanged();
    assertThat(renameWithToken(user(), token).title()).isEqualTo("새 제목");
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_첨부_가져오기는_거절되고_묶이지_않는다() throws Exception {
    long fileId = stagedFile(editor);

    Object result = race(this::moveToTarget, () -> claimAsEditor(fileId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(boundCount(fileId)).isZero();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_첨부_가져오기가_묶인다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    long fileId = stagedFile(editor);

    Object result = race(this::moveToTarget, () -> claimAsEditor(fileId));

    assertThat(result).isInstanceOf(List.class);
    assertThat(boundCount(fileId)).isEqualTo(1);
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_첨부_올리기는_거절되고_아무것도_남지_않는다() throws Exception {
    long diskBefore = wikiFilesOnDisk();

    Object result = race(this::moveToTarget, () -> uploadAs(editor, null));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(uploadedCount(editor)).isZero();
    assertThat(wikiFilesOnDisk()).isEqualTo(diskBefore);
  }

  @Test
  void 새_스페이스에서_보기만_할_수_있으면_겹친_첨부_올리기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");
    long diskBefore = wikiFilesOnDisk();

    Object result = race(this::moveToTarget, () -> uploadAs(editor, null));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(uploadedCount(editor)).isZero();
    assertThat(wikiFilesOnDisk()).isEqualTo(diskBefore);
  }

  @Test
  void 새_스페이스에서_보기만_할_수_있으면_겹친_첨부_지우기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");
    long fileId = attached();

    Object result = race(this::moveToTarget, () -> deleteAttachmentAsEditor(fileId));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(boundCount(fileId)).isEqualTo(1);
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_첨부_지우기는_거절되고_파일이_남는다() throws Exception {
    long fileId = attached();

    Object result = race(this::moveToTarget, () -> deleteAttachmentAsEditor(fileId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(boundCount(fileId)).isEqualTo(1);
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_첨부_올리기가_되고_새_스페이스에_알린다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(this::moveToTarget, () -> uploadAs(editor, null));

    assertThat(result).isInstanceOf(WikiAttachmentResponse.class);
    assertThat(boundCount(((WikiAttachmentResponse) result).fileId())).isEqualTo(1);
    assertAttachmentNotified(ResourceChangedEvent.OP_CREATED);
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_첨부_지우기가_되고_새_스페이스에_알린다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    long fileId = attached();

    Object result = race(this::moveToTarget, () -> deleteAttachmentAsEditor(fileId));

    assertThat(result).isEqualTo("삭제됨");
    assertThat(boundCount(fileId)).isZero();
    assertAttachmentNotified(ResourceChangedEvent.OP_DELETED);
  }

  @Test
  void 이동이_공유를_해제하면_겹친_공유_편집자의_첨부_올리기는_거절된다() throws Exception {
    String token = editShare(editor);
    long outsider = user();

    Object result = race(this::moveToTarget, () -> uploadAs(outsider, token));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
    assertThat(uploadedCount(outsider)).isZero();
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_HTML_편집_시작은_거절되고_잠금이_생기지_않는다() throws Exception {
    htmlPage();

    Object result = race(this::moveToTarget, () -> htmlLockService.acquire(editor, pageId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(htmlLockCount()).isZero();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_HTML_편집_시작이_잠금을_얻고_새_스페이스에_알린다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    htmlPage();

    Object result = race(this::moveToTarget, () -> htmlLockService.acquire(editor, pageId));

    assertThat(result).isInstanceOf(WikiHtmlLockAcquired.class);
    assertThat(htmlLockCount()).isEqualTo(1);
    assertThat(events.stream(WikiHtmlLockChangedEvent.class))
        .singleElement()
        .satisfies(e -> assertThat(e.spaceId()).isEqualTo(targetId));
  }

  @ParameterizedTest(name = "새 스페이스 보기 멤버={0}")
  @ValueSource(booleans = {false, true})
  void 새_스페이스를_편집할_수_없으면_겹친_HTML_편집_중_신호는_거절되고_잠금도_저장본도_그대로다(boolean viewer) throws Exception {
    if (viewer) {
      spaceService.addMember(owner, targetId, editor, "VIEWER");
    }
    htmlPage();
    UUID token = editSession();
    OffsetDateTime before = lastActiveAt();

    Object result = race(this::moveToTarget, () -> heartbeatAsEditor(token));

    assertThat(result)
        .isInstanceOf(viewer ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(lastActiveAt()).isEqualTo(before);
    assertThat(htmlDraftCount()).isZero();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_HTML_편집_중_신호가_저장본을_남긴다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    htmlPage();
    UUID token = editSession();

    Object result = race(this::moveToTarget, () -> heartbeatAsEditor(token));

    assertThat(result)
        .isInstanceOfSatisfying(WikiHtmlLockStatus.class, s -> assertThat(s.mine()).isTrue());
    assertThat(htmlDraftCount()).isEqualTo(1);
  }

  @Test
  void 원본_스페이스_소유자일_뿐이면_겹친_강제_풀기는_거절되고_잠금이_그대로다() throws Exception {
    long sourceOwner = user();
    spaceService.addMember(owner, sourceId, sourceOwner, "OWNER");
    htmlPage();
    editSession();

    Object result = race(this::moveToTarget, () -> forceReleaseAs(sourceOwner));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
  }

  @Test
  void 새_스페이스의_편집자일_뿐인_원본_소유자의_겹친_강제_풀기는_거절되고_잠금이_그대로다() throws Exception {
    long sourceOwner = user();
    spaceService.addMember(owner, sourceId, sourceOwner, "OWNER");
    spaceService.addMember(owner, targetId, sourceOwner, "EDITOR");
    htmlPage();
    editSession();

    Object result = race(this::moveToTarget, () -> forceReleaseAs(sourceOwner));

    // 새 스페이스에서 보이지만 소유자가 아니므로 403 이다 — 재확인이 EDITOR 로 약해지면 풀려 버린다.
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
  }

  @Test
  void 새_스페이스_소유자의_겹친_강제_풀기는_풀고_새_스페이스에_알린다() throws Exception {
    htmlPage();
    editSession();

    Object result = race(this::moveToTarget, () -> forceReleaseAs(owner));

    assertThat(result).isEqualTo("풀림");
    assertThat(htmlLockCount()).isZero();
    // 편집 시작이 낸 이벤트(쥔 사람 있음)는 빼고 풀림 알림만 본다.
    assertThat(events.stream(WikiHtmlLockChangedEvent.class).filter(e -> e.holderId() == null))
        .singleElement()
        .satisfies(e -> assertThat(e.spaceId()).isEqualTo(targetId));
  }

  /** 트리 락을 기다리는 사이 이동하는 사람이 편집 권한을 잃는 경우들. */
  enum LostEdit {
    같은_스페이스_내보냄(false, false, false),
    같은_스페이스_보기로_강등(false, false, true),
    다른_스페이스로_원본에서_내보냄(true, false, false),
    다른_스페이스로_원본에서_보기로_강등(true, false, true),
    다른_스페이스로_대상에서_내보냄(true, true, false),
    다른_스페이스로_대상에서_보기로_강등(true, true, true);

    /** 다른 스페이스로 옮기는가(아니면 같은 스페이스의 다른 부모로). */
    final boolean across;

    /** 권한을 잃는 곳이 대상 스페이스인가(아니면 원본). */
    final boolean inTarget;

    /** 보기로 강등인가(아니면 내보내기). */
    final boolean demoted;

    LostEdit(boolean across, boolean inTarget, boolean demoted) {
      this.across = across;
      this.inTarget = inTarget;
      this.demoted = demoted;
    }
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(LostEdit.class)
  void 트리_락을_기다리는_사이_편집_권한을_잃으면_이동은_거절되고_노트는_그대로다(LostEdit lost) throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    long folderId = pageService.create(owner, sourceId, new CreatePageRequest(null, "폴더")).id();
    long lostSpace = lost.inTarget ? targetId : sourceId;
    MovePageRequest request =
        lost.across ? new MovePageRequest(null, 0, targetId) : new MovePageRequest(folderId, 0);

    Object result =
        race(
            () -> {
              // 앞선 이동처럼 트리 락을 쥔 채 권한을 거둔다 — 커밋되면 기다리던 이동이 락을 얻는다.
              pages.lockSpaceTrees(sourceId, targetId);
              if (lost.demoted) {
                spaceService.changeRole(owner, lostSpace, editor, "VIEWER");
              } else {
                spaceService.removeMember(owner, lostSpace, editor);
              }
            },
            () -> {
              pageService.move(editor, pageId, request);
              return "옮김";
            });

    assertThat(result)
        .isInstanceOf(
            lost.demoted ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    WikiPageDetail after = read();
    assertThat(after.spaceId()).isEqualTo(sourceId);
    assertThat(after.parentId()).isNull();
  }

  /** 트리 락을 기다리는 사이 만드는 사람이 편집 권한을 잃는 경우들. */
  enum LostCreate {
    노트_내보냄(false, false, false),
    노트_보기로_강등(false, true, false),
    HTML_문서_내보냄(true, false, false),
    HTML_문서_보기로_강등(true, true, false),
    하위_노트_내보냄(false, false, true);

    /** HTML 문서를 만드는가(아니면 노트). */
    final boolean html;

    /** 보기로 강등인가(아니면 내보내기). */
    final boolean demoted;

    /** 부모 노트 아래에 만드는가(아니면 최상위) — 부모가 있는 만들기도 같은 판정을 거치는지 본다. */
    final boolean underParent;

    LostCreate(boolean html, boolean demoted, boolean underParent) {
      this.html = html;
      this.demoted = demoted;
      this.underParent = underParent;
    }
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(LostCreate.class)
  void 트리_락을_기다리는_사이_편집_권한을_잃으면_노트_만들기는_거절되고_아무것도_생기지_않는다(LostCreate lost) throws Exception {
    int before = sourcePageCount();
    // 부모는 원본 스페이스에 미리 만들어 둔 노트다.
    Long parentId = lost.underParent ? pageId : null;

    Object result =
        race(
            () -> {
              // 트리 락을 쥔 채 권한을 거둔다 — 커밋되면 기다리던 만들기가 락을 얻는다.
              pages.lockSpaceTree(sourceId);
              if (lost.demoted) {
                spaceService.changeRole(owner, sourceId, editor, "VIEWER");
              } else {
                spaceService.removeMember(owner, sourceId, editor);
              }
            },
            () ->
                lost.html
                    ? htmlPageService.create(
                        editor, sourceId, new CreateHtmlPageRequest(parentId, "새 문서", "<p>본문</p>"))
                    : pageService.create(
                        editor, sourceId, new CreatePageRequest(parentId, "새 노트")));

    assertThat(result)
        .isInstanceOf(
            lost.demoted ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(sourcePageCount()).isEqualTo(before);
  }

  @ParameterizedTest(name = "강등={0}")
  @ValueSource(booleans = {false, true})
  void 커밋_전인_내보내기_강등과_겹친_노트_만들기는_커밋을_기다려_거절된다(boolean demoted) throws Exception {
    int before = sourcePageCount();

    // 멤버 변경은 트리 락을 잡지 않는다 — 실제 요청처럼 멤버 행만 바꾼 채 커밋 전에 만들기를 보낸다.
    Object result =
        race(
            () -> {
              if (demoted) {
                spaceService.changeRole(owner, sourceId, editor, "VIEWER");
              } else {
                spaceService.removeMember(owner, sourceId, editor);
              }
            },
            () -> pageService.create(editor, sourceId, new CreatePageRequest(null, "새 노트")));

    assertThat(result)
        .isInstanceOf(demoted ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(sourcePageCount()).isEqualTo(before);
  }

  @Test
  void 노트_만들기는_삭제가_쥔_공간_행을_기다리는_동안_멤버_행을_쥐지_않는다() throws Exception {
    // 삭제는 공간 행(FOR UPDATE) → 멤버 행(cascade) 순이다 — 만들기가 멤버 행을 쥔 채 공간 행을 기다리면 서로 기다린다.
    AtomicReference<Boolean> memberFree = new AtomicReference<>();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> spaceRepository.lockForDelete(sourceId),
            () -> pageService.create(editor, sourceId, new CreatePageRequest(null, "새 노트")),
            dsl,
            pid -> {
              if (!RowLockWaits.isBlocked(pid)) return false;
              memberFree.set(
                  RowLockWaits.canLock(
                      "select 1 from wiki_space_member where space_id = ? and user_id = ?"
                          + " for update nowait",
                      sourceId,
                      editor));
              return true;
            },
            "만들기가 공간 행을 기다리지 않고 끝났다");

    assertThat(memberFree.get()).isTrue();
    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  // ── WP-3489: 커밋 전인 내보내기·강등과 겹친 옮기기·삭제 ──
  // 멤버 변경은 트리 락을 잡지 않는다 — 옮기기·삭제가 멤버 행을 잠가 읽지 않으면 옛 역할로 통과한다.

  @Test
  void 내보내기와_겹친_같은_스페이스_옮기기는_거절되고_자리가_그대로다() throws Exception {
    long parentId = otherPage();

    Object result = race(() -> removeEditor(sourceId), () -> moveUnderAsEditor(parentId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(read().parentId()).isNull();
  }

  @Test
  void 강등과_겹친_같은_스페이스_옮기기는_거절된다() throws Exception {
    long parentId = otherPage();

    Object result = race(() -> demoteEditor(sourceId), () -> moveUnderAsEditor(parentId));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(read().parentId()).isNull();
  }

  @Test
  void 원본에서_내보내기와_겹친_다른_스페이스로_옮기기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(() -> removeEditor(sourceId), this::moveToTargetAsEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(read().spaceId()).isEqualTo(sourceId);
  }

  @Test
  void 대상에서_내보내기와_겹친_다른_스페이스로_옮기기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(() -> removeEditor(targetId), this::moveToTargetAsEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(read().spaceId()).isEqualTo(sourceId);
  }

  @Test
  void 대상에서_강등과_겹친_다른_스페이스로_옮기기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result =
        race(
            () -> spaceService.changeRole(owner, targetId, editor, "VIEWER"),
            this::moveToTargetAsEditor);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(read().spaceId()).isEqualTo(sourceId);
  }

  @Test
  void 내보내기와_겹친_삭제는_거절되고_하위까지_남는다() throws Exception {
    child();

    Object result = race(() -> removeEditor(sourceId), this::deleteAsEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(sourcePageCount()).isEqualTo(2);
    assertThat(events.stream(WikiPageDeletedEvent.class).filter(e -> e.pageId() == pageId))
        .isEmpty();
  }

  @Test
  void 강등과_겹친_삭제는_거절된다() throws Exception {
    Object result = race(() -> demoteEditor(sourceId), this::deleteAsEditor);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(sourcePageCount()).isEqualTo(1);
  }

  @Test
  void 내보내기가_롤백되면_겹친_옮기기가_된다() throws Exception {
    long parentId = otherPage();

    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, () -> removeEditor(sourceId), () -> moveUnderAsEditor(parentId));

    assertThat(result).isEqualTo("옮김");
    assertThat(read().parentId()).isEqualTo(parentId);
  }

  @Test
  void 내보내기가_롤백되면_겹친_삭제가_된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, () -> removeEditor(sourceId), this::deleteAsEditor);

    assertThat(result).isEqualTo("삭제됨");
    assertThat(sourcePageCount()).isZero();
  }

  @Test
  void 스페이스_삭제와_겹친_노트_삭제는_교착하지_않고_없는_것으로_끝난다() throws Exception {
    Object result = race(this::deleteSourceSpace, this::deleteAsEditor);

    assertThat(result)
        .isInstanceOfAny(WikiSpaceNotFoundException.class, WikiPageNotFoundException.class);
  }

  @Test
  void 스페이스_삭제와_겹친_노트_옮기기는_교착하지_않고_없는_것으로_끝난다() throws Exception {
    long parentId = otherPage();

    Object result = race(this::deleteSourceSpace, () -> moveUnderAsEditor(parentId));

    assertThat(result)
        .isInstanceOfAny(WikiSpaceNotFoundException.class, WikiPageNotFoundException.class);
  }

  @Test
  void 노트_삭제와_겹친_스페이스_삭제도_교착하지_않는다() throws Exception {
    Object result =
        race(
            this::deleteAsEditor,
            () -> {
              deleteSourceSpace();
              return "스페이스 삭제됨";
            });

    assertThat(result).isEqualTo("스페이스 삭제됨");
    assertThat(callInTenant(1L, () -> baseDsl.fetchCount(WIKI_SPACE, WIKI_SPACE.ID.eq(sourceId))))
        .isZero();
  }

  @ParameterizedTest(name = "삭제={0}")
  @ValueSource(booleans = {false, true})
  void 처음부터_멤버가_아니면_옮기기와_삭제는_트리_락을_기다리지_않고_거절된다(boolean delete) throws Exception {
    long outsider = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> pages.lockSpaceTree(sourceId),
            () -> {
              if (delete) {
                pageService.delete(outsider, pageId);
              } else {
                pageService.move(outsider, pageId, new MovePageRequest(null, 0));
              }
              return "통과";
            });

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
  }

  @Test
  void 기다리는_사이_지워진_노트의_첨부_올리기는_없는_노트로_거절된다() throws Exception {
    long diskBefore = wikiFilesOnDisk();

    Object result = race(() -> pageService.delete(owner, pageId), () -> uploadAs(owner, null));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
    assertThat(wikiFilesOnDisk()).isEqualTo(diskBefore);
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

  @Test
  void 처음부터_멤버가_아니면_노트_만들기는_트리_락을_기다리지_않고_거절된다() throws Exception {
    // 권한 없는 요청이 락 대기열에 서지 않아야 한다 — 트리 락을 쥔 동안 결과가 나와야 한다.
    long outsider = user();
    int before = sourcePageCount();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> pages.lockSpaceTree(sourceId),
            () -> pageService.create(outsider, sourceId, new CreatePageRequest(null, "새 노트")));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(sourcePageCount()).isEqualTo(before);
  }

  @Test
  void 처음부터_소유자가_아니면_강제_풀기는_행_잠금을_기다리지_않고_거절된다() throws Exception {
    // editor 는 편집은 할 수 있어도 소유자가 아니다 — 노트 행이 잠긴 동안 403 이 나와야 한다.
    htmlPage();
    editSession();

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> pages.lockSpaceId(pageId), () -> forceReleaseAs(editor));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
  }

  @Test
  void 기다리는_사이_지워진_노트의_강제_풀기는_없는_노트로_거절된다() throws Exception {
    htmlPage();
    editSession();

    Object result = race(() -> pageService.delete(owner, pageId), () -> forceReleaseAs(owner));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
  }

  @Test
  void 기다리는_사이_다른_사람이_편집을_시작하면_강제_풀기는_그_잠금을_남긴다() throws Exception {
    // WP-3506: 확인 창에는 editor 가 보였는데, 노트 행 잠금을 기다리는 사이 다른 사람의 편집으로 바뀐다.
    htmlPage();
    editSession();

    Object result =
        race(
            () -> {
              htmlLockService.forceRelease(owner, pageId, null);
              htmlLockService.acquire(owner, pageId);
            },
            () -> {
              htmlLockService.forceRelease(owner, pageId, editor);
              return "풀림";
            });

    assertThat(result).isInstanceOf(WikiHtmlLockedException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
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

  /** 경합의 앞쪽 — 같은 스페이스의 최상위로 옮긴다(공유 폴더 밖으로 나간다). */
  private void moveToRootInSameSpace() {
    pageService.move(owner, pageId, new MovePageRequest(null, 0));
  }

  /** 겹친 삭제 — 끝났음을 값으로 알린다(race 는 값 또는 예외를 돌려준다). */
  private Object deleteAsEditor() {
    pageService.delete(editor, pageId);
    return "삭제됨";
  }

  /** 경합의 앞쪽 — 소유자가 editor 를 그 스페이스에서 내보낸다. */
  private void removeEditor(long spaceId) {
    spaceService.removeMember(owner, spaceId, editor);
  }

  /** 경합의 앞쪽 — 소유자가 editor 를 보기로 내린다. */
  private void demoteEditor(long spaceId) {
    spaceService.changeRole(owner, spaceId, editor, "VIEWER");
  }

  /** 경합의 앞쪽 — 소유자가 원본 스페이스를 지운다. */
  private void deleteSourceSpace() {
    spaceService.deleteTeamSpace(owner, sourceId);
  }

  /** 원본 스페이스 최상위의 다른 노트 — 옮기기의 새 부모. */
  private long otherPage() {
    return pageService.create(owner, sourceId, new CreatePageRequest(null, "다른 노트")).id();
  }

  /** 겹친 같은 스페이스 옮기기 — 끝났음을 값으로 알린다. */
  private Object moveUnderAsEditor(long parentId) {
    pageService.move(editor, pageId, new MovePageRequest(parentId, 0));
    return "옮김";
  }

  /** 겹친 다른 스페이스로 옮기기. */
  private Object moveToTargetAsEditor() {
    pageService.move(editor, pageId, new MovePageRequest(null, 0, targetId));
    return "옮김";
  }

  /** 노트의 하위 노트 하나 — 이동·삭제가 하위까지 함께 다루는지 본다. */
  private long child() {
    return pageService.create(owner, sourceId, new CreatePageRequest(pageId, "하위")).id();
  }

  /** 하위 포함 편집 공유를 켠 폴더 노트를 만들어 그 아래로 노트를 옮기고, 그 공유의 토큰을 돌려준다. */
  private String shareFolderAndPutPageInside() {
    long folderId = pageService.create(owner, sourceId, new CreatePageRequest(null, "공유 폴더")).id();
    pageService.move(owner, pageId, new MovePageRequest(folderId, 0));
    return editShare(owner, folderId, true);
  }

  /** creator 가 만든 워크스페이스 전체·편집 공유의 토큰. */
  private String editShare(long creator) {
    return editShare(creator, pageId, false);
  }

  private String editShare(long creator, long sharedPageId, boolean includeChildren) {
    return shareService
        .save(
            creator,
            sharedPageId,
            new WikiPageShareRequest("WORKSPACE", "EDIT", includeChildren, null, null, null, null))
        .token();
  }

  /** 먼저 올려 둔 스테이징 파일 — 첨부 가져오기의 재료. */
  private long stagedFile(long uploader) {
    return callInTenant(
        1L, () -> stagedUploadService.createText(uploader, "메모.txt", "메모").fileId());
  }

  /** 겹친 첨부 가져오기 — 편집자가 올려 둔 파일을 노트에 묶는다. */
  private Object claimAsEditor(long fileId) {
    return attachmentService.claimStaged(editor, pageId, List.of(fileId), null);
  }

  /** 노트에 작은 텍스트 첨부를 올린다(공유 토큰은 nullable). */
  private WikiAttachmentResponse uploadAs(long callerId, String token) {
    var file =
        new MockMultipartFile(
            "file", "메모.txt", "text/plain", "메모".getBytes(StandardCharsets.UTF_8));
    return attachmentService.upload(callerId, pageId, file, token);
  }

  /** 경합 전에 소유자가 올려 커밋해 둔 첨부 — 지우기의 재료. */
  private long attached() {
    return callInTenant(1L, () -> uploadAs(owner, null).fileId());
  }

  /** 겹친 첨부 지우기 — 끝났음을 값으로 알린다. */
  private Object deleteAttachmentAsEditor(long fileId) {
    attachmentService.delete(editor, pageId, fileId);
    return "삭제됨";
  }

  /** 그 사람이 올려 남은 file 행 수. */
  private int uploadedCount(long uploader) {
    return callInTenant(1L, () -> baseDsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(uploader)));
  }

  /** 노트 첨부 저장소(테넌트#1)의 파일 수 — 거절된 올리기가 바이너리를 남기지 않았는지 본다. */
  private long wikiFilesOnDisk() throws IOException {
    Path dir = fileStore.resolve("tenant-1/" + StorageDomain.WIKI.segment());
    if (!Files.exists(dir)) {
      return 0;
    }
    try (Stream<Path> walk = Files.walk(dir)) {
      return walk.filter(Files::isRegularFile).count();
    }
  }

  /** 첨부 변경 알림이 옮겨진 뒤의 스페이스로 한 번 나갔다. */
  private void assertAttachmentNotified(String op) {
    assertThat(
            events.stream(ResourceChangedEvent.class)
                .filter(e -> e.resource().equals(WikiChangeNotifier.RESOURCE_WIKI_ATTACHMENT))
                .filter(e -> e.actorId() == editor && e.op().equals(op)))
        .singleElement()
        .satisfies(e -> assertThat(e.scopeId()).isEqualTo(targetId));
  }

  /** 원본 스페이스의 HTML 문서를 만들어 경합 대상 노트로 바꾼다. */
  private void htmlPage() {
    pageId =
        htmlPageService
            .create(owner, sourceId, new CreateHtmlPageRequest(null, "원래 제목", "<p>첫 원본</p>"))
            .id();
  }

  /** 편집자가 경합 전에 시작해 커밋해 둔 HTML 편집 세션의 표지. */
  private UUID editSession() {
    return callInTenant(1L, () -> htmlLockService.acquire(editor, pageId).token());
  }

  /** 겹친 편집 중 신호 — 고치던 소스를 함께 보낸다. */
  private Object heartbeatAsEditor(UUID token) {
    return htmlLockService.heartbeat(
        editor, pageId, new HtmlLockHeartbeatRequest(token, "<p>고치던 원본</p>", 1, null));
  }

  /** 겹친 강제 풀기 — 끝났음을 값으로 알린다. */
  private Object forceReleaseAs(long callerId) {
    htmlLockService.forceRelease(callerId, pageId, null);
    return "풀림";
  }

  /** HTML 편집 잠금의 마지막 입력 시각. */
  private OffsetDateTime lastActiveAt() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_HTML_EDIT_LOCK.LAST_ACTIVE_AT)
                .from(WIKI_HTML_EDIT_LOCK)
                .where(WIKI_HTML_EDIT_LOCK.PAGE_ID.eq(pageId))
                .fetchSingle(WIKI_HTML_EDIT_LOCK.LAST_ACTIVE_AT));
  }

  /** 원본 스페이스의 노트 행 수. */
  private int sourcePageCount() {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_PAGE, WIKI_PAGE.SPACE_ID.eq(sourceId)));
  }

  private int htmlDraftCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_HTML_DRAFT, WIKI_HTML_DRAFT.PAGE_ID.eq(pageId)));
  }

  private int htmlLockCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_HTML_EDIT_LOCK, WIKI_HTML_EDIT_LOCK.PAGE_ID.eq(pageId)));
  }

  private int boundCount(long fileId) {
    return callInTenant(
        1L,
        () -> baseDsl.fetchCount(WIKI_PAGE_ATTACHMENT, WIKI_PAGE_ATTACHMENT.FILE_ID.eq(fileId)));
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
