"""Independent Pillow collage geometry shared by previews and node execution."""
import json
import math
import re

from PIL import Image, ImageChops, ImageDraw, ImageOps

MAX_IMAGES = 64
MAX_EDGE = 16384
MAX_PIXELS = 32_000_000


class CollageLimitError(ValueError):
    pass


def _number(value, default, minimum, maximum, label, integer=False):
    value = default if value is None else value
    if isinstance(value, bool):
        raise ValueError(f'{label}需要有效数字')
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f'{label}需要有效数字') from None
    if not math.isfinite(number) or number < minimum or number > maximum:
        raise ValueError(f'{label}超出允许范围 {minimum}–{maximum}')
    if integer and number != int(number):
        raise ValueError(f'{label}需要整数')
    return int(number) if integer else number


def _boolean(value, default, label):
    if value is None:
        return default
    if type(value) is not bool:
        raise ValueError(f'{label}需要布尔值')
    return value


def _descriptor(value):
    if not isinstance(value, dict):
        return None
    result = {}
    for key in ('filename', 'subfolder', 'type'):
        if key in value:
            if not isinstance(value[key], str) or len(value[key]) > 1024:
                raise ValueError('图片文件描述无效')
            result[key] = value[key]
    return result


def normalize_manifest(raw):
    if isinstance(raw, str):
        if len(raw) > 2_000_000:
            raise CollageLimitError('拼贴配置过大')
        try:
            raw = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            raise ValueError('拼贴配置不是有效 JSON') from None
    if not isinstance(raw, dict):
        raise ValueError('拼贴配置需要是对象')
    if type(raw.get('version', 1)) is not int or raw.get('version', 1) != 1:
        raise ValueError('不支持此版本的拼贴配置')
    settings = raw.get('settings', {})
    if not isinstance(settings, dict):
        raise ValueError('拼贴设置需要是对象')
    mode = settings.get('mode', 'h')
    if mode not in ('h', 'v', 'grid', 'comic'):
        raise ValueError('布局需要为横向、纵向、宫格或漫画')
    output = {'mode': mode}
    for key, default, low, high in (
        ('size', 1024, 1, MAX_EDGE), ('rows', 2, 1, 8), ('cols', 2, 1, 8),
        ('cell_width', 512, 1, MAX_EDGE), ('cell_height', 512, 1, MAX_EDGE),
        ('gap', 0, 0, 160), ('padding', 0, 0, 256), ('quality', 92, 1, 100),
    ):
        output[key] = _number(settings.get(key), default, low, high, key, True)
    background = settings.get('background', '#ffffff')
    if not isinstance(background, str) or not re.fullmatch(r'#[a-fA-F0-9]{6}', background):
        raise ValueError('背景色需要六位十六进制颜色')
    output['background'] = background.lower()
    output['transparent'] = _boolean(settings.get('transparent'), False, '透明背景')
    output['format'] = settings.get('format', 'png')
    if output['format'] == 'jpg':
        output['format'] = 'jpeg'
    if output['format'] not in ('png', 'jpeg'):
        raise ValueError('导出格式需要为 PNG 或 JPG')
    vertices = settings.get('vertices') or []
    if not isinstance(vertices, list) or len(vertices) > 81:
        raise ValueError('漫画顶点记录无效')
    output['vertices'] = []
    for point in vertices:
        if not isinstance(point, (tuple, list)) or len(point) != 2:
            raise ValueError('漫画顶点需要 x/y 坐标')
        output['vertices'].append([_number(value, 0, 0, 1, '漫画顶点') for value in point])
    items = raw.get('items', [])
    if not isinstance(items, list):
        raise ValueError('图片记录需要是列表')
    if len(items) > MAX_IMAGES:
        raise CollageLimitError('最多同时拼贴 64 张图片')
    normalized, identifiers = [], set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError('图片记录无效')
        identifier = item.get('id', f'image-{index}')
        if not isinstance(identifier, str) or not identifier or len(identifier) > 200 or identifier in identifiers:
            raise ValueError('图片 ID 需要有效且唯一')
        identifiers.add(identifier)
        source = item.get('source', 'file')
        if source not in ('file', 'linked'):
            raise ValueError('图片来源无效')
        result = {'id': identifier, 'source': source}
        result.update(_descriptor(item) or {})
        if 'preview' in item:
            result['preview'] = _descriptor(item['preview'])
        if source == 'linked':
            result['index'] = _number(item.get('index'), 0, 0, MAX_IMAGES - 1, '连线图像索引', True)
        name = item.get('name', '')
        result['name'] = name[:256] if isinstance(name, str) else ''
        fit = item.get('fit', 'cover' if mode == 'comic' else 'contain')
        if fit not in ('contain', 'cover'):
            raise ValueError('图片适配方式无效')
        result['fit'] = fit
        result['zoom'] = _number(item.get('zoom'), 1, 1, 4, '图片缩放')
        result['pan_x'] = _number(item.get('pan_x'), 0, -1, 1, '横向位置')
        result['pan_y'] = _number(item.get('pan_y'), 0, -1, 1, '纵向位置')
        rotate = _number(item.get('rotate'), 0, 0, 270, '图片旋转', True)
        if rotate % 90:
            raise ValueError('图片旋转需要是 90 度的倍数')
        result['rotate'] = rotate
        for key in ('flip_x', 'flip_y'):
            result[key] = _boolean(item.get(key), False, key)
        normalized.append(result)
    signature = raw.get('input_signature', '')
    if not isinstance(signature, str) or len(signature) > 1024:
        raise ValueError('连线来源签名无效')
    return {'version': 1, 'revision': _number(raw.get('revision'), 0, 0, 2**53 - 1, '编辑版本', True),
            'input_signature': signature, 'linked_initialized': _boolean(raw.get('linked_initialized'), False, '连线初始化'),
            'settings': output, 'items': normalized}


