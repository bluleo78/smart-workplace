package com.workplace.wiki.recording.service;

import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiShareForbiddenException;
import com.workplace.wiki.recording.dto.RecordingPlaybackUrlResponse;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingFileStorage.StoredAudio;
import com.workplace.wiki.recording.service.RecordingPlaybackTokens.Claims;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 노트 녹음 재생·내려받기(WP-3232) — 봉인 주소 발급과, 그 주소로 들어온 요청의 매번 재확인. 드라이브 재생(WP-1532)과 같은 규칙이다.
 *
 * <p>발급(로그인 필요): 공간 VIEWER(비멤버·없는 녹음은 404, 공유 링크 토큰은 받지 않는다) → 변환이 끝났는지(READY) → 소리가 남아 있는지 → 봉인
 * 주소. 범위 요청은 재생 하나에 수십 번 오므로 감사는 내려받기 발급 때만 한 번 남긴다(재생은 열람 감사를 남기지 않는다 — 설계 5장).
 *
 * <p>열기(공개 경로, 토큰이 곧 권한): 컨트롤러가 봉인·만료를 확인하고 TenantContext 를 토큰의 테넌트로 세운 뒤 부른다. 녹음이 아직 있는지, 소리가 지워지지
 * 않았는지, 소리 조각이 발급 때와 같은지, 발급받은 사용자가 녹음의 <b>지금</b> 노트 → 공간에서 아직 볼 수 있는지를 매 요청 다시 본다. 그래서 노트를 다른 공간으로
 * 옮기면 새 공간 권한을 따른다. 어떤 실패든 같은 404 로 돌려 토큰·녹음 존재 여부를 드러내지 않는다.
 */
@Service
public class RecordingPlaybackService {

  /** 공개 재생 경로 — SecurityConfig permitAll·속도 제한 필터·공개 컨트롤러 매핑이 모두 이 값을 쓴다(따로 적으면 어긋난다). */
  public static final String PUBLIC_PATH = "/api/v1/public/wiki/recordings/playback/";

  /** 주소 수명 — 4시간. 긴 회의(최대 4시간)를 멈췄다 한참 뒤 탐색해도 끊기지 않게 드라이브 재생과 같은 값. 새어 나간 주소는 매 요청 재확인이 막는다. */
  static final Duration TTL = Duration.ofHours(4);

  /** 감사 action — 내려받기 주소 발급. 재생 주소 발급은 감사하지 않는다. */
  public static final String AUDIT_DOWNLOAD = "WIKI_RECORDING_DOWNLOAD";

  private final WikiRecordingRepository recordings;
  private final RecordingAccess access;
  private final RecordingFileStorage files;
  private final RecordingPlaybackTokens tokens;
  private final MembershipGuard membershipGuard;
  private final RecordingAudit audit;
  private final Clock clock;

  @Autowired
  public RecordingPlaybackService(
      WikiRecordingRepository recordings,
      RecordingAccess access,
      RecordingFileStorage files,
      RecordingPlaybackTokens tokens,
      MembershipGuard membershipGuard,
      RecordingAudit audit) {
    this(recordings, access, files, tokens, membershipGuard, audit, Clock.systemUTC());
  }

  /** 테스트용 — 시계를 고정해 만료 시각(발급 + TTL)을 본다. */
  RecordingPlaybackService(
      WikiRecordingRepository recordings,
      RecordingAccess access,
      RecordingFileStorage files,
      RecordingPlaybackTokens tokens,
      MembershipGuard membershipGuard,
      RecordingAudit audit,
      Clock clock) {
    this.recordings = recordings;
    this.access = access;
    this.files = files;
    this.tokens = tokens;
    this.membershipGuard = membershipGuard;
    this.audit = audit;
    this.clock = clock;
  }

  /** 공개 컨트롤러가 내줄 소리 — 경로, 내려받기 이름(file 행의 원래 이름), 내려받기 주소인지. */
  public record PlaybackFile(Path path, String fileName, boolean download) {}

  /**
   * 재생(또는 내려받기) 주소 발급. 볼 수 없는 녹음은 404, 변환 전이면 409 {@code RECORDING_NOT_READY}, 소리가 지워졌으면 409 {@code
   * RECORDING_AUDIO_DELETED}. 내려받기면 같은 트랜잭션에서 감사 1건 — 설명·메타에 파일 이름은 넣지 않는다(id 만).
   *
   * @return 상대 경로 url(같은 출처)과 만료 시각
   */
  @Transactional
  public RecordingPlaybackUrlResponse issue(long callerId, long recordingId, boolean download) {
    RecordingRow row =
        recordings.find(recordingId).orElseThrow(() -> new WikiPageNotFoundException(recordingId));
    access.requireViewer(callerId, row.pageId());
    if (row.status() != RecordingStatus.READY) {
      throw RecordingException.notReady();
    }
    if (row.audioDeletedAt() != null) {
      throw RecordingException.audioDeleted();
    }
    long fileId =
        recordings.findAudioFileId(recordingId).orElseThrow(RecordingException::audioDeleted);
    Instant expiresAt = clock.instant().plus(TTL).truncatedTo(ChronoUnit.SECONDS);
    String token =
        tokens.seal(
            new Claims(TenantContext.get(), callerId, recordingId, fileId, download, expiresAt));
    if (download) {
      audit.log(
          callerId,
          AUDIT_DOWNLOAD,
          recordingId,
          "노트 녹음 내려받기 #" + recordingId,
          Map.<String, Object>of("fileId", fileId));
    }
    return new RecordingPlaybackUrlResponse(
        PUBLIC_PATH + token, expiresAt.atOffset(ZoneOffset.UTC));
  }

  /**
   * 토큰이 확인된 요청의 소리를 연다. 호출부가 TenantContext 를 토큰의 테넌트로 세운 뒤 부른다(트랜잭션이 테넌트 GUC 를 주입한다 — 다른 테넌트로 봉인한
   * 토큰이면 RLS 로 녹음이 보이지 않는다). ① 녹음이 있고 ② 소리가 지워지지 않았고 ③ 소리 조각이 토큰의 file 과 같고 ④ 사용자가 이 워크스페이스 구성원이며
   * 녹음의 지금 노트·공간을 볼 수 있어야 한다. 디스크에 파일이 없어도 같은 404.
   */
  @Transactional(readOnly = true)
  public PlaybackFile open(Claims c) {
    RecordingRow row =
        recordings
            .find(c.recordingId())
            .filter(r -> r.audioDeletedAt() == null)
            .orElseThrow(() -> new WikiPageNotFoundException(c.recordingId()));
    boolean sameFile =
        recordings.findAudioFileId(row.id()).map(id -> id == c.fileId()).orElse(false);
    if (!sameFile || membershipGuard.isForeignUser(c.userId())) {
      throw new WikiPageNotFoundException(c.recordingId());
    }
    try {
      access.requireViewer(c.userId(), row.pageId());
    } catch (WikiForbiddenException | WikiShareForbiddenException e) {
      throw new WikiPageNotFoundException(c.recordingId());
    }
    StoredAudio audio =
        files
            .findStored(c.fileId())
            .filter(a -> Files.isReadable(a.path()))
            .orElseThrow(() -> new WikiPageNotFoundException(c.recordingId()));
    return new PlaybackFile(audio.path(), audio.originalName(), c.download());
  }
}
