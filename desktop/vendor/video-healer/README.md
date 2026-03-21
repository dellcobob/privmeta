# VideoHealer

Batch repair tool for recovered/corrupted videos, focused on files from recovery tools.

Supports common formats including `mp4`, `mov`, `mkv`, `avi`, `wmv`, `ts`, and more.

## What it does

- Detects likely video containers (even if extension is wrong/missing)
- Tries lossless remux first (`ffmpeg -c copy`)
- Falls back to re-encode if needed
- Optionally trims junk bytes before an MP4/MOV `ftyp` header
- Optional reference-based recovery using `untrunc`
- Writes a CSV report per run

## Requirements

- Python 3.10+
- `ffprobe` on PATH
- `ffmpeg` on PATH, or `pip install imageio-ffmpeg`
- Optional: `untrunc` for severe missing-`moov` files

## Quick Start (your folder)

From this repo (`V:\GitHub\VideoHealer`):

```bash
python3 video_healer.py \
  --input "/mnt/c/temp/New folder/Root/Windows/Temp/new new" \
  --output "/mnt/c/temp/New folder/healed_output" \
  --report "/mnt/c/temp/New folder/healed_output/report.csv" \
  --recursive \
  --include-unknown \
  --overwrite
```

On Windows PowerShell (native paths):

```powershell
python .\video_healer.py `
  --input "C:\temp\New folder\Root\Windows\Temp\new new" `
  --output "C:\temp\New folder\healed_output" `
  --report "C:\temp\New folder\healed_output\report.csv" `
  --recursive `
  --include-unknown `
  --carve-mp4 `
  --overwrite
```

## PowerShell Step By Step (Windows)

1. Open PowerShell and go to the repo:

```powershell
cd "V:\GitHub\VideoHealer"
```

2. Confirm Python is available:

```powershell
python --version
```

3. Confirm FFprobe is available:

```powershell
ffprobe -version
```

4. Run the repair job:

```powershell
python .\video_healer.py `
  --input "C:\temp\New folder\Root\Windows\Temp\new new" `
  --output "C:\temp\New folder\healed_output" `
  --report "C:\temp\New folder\healed_output\report.csv" `
  --recursive `
  --include-unknown `
  --carve-mp4 \
  --overwrite
```

5. Open healed files:

```powershell
explorer "C:\temp\New folder\healed_output"
```

6. Open the CSV report:

```powershell
notepad "C:\temp\New folder\healed_output\report.csv"
```

7. If some files still fail, rerun with a good reference clip from the same device/source:

```powershell
python .\video_healer.py `
  --input "C:\temp\New folder\Root\Windows\Temp\new new" `
  --output "C:\temp\New folder\healed_output" `
  --recursive `
  --include-unknown `
  --overwrite `
  --reference "C:\path\to\good_reference.mp4"
```

Or provide a folder of references:

```powershell
python .\video_healer.py `
  --input "C:\temp\New folder\Root\Windows\Temp\new new" `
  --output "C:\temp\New folder\healed_output" `
  --recursive `
  --include-unknown `
  --overwrite `
  --reference-dir "C:\temp\New folder\VideoHealer\references_for_review\original_playable"
```

## Step By Step

1. Open a terminal in `V:\GitHub\VideoHealer`.
2. Confirm tools are available:

```bash
python3 --version
ffprobe -version
```

3. Run the repair job:

```bash
python3 video_healer.py \
  --input "/mnt/c/temp/New folder/Root/Windows/Temp/new new" \
  --output "/mnt/c/temp/New folder/healed_output" \
  --report "/mnt/c/temp/New folder/healed_output/report.csv" \
  --recursive \
  --include-unknown \
  --overwrite
```

4. Open the output folder:
   `C:\temp\New folder\healed_output`
5. Open the report:
   `C:\temp\New folder\healed_output\report.csv`
6. If some files still fail, rerun with a good reference clip from the same device/source:

```bash
python3 video_healer.py \
  --input "/mnt/c/temp/New folder/Root/Windows/Temp/new new" \
  --output "/mnt/c/temp/New folder/healed_output" \
  --recursive \
  --include-unknown \
  --overwrite \
  --reference "/mnt/c/path/to/good_reference.mp4"
```

Or provide a folder of references:

```bash
python3 video_healer.py \
  --input "/mnt/c/temp/New folder/Root/Windows/Temp/new new" \
  --output "/mnt/c/temp/New folder/healed_output" \
  --recursive \
  --include-unknown \
  --overwrite \
  --reference-dir "/mnt/c/temp/New folder/VideoHealer/references_for_review/original_playable"
```

## When files still fail

Use a known-good reference from the same camera/phone/source:

```bash
python3 video_healer.py \
  --input "/mnt/c/temp/New folder/Root/Windows/Temp/new new" \
  --output "/mnt/c/temp/New folder/healed_output" \
  --recursive \
  --include-unknown \
  --overwrite \
  --reference "/mnt/c/path/to/good_reference.mp4"
```

If `untrunc` is not on PATH:

```bash
python3 video_healer.py ... --reference "/mnt/c/path/to/good_reference.mp4" --untrunc "/mnt/c/tools/untrunc/untrunc.exe"
```

With a reference directory:

```bash
python3 video_healer.py ... --reference-dir "/mnt/c/path/to/references" --untrunc "/mnt/c/tools/untrunc/untrunc.exe"
```

For stubborn files that may contain embedded/shifted MP4 payloads (WinRAR-style carving idea), enable:

```bash
python3 video_healer.py ... --include-unknown --carve-mp4
```

## Notes

- Not all recovered files are salvageable. Some contain payload bytes but no decodable frame/index metadata.
- `report.csv` is the first place to check per-file outcomes.
- `--reference-dir` automatically filters to references that are probeable and decodable.
- `--carve-mp4` scans for multiple embedded `ftyp` headers and tries carved variants.
- This tool was built by combining practical repair strategies with recovery patterns similar to those used in `PMV-Maker/repair_videos.py`.