def _quad_valid(polygon):
    return all((polygon[(i+1) % 4][0] - polygon[i][0]) * (polygon[(i+2) % 4][1] - polygon[(i+1) % 4][1])
               - (polygon[(i+1) % 4][1] - polygon[i][1]) * (polygon[(i+2) % 4][0] - polygon[(i+1) % 4][0]) > 1e-8
               for i in range(4))


def _mesh(settings):
    rows, cols = settings['rows'], settings['cols']
    points = settings['vertices'] or [[c / cols, r / rows] for r in range(rows + 1) for c in range(cols + 1)]
    if len(points) != (rows + 1) * (cols + 1):
        raise ValueError('漫画顶点数量与行列不一致，请重置分格')
    for r in range(rows + 1):
        for c in range(cols + 1):
            x, y = points[r * (cols+1) + c]
            if ((r == 0 and abs(y) > 1e-8) or (r == rows and abs(y-1) > 1e-8)
                    or (c == 0 and abs(x) > 1e-8) or (c == cols and abs(x-1) > 1e-8)):
                raise ValueError('漫画外边界必须保持在画布边缘')
    polygons = []
    for r in range(rows):
        for c in range(cols):
            index = r * (cols+1) + c
            polygon = [points[i] for i in (index, index+1, index+cols+2, index+cols+1)]
            if not _quad_valid(polygon):
                raise ValueError('漫画格子不能交叉、翻转或退化')
            polygons.append(polygon)
    return points, polygons


def _inset(polygon, gap, boundary):
    if not gap:
        return polygon
    equations = []
    for i, point in enumerate(polygon):
        end = polygon[(i+1) % len(polygon)]
        dx, dy = end[0]-point[0], end[1]-point[1]
        length = math.hypot(dx, dy)
        nx, ny = -dy / length, dx / length
        outside = any(abs(point[axis]-edge) < 1e-6 and abs(end[axis]-edge) < 1e-6
                      for axis, edge in ((0,boundary[0]),(0,boundary[2]),(1,boundary[1]),(1,boundary[3])))
        equations.append((nx, ny, nx*point[0]+ny*point[1] + (0 if outside else gap/2)))
    result = []
    for i, (a,b,c) in enumerate(equations):
        d,e,f = equations[i-1]
        denominator = a*e-d*b
        if abs(denominator) < 1e-9:
            raise ValueError('漫画分格过窄，请减小间距')
        result.append([(c*e-f*b)/denominator, (a*f-d*c)/denominator])
    if not _quad_valid(result) or any(a*x+b*y < c-1e-6 for x,y in result for a,b,c in equations):
        raise ValueError('漫画间距超过格子可用范围')
    return result


def _oriented(image, item):
    result = ImageOps.exif_transpose(image).convert('RGBA')
    if item.get('rotate'):
        result = result.rotate(-item['rotate'], expand=True)
    if item.get('flip_x'):
        result = ImageOps.mirror(result)
    if item.get('flip_y'):
        result = ImageOps.flip(result)
    return result


