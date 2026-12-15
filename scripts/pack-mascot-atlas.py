#!/usr/bin/env python3
"""
青玉莲灯少女（Live2D 看板娘）素材合图打包脚本

职责：
1. 读取源 Live2D 工程（默认 ../live2d-console）的 model.live2d.json 与全部 93 张散图（75 漫反射 + 18 3D 法线）；
2. 按每层实际有效区域（unit 模式整图 / canvas 模式 bbox+4px）裁切，并执行偶数像素对齐 + 6px 边缘像素外扩（extrude），
   彻底杜绝 WebGL 双线性过滤及 0.5x 标清降采样时的图块边缘渗色或黑边；
3. 生成两档同拓扑图集（共用同一套归一化 UV 坐标，支持 CDN HD ↔ 同源 SD 无缝回退）：
   - HD 母模（供蜜蜂图床 CDN 同步，不入 Docker 镜像）：
       art/mascot/qingdeng-diffuse.webp   (WebP q92)
       art/mascot/qingdeng-normal.webp    (WebP lossless，零法线向量压缩误差)
   - SD 同源兜底（0.5x 等比缩放，约 200KB，保障开源/离线/CDN 故障可用）：
       frontend/public/mascot/qingdeng-diffuse.webp (WebP q86)
       frontend/public/mascot/qingdeng-normal.webp  (WebP q94，缩放后重归一化法线向量)
4. 产出前端看板娘引擎直接消费的紧凑模型清单：
   frontend/src/mascot/qingdengModelData.json（内含归一化图集 UV、收敛至 <=15° 黄金角度区的参数边界与表情参数）。
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
from typing import Any

from PIL import Image

# 偶数外扩像素：HD 留 6px，0.5x 缩为 SD 后依然保留 3px 完整安全保护边
EXTRUDE_PAD = 6
CANVAS_SIZE = 1024

# 按玩家反馈收敛转动幅度：所有头部/身体旋转与前倾硬性控制在黄金视觉甜区（<= 15°）
PARAM_CLAMP_OVERRIDES: dict[str, tuple[float, float]] = {
    "ParamAngleX": (-14.0, 14.0),
    "ParamAngleY": (-12.0, 12.0),
    "ParamAngleZ": (-11.0, 11.0),
    "ParamBodyAngleX": (-10.0, 10.0),
    "ParamBodyLean": (-10.0, 13.0),
    "ParamBodyAngleZ": (-7.0, 7.0),
}

# 表情中超过安全角度的个别参数温和收敛，保持神态不失真
EXPRESSION_PARAM_SCALES: dict[str, float] = {
    "ParamAngleX": 0.65,
    "ParamAngleY": 0.65,
    "ParamAngleZ": 0.75,
    "ParamBodyAngleX": 0.55,
    "ParamBodyLean": 0.45,
    "ParamBodyAngleZ": 0.65,
}


def align_even_up(v: int) -> int:
    return v + (v & 1)


def align_even_down(v: int) -> int:
    return v & ~1


def extrude_patch(img: Image.Image, pad: int) -> Image.Image:
    """对裁切后的图块四边向外复制边缘像素 pad 像素，等价于子图级 CLAMP_TO_EDGE。"""
    w, h = img.size
    out = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    out.paste(img, (pad, pad))

    # 上下边外扩
    top_row = img.crop((0, 0, w, 1)).resize((w, pad), Image.Resampling.NEAREST)
    bot_row = img.crop((0, h - 1, w, h)).resize((w, pad), Image.Resampling.NEAREST)
    out.paste(top_row, (pad, 0))
    out.paste(bot_row, (pad, pad + h))

    # 左右边外扩（含四角，从已经外扩过上下的条带取）
    left_col = out.crop((pad, 0, pad + 1, h + pad * 2)).resize((pad, h + pad * 2), Image.Resampling.NEAREST)
    right_col = out.crop((pad + w - 1, 0, pad + w, h + pad * 2)).resize((pad, h + pad * 2), Image.Resampling.NEAREST)
    out.paste(left_col, (0, 0))
    out.paste(right_col, (pad + w, 0))
    return out


def pack_shelf_even(
    items: list[tuple[str, Image.Image]],
    max_width: int,
    pad: int = EXTRUDE_PAD,
) -> tuple[dict[str, tuple[int, int, int, int]], int, int, list[tuple[str, int, int, Image.Image]]]:
    """按高度降序排布的偶数对齐货架打包器，返回 (uv像素盒映射, 图集宽, 图集高, 放置清单)。"""
    # 保证所有宽/高都是偶数，以便 0.5x 缩小时完全落到整数像素上
    normalized: list[tuple[str, Image.Image, int, int]] = []
    for key, im in items:
        w, h = im.size
        ew, eh = align_even_up(w), align_even_up(h)
        if ew != w or eh != h:
            expanded = Image.new("RGBA", (ew, eh), (0, 0, 0, 0))
            expanded.paste(im, (0, 0))
            # 补齐的 1px 边直接复制邻边像素，防止透明黑渗入
            if ew > w:
                strip = im.crop((w - 1, 0, w, h))
                expanded.paste(strip, (w, 0))
            if eh > h:
                strip = expanded.crop((0, h - 1, ew, h))
                expanded.paste(strip, (0, h))
            im = expanded
        normalized.append((key, im, ew, eh))

    normalized.sort(key=lambda x: (-x[3], -x[2], x[0]))

    x = 0
    y = 0
    row_h = 0
    placements: list[tuple[str, int, int, Image.Image]] = []
    rects: dict[str, tuple[int, int, int, int]] = {}

    for key, im, ew, eh in normalized:
        pw = ew + pad * 2
        ph = eh + pad * 2
        if x + pw > max_width:
            x = 0
            y = align_even_up(y + row_h)
            row_h = 0
        px = x + pad
        py = y + pad
        rects[key] = (px, py, ew, eh)
        placements.append((key, x, y, extrude_patch(im, pad)))
        x = align_even_up(x + pw)
        if ph > row_h:
            row_h = ph

    atlas_w = align_even_up(max_width)
    atlas_h = align_even_up(y + row_h)
    return rects, atlas_w, atlas_h, placements


def compose_atlas(
    atlas_w: int,
    atlas_h: int,
    placements: list[tuple[str, int, int, Image.Image]],
    bg_rgba: tuple[int, int, int, int],
) -> Image.Image:
    canvas = Image.new("RGBA", (atlas_w, atlas_h), bg_rgba)
    for _, ox, oy, patched in placements:
        canvas.paste(patched, (ox, oy))
    return canvas


def flatten_normal_over_neutral(img: Image.Image) -> Image.Image:
    """将含透明背景的法线贴图合成到中性正面法线 (128, 128, 255) 不透明底上，消除边缘采样跳变与 WebP 透明区丢色。"""
    rgba = img.convert("RGBA")
    bg = Image.new("RGBA", rgba.size, (128, 128, 255, 255))
    return Image.alpha_composite(bg, rgba)


def renormalize_normal_image(img: Image.Image) -> Image.Image:
    """降采样法线贴图后逐像素重新单位化 RGB 法线向量，保证 3D 光照精度。"""
    rgb = img.convert("RGB")
    px = rgb.load()
    w, h = rgb.size
    for yy in range(h):
        for xx in range(w):
            r, g, b = px[xx, yy]
            nx = (r / 255.0) * 2.0 - 1.0
            ny = (g / 255.0) * 2.0 - 1.0
            nz = (b / 255.0) * 2.0 - 1.0
            length = math.sqrt(nx * nx + ny * ny + nz * nz)
            if length < 1e-4:
                px[xx, yy] = (128, 128, 255)
            else:
                inv = 1.0 / length
                nr = max(0, min(255, round(((nx * inv) * 0.5 + 0.5) * 255.0)))
                ng = max(0, min(255, round(((ny * inv) * 0.5 + 0.5) * 255.0)))
                nb = max(0, min(255, round(((nz * inv) * 0.5 + 0.5) * 255.0)))
                px[xx, yy] = (nr, ng, nb)
    return rgb


def round6(v: float) -> float:
    return round(v, 6)


def compute_crop_box(bbox: list[int]) -> tuple[int, int, int, int]:
    """与引擎 _buildGridMesh canvas 模式严格一致的偶数裁剪盒（pad=4 后对齐偶数边界）。"""
    x0, y0, x1, y1 = bbox
    ax0 = align_even_down(max(0, x0 - 4))
    ay0 = align_even_down(max(0, y0 - 4))
    ax1 = align_even_up(min(CANVAS_SIZE, x1 + 4))
    ay1 = align_even_up(min(CANVAS_SIZE, y1 + 4))
    return ax0, ay0, ax1, ay1


def main() -> None:
    parser = argparse.ArgumentParser(description="将青玉莲灯少女 Live2D 散图打包为 HD/SD 双档 WebP 图集与前端模型清单")
    parser.add_argument(
        "--source",
        default=str(Path(__file__).resolve().parents[2] / "live2d-console"),
        help="源 live2d-console 项目路径（默认兄弟目录 ../live2d-console）",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[1]
    src_root = Path(args.source).resolve()
    model_path = src_root / "model" / "model.live2d.json"
    if not model_path.is_file():
        raise SystemExit(f"[pack-mascot-atlas] 未找到源模型文件: {model_path}")

    with model_path.open("r", encoding="utf-8") as f:
        raw_model: dict[str, Any] = json.load(f)

    diffuse_crops: dict[str, Image.Image] = {}
    normal_crops: dict[str, Image.Image] = {}
    layer_crop_boxes: dict[str, tuple[int, int, int, int] | None] = {}

    for layer in raw_model["layers"]:
        lid = layer["id"]
        fp = layer["file"]
        is_unit = str(layer.get("meshType", "")).startswith("param_")

        if is_unit:
            layer_crop_boxes[lid] = None
            if fp not in diffuse_crops:
                diffuse_crops[fp] = Image.open(src_root / fp).convert("RGBA")
        else:
            cbox = compute_crop_box(layer["bbox"])
            layer_crop_boxes[lid] = cbox
            if fp not in diffuse_crops:
                im = Image.open(src_root / fp).convert("RGBA")
                diffuse_crops[fp] = im.crop(cbox)

        nf = layer.get("normalFile")
        if nf and nf not in normal_crops:
            cbox = layer_crop_boxes[lid]
            nim = flatten_normal_over_neutral(Image.open(src_root / nf))
            normal_crops[nf] = nim.crop(cbox) if cbox else nim

    d_rects, dw, dh, d_placements = pack_shelf_even(list(diffuse_crops.items()), max_width=2048)
    n_rects, nw, nh, n_placements = pack_shelf_even(list(normal_crops.items()), max_width=1024)

    hd_diffuse = compose_atlas(dw, dh, d_placements, (0, 0, 0, 0))
    hd_normal = compose_atlas(nw, nh, n_placements, (128, 128, 255, 255)).convert("RGB")

    # 标清兜底：严格 0.5x 缩放，所有子图块仍精确落于整数像素边界并保留 3px 外扩安全边
    sd_diffuse = hd_diffuse.resize((dw // 2, dh // 2), Image.Resampling.LANCZOS)
    sd_normal = renormalize_normal_image(hd_normal.resize((nw // 2, nh // 2), Image.Resampling.BILINEAR))

    art_dir = repo_root / "art" / "mascot"
    pub_dir = repo_root / "frontend" / "public" / "mascot"
    out_model_path = repo_root / "frontend" / "src" / "mascot" / "qingdengModelData.json"

    art_dir.mkdir(parents=True, exist_ok=True)
    pub_dir.mkdir(parents=True, exist_ok=True)
    out_model_path.parent.mkdir(parents=True, exist_ok=True)

    hd_d_path = art_dir / "qingdeng-diffuse.webp"
    hd_n_path = art_dir / "qingdeng-normal.webp"
    sd_d_path = pub_dir / "qingdeng-diffuse.webp"
    sd_n_path = pub_dir / "qingdeng-normal.webp"

    hd_diffuse.save(hd_d_path, format="WEBP", quality=92, method=6)
    hd_normal.save(hd_n_path, format="WEBP", lossless=True, method=6)
    sd_diffuse.save(sd_d_path, format="WEBP", quality=86, method=6)
    sd_normal.save(sd_n_path, format="WEBP", quality=94, method=6)

    # 参数表按安全角度收敛
    packed_params = []
    param_bounds: dict[str, tuple[float, float]] = {}
    for p in raw_model["parameters"]:
        pid = p["id"]
        lo, hi = PARAM_CLAMP_OVERRIDES.get(pid, (float(p["min"]), float(p["max"])))
        default_v = max(lo, min(hi, float(p["default"])))
        param_bounds[pid] = (lo, hi)
        packed_params.append({
            "id": pid,
            "min": lo,
            "max": hi,
            "default": default_v,
        })

    # 表情参数温和收敛至黄金视觉角度区间
    packed_expressions = []
    for expr in raw_model["expressions"]:
        scaled_params: dict[str, float] = {}
        for k, v in expr["params"].items():
            fv = float(v)
            if k in EXPRESSION_PARAM_SCALES:
                fv = round(fv * EXPRESSION_PARAM_SCALES[k], 2)
            if k in param_bounds:
                lo, hi = param_bounds[k]
                fv = max(lo, min(hi, fv))
            scaled_params[k] = fv
        packed_expressions.append({
            "id": expr["id"],
            "params": scaled_params,
        })

    # 图层紧凑元数据（移除本地散图文件路径，替换为归一化图集 UV 矩形与偶数裁剪 bbox）
    packed_layers = []
    for layer in raw_model["layers"]:
        lid = layer["id"]
        fp = layer["file"]
        nf = layer.get("normalFile")
        dx, dy, d_w, d_h = d_rects[fp]
        uv = [round6(dx / dw), round6(dy / dh), round6(d_w / dw), round6(d_h / dh)]

        nuv = None
        if nf:
            nx, ny, n_w, n_h = n_rects[nf]
            nuv = [round6(nx / nw), round6(ny / nh), round6(n_w / nw), round6(n_h / nh)]

        cbox = layer_crop_boxes[lid]
        entry: dict[str, Any] = {
            "id": lid,
            "group": layer["group"],
            "defaultVisible": bool(layer["defaultVisible"]),
            "pivot": layer["pivot"],
            "bbox": list(cbox) if cbox is not None else layer["bbox"],
            "meshType": layer["meshType"],
            "bendAxis": layer["bendAxis"],
            "zOrder": int(layer["zOrder"]),
            "uv": uv,
        }
        if nuv is not None:
            entry["nuv"] = nuv
        packed_layers.append(entry)

    out_model = {
        "version": "5.0.0-atlas",
        "canvas": raw_model["canvas"],
        "atlases": {
            "diffuse": {"width": dw, "height": dh},
            "normal": {"width": nw, "height": nh},
        },
        "anchors": raw_model["anchors"],
        "parameters": packed_params,
        "expressions": packed_expressions,
        "physics": raw_model["physics"],
        "layers": packed_layers,
    }

    with out_model_path.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(out_model, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    print(f"[pack-mascot-atlas] 打包完成（76 层 -> 2 张图集）:")
    print(f"  HD diffuse: {hd_d_path.relative_to(repo_root)} ({dw}x{dh}, {hd_d_path.stat().st_size / 1024:.1f} KB)")
    print(f"  HD normal : {hd_n_path.relative_to(repo_root)} ({nw}x{nh}, {hd_n_path.stat().st_size / 1024:.1f} KB)")
    print(f"  SD diffuse: {sd_d_path.relative_to(repo_root)} ({dw // 2}x{dh // 2}, {sd_d_path.stat().st_size / 1024:.1f} KB)")
    print(f"  SD normal : {sd_n_path.relative_to(repo_root)} ({nw // 2}x{nh // 2}, {sd_n_path.stat().st_size / 1024:.1f} KB)")
    print(f"  Model JSON: {out_model_path.relative_to(repo_root)} ({out_model_path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
