# 简笔女剑修 · 连续袖面

右向侧视，只留发髻、斜襟、长裙和剑；统一墨线和青白平涂。不使用上一版的独立袖片。动画使用两个关节驱动整条袖子的外轮廓和内填色，拐肘处不画分件线；衣领叠在脖颈上，剑柄叠在握拳下，袖口叠在手腕上。

- [整姿 SVG](swordswoman-idle.svg)：待机 pose，透明背景，可用矢量工具编辑。
- [待机、蓄势、挥斩和 96px](poses-96px.png)；[实际像素接缝验证](verification.json)。
- [初始色块拼姿](assembled-guide.png) → [MOSS 整姿参考](moss-style-reference.png)。[综合节点工作流](comfyui-api-workflow.json)使用 Edit 与 Turbo 两个 LoRA（8 步、CFG 1.0）；[出图记录](render-result.json)。动画是按参考重新绘制的 SVG，不直接用参考图作为贴片。

骨骼仍包含肩、肘、腕和握点；远近各是一条连续袖面，而不是把大臂和小臂分别封闭成轮廓。仅为单角色离线试片。
