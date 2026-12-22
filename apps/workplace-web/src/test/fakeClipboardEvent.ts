// jsdom 에는 ClipboardEvent 가 없다 — ProseMirror pasteHTML/pasteText 가 만드는 붙여넣기 이벤트만 흉내 낸다(clipboardData 없음).
// 붙여넣기를 흉내 내는 테스트가 `import '@/test/fakeClipboardEvent'` 로 불러 쓴다.
if (typeof globalThis.ClipboardEvent === 'undefined') {
  class FakeClipboardEvent extends Event {
    clipboardData: DataTransfer | null = null;
  }
  globalThis.ClipboardEvent = FakeClipboardEvent as unknown as typeof ClipboardEvent;
}
