#!/usr/bin/env python3
"""Batch video repair tool for partially corrupted recovered files.

This tool focuses on practical recovery workflows:
1. Detect likely video files (even when extension is missing/wrong).
2. Optionally trim garbage bytes before an MP4/MOV ftyp header.
3. Try stream-copy remux first (fast, lossless when possible).
4. Fall back to re-encoding when remux cannot recover timestamps/indexes.
5. Optional reference-based recovery with untrunc for missing moov atoms.
6. Produce a CSV report with per-file outcomes.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Optional

VIDEO_EXTENSIONS = {
    ".mp4",
    ".mov",
    ".m4v",
    ".3gp",
    ".3g2",
    ".avi",
    ".mkv",
    ".webm",
    ".mts",
    ".m2ts",
    ".ts",
    ".mpg",
    ".mpeg",
    ".wmv",
    ".flv",
    ".mxf",
    ".asf",
    ".ogv",
}

UNTRUNC_REFERENCE_EXTENSIONS = {".mp4", ".mov", ".m4v", ".3gp", ".3g2"}

MP4_BRANDS_MOV = {b"qt  "}
MP4_BRANDS_MP4 = {
    b"isom",
    b"iso2",
    b"avc1",
    b"mp41",
    b"mp42",
    b"dash",
    b"MSNV",
    b"3gp4",
    b"M4V ",
}


@dataclass
class FileResult:
    input_path: Path
    status: str
    method: str
    output_path: Optional[Path]
    note: str
    source_size: int
    output_size: int
    elapsed_sec: float


def clean_msg(text: str, max_len: int = 240) -> str:
    compact = " ".join(text.strip().split())
    return compact[:max_len] if len(compact) > max_len else compact


def has_binary(name: str) -> bool:
    return shutil.which(name) is not None


def resolve_ffmpeg_exe() -> str:
    # Reuse PMV-Maker behavior: prefer bundled imageio ffmpeg when available.
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg") or "ffmpeg"


def run_cmd(cmd: list[str], timeout: Optional[int] = None, cwd: Optional[Path] = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, text=True, capture_output=True, timeout=timeout, cwd=str(cwd) if cwd else None)


def sniff_container(path: Path) -> Optional[str]:
    try:
        with path.open("rb") as f:
            head = f.read(4096)
    except OSError:
        return None

    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12]
        if brand in MP4_BRANDS_MOV:
            return ".mov"
        if brand in MP4_BRANDS_MP4:
            return ".mp4"
        return ".mp4"

    if head.startswith(b"RIFF") and len(head) >= 12 and head[8:12] == b"AVI ":
        return ".avi"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return ".mkv"
    if head.startswith(b"OggS"):
        return ".ogv"
    if head.startswith(b"FLV"):
        return ".flv"
    if head.startswith(b"\x30\x26\xb2\x75\x8e\x66\xcf\x11"):
        return ".wmv"

    # Simple MPEG-TS heuristic.
    if len(head) >= 188 * 3 and head[0] == 0x47 and head[188] == 0x47 and head[376] == 0x47:
        return ".ts"

    return None


def ffprobe_playable(path: Path) -> tuple[bool, str]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_streams",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(path),
    ]
    cp = run_cmd(cmd)
    if cp.returncode != 0:
        msg = clean_msg(cp.stderr or cp.stdout or "ffprobe failed")
        return False, msg

    try:
        parsed = json.loads(cp.stdout or "{}")
    except json.JSONDecodeError:
        return False, "ffprobe produced invalid JSON"

    streams = parsed.get("streams") or []
    duration = (parsed.get("format") or {}).get("duration")
    if not streams:
        return False, "no streams found"
    if duration in (None, "N/A"):
        # Some partially recoverable files have no duration but are still playable.
        return True, "stream(s) found, duration unavailable"

    try:
        if float(duration) <= 0:
            return False, "non-positive duration"
    except (TypeError, ValueError):
        return True, "stream(s) found"

    return True, "ok"


def ffprobe_duration_sec(path: Path) -> Optional[float]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    cp = run_cmd(cmd)
    if cp.returncode != 0:
        return None
    text = (cp.stdout or "").strip()
    if not text or text == "N/A":
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    if val <= 0:
        return None
    return val


def is_weak_candidate(
    source_size: int,
    source_duration: Optional[float],
    output_size: int,
    output_duration: Optional[float],
) -> bool:
    out_dur = output_duration or 0.0

    if output_size < 256 * 1024 and out_dur <= 2.0:
        return True
    if source_size >= 10 * 1024 * 1024 and output_size < max(256 * 1024, int(source_size * 0.01)):
        return True
    if source_duration and out_dur > 0 and out_dur < max(2.0, source_duration * 0.08):
        return True
    return False


def find_ftyp_start(path: Path, max_scan_bytes: int = 4 * 1024 * 1024) -> Optional[int]:
    try:
        with path.open("rb") as f:
            data = f.read(max_scan_bytes)
    except OSError:
        return None

    idx = 0
    while True:
        p = data.find(b"ftyp", idx)
        if p == -1:
            return None
        if p >= 4:
            start = p - 4
            size = int.from_bytes(data[start:p], "big", signed=False)
            if 8 <= size <= 64 * 1024 * 1024:
                return start
        if p == 4:
            return 0
        idx = p + 1


def find_ftyp_offsets(path: Path, max_scan_bytes: int = 64 * 1024 * 1024, max_hits: int = 6) -> list[int]:
    try:
        with path.open("rb") as f:
            data = f.read(max_scan_bytes)
    except OSError:
        return []

    offsets: list[int] = []
    idx = 0
    while len(offsets) < max_hits:
        p = data.find(b"ftyp", idx)
        if p == -1:
            break
        if p >= 4:
            start = p - 4
            size = int.from_bytes(data[start:p], "big", signed=False)
            if 8 <= size <= 64 * 1024 * 1024:
                offsets.append(start)
        elif p == 4:
            offsets.append(0)
        idx = p + 1

    return sorted(dict.fromkeys(offsets))


def trim_to_ftyp(path: Path, temp_dir: Path) -> Optional[Path]:
    start = find_ftyp_start(path)
    if start is None or start == 0:
        return None

    suffix = path.suffix if path.suffix else ".mp4"
    trimmed = temp_dir / f"{path.stem}.trimmed{suffix}"
    try:
        with path.open("rb") as src, trimmed.open("wb") as dst:
            src.seek(start)
            while True:
                chunk = src.read(4 * 1024 * 1024)
                if not chunk:
                    break
                dst.write(chunk)
    except OSError:
        return None

    return trimmed


def carve_mp4_variants(
    path: Path,
    temp_dir: Path,
    max_scan_bytes: int = 64 * 1024 * 1024,
    max_hits: int = 24,
) -> list[tuple[Path, str]]:
    carved: list[tuple[Path, str]] = []
    for offset in find_ftyp_offsets(path, max_scan_bytes=max_scan_bytes, max_hits=max_hits):
        if offset <= 0:
            continue
        out = temp_dir / f"{path.stem}.carved_{offset}.mp4"
        try:
            with path.open("rb") as src, out.open("wb") as dst:
                src.seek(offset)
                while True:
                    chunk = src.read(4 * 1024 * 1024)
                    if not chunk:
                        break
                    dst.write(chunk)
            if out.stat().st_size > 1024:
                carved.append((out, f"carved{offset}"))
        except OSError:
            continue

    return carved


def attempt_remux(ffmpeg_exe: str, src: Path, dst: Path, mp4_like: bool, video_only: bool = False) -> tuple[bool, str]:
    cmd = [
        ffmpeg_exe,
        "-y",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-err_detect",
        "ignore_err",
        "-fflags",
        "+genpts+discardcorrupt",
        "-i",
        str(src),
    ]
    if video_only:
        cmd.extend(["-map", "0:v:0?", "-c:v", "copy", "-an", "-sn"])
    else:
        cmd.extend(["-map", "0", "-c", "copy"])
    if mp4_like:
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(dst))

    cp = run_cmd(cmd)
    if cp.returncode != 0:
        return False, clean_msg(cp.stderr or cp.stdout or ("video-only remux failed" if video_only else "remux failed"))
    return True, "video-only remux complete" if video_only else "remux complete"


def attempt_reencode(ffmpeg_exe: str, src: Path, dst: Path, use_gpu: bool, video_only: bool = False) -> tuple[bool, str]:
    if use_gpu:
        vcodec = ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23"]
    else:
        vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22"]

    cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "warning", "-err_detect", "ignore_err", "-fflags", "+genpts+discardcorrupt", "-i", str(src), "-map", "0:v:0?", *vcodec]
    if video_only:
        cmd.extend(["-an", "-sn"])
    else:
        cmd.extend(["-map", "0:a:0?", "-map", "0:s?", "-c:a", "aac", "-b:a", "192k", "-c:s", "copy"])
    cmd.extend(["-movflags", "+faststart", str(dst)])

    cp = run_cmd(cmd)
    if cp.returncode != 0:
        return False, clean_msg(cp.stderr or cp.stdout or ("video-only re-encode failed" if video_only else "re-encode failed"))
    return True, "re-encode complete"


def attempt_reencode_video_only(ffmpeg_exe: str, src: Path, dst: Path, use_gpu: bool) -> tuple[bool, str]:
    ok, msg = attempt_reencode(ffmpeg_exe, src, dst, use_gpu, video_only=True)
    if not ok:
        return False, msg
    return True, "video-only re-encode complete"


def attempt_ts_bridge(ffmpeg_exe: str, src: Path, dst: Path, video_only: bool = False) -> tuple[bool, str]:
    with tempfile.TemporaryDirectory(prefix="video_healer_ts_") as tmp:
        tmp_dir = Path(tmp)
        ts_path = tmp_dir / "bridge.ts"

        # First pass: copy whatever decodable packets into TS.
        first = [
            ffmpeg_exe,
            "-y",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-err_detect",
            "ignore_err",
            "-fflags",
            "+genpts+discardcorrupt",
            "-i",
            str(src),
        ]
        if video_only:
            first.extend(["-map", "0:v:0?", "-c:v", "copy", "-an"])
        else:
            first.extend(["-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy"])
        first.extend(["-f", "mpegts", str(ts_path)])
        cp1 = run_cmd(first)
        if cp1.returncode != 0 or not ts_path.exists() or ts_path.stat().st_size < 1024:
            return False, clean_msg(cp1.stderr or cp1.stdout or "ts bridge stage1 failed")

        # Second pass: remux TS back into MP4.
        second = [
            ffmpeg_exe,
            "-y",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-err_detect",
            "ignore_err",
            "-fflags",
            "+genpts+discardcorrupt",
            "-i",
            str(ts_path),
        ]
        if video_only:
            second.extend(["-map", "0:v:0?", "-c:v", "copy", "-an", "-sn"])
        else:
            second.extend(["-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy"])
        second.extend(["-movflags", "+faststart", str(dst)])
        cp2 = run_cmd(second)
        if cp2.returncode != 0:
            return False, clean_msg(cp2.stderr or cp2.stdout or "ts bridge stage2 failed")

    return True, "video-only ts bridge remux complete" if video_only else "ts bridge remux complete"


def find_untrunc_exe(user_path: Optional[str]) -> Optional[Path]:
    if user_path:
        p = Path(user_path)
        if p.exists():
            return p
        return None

    candidates = [
        "untrunc",
        "untrunc.exe",
        "untrunc-w.exe",
        "C:/tools/untrunc/untrunc.exe",
        "C:/tools/mp4repair-1/untrunc-w.exe",
        "C:/TOOLS/mp4repair-1/untrunc-w.exe",
        "V:/untrunc-new/untrunc_x64/untrunc.exe",
        "V:/mp4repair-1/untrunc-w.exe",
    ]

    for candidate in candidates:
        if os.path.sep not in candidate and ("/" not in candidate and "\\" not in candidate):
            resolved = shutil.which(candidate)
            if resolved:
                return Path(resolved)
        p = Path(candidate)
        if p.exists():
            return p

    return None


def attempt_untrunc(
    ffmpeg_exe: str,
    src: Path,
    dst: Path,
    reference: Path,
    untrunc_path: Optional[Path],
) -> tuple[bool, str]:
    exe = find_untrunc_exe(str(untrunc_path) if untrunc_path else None)
    if exe is None:
        return False, "untrunc not found"

    if not reference.exists():
        return False, f"reference not found: {reference}"

    # Use a writable temp workspace. Some installs live under protected paths.
    tool_exe = exe.resolve()
    work_dir = Path(tempfile.mkdtemp(prefix="untrunc_work_"))
    temp_ref = work_dir / "_temp_reference.mp4"
    temp_broken = work_dir / "_temp_broken.mp4"
    fixed = work_dir / "_temp_broken_fixed.mp4"
    fixed_dyn = work_dir / "_temp_broken_fixed-dyn.mp4"

    try:
        shutil.copy2(reference, temp_ref)
        shutil.copy2(src, temp_broken)
        cmd = [str(tool_exe), "-sm", "-dyn", temp_ref.name, temp_broken.name]
        cp = run_cmd(cmd, timeout=600, cwd=work_dir)

        picked: Optional[Path] = None
        if fixed.exists() and fixed.stat().st_size > 1000:
            picked = fixed
        elif fixed_dyn.exists() and fixed_dyn.stat().st_size > 1000:
            picked = fixed_dyn

        if picked is None:
            stderr = clean_msg(cp.stderr or cp.stdout or "untrunc failed")
            return False, f"untrunc failed (code {cp.returncode}): {stderr}"

        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists():
            dst.unlink(missing_ok=True)
        shutil.move(str(picked), str(dst))

        valid, note = ffprobe_playable(dst)
        if not valid:
            return False, f"untrunc output not playable: {note}"
        return True, "untrunc recovery complete"
    except subprocess.TimeoutExpired:
        return False, "untrunc timed out"
    except Exception as exc:
        return False, clean_msg(str(exc))
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def is_video_candidate(path: Path, include_unknown: bool) -> bool:
    ext = path.suffix.lower()
    if ext in VIDEO_EXTENSIONS:
        return True
    if include_unknown:
        if sniff_container(path):
            return True
        # Some recovered MP4/MOV files have junk bytes before ftyp.
        if find_ftyp_start(path) is not None:
            return True
    return False


def collect_files(input_path: Path, recursive: bool, include_unknown: bool, min_size_kb: int) -> list[Path]:
    min_size = max(1, min_size_kb) * 1024

    if input_path.is_file():
        if input_path.stat().st_size < min_size:
            return []
        return [input_path] if is_video_candidate(input_path, include_unknown) else []

    pattern = "**/*" if recursive else "*"
    files: list[Path] = []
    for p in input_path.glob(pattern):
        if not p.is_file():
            continue
        if p.stat().st_size < min_size:
            continue
        if is_video_candidate(p, include_unknown):
            files.append(p)
    return sorted(files)


def make_output_path(src: Path, input_root: Path, output_root: Path, fallback_ext: str) -> Path:
    try:
        rel = src.relative_to(input_root)
    except ValueError:
        rel = Path(src.name)

    base_no_ext = rel.with_suffix("")
    out_ext = src.suffix.lower() if src.suffix.lower() in VIDEO_EXTENSIONS else fallback_ext
    return output_root / base_no_ext.parent / f"{base_no_ext.name}.healed{out_ext}"


def can_decode_sample(ffmpeg_exe: str, path: Path, seconds: int = 3) -> bool:
    cmd = [
        ffmpeg_exe,
        "-v",
        "error",
        "-xerror",
        "-t",
        str(seconds),
        "-i",
        str(path),
        "-map",
        "0:v:0?",
        "-map",
        "0:a:0?",
        "-f",
        "null",
        "-",
    ]
    cp = run_cmd(cmd)
    return cp.returncode == 0


def collect_reference_files(ffmpeg_exe: str, reference_file: Optional[Path], reference_dir: Optional[Path]) -> list[Path]:
    refs: list[Path] = []

    if reference_file:
        refs.append(reference_file)

    if reference_dir:
        for p in sorted(reference_dir.glob("*")):
            if p.is_file() and p.suffix.lower() in UNTRUNC_REFERENCE_EXTENSIONS:
                refs.append(p)

    # De-duplicate while preserving order.
    unique_refs = list(dict.fromkeys(refs))

    playable_refs: list[Path] = []
    for ref in unique_refs:
        playable, _ = ffprobe_playable(ref)
        if playable and can_decode_sample(ffmpeg_exe, ref):
            playable_refs.append(ref)

    return playable_refs


def process_file(
    src: Path,
    input_root: Path,
    output_root: Path,
    ffmpeg_exe: str,
    overwrite: bool,
    force: bool,
    try_trim: bool,
    carve_mp4: bool,
    carve_scan_bytes: int,
    carve_max_hits: int,
    allow_reencode: bool,
    use_gpu: bool,
    reference_files: list[Path],
    untrunc_exe: Optional[Path],
) -> FileResult:
    start = time.time()
    source_size = src.stat().st_size
    source_duration = ffprobe_duration_sec(src)

    playable, playable_note = ffprobe_playable(src)
    if playable and not force:
        return FileResult(
            input_path=src,
            status="skipped",
            method="none",
            output_path=None,
            note=f"already playable ({playable_note})",
            source_size=source_size,
            output_size=0,
            elapsed_sec=time.time() - start,
        )

    sniffed = sniff_container(src)
    if sniffed is None and find_ftyp_start(src) is not None:
        sniffed = ".mp4"

    src_ext = src.suffix.lower()
    if sniffed:
        out_ext = sniffed
    elif src_ext in VIDEO_EXTENSIONS:
        out_ext = src_ext
    else:
        out_ext = ".mp4"
    out_path = make_output_path(src, input_root, output_root, out_ext)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    if out_path.exists() and not overwrite:
        return FileResult(
            input_path=src,
            status="skipped",
            method="none",
            output_path=out_path,
            note="output exists (use --overwrite)",
            source_size=source_size,
            output_size=out_path.stat().st_size,
            elapsed_sec=time.time() - start,
        )

    methods: list[tuple[str, Callable[..., tuple[bool, str]]]] = [
        ("remux", lambda variant, out, mp4_like: attempt_remux(ffmpeg_exe, variant, out, mp4_like)),
    ]
    methods.append(
        (
            "tsbridge",
            lambda variant, out, mp4_like: attempt_ts_bridge(ffmpeg_exe, variant, out) if mp4_like else (False, "not mp4-like"),
        )
    )
    methods.append(
        (
            "remux_video_only",
            lambda variant, out, mp4_like: attempt_remux(ffmpeg_exe, variant, out, mp4_like=mp4_like, video_only=True),
        )
    )
    methods.append(
        (
            "tsbridge_video_only",
            lambda variant, out, mp4_like: attempt_ts_bridge(ffmpeg_exe, variant, out, video_only=True)
            if mp4_like
            else (False, "not mp4-like"),
        )
    )
    if allow_reencode:
        methods.append(("reencode", lambda variant, out, _mp4_like: attempt_reencode(ffmpeg_exe, variant, out, use_gpu)))
        methods.append(
            ("reencode_video_only", lambda variant, out, _mp4_like: attempt_reencode_video_only(ffmpeg_exe, variant, out, use_gpu))
        )

    with tempfile.TemporaryDirectory(prefix="video_healer_") as tmp:
        tmp_dir = Path(tmp)
        best_result: Optional[FileResult] = None
        best_saved: Optional[Path] = None
        best_score: tuple[float, int] = (-1.0, -1)

        variants: list[tuple[Path, str]] = [(src, "original")]
        if try_trim:
            trimmed = trim_to_ftyp(src, tmp_dir)
            if trimmed:
                variants.insert(0, (trimmed, "trimmed"))
        if carve_mp4:
            variants.extend(
                carve_mp4_variants(
                    src,
                    tmp_dir,
                    max_scan_bytes=carve_scan_bytes,
                    max_hits=carve_max_hits,
                )
            )

        # De-duplicate while preserving order.
        seen_variant_paths: set[Path] = set()
        unique_variants: list[tuple[Path, str]] = []
        for variant_path, variant_name in variants:
            if variant_path in seen_variant_paths:
                continue
            seen_variant_paths.add(variant_path)
            unique_variants.append((variant_path, variant_name))

        for variant, variant_name in unique_variants:
            mp4_like = (sniff_container(variant) or variant.suffix.lower()) in {".mp4", ".mov", ".m4v", ".3gp", ".3g2"}

            for method_name, method_fn in methods:
                if out_path.exists():
                    out_path.unlink(missing_ok=True)

                ok, _ = method_fn(variant, out_path, mp4_like)
                if not ok:
                    continue

                valid, valid_note = ffprobe_playable(out_path)
                if not valid:
                    continue

                output_size = out_path.stat().st_size if out_path.exists() else 0
                output_duration = ffprobe_duration_sec(out_path)
                score = (output_duration or 0.0, output_size)

                candidate = FileResult(
                    input_path=src,
                    status="healed",
                    method=f"{method_name}:{variant_name}",
                    output_path=out_path,
                    note=f"{valid_note}; duration={output_duration:.2f}s" if output_duration else valid_note,
                    source_size=source_size,
                    output_size=output_size,
                    elapsed_sec=time.time() - start,
                )

                if score > best_score:
                    saved = tmp_dir / f"_best_{src.stem}{out_path.suffix}"
                    try:
                        shutil.copy2(out_path, saved)
                        best_saved = saved
                        best_result = candidate
                        best_score = score
                    except OSError:
                        pass

                if not is_weak_candidate(source_size, source_duration, output_size, output_duration):
                    return candidate

        # Reference-based fallback is only meaningful for MP4/MOV-like files.
        if reference_files and ((sniffed in {".mp4", ".mov"}) or src.suffix.lower() in {".mp4", ".mov", ".m4v", ".part"}):
            for ref in reference_files:
                if out_path.exists():
                    out_path.unlink(missing_ok=True)
                ok, msg = attempt_untrunc(ffmpeg_exe, src, out_path, ref, untrunc_exe)
                if ok:
                    output_size = out_path.stat().st_size if out_path.exists() else 0
                    output_duration = ffprobe_duration_sec(out_path)
                    score = (output_duration or 0.0, output_size)
                    candidate = FileResult(
                        input_path=src,
                        status="healed",
                        method=f"untrunc:reference:{ref.name}",
                        output_path=out_path,
                        note=f"{msg}; duration={output_duration:.2f}s" if output_duration else msg,
                        source_size=source_size,
                        output_size=output_size,
                        elapsed_sec=time.time() - start,
                    )
                    if score > best_score:
                        saved = tmp_dir / f"_best_{src.stem}{out_path.suffix}"
                        try:
                            shutil.copy2(out_path, saved)
                            best_saved = saved
                            best_result = candidate
                            best_score = score
                        except OSError:
                            pass
                    if not is_weak_candidate(source_size, source_duration, output_size, output_duration):
                        return candidate

        if best_result and best_saved and best_saved.exists():
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if out_path.exists():
                out_path.unlink(missing_ok=True)
            shutil.move(str(best_saved), str(out_path))
            best_result.output_path = out_path
            best_result.output_size = out_path.stat().st_size if out_path.exists() else best_result.output_size
            weak = is_weak_candidate(source_size, source_duration, best_result.output_size, ffprobe_duration_sec(out_path))
            if weak:
                best_result.status = "partial"
                best_result.note = f"{best_result.note}; weak/short recovery, best candidate after full fallback sweep"
            else:
                best_result.note = f"{best_result.note}; best candidate after full fallback sweep"
            return best_result

    return FileResult(
        input_path=src,
        status="failed",
        method="none",
        output_path=None,
        note=playable_note if playable else "all repair strategies failed",
        source_size=source_size,
        output_size=0,
        elapsed_sec=time.time() - start,
    )


def write_report(rows: Iterable[FileResult], report_path: Path) -> None:
    report_path.parent.mkdir(parents=True, exist_ok=True)
    with report_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "input_path",
                "status",
                "method",
                "output_path",
                "note",
                "source_size",
                "output_size",
                "elapsed_sec",
            ]
        )
        for row in rows:
            writer.writerow(
                [
                    str(row.input_path),
                    row.status,
                    row.method,
                    str(row.output_path) if row.output_path else "",
                    row.note,
                    row.source_size,
                    row.output_size,
                    f"{row.elapsed_sec:.2f}",
                ]
            )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Batch repair recovered video files with ffmpeg.")
    parser.add_argument("--input", required=True, help="Input file or directory")
    parser.add_argument("--output", default="./healed_output", help="Output directory")
    parser.add_argument("--recursive", action="store_true", help="Scan directories recursively")
    parser.add_argument(
        "--include-unknown",
        action="store_true",
        help="Also inspect files with unknown extensions by header signature",
    )
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing healed files")
    parser.add_argument("--force", action="store_true", help="Process files even if ffprobe says playable")
    parser.add_argument("--no-trim", action="store_true", help="Disable pre-trim before MP4/MOV ftyp")
    parser.add_argument(
        "--carve-mp4",
        action="store_true",
        help="Try MP4 signature carving by scanning for multiple embedded ftyp headers",
    )
    parser.add_argument("--carve-scan-mb", type=int, default=64, help="MB to scan for embedded MP4 signatures when --carve-mp4 is used")
    parser.add_argument("--carve-max-hits", type=int, default=24, help="Maximum embedded MP4 signature offsets to carve per file")
    parser.add_argument("--no-reencode", action="store_true", help="Disable re-encode fallback")
    parser.add_argument("--use-gpu", action="store_true", help="Use NVENC (`h264_nvenc`) for re-encode fallback")
    parser.add_argument("--reference", help="Working reference MP4/MOV from same device/source (enables untrunc fallback)")
    parser.add_argument("--reference-dir", help="Directory of playable MP4/MOV references to try with untrunc")
    parser.add_argument("--untrunc", help="Path to untrunc executable (optional)")
    parser.add_argument("--min-size-kb", type=int, default=128, help="Skip files smaller than this size (KB)")
    parser.add_argument("--report", default="./healed_output/report.csv", help="CSV report path")
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    ffmpeg_exe = resolve_ffmpeg_exe()
    if not has_binary("ffprobe"):
        print("Error: ffprobe is required and must be on PATH.", file=sys.stderr)
        return 2

    # ffmpeg may come from imageio_ffmpeg and not from PATH.
    ffmpeg_exists = Path(ffmpeg_exe).exists() if os.path.sep in ffmpeg_exe else has_binary(ffmpeg_exe)
    if not ffmpeg_exists:
        print("Error: ffmpeg is required. Install ffmpeg or `pip install imageio-ffmpeg`.", file=sys.stderr)
        return 2

    input_path = Path(args.input).expanduser()
    output_root = Path(args.output).expanduser()
    report_path = Path(args.report).expanduser()
    reference_file = Path(args.reference).expanduser() if args.reference else None
    reference_dir = Path(args.reference_dir).expanduser() if args.reference_dir else None
    untrunc_exe = Path(args.untrunc).expanduser() if args.untrunc else None

    if not input_path.exists():
        print(f"Error: input path not found: {input_path}", file=sys.stderr)
        return 2

    if reference_file and not reference_file.exists():
        print(f"Error: reference path not found: {reference_file}", file=sys.stderr)
        return 2

    if reference_dir and not reference_dir.exists():
        print(f"Error: reference directory not found: {reference_dir}", file=sys.stderr)
        return 2

    if reference_dir and not reference_dir.is_dir():
        print(f"Error: reference directory is not a directory: {reference_dir}", file=sys.stderr)
        return 2

    reference_files = collect_reference_files(ffmpeg_exe, reference_file, reference_dir)
    if (reference_file or reference_dir) and not reference_files:
        print("Warning: no playable reference files found; untrunc fallback will be skipped.")

    files = collect_files(
        input_path=input_path,
        recursive=args.recursive,
        include_unknown=args.include_unknown,
        min_size_kb=args.min_size_kb,
    )

    if not files:
        print("No candidate video files found.")
        return 0

    print(f"Using ffmpeg: {ffmpeg_exe}")
    print(f"Found {len(files)} candidate file(s).")
    if reference_files:
        print(f"Using {len(reference_files)} playable reference file(s) for untrunc fallback.")
    results: list[FileResult] = []

    # Use the input directory as root for relative output paths.
    input_root = input_path if input_path.is_dir() else input_path.parent

    for idx, src in enumerate(files, start=1):
        print(f"[{idx}/{len(files)}] Processing: {src}")
        result = process_file(
            src=src,
            input_root=input_root,
            output_root=output_root,
            ffmpeg_exe=ffmpeg_exe,
            overwrite=args.overwrite,
            force=args.force,
            try_trim=not args.no_trim,
            carve_mp4=args.carve_mp4,
            carve_scan_bytes=max(1, args.carve_scan_mb) * 1024 * 1024,
            carve_max_hits=max(1, args.carve_max_hits),
            allow_reencode=not args.no_reencode,
            use_gpu=args.use_gpu,
            reference_files=reference_files,
            untrunc_exe=untrunc_exe,
        )
        results.append(result)
        summary = f"{result.status} via {result.method}"
        if result.output_path:
            summary += f" -> {result.output_path}"
        if result.note:
            summary += f" ({result.note})"
        print(f"    {summary}")

    healed = sum(1 for r in results if r.status == "healed")
    partial = sum(1 for r in results if r.status == "partial")
    failed = sum(1 for r in results if r.status == "failed")
    skipped = sum(1 for r in results if r.status == "skipped")

    write_report(results, report_path)

    print("\nRun complete")
    print(f"  Healed : {healed}")
    print(f"  Partial: {partial}")
    print(f"  Failed : {failed}")
    print(f"  Skipped: {skipped}")
    print(f"  Report : {report_path}")

    # Return non-zero if nothing was healed/partially recovered and there were failures.
    if healed == 0 and partial == 0 and failed > 0 and skipped == 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
