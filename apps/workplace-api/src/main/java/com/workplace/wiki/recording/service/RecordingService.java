package com.workplace.wiki.recording.service;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingListResponse;
import com.workplace.wiki.recording.dto.RecordingLocationResponse;
import com.workplace.wiki.recording.dto.RecordingResponse;
import com.workplace.wiki.recording.dto.RenameSpeakerRequest;
import com.workplace.wiki.recording.dto.UtterancePageResponse;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.repository.WikiPageRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 노트 녹음 보기·고치기·지우기(WP-3232) — 목록·위치·전문 쪽 읽기와 시작 시각·화자 이름 고치기, 녹음 삭제. 보기는 공간 VIEWER, 고치기·지우기는
 * EDITOR. 없는 녹음은 볼 수 없는 노트와 같은 404 로 답해 존재 여부가 드러나지 않게 한다. 기능이 꺼져 있어도 보기·고치기·지우기는 된다(올리기만 막힌다).
 */
@Service
public class RecordingService {

  /** 전문 한 쪽의 기본 줄 수. */
  public static final int DEFAULT_LIMIT = 200;

  /** 전문 한 쪽의 최대 줄 수 — 이를 넘는 요청은 자른다. */
  public static final int MAX_LIMIT = 500;

  /** 화자 이름의 최대 글자 수(열 길이와 같다) — varchar 는 코드포인트로 세므로 이모지도 한 글자다. */
  public static final int SPEAKER_NAME_MAX = 80;

  /** 감사 action — 녹음 삭제. */
  public static final String AUDIT_DELETE = "WIKI_RECORDING_DELETE";

  private final WikiRecordingRepository recordings;
  private final RecordingPolicyRepository policies;
  private final RecordingAccess access;
  private final WikiPageRepository pages;
  private final WikiChangeNotifier notifier;
  private final MembershipGuard membershipGuard;
  private final RecordingReclaimer reclaimer;
  private final RecordingAudit audit;

  public RecordingService(
      WikiRecordingRepository recordings,
      RecordingPolicyRepository policies,
      RecordingAccess access,
      WikiPageRepository pages,
      WikiChangeNotifier notifier,
      MembershipGuard membershipGuard,
      RecordingReclaimer reclaimer,
      RecordingAudit audit) {
    this.recordings = recordings;
    this.policies = policies;
    this.access = access;
    this.pages = pages;
    this.notifier = notifier;
    this.membershipGuard = membershipGuard;
    this.reclaimer = reclaimer;
    this.audit = audit;
  }

