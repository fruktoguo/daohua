# 女剑修分件 · 无外观色块模板

这张模板仅供审核骨骼贴片的轮廓、尺寸与位置，并不是角色立绘。色块颜色仅用于分件标识。

- 上排：朝右侧脸的头、无头无臂的身体（连双脚）、竖直剑。
- 中排：近侧上臂、前臂、手；下排：远侧上臂、前臂、手。
- [纯文生图原图](moss-raw.png)由本机 ComfyUI 0.46.3 / MOSS-Image SFT int8 直接生成。工作流从空 latent 开始，无输入图片、无参考图、无 LoRA、无手绘造型。
- [色块模板](neutral-template.png)以原图为唯一像素来源：按亮度分离黑底、取 9 个主要连通轮廓并各填一个固定标识色。未描新轮廓、挪动或缩放分件。
- [Alpha](neutral-alpha.png) 与[实际尺寸记录](part-boxes.json)可用于下一阶段定轴和切片；本阶段尚未定关节坐标。

## 生图参数

1024×1024，seed `3476180809`，36 步，CFG 3.3，Euler / SGM Uniform，shift 5，SLG layer 22。本机请求至取图 240.4 秒。

详见[提示词与布局](layout-prompt.json)、[负面提示词与 API 工作流](comfyui-api-workflow.json)。布局用中心原点的 `[y0,x0,y1,x1]` 给目标位置；模型输出不保证像素级贴合，后续以实际测得的 `part-boxes.json` 为准。
