package com.workplace.wiki.recording.minutes;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.exception.HomeAssistantNotConfiguredException;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.auth.service.AssistantResolution;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.json.JsonMappers;
import com.workplace.global.outbound.ProviderLimitSignal;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.CollabBodyRejectedException;
import com.workplace.wiki.exception.CollabMergeFailedException;
import com.workplace.wiki.exception.CollabRequestRejectedException;
import com.workplace.wiki.exception.CollabUnavailableException;
import com.workplace.wiki.exception.WikiAccessChangingException;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiEditPermissionLostException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageKindMismatchException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.MinutesState;
import com.workplace.wiki.recording.dto.MinutesStatus;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.minutes.MeetingFactsSource.Meeting;
import com.workplace.wiki.recording.minutes.MinutesItem.EvidenceRef;
import com.workplace.wiki.recording.minutes.MinutesItem.Section;
import com.workplace.wiki.recording.minutes.MinutesJobRepository.Job;
import com.workplace.wiki.recording.minutes.MinutesJobRepository.JobSummary;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingAccess;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.service.WikiPageService;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.type.TypeReference;

/**
 * 녹음으로 회의록을 써서 노트 본문에 넣고 되돌리기(WP-3233).
 *
 * <p>작업 한 건은 wiki_minutes_job 한 행이다. 요청은 권한을 보고 RUNNING 행을 만든 뒤 바로 답하고, 나머지는 실행기({@link
 * MinutesScheduler})가 {@link #advance} 로 한다: 전문을 발화 경계에서 {@value #PART_CHARS}자씩 나눠 항목을 뽑고(앞부분만 잘라
 * 보내지 않는다) 둘 이상이면 합친다 → 항목을 남기고 GENERATED → 편집 권한·녹음을 다시 보고 본문을 다시 읽어 조립 → 읽은 본문(base_body)과 만든
 * 본문(new_body)을 남기고 → 그 기준본으로 3-way 병합(applyFromBase) → APPLIED. 동기화 서버가 멈췄으면 남긴 두 본문으로 넣기만 다시
 * 한다(AI 를 다시 부르지 않는다).
 *
 * <p>되돌리기는 같은 병합을 거꾸로 한다 — 기준본은 우리가 만들어 보낸 new_body, 새 본문은 읽은 base_body. 병합 뒤 본문을 기준본으로 쓰면 그사이 동료가
 * 쓴 글까지 지워지므로 쓰지 않는다.
 *
 * <p>여러 파드 중 하나만 처리하도록 행 선점(lease_until)을 걸고, 결과는 <b>내가 잡은 선점이 그대로일 때만</b> 쓴다. 외부 호출(AI·동기화 서버)
 * 동안에는 트랜잭션을 잡지 않는다. 회의 내용(전문·본문·항목)은 로그에 남기지 않는다(id 와 종류만).
 */
@Slf4j
@Service
public class MinutesService {

  /** 한 번에 AI 에 보내는 전문 크기(글자) — 발화 경계에서 나누고 겹치지 않는다. */
  static final int PART_CHARS = 20_000;

  /** 끝난 작업의 본문·항목을 비우기까지(그 뒤에는 되돌릴 수 없다). */
  static final Duration KEEP_BODIES = Duration.ofDays(7);

  /** 전문을 한 번에 읽는 줄 수. */
  private static final int UTTERANCE_PAGE = 1_000;

  /** 잡은 직후 DB 읽기·조립 동안의 선점. 오래 걸리는 호출 앞에서는 따로 늘린다. */
  private static final Duration READ_LEASE = Duration.ofMinutes(2);

  /** 동기화 서버 병합 한 번의 선점. */
  private static final Duration APPLY_LEASE = Duration.ofMinutes(5);

  /** 되돌리기 한 번의 선점 — 두 번 눌러도 거꾸로 넣기는 하나만 돈다. */
  private static final Duration UNDO_LEASE = Duration.ofMinutes(5);

  /** 동기화 서버가 멈췄을 때 넣기를 다시 하기까지. */
  private static final Duration COLLAB_BACKOFF = Duration.ofMinutes(1);

  /** 항목 뽑기를 잡을 수 있는 횟수 — 서버가 도중에 내려가면 다시 잡는데, 끝없이 AI 를 다시 부르지 않게. */
  private static final int MAX_RUN_ATTEMPTS = 3;

  /** 넣기를 잡을 수 있는 횟수 — 동기화 서버를 1분 간격으로 한 시간쯤 기다린다. */
  private static final int MAX_APPLY_ATTEMPTS = 60;

  /** 동기화 서버가 꺼진 설치에서 본문이 그새 바뀌어 다시 조립하는 횟수. */
  private static final int MAX_COMPOSE_ROUNDS = 3;

  /** 실패 사유 코드. */
  static final String NO_CONTENT = "NO_CONTENT";

  static final String ASSISTANT_LIMIT = "ASSISTANT_LIMIT";
  static final String NO_ASSISTANT = "NO_ASSISTANT";
  static final String AI_FAILED = "AI_FAILED";
  static final String FORBIDDEN = "FORBIDDEN";
  static final String INTERNAL_ERROR = "INTERNAL_ERROR";
  static final String INTERRUPTED = "INTERRUPTED";
  static final String APPLY_FAILED = "APPLY_FAILED";
  static final String EDIT_LOCKED = "EDIT_LOCKED";
  static final String CONFLICT = "CONFLICT";
  static final String COLLAB_UNAVAILABLE = "COLLAB_UNAVAILABLE";

  /** AI 에 참고로 싣는 노트 본문 상한(글자) — 첫 부분 뽑기와 합치기에만 싣는다. 부분마다 본문 전체를 실으면 토큰이 부분 수만큼 곱해진다. */
  static final int NOTES_CHARS = PART_CHARS;

  private static final ZoneId KST = ZoneId.of("Asia/Seoul");
  private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm");
  private static final String[] WEEKDAYS = {"일", "월", "화", "수", "목", "금", "토"};
  private static final TypeReference<List<MinutesItem>> ITEMS_TYPE = new TypeReference<>() {};
  private static final TypeReference<List<String>> LINES_TYPE = new TypeReference<>() {};

  private final MinutesJobRepository jobs;
  private final WikiRecordingRepository recordings;
  private final WikiPageRepository pages;
  private final RecordingAccess access;
  private final WikiPageService pageService;
  private final MinutesAgentClient agent;
  private final AssistantResolver assistantResolver;
  private final AssistantLimitGuard limitGuard;
  private final MeetingFactsSource meetings;
  private final WikiChangeNotifier notifier;
  private final ApplicationEventPublisher publisher;
  private final TransactionTemplate tx;
  private final TransactionTemplate readTx;

  /** AI 호출 한 번의 선점 — 클라이언트 읽기 상한 + 여유. */
  private final Duration callLease;

