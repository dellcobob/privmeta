"""Universal AI upscale script using spandrel.

Supports any model architecture (SwinIR, HAT, RGT, ESRGAN, SPAN, etc.)
via automatic detection. Drop in any .pth or .safetensors file.

Usage:
    python upscale.py --input <file_or_dir> --output <dir> --model <path>
                      [--tile 512] [--gpu 0] [--format png]
"""

import argparse
import os
import sys
import time

import cv2
import numpy as np
import torch
from spandrel import ImageModelDescriptor, ModelLoader


def tile_process(model, img_tensor, tile_size, tile_pad=32):
    """Process image in tiles to avoid OOM on large images."""
    _, _, h, w = img_tensor.shape
    output_h = h * model.scale
    output_w = w * model.scale
    output = torch.zeros((1, 3, output_h, output_w), device=img_tensor.device)

    for y in range(0, h, tile_size):
        for x in range(0, w, tile_size):
            y_end = min(y + tile_size, h)
            x_end = min(x + tile_size, w)
            y_start = max(y - tile_pad, 0)
            x_start = max(x - tile_pad, 0)

            tile = img_tensor[:, :, y_start:y_end + tile_pad, x_start:x_end + tile_pad]
            tile = img_tensor[:, :, y_start:min(y_end + tile_pad, h), x_start:min(x_end + tile_pad, w)]

            with torch.no_grad():
                tile_out = model(tile)

            # Calculate output coordinates
            out_y = y * model.scale
            out_x = x * model.scale
            out_y_end = y_end * model.scale
            out_x_end = x_end * model.scale

            # Calculate crop offsets for padding
            crop_y = (y - y_start) * model.scale
            crop_x = (x - x_start) * model.scale
            crop_h = (y_end - y) * model.scale
            crop_w = (x_end - x) * model.scale

            output[:, :, out_y:out_y_end, out_x:out_x_end] = tile_out[
                :, :, crop_y:crop_y + crop_h, crop_x:crop_x + crop_w
            ]

    return output


def upscale_image(model, img_path, output_path, tile_size, device):
    """Upscale a single image."""
    img = cv2.imread(img_path, cv2.IMREAD_COLOR)
    if img is None:
        print(f"  ERROR: Could not read {img_path}", flush=True)
        return False

    # BGR to RGB, normalize to 0-1, to tensor NCHW
    img_rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img_float = img_rgb.astype(np.float32) / 255.0
    img_tensor = torch.from_numpy(img_float).permute(2, 0, 1).unsqueeze(0).to(device)

    # Run inference
    with torch.no_grad():
        if tile_size > 0:
            output = tile_process(model, img_tensor, tile_size)
        else:
            output = model(img_tensor)

    # Tensor to numpy, RGB to BGR, denormalize
    output_np = output.squeeze(0).permute(1, 2, 0).cpu().numpy()
    output_np = np.clip(output_np * 255.0, 0, 255).astype(np.uint8)
    output_bgr = cv2.cvtColor(output_np, cv2.COLOR_RGB2BGR)

    cv2.imwrite(output_path, output_bgr)
    return True


def main():
    parser = argparse.ArgumentParser(description="Universal AI upscaler via spandrel")
    parser.add_argument("--input", required=True, help="Input image file or directory")
    parser.add_argument("--output", required=True, help="Output directory")
    parser.add_argument("--model", required=True, help="Path to model file (.pth, .safetensors)")
    parser.add_argument("--tile", type=int, default=512, help="Tile size (0=no tiling)")
    parser.add_argument("--gpu", default="0", help="GPU ID or 'cpu'")
    parser.add_argument("--format", default="png", help="Output format (png, jpg, webp)")
    args = parser.parse_args()

    # Set device
    if args.gpu == "cpu":
        device = torch.device("cpu")
    else:
        device = torch.device(f"cuda:{args.gpu}")

    # Load model
    print(f"Loading model: {os.path.basename(args.model)}", flush=True)
    model = ModelLoader().load_from_file(args.model)
    assert isinstance(model, ImageModelDescriptor), "Model is not an image model"
    print(f"  Architecture: {model.architecture.name}", flush=True)
    print(f"  Scale: {model.scale}x", flush=True)
    model = model.to(device).eval()

    # Gather input files
    os.makedirs(args.output, exist_ok=True)
    exts = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".tif"}

    if os.path.isfile(args.input):
        files = [args.input]
    else:
        files = sorted([
            os.path.join(args.input, f)
            for f in os.listdir(args.input)
            if os.path.splitext(f)[1].lower() in exts
        ])

    if not files:
        print("ERROR: No image files found.", flush=True)
        sys.exit(1)

    print(f"Processing {len(files)} image(s)...", flush=True)
    t0 = time.time()

    for i, fpath in enumerate(files):
        basename = os.path.splitext(os.path.basename(fpath))[0]
        out_path = os.path.join(args.output, f"{basename}.{args.format}")
        ok = upscale_image(model, fpath, out_path, args.tile, device)
        pct = (i + 1) / len(files) * 100
        status = "OK" if ok else "FAIL"
        print(f"  [{i+1}/{len(files)}] {pct:.1f}% {status} {os.path.basename(fpath)}", flush=True)

    elapsed = time.time() - t0
    print(f"Done. {len(files)} images in {elapsed:.1f}s", flush=True)


if __name__ == "__main__":
    main()
