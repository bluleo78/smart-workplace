package com.workplace.messaging.service;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.util.UnicodeNames;
import com.workplace.messaging.dto.ChannelResponse;
import com.workplace.messaging.exception.ChannelArchivedException;
import com.workplace.messaging.exception.ChannelForbiddenException;
import com.workplace.messaging.exception.ChannelNameDuplicatedException;
import com.workplace.messaging.exception.ChannelNotFoundException;
import com.workplace.messaging.exception.ChannelUnarchiveNameTakenException;
import com.workplace.messaging.outbound.ChannelChangeNotifier;
import com.workplace.messaging.outbound.MessagingDomainEvents.ChannelArchivedEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.ChannelDeletingEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.ChannelRenamedEvent;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 채널 목록/탐색/생성/상세/관리(이름변경·아카이브·삭제). */
@Service
@RequiredArgsConstructor
public class ChannelService {

  /** 이름 맨 앞에 이어진 `#`·공백 덩어리(WP-2583). UNICODE_CHARACTER_CLASS 로 NBSP·전각 공백(U+3000)도 공백으로 본다. */
  private static final Pattern LEADING_HASH =
      Pattern.compile("^[#\\s]+", Pattern.UNICODE_CHARACTER_CLASS);

  private final ChannelRepository channelRepo;
  private final ChannelMemberRepository memberRepo;
  private final ChannelPermissions perms;
  private final ApplicationEventPublisher publisher;
  private final ChannelChangeNotifier changeNotifier;
  private final LastMessageLookup lastMessageLookup;
  private final ChannelRosterPublisher rosterPublisher;

  /**
   * 사이드바 — caller 가 멤버이고 아카이브되지 않은 채널만. 모바일 목록 미리보기용 lastMessage 를 배치로 채운다(WP-135). RLS GUC 주입
   * 위해 @Transactional 필요(없으면 빈 결과).
   */
  @Transactional(readOnly = true)
  public List<ChannelResponse> list(long callerId) {
    List<ChannelResponse> channels = channelRepo.findMyChannels(callerId);
    var last =
        lastMessageLookup.findByChannelIds(channels.stream().map(ChannelResponse::id).toList());
    return channels.stream().map(c -> c.withLastMessage(last.get(c.id()))).toList();
  }

  /**
   * 탐색 — 공개·비아카이브 채널 검색(q ILIKE). RLS GUC 주입 위해 @Transactional 필요(없으면 빈 결과).
   *
   * <p>WP-2588: 채널 이름은 앞쪽 `#` 없이 저장되므로(WP-2583) 화면 표기대로 「#공지」 를 입력해도 찾도록 검색어 앞쪽의 `#`·공백을 뗀다. 떼고 남은
   * 게 없으면 빈 검색어가 되어 저장소가 전체 공개 채널을 돌려준다. 가운데 `#`(예: C#)은 그대로 둔다.
   */
  @Transactional(readOnly = true)
  public List<ChannelResponse> discover(long callerId, String q) {
    return channelRepo.searchDiscoverable(
        callerId, q == null ? null : LEADING_HASH.matcher(q).replaceFirst(""));
  }

  /**
   * 채널 생성 — 생성자를 OWNER 로 add. visibility null → PUBLIC. 이름은 만드는 사람이 볼 수 있는 활성 채널(공개 + 내가 멤버인 비공개)과
   * 겹칠 수 없다(#688 의 "컨테이너류 이름은 식별자" 정책을 WP-590 에서 볼 수 있는 범위로 좁힘 — 볼 수 없는 비공개 채널 존재를 숨기려고).
   */
  @Transactional
  public ChannelResponse create(long callerId, String rawName, String visibility) {
    String name = normalizeName(rawName);
    // 같은 이름 동시 생성이 검사와 저장 사이에 끼어들지 못하게 이름별로 줄 세운다(WP-2820).
    if (isNameTaken(name, callerId, null)) {
      throw new ChannelNameDuplicatedException(name);
    }
    String vis = normalizeVisibility(visibility);
    long channelId = channelRepo.insert(name, vis, callerId);
    memberRepo.add(channelId, callerId, "OWNER");
    ChannelResponse created =
        channelRepo
            .findDetail(channelId, callerId)
            .orElseThrow(() -> new ChannelNotFoundException(channelId));
    changeNotifier.channelChanged(
        ResourceChangedEvent.OP_CREATED, channelId, "PUBLIC".equals(vis), callerId, Set.of());
    return created;
  }

