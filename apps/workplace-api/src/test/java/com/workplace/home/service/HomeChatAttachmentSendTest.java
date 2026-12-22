package com.workplace.home.service;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.HOME_SESSION;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.RowLockWaits.awaitLockWaiter;
import static com.workplace.support.RowLockWaits.awaitQuietly;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.workplace.global.realtime.StreamingGenerationRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.HomeAttachmentTestSupport;
import com.workplace.home.dto.HomeMessageResponse;
import com.workplace.home.exception.HomeAttachmentInvalidException;
import com.workplace.home.exception.HomeChatConcurrencyLimitException;
import com.workplace.home.exception.HomeChatSessionBusyException;
import com.workplace.home.exception.HomeSessionNotFoundException;
import com.workplace.home.repository.HomeSessionRepository;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/** WP-234: 전송 시 첨부 연결 — 같은 트랜잭션의 연결·승격·추출 요청, 첨부만 전송, 입력·소유·상한 검증과 동시성. */
class HomeChatAttachmentSendTest extends HomeAttachmentTestSupport {

  private static final String INVALID = "첨부 파일을 사용할 수 없어요. 파일을 다시 올려 주세요.";

  @Test
  void 첨부와_함께_보내면_USER_메시지에_연결되고_영구승격과_추출요청이_된다() throws Exception {
    long uid = user();
    long pdf = upload(uid, "a.pdf", "application/pdf", "%PDF".getBytes());
    long png = upload(uid, "b.png", "image/png", new byte[] {1});
    stubDoneFor(uid, "확인했어요");

    // 펌프를 호출 스레드에서 돌린다(WP-1918) — startChat 이 돌아올 때 펌프가 끝나 있어 래치가 필요 없다.
    try (var ignored = HomeChatPumpTestSupport.inline(chatService)) {
      chatService.startChat(
          uid, null, "요약해 줘", null, List.of(pdf, png), null, null, null, HomeQueryOrigin.TYPED);
    }

    UUID sid = onlySession(uid);
    long userMsgId = sessionService.getMessages(uid, sid).get(0).id();
    assertThat(messageIdOf(pdf)).isEqualTo(userMsgId);
    assertThat(messageIdOf(png)).isEqualTo(userMsgId);
    assertThat(expiresAtOf(pdf)).isNull();
    assertThat(expiresAtOf(png)).isNull();
    assertThat(extraction(pdf)).containsExactly("PENDING", "TEXT_ONLY");
    assertThat(extraction(png)).containsExactly("SKIPPED", "TEXT_ONLY");
    assertThat(sentRequest().query()).isEqualTo("요약해 줘");
  }

  @Test
  void 첨부만_보내면_빈_본문으로_저장하고_제목은_첫_파일명이다() throws Exception {
    long uid = user();
    long pdf = upload(uid, "회의록.pdf", "application/pdf", "%PDF".getBytes());
    stubDoneFor(uid, "읽었어요");

    try (var ignored = HomeChatPumpTestSupport.inline(chatService)) {
      chatService.startChat(
          uid, null, "   ", null, List.of(pdf), null, null, null, HomeQueryOrigin.TYPED);
    }

    UUID sid = onlySession(uid);
    assertThat(sessionService.getMessages(uid, sid))
        .filteredOn(m -> "USER".equals(m.role()))
        .extracting(HomeMessageResponse::content)
        .containsExactly("");
    assertThat(sessionService.list(uid, null, 10).items().get(0).title()).isEqualTo("회의록.pdf");
    // ai-agent 에는 정규화된 빈 문자열이 간다(공백만 보내지 않음).
    assertThat(sentRequest().query()).isEqualTo("");
  }

