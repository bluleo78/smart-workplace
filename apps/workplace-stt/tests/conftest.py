"""테스트 공용 설정 — app.main 이 import 때 앱을 만들므로 그 전에 환경 변수를 채운다."""
import os
import tempfile

os.environ.setdefault("STT_API_KEY", "test-key")
os.environ.setdefault("STT_ENGINE", "fake")
os.environ.setdefault("STT_DATA_DIR", tempfile.mkdtemp(prefix="stt-import-"))