  /** 상세 — 공개 채널은 누구나, 비공개는 멤버만(비멤버 404 은닉). RLS GUC 주입 위해 @Transactional 필요(없으면 빈 결과). */
  @Transactional(readOnly = true)
  public ChannelResponse getDetail(long callerId, long channelId) {
    ChannelResponse ch =
        channelRepo
            .findDetail(channelId, callerId)
            .orElseThrow(() -> new ChannelNotFoundException(channelId));
    if (!"PUBLIC".equals(ch.visibility()) && !ch.member()) {
      throw new ChannelNotFoundException(channelId); // 비공개 존재 은닉
    }
    return ch;
  }

  /** 공개 채널 참여 — 비공개면 403. idempotent. */
  @Transactional
  public void join(long callerId, long channelId) {
    ChannelResponse ch =
        channelRepo
            .findDetail(channelId, callerId)
            .orElseThrow(() -> new ChannelNotFoundException(channelId));
    if (!"PUBLIC".equals(ch.visibility())) {
      // 비공개 채널 비멤버에겐 존재를 숨긴다(WP-511). 이미 멤버면 403.
      if (!ch.member()) throw new ChannelNotFoundException(channelId);
      throw new ChannelForbiddenException(channelId, callerId, "join-private");
    }
    // 보관된 채널은 읽기 전용 — 새로 참여할 수 없다(WP-508).
    if (channelRepo.isArchived(channelId))
      throw new ChannelArchivedException(channelId, "보관된 채널에는 참여할 수 없습니다");
    memberRepo.add(channelId, callerId, "MEMBER");
    // 참여도 멤버 변경 — roster 이벤트로 연동 드라이브 공간에 곧바로 반영한다(WP-531).
    rosterPublisher.publish(channelId);
    changeNotifier.membershipChanged(channelId, callerId, Set.of());
  }

  /**
   * 이름 변경 — OWNER/ADMIN 또는 시스템 ADMIN(DM 제외, WP-3526). 바꾸는 사람이 볼 수 있는 활성 채널 이름과는 겹칠 수
   * 없다(#688·WP-590).
   */
  @Transactional
  public ChannelResponse rename(long callerId, long channelId, String rawName) {
    String name = normalizeName(rawName);
    ensureExists(channelId);
    perms.requireManage(channelId, callerId, "rename");
    // 보관된 채널은 읽기 전용 — 이름을 바꾸려면 먼저 보관을 해제한다(WP-508).
    if (channelRepo.isArchived(channelId))
      throw new ChannelArchivedException(channelId, "보관된 채널은 이름을 바꿀 수 없습니다");
    applyRename(callerId, channelId, name);
    ChannelResponse renamed =
        channelRepo
            .findDetail(channelId, callerId)
            .orElseThrow(() -> new ChannelNotFoundException(channelId));
    changeNotifier.channelChanged(
        ResourceChangedEvent.OP_UPDATED,
        channelId,
        "PUBLIC".equals(renamed.visibility()),
        callerId,
        Set.of());
    return renamed;
  }

  /** 아카이브 — OWNER 또는 시스템 ADMIN(DM 제외, WP-3526). */
  @Transactional
  public void archive(long callerId, long channelId) {
    ensureExists(channelId);
    perms.requireOwner(channelId, callerId, "archive");
    channelRepo.setArchived(channelId, true);
    publisher.publishEvent(new ChannelArchivedEvent(channelId, true, Instant.now()));
    notifyChannelUpdated(channelId, callerId);
  }