  public MinutesService(
      MinutesJobRepository jobs,
      WikiRecordingRepository recordings,
      WikiPageRepository pages,
      RecordingAccess access,
      WikiPageService pageService,
      MinutesAgentClient agent,
      AssistantResolver assistantResolver,
      AssistantLimitGuard limitGuard,
      MeetingFactsSource meetings,
      WikiChangeNotifier notifier,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      AiCallTimeouts timeouts) {
    this.jobs = jobs;
    this.recordings = recordings;
    this.pages = pages;
    this.access = access;
    this.pageService = pageService;
    this.agent = agent;
    this.assistantResolver = assistantResolver;
    this.limitGuard = limitGuard;
    this.meetings = meetings;
    this.notifier = notifier;
    this.publisher = publisher;
    this.tx = new TransactionTemplate(txManager);
    this.readTx = new TransactionTemplate(txManager);
    this.readTx.setReadOnly(true);
    this.callLease = MinutesAgentConfig.readTimeout(timeouts).plus(Duration.ofMinutes(1));
  }

  // ── 요청 ────────────────────────────────────────────────────────────────

  /** 노트의 회의록 작성 상태. 공간 VIEWER 이상. */
  public MinutesState state(long callerId, long pageId) {
    return readTx.execute(
        st -> {
          access.requireViewer(callerId, pageId);
          return stateInTx(callerId, pageId);
        });
  }

  /**
   * 회의록 작성을 시작한다(공간 EDITOR, 노트 페이지, 기능 켬). 노트에 진행 중 작업이 있으면 새로 만들지 않고 그 상태를 돌려준다 — 두 사람이 함께 눌러도 작업은
   * 하나다.
   *
   * @param mode null(처음 쓰기) · ADD · REPLACE. 이미 회의록이 있는데 null 이면 409 MINUTES_EXISTS
   */
  public MinutesState start(long callerId, long pageId, String mode) {
    MinutesBody.Mode wanted = mode == null ? null : MinutesBody.Mode.valueOf(mode);
    // 실행기 스레드에는 SecurityContext 가 없어 요청 스레드에서 주체를 잡아 넘긴다(WikiAiService 와 같다).
    AiRunContext actor = AiRunContext.actorFromSecurity(callerId);
    return tx.execute(
        st -> {
          // 노트 행을 잠가 되돌리기와 줄 세운다 — 커밋 안 된 되돌리기 선점을 못 보고 새 작업을 만들거나, 되돌리기가 커밋 안 된 새 작업을 못 보고
          // 옛 회의록을 빼는 일을 막는다. 겹친 이동·삭제도 기다려 옮겨진 뒤의 권한으로 판정한다(WP-3458).
          // 잠금(FOR NO KEY UPDATE)은 그 노트를 참조하는 자식 행 insert(FK 검사의 KEY SHARE)는 막지 않는다.
          access.lockForEdit(callerId, pageId);
          access.requireUsable();
          // 되돌리기(거꾸로 넣기)가 도는 중에 새 작업이 본문을 읽으면 반쯤 되돌린 본문을 기준본으로 쓴다 — 끝날 때까지 막는다.
          if (jobs.undoInProgress(pageId)) {
            throw RecordingException.minutesUndoBusy();
          }
          if (jobs.findActive(pageId).isEmpty()) {
            requireAssistant(callerId);
            Pool pool = pool(pageId, bodyOf(pageId));
            MinutesBody.Mode chosen = wanted;
            if (chosen == null) {
              if (pool.hasMinutes()) {
                throw RecordingException.minutesExists(pool.canAdd());
              }
              chosen = MinutesBody.Mode.FILL;
            }
            List<Long> ids = pool.recordingsFor(chosen);
            if (ids.isEmpty()) {
              throw RecordingException.noMinutesRecordings();
            }
            // 다른 요청이 막 만들었으면 비어 돌아온다 — 그 작업의 상태를 돌려준다.
            jobs.insertRunning(pageId, callerId, chosen, ids)
                .ifPresent(
                    id -> {
                      changed(pageId, callerId);
                      publisher.publishEvent(
                          new MinutesAdvanceRequested(TenantContext.require(), id, actor));
                    });
          }
          return stateInTx(callerId, pageId);
        });
  }

  /**
   * 본문에 넣은 회의록을 되돌린다 — 누른 사람만, 넣은 지 7일 안에. 기준본 = 우리가 만들어 보낸 본문, 새 본문 = 만들 때 읽은 본문으로 거꾸로 병합해 그사이 동료가
   * 쓴 글은 남긴다. 빈 노트에 쓴 회의록이면 새 본문이 비므로 빈 본문을 허용한다.
   *
   * <p>병합은 됐는데 응답을 잃었을 수 있다(읽기 시간 초과 등) — 오류로 끝내기 전에 본문을 보고, 이미 되돌려졌으면 되돌린 것으로 마친다.
   */
  public MinutesState undo(long callerId, long pageId, long jobId) {
    Undoing c =
        tx.execute(
            st -> {
              // 노트 권한을 먼저 본다 — 권한이 없으면 작업 행을 읽지도 잠그지도 않는다. 이어 노트 행을 잠가 「새로 추가」 시작·이동·삭제와 줄
              // 세운다 — 커밋 안 된 새 작업이 있으면 그 커밋을 기다렸다가 아래 검사에서 보고, 옮겨졌으면 새 권한으로 판정한다(WP-3458).
              access.lockForEdit(callerId, pageId);
              access.requireUsable();
              Job j =
                  jobs.lock(jobId)
                      .filter(found -> found.pageId() == pageId)
                      .orElseThrow(RecordingException::minutesNotFound);
              RecordingException refused =
                  undoRefusal(
                      JobSummary.of(j), callerId, jobs.findLatestInEffect(pageId).orElse(null));
              if (refused != null) {
                throw refused;
              }
              // 이미 되돌리는 중이면 선점을 잡지 못한다(409 MINUTES_UNDO_BUSY).
              OffsetDateTime lease =
                  jobs.claimUndo(jobId, UNDO_LEASE)
                      .orElseThrow(RecordingException::minutesUndoBusy);
              return new Undoing(j, lease, bodyOf(pageId));
            });
    Job job = c.job();
    try {
      pageService.applyFromBase(callerId, pageId, job.newBody(), job.baseBody(), true);
    } catch (RuntimeException e) {
      // 병합이 거절된 실패(충돌·잠김·권한)는 본문을 바꾸지 않았다 — 직전 본문과 견주면 그새 동료가 항목을 지운 것을 되돌린 것으로 잘못 본다.
      // 그때는 본문이 넣기 전과 똑같을 때만 되돌린 것이다.
      String before = rejected(e) ? null : c.before();
      MinutesState done =
          tx.execute(
              st -> {
                if (MinutesBody.reverted(job.baseBody(), job.newBody(), before, bodyOf(pageId))
                    && finishUndo(c, callerId)) {
                  log.info(
                      "되돌리기가 오류로 끝났지만 본문은 이미 되돌려져 있어 되돌린 것으로 마칩니다 id={} cause={}",
                      jobId,
                      e.getClass().getSimpleName());
                  return stateInTx(callerId, pageId);
                }
                jobs.releaseUndo(jobId, c.lease());
                return null;
              });
      if (done == null) {
        throw e;
      }
      return done;
    }
    return tx.execute(
        st -> {
          finishUndo(c, callerId);
          return stateInTx(callerId, pageId);
        });
  }

