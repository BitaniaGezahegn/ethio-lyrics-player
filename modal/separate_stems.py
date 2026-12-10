"""Modal serverless T4 GPU worker for dual-stem vocal & instrumental separation.

Separates both Vocals and Instrumental in a single GPU pass using
`audio-separator` (Mel-Band Roformer) and streams real-time SSE progress
updates while uploading both MP3 stems to Cloudflare R2.
"""

from __future__ import annotations

import hmac
import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path
from typing import Iterator

import modal
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

APP_NAME = "ethio-lyrics-vocal-separator"
MODEL_NAME = "vocals_mel_band_roformer.ckpt"
DEFAULT_PUBLIC_R2_BASE_URL = "https://pub-be2150892c704dc9b69b81b3d76f7984.r2.dev"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install(
        "audio-separator[gpu]",
        "boto3",
        "fastapi[standard]",
    )
    .env({"AUDIO_SEPARATOR_MODEL_DIR": "/models"})
    .run_commands(
        f"mkdir -p /models && audio-separator -m {MODEL_NAME} --download_model_only"
    )
)

app = modal.App(APP_NAME, image=image)


def _sse_event(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _sanitize_track_id(track_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", str(track_id or "").strip())
    return cleaned.strip("._") or f"track_{int(time.time())}"


def _build_r2_client():
    import boto3

    endpoint_url = os.environ.get("R2_ENDPOINT_URL", "").strip()
    if not endpoint_url:
        account_id = os.environ.get("R2_ACCOUNT_ID", "").strip()
        if not account_id:
            raise RuntimeError("Missing R2_ENDPOINT_URL or R2_ACCOUNT_ID in secret.")
        endpoint_url = f"https://{account_id}.r2.cloudflarestorage.com"

    access_key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    if not access_key or not secret_key:
        raise RuntimeError("Missing R2_ACCESS_KEY_ID or R2_SECRET_ACCESS_KEY in secret.")

    return boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
    )


def _cleanup_paths(input_path: Path, clip_path: Path, output_dir: Path) -> None:
    for path in (input_path, clip_path):
        try:
            if path.exists():
                path.unlink()
        except OSError:
            pass
    try:
        if output_dir.exists():
            shutil.rmtree(output_dir, ignore_errors=True)
    except OSError:
        pass


def _find_stem_files(output_dir: Path) -> tuple[Path, Path]:
    vocals_path: Path | None = None
    instrumental_path: Path | None = None
    for file_path in sorted(output_dir.iterdir()):
        if not file_path.is_file():
            continue
        lower_name = file_path.name.lower()
        if "(vocals)" in lower_name:
            vocals_path = file_path
        elif any(tag in lower_name for tag in ("(instrumental)", "(other)", "(no_vocals)", "(accompaniment)")):
            instrumental_path = file_path

    if not vocals_path or not instrumental_path:
        produced = [p.name for p in output_dir.iterdir()] if output_dir.exists() else []
        raise RuntimeError(
            f"Expected both vocals and instrumental stems, found: {produced}"
        )
    return vocals_path, instrumental_path


@app.function(
    cpu=4.0,
    memory=8192,
    timeout=600,
    secrets=[modal.Secret.from_name("vocal-separator-secrets")],
)
@modal.fastapi_endpoint(method="POST")
async def separate_stems(request: Request):
    expected_secret = os.environ.get("MODAL_WEBHOOK_SECRET", "").strip()
    auth_header = request.headers.get("authorization", "")
    token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    if not expected_secret or not token or not hmac.compare_digest(token, expected_secret):
        raise HTTPException(status_code=401, detail="Unauthorized")

    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON body: {exc}") from exc

    raw_track_id = str(body.get("trackId") or "").strip()
    audio_url = str(body.get("audioUrl") or "").strip()
    raw_start = body.get("startSec")
    raw_end = body.get("endSec")

    has_clip_range = raw_start is not None or raw_end is not None
    start_sec: float | None = None
    end_sec: float | None = None
    if has_clip_range:
        try:
            start_sec = float(raw_start)
            end_sec = float(raw_end)
        except (TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=400,
                detail="startSec and endSec must be valid numbers.",
            ) from exc
        if start_sec < 0 or end_sec <= start_sec:
            raise HTTPException(
                status_code=400,
                detail="endSec must be greater than startSec (>= 0).",
            )

    if not raw_track_id or not audio_url or not re.match(r"^https?://", audio_url, re.I):
        raise HTTPException(
            status_code=400,
            detail="Both trackId and a valid HTTP(S) audioUrl are required.",
        )

    safe_track_id = _sanitize_track_id(raw_track_id)
    input_path = Path(f"/tmp/{safe_track_id}_input")
    clip_path = Path(f"/tmp/{safe_track_id}_clip.wav")
    output_dir = Path(f"/tmp/{safe_track_id}_out")

    def event_stream() -> Iterator[str]:
        try:
            _cleanup_paths(input_path, clip_path, output_dir)
            output_dir.mkdir(parents=True, exist_ok=True)

            # Step 1: Download source audio
            yield _sse_event(
                {
                    "stage": "downloading",
                    "progress": 10,
                    "message": "Downloading source audio...",
                }
            )
            req = urllib.request.Request(
                audio_url,
                headers={"User-Agent": "ethio-lyrics-modal-separator/1.0"},
            )
            with urllib.request.urlopen(req, timeout=60) as resp, input_path.open("wb") as dst:
                shutil.copyfileobj(resp, dst)

            if not input_path.exists() or input_path.stat().st_size == 0:
                raise RuntimeError("Downloaded source audio file is empty.")

            separator_input = input_path
            if start_sec is not None and end_sec is not None:
                yield _sse_event(
                    {
                        "stage": "downloading",
                        "progress": 13,
                        "message": f"Trimming selected clip ({start_sec:.1f}s – {end_sec:.1f}s)...",
                    }
                )
                trim_cmd = [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{start_sec:.3f}",
                    "-to",
                    f"{end_sec:.3f}",
                    "-i",
                    str(input_path),
                    "-vn",
                    "-acodec",
                    "pcm_s16le",
                    str(clip_path),
                ]
                trim_proc = subprocess.run(
                    trim_cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                if trim_proc.returncode != 0 or not clip_path.exists() or clip_path.stat().st_size == 0:
                    err_tail = (trim_proc.stderr or "").strip()[-300:]
                    raise RuntimeError(f"Failed trimming audio clip: {err_tail}")
                separator_input = clip_path

            # Step 2: Separate both Vocals and Instrumental in one GPU pass
            yield _sse_event(
                {
                    "stage": "separating",
                    "progress": 15,
                    "message": "Separating vocals & instrumental on GPU (0%)...",
                }
            )

            cmd = [
                "audio-separator",
                str(separator_input),
                "-m",
                MODEL_NAME,
                "--output_format",
                "MP3",
                "--output_dir",
                str(output_dir),
            ]
            env = {**os.environ, "PYTHONUNBUFFERED": "1"}
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env=env,
                bufsize=0,
            )

            pct_re = re.compile(r"(\d{1,3})%\|")
            fallback_pct_re = re.compile(r"\b(\d{1,3})%")
            last_emit_ts = time.monotonic()
            last_overall_pct = 15
            buffer = ""
            tail_lines: list[str] = []

            assert proc.stdout is not None
            fd = proc.stdout.fileno()
            while True:
                chunk = os.read(fd, 256)
                if not chunk:
                    break
                text = chunk.decode("utf-8", errors="replace")
                buffer += text
                parts = re.split(r"[\r\n]+", buffer)
                buffer = parts.pop() if parts else ""
                for line in parts:
                    stripped = line.strip()
                    if not stripped:
                        continue
                    tail_lines.append(stripped)
                    if len(tail_lines) > 25:
                        tail_lines.pop(0)

                    match = pct_re.search(stripped) or fallback_pct_re.search(stripped)
                    if match:
                        model_pct = max(0, min(100, int(match.group(1))))
                        overall_pct = 15 + int(round((model_pct / 100.0) * 70))
                        now = time.monotonic()
                        if overall_pct > last_overall_pct and (now - last_emit_ts) >= 0.5:
                            last_overall_pct = overall_pct
                            last_emit_ts = now
                            yield _sse_event(
                                {
                                    "stage": "separating",
                                    "progress": overall_pct,
                                    "message": f"Separating vocals & instrumental on GPU ({model_pct}%)...",
                                }
                            )

            return_code = proc.wait()
            if return_code != 0:
                tail = " | ".join(tail_lines[-5:])
                raise RuntimeError(
                    f"audio-separator exited with code {return_code}: {tail}"
                )

            # Step 3: Upload both stems to Cloudflare R2
            yield _sse_event(
                {
                    "stage": "uploading",
                    "progress": 90,
                    "message": "Uploading vocals & instrumental to cloud storage...",
                }
            )

            vocals_file, instrumental_file = _find_stem_files(output_dir)
            bucket_name = os.environ.get("R2_BUCKET_NAME", "").strip()
            if not bucket_name:
                raise RuntimeError("Missing R2_BUCKET_NAME in secret.")

            public_base = (
                os.environ.get("PUBLIC_R2_BASE_URL", DEFAULT_PUBLIC_R2_BASE_URL)
                .strip()
                .rstrip("/")
            )
            vocals_key = f"stems/{safe_track_id}/vocals.mp3"
            instrumental_key = f"stems/{safe_track_id}/instrumental.mp3"

            r2 = _build_r2_client()
            r2.upload_file(
                str(vocals_file),
                bucket_name,
                vocals_key,
                ExtraArgs={"ContentType": "audio/mpeg"},
            )
            r2.upload_file(
                str(instrumental_file),
                bucket_name,
                instrumental_key,
                ExtraArgs={"ContentType": "audio/mpeg"},
            )

            vocal_url = f"{public_base}/{vocals_key}"
            instrumental_url = f"{public_base}/{instrumental_key}"

            # Step 4: Complete
            yield _sse_event(
                {
                    "stage": "ready",
                    "progress": 100,
                    "message": "Stems ready",
                    "vocalUrl": vocal_url,
                    "instrumentalUrl": instrumental_url,
                }
            )
        except Exception as exc:
            yield _sse_event(
                {
                    "stage": "error",
                    "message": str(exc) or "Stem separation failed.",
                }
            )
        finally:
            _cleanup_paths(input_path, clip_path, output_dir)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