def render_collage(images, manifest, preview_max=0):
    state = normalize_manifest(manifest)
    settings = state['settings']
    count = len(images)
    if not count:
        raise ValueError('没有可用图像，请导入图片或连接 IMAGE 输入')
    if count > MAX_IMAGES:
        raise CollageLimitError('最多同时拼贴 64 张图片')
    items = state['items'] or [{'id': f'image-{i}', 'fit': 'cover' if settings['mode'] == 'comic' else 'contain'} for i in range(count)]
    if len(items) != count:
        raise ValueError('图片数量与拼贴记录不一致')
    sizes = []
    for image, item in zip(images, items):
        if not isinstance(image, Image.Image) or min(image.size) < 1:
            raise ValueError('图片内容无效')
        width, height = ImageOps.exif_transpose(image).size
        if item.get('rotate', 0) % 180:
            width, height = height, width
        sizes.append((width, height))
    mode, gap, padding = settings['mode'], settings['gap'], settings['padding']
    polygons, vertices = [], []
    if mode in ('h','v'):
        size = settings['size']
        lengths = [max(1, round(size * (w/h if mode == 'h' else h/w))) for w,h in sizes]
        extent = sum(lengths) + gap * (count-1)
        width, height = ((extent, size) if mode == 'h' else (size, extent))
        cursor = padding
        for length in lengths:
            x,y,w,h = (cursor,padding,length,size) if mode == 'h' else (padding,cursor,size,length)
            polygons.append([[x,y],[x+w,y],[x+w,y+h],[x,y+h]])
            cursor += length + gap
        width += 2*padding
        height += 2*padding
    else:
        rows, cols = settings['rows'], settings['cols']
        if count > rows * cols:
            raise CollageLimitError('宫格容量不足，请增加行列或移除多余图片')
        cw, ch = settings['cell_width'], settings['cell_height']
        width, height = cols*cw + (cols-1)*gap + 2*padding, rows*ch + (rows-1)*gap + 2*padding
        if mode == 'grid':
            for index in range(count):
                x, y = padding+(index%cols)*(cw+gap), padding+(index//cols)*(ch+gap)
                polygons.append([[x,y],[x+cw,y],[x+cw,y+ch],[x,y+ch]])
        else:
            points, normalized = _mesh(settings)
            span_w, span_h = width-2*padding, height-2*padding
            vertices = [[padding+x*span_w,padding+y*span_h] for x,y in points]
            polygons = [[[padding+x*span_w,padding+y*span_h] for x,y in polygon] for polygon in normalized[:count]]
    if width > MAX_EDGE or height > MAX_EDGE or width*height > MAX_PIXELS:
        raise CollageLimitError('拼贴尺寸超过单边 16384 或 3200 万像素限制，请减小尺寸或拆分拼贴')
    ratio = min(1, preview_max/max(width,height)) if preview_max else 1
    preview_width, preview_height = max(1,round(width*ratio)), max(1,round(height*ratio))
    # Shared zero-gap edges must partition coverage, not alpha-composite two
    # complementary soft masks. Supersample the complete small canvas once.
    aa = 2 if mode == 'comic' and not gap and preview_width*preview_height <= 4_000_000 else 1
    sx, sy = preview_width*aa/width, preview_height*aa/height
    rgb = tuple(int(settings['background'][i:i+2],16) for i in (1,3,5))
    canvas = Image.new('RGBA',(preview_width*aa,preview_height*aa),rgb+(0 if settings['transparent'] else 255,))
    coverage = Image.new('L',canvas.size,0) if mode == 'comic' and not gap else None
    cells = []
    for index, (image,item,polygon) in enumerate(zip(images,items,polygons)):
        bbox = [math.floor(min(p[0] for p in polygon)),math.floor(min(p[1] for p in polygon)),
                math.ceil(max(p[0] for p in polygon)),math.ceil(max(p[1] for p in polygon))]
        cells.append({'id':item['id'],'index':index,'bbox':bbox,'polygon':polygon})
        x0,y0,x1,y1 = [round(value*scale) for value,scale in zip(bbox,(sx,sy,sx,sy))]
        bw,bh = max(1,x1-x0),max(1,y1-y0)
        source = _oriented(image,item)
        scale = (max if item.get('fit')=='cover' else min)(bw/source.width,bh/source.height) * item.get('zoom',1)
        ox = (bw-source.width*scale)/2 + item.get('pan_x',0)*abs(bw-source.width*scale)/2
        oy = (bh-source.height*scale)/2 + item.get('pan_y',0)*abs(bh-source.height*scale)/2
        tile = source.transform((bw,bh),Image.Transform.AFFINE,(1/scale,0,-ox/scale,0,1/scale,-oy/scale),
                                resample=Image.Resampling.BICUBIC,fillcolor=(0,0,0,0))
        if mode == 'comic':
            inset = _inset(polygon,gap,[padding,padding,width-padding,height-padding])
            if coverage is not None:
                mask = Image.new('L',(bw,bh),0)
                ImageDraw.Draw(mask).polygon([(x*sx-x0,y*sy-y0) for x,y in inset],fill=255)
                occupied = coverage.crop((x0,y0,x0+bw,y0+bh))
                claim = ImageChops.subtract(mask,occupied)
                coverage.paste(ImageChops.lighter(occupied,mask),(x0,y0))
                mask = claim
            else:
                mask = Image.new('L',(bw*2,bh*2),0)
                ImageDraw.Draw(mask).polygon([((x*sx-x0)*2,(y*sy-y0)*2) for x,y in inset],fill=255)
                mask = mask.resize((bw,bh),Image.Resampling.LANCZOS)
            tile.putalpha(ImageChops.multiply(tile.getchannel('A'),mask))
        canvas.alpha_composite(tile,(x0,y0))
    if aa > 1:
        canvas = canvas.resize((preview_width,preview_height),Image.Resampling.LANCZOS)
    return canvas, {'version':1,'mode':mode,'width':width,'height':height,
                    'preview_width':preview_width,'preview_height':preview_height,'cells':cells,'vertices':vertices}