  /** 되돌리기 한 번 — 잡은 작업, 내 선점의 표식, 되돌리기 직전 본문(응답을 잃었을 때 견준다). */
  private record Undoing(Job job, OffsetDateTime lease, String before) {}

  /** 본문을 바꾸지 않고 거절된 것이 분명한 실패인지 — 그 밖(동기화 서버 무응답·알 수 없는 오류)은 병합됐는지 모른다. */
  private static boolean rejected(RuntimeException e) {
    return e instanceof WikiConflictException
        || e instanceof WikiPageEditLockedException
        || e instanceof WikiForbiddenException
        || e instanceof WikiEditPermissionLostException
        || e instanceof WikiPageNotFoundException
        || e instanceof WikiSpaceNotFoundException
        || e instanceof WikiPageKindMismatchException
        || e instanceof CollabBodyRejectedException
        || e instanceof CollabRequestRejectedException
        || e instanceof CollabMergeFailedException;
  }

  /**
   * 본문에서 뺀 작업을 UNDONE 으로 적고 알린다(쓰기 트랜잭션 안). 선점이 끝나 다른 되돌리기가 잡았어도 적는다 — 본문은 이미 되돌려졌고, APPLIED 로 두면
   * 되돌리기가 다시 열린다. 다른 되돌리기가 먼저 적었으면 내 선점만 놓는다.
   *
   * @return 이 작업이 UNDONE 이면 true. 노트가 지워져 작업이 없으면 false
   */
  private boolean finishUndo(Undoing c, long callerId) {
    Job job = c.job();
    if (jobs.markUndone(job.id(), c.lease())) {
      changed(job.pageId(), callerId);
      return true;
    }
    jobs.releaseUndo(job.id(), c.lease());
    return jobs.lock(job.id()).filter(now -> now.status() == MinutesStatus.UNDONE).isPresent();
  }

  /** 끝난 지 7일이 지난 작업의 본문·항목을 비운다(테넌트 트랜잭션 안에서). 비운 행 수. */
  public int clearExpired() {
    return jobs.clearExpired(KEEP_BODIES);
  }

  private void requireAssistant(long callerId) {
    AssistantResolution r = assistantResolver.resolution(callerId);
    r.throwIfWaiting();
    if (!r.isReady()) {
      throw new HomeAssistantNotConfiguredException("AI 비서가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.");
    }
  }

  /** 상태 응답 — 트랜잭션 안에서. */
  private MinutesState stateInTx(long callerId, long pageId) {
    Pool pool = pool(pageId, bodyOf(pageId));
    Job job = jobs.findLatest(pageId).orElse(null);
    if (job == null) {
      return new MinutesState(
          null,
          null,
          null,
          null,
          null,
          pool.skipped(),
          pool.hasMinutes(),
          pool.canAdd(),
          false,
          null);
    }
    // 되돌릴 작업은 표시하는 가장 최근 작업과 다를 수 있다 — 넣은 뒤 「새로 추가」 가 실패했으면 최근 작업은 FAILED 지만 넣은 회의록은 되돌릴 수 있다.
    // 최근 작업이 이미 본문에 영향을 준 작업이면 그것이 비교 대상이라 다시 조회하지 않는다.
    JobSummary target =
        MinutesJobRepository.inEffect(job)
            ? JobSummary.of(job)
            : jobs.findLatestInEffect(pageId).orElse(null);
    boolean canUndo =
        target != null
            && undoRefusal(target, callerId, target) == null
            && !jobs.undoInProgress(pageId);
    return new MinutesState(
        job.id(),
        job.status(),
        job.requestedBy(),
        job.errorCode(),
        ASSISTANT_LIMIT.equals(job.errorCode()) ? limitMessage(job.requestedBy()) : null,
        pool.skipped(),
        pool.hasMinutes(),
        pool.canAdd(),
        canUndo,
        canUndo ? target.id() : null);
  }

  /**
   * 되돌리기를 받지 않는 까닭 — 받으면 null. undo 와 상태 응답(canUndo)이 같은 규칙을 쓰게 한 곳에 둔다. 되돌리기가 이미 도는지는 따로 본다(undo 는
   * 선점으로, canUndo 는 {@link MinutesJobRepository#undoInProgress}).
   *
   * @param latest 노트에서 본문에 영향을 준 가장 최근 작업({@link MinutesJobRepository#findLatestInEffect}) — 뒤에 다른
   *     작업이 본문을 바꿨거나 바꾸는 중이면 옛 회의록을 빼지 않는다. 본문을 바꾸지 않은 FAILED·UNDONE 은 세지 않지만, 결과를 모르고 끝난 넣기(FAILED
   *     지만 들어갔을 수 있음)는 센다 — 그 작업은 APPLIED 가 아니라 어느 쪽도 되돌릴 수 없다
   */
  private static RecordingException undoRefusal(JobSummary job, long callerId, JobSummary latest) {
    if (job.requestedBy() != callerId) {
      return RecordingException.notMinutesRequester();
    }
    if (job.status() != MinutesStatus.APPLIED || latest == null || latest.id() != job.id()) {
      return RecordingException.minutesNotUndoable();
    }
    if (!job.bodiesKept()) {
      return RecordingException.minutesUndoExpired();
    }
    return null;
  }

  /** 사용 한도 문구 — 아직 대기 중이면 풀리는 시각까지 싣는다. */
  private String limitMessage(long requestedBy) {
    AssistantResolution r = assistantResolver.resolution(requestedBy);
    return r.isWaiting()
        ? AssistantLimitWaitService.waitingMessage(r.limitWaitUntil(), Instant.now())
        : "사용 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요";
  }

  /**
   * 노트의 녹음과 본문으로 본 작성 재료.
   *
   * @param usable 변환이 끝나고 말이 있는 녹음(시작 시각 순)
   * @param skipped 아직 올리거나 변환 중인 녹음 수
   * @param referenced 본문 어딘가에 근거 링크가 있는 녹음
   * @param lastTemplate 마지막 틀 안의 근거 링크가 가리키는 녹음
   */
  private record Pool(List<Long> usable, int skipped, MinutesBody.Scan scan) {

