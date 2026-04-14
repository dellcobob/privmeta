"""RealBasicVSR temporal video super-resolution — standalone inference.

Self-contained: no basicsr/mmagic dependency required. The model architecture
(SpyNet + BasicVSR + image cleaning module) is embedded directly.

Usage:
    python realbasicvsr_inference.py --input <frames_dir> --output <output_dir>
                                     --model <checkpoint.pth>
                                     [--window 30] [--overlap 5] [--gpu 0]
"""

import argparse
import glob
import os
import sys
import time

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.nn.utils import spectral_norm


# ── Residual block ─────────────────────────────────────────────────

class ResidualBlockNoBN(nn.Module):
    def __init__(self, num_feat=64):
        super().__init__()
        self.conv1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.conv2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.lrelu = nn.LeakyReLU(negative_slope=0.1, inplace=True)

    def forward(self, x):
        identity = x
        out = self.lrelu(self.conv1(x))
        out = self.conv2(out)
        return identity + out


# ── SpyNet (optical flow estimation) ───────────────────────────────

class SpyNetBasicModule(nn.Module):
    def __init__(self):
        super().__init__()
        self.basic_module = nn.Sequential(
            nn.Conv2d(8, 32, 7, 1, 3), nn.ReLU(inplace=True),
            nn.Conv2d(32, 64, 7, 1, 3), nn.ReLU(inplace=True),
            nn.Conv2d(64, 32, 7, 1, 3), nn.ReLU(inplace=True),
            nn.Conv2d(32, 16, 7, 1, 3), nn.ReLU(inplace=True),
            nn.Conv2d(16, 2, 7, 1, 3),
        )

    def forward(self, tensor_input):
        return self.basic_module(tensor_input)


class SpyNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.basic_module = nn.ModuleList([SpyNetBasicModule() for _ in range(6)])
        self.register_buffer("mean", torch.Tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.Tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def preprocess(self, tensor_input):
        return (tensor_input - self.mean) / self.std

    def process(self, ref, supp):
        flow = []
        ref_ = [self.preprocess(ref)]
        supp_ = [self.preprocess(supp)]
        for level in range(5):
            ref_.insert(0, F.avg_pool2d(ref_[0], kernel_size=2, stride=2))
            supp_.insert(0, F.avg_pool2d(supp_[0], kernel_size=2, stride=2))

        flow_up = ref_[0].new_zeros(ref_[0].shape[0], 2, ref_[0].shape[2] // 2, ref_[0].shape[3] // 2)

        for level in range(len(ref_)):
            if level == 0:
                flow_up = ref_[0].new_zeros(ref_[0].shape[0], 2, ref_[0].shape[2], ref_[0].shape[3])
            else:
                # Use explicit size (not scale_factor) so flow matches the pyramid level exactly.
                # Non-power-of-2 inputs (e.g. 902px) lose pixels in avg_pool2d (floor), meaning
                # scale_factor=2 would produce 224 instead of 225 → tensor size mismatch in flow_warp.
                flow_up = F.interpolate(
                    flow_up * 2.0,
                    size=(ref_[level].shape[2], ref_[level].shape[3]),
                    mode="bilinear",
                    align_corners=True,
                )

            flow_up = flow_up + self.basic_module[level](
                torch.cat([ref_[level], flow_warp(supp_[level], flow_up.permute(0, 2, 3, 1)), flow_up], 1)
            )
        return flow_up

    def forward(self, ref, supp):
        return self.process(ref, supp)


def flow_warp(x, flow, padding_mode="zeros"):
    n, _, h, w = x.size()
    grid_y, grid_x = torch.meshgrid(torch.arange(0, h, dtype=x.dtype, device=x.device),
                                     torch.arange(0, w, dtype=x.dtype, device=x.device), indexing="ij")
    grid = torch.stack((grid_x, grid_y), 2).unsqueeze(0).expand(n, -1, -1, -1) + flow
    grid[:, :, :, 0] = 2.0 * grid[:, :, :, 0] / max(w - 1, 1) - 1.0
    grid[:, :, :, 1] = 2.0 * grid[:, :, :, 1] / max(h - 1, 1) - 1.0
    return F.grid_sample(x, grid, padding_mode=padding_mode, align_corners=True)


# ── BasicVSR backbone ─────────────────────────────────────────────

class BasicVSR(nn.Module):
    def __init__(self, num_feat=64, num_block=30):
        super().__init__()
        self.num_feat = num_feat
        self.spynet = SpyNet()

        # Propagation branches
        self.backward_trunk = nn.Sequential(*[ResidualBlockNoBN(num_feat) for _ in range(num_block)])
        self.forward_trunk = nn.Sequential(*[ResidualBlockNoBN(num_feat) for _ in range(num_block)])

        # Reconstruction
        self.conv_first = nn.Conv2d(3, num_feat, 3, 1, 1)
        self.fusion = nn.Conv2d(num_feat * 2, num_feat, 1, 1, 0)
        self.upconv1 = nn.Conv2d(num_feat, num_feat * 4, 3, 1, 1)
        self.upconv2 = nn.Conv2d(num_feat, num_feat * 4, 3, 1, 1)
        self.conv_hr = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.conv_last = nn.Conv2d(num_feat, 3, 3, 1, 1)
        self.pixel_shuffle = nn.PixelShuffle(2)
        self.lrelu = nn.LeakyReLU(negative_slope=0.1, inplace=True)

        # Propagation feature extractors
        self.backward_resblocks = nn.Conv2d(num_feat + 3, num_feat, 3, 1, 1)
        self.forward_resblocks = nn.Conv2d(num_feat + 3, num_feat, 3, 1, 1)

    def get_flow(self, x):
        b, n, c, h, w = x.size()
        x_1 = x[:, :-1, :, :, :].reshape(-1, c, h, w)
        x_2 = x[:, 1:, :, :, :].reshape(-1, c, h, w)
        flows_backward = self.spynet(x_1, x_2).view(b, n - 1, 2, h, w)
        flows_forward = self.spynet(x_2, x_1).view(b, n - 1, 2, h, w)
        return flows_forward, flows_backward

    def forward(self, x):
        flows_forward, flows_backward = self.get_flow(x)
        b, n, _, h, w = x.size()

        # Backward propagation
        feat_prop = x.new_zeros(b, self.num_feat, h, w)
        backward_feats = []
        for i in range(n - 1, -1, -1):
            x_i = x[:, i, :, :, :]
            if i < n - 1:
                flow = flows_backward[:, i, :, :, :]
                feat_prop = flow_warp(feat_prop, flow.permute(0, 2, 3, 1))
            feat_prop = self.lrelu(self.backward_resblocks(torch.cat([x_i, feat_prop], dim=1)))
            feat_prop = self.backward_trunk(feat_prop) + feat_prop
            backward_feats.insert(0, feat_prop)

        # Forward propagation
        feat_prop = x.new_zeros(b, self.num_feat, h, w)
        outputs = []
        for i in range(n):
            x_i = x[:, i, :, :, :]
            if i > 0:
                flow = flows_forward[:, i - 1, :, :, :]
                feat_prop = flow_warp(feat_prop, flow.permute(0, 2, 3, 1))
            feat_prop = self.lrelu(self.forward_resblocks(torch.cat([x_i, feat_prop], dim=1)))
            feat_prop = self.forward_trunk(feat_prop) + feat_prop

            # Fusion
            out = self.lrelu(self.fusion(torch.cat([backward_feats[i], feat_prop], dim=1)))
            out = self.lrelu(self.pixel_shuffle(self.upconv1(out)))
            out = self.lrelu(self.pixel_shuffle(self.upconv2(out)))
            out = self.lrelu(self.conv_hr(out))
            out = self.conv_last(out)
            base = F.interpolate(x_i, scale_factor=4, mode="bilinear", align_corners=False)
            out += base
            outputs.append(out)

        return torch.stack(outputs, dim=1)


# ── RealBasicVSR (cleaning module + BasicVSR) ─────────────────────

class RealBasicVSR(nn.Module):
    def __init__(self, num_feat=64, num_block=30, num_cleaning_blocks=20):
        super().__init__()
        self.image_cleaning = nn.Sequential(
            nn.Conv2d(3, num_feat, 3, 1, 1),
            nn.LeakyReLU(negative_slope=0.1, inplace=True),
            nn.Sequential(*[ResidualBlockNoBN(num_feat) for _ in range(num_cleaning_blocks)]),
            nn.Conv2d(num_feat, 3, 3, 1, 1),
        )
        self.basicvsr = BasicVSR(num_feat=num_feat, num_block=num_block)

    def forward(self, x):
        b, n, c, h, w = x.size()
        # Clean each frame
        x_clean = self.image_cleaning(x.view(-1, c, h, w))
        x_clean = x_clean.view(b, n, c, h, w) + x  # Residual
        # Run temporal SR
        return self.basicvsr(x_clean)


# ── Inference logic ────────────────────────────────────────────────

def load_model(checkpoint_path, device):
    print(f"Loading model: {os.path.basename(checkpoint_path)}", flush=True)
    ckpt = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
    state_dict = ckpt.get("state_dict", ckpt)

    # Strip 'generator.' prefix
    cleaned = {}
    for k, v in state_dict.items():
        if k.startswith("generator."):
            cleaned[k[len("generator."):]] = v
        elif not k.startswith(("discriminator", "perceptual", "step_counter", "generator_ema")):
            cleaned[k] = v

    model = RealBasicVSR(num_feat=64, num_block=30, num_cleaning_blocks=20)
    model.load_state_dict(cleaned, strict=False)
    model = model.to(device).eval()
    print(f"  Loaded ({len(cleaned)} params)", flush=True)
    return model


def main():
    parser = argparse.ArgumentParser(description="RealBasicVSR temporal video SR")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--window", type=int, default=15)
    parser.add_argument("--overlap", type=int, default=3)
    parser.add_argument("--gpu", default="0")
    args = parser.parse_args()

    device = torch.device("cpu" if args.gpu == "cpu" else f"cuda:{args.gpu}")
    model = load_model(args.model, device)

    os.makedirs(args.output, exist_ok=True)
    frame_paths = sorted(glob.glob(os.path.join(args.input, "*.png")))
    if not frame_paths:
        frame_paths = sorted(glob.glob(os.path.join(args.input, "*.jpg")))
    if not frame_paths:
        print("ERROR: No frames found.", flush=True)
        sys.exit(1)

    total = len(frame_paths)
    window = args.window
    overlap = args.overlap
    step = max(window - overlap, 1)
    print(f"Processing {total} frames (window={window}, overlap={overlap})...", flush=True)
    t0 = time.time()
    processed = 0

    for start in range(0, total, step):
        end = min(start + window, total)
        batch_paths = frame_paths[start:end]
        print(f"  [{start+1}-{end}] / {total} ({end/total*100:.0f}%)", flush=True)

        # Load frames
        frames = []
        for fp in batch_paths:
            img = cv2.imread(fp, cv2.IMREAD_COLOR)
            img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            frames.append(img)

        tensor = torch.from_numpy(np.stack(frames)).permute(0, 3, 1, 2).unsqueeze(0).to(device)

        # Pad to multiple of 4 (reshape to 4D for reflect pad, then back to 5D)
        b, t, c, h, w = tensor.shape
        pad_h = (4 - h % 4) % 4
        pad_w = (4 - w % 4) % 4
        if pad_h or pad_w:
            tensor = tensor.view(b * t, c, h, w)
            tensor = F.pad(tensor, (0, pad_w, 0, pad_h), mode="reflect")
            tensor = tensor.view(b, t, c, h + pad_h, w + pad_w)

        with torch.no_grad():
            output = model(tensor)

        # Crop padding from output (4x scale)
        if pad_h or pad_w:
            output = output[:, :, :, :h*4, :w*4]

        # Save frames (skip overlap except first window)
        save_start = 0 if start == 0 else overlap
        out_np = output.squeeze(0).permute(0, 2, 3, 1).cpu().numpy()
        for i in range(save_start, out_np.shape[0]):
            idx = start + i
            if idx >= total:
                break
            img = np.clip(out_np[i] * 255, 0, 255).astype(np.uint8)
            img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
            cv2.imwrite(os.path.join(args.output, os.path.basename(frame_paths[idx])), img)
            processed += 1

        del tensor, output
        torch.cuda.empty_cache()
        if end >= total:
            break

    elapsed = time.time() - t0
    fps = processed / elapsed if elapsed > 0 else 0
    print(f"Done. {processed} frames in {elapsed:.1f}s ({fps:.1f} fps)", flush=True)


if __name__ == "__main__":
    main()
