package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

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
import com.workplace.wiki.dto.StoreCollabDocRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiHtmlLockChangedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageUpdatedEvent;
import com.workplace.wiki.repository.WikiEditLockLogRepository;
import com.workplace.wiki.repository.WikiRevisionRepository;
import com.workplace.wiki.service.WikiCollabDocService;
import com.workplace.wiki.service.WikiHtmlLockService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiRevisionService;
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
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/**
 * 제목 저장과 본문 저장이 겹쳐도 200 을 받은 제목이 남는다(WP-3339).
 *
 * <p>제목만 바꾸는 저장은 version 을 올리지 않으므로(WP-290) 본문 저장의 version 검사가 이를 알아채지 못한다. 본문 저장이 먼저 읽어 둔 제목을 다시
 * 쓰면 그 사이 커밋된 새 제목이 사라진다. 제목 저장을 트랜잭션을 연 채(커밋 전) 멈춰 두고 본문 저장을 보내 결정적으로 만든다. 동기화 서버가 꺼진 경로(테스트 기본)가
 * 기본이고, 동기화 서버의 파생 저장은 서비스를 직접 불러 본다. 수정 잠금·전체 폭 토글은 제목을 쓰지 않지만 변경 이벤트에 제목을 싣기에 같은 경합을 본다(WP-3362).
 *
 * <p>스페이스 이동과 겹친 저장·토글은 변경 알림을 옛 스페이스가 아니라 새 스페이스로 보낸다(WP-3413).
 *
 * <p>본문 저장과 겹친 수정 잠금 기록은 그때의 버전을 남기고, 겹친 전체 폭 변경은 나중 값이 남으며 같은 값은 한 번만 알린다(WP-3413).
 *
 * <p>겹친 수정 잠금 켜기·끄기와 HTML 저장도 나중 요청이 남는다 — 앞 요청이 커밋된 값으로 「이미 그 상태」를 판정한다(WP-3416).
 */