    boolean hasMinutes() {
      return scan.hasMinutes();
    }

    /** 본문에 근거 링크가 하나도 없는 녹음 — 「아직 쓰지 않은 녹음」. */
    List<Long> unused() {
      return usable.stream().filter(id -> !scan.referenced().contains(id)).toList();
    }

    boolean canAdd() {
      return hasMinutes() && !unused().isEmpty();
    }

    /**
     * 방식마다 쓰는 녹음 — FILL·ADD 는 아직 쓰지 않은 것, REPLACE 는 마지막 틀의 것과 아직 쓰지 않은 것. FILL 도 본문 어딘가(앞의 틀)에서 이미
     * 근거로 쓴 녹음은 빼야 같은 회의가 두 번 정리되지 않는다(마지막 틀이 비어 hasMinutes 가 false 인 경우).
     */
    List<Long> recordingsFor(MinutesBody.Mode mode) {
      return switch (mode) {
        case FILL, ADD -> unused();
        case REPLACE ->
            usable.stream()
                .filter(id -> scan.lastTemplate().contains(id) || !scan.referenced().contains(id))
                .toList();
      };
    }
  }

  private Pool pool(long pageId, String body) {
    List<RecordingRow> rows = recordings.findByPage(pageId);
    // 발화가 있는지는 한 쿼리로 묻는다 — 상태 조회마다 녹음 수만큼 묻지 않게.
    Set<Long> spoken =
        recordings.withUtterances(
            rows.stream()
                .filter(r -> r.status() == RecordingStatus.READY)
                .map(RecordingRow::id)
                .toList());
    List<Long> usable = new ArrayList<>();
    int skipped = 0;
    for (RecordingRow r : rows) {
      if (r.status() == RecordingStatus.READY) {
        if (spoken.contains(r.id())) {
          usable.add(r.id());
        }
      } else if (r.status() != RecordingStatus.FAILED) {
        skipped++;
      }
    }
    return new Pool(usable, skipped, MinutesBody.scan(body));
  }

  private String bodyOf(long pageId) {
    return pages.findDetail(pageId).map(WikiPageDetail::body).orElse("");
  }

  // ── 진행 ────────────────────────────────────────────────────────────────

  /** 잡은 작업 — status 는 잡은 뒤 이 실행이 옮긴 상태, lease 는 내 선점의 표식. */
  private record Claim(Job job, MinutesStatus status, OffsetDateTime lease) {}

  /**
   * 지금 상태의 일을 한 번 한다. 다른 쪽이 처리 중이거나 할 일이 없으면 아무것도 하지 않는다. 트랜잭션 밖에서, 테넌트를 세우고 부른다.
   *
   * @param actor AI 처리 기록의 실행 주체 — 없으면(다시 잡은 작업) 누른 사람
   */
  public void advance(long jobId, AiRunContext actor) {
    Claim c = tx.execute(st -> claim(jobId));
    if (c == null) {
      return;
    }
    AiRunContext who =
        actor != null
            ? actor
            : new AiRunContext(null, null, null, "USER", c.job().requestedBy(), null);
    Run run = new Run(c);
    try {
      if (c.status() == MinutesStatus.RUNNING && !generate(run, who)) {
        return;
      }
      apply(run);
    } catch (RuntimeException e) {
      // 지금 선점(renew 로 바뀐 것)으로 끝낸다 — 잡을 때의 표식으로는 내 선점이 아니라고 결과를 버리게 된다.
      Claim now = run.claim;
      if (releasedByShutdown(now)) {
        return;
      }
      // DB 오류 등 — 메시지에 회의 내용이 섞일 수 있어 종류만 남긴다.
      log.warn(
          "회의록 작업 오류 id={} applied={} cause={}", jobId, run.applied, e.getClass().getSimpleName());
      if (run.applied) {
        // 본문에는 이미 넣었다 — FAILED 로 끝내면 되돌릴 수 없게 된다. 선점만 놓아 재개가 이어 가게 한다 — 재개는 남긴 두 본문의 항목이 이미
        // 본문에 있는 것을 보고 다시 보내지 않고 APPLIED 로 마친다(apply 의 finishIfLanded).
        release(now);
      } else {
        fail(now, INTERNAL_ERROR);
      }
    }
  }

  /** 한 번의 진행 — 지금 선점(renew 마다 바뀐다)과 본문에 이미 넣었는지를 한 곳에 든다. */
  private static final class Run {
    Claim claim;
    boolean applied;

    Run(Claim claim) {
      this.claim = claim;
    }
  }

  /** 잡고 시도 횟수를 센다. 다 썼으면 실패로 끝낸다. */
  private Claim claim(long jobId) {
    Job job = jobs.claim(jobId, READ_LEASE).orElse(null);
    if (job == null) {
      return null;
    }
    boolean running = job.status() == MinutesStatus.RUNNING;
    if (job.attempts() > (running ? MAX_RUN_ATTEMPTS : MAX_APPLY_ATTEMPTS)) {
      if (running) {
        jobs.markFailed(job.id(), INTERRUPTED);
        changed(job.pageId(), null);
      } else {
        // 넣기 단계 — 앞 시도의 병합이 응답만 잃고 들어갔을 수 있다. 본문을 보고 끝낸다.
        finishUnlessLanded(job, COLLAB_UNAVAILABLE);
      }
      return null;
    }
    return new Claim(job, job.status(), job.leaseUntil());
  }

  /** 전문 한 묶음. refs 는 발화 번호 → 근거 위치. */
  private record Material(
      String title, String notes, List<NumberedUtterance> lines, Map<Integer, EvidenceRef> refs) {}

