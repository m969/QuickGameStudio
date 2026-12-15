"""
xiuxian-dungeon · 角色模型生成脚本（Blender 5.2）

定位：修士与魔胎的程序化建模与 GLB 导出，是 `public/models/*.glb` 的**唯一来源**。
      改模型就改这里再重跑，别手改 GLB；同目录 `models.blend` 是产物快照。

用法：在 Blender 的 Scripting 面板 / MCP 的 execute_blender_code 里整段执行。
      脚本会清空当前场景——先存好自己的东西。产物写到 public/models/。

约定（与 three 侧一致）：
  - 1 格 = 1 世界单位；修士高约 1.0、脚底在 Z=0；魔胎球心在原点、半径约 0.95。
  - 正面朝 Blender -Y，导出 yup 后对应 glTF 的 -Z（与 three 的 facing 口径一致）。
  - 纯色 Principled BSDF；自发光用于"眼"和"魔气"，three 侧再靠 emissiveIntensity 强化。
  - 渲染层会给每位玩家染色（tintGroup），模型配色只是底色。
"""
import bpy
import math
import os

ROOT = os.path.dirname(os.path.dirname(bpy.data.filepath)) if bpy.data.filepath else os.getcwd()
OUT = os.path.join(ROOT, "public", "models")
os.makedirs(OUT, exist_ok=True)
_materials = {}


def clear_scene():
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
    v = value.lstrip('#')
    r, g, b = (int(v[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)


def material(name, hex_value, rough=0.6, metal=0.1, emit=0.0):
    key = (name, hex_value, rough, metal, emit)
    if key in _materials:
        return _materials[key]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_color(hex_value)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit > 0 and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = hex_color(hex_value)
        bsdf.inputs["Emission Strength"].default_value = emit
    _materials[key] = mat
    return mat


def bevel(obj, width=0.02, segments=2):
    mod = obj.modifiers.new("Bevel", 'BEVEL')
    mod.width = width
    mod.segments = segments
    mod.limit_method = 'ANGLE'
    mod.angle_limit = math.radians(40)
    return obj


def box(name, size, loc, mat, round_width=0.02, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(mat)
    return bevel(obj, round_width)


def sphere(name, radius, loc, mat, subdiv=2, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdiv, radius=radius, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    return obj


def cone(name, radius, depth, loc, mat, rot=(0, 0, 0), vertices=7):
    bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=radius, radius2=0, depth=depth, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(mat)
    return obj


def export(objs, filename):
    path = os.path.join(OUT, filename)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True,
        export_apply=True, export_yup=True, export_materials='EXPORT',
    )
    print(f"EXPORTED {filename}: {os.path.getsize(path) / 1024:.1f} KB")


def build_cultivator():
    """修士：道袍 + 金腰带 + 发髻 + 背后长剑。高约 1.0。"""
    clear_scene()
    robe = material("cult_robe", "#2f6f6a", 0.7, 0.05)
    robe_dark = material("cult_robe_dark", "#1f4a47", 0.75, 0.05)
    skin = material("cult_skin", "#e8c9a0", 0.65, 0.0)
    hair = material("cult_hair", "#1a1a22", 0.5, 0.1)
    gold = material("cult_gold", "#d9a441", 0.35, 0.6)
    steel = material("cult_steel", "#c8d4e0", 0.3, 0.8)

    parts = [
        box("skirt", (0.38, 0.16, 0.62), (0, 0, 0.31), robe_dark, 0.03),
        box("torso", (0.34, 0.34, 0.30), (0, 0, 0.62), robe, 0.03),
        box("sleeve_l", (0.14, 0.16, 0.2), (-0.22, 0, 0.6), robe, 0.02),
        box("sleeve_r", (0.14, 0.16, 0.2), (0.22, 0, 0.6), robe, 0.02),
        box("belt", (0.36, 0.36, 0.05), (0, 0, 0.46), gold, 0.01),
        sphere("head", 0.15, (0, 0, 0.86), skin, 2),
        sphere("hair_top", 0.1, (0, 0, 0.97), hair, 1),
        box("hair_back", (0.2, 0.08, 0.22), (0, 0.1, 0.86), hair, 0.02),
        box("blade", (0.04, 0.04, 0.85), (-0.16, 0.16, 0.62), steel, 0.005,
            (math.radians(18), 0, math.radians(-12))),
        box("hilt", (0.05, 0.05, 0.18), (-0.1, 0.2, 0.2), gold, 0.005,
            (math.radians(18), 0, math.radians(-12))),
    ]
    export(parts, "cultivator.glb")


def build_demon():
    """魔胎：赤红多面体 + 六根尖刺 + 独眼。球心在原点。"""
    clear_scene()
    flesh = material("demon_flesh", "#8e1f17", 0.45, 0.1, 0.6)
    spike = material("demon_spike", "#d94a3d", 0.4, 0.15, 0.2)
    eye = material("demon_eye", "#ffd166", 0.2, 0.0, 3.0)
    pupil = material("demon_pupil", "#1a0a06", 0.3, 0.0, 0.0)

    parts = [sphere("core", 0.95, (0, 0, 0), flesh, 2, (1, 1, 0.92))]

    for i, az in enumerate([45, 135, 225, 315]):
        a = math.radians(az)
        parts.append(cone(f"spike_eq{i}", 0.19, 0.6, (math.sin(a) * 1.0, math.cos(a) * 1.0, 0), spike,
                          (math.radians(90), 0, -a)))
    for i, az in enumerate([70, -70]):
        a = math.radians(az)
        parts.append(cone(f"spike_top{i}", 0.16, 0.5, (math.sin(a) * 0.66, math.cos(a) * 0.66, 0.68), spike,
                          (math.radians(45), 0, -a)))

    parts.append(sphere("eye_ball", 0.24, (0, 0.84, 0.34), eye, 2, (1, 0.5, 1)))
    parts.append(sphere("eye_pupil", 0.09, (0, 0.94, 0.36), pupil, 1, (1, 0.5, 1)))

    export(parts, "demon.glb")


build_cultivator()
build_demon()
print("ALL EXPORTED")
