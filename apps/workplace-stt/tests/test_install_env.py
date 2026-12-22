"""install.sh 가 쓰는 환경 파일이 run.sh 처럼 셸로 읽어도 깨지지 않는지 시험한다(macOS 없이)."""
import subprocess
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "write_env.sh"


def test_env_file_sourced_keeps_space_in_data_dir(tmp_path):
    env_file = tmp_path / "env"
    data_dir = "/tmp/Application Support/genia-stt"
    subprocess.run(["bash", str(_SCRIPT), str(env_file), data_dir], check=True)

    # run.sh 와 같은 방식(set -euo pipefail; set -a; . 파일)으로 읽어 값을 확인한다.
    out = subprocess.run(
        ["bash", "-c", 'set -euo pipefail; set -a; . "$1"; set +a; printf "%s|%s" "$STT_DATA_DIR" "${#STT_API_KEY}"', "_", str(env_file)],
        check=True, capture_output=True, text=True,
    ).stdout
    assert out == f"{data_dir}|64"


def test_env_file_sourced_keeps_shell_special_chars(tmp_path):
    env_file = tmp_path / "env"
    data_dir = "/tmp/a $HOME \"q\" `id` it's/genia-stt"
    subprocess.run(["bash", str(_SCRIPT), str(env_file), data_dir], check=True)

    out = subprocess.run(
        ["bash", "-c", 'set -euo pipefail; set -a; . "$1"; set +a; printf "%s" "$STT_DATA_DIR"', "_", str(env_file)],
        check=True, capture_output=True, text=True,
    ).stdout
    assert out == data_dir
