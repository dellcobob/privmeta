"""RealBasicVSR temporal video super-resolution — standalone inference.

Self-contained: no basicsr/mmagic dependency required. The model architecture
(SpyNet + BasicVSR + image cleaning module) is embedded directly, with key names
that exactly match the official mmagic/basicsr RealBasicVSR checkpoint.

Architecture notes (must match checkpoint key names):
  - RealBasicVSR inherits BasicVSR (not wraps it), so weights are at top level.
  - backward_resblocks / forward_resblocks are ResidualBlocksWithInputConv with
    a `.main` Sequential: [Conv2d, ResBlock×N]. NOT separate trunk layers.
  - image_cleaning is a flat nn.Sequential (no nested Sequential).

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


# ── Residual block ─────────────────────────────────────────────────

class ResidualBlockNoBN(nn.Module):
    def __init__(self, num_feat=64):
        super().__init__()
        self.conv1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.conv2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.lrelu = nn.LeakyReLU(negative_slope=0.1, inplace=True)

    def forward(self, x):
        return x + self.conv2(self.lrelu(self.conv1(x)))


class ResidualBlocksWithInputConv(nn.Module):
    """Input projection conv + N residual blocks.

    Checkpoint key layout:
        main.0.*   — input Conv2d (in_channels → out_channels)
        main.1.*   — ResidualBlockNoBN 0
        ...
        main.N.*   — ResidualBlockNoBN N-1
    """
    def __init__(self, in_channels, out_channels, num_blocks):
        super().__init__()
        layers = [nn.Conv2d(in_channels, out_channels, 3, 1, 1, bias=True)]
        layers += [ResidualBlockNoBN(out_channels) for _ in range(num_blocks)]
        self.main = nn.Sequential(*layers)

    def forward(self, x):
        return self.main(x)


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
        self.register_buffer("std",  torch.Tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def preprocess(self, t):
        return (t - self.mean) / self.std

    def process(self, ref, supp):
        ref_  = [self.preprocess(ref)]
        supp_ = [self.preprocess(supp)]
        for _ in range(5):
            ref_.insert(0,  F.avg_pool2d(ref_[0],  kernel_size=2, stride=2))
            supp_.insert(0, F.avg_pool2d(supp_[0], kernel_size=2, stride=2))

        flow_up = ref_[0].new_zeros(ref_[0].shape[0], 2, ref_[0].shape[2], ref_[0].shape[3])

        for level in range(len(ref_)):
            if level > 0:
                # Use explicit size rather than scale_factor=2.
                # avg_pool2d floors odd sizes (e.g. 902→451→225→112) so ×2 would
                # give 224≠225 — off-by-one causes a size mismatch in flow_warp.
                flow_up = F.interpolate(
                    flow_up * 2.0,
                    size=(ref_[level].shape[2], ref_[level].shape[3]),
                    mode="bilinear",
                    align_corners=True,
                )

            flow_up = flow_up + self.basic_module[level](
                torch.cat([ref_[level],
                           flow_warp(supp_[level], flow_up.permute(0, 2, 3, 1)),
                           flow_up], 1)
            )
        return flow_up

    def forward(self, ref, supp):
        return self.process(ref, supp)


def flow_warp(x, flow, padding_mode="zeros"):
    n, _, h, w = x.size()
    grid_y, grid_x = torch.meshgrid(
        torch.arange(0, h, dtype=x.dtype, device=x.device),
        torch.arange(0, w, dtype=x.dtype, device=x.device),
        indexing="ij",
    )
    grid = torch.stack((grid_x, grid_y), 2).unsqueeze(0).expand(n, -1, -1, -1) + flow
    grid[:, :, :, 0] = 2.0 * grid[:, :, :, 0] / max(w - 1, 1) - 1.0
    grid[:, :, :, 1] = 2.0 * grid[:, :, :, 1] / max(h - 1, 1) - 1.0
    return F.grid_sample(x, grid, padding_mode=padding_mode, align_corners=True)


# ── BasicVSR backbone ──────────────────────────────────────────────

class BasicVSR(nn.Module):
    """BasicVSR backbone.

    Checkpoint key layout (after stripping 'generator.' prefix):
        spynet.*
        backward_resblocks.main.{0..N}.*
        forward_resblocks.main.{0..N}.*
        fusion.* / upconv1.* / upconv2.* / conv_hr.* / conv_last.*
    """
    def __init__(self, num_feat=64, num_block=30):
        super().__init__()
        self.num_feat = num_feat
        self.spynet = SpyNet()

        self.backward_resblocks = ResidualBlocksWithInputConv(num_feat + 3, num_feat, num_block)
        self.forward_resblocks  = ResidualBlocksWithInputConv(num_feat + 3, num_feat, num_block)

        self.fusion       = nn.Conv2d(num_feat * 2, num_feat, 1, 1, 0)
        self.upconv1      = nn.Conv2d(num_feat, num_feat * 4, 3, 1, 1)
        self.upconv2      = nn.Conv2d(num_feat, num_feat * 4, 3, 1, 1)
        self.conv_hr      = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
        self.conv_last    = nn.Conv2d(num_feat, 3, 3, 1, 1)
        self.pixel_shuffle = nn.PixelShuffle(2)
        self.lrelu        = nn.LeakyReLU(negative_slope=0.1, inplace=True)

    def get_flow(self, x):
        b, n, c, h, w = x.size()
        x_1 = x[:, :-1].reshape(-1, c, h, w)
        x_2 = x[:, 1: ].reshape(-1, c, h, w)
        flows_bwd = self.spynet(x_1, x_2).view(b, n - 1, 2, h, w)
        flows_fwd = self.spynet(x_2, x_1).view(b, n - 1, 2, h, w)
        return flows_fwd, flows_bwd

    def forward(self, x):
        flows_fwd, flows_bwd = self.get_flow(x)
        b, n, _, h, w = x.size()

        # ── Backward pass ─────────────────────────────────────────
        feat_prop = x.new_zeros(b, self.num_feat, h, w)
        backward_feats = []
        for i in range(n - 1, -1, -1):
            x_i = x[:, i]
            if i < n - 1:
                feat_prop = flow_warp(feat_prop, flows_bwd[:, i].permute(0, 2, 3, 1))
            feat_prop = self.backward_resblocks(torch.cat([x_i, feat_prop], dim=1))
            backward_feats.insert(0, feat_prop)

        # ── Forward pass ──────────────────────────────────────────
        feat_prop = x.new_zeros(b, self.num_feat, h, w)
        outputs = []
        for i in range(n):
            x_i = x[:, i]
            if i > 0:
                feat_prop = flow_warp(feat_prop, flows_fwd[:, i - 1].permute(0, 2, 3, 1))
            feat_prop = self.forward_resblocks(torch.cat([x_i, feat_prop], dim=1))

            out = self.lrelu(self.fusion(torch.cat([backward_feats[i], feat_prop], dim=1)))
            out = self.lrelu(self.pixel_shuffle(self.upconv1(out)))
            out = self.lrelu(self.pixel_shuffle(self.upconv2(out)))
            out = self.lrelu(self.conv_hr(out))
            out = self.conv_last(out)
            out = out + F.interpolate(x_i, scale_factor=4, mode="bilinear", align_corners=False)
            outputs.append(out)

        return torch.stack(outputs, dim=1)


# ── RealBasicVSR (cleaning module + BasicVSR) ─────────────────────

class RealBasicVSR(BasicVSR):
    """RealBasicVSR: per-frame cleaning network + BasicVSR backbone.

    Inherits BasicVSR so all backbone weights are at the top level — matching
    the mmagic checkpoint key layout (after 'generator.' prefix is stripped).

    image_cleaning is a flat nn.Sequential so index keys match:
        image_cleaning.0.*    — input Conv2d
        image_cleaning.1      — LeakyReLU (no params)
        image_cleaning.2.* .. image_cleaning.{N+1}.*  — ResidualBlockNoBN ×N
        image_cleaning.{N+2}.*  — output Conv2d
    """
    def __init__(self, num_feat=64, num_block=30, num_cleaning_blocks=20):
        super().__init__(num_feat=num_feat, num_block=num_block)
        self.image_cleaning = nn.Sequential(
            nn.Conv2d(3, num_feat, 3, 1, 1),
            nn.LeakyReLU(negative_slope=0.1, inplace=True),
            *[ResidualBlockNoBN(num_feat) for _ in range(num_cleaning_blocks)],
            nn.Conv2d(num_feat, 3, 3, 1, 1),
        )

    def forward(self, x):
        b, n, c, h, w = x.size()
        x_clean = self.image_cleaning(x.view(-1, c, h, w))
        x_clean = x_clean.view(b, n, c, h, w) + x   # residual add
        return super().forward(x_clean)


# ── Model loading ──────────────────────────────────────────────────

def load_model(checkpoint_path, device):
    print(f"Loading model: {os.path.basename(checkpoint_path)}", flush=True)
    ckpt = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
    state_dict = ckpt.get("state_dict", ckpt)

    # Strip 'generator.' prefix; drop discriminator/EMA/training-only keys.
    SKIP = ("discriminator", "perceptual", "step_counter", "generator_ema")
    cleaned = {}
    for k, v in state_dict.items():
        if k.startswith("generator."):
            cleaned[k[len("generator."):]] = v
        elif not any(k.startswith(s) for s in SKIP):
            cleaned[k] = v

    model = RealBasicVSR(num_feat=64, num_block=30, num_cleaning_blocks=20)
    missing, unexpected = model.load_state_dict(cleaned, strict=False)

    if missing:
        print(f"  WARNING: {len(missing)} missing keys (e.g. {missing[0]})", flush=True)
    if unexpected:
        print(f"  WARNING: {len(unexpected)} unexpected keys (e.g. {unexpected[0]})", flush=True)

    matched = len(cleaned) - len(unexpected)
    print(f"  Loaded {matched}/{len(cleaned)} checkpoint tensors", flush=True)

    model = model.to(device).eval()
    return model


# ── Main ───────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="RealBasicVSR temporal video SR")
    parser.add_argument("--input",   required=True)
    parser.add_argument("--output",  required=True)
    parser.add_argument("--model",   required=True)
    parser.add_argument("--window",  type=int, default=15)
    parser.add_argument("--overlap", type=int, default=3)
    parser.add_argument("--gpu",     default="0")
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

    total   = len(frame_paths)
    window  = args.window
    overlap = args.overlap
    step    = max(window - overlap, 1)
    print(f"Processing {total} frames (window={window}, overlap={overlap})...", flush=True)
    t0 = time.time()
    processed = 0

    for start in range(0, total, step):
        end        = min(start + window, total)
        batch_paths = frame_paths[start:end]
        print(f"  [{start+1}-{end}] / {total} ({end/total*100:.0f}%)", flush=True)

        # Load frames BGR→RGB float32
        frames = []
        for fp in batch_paths:
            img = cv2.imread(fp, cv2.IMREAD_COLOR)
            img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            frames.append(img)

        # [B=1, T, C, H, W]
        tensor = torch.from_numpy(np.stack(frames)).permute(0, 3, 1, 2).unsqueeze(0).to(device)

        # Pad spatial dims to multiple of 4 (F.pad reflect requires 4D; reshape then restore)
        b, t, c, h, w = tensor.shape
        pad_h = (4 - h % 4) % 4
        pad_w = (4 - w % 4) % 4
        if pad_h or pad_w:
            tensor = tensor.view(b * t, c, h, w)
            tensor = F.pad(tensor, (0, pad_w, 0, pad_h), mode="reflect")
            tensor = tensor.view(b, t, c, h + pad_h, w + pad_w)

        with torch.no_grad():
            output = model(tensor)

        # Crop padding (output is 4× scale)
        if pad_h or pad_w:
            output = output[:, :, :, :h * 4, :w * 4]

        # Save frames — skip overlap region at start of every window except the first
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
