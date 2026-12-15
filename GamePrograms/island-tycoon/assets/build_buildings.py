"""
island-tycoon · 建筑模型生成脚本（Blender 5.2）

定位：四栋建筑的程序化建模与 GLB 导出，是 `public/models/*.glb` 的**唯一来源**。
      模型要改就改这里再重跑，别手改 GLB；同目录的 `buildings.blend` 是它的产物快照。

用法：
  1. 在 Blender 里打开 `assets/buildings.blend`（脚本靠它的路径定位工程根），
     或在 Blender 的 Scripting 面板 / MCP 的 execute_blender_code 里整段执行。
  2. 脚本会清空当前场景——先存好自己的东西。
  3. 依次导出 cabin / shop / workshop / park 到 `public/models/`。
  4. 最后拼一个四栋并排的预览场景，渲染到 `docs/blender-buildings.png`。

建模约定（与 three 侧一致，改之前先读 `docs/ARCHITECTURE.md`）：
  - 1 格 = 1 世界单位；1×1 建筑的占地约 0.92 格，工坊占 2 格取 1.92。
  - 原点在占地中心、底面贴 Z=0；导出 yup 后 three 里即"底面 y=0"，实例矩阵只需平移。
  - 正门朝 Blender -Y，导出 yup 后对应 glTF 的 +Z（相机侧），所以门一定看得见。
  - 纯色 Principled BSDF（roughness 0.85 / metallic 0）；颜色按 sRGB→linear 写入，
    否则导出到 three 会偏亮。
  - 所有方块带 Bevel 修改器（导出时 apply），统一"圆角方块"观感。
"""
import bpy
import math
import os
from mathutils import Vector

# 工程根：优先按当前 .blend 的位置（assets/buildings.blend）推，其次用 cwd。
ROOT = os.path.dirname(os.path.dirname(bpy.data.filepath)) if bpy.data.filepath else os.getcwd()
OUT = os.path.join(ROOT, "public", "models")
PREVIEW = os.path.join(ROOT, "docs", "blender-buildings.png")
os.makedirs(OUT, exist_ok=True)

_materials = {}


# ---------------------------------------------------------------- 基础工具

