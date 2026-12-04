# 玉阙仙衣 · 综合节点分件试制

右向平视的玉青仙衣剑修，保留源模板的九槽布局；原图不使用上一套手绘造型。头身、大臂、前臂、手和剑可分层独立变换，双脚与袍身共片。

## 文件

- [色块参考](neutral-template.png) → [MOSS 原图 1](moss-raw-jade.png) / [MOSS 原图 2](moss-raw-fixed.png) → [透明合图](parts-atlas.webp)。九个独立无损 WebP 在 `parts/`。
- [关节、顺序与动作关键帧](rig.json) · [三姿势及 96px](poses-96px.png) · [透明待机合成](idle-rig.png)。
- [提示词与 API 工作流 1](comfyui-api-workflow-jade.json) / [工作流 2](comfyui-api-workflow-fixed.json) · [来源与裁区](source-map.json) · [关节验证结果](verification.json)。

第一张按近、远两排分出袖片，但袍身仍连袖；第二张给出了无袖袍身和闭握手，但重排了下方部件并残留色块框。
因此选第一张的四块袖片、第二张的头／袍身／剑／双手，抠除底色和残留标识色，按原九块布局中心回填；以新剪影标定关节，不将色块模板硬裁成最终透明轮廓。

## 本机生图

- ComfyUI 0.46.3 / RX 7900 XT；使用现有 `MOSSImageUnified` 图像编辑模式，用节点的三个选填模型输入接入已安装的 MOSS SFT int8、Qwen 3.5 9B int8、FLUX.2 small VAE。
- 节点内部先挂编辑 LoRA `moss_image_edit_lora_rank_64_bf16.safetensors`，再挂 Turbo `moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors`，二者强度 1。
- 两次均为 1024×1024，8 步，CFG 1，Euler / normal。请求至取图分别为 78.4 秒与 128.3 秒；随机种子与哈希在来源记录。
- 当前节点关闭扩写会触发 `comfy_extras` 局部变量异常；启用扩写开关可避开该异常。安装版没有节点调用的旧扩写类，该分支使用原始提示词。未改安装。