  @Test
  void 쓸_수_없는_fileId_는_같은_문구로_400_이고_새_세션도_만들지_않는다() throws Exception {
    long uid = user();
    long other = user();
    long foreign = upload(other, "x.pdf", "application/pdf", "%PDF".getBytes());
    long expired = upload(uid, "old.pdf", "application/pdf", "%PDF".getBytes());
    inTx(
        () ->
            dsl.update(FILE)
                .set(FILE.EXPIRES_AT, OffsetDateTime.now().minusHours(1))
                .where(FILE.ID.eq(expired))
                .execute());
    // 다른 기능에 붙어 영구가 된 파일 흉내 — 임시가 아니면 홈은 받지 않는다.
    long permanent = upload(uid, "perm.pdf", "application/pdf", "%PDF".getBytes());
    inTx(() -> dsl.update(FILE).setNull(FILE.EXPIRES_AT).where(FILE.ID.eq(permanent)).execute());
    UUID used = sessionService.create(uid).id();
    long bound = upload(uid, "b.pdf", "application/pdf", "%PDF".getBytes());
    attachmentService.appendUserMessage(uid, used, "먼저", List.of(bound), HomeQueryOrigin.TYPED);
    int before = sessionCount(uid);

    for (long id : new long[] {foreign, expired, permanent, bound, Long.MAX_VALUE}) {
      assertThatThrownBy(
              () ->
                  chatService.startChat(
                      uid, null, "봐 줘", null, List.of(id), null, null, null, HomeQueryOrigin.TYPED))
          .isInstanceOf(HomeAttachmentInvalidException.class)
          .hasMessage(INVALID);
    }
    assertThat(sessionCount(uid)).isEqualTo(before);
    verify(chatClient, never()).composeStream(any(), any(), any(), any(), any(), any(), any());
  }

