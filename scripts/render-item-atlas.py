"""按同步脚本分配的固定槽位合成透明 WebP；不写入前端目录。"""
import base64
import io
import json
import sys

from PIL import Image


def render(slots):
    sheet = Image.new('RGBA', (512, 512))
    for index, path in enumerate(slots):
        if not path:
            continue
        with Image.open(path) as image:
            tile = image.convert('RGBA')
            tile.thumbnail((128, 128), Image.Resampling.LANCZOS)
            x = index % 4 * 128 + (128 - tile.width) // 2
            y = index // 4 * 128 + (128 - tile.height) // 2
            sheet.paste(tile, (x, y))
    out = io.BytesIO()
    sheet.save(out, 'WEBP', quality=90, method=4)
    return base64.b64encode(out.getvalue()).decode('ascii')


if __name__ == '__main__':
    json.dump([render(slots) for slots in json.load(sys.stdin)], sys.stdout)
