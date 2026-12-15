"""
mars-colony · 设施模型生成脚本（Blender 5.2）

定位：四座火星基地设施的程序化建模与 GLB 导出，是 `public/models/*.glb` 的**唯一来源**。
      模型要改就改这里再重跑，别手改 GLB；同目录的 `buildings.blend` 是它的产物快照。

用法：
  1. 在 Blender 里打开 `assets/buildings.blend`（脚本靠它的路径定位工程根），
     或在 Blender 的 Scripting 面板 / MCP 的 execute_blender_code 里整段执行。
  2. 脚本会清空当前场景——先存好自己的东西。
  3. 依次导出 habitat / depot / refinery / greenhouse 到 `public/models/`。
  4. 最后拼一个四座并排的预览场景，用火星红沙地面 + 暖色太阳渲染到 `docs/blender-buildings.png`。

建模约定（与 three 侧一致，改之前先读 `docs/ARCHITECTURE.md`）：
  - 1 格 = 1 世界单位；1×1 设施占地约 0.9 格，refinery 占 2 格取 1.9。
  - 原点在占地中心、底面贴 Z=0；导出 yup 后 three 里即"底面 y=0"，实例矩阵只需平移。
  - 主入口朝 Blender -Y，导出 yup 后对应 glTF 的 +Z（相机侧），所以门一定看得见。
  - 纯色 Principled BSDF；颜色按 sRGB→linear 写入，否则导出到 three 会偏亮。
  - 圆柱与穹顶用 shade_smooth，方块类用 Bevel 修改器（导出时 apply）统一圆角观感。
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


def material(name, hex_value, rough=0.7, metal=0.1, alpha=1.0):
    """纯色材质。alpha < 1 时开混合，温室穹顶用。"""
    key = (name, hex_value, rough, metal, alpha)
    if key in _materials:
        return _materials[key]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_color(hex_value)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = 'BLEND'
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


def cylinder(name, radius, depth, loc, mat, vertices=24, rot=(0, 0, 0), smooth=True):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(mat)
    if smooth:
        bpy.ops.object.shade_smooth()
    return obj


def dome(name, radius, loc, mat, squash=0.72):
    """压扁的球：下半沉进底座，露出来的部分就是穹顶。"""
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=radius, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = (1, 1, squash)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    return obj


def sphere(name, radius, loc, mat, subdivisions=1):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions, radius=radius, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    return obj


def export(objs, filename):
    """只导出选中的对象；export_apply 把 Bevel 烘进网格。"""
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
    print(f"EXPORTED {filename}: {os.path.getsize(path) / 1024:.1f} KB")


# ---------------------------------------------------------------- 居住舱 habitat

def build_habitat():
    """白色圆柱舱 + 穹顶 + 气闸 + 舷窗 + 斜靠的太阳能板。"""
    clear_scene()
    hull = material("hab_hull", "#ece7dd", 0.55, 0.15)
    trim = material("hab_trim", "#4a5361", 0.6, 0.3)
    glass = material("hab_glass", "#7fc7e8", 0.25, 0.1)
    panel = material("hab_panel", "#2f4a7a", 0.35, 0.4)

    parts = [
        cylinder("base", 0.42, 0.1, (0, 0, 0.05), trim, 8, smooth=False),
        cylinder("hull", 0.34, 0.34, (0, 0, 0.27), hull, 24),
        dome("roof", 0.34, (0, 0, 0.44), hull, 0.75),
        box("airlock", (0.2, 0.06, 0.24), (0, -0.33, 0.14), trim, 0.012),
        box("window", (0.14, 0.04, 0.12), (0.26, -0.2, 0.32), glass, 0.008),
        box("panel", (0.42, 0.28, 0.02), (0.36, 0.1, 0.5), panel, 0.006,
            (0, math.radians(-18), math.radians(12))),
    ]
    export(parts, "habitat.glb")


# ---------------------------------------------------------------- 补给站 depot

def build_depot():
    """橙方舱 + 深灰屋顶 + 天线 + 货箱：殖民地的物流与访客接待点。"""
    clear_scene()
    body = material("dep_body", "#d9953f", 0.6, 0.15)
    roof = material("dep_roof", "#4a5361", 0.6, 0.3)
    crate = material("dep_crate", "#b9762a", 0.75, 0.05)
    mast = material("dep_mast", "#b8bec9", 0.4, 0.6)

    parts = [
        box("body", (0.82, 0.8, 0.55), (0, 0, 0.28), body, 0.03),
        box("roof", (0.88, 0.86, 0.06), (0, 0, 0.58), roof, 0.02),
        box("door", (0.24, 0.04, 0.3), (-0.12, -0.4, 0.16), roof, 0.01),
        box("window", (0.26, 0.04, 0.16), (0.2, -0.4, 0.34),
            material("dep_glass", "#9ad7e8", 0.25, 0.1), 0.008),
        cylinder("mast", 0.022, 0.55, (0.32, 0.26, 0.86), mast, 10),
        sphere("dish", 0.07, (0.32, 0.26, 1.15), mast),
        box("crate_a", (0.18, 0.18, 0.16), (-0.28, 0.3, 0.66), crate, 0.01),
        box("crate_b", (0.14, 0.14, 0.13), (-0.05, 0.34, 0.64), crate, 0.008),
    ]
    export(parts, "depot.glb")


# ---------------------------------------------------------------- 精炼厂 refinery

def build_refinery():
    """2×2：深灰基座 + 两个银灰储罐 + 横向管道 + 排气烟囱。"""
    clear_scene()
    metal = material("ref_metal", "#8f8a9c", 0.55, 0.35)
    dark = material("ref_dark", "#3c3a45", 0.7, 0.2)
    pipe = material("ref_pipe", "#b8bec9", 0.4, 0.55)
    glow = material("ref_glow", "#ff9d4d", 0.4, 0.0)

    parts = [
        box("base", (1.9, 1.9, 0.08), (0, 0, 0.04), dark, 0.02),
        cylinder("tank_main", 0.52, 0.86, (-0.28, 0.05, 0.51), metal, 28),
        dome("tank_top", 0.52, (-0.28, 0.05, 0.92), metal, 0.45),
        cylinder("tank_side", 0.3, 0.62, (0.45, -0.3, 0.39), metal, 24),
        dome("tank_side_top", 0.3, (0.45, -0.3, 0.69), metal, 0.45),
        cylinder("stack", 0.1, 0.55, (0.5, 0.42, 1.06), dark, 16),
        cylinder("pipe", 0.06, 1.1, (0.08, 0.05, 0.62), pipe, 12, (0, math.radians(90), 0)),
        cylinder("stack_top", 0.11, 0.05, (0.5, 0.42, 1.33), glow, 16),
    ]
    export(parts, "refinery.glb")


# ---------------------------------------------------------------- 温室 greenhouse

def build_greenhouse():
    """圆环底座 + 半透明青绿穹顶 + 内部绿植：唯一只加评级不接客的设施。"""
    clear_scene()
    ring = material("gh_ring", "#5b6472", 0.65, 0.25)
    glass = material("gh_glass", "#9fe6cd", 0.15, 0.05, 0.55)
    leaf = material("gh_leaf", "#3f9b5c", 0.8, 0.0)
    soil = material("gh_soil", "#4a2b1d", 0.9, 0.0)

    parts = [
        cylinder("ring", 0.44, 0.1, (0, 0, 0.05), ring, 24),
        cylinder("soil", 0.4, 0.06, (0, 0, 0.11), soil, 24),
        dome("glass", 0.42, (0, 0, 0.13), glass, 0.62),
        sphere("plant_a", 0.1, (-0.14, 0.06, 0.24), leaf),
        sphere("plant_b", 0.08, (0.15, 0.1, 0.22), leaf),
        sphere("plant_c", 0.07, (0.02, -0.16, 0.21), leaf),
    ]
    export(parts, "greenhouse.glb")


# ---------------------------------------------------------------- 预览渲染

def render_preview():
    clear_scene()
    layout = [("habitat.glb", -1.9), ("depot.glb", -0.75), ("refinery.glb", 1.95), ("greenhouse.glb", 4.35)]
    for filename, x in layout:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, filename))
        for obj in [o for o in bpy.data.objects if o not in before]:
            if obj.parent is None:
                obj.location.x += x

    # 火星地表
    bpy.ops.mesh.primitive_plane_add(size=24, location=(1.2, 0, 0))
    ground = bpy.context.object
    mat = bpy.data.materials.new("preview_ground")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.42, 0.10, 0.045, 1)
    bsdf.inputs["Roughness"].default_value = 1.0
    ground.data.materials.append(mat)

    # 暖色太阳 + 天空补光，与游戏内 NoToneMapping 的取向一致
    bpy.ops.object.light_add(type='SUN', location=(4, -5, 9))
    sun = bpy.context.object
    sun.data.energy = 3.4
    sun.data.color = (1.0, 0.93, 0.84)
    sun.rotation_euler = (math.radians(52), 0, math.radians(32))

    bpy.ops.object.light_add(type='AREA', location=(-4, -6, 5))
    fill = bpy.context.object
    fill.data.energy = 160
    fill.data.size = 8
    fill.data.color = (1.0, 0.82, 0.65)

    world = bpy.data.worlds.new("mars")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.82, 0.55, 0.36, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.9

    # 相机与游戏内一致：45° 方位、45° 俯角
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
    scene.view_settings.view_transform = 'Standard'
    bpy.ops.render.render(write_still=True)
    print("PREVIEW", os.path.getsize(PREVIEW))


build_habitat()
build_depot()
build_refinery()
build_greenhouse()
render_preview()
print("ALL EXPORTED")