  /** 아카이브 해제 — OWNER 또는 시스템 ADMIN(DM 제외, WP-3526). 이름은 그대로 둔다. */
  @Transactional
  public void unarchive(long callerId, long channelId) {
    unarchive(callerId, channelId, null);
  }

  /**
   * 아카이브 해제 — OWNER 또는 시스템 ADMIN(DM 제외, WP-3526). {@code rawName} 이 있으면 그 이름으로 바꾸며 해제한다(WP-1084).
   *
   * <p>보관한 채널의 이름은 새 채널이 다시 쓸 수 있고(#688), 보관 중에는 이름을 바꿀 수 없다(WP-508). 그래서 같은 이름의 채널이 새로 생기면 원래 채널은
   * 해제도 이름 바꾸기도 못 하는 막다른 길이었다. 이름이 겹치면 사유 코드로 알려 웹이 새 이름을 받게 하고, 받은 이름으로 바꾸기와 해제를 한 번에 한다(보관 중 읽기
   * 전용 규칙은 그대로). 겹침 판정은 생성·이름 변경과 같은 기준(바꾸는 사람이 볼 수 있는 활성 채널, #688·WP-590)이다.
   */
  @Transactional
  public void unarchive(long callerId, long channelId, String rawName) {
    ensureExists(channelId);
    perms.requireOwner(channelId, callerId, "unarchive");
    if (rawName != null) {
      // 이름은 보관 해제와 함께일 때만 받는다 — 활성 채널의 이름 변경은 rename(관리 권한·응답·통지)으로만.
      if (!channelRepo.isArchived(channelId))
        throw new IllegalArgumentException("보관된 채널만 새 이름으로 해제할 수 있습니다");
      applyRename(callerId, channelId, normalizeName(rawName));
    } else {
      // 이미 활성인 채널은 해제할 것이 없다 — 이름 겹침을 견주면, 남이 볼 수 없던 비공개 채널과 같은 이름의 공개 채널이 생긴 경우처럼 활성끼리
      // 겹친 채널에 「새 이름으로 보관 해제」 창을 띄우는데 그 창은 「보관된 채널만」으로 거절돼 막다른 길이 된다(WP-1149).
      if (!channelRepo.isArchived(channelId)) return;
      String current = channelRepo.findName(channelId).orElse("");
      // 같은 이름으로 동시에 해제·개명·생성하는 요청과 검사~해제 사이를 줄 세운다(WP-2820).
      if (isNameTaken(current, callerId, channelId)) {
        throw new ChannelUnarchiveNameTakenException();
      }
    }
    try {
      channelRepo.setArchived(channelId, false);
    } catch (DuplicateKeyException e) {
      // 확인과 해제 사이에 같은 이름의 공개 채널이 생기면 유니크 인덱스(uq_channel_active_public_name)에 걸린다 — 일반 409 대신 같은 사유로
      // 알린다.
      if (rawName != null) throw new ChannelNameDuplicatedException(normalizeName(rawName));
      throw new ChannelUnarchiveNameTakenException();
    }
    publisher.publishEvent(new ChannelArchivedEvent(channelId, false, Instant.now()));
    notifyChannelUpdated(channelId, callerId);
  }

  /** 하드 삭제 — 시스템 ADMIN 만. DM 은 ADMIN 도 지울 수 없다(WP-3526). */
  @Transactional
  public void hardDelete(long callerId, long channelId) {
    ensureExists(channelId);
    perms.requireSystemAdmin(channelId, callerId, "delete-channel");
    // cascade 로 멤버가 사라지므로 삭제 전 명단을 확보해 추가 수신자로 넘긴다.
    List<Long> before = memberRepo.findMemberIds(channelId);
    boolean isPublic = isPublicChannel(channelId, callerId);
    // 연동 드라이브 공간도 함께 영구 삭제(WP-525) — 채널 행을 지우면 연결이 끊겨 공간을 못 찾으므로 먼저 알린다.
    publisher.publishEvent(new ChannelDeletingEvent(channelId, callerId, Instant.now()));
    channelRepo.hardDelete(channelId);
    changeNotifier.channelChanged(
        ResourceChangedEvent.OP_DELETED, channelId, isPublic, callerId, before);
  }