@RecordApplicationEvents
class WikiPageTitleBodyRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiCollabDocService collabDocs;
  @Autowired WikiHtmlLockService htmlLockService;
  @Autowired WikiRevisionService revisionService;
  @Autowired WikiRevisionRepository revisions;
  @Autowired WikiEditLockLogRepository editLockLogs;
  @Autowired ApplicationEvents appEvents;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();
  private long owner;
  private long pageId;

  /** 심은 직후 상세 — 제목 「원래 제목」, 본문 「기준」. */
  private WikiPageDetail seeded;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    long spaceId = space("제목경합");
    WikiPageDetail created =
        pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 제목"));
    pageId = created.id();
    seeded = pageService.save(owner, pageId, body(null, "기준", created.version()));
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

  @Test
  void 제목_저장과_겹친_본문_저장은_새_제목을_지킨다() throws Exception {
    Object result =
        race(
            this::renameToNewTitle,
            () -> pageService.save(owner, pageId, body(null, "새 본문", seeded.version())));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    for (WikiPageDetail page : List.of((WikiPageDetail) result, read())) {
      assertThat(page.title()).isEqualTo("새 제목");
      assertThat(page.body()).isEqualTo("새 본문");
      assertThat(page.version()).isEqualTo(seeded.version() + 1);
    }
  }

  @Test
  void 제목_저장과_겹친_본문_저장의_이벤트는_새_제목을_싣는다() throws Exception {
    long before = updatedEventTitles().size();

    Object result =
        race(
            this::renameToNewTitle,
            () -> pageService.save(owner, pageId, body(null, "새 본문", seeded.version())));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    // 제목 저장의 이벤트와 본문 저장의 이벤트 — 둘 다 새 제목이어야 한다.
    assertThat(updatedEventTitles().stream().skip(before)).containsExactly("새 제목", "새 제목");
  }

  @Test
  void 제목을_실은_본문_저장은_보낸_제목으로_바꾼다() throws Exception {
    Object result =
        race(
            this::renameToNewTitle,
            () -> pageService.save(owner, pageId, body("본문 쪽 제목", "새 본문", seeded.version())));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("본문 쪽 제목");
    assertThat(read().body()).isEqualTo("새 본문");
  }

  @Test
  void 제목을_바꾼_뒤_낡은_version_의_본문_저장은_409_이고_새_제목이_남는다() {
    renameToNewTitle();

    assertThatThrownBy(
            () -> pageService.save(owner, pageId, body(null, "새 본문", seeded.version() - 1)))
        .isInstanceOf(WikiConflictException.class);
    assertThat(read().title()).isEqualTo("새 제목");
    assertThat(read().body()).isEqualTo("기준");
  }

  @Test
  void 제목_저장과_겹친_버전_복원은_새_제목을_지킨다() throws Exception {
    // 「기준」 판을 기록해 두고 본문을 바꾼다 — 시간 규칙에 기대지 않고 되돌릴 판을 만든다.
    callInTenant(
        1L,
        () ->
            revisions.snapshot(
                seeded, RevisionReason.SESSION, List.of(owner), null, seeded.updatedAt()));
    pageService.save(owner, pageId, body(null, "바뀐 본문", seeded.version()));

    Object result =
        race(
            this::renameToNewTitle, () -> revisionService.restore(owner, pageId, seeded.version()));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("새 제목");
    assertThat(read().body()).isEqualTo("기준");
  }

  @Test
  void 제목_저장과_겹친_HTML_저장은_새_제목을_지킨다() throws Exception {
    WikiPageDetail html = seedHtml();
    long before = updatedEventTitles().size();

    Object result =
        race(
            this::renameToNewTitle,
            () ->
                htmlPageService.save(
                    owner,
                    pageId,
                    new SaveHtmlPageRequest(null, "<p>새 원본</p>", html.version()),
                    false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    for (WikiPageDetail page : List.of((WikiPageDetail) result, read())) {
      assertThat(page.title()).isEqualTo("새 제목");
      assertThat(page.html()).isEqualTo("<p>새 원본</p>");
      assertThat(page.version()).isEqualTo(html.version() + 1);
    }
    assertThat(updatedEventTitles().stream().skip(before)).containsExactly("새 제목", "새 제목");
  }

  @Test
  void 제목을_실은_HTML_저장은_보낸_제목으로_바꾼다() throws Exception {
    WikiPageDetail html = seedHtml();

    Object result =
        race(
            this::renameToNewTitle,
            () ->
                htmlPageService.save(
                    owner,
                    pageId,
                    new SaveHtmlPageRequest("원본 쪽 제목", "<p>새 원본</p>", html.version()),
                    false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("원본 쪽 제목");
    assertThat(read().html()).isEqualTo("<p>새 원본</p>");
  }

  @Test
  void 제목_저장과_겹친_HTML_복원은_새_제목을_지킨다() throws Exception {
    // 한 번 저장하면 직전 판(첫 원본)이 그 version 으로 남는다 — 그 판으로 되돌린다.
    WikiPageDetail html = seedHtml();
    htmlPageService.save(
        owner, pageId, new SaveHtmlPageRequest(null, "<p>바뀐 원본</p>", html.version()), false);

    Object result =
        race(this::renameToNewTitle, () -> revisionService.restore(owner, pageId, html.version()));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("새 제목");
    assertThat(read().html()).isEqualTo(html.html());
  }

  @Test
  void 제목_저장과_겹친_동기화_서버_저장의_이벤트는_새_제목을_싣는다() throws Exception {
    long before = updatedEventTitles().size();

    Object result =
        race(
            this::renameToNewTitle,
            () ->
                collabDocs.store(
                    pageId,
                    new StoreCollabDocRequest(
                        "AQ==", "새 본문", List.of(owner), null, false, null, null, null, null, null),
                    System.nanoTime()));

    assertThat(result).isEqualTo(seeded.version() + 1);
    assertThat(read().title()).isEqualTo("새 제목");
    assertThat(read().body()).isEqualTo("새 본문");
    assertThat(updatedEventTitles().stream().skip(before)).containsExactly("새 제목", "새 제목");
  }

  @Test
  void 제목_저장과_겹친_수정_잠금의_이벤트는_새_제목을_싣는다() throws Exception {
    long before = updatedEventTitles().size();
    Object result =
        race(this::renameToNewTitle, () -> pageService.setEditLock(owner, pageId, true, null));
    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().editLocked()).isTrue();
    assertThat(updatedEventTitles().stream().skip(before)).containsExactly("새 제목", "새 제목");
  }

  @Test
  void 제목_저장과_겹친_전체_폭_저장의_이벤트는_새_제목을_싣는다() throws Exception {
    long before = updatedEventTitles().size();
    Object result =
        race(
            this::renameToNewTitle,
            () ->
                pageService.save(
                    owner, pageId, new SavePageRequest(null, null, null, false, true)));
    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().fullWidth()).isTrue();
    assertThat(updatedEventTitles().stream().skip(before)).containsExactly("새 제목", "새 제목");
  }

  /** 스페이스 이동과 겹쳐 보는 요청들 — 모두 저장 알림(wiki.page.updated)을 낸다. */
  enum OverlappingWrite {
    제목_저장,
    전체_폭_저장,
    수정_잠금_켜기,
    본문_저장,
    동기화_서버_저장
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(OverlappingWrite.class)
  void 스페이스_이동과_겹친_저장_토글의_알림은_새_스페이스로만_간다(OverlappingWrite write) throws Exception {
    long targetId = space("옮길곳");
    Callable<Object> second =
        switch (write) {
          case 제목_저장 ->
              () -> pageService.save(owner, pageId, new SavePageRequest("새 제목", null, null, false));
          case 전체_폭_저장 ->
              () ->
                  pageService.save(
                      owner, pageId, new SavePageRequest(null, null, null, false, true));
          case 수정_잠금_켜기 -> () -> pageService.setEditLock(owner, pageId, true, null);
          case 본문_저장 -> () -> pageService.save(owner, pageId, body(null, "새 본문", seeded.version()));
          case 동기화_서버_저장 ->
              () ->
                  collabDocs.store(
                      pageId,
                      new StoreCollabDocRequest(
                          "AQ==",
                          "새 본문",
                          List.of(owner),
                          null,
                          false,
                          null,
                          null,
                          null,
                          null,
                          null),
                      System.nanoTime());
        };
    long before = updatedEventSpaces().size();

    Object result = race(() -> moveTo(targetId), second);

    assertThat(result).isNotInstanceOf(Throwable.class);
    assertThat(updatedEventSpaces().stream().skip(before)).containsExactly(targetId);
  }

  @Test
  void 스페이스_이동과_겹친_HTML_저장의_알림은_새_스페이스로만_간다() throws Exception {
    WikiPageDetail html = seedHtml();
    UUID token = htmlLockService.acquire(owner, pageId).token();
    long targetId = space("옮길곳");
    long before = updatedEventSpaces().size();
    long lockBefore = lockEventSpaces().size();

    Object result =
        race(
            () -> moveTo(targetId),
            () ->
                htmlPageService.save(
                    owner,
                    pageId,
                    new SaveHtmlPageRequest(null, "<p>새 원본</p>", html.version(), token),
                    false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(updatedEventSpaces().stream().skip(before)).containsExactly(targetId);
    // 저장이 편집을 끝내며 내는 잠금 풀림 알림도 새 스페이스로 간다.
    assertThat(lockEventSpaces().stream().skip(lockBefore)).containsExactly(targetId);
  }

  @Test
  void 본문_저장과_겹친_수정_잠금_기록에는_잠근_때의_버전이_남는다() throws Exception {
    Object result =
        race(
            () -> pageService.save(owner, pageId, body(null, "새 본문", seeded.version())),
            () -> pageService.setEditLock(owner, pageId, true, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(latestLog().locked()).isTrue();
    assertThat(latestLog().pageVersion()).isEqualTo(seeded.version() + 1);
  }

  @Test
  void 동기화_서버_저장과_겹친_잠금_해제_기록에는_푼_때의_버전이_남는다() throws Exception {
    pageService.setEditLock(owner, pageId, true, null);

    Object result =
        race(
            () ->
                collabDocs.store(
                    pageId,
                    new StoreCollabDocRequest(
                        "AQ==", "새 본문", List.of(owner), null, false, null, null, null, null, null),
                    System.nanoTime()),
            () -> pageService.setEditLock(owner, pageId, false, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(latestLog().locked()).isFalse();
    assertThat(latestLog().pageVersion()).isEqualTo(seeded.version() + 1);
  }

  @Test
  void 겹친_전체_폭_변경은_나중_요청의_값이_남는다() throws Exception {
    long before = updatedEventSpaces().size();

    Object result = race(() -> saveFullWidth(true), () -> saveFullWidth(false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(((WikiPageDetail) result).fullWidth()).isFalse();
    assertThat(read().fullWidth()).isFalse();
    assertThat(updatedEventSpaces().stream().skip(before)).hasSize(2);
  }

  @Test
  void 겹친_같은_값의_전체_폭_변경은_한_번만_알린다() throws Exception {
    long before = updatedEventSpaces().size();

    Object result = race(() -> saveFullWidth(true), () -> saveFullWidth(true));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().fullWidth()).isTrue();
    assertThat(updatedEventSpaces().stream().skip(before)).hasSize(1);
  }

  @Test
  void 수정_잠금과_겹친_전체_폭_변경은_거절된다() throws Exception {
    Object result =
        race(() -> pageService.setEditLock(owner, pageId, true, null), () -> saveFullWidth(true));

    assertThat(result).isInstanceOf(WikiPageEditLockedException.class);
    assertThat(read().fullWidth()).isFalse();
  }

  @Test
  void 겹친_수정_잠금_켜기와_끄기는_나중_요청의_끄기가_남는다() throws Exception {
    Object result = race(() -> setEditLock(true), () -> setEditLock(false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(((WikiPageDetail) result).editLocked()).isFalse();
    assertThat(read().editLocked()).isFalse();
    assertThat(latestLog().locked()).isFalse();
  }

  @Test
  void 겹친_수정_잠금_끄기와_켜기는_나중_요청의_켜기가_남는다() throws Exception {
    setEditLock(true);

    Object result = race(() -> setEditLock(false), () -> setEditLock(true));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(((WikiPageDetail) result).editLocked()).isTrue();
    assertThat(read().editLocked()).isTrue();
    assertThat(latestLog().locked()).isTrue();
  }

  @Test
  void 겹친_같은_수정_잠금은_한_번만_기록하고_알린다() throws Exception {
    long before = updatedEventSpaces().size();

    Object result = race(() -> setEditLock(true), () -> setEditLock(true));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().editLocked()).isTrue();
    assertThat(callInTenant(1L, () -> editLockLogs.list(pageId, 10))).hasSize(1);
    assertThat(updatedEventSpaces().stream().skip(before)).hasSize(1);
  }

  @Test
  void 제목_저장과_겹친_내용이_같은_HTML_저장은_보낸_제목으로_바꾼다() throws Exception {
    WikiPageDetail html = seedHtml();

    Object result =
        race(
            this::renameToNewTitle,
            () ->
                htmlPageService.save(
                    owner,
                    pageId,
                    new SaveHtmlPageRequest("원래 제목", html.html(), html.version()),
                    false));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(((WikiPageDetail) result).title()).isEqualTo("원래 제목");
    assertThat(read().title()).isEqualTo("원래 제목");
  }

  /** 수정 잠금 켜기·끄기. */
  private WikiPageDetail setEditLock(boolean locked) {
    return pageService.setEditLock(owner, pageId, locked, null);
  }

  /** 「전체 폭」만 바꾸는 저장. */
  private WikiPageDetail saveFullWidth(boolean fullWidth) {
    return pageService.save(owner, pageId, new SavePageRequest(null, null, null, false, fullWidth));
  }

  /** 가장 최근 수정 잠금 켬·끔 기록. */
  private WikiEditLockLogRepository.LogRow latestLog() {
    return callInTenant(1L, () -> editLockLogs.list(pageId, 1).getFirst());
  }

  /** 경합의 앞쪽 — 다른 스페이스의 최상위로 옮긴다. */
  private void moveTo(long targetId) {
    pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId));
  }

  /** 이 페이지의 저장 알림이 향한 스페이스 — 발행 순서대로. */
  private List<Long> updatedEventSpaces() {
    return appEvents.stream(WikiPageUpdatedEvent.class)
        .filter(e -> e.pageId() == pageId)
        .map(WikiPageUpdatedEvent::spaceId)
        .toList();
  }

  /** 이 페이지의 HTML 편집 잠금 알림이 향한 스페이스 — 발행 순서대로. */
  private List<Long> lockEventSpaces() {
    return appEvents.stream(WikiHtmlLockChangedEvent.class)
        .filter(e -> e.pageId() == pageId)
        .map(WikiHtmlLockChangedEvent::spaceId)
        .toList();
  }

  /** 경합 대상을 제목 「원래 제목」의 HTML 문서로 바꾼다 — 이후 rename·read·이벤트 조회가 이 문서를 본다. */
  private WikiPageDetail seedHtml() {
    WikiPageDetail created =
        htmlPageService.create(
            owner, spaces.getFirst(), new CreateHtmlPageRequest(null, "원래 제목", "<p>첫 원본</p>"));
    pageId = created.id();
    return created;
  }

  /** 경합의 앞쪽 — 제목만 바꾸는 저장. */
  private void renameToNewTitle() {
    pageService.save(owner, pageId, new SavePageRequest("새 제목", null, null, false));
  }

  /** 본문 저장 요청 — title 이 null 이면 제목을 안 실은 저장이다(이 결함이 나던 요청). */
  private static SavePageRequest body(String title, String body, int version) {
    return new SavePageRequest(title, body, version, false);
  }

  /** 커밋된 지금 상태를 새로 읽는다 — 저장 응답만 믿지 않고 DB 에 남은 값을 본다. */
  private WikiPageDetail read() {
    TenantContext.set(1L);
    return pageService.get(owner, pageId);
  }

  /** 이 페이지의 저장 알림에 실린 제목 — 발행 순서대로. 경합 스레드에서 발행한 것도 담긴다. */
  private List<String> updatedEventTitles() {
    return appEvents.stream(WikiPageUpdatedEvent.class)
        .filter(e -> e.pageId() == pageId)
        .map(WikiPageUpdatedEvent::title)
        .toList();
  }

  /** 팀 스페이스를 만들고 끝난 뒤 지울 목록에 넣는다(커밋되는 테스트라 직접 지워야 한다). */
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
