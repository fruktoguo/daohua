# 女剑修动画分件 · 本地生成记录

- 基准图：[guide.png](guide.png)，仅参考项目女剑修原画的发型与配色，不使用其他游戏贴图。
- 本机 ComfyUI 0.46.3 / RX 7900 XT；MOSS-Image SFT int8、MOSS Qwen 3.5 9B int8、FLUX.2 small VAE。
- 使用随模型发布的 Edit LoRA（rank 64，强度 1.0），未训练角色 LoRA。
- 1024×1024；Euler / normal；30 步，CFG 4.0，denoise 0.65，seed 1946921203；SLG 单层 22。
- 本机请求至取图 314.9 秒。原始输出：[source-moss.png](source-moss.png)。

## 正向提示词

Change only the internal painted facets of the nine existing pieces to a clean Chinese dark-fantasy paper-cut game sprite. Use large angular solid planes in charcoal ink, warm bone ivory and one muted jade accent. Level, near orthographic right-facing side profile. Keep every outline, pixel position, size, direction, separated joint overlap and the solid pure black background unchanged. Refine the tied black hair and sharp right-facing female profile at upper left, the ivory crossed lapels and black robe with jade sash at upper center, the existing straight ivory jian at upper right, and the matching dark sleeve panels, ivory cuffs and compact hands in the two lower rows. Keep the empty black gaps; do not assemble or add, remove or move any cutout.

## 负向提示词

extra parts, assembled body, second character, changed silhouette, perspective, gradients, glow, texture, 3d render, blurry, text, watermark

## 分件与复用

固定纸片轮廓、描边和支点在模型生成之前画好。模型图只参与蒙版内部的 RGB，切件不从生成图重新抠边或猜支点。
[silhouettes.png](silhouettes.png) 是全板 Alpha；[parts-layout.json](parts-layout.json) 中的 `box` 分隔九块，`pivot` 为旋转点，`anchors` 为下级关节位置，`order` 为绘制顺序（先远臂后躯干、最后近臂与握剑）。身体含双脚。

预览可单独离线打开；独立 WebP 与合图均是美术试制源稿，不是生产运行时配置。