  /** 항목을 뽑아 남기고 GENERATED 로 넘긴다(run 의 선점도 바꾼다). 끝냈거나 선점을 잃었으면 false. */
  private boolean generate(Run run, AiRunContext who) {
    Job job = run.claim.job();
    if (!canEdit(job.requestedBy(), job.pageId())) {
      fail(run.claim, FORBIDDEN);
      return false;
    }
    Material m = readTx.execute(st -> material(job));
    if (m == null) {
      return false;
    }
    if (m.lines().isEmpty()) {
      fail(run.claim, NO_CONTENT);
      return false;
    }
    AssistantResolution r = readTx.execute(st -> assistantResolver.resolution(job.requestedBy()));
    if (r.isWaiting() || !r.isReady()) {
      fail(run.claim, r.isWaiting() ? ASSISTANT_LIMIT : NO_ASSISTANT);
      return false;
    }
    AssistantSpec spec = r.spec();
    // 본문은 참고용이라 상한까지만, 첫 부분과 합치기에만 싣는다 — 나머지 부분은 빈 글자(ai-agent 스키마가 받는다).
    String notes = clip(m.notes(), NOTES_CHARS);
    List<List<NumberedUtterance>> parts = split(m.lines());
    List<AgentItem> found = new ArrayList<>();
    for (int i = 0; i < parts.size(); i++) {
      List<NumberedUtterance> part = parts.get(i);
      String partNotes = i == 0 ? notes : "";
      Claim c = renew(run, callLease);
      if (c == null) {
        return false;
      }
      List<AgentItem> got =
          callAgent(c, spec, who, () -> agent.extract(m.title(), partNotes, part, spec));
      if (got == null) {
        return false;
      }
      found.addAll(got);
    }
    List<AgentItem> merged = found;
    // 나눠 뽑은 항목이 둘 이상일 때만 합친다 — 하나도 없으면 아래에서 NO_CONTENT 로 끝난다(빈 목록 merge 는 ai-agent 가 400 으로 거절한다).
    if (parts.size() > 1 && found.size() > 1) {
      Claim c = renew(run, callLease);
      if (c == null) {
        return false;
      }
      merged = callAgent(c, spec, who, () -> agent.merge(m.title(), notes, found, spec));
      if (merged == null) {
        return false;
      }
    }
    List<MinutesItem> items = toItems(merged, m.refs());
    if (items.isEmpty()) {
      fail(run.claim, NO_CONTENT);
      return false;
    }
    String json = toJson(items);
    Claim mine = run.claim;
    boolean saved =
        whileMineDo(
            mine,
            now -> {
              jobs.markGenerated(now.id(), json);
              changed(now.pageId(), null);
            });
    if (saved) {
      run.claim = new Claim(job, MinutesStatus.GENERATED, mine.lease());
    }
    return saved;
  }

  /** 앞에서 max 글자까지 — 서로게이트 쌍을 가르지 않는다. */
  static String clip(String s, int max) {
    if (s.length() <= max) {
      return s;
    }
    int end = Character.isHighSurrogate(s.charAt(max - 1)) ? max - 1 : max;
    return s.substring(0, end);
  }

  /** AI 를 부른다. 실패하면 사용 한도인지 보고(한도면 대기를 건다) 작업을 실패로 끝내고 null — 한 부분이라도 실패하면 전체가 실패다. */
  private List<AgentItem> callAgent(
      Claim c, AssistantSpec spec, AiRunContext who, Supplier<List<AgentItem>> call) {
    try {
      return AiRunScope.call(who, call);
    } catch (RuntimeException e) {
      if (releasedByShutdown(c)) {
        return null;
      }
      // 한도 대기를 걸지 못해도(자격을 못 찾음 등) 한도 때문에 실패한 것은 한도 실패로 알린다.
      boolean limit = limitGuard.onFailure(spec, e) || ProviderLimitSignal.detect(e).isPresent();
      log.warn(
          "회의록 항목 뽑기 실패 id={} limit={} cause={}",
          c.job().id(),
          limit,
          e.getClass().getSimpleName());
      fail(c, limit ? ASSISTANT_LIMIT : AI_FAILED);
      return null;
    }
  }

  /** 작업이 쓰는 녹음의 전문에 1번부터 번호를 붙여 읽는다. 화자는 붙인 이름, 없으면 「화자 N」. 노트가 지워졌으면 null. */
  private Material material(Job job) {
    WikiPageDetail page = pages.findDetail(job.pageId()).orElse(null);
    if (page == null) {
      return null;
    }
    Set<Long> present = new HashSet<>();
    rowsOf(job).forEach(r -> present.add(r.id()));
    Map<Long, List<RecordingResponse.Speaker>> speakers = recordings.findSpeakers(present);
    List<NumberedUtterance> lines = new ArrayList<>();
    Map<Integer, EvidenceRef> refs = new HashMap<>();
    // 번호는 작업에 적힌 녹음 순서대로 붙인다.
    for (long recordingId : job.recordingIds()) {
      if (!present.contains(recordingId)) {
        continue;
      }
      Map<Integer, String> names = new HashMap<>();
      speakers.getOrDefault(recordingId, List.of()).forEach(sp -> names.put(sp.no(), sp.name()));
      int after = 0;
      while (true) {
        List<Utterance> batch = recordings.findUtterances(recordingId, after, UTTERANCE_PAGE);
        for (Utterance u : batch) {
          int n = lines.size() + 1;
          lines.add(new NumberedUtterance(n, speakerLabel(u.speakerNo(), names), u.text()));
          refs.put(n, new EvidenceRef(recordingId, u.startMs()));
          after = u.seq();
        }
        if (batch.size() < UTTERANCE_PAGE) {
          break;
        }
      }
    }
    return new Material(page.title(), page.body() == null ? "" : page.body(), lines, refs);
  }

  /** 작업이 쓰는 녹음 중 아직 남아 있는 것(그새 지운 녹음은 빠진다) — 전문 읽기·조립이 같은 기준을 쓴다. */
  private List<RecordingRow> rowsOf(Job job) {
    Set<Long> wanted = new HashSet<>(job.recordingIds());
    return recordings.findByPage(job.pageId()).stream()
        .filter(r -> wanted.contains(r.id()))
        .toList();
  }

  private static String speakerLabel(Integer speakerNo, Map<Integer, String> names) {
    if (speakerNo == null) {
      return null;
    }
    String name = names.get(speakerNo);
    return name == null || name.isBlank() ? "화자 " + speakerNo : name;
  }

  /** 발화 경계에서 {@value #PART_CHARS}자 안쪽으로 나눈다. 겹치지 않고, 한 발화가 그보다 길면 그 발화 하나로 한 부분이다. */
  static List<List<NumberedUtterance>> split(List<NumberedUtterance> lines) {
    List<List<NumberedUtterance>> parts = new ArrayList<>();
    List<NumberedUtterance> current = new ArrayList<>();
    int size = 0;
    for (NumberedUtterance u : lines) {
      int len = u.text().length() + (u.speaker() == null ? 0 : u.speaker().length());
      if (!current.isEmpty() && size + len > PART_CHARS) {
        parts.add(current);
        current = new ArrayList<>();
        size = 0;
      }
      current.add(u);
      size += len;
    }
    if (!current.isEmpty()) {
      parts.add(current);
    }
    return parts;
  }

  /** AI 항목을 회의록 항목으로 — 발화 번호를 근거 위치로 바꾸고, 모르는 칸·빈 글·근거가 없는 항목은 버린다. */
  static List<MinutesItem> toItems(List<AgentItem> found, Map<Integer, EvidenceRef> refs) {
    List<MinutesItem> out = new ArrayList<>();
    for (AgentItem a : found) {
      Section section = section(a.section());
      if (section == null || a.text() == null || a.text().isBlank() || a.refs() == null) {
        continue;
      }
      List<EvidenceRef> evidence =
          a.refs().stream().distinct().map(refs::get).filter(Objects::nonNull).toList();
      if (!evidence.isEmpty()) {
        out.add(
            new MinutesItem(
                section, a.text(), blankToNull(a.owner()), blankToNull(a.due()), evidence));
      }
    }
    return out;
  }