  /** 노트의 녹음 목록. HTML 문서는 녹음을 둘 수 없어 늘 빈 목록이다. */
  @Transactional(readOnly = true)
  public RecordingListResponse list(long callerId, long pageId) {
    access.requireViewer(callerId, pageId);
    boolean usable = access.isUsable();
    WikiPageKind kind =
        pages.findKind(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    if (kind == WikiPageKind.HTML) {
      return new RecordingListResponse(usable, List.of());
    }
    List<RecordingRow> rows = recordings.findByPage(pageId);
    Map<Long, Integer> counts =
        recordings.countUtterances(rows.stream().map(RecordingRow::id).toList());
    // 화자는 목록 한 번에 모아 읽는다(줄마다 조회하지 않는다).
    Map<Long, List<RecordingResponse.Speaker>> speakers =
        recordings.findSpeakers(rows.stream().map(RecordingRow::id).toList());
    Integer retentionDays = policies.find(TenantContext.get()).retentionDays();
    List<RecordingResponse> items =
        rows.stream()
            .map(
                r ->
                    assemble(
                        r,
                        retentionDays,
                        counts.getOrDefault(r.id(), 0),
                        speakers.getOrDefault(r.id(), List.of())))
            .toList();
    return new RecordingListResponse(usable, items);
  }

  /** 녹음이 놓인 노트·공간. */
  @Transactional(readOnly = true)
  public RecordingLocationResponse locate(long callerId, long recordingId) {
    RecordingRow row = findRow(recordingId);
    long spaceId = access.requireViewer(callerId, row.pageId());
    return new RecordingLocationResponse(row.pageId(), spaceId);
  }

  /** 전문을 순번 뒤부터 한 쪽. limit 은 1~500 으로 자르고 0 이하는 기본값. */
  @Transactional(readOnly = true)
  public UtterancePageResponse utterances(long callerId, long recordingId, int after, int limit) {
    RecordingRow row = findRow(recordingId);
    access.requireViewer(callerId, row.pageId());
    int size = limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
    var items =
        recordings.findUtterances(recordingId, after, size).stream()
            .map(
                u ->
                    new UtterancePageResponse.Item(
                        u.seq(), u.startMs(), u.endMs(), u.speakerNo(), u.text()))
            .toList();
    // 한 쪽이 가득 찼으면 뒤에 더 있을 수 있다 — 마지막 순번을 이어 받을 자리로 준다.
    Integer next = items.size() == size ? items.get(items.size() - 1).seq() : null;
    return new UtterancePageResponse(items, next);
  }

  /** 녹음 시작 시각을 고친다 — 사람이 확인한 시각이 된다. */
  @Transactional
  public RecordingResponse updateStartedAt(
      long callerId, long recordingId, OffsetDateTime startedAt) {
    Editable e = editableLocked(callerId, recordingId);
    RecordingRow row = e.row();
    long spaceId = e.spaceId();
    recordings.confirmStartedAt(recordingId, startedAt);
    notifier.recordingChanged(ResourceChangedEvent.OP_UPDATED, spaceId, row.pageId(), callerId);
    return toResponse(recordings.find(recordingId).orElseThrow());
  }

  /** 화자 번호에 이름(과 구성원)을 붙인다. 이미 있으면 덮어쓴다. */
  @Transactional
  public RecordingResponse renameSpeaker(
      long callerId, long recordingId, int no, RenameSpeakerRequest req) {
    Editable e = editableLocked(callerId, recordingId);
    RecordingRow row = e.row();
    long spaceId = e.spaceId();
    String name = req.name() == null ? "" : req.name().strip();
    if (name.isEmpty() || name.codePointCount(0, name.length()) > SPEAKER_NAME_MAX) {
      throw RecordingException.invalidSpeaker();
    }
    // 화자 구분이 없는 녹음이나 전문에 없는 번호에는 이름을 붙일 수 없다.
    if (!row.diarized() || !recordings.hasSpeaker(recordingId, no)) {
      throw RecordingException.invalidSpeaker();
    }
    // 구성원을 골랐다면 이 워크스페이스의 구성원이어야 한다 — 없는 id 는 외래 키 오류, 다른 워크스페이스 사용자는 정보 노출이 된다.
    if (req.userId() != null && membershipGuard.isForeignUser(req.userId())) {
      throw RecordingException.invalidSpeaker();
    }
    recordings.upsertSpeaker(recordingId, no, name, req.userId());
    notifier.recordingChanged(ResourceChangedEvent.OP_UPDATED, spaceId, row.pageId(), callerId);
    return toResponse(recordings.find(recordingId).orElseThrow());
  }

  /**
   * 녹음을 지운다 — 소리 파일·전문·화자까지 모두. 올리는 중인 녹음도 지울 수 있다(올리던 임시 파일도 지운다). 디스크 파일은 커밋된 뒤에 지워지고, 감사 1건을
   * 남긴다(설명·메타에 파일 이름·회의 내용은 넣지 않는다 — id 만).
   */
  @Transactional
  public void delete(long callerId, long recordingId) {
    RecordingRow row = findRow(recordingId);
    // 겹친 이동·삭제를 기다려 옮겨진 뒤의 권한으로 본다(WP-3458). 노트 행 → 녹음 행 순이다.
    long spaceId = access.lockForEdit(callerId, row.pageId());
    // 그 사이 다른 요청이 먼저 지웠으면 감사·변경 이벤트를 남기지 않는다(중복 기록 방지).
    if (!reclaimer.reclaimRecording(recordingId)) {
      return;
    }
    audit.log(callerId, AUDIT_DELETE, recordingId, "노트 녹음 삭제 #" + recordingId, null);
    notifier.recordingChanged(ResourceChangedEvent.OP_DELETED, spaceId, row.pageId(), callerId);
  }

  /** 편집 권한을 확인하고 잠근 녹음 — 노트의 공간 id 와 잠근 행. */
  private record Editable(long spaceId, RecordingRow row) {}

  /** 고치기 공통 머리 — 행을 찾고(없으면 404) 노트 행을 잠가 편집자 권한을 확인한 뒤(WP-3458) 녹음 행을 잠근다. 쓰기 트랜잭션 안에서 부른다. */
  private Editable editableLocked(long callerId, long recordingId) {
    RecordingRow found = findRow(recordingId);
    long spaceId = access.lockForEdit(callerId, found.pageId());
    RecordingRow row = recordings.lock(recordingId).orElseThrow(() -> notFound(recordingId));
    return new Editable(spaceId, row);
  }

  /** 녹음 한 건의 응답 — 트랜잭션 안에서 부른다(RLS). */
  public RecordingResponse toResponse(RecordingRow row) {
    Integer retentionDays = policies.find(TenantContext.get()).retentionDays();
    int count = recordings.countUtterances(List.of(row.id())).getOrDefault(row.id(), 0);
    List<RecordingResponse.Speaker> speakers =
        recordings.findSpeakers(List.of(row.id())).getOrDefault(row.id(), List.of());
    return assemble(row, retentionDays, count, speakers);
  }

  /** 소리를 지울 예정 시각은 전문이 준비된 때(없으면 만든 때)부터 보관 일수 뒤. */
  private RecordingResponse assemble(
      RecordingRow row,
      Integer retentionDays,
      int utteranceCount,
      List<RecordingResponse.Speaker> speakers) {
    OffsetDateTime from = row.readyAt() != null ? row.readyAt() : row.createdAt();
    return new RecordingResponse(
        row.id(),
        row.startedAt(),
        row.startedAtConfirmed(),
        row.durationMs(),
        row.status(),
        row.failedStage(),
        row.errorCode(),
        row.diarized(),
        speakers,
        row.audioDeletedAt(),
        retentionDays == null ? null : from.plusDays(retentionDays),
        row.canRetry(),
        utteranceCount);
  }

  private RecordingRow findRow(long recordingId) {
    return recordings.find(recordingId).orElseThrow(() -> notFound(recordingId));
  }

  private static WikiPageNotFoundException notFound(long recordingId) {
    return new WikiPageNotFoundException(recordingId);
  }
}