  /**
   * 이름 바꾸기 공통 — 중복 검사(#688·WP-590) 뒤 저장하고 연동 드라이브 공간 이름도 따라 바꾼다(WP-532, 공간이 없으면 no-op). 권한·보관 검사는
   * 호출처가 한다.
   */
  private void applyRename(long callerId, long channelId, String name) {
    if (isNameTaken(name, callerId, channelId)) {
      throw new ChannelNameDuplicatedException(name);
    }
    channelRepo.rename(channelId, name);
    publisher.publishEvent(new ChannelRenamedEvent(channelId, name, Instant.now()));
  }

  /**
   * 이름 겹침 검사(#688·WP-590) — 그 이름의 잠금을 먼저 잡고 견준다(WP-2820). 검사와 그 뒤 저장 사이에 같은 이름 요청이 끼면 둘 다 「없음」으로 읽어
   * 같은 이름 채널이 여러 개 생기므로, 잠금 없이 검사하는 경로가 생기지 않게 둘을 이 한 곳에 묶는다. 잠금은 트랜잭션이 끝날 때 풀리므로 호출처는 같은 트랜잭션에서
   * 저장까지 마쳐야 한다. excludeId 는 이름을 바꾸는 채널 자신(생성은 null).
   */
  private boolean isNameTaken(String name, long callerId, Long excludeId) {
    channelRepo.lockChannelName(name);
    return channelRepo.existsVisibleChannelName(name, callerId, excludeId);
  }

  /** 채널 자체 변경(updated) 발행 — 공개 여부는 현재 상세 조회로 판단한다. */
  private void notifyChannelUpdated(long channelId, long callerId) {
    changeNotifier.channelChanged(
        ResourceChangedEvent.OP_UPDATED,
        channelId,
        isPublicChannel(channelId, callerId),
        callerId,
        Set.of());
  }

  private boolean isPublicChannel(long channelId, long callerId) {
    return channelRepo
        .findDetail(channelId, callerId)
        .map(c -> "PUBLIC".equals(c.visibility()))
        .orElse(false);
  }

  private void ensureExists(long channelId) {
    if (!channelRepo.exists(channelId)) throw new ChannelNotFoundException(channelId);
  }

  /**
   * 채널 이름을 앞뒤 공백을 다듬고 NFC 로 맞춘다(WP-592) — 공백만 다른 이름이 중복 검사를 지나 사이드바·탐색에 같은 이름으로 여러 번 보이지 않게. 웹은 이미
   * 다듬어 보내지만 API 를 직접 부르는 AI 도구(MCP create_channel 등)는 그대로 보낸다.
   */
  private static String normalizeName(String raw) {
    String name = raw == null ? "" : UnicodeNames.toNfc(raw.strip());
    // WP-2583: 앞쪽 `#`·공백을 떼 저장한다 — `#` 은 화면이 붙이는 표시용 접두라 이름에 섞이면 `##이름` 이 되고,
    // 「공지」와 「#공지」가 서로 다른 이름으로 중복 검사를 빠져나간다. 가운데·뒤 `#`(C#스터디)은 이름의 일부라 둔다.
    name = LEADING_HASH.matcher(name).replaceFirst("");
    if (name.isEmpty()) throw new IllegalArgumentException("채널 이름을 입력해 주세요");
    return name;
  }

  private String normalizeVisibility(String visibility) {
    if (visibility == null || visibility.isBlank()) return "PUBLIC";
    String v = visibility.trim().toUpperCase();
    if (!v.equals("PUBLIC") && !v.equals("PRIVATE")) {
      throw new IllegalArgumentException("올바르지 않은 채널 공개 범위입니다 (visibility: " + visibility + ")");
    }
    return v;
  }
}