  private static Section section(String s) {
    if (s == null) {
      return null;
    }
    return switch (s) {
      case "agenda" -> Section.AGENDA;
      case "decision" -> Section.DECISION;
      case "todo" -> Section.TODO;
      case "check" -> Section.CHECK;
      default -> null;
    };
  }

  private static String blankToNull(String s) {
    return s == null || s.isBlank() ? null : s;
  }

  // ── 넣기 ────────────────────────────────────────────────────────────────

  /** 넣을 두 본문. none 이면 넣을 항목이 없다. */
  private record Bodies(String base, String next, boolean none) {}

  /** 권한을 다시 보고, 조립해 남긴 두 본문으로 병합한다. */
  private void apply(Run run) {
    Claim c = run.claim;
    Job job = c.job();
    // 앞 시도가 두 본문을 남겼는지 — 남겼으면 그대로 다시 보내고 조립(일정 읽기)은 하지 않는다.
    boolean composed = job.baseBody() != null && job.newBody() != null;
    for (int round = 0; round < MAX_COMPOSE_ROUNDS; round++) {
      // 작성 중 편집 권한을 잃었으면 본문을 바꾸지 않는다(applyFromBase 도 다시 본다).
      if (!canEdit(job.requestedBy(), job.pageId())) {
        fail(c, FORBIDDEN);
        return;
      }
      // 일정 사실은 작업 행을 잠근 트랜잭션 밖에서 읽어 넘긴다 — 일정 읽기가 실패해도 조립 트랜잭션을 롤백 전용으로 만들지 않게. 앞 시도가 남긴
      // 두 본문을 다시 보낼 때는 조립하지 않으므로 읽지 않는다.
      List<Meeting> linked =
          composed ? List.of() : meetings.linkedTo(job.requestedBy(), job.pageId());
      // 앞 시도가 넣었는데 응답을 잃었거나(시간 초과) APPLIED 기록에 실패했으면 여기서 마친다(빈 값) — 같은 두 본문을 다시 병합하면 그새 바뀐
      // 본문에서 항목이 겹칠 수 있다.
      Optional<Bodies> found =
          whileMine(
              c,
              now ->
                  finishIfLanded(now)
                      ? Optional.<Bodies>empty()
                      : Optional.of(compose(now, linked)));
      if (found == null || found.isEmpty()) {
        return;
      }
      Bodies b = found.get();
      if (b.none()) {
        fail(c, NO_CONTENT);
        return;
      }
      c = renew(run, APPLY_LEASE);
      if (c == null) {
        return;
      }
      Sent sent = send(c, job, b);
      if (sent == Sent.ENDED) {
        return;
      }
      if (sent == Sent.RECOMPOSE) {
        composed = false;
        continue;
      }
      run.applied = true;
      whileMineDo(
          c,
          now -> {
            jobs.markApplied(now.id());
            changed(now.pageId(), null);
          });
      return;
    }
    fail(c, CONFLICT);
  }

  /** 넣기 한 번의 결과 — 넣음, 다시 조립(동기화 서버가 꺼진 설치에서 읽은 본문이 그새 바뀜), 이 실행을 끝냄(실패로 끝냄·미룸·선점 잃음). */
  private enum Sent {
    APPLIED,
    RECOMPOSE,
    ENDED
  }

  /**
   * 남긴 두 본문으로 병합한다.
   *
   * <p>결과를 모르는 실패(응답을 잃었을 수 있는 동기화 서버 오류·알 수 없는 오류)는 실패로 끝내기 전에 본문을 보고, 이미 들어갔으면 넣은 것으로 마친다.
   */
  private Sent send(Claim c, Job job, Bodies b) {
    try {
      pageService.applyFromBase(job.requestedBy(), job.pageId(), b.base(), b.next(), false);
    } catch (CollabUnavailableException e) {
      // 남긴 두 본문을 두고 넣기만 다시 한다 — AI 를 다시 부르지 않는다.
      log.info("동기화 서버가 멈춰 회의록 넣기를 미룹니다 id={}", job.id());
      postpone(c);
      return Sent.ENDED;
    } catch (WikiAccessChangingException e) {
      // 권한이 마침 바뀌는 중(409)이라 판정하지 못했다 — 본문 충돌이 아니니 다시 조립하지 않고 잠시 뒤 넣기만 다시 한다(WP-3524).
      postpone(c);
      return Sent.ENDED;
    } catch (WikiConflictException e) {
      // 동기화 서버가 꺼진 설치 — 지금 본문이 기준본과 다르다. 넣은 뒤 기록(markApplied)에 실패해 다시 잡은 작업이면 이 작업의 항목 줄이
      // 이미 본문에 있다(그새 동료가 고쳤어도): 다시 조립하면 그 본문을 기준으로 회의록을 또 붙이므로 넣은 것으로 마친다.
      Boolean landed =
          whileMine(
              c,
              now -> {
                if (finishIfLanded(now)) {
                  return true;
                }
                // 그 밖에는 읽은 본문이 그새 바뀌어 병합할 수 없다. 다시 읽어 조립한다.
                jobs.clearComposed(now.id());
                return false;
              });
      return Boolean.FALSE.equals(landed) ? Sent.RECOMPOSE : Sent.ENDED;
    } catch (WikiForbiddenException
        | WikiEditPermissionLostException
        | WikiPageNotFoundException
        | WikiSpaceNotFoundException
        | WikiPageKindMismatchException e) {
      // 노트가 지워졌으면 작업 행도 함께 지워져 조용히 끝난다.
      fail(c, FORBIDDEN);
      return Sent.ENDED;
    } catch (WikiPageEditLockedException e) {
      fail(c, EDIT_LOCKED);
      return Sent.ENDED;
    } catch (RuntimeException e) {
      if (releasedByShutdown(c)) {
        return Sent.ENDED;
      }
      log.warn("회의록 넣기 실패 id={} cause={}", job.id(), e.getClass().getSimpleName());
      // 동기화 서버가 병합한 뒤 응답 도중 끊겼을 수 있다 — 본문을 보고 끝낸다.
      whileMineDo(c, now -> finishUnlessLanded(now, APPLY_FAILED));
      return Sent.ENDED;
    }
    return Sent.APPLIED;
  }