def clear_scene():
    """清空场景，并释放上一轮留下的材质与网格（否则材质名会带 .001 后缀）。"""
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()
    _materials.clear()
    for block in (bpy.data.meshes, bpy.data.materials):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_color(value):
    """'#rrggbb' → Blender 线性 RGBA。"""
    v = value.lstrip('#')
    r, g, b = (int(v[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)


def material(name, hex_value, rough=0.85):
    key = (name, hex_value, rough)
    if key in _materials:
        return _materials[key]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_color(hex_value)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = 0.0
    _materials[key] = mat
    return mat


def bevel(obj, width=0.03, segments=2):
    """圆角：只倒角度大于 40° 的边，避免小细节被倒圆成球。"""
    mod = obj.modifiers.new("Bevel", 'BEVEL')
    mod.width = width
    mod.segments = segments
    mod.limit_method = 'ANGLE'
    mod.angle_limit = math.radians(40)
    return obj


def box(name, size, loc, mat, round_width=0.03, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(mat)
    return bevel(obj, round_width)


def pyramid(name, base, height, loc, mat, rot_z=0.0):
    """四棱锥（锥体的 4 顶点版），rot_z=45° 让棱对齐坐标轴，得到"攒尖顶"。"""
    bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=base, radius2=0.0, depth=height, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler[2] = rot_z
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(mat)
    return bevel(obj, 0.015, 1)


def cylinder(name, radius, depth, loc, mat, vertices=12):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    return bevel(obj, 0.012, 1)


def sphere(name, radius, loc, mat, subdivisions=1):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions, radius=radius, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    return obj


def export(objs, filename):
    """只导出选中的对象；export_apply 把 Bevel 烘进网格（three 侧不必再管修改器）。"""
    path = os.path.join(OUT, filename)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials='EXPORT',
    )
    for obj in objs:
        obj.data.calc_loop_triangles()
    tris = sum(len(o.data.loop_triangles) for o in objs)
    print(f"EXPORTED {filename}: {os.path.getsize(path) / 1024:.1f} KB, {tris} tris")


# ---------------------------------------------------------------- 小屋 1×1

def build_cabin():
    clear_scene()
    body = material("cabin_body", "#e6b95c")
    roof = material("cabin_roof", "#c1502e")
    trim = material("cabin_trim", "#f4e3c1")
    dark = material("cabin_dark", "#3a2c18")

    parts = [
        box("body", (0.88, 0.88, 0.46), (0, 0, 0.23), body, 0.035),
        pyramid("roof", 0.685, 0.32, (0, 0, 0.62), roof, math.radians(45)),
        box("door", (0.22, 0.03, 0.28), (0, -0.445, 0.14), dark, 0.01),
        box("window_l", (0.03, 0.18, 0.16), (-0.445, 0.12, 0.27), trim, 0.01),
        box("window_r", (0.03, 0.18, 0.16), (0.445, 0.12, 0.27), trim, 0.01),
        box("chimney", (0.11, 0.11, 0.24), (0.24, 0.2, 0.52), roof, 0.015),
    ]
    export(parts, "cabin.glb")


# ---------------------------------------------------------------- 商铺 1×1

def build_shop():
    clear_scene()
    body = material("shop_body", "#6fd0c4")
    roof = material("shop_roof", "#b85c3e")
    awning = material("shop_awning", "#e07a5f")
    trim = material("shop_trim", "#f4e3c1")
    dark = material("shop_dark", "#22333a")
    glass = material("shop_glass", "#cdf5f2")

    parts = [
        box("body", (0.88, 0.84, 0.62), (0, 0, 0.31), body, 0.035),
        box("cornice", (0.92, 0.88, 0.06), (0, 0, 0.65), trim, 0.02),
        pyramid("roof", 0.68, 0.24, (0, 0, 0.80), roof, math.radians(45)),
        box("awning", (0.98, 0.26, 0.04), (0, -0.5, 0.52), awning, 0.012, (math.radians(-18), 0, 0)),
        box("door", (0.22, 0.03, 0.3), (-0.2, -0.425, 0.15), dark, 0.01),
        box("window", (0.36, 0.03, 0.22), (0.18, -0.425, 0.21), glass, 0.01),
        box("sign", (0.48, 0.04, 0.13), (0, -0.44, 0.565), trim, 0.01),
    ]
    export(parts, "shop.glb")


# ---------------------------------------------------------------- 工坊 2×2

def build_workshop():
    clear_scene()
    stone = material("ws_stone", "#4a5568")
    body = material("ws_body", "#b08ce0")
    roof = material("ws_roof", "#6b4a94")
    dark = material("ws_dark", "#2d2438")
    metal = material("ws_metal", "#8f9bb3")

    parts = [
        box("base", (1.92, 1.92, 0.1), (0, 0, 0.05), stone, 0.03),
        box("body", (1.78, 1.78, 0.76), (0, 0, 0.48), body, 0.05),
        box("cornice", (1.86, 1.86, 0.06), (0, 0, 0.89), roof, 0.02),
        box("gate", (0.62, 0.05, 0.52), (0, -0.9, 0.35), dark, 0.015),
        box("window_band", (1.16, 0.04, 0.16), (0, -0.9, 0.76), metal, 0.01),
        cylinder("chimney_a", 0.1, 0.52, (0.6, 0.55, 1.2), roof),
        cylinder("chimney_b", 0.09, 0.42, (0.6, -0.4, 1.14), roof),
    ]
    # 锯齿屋顶：三片倾斜板，倾斜方向一致才像厂房。
    for i, x in enumerate((-0.55, 0.0, 0.55)):
        parts.append(box(f"saw{i}", (0.6, 1.56, 0.07), (x, 0, 1.02), roof, 0.012, (0, math.radians(30), 0)))
    export(parts, "workshop.glb")


# ---------------------------------------------------------------- 公园 1×1

def build_park():
    clear_scene()
    grass = material("park_grass", "#6cc46c")
    path = material("park_path", "#cbd5a0")
    trunk = material("park_trunk", "#8a5a3b")
    leaf = material("park_leaf", "#3f8f4a")
    bench = material("park_bench", "#a9743f")

    parts = [
        box("lawn", (0.92, 0.92, 0.12), (0, 0, 0.06), grass, 0.05),
        box("path", (0.18, 0.92, 0.03), (0, 0, 0.13), path, 0.01),
        cylinder("trunk_a", 0.055, 0.28, (-0.29, -0.25, 0.26), trunk),
        sphere("leaf_a", 0.21, (-0.29, -0.25, 0.47), leaf),
        cylinder("trunk_b", 0.045, 0.22, (0.31, 0.27, 0.23), trunk),
        sphere("leaf_b", 0.16, (0.31, 0.27, 0.39), leaf),
        box("seat", (0.28, 0.11, 0.03), (0.31, -0.27, 0.21), bench, 0.008),
        box("back", (0.28, 0.03, 0.11), (0.31, -0.31, 0.27), bench, 0.008),
    ]
    export(parts, "park.glb")


# ---------------------------------------------------------------- 预览渲染

def render_preview():
    clear_scene()
    layout = [("cabin.glb", -1.9), ("shop.glb", -0.75), ("workshop.glb", 1.95), ("park.glb", 4.35)]
    for filename, x in layout:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, filename))
        for obj in [o for o in bpy.data.objects if o not in before]:
            if obj.parent is None:
                obj.location.x += x

    bpy.ops.mesh.primitive_plane_add(size=20, location=(1.2, 0, 0))
    ground = bpy.context.object
    mat = bpy.data.materials.new("preview_ground")
    mat.use_nodes = True
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.055, 0.075, 0.115, 1)
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.95
    ground.data.materials.append(mat)

    bpy.ops.object.light_add(type='SUN', location=(3, -4, 8))
    sun = bpy.context.object
    sun.data.energy = 4.0
    sun.rotation_euler = (math.radians(50), 0, math.radians(35))

    bpy.ops.object.light_add(type='AREA', location=(-3, -5, 4))
    fill = bpy.context.object
    fill.data.energy = 150
    fill.data.size = 7

    # 相机与游戏内一致：45° 方位、45° 俯角。
    bpy.ops.object.camera_add(location=(1.2 + 7.2, -6.6, 6.4))
    cam = bpy.context.object
    cam.rotation_euler = (Vector((1.2, 0.3, 0.45)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = 55
    bpy.context.scene.camera = cam

    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x = 1000
    scene.render.resolution_y = 600
    scene.render.filepath = PREVIEW
    # Standard 视图变换：保证纯色不发灰，与 three 侧 NoToneMapping 对齐。
    scene.view_settings.view_transform = 'Standard'
    bpy.ops.render.render(write_still=True)
    print("PREVIEW", os.path.getsize(PREVIEW))


build_cabin()
build_shop()
build_workshop()
build_park()
render_preview()
print("ALL EXPORTED")
