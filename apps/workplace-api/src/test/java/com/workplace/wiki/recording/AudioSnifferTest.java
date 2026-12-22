package com.workplace.wiki.recording;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.wiki.recording.service.AudioSniffer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** 내용(앞부분 바이트·MP4 트랙)으로 소리 파일을 가리는지. */
class AudioSnifferTest {

  @TempDir Path dir;

  /** 문자열(Latin-1 바이트) 뒤에 0 을 채워 64바이트 머리를 만든다. */
  private static byte[] head(String s) {
    byte[] out = new byte[64];
    byte[] in = s.getBytes(StandardCharsets.ISO_8859_1);
    System.arraycopy(in, 0, out, 0, in.length);
    return out;
  }

  @Test
  void 일곱_가지_형식의_앞부분은_소리다() {
    assertThat(AudioSniffer.isAudio(head("ID3\u0004\u0000\u0000"))).isTrue(); // mp3(태그)
    assertThat(AudioSniffer.isAudio(head("\u00ff\u00fb\u0090\u0064"))).isTrue(); // mp3(프레임)
    assertThat(AudioSniffer.isAudio(head("\u0000\u0000\u0000\u0020ftypM4A "))).isTrue();
    assertThat(AudioSniffer.isAudio(head("RIFF\u0024\u0000\u0000\u0000WAVEfmt "))).isTrue();
    assertThat(AudioSniffer.isAudio(head("\u001a\u0045\u00df\u00a3"))).isTrue(); // webm
    assertThat(AudioSniffer.isAudio(head("OggS\u0000\u0002"))).isTrue();
    assertThat(AudioSniffer.isAudio(head("fLaC\u0000\u0000\u0000\""))).isTrue();
    assertThat(AudioSniffer.isAudio(head("\u00ff\u00f1\u0050\u0080"))).isTrue(); // aac(ADTS)
  }

  @Test
  void 글과_그림은_소리가_아니다() {
    assertThat(AudioSniffer.isAudio(head("회의록입니다"))).isFalse();
    assertThat(AudioSniffer.isAudio(head("plain text file"))).isFalse();
    assertThat(AudioSniffer.isAudio(head("\u0089PNG\r\n\u001a\n"))).isFalse();
    assertThat(AudioSniffer.isAudio(head("\u00ff\u00fea\u0000"))).isFalse(); // UTF-16 BOM
    assertThat(AudioSniffer.isAudio(head("RIFF\u0024\u0000\u0000\u0000WEBPVP8 "))).isFalse();
    assertThat(AudioSniffer.isAudio(head("\u0000\u0000\u0000\u0020ftypavif"))).isFalse();
    assertThat(AudioSniffer.isAudio(new byte[0])).isFalse();
  }

  @Test
  void 영상_트랙이_있는_mp4_는_거절하고_소리만_있으면_받는다() throws IOException {
    // 파일 검사는 moov 안의 handler 를 본다 — moov 가 뒤에 있어도 찾는다.
    assertThat(AudioSniffer.detect(write("v.mp4", mp4("vide")))).isEmpty();
    assertThat(AudioSniffer.detect(write("a.m4a", mp4("soun")))).contains("audio/mp4");
  }

  @Test
  void 상자를_깊게_겹친_mp4_로_스택이_넘치지_않는다() throws Exception {
    // moov 안에 moov 를 9천 번 겹친 파일 — 깊이를 막지 않으면 재귀가 스택을 다 쓴다.
    int depth = 9_000;
    ByteBuffer nested = ByteBuffer.allocate(depth * 8);
    for (int i = 0; i < depth; i++) {
      nested.putInt((depth - i) * 8).put("moov".getBytes(StandardCharsets.US_ASCII));
    }
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.writeBytes(box("ftyp", "isom".getBytes(StandardCharsets.US_ASCII)));
    out.writeBytes(nested.array());
    Path file = write("deep.m4a", out.toByteArray());

    var failure = new java.util.concurrent.atomic.AtomicReference<Throwable>();
    Thread small =
        new Thread(
            null,
            () -> {
              try {
                AudioSniffer.detect(file);
              } catch (Throwable t) {
                failure.set(t);
              }
            },
            "small-stack",
            256 * 1024);
    small.start();
    small.join();
    assertThat(failure.get()).isNull();
  }

  @Test
  void 영상_코덱이_보이는_webm_은_거절한다() throws IOException {
    byte[] video = head("\u001a\u0045\u00df\u00a3....\u0086\u0085V_VP8");
    assertThat(AudioSniffer.detect(write("v.webm", video))).isEmpty();
    byte[] audio = head("\u001a\u0045\u00df\u00a3....\u0086\u0086A_OPUS");
    assertThat(AudioSniffer.detect(write("a.webm", audio))).contains("audio/webm");
  }

  private Path write(String name, byte[] bytes) throws IOException {
    return Files.write(dir.resolve(name), bytes);
  }

  /** {@code ftypisom + mdat + moov/trak/mdia/hdlr} 모양의 최소 MP4. */
  public static byte[] mp4(String handler) {
    byte[] ftyp =
        box("ftyp", "isom\u0000\u0000\u0002\u0000isom".getBytes(StandardCharsets.US_ASCII));
    byte[] mdat = box("mdat", new byte[32]);
    ByteBuffer hdlr = ByteBuffer.allocate(24);
    hdlr.position(8);
    hdlr.put(handler.getBytes(StandardCharsets.US_ASCII));
    byte[] moov = box("moov", box("trak", box("mdia", box("hdlr", hdlr.array()))));
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.writeBytes(ftyp);
    out.writeBytes(mdat);
    out.writeBytes(moov);
    return out.toByteArray();
  }

  private static byte[] box(String type, byte[] payload) {
    return ByteBuffer.allocate(8 + payload.length)
        .putInt(8 + payload.length)
        .put(type.getBytes(StandardCharsets.US_ASCII))
        .put(payload)
        .array();
  }
}