  /**
   * 넣을 두 본문 — 이미 남겼으면 그대로(같은 기준본으로 넣기만 다시 한다), 아니면 지금 본문을 읽어 조립해 남긴다. 그새 지운 녹음의 근거는 빼고, 남는 근거가 없는
   * 항목은 버린다. 트랜잭션 안에서(내 선점일 때).
   */
  private Bodies compose(Job now, List<Meeting> linked) {
    if (now.baseBody() != null && now.newBody() != null) {
      // 앞 시도가 남긴 두 본문 — 들어갔는지는 부르는 쪽(apply)이 먼저 봤다.
      return new Bodies(now.baseBody(), now.newBody(), false);
    }
    List<RecordingRow> rows = rowsOf(now);
    Set<Long> present = new HashSet<>();
    rows.forEach(r -> present.add(r.id()));
    List<MinutesItem> items = keepPresent(fromJson(now.itemsJson(), ITEMS_TYPE), present);
    if (items.isEmpty()) {
      return new Bodies(null, null, true);
    }
    String body = bodyOf(now.pageId());
    List<String> previous =
        jobs.findLastAppliedFactLines(now.pageId(), now.id())
            .map(json -> fromJson(json, LINES_TYPE))
            .orElse(List.of());
    MinutesBody.Composed composed =
        MinutesBody.compose(
            body,
            now.mode(),
            facts(linked, rows),
            items,
            now.mode() == MinutesBody.Mode.ADD ? addTitle(rows) : null,
            previous,
            // 바꾸기만 다시 뽑는 녹음의 항목을 걷어 낸다 — 채우기·새로 추가는 걷어 내지 않는다.
            now.mode() == MinutesBody.Mode.REPLACE ? Set.copyOf(now.recordingIds()) : Set.of());
    jobs.saveComposed(now.id(), body, composed.body(), toJson(composed.factLines()), toJson(items));
    return new Bodies(body, composed.body(), false);
  }

  /** 남아 있는 녹음의 근거만 남긴다. 근거가 하나도 남지 않은 항목은 뺀다. */
  static List<MinutesItem> keepPresent(List<MinutesItem> items, Set<Long> present) {
    List<MinutesItem> out = new ArrayList<>();
    for (MinutesItem it : items) {
      List<EvidenceRef> refs =
          it.refs().stream().filter(r -> present.contains(r.recordingId())).toList();
      if (!refs.isEmpty()) {
        out.add(new MinutesItem(it.section(), it.text(), it.owner(), it.due(), refs));
      }
    }
    return out;
  }

  // ── 사실 줄 ─────────────────────────────────────────────────────────────

  /**
   * 일시·장소·참석 — 노트에 이어진 일정이 하나면 그 값, 여럿이면 녹음 시각과 겹치는 것이 하나일 때만 그 값. 일정을 쓰지 못하면 사람이 정한 녹음 시각(올린 시각은
   * 회의 시각이 아니라 쓰지 않는다)과 이름을 붙인 화자만 쓴다.
   */
  private MinutesFacts facts(List<Meeting> linked, List<RecordingRow> rows) {
    Meeting meeting = pickMeeting(linked, rows);
    ZonedDateTime now = ZonedDateTime.now(KST);
    if (meeting != null) {
      return new MinutesFacts(formatWhen(meeting, now), meeting.location(), meeting.attendees());
    }
    OffsetDateTime first = earliestConfirmed(rows);
    Map<Long, List<RecordingResponse.Speaker>> speakers =
        recordings.findSpeakers(rows.stream().map(RecordingRow::id).toList());
    List<String> names =
        rows.stream()
            .flatMap(r -> speakers.getOrDefault(r.id(), List.of()).stream())
            .map(RecordingResponse.Speaker::name)
            .filter(n -> n != null && !n.isBlank())
            .distinct()
            .toList();
    String when =
        first == null ? null : day(first.atZoneSameInstant(KST), now) + " " + clock(first);
    return new MinutesFacts(when, null, names);
  }

  /** 일정이 하나면 그것, 여럿이면 사람이 정한 녹음 시각과 겹치는 것이 하나일 때만 그것. */
  static Meeting pickMeeting(List<Meeting> list, List<RecordingRow> rows) {
    if (list.size() == 1) {
      return list.get(0);
    }
    List<Meeting> hit =
        list.stream()
            .filter(m -> rows.stream().anyMatch(r -> r.startedAtConfirmed() && overlaps(m, r)))
            .toList();
    return hit.size() == 1 ? hit.get(0) : null;
  }

  private static boolean overlaps(Meeting m, RecordingRow r) {
    OffsetDateTime start = r.startedAt();
    OffsetDateTime end = start.plus(Duration.ofMillis(r.durationMs() == null ? 0 : r.durationMs()));
    return !end.isBefore(m.start()) && start.isBefore(m.end());
  }

  private static OffsetDateTime earliestConfirmed(List<RecordingRow> rows) {
    return rows.stream()
        .filter(RecordingRow::startedAtConfirmed)
        .map(RecordingRow::startedAt)
        .min(Comparator.naturalOrder())
        .orElse(null);
  }

  /** 새로 추가의 제목 — 「회의록 · 12월 22일 15:10」(쓴 녹음 중 가장 이른 정한 시각). 올린 시각뿐이면 null(「회의록」). */
  private static String addTitle(List<RecordingRow> rows) {
    OffsetDateTime first = earliestConfirmed(rows);
    if (first == null) {
      return null;
    }
    ZonedDateTime d = first.atZoneSameInstant(KST);
    return "회의록 · " + d.getMonthValue() + "월 " + d.getDayOfMonth() + "일 " + clock(first);
  }

  /**
   * 「일시」 값 — meetingNote.ts 의 formatWhen 과 같은 글자. 같은 날 「11월 18일 (수) 10:00–11:00」, 여러 날 「… 10:00 –
   * 11월 19일 (목) 11:00」, 종일 「11월 18일 (수) 종일」(end 는 마지막 날 다음 자정). 올해가 아니면 연도를 붙인다.
   */
  static String formatWhen(Meeting m, ZonedDateTime now) {
    ZonedDateTime start = m.start().atZoneSameInstant(KST);
    ZonedDateTime end = m.end().atZoneSameInstant(KST);
    if (m.allDay()) {
      ZonedDateTime last = end.isAfter(start) ? end.minusNanos(1) : start;
      return start.toLocalDate().equals(last.toLocalDate())
          ? day(start, now) + " 종일"
          : day(start, now) + " – " + day(last, now) + " 종일";
    }
    if (start.toLocalDate().equals(end.toLocalDate())) {
      return day(start, now) + " " + CLOCK.format(start) + "–" + CLOCK.format(end);
    }
    return day(start, now)
        + " "
        + CLOCK.format(start)
        + " – "
        + day(end, now)
        + " "
        + CLOCK.format(end);
  }

  private static String day(ZonedDateTime d, ZonedDateTime now) {
    String md =
        d.getMonthValue()
            + "월 "
            + d.getDayOfMonth()
            + "일 ("
            + WEEKDAYS[d.getDayOfWeek().getValue() % 7]
            + ")";
    return d.getYear() == now.getYear() ? md : d.getYear() + "년 " + md;
  }