  /**
   * WP-423: 노트에 묶인 임시 이미지(업로드 때 묶고도 임시로 두는 노트 첨부)는 홈 메시지에 묶이지 않는다 — 홈 자체 조건(임시·미연결)만으로는 못 거르므로 공용
   * 바인딩 조회로 거절한다. 같은 문구의 400 이고 새 세션도 만들지 않는다.
   */
  @Test
  void 내_노트_이미지_임시_노트에_묶임은_홈_메시지에_묶이지_않음() {
    long uid = user();
    long file = upload(uid, "wiki.png", "image/png", "png".getBytes());
    inTx(
        () -> {
          long spaceId =
              dsl.insertInto(WIKI_SPACE)
                  .set(WIKI_SPACE.TYPE, "TEAM")
                  .set(WIKI_SPACE.NAME, "홈 거절 공간")
                  .set(WIKI_SPACE.OWNER_ID, uid)
                  .set(WIKI_SPACE.TENANT_ID, 1L)
                  .returning(WIKI_SPACE.ID)
                  .fetchOne()
                  .getId();
          long pageId =
              dsl.insertInto(WIKI_PAGE)
                  .set(WIKI_PAGE.SPACE_ID, spaceId)
                  .set(WIKI_PAGE.TITLE, "홈 거절 페이지")
                  .set(WIKI_PAGE.TENANT_ID, 1L)
                  .returning(WIKI_PAGE.ID)
                  .fetchOne()
                  .getId();
          return dsl.insertInto(WIKI_PAGE_ATTACHMENT)
              .set(WIKI_PAGE_ATTACHMENT.FILE_ID, file)
              .set(WIKI_PAGE_ATTACHMENT.PAGE_ID, pageId)
              .set(WIKI_PAGE_ATTACHMENT.ATTACHED_BY, uid)
              .execute();
        });
    try {
      int before = sessionCount(uid);
      assertThatThrownBy(
              () ->
                  chatService.startChat(
                      uid,
                      null,
                      "봐 줘",
                      null,
                      List.of(file),
                      null,
                      null,
                      null,
                      HomeQueryOrigin.TYPED))
          .isInstanceOf(HomeAttachmentInvalidException.class)
          .hasMessage(INVALID);
      assertThat(sessionCount(uid)).isEqualTo(before);
      assertThat(messageIdOf(file)).isNull();
    } finally {
      // 노트 시드는 file 정리 전에 지운다(space.owner → user FK).
      inTx(
          () -> {
            dsl.deleteFrom(WIKI_PAGE_ATTACHMENT)
                .where(WIKI_PAGE_ATTACHMENT.FILE_ID.eq(file))
                .execute();
            dsl.deleteFrom(WIKI_PAGE).where(WIKI_PAGE.TITLE.eq("홈 거절 페이지")).execute();
            return dsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.eq(uid)).execute();
          });
    }
  }

  @Autowired StreamingGenerationRegistry registry;

  /** 홈 채팅 슬롯을 직접 잡는다 — 생성 중 상태를 흉내 내 409·429 를 만든다(WP-190). */
  private StreamingGenerationRegistry.Reservation hold(long uid, String key) {
    return registry.reserve(
        uid, new StreamingGenerationRegistry.GenerationTag(HomeChatService.scope(), key), 3);
  }

  @Test
  void 같은_대화가_생성_중이라_409_로_거절되면_첨부를_연결하지_않고_질문도_남기지_않는다() {
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    long pdf = upload(uid, "a.pdf", "application/pdf", "%PDF".getBytes());
    StreamingGenerationRegistry.Reservation busy = hold(uid, sid.toString());
    try {
      assertThatThrownBy(
              () ->
                  chatService.startChat(
                      uid, sid, "봐 줘", null, List.of(pdf), null, null, null, HomeQueryOrigin.TYPED))
          .isInstanceOf(HomeChatSessionBusyException.class);
    } finally {
      busy.release();
    }
    // WP-190 × WP-234: 예약이 저장보다 먼저라 거절된 요청의 첨부는 임시 상태 그대로(연결·승격 없음) — 같은 파일로 다시 보낼 수 있다.
    assertThat(messageIdOf(pdf)).isNull();
    assertThat(expiresAtOf(pdf)).isNotNull();
    assertThat(sessionService.getMessages(uid, sid)).isEmpty();
  }

  @Test
  void 상한으로_429_거절되면_새_세션도_첨부_연결도_남기지_않는다() {
    long uid = user();
    long pdf = upload(uid, "a.pdf", "application/pdf", "%PDF".getBytes());
    List<StreamingGenerationRegistry.Reservation> held = new ArrayList<>();
    try {
      for (int i = 0; i < 3; i++) held.add(hold(uid, UUID.randomUUID().toString()));
      assertThatThrownBy(
              () ->
                  chatService.startChat(
                      uid,
                      null,
                      "봐 줘",
                      null,
                      List.of(pdf),
                      null,
                      null,
                      null,
                      HomeQueryOrigin.TYPED))
          .isInstanceOf(HomeChatConcurrencyLimitException.class);
    } finally {
      held.forEach(StreamingGenerationRegistry.Reservation::release);
    }
    assertThat(sessionCount(uid)).isZero();
    assertThat(messageIdOf(pdf)).isNull();
    assertThat(expiresAtOf(pdf)).isNotNull();
  }

  @Test
  void 개수_중복_null_빈_메시지는_400_한국어_사유() {
    long uid = user();
    long f = upload(uid, "a.txt", "text/plain", "x".getBytes());
    List<Long> eleven = new ArrayList<>();
    for (long i = 1; i <= 11; i++) eleven.add(i);

    assertThatThrownBy(
            () ->
                chatService.startChat(
                    uid, null, "q", null, eleven, null, null, null, HomeQueryOrigin.TYPED))
        .hasMessage("한 번에 첨부할 수 있는 파일은 최대 10개예요.");
    assertThatThrownBy(
            () ->
                chatService.startChat(
                    uid, null, "q", null, List.of(f, f), null, null, null, HomeQueryOrigin.TYPED))
        .hasMessage("같은 파일이 두 번 첨부됐어요.");
    assertThatThrownBy(
            () ->
                chatService.startChat(
                    uid,
                    null,
                    "q",
                    null,
                    Arrays.asList(f, null),
                    null,
                    null,
                    null,
                    HomeQueryOrigin.TYPED))
        .hasMessage(INVALID);
    assertThatThrownBy(
            () ->
                chatService.startChat(
                    uid, null, " ", null, List.of(), null, null, null, HomeQueryOrigin.TYPED))
        .isInstanceOf(HomeAttachmentInvalidException.class)
        .hasMessage(HomeAttachmentService.MSG_EMPTY);
    assertThatThrownBy(
            () ->
                chatService.startChat(
                    uid, null, null, null, null, null, null, null, HomeQueryOrigin.TYPED))
        .hasMessage(HomeAttachmentService.MSG_EMPTY);
    assertThat(sessionCount(uid)).isZero();
    assertThat(expiresAtOf(f)).isNotNull();
  }

  @Test
  void 세션당_30개를_넘기면_400_이고_실패한_전송은_아무것도_남기지_않는다() {
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    attachmentService.appendUserMessage(uid, sid, "1", uploadMany(uid, 10), HomeQueryOrigin.TYPED);
    attachmentService.appendUserMessage(uid, sid, "2", uploadMany(uid, 10), HomeQueryOrigin.TYPED);
    attachmentService.appendUserMessage(uid, sid, "3", uploadMany(uid, 5), HomeQueryOrigin.TYPED);
    int messagesBefore = sessionService.getMessages(uid, sid).size();
    List<Long> six = uploadMany(uid, 6);

    assertThatThrownBy(
            () -> attachmentService.appendUserMessage(uid, sid, "초과", six, HomeQueryOrigin.TYPED))
        .isInstanceOf(HomeAttachmentInvalidException.class)
        .hasMessage("이 대화에는 파일을 최대 30개까지 첨부할 수 있어요. 새 대화를 열어 주세요.");
    assertThat(sessionService.getMessages(uid, sid)).hasSize(messagesBefore);
    assertThat(messageIdOf(six.get(0))).isNull();
    assertThat(expiresAtOf(six.get(0))).isNotNull();

    attachmentService.appendUserMessage(uid, sid, "딱 30", six.subList(0, 5), HomeQueryOrigin.TYPED);
    assertThat(countInSession(sid)).isEqualTo(30);
  }

  @Test
  void 동시_전송도_세션_상한을_넘지_않는다() throws Exception {
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    attachmentService.appendUserMessage(uid, sid, "1", uploadMany(uid, 10), HomeQueryOrigin.TYPED);
    attachmentService.appendUserMessage(uid, sid, "2", uploadMany(uid, 10), HomeQueryOrigin.TYPED);
    attachmentService.appendUserMessage(uid, sid, "3", uploadMany(uid, 5), HomeQueryOrigin.TYPED);
    List<Long> a = uploadMany(uid, 5);
    List<Long> b = uploadMany(uid, 5);

    List<Boolean> results = race(() -> send(uid, sid, a), () -> send(uid, sid, b));
    assertThat(results).containsExactlyInAnyOrder(true, false);
    assertThat(countInSession(sid)).isEqualTo(30);
  }

  @Test
  void 같은_파일을_두_세션에_동시에_붙여도_하나만_성공하고_오류는_400_이다() throws Exception {
    long uid = user();
    UUID s1 = sessionService.create(uid).id();
    UUID s2 = sessionService.create(uid).id();
    long f = upload(uid, "a.pdf", "application/pdf", "%PDF".getBytes());

    List<Boolean> results = race(() -> send(uid, s1, List.of(f)), () -> send(uid, s2, List.of(f)));
    assertThat(results).containsExactlyInAnyOrder(true, false);
    assertThat(countInSession(s1) + countInSession(s2)).isEqualTo(1);
  }

  @Autowired private HomeSessionRepository sessionRepo;

  /**
   * 소유 확인은 통과했는데 세션 행 잠금을 기다리는 사이 세션이 지워지면 404 다. 잠금 결과(false)를 무시하고 진행하면 USER 메시지 INSERT 가 FK
   * 위반(500)이 될 수 있다.
   */
  @Test
  void 잠금_대기_중_세션이_삭제되면_404_이고_메시지도_첨부_연결도_남지_않는다() throws Exception {
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    List<Long> ids = uploadMany(uid, 1);

    assertThat(sendWhileSessionDeleted(uid, sid, ids))
        .isInstanceOf(HomeSessionNotFoundException.class);
    assertThat(messageIdOf(ids.get(0))).isNull();
    assertThat(expiresAtOf(ids.get(0))).isNotNull();
  }

  /** 잠금에서 세션이 없어졌으면 파일 판정까지 가지 않는다 — 쓸 수 없는 파일이어도 400 이 아니라 404(세션 없음이 먼저). */
  @Test
  void 잠금_대기_중_세션이_삭제되면_파일_판정보다_404_가_먼저다() throws Exception {
    long uid = user();
    UUID sid = sessionService.create(uid).id();

    assertThat(sendWhileSessionDeleted(uid, sid, List.of(Long.MAX_VALUE)))
        .isInstanceOf(HomeSessionNotFoundException.class);
  }

  /**
   * 첨부 전송이 세션 행을 잠근 채 파일을 붙이고 영구 승격하는 사이 세션을 지우면, 삭제는 그 잠금을 기다렸다가 전송이 붙인 파일까지 만료 표시한다. 잠금 없이 만료 표시를
   * 먼저 하면 아직 커밋되지 않은 연결을 보지 못해 그 파일이 영구(만료 없음)로 남고, 연결은 CASCADE 로 지워져 영영 치워지지 않는다.
   */
  @Test
  void 첨부_전송이_세션_잠금을_쥔_사이_삭제해도_전송이_붙인_파일까지_만료된다() throws Exception {
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    List<Long> ids = uploadMany(uid, 1);
    CountDownLatch bound = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      // 1) 전송이 한 트랜잭션 안에서 세션 행을 잠그고 파일을 붙여 승격한 뒤, 신호를 받을 때까지 커밋을 미룬다.
      Future<?> sender =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            attachmentService.appendUserMessage(
                                uid, sid, "붙임", ids, HomeQueryOrigin.TYPED);
                            bound.countDown();
                            awaitQuietly(release);
                          });
                } finally {
                  TenantContext.clear();
                }
                return null;
              });
      assertThat(bound.await(10, TimeUnit.SECONDS)).isTrue();
      // 2) 삭제는 소유 확인 뒤 세션 행 잠금에서 기다린다.
      Future<Throwable> deleter =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  sessionService.delete(uid, sid);
                  return null;
                } catch (Throwable t) {
                  return t;
                } finally {
                  TenantContext.clear();
                }
              });
      awaitLockWaiter(deleter);
      // 3) 전송이 커밋되면 삭제가 이어서 그 연결을 보고 만료 표시한다.
      release.countDown();
      sender.get(10, TimeUnit.SECONDS);
      assertThat(deleter.get(10, TimeUnit.SECONDS)).isNull();
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
    assertThat(expiresAtOf(ids.get(0))).isNotNull();
  }

  /** 다른 트랜잭션이 세션 행을 잠근 채로 전송을 보내 잠금 대기에 들게 한 뒤, 세션을 지우고 커밋한다. 전송이 던진 예외(성공이면 null)를 돌려준다. */
  private Throwable sendWhileSessionDeleted(long uid, UUID sid, List<Long> ids) throws Exception {
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      // 1) 다른 트랜잭션이 세션 행을 먼저 잠그고, 신호를 받으면 세션을 지우고 커밋한다.
      Future<?> holder =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            assertThat(sessionRepo.lockForUpdate(sid)).isTrue();
                            locked.countDown();
                            awaitQuietly(release);
                            dsl.deleteFrom(HOME_SESSION).where(HOME_SESSION.ID.eq(sid)).execute();
                          });
                } finally {
                  TenantContext.clear();
                }
                return null;
              });
      assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
      // 2) 전송은 소유 확인을 통과한 뒤 세션 행 잠금에서 기다린다.
      Future<Throwable> sender =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  attachmentService.appendUserMessage(
                      uid, sid, "늦은 전송", ids, HomeQueryOrigin.TYPED);
                  return null;
                } catch (Throwable t) {
                  return t;
                } finally {
                  TenantContext.clear();
                }
              });
      awaitLockWaiter(sender);
      // 3) 세션 삭제가 커밋되면 잠금 조회는 행을 찾지 못한다.
      release.countDown();
      holder.get(10, TimeUnit.SECONDS);
      return sender.get(10, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  /** 다른 스레드에서 전송 — 성공 true, 400 false. 그 밖의 예외(PK 위반 등)는 그대로 던져 테스트를 실패시킨다. */
  private boolean send(long uid, UUID sid, List<Long> ids) {
    TenantContext.set(1L);
    try {
      attachmentService.appendUserMessage(uid, sid, "동시", ids, HomeQueryOrigin.TYPED);
      return true;
    } catch (HomeAttachmentInvalidException e) {
      return false;
    } finally {
      TenantContext.clear();
    }
  }

  /** 두 작업을 같은 출발 신호로 동시에 실행. */
  private List<Boolean> race(Callable<Boolean> x, Callable<Boolean> y) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch start = new CountDownLatch(1);
    try {
      Future<Boolean> fx =
          pool.submit(
              () -> {
                start.await();
                return x.call();
              });
      Future<Boolean> fy =
          pool.submit(
              () -> {
                start.await();
                return y.call();
              });
      start.countDown();
      return List.of(fx.get(15, TimeUnit.SECONDS), fy.get(15, TimeUnit.SECONDS));
    } finally {
      pool.shutdownNow();
      TenantContext.set(1L);
    }
  }
}