  private static String clock(OffsetDateTime t) {
    return CLOCK.format(t.atZoneSameInstant(KST));
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  /** 공간 EDITOR 이고 노트 페이지인지 — 노트가 없거나 권한을 잃었으면 false. */
  private boolean canEdit(long userId, long pageId) {
    try {
      readTx.executeWithoutResult(st -> access.requireEditor(userId, pageId));
      return true;
    } catch (WikiForbiddenException
        | WikiPageNotFoundException
        | WikiSpaceNotFoundException
        | WikiPageKindMismatchException e) {
      return false;
    }
  }

  /**
   * 행을 잠가 상태와 선점이 내가 잡은 그대로일 때만 work 를 한다. 작업이 지워졌거나(노트 삭제) 선점이 바뀌었으면 null.
   *
   * @param work null 이 아닌 값을 돌려준다
   */
  private <T> T whileMine(Claim c, Function<Job, T> work) {
    return tx.execute(
        st -> {
          Job now = jobs.lock(c.job().id()).orElse(null);
          boolean mine =
              now != null
                  && now.status() == c.status()
                  && now.leaseUntil() != null
                  && now.leaseUntil().isEqual(c.lease());
          if (!mine) {
            log.info("회의록 작업이 지워졌거나 선점이 바뀌어 결과를 버립니다 id={}", c.job().id());
            return null;
          }
          return work.apply(now);
        });
  }

  /** 돌려줄 값이 없는 work 를 {@link #whileMine} 처럼 한다. 했으면 true. */
  private boolean whileMineDo(Claim c, Consumer<Job> work) {
    return whileMine(
            c,
            now -> {
              work.accept(now);
              return true;
            })
        != null;
  }

  /** 오래 걸리는 호출 앞에서 선점을 늘리고 run 의 선점을 바꾼다. 잃었으면 null(run 은 그대로). */
  private Claim renew(Run run, Duration lease) {
    Claim c = run.claim;
    Optional<OffsetDateTime> next =
        tx.execute(st -> jobs.renew(c.job().id(), c.status(), c.lease(), lease));
    if (next.isEmpty()) {
      return null;
    }
    run.claim = new Claim(c.job(), c.status(), next.get());
    return run.claim;
  }

  /** 선점만 놓는다(내 선점일 때만) — 다른 실행이 상태를 보고 이어 간다. */
  private void release(Claim c) {
    whileMineDo(c, now -> jobs.releaseLease(now.id()));
  }

  /** 실패로 끝낸다(내 선점일 때만). */
  private void fail(Claim c, String code) {
    whileMineDo(
        c,
        now -> {
          jobs.markFailed(now.id(), code);
          changed(now.pageId(), null);
        });
  }

  /**
   * 서버가 내려가며 끊긴 호출이면 실패로 끝내지 않고 선점만 놓는다 — 다른 파드가 상태를 보고 이어 간다(RecordingPipeline 과 같다). 중단 표시가 있으면
   * DB 연결을 빌릴 수 없어 잠깐 걷었다가 되돌린다.
   */
  private boolean releasedByShutdown(Claim c) {
    if (!Thread.interrupted()) {
      return false;
    }
    try {
      release(c);
    } finally {
      Thread.currentThread().interrupt();
    }
    return true;
  }

  /** 넣기를 1분 뒤로 미룬다. 기다릴 만큼 기다렸으면 실패로 끝낸다. */
  private void postpone(Claim c) {
    whileMineDo(
        c,
        now -> {
          if (now.attempts() >= MAX_APPLY_ATTEMPTS) {
            // 이번 넣기가 응답만 잃고 들어갔을 수 있다(읽기 시간 초과도 이 예외다) — 본문을 보고 끝낸다.
            finishUnlessLanded(now, COLLAB_UNAVAILABLE);
          } else {
            jobs.postpone(now.id(), COLLAB_BACKOFF);
          }
        });
  }

  /** 남긴 두 본문의 결과가 지금 본문(DB)에 들어 있는지 — {@link MinutesBody#landed}. 트랜잭션 안에서. */
  private boolean landed(Job now) {
    return now.baseBody() != null
        && now.newBody() != null
        && MinutesBody.landed(now.baseBody(), now.newBody(), bodyOf(now.pageId()));
  }

  /**
   * 결과를 모르는 넣기를 끝낸다(쓰기 트랜잭션 안, 내 선점일 때) — 본문에 이 작업의 항목이 이미 있으면 APPLIED, 아니면 code 로 FAILED. 지금 본문은
   * DB 본문이라 동기화 서버가 아직 저장하지 않은 병합은 못 볼 수 있다 — 그래서 이렇게 끝난 FAILED(두 본문이 남은
   * APPLY_FAILED·COLLAB_UNAVAILABLE)는 {@link MinutesJobRepository#findLatestInEffect} 가 「본문을 바꿨을 수
   * 있는 작업」 으로 세어 앞 작업의 되돌리기를 막는다.
   */
  private void finishUnlessLanded(Job now, String code) {
    if (!finishIfLanded(now)) {
      jobs.markFailed(now.id(), code);
      changed(now.pageId(), null);
    }
  }

  /**
   * 남긴 두 본문의 결과가 이미 지금 본문에 들어 있으면 APPLIED 로 마친다(쓰기 트랜잭션 안, 내 선점일 때) — 「이미 들어갔나」 판정과 로그를 한 곳에 둔다.
   * {@link #finishUnlessLanded}·넣기 전 확인(apply)·동기화 서버가 꺼진 설치의 충돌(send)이 함께 쓴다.
   *
   * @return 마쳤으면 true. 두 본문이 없거나 아직 들어가지 않았으면 false(아무것도 쓰지 않는다)
   */
  private boolean finishIfLanded(Job now) {
    if (!landed(now)) {
      return false;
    }
    log.info("회의록이 이미 본문에 들어가 있어 넣은 것으로 마칩니다 id={}", now.id());
    jobs.markApplied(now.id());
    changed(now.pageId(), null);
    return true;
  }

  /** 상태가 바뀌었음을 알린다(쓰기 트랜잭션 안). 녹음 칸이 같은 알림으로 다시 읽는다. */
  private void changed(long pageId, Long actorId) {
    pages
        .findSpaceId(pageId)
        .ifPresent(
            spaceId ->
                notifier.recordingChanged(
                    ResourceChangedEvent.OP_UPDATED, spaceId, pageId, actorId));
  }

  private static String toJson(Object value) {
    return JsonMappers.JACKSON2.writeValueAsString(value);
  }

  private static <T> List<T> fromJson(String json, TypeReference<List<T>> type) {
    return json == null ? List.of() : JsonMappers.JACKSON2.readValue(json, type);
  }
}
