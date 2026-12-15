# -*- coding: utf-8 -*-
"""
用 Blender 后台模式生成「苍梧」Q 版角色模型（灰蓝短发 + 呆毛 + 灰袍红襟 + 出拳）。

用法（Blender 5.2）：
    blender.exe -b --python build_character_cangwu.py -- [--out <glb 路径>] [--preview <渲染目录>]

约定：
- Blender 为 Z 轴向上，角色面朝 -Y；glTF 导出后（+Y up）角色面朝 +Z，与
  AssetStudio 的 Three.js 预览相机一致。
- 全部部件在导出前 join 成一个网格，便于在预览工作台中作为单一资源处理。
- 尺寸单位米，脚底位于 z=0，总高约 1.30 m；预览器会自动居中并缩放到 2.4。
"""

import math
import os
import sys

import bpy

# ---------------------------------------------------------------------------
# 参数解析
# ---------------------------------------------------------------------------

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg_value(flag, default):
    """读取 `--flag value` 形式的命令行参数，缺省时返回 default。"""
    if flag in ARGS:
        index = ARGS.index(flag)
        if index + 1 < len(ARGS):
            return ARGS[index + 1]
    return default


PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_GLB = os.path.abspath(
    arg_value("--out", os.path.join(PROJECT_ROOT, "assets", "character.cangwu", "model.glb"))
)
PREVIEW_DIR = os.path.abspath(arg_value("--preview", os.path.join(PROJECT_ROOT, "scripts", "blender", "preview")))

# ---------------------------------------------------------------------------
# 调色板（仙侠像素风：灰蓝发 / 暖肤色 / 墨灰袍 / 朱红内襟）
# ---------------------------------------------------------------------------

PALETTE = {
    "skin": "#EBC3A6",
    "skin_shadow": "#C68F78",
    "hair": "#7E90A8",
    "hair_shadow": "#6B7D95",
    "robe": "#565B66",
    "robe_dark": "#3C4049",
    "collar": "#1F2228",
    "red": "#9E3227",
    "red_dark": "#7A241C",
    "eye": "#2E2116",
    "eye_light": "#FFF4E2",
    "boot": "#23262D",
    "trim": "#C9A24A",
}

MATERIALS = {}


def srgb_to_linear(hex_color):
    """把 `#RRGGBB` 从 sRGB 转到 Blender 节点使用的线性色。"""
    value = hex_color.lstrip("#")
    channels = [int(value[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    linear = []
    for channel in channels:
        if channel <= 0.04045:
            linear.append(channel / 12.92)
        else:
            linear.append(((channel + 0.055) / 1.055) ** 2.4)
    return tuple(linear) + (1.0,)


def get_material(key):
    """按键名取材质，首次调用时创建 Principled BSDF 节点与视口颜色。"""
    if key in MATERIALS:
        return MATERIALS[key]
    color = srgb_to_linear(PALETTE[key])
    material = bpy.data.materials.new(name=f"Cangwu_{key}")
    material.use_nodes = True
    material.diffuse_color = color  # Workbench 预览用
    node = material.node_tree.nodes.get("Principled BSDF")
    node.inputs["Base Color"].default_value = color
    node.inputs["Roughness"].default_value = 0.62
    node.inputs["Metallic"].default_value = 0.0
    MATERIALS[key] = material
    return material


# ---------------------------------------------------------------------------
# 基础几何构建
# ---------------------------------------------------------------------------

PARTS = []


def _finish(obj, material, smooth):
    """统一收尾：赋材质、设置着色方式、记录到部件列表。"""
    obj.data.materials.append(get_material(material))
    for polygon in obj.data.polygons:
        polygon.use_smooth = smooth
    PARTS.append(obj)
    return obj


def add_sphere(name, location, scale, material, segments=20, rings=10, smooth=True):
    """添加椭球（Q 版头、拳头等）；scale 为各轴半径。"""
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments, ring_count=rings, radius=1.0, location=location
    )
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return _finish(obj, material, smooth)


def add_box(name, location, scale, material, rotation=(0.0, 0.0, 0.0), smooth=False):
    """添加立方体；scale 为各轴**完整边长**（内部按 size=1 的 cube，半长 = scale/2）。"""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    obj.rotation_euler = rotation
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return _finish(obj, material, smooth)


def add_rounded_box(name, location, size, material, bevel=0.10, segments=6, smooth=True):
    """添加圆角方块（Q 版方块头/发帽）。

    size 为完整边长；bevel 为倒角宽度（米），需小于最短边的一半；
    segments 越大越圆润，6 段可在低模下保持平滑轮廓。
    """
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    modifier = obj.modifiers.new("RoundCorners", "BEVEL")
    modifier.width = bevel
    modifier.segments = segments
    modifier.limit_method = "ANGLE"
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    return _finish(obj, material, smooth)


def add_hair_shell(name, location, size, material, bevel, segments,
                   cutter_location, cutter_size):
    """用与头同形的圆角方块做发壳，再用布尔差集切出脸部开口。

    这样发壳与头轮廓贴合，不会看起来像一顶独立戴上的帽子。
    cutter_* 描述脸部开口的方块（完整边长）。
    """
    shell = add_rounded_box(
        name, location, size, material, bevel=bevel, segments=segments, smooth=True
    )
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=cutter_location)
    cutter = bpy.context.active_object
    cutter.scale = cutter_size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    modifier = shell.modifiers.new("FaceOpening", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.object = cutter
    bpy.context.view_layer.objects.active = shell
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    return shell


def add_cone(name, radius_bottom, radius_top, depth, location, material,
             rotation=(0.0, 0.0, 0.0), vertices=12, smooth=False, flatten=1.0):
    """添加圆台/圆锥，用于袍身、袖子、腿、刘海和呆毛。

    flatten 用于压扁 Y 轴（小于 1 时压扁），把圆锥变成扁发绳。
    """
    bpy.ops.mesh.primitive_cone_add(
        vertices=vertices,
        radius1=radius_bottom,
        radius2=radius_top,
        depth=depth,
        location=location,
    )
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (1.0, flatten, 1.0)
    obj.rotation_euler = rotation
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return _finish(obj, material, smooth)


# ---------------------------------------------------------------------------
# 角色组装
# ---------------------------------------------------------------------------


def build_character():
    """按「靴子 → 腿 → 袍身 → 领襟 → 腰带 → 手臂 → 头 → 头发 → 五官」的顺序组装。"""
    # 靴子与小腿：鞋尖朝 -Y（角色正面），袍摆以下只露小腿
    for side in (-1, 1):
        suffix = "L" if side > 0 else "R"
        add_box(f"Boot.{suffix}", (side * 0.100, -0.030, 0.070), (0.105, 0.165, 0.14), "boot")
        add_cone(
            f"Leg.{suffix}", 0.073, 0.066, 0.21,
            (side * 0.096, 0.0, 0.245), "robe_dark", vertices=10,
        )

    # 上身：上宽下窄的劲装轮廓
    add_cone("Chest", 0.178, 0.208, 0.225, (0.0, 0.0, 0.515), "robe", vertices=10)
    # 下摆：从腰线向外展开，形成道袍剪影
    add_cone("Skirt", 0.238, 0.176, 0.235, (0.0, 0.0, 0.305), "robe", vertices=10)
    # 下摆内衬露出的朱红边
    add_cone("HemTrim", 0.242, 0.232, 0.038, (0.0, 0.0, 0.188), "red_dark", vertices=10)
    # 肩部体块，压住袖根
    for side in (-1, 1):
        add_sphere(
            f"ShoulderPad.{'L' if side > 0 else 'R'}",
            (side * 0.194, -0.006, 0.586), (0.070, 0.074, 0.062), "robe", smooth=False,
        )

    # 交领：两条朱红宽领襟，从双肩斜向胸口中心汇成 V
    for side in (-1, 1):
        suffix = "L" if side > 0 else "R"
        add_box(
            f"Lapel.{suffix}", (side * 0.058, -0.192, 0.552),
            (0.040, 0.028, 0.175), "red",
            rotation=(0.0, side * 0.42, 0.0),
        )
        # 墨色滚边贴在领襟外侧
        add_box(
            f"CollarTrim.{suffix}", (side * 0.106, -0.184, 0.590),
            (0.032, 0.024, 0.110), "collar",
            rotation=(0.0, side * 0.46, 0.0),
        )
    # 右衽竖襟：从 V 底延伸到腰带
    add_box("Placket", (0.030, -0.195, 0.452), (0.048, 0.024, 0.120), "red")

    # 腰带：明显高于袍面的黑色宽腰带 + 腰结 + 垂下的朱红绦带
    add_cone("Belt", 0.216, 0.216, 0.085, (0.0, 0.0, 0.412), "collar", vertices=14)
    add_box("BeltKnot", (0.0, -0.212, 0.412), (0.100, 0.044, 0.090), "collar")
    add_box("Sash", (0.014, -0.216, 0.318), (0.048, 0.020, 0.140), "red_dark")
    add_box("SashTip", (0.014, -0.216, 0.258), (0.060, 0.018, 0.028), "red")

    # 左臂（角色左手，画面右侧）：向前出拳，袖口略向外偏
    add_cone(
        "ArmPunch.Upper", 0.086, 0.070, 0.235,
        (0.232, -0.112, 0.598), "robe",
        rotation=(math.radians(90), 0.0, 0.0), vertices=10,
    )
    # 朱红臂环，帮助在正面视角区分袖子与身体
    add_cone(
        "ArmRing.Punch", 0.072, 0.072, 0.024,
        (0.236, -0.150, 0.594), "red",
        rotation=(math.radians(90), 0.0, 0.0), vertices=10,
    )
    # 朱红袖口
    add_cone(
        "CuffRing.Punch", 0.074, 0.074, 0.028,
        (0.240, -0.238, 0.590), "red",
        rotation=(math.radians(90), 0.0, 0.0), vertices=10,
    )
    # 墨色护腕
    add_cone(
        "Bracer.Punch", 0.062, 0.082, 0.105,
        (0.244, -0.300, 0.587), "robe_dark",
        rotation=(math.radians(90), 0.0, 0.0), vertices=10,
    )
    add_sphere("Fist.Punch", (0.248, -0.382, 0.585), (0.088, 0.082, 0.086), "skin")

    # 右臂：自然下垂并略向外张
    add_cone(
        "ArmIdle.Upper", 0.072, 0.062, 0.205,
        (-0.236, -0.008, 0.492), "robe",
        rotation=(0.0, math.radians(-13), 0.0), vertices=10,
    )
    add_cone(
        "CuffRing.Idle", 0.062, 0.062, 0.026,
        (-0.250, -0.010, 0.392), "red",
        rotation=(0.0, math.radians(-13), 0.0), vertices=10,
    )
    add_cone(
        "Bracer.Idle", 0.060, 0.054, 0.065,
        (-0.258, -0.012, 0.352), "robe_dark",
        rotation=(0.0, math.radians(-13), 0.0), vertices=10,
    )
    add_sphere("Fist.Idle", (-0.266, -0.014, 0.292), (0.062, 0.058, 0.064), "skin")

    # 脖子与头：方块头 + 圆角，符合参考图的 Q 版像素轮廓
    add_cone("Neck", 0.066, 0.060, 0.10, (0.0, 0.0, 0.673), "skin", vertices=10)
    add_rounded_box(
        "Head", (0.0, 0.0, 0.845), (0.520, 0.460, 0.480),
        "skin", bevel=0.110, segments=6,
    )

    # 发壳：与头同形的圆角方块放大 5%，布尔切掉前面的脸部区域
    add_hair_shell(
        "HairShell", (0.0, 0.0, 0.848), (0.548, 0.486, 0.506),
        "hair", bevel=0.115, segments=6,
        cutter_location=(0.0, -0.170, 0.720), cutter_size=(0.580, 0.380, 0.350),
    )
    # 两侧鬓发：细长圆角块，垂到脸颊
    for side in (-1, 1):
        add_rounded_box(
            f"SideHair.{'L' if side > 0 else 'R'}",
            (side * 0.262, 0.030, 0.760), (0.055, 0.095, 0.185),
            "hair_shadow", bevel=0.022, segments=4,
        )
    # 发缾：发际线底部几束短尖角，打破平直
    for index, (x, radius, length, bottom, tilt_z) in enumerate((
        (-0.152, 0.072, 0.052, 0.884, 0.10),
        (0.010, 0.082, 0.062, 0.880, 0.02),
        (0.168, 0.068, 0.048, 0.886, -0.10),
    )):
        add_cone(
            f"Bangs.{index}", radius, 0.006, length,
            (x, -0.243, bottom + length / 2), "hair",
            rotation=(math.radians(190), 0.0, tilt_z),
            vertices=4, flatten=0.34,
        )
    # 两侧垂到脸颊的发缕，强化短发轮廓
    for side in (-1, 1):
        add_cone(
            f"SideLock.{'L' if side > 0 else 'R'}",
            0.048, 0.010, 0.165,
            (side * 0.244, -0.120, 0.798), "hair_shadow",
            rotation=(math.radians(180), 0.0, side * 0.12),
            vertices=4, flatten=0.55,
        )
    # 呆毛：两段略带弯曲
    add_cone(
        "Ahoge", 0.028, 0.014, 0.100,
        (0.006, 0.030, 1.145), "hair",
        rotation=(math.radians(-6), 0.0, math.radians(-4)), vertices=6,
    )
    add_cone(
        "AhogeTip", 0.014, 0.001, 0.130,
        (0.010, 0.022, 1.248), "hair",
        rotation=(math.radians(-10), 0.0, math.radians(-8)), vertices=6,
    )

    # 五官：平面脸易于贴片，眼睛略嵌入方块头
    for side in (-1, 1):
        suffix = "L" if side > 0 else "R"
        add_sphere(
            f"Eye.{suffix}",
            (side * 0.096, -0.222, 0.826), (0.040, 0.022, 0.048),
            "eye", segments=16, rings=10,
        )
        add_sphere(
            f"EyeHighlight.{suffix}",
            (side * 0.107, -0.242, 0.843), (0.011, 0.008, 0.013),
            "eye_light", segments=10, rings=6,
        )
        add_box(
            f"Brow.{suffix}",
            (side * 0.098, -0.226, 0.874), (0.130, 0.026, 0.024),
            "eye", rotation=(0.0, side * 0.30, 0.0),
        )
    add_box("Mouth", (0.0, -0.232, 0.748), (0.046, 0.014, 0.012), "skin_shadow")


# ---------------------------------------------------------------------------
# 合并与导出
# ---------------------------------------------------------------------------


def join_parts(name):
    """把所有部件 join 为单一网格，返回合并后的对象。"""
    bpy.ops.object.select_all(action="DESELECT")
    for part in PARTS:
        part.select_set(True)
    bpy.context.view_layer.objects.active = PARTS[0]
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = name
    merged.data.name = f"{name}Mesh"
    return merged


# ---------------------------------------------------------------------------
# 骨架与蒙皮
# ---------------------------------------------------------------------------

# 骨骼定义：(名称, head, tail, 父骨骼)。坐标为 Blender 世界坐标（米）。
# Q 版拼装模型采用刚性蒙皮：每个部件整体绑定到一根骨骼，形变干净。
RIG_BONES = [
    ("Root", (0.0, 0.0, 0.0), (0.0, 0.0, 0.12), None),
    ("Hips", (0.0, 0.0, 0.30), (0.0, 0.0, 0.42), "Root"),
    ("Spine", (0.0, 0.0, 0.42), (0.0, 0.0, 0.55), "Hips"),
    ("Chest", (0.0, 0.0, 0.55), (0.0, 0.0, 0.68), "Spine"),
    ("Neck", (0.0, 0.0, 0.68), (0.0, 0.0, 0.73), "Chest"),
    ("Head", (0.0, 0.0, 0.73), (0.0, 0.0, 1.08), "Neck"),
    ("Ahoge", (0.0, 0.01, 1.08), (0.01, 0.02, 1.26), "Head"),
    # 左臂：出拳姿势（沿 -Y 前伸）
    ("UpperArm.L", (0.228, 0.0, 0.598), (0.228, -0.22, 0.590), "Chest"),
    ("LowerArm.L", (0.228, -0.22, 0.590), (0.245, -0.34, 0.587), "UpperArm.L"),
    ("Hand.L", (0.245, -0.34, 0.587), (0.250, -0.45, 0.585), "LowerArm.L"),
    # 右臂：自然下垂
    ("UpperArm.R", (-0.236, 0.0, 0.600), (-0.250, -0.01, 0.490), "Chest"),
    ("LowerArm.R", (-0.250, -0.01, 0.490), (-0.258, -0.012, 0.365), "UpperArm.R"),
    ("Hand.R", (-0.258, -0.012, 0.365), (-0.266, -0.014, 0.280), "LowerArm.R"),
    # 双腿
    ("Thigh.L", (0.096, 0.0, 0.30), (0.096, 0.0, 0.16), "Hips"),
    ("Shin.L", (0.096, 0.0, 0.16), (0.096, -0.02, 0.03), "Thigh.L"),
    ("Foot.L", (0.096, -0.02, 0.03), (0.096, -0.15, 0.03), "Shin.L"),
    ("Thigh.R", (-0.096, 0.0, 0.30), (-0.096, 0.0, 0.16), "Hips"),
    ("Shin.R", (-0.096, 0.0, 0.16), (-0.096, -0.02, 0.03), "Thigh.R"),
    ("Foot.R", (-0.096, -0.02, 0.03), (-0.096, -0.15, 0.03), "Shin.R"),
]


def rig_bone_for(part_name):
    """按部件名前缀决定刚性蒙皮骨骼，左右部件看 .L/.R 后缀。"""
    if part_name.startswith("Boot."):
        return "Foot.L" if part_name.endswith(".L") else "Foot.R"
    if part_name.startswith("Leg."):
        return "Shin.L" if part_name.endswith(".L") else "Shin.R"
    if part_name.startswith(("ArmPunch", "ArmRing")):
        return "UpperArm.L"
    if part_name.startswith(("CuffRing.Punch", "Bracer.Punch")):
        return "LowerArm.L"
    if part_name.startswith("Fist.Punch"):
        return "Hand.L"
    if part_name.startswith("ArmIdle"):
        return "UpperArm.R"
    if part_name.startswith(("CuffRing.Idle", "Bracer.Idle")):
        return "LowerArm.R"
    if part_name.startswith("Fist.Idle"):
        return "Hand.R"
    if part_name.startswith(("Skirt", "HemTrim", "Belt", "Sash")):
        return "Hips"
    if part_name.startswith(("Chest", "ShoulderPad", "Lapel", "CollarTrim", "Placket")):
        return "Chest"
    if part_name.startswith("Neck"):
        return "Neck"
    if part_name.startswith("Ahoge"):
        return "Ahoge"
    return "Head"


def assign_rig_weights():
    """join 前给每个部件建同名顶点组并整体赋权重 1（刚性蒙皮）。"""
    for part in PARTS:
        group = part.vertex_groups.new(name=rig_bone_for(part.name))
        group.add(list(range(len(part.data.vertices))), 1.0, "REPLACE")


def build_armature():
    """创建 CangwuRig 骨架，并建立父子骨骼链。"""
    bpy.ops.object.armature_add(enter_editmode=True, location=(0.0, 0.0, 0.0))
    armature = bpy.context.active_object
    armature.name = "CangwuRig"
    armature.data.name = "CangwuArmature"
    for bone in list(armature.data.edit_bones):
        armature.data.edit_bones.remove(bone)
    for name, head, tail, parent in RIG_BONES:
        bone = armature.data.edit_bones.new(name)
        bone.head = head
        bone.tail = tail
        if parent:
            bone.parent = armature.data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def bind_armature(mesh_obj, armature):
    """把合并网格绑定到骨架（保留已有顶点组）。"""
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.parent_set(type="ARMATURE_NAME")


# ---------------------------------------------------------------------------
# 动画
# ---------------------------------------------------------------------------


def key_bone(armature, bone_name, frame, rotation_deg=(0.0, 0.0, 0.0), location=(0.0, 0.0, 0.0)):
    """给姿态骨骼写入关键帧：旋转用角度（度），位移用米。"""
    pose_bone = armature.pose.bones[bone_name]
    pose_bone.rotation_mode = "XYZ"
    pose_bone.rotation_euler = tuple(math.radians(angle) for angle in rotation_deg)
    pose_bone.location = location
    pose_bone.keyframe_insert("rotation_euler", frame=frame)
    pose_bone.keyframe_insert("location", frame=frame)


def stash_action(armature, action, start):
    """把动作推入 NLA 轨道，便于 glTF 导出为独立动画 clip。"""
    track = armature.animation_data.nla_tracks.new()
    track.name = action.name
    strip = track.strips.new(action.name, start, action)
    strip.name = action.name


def build_actions(armature):
    """创建 Idle（呼吸/待机）与 Punch（收拳-出拳）两个动作。"""
    armature.animation_data_create()

    idle = bpy.data.actions.new("Idle")
    idle.use_fake_user = True
    armature.animation_data.action = idle
    for frame, rx in ((1, 0.0), (15, 1.2), (30, 0.0), (45, -0.8), (60, 0.0)):
        key_bone(armature, "Spine", frame, (rx, 0.0, 0.0))
    for frame, ry in ((1, 0.0), (15, 1.5), (30, 0.0), (45, -1.5), (60, 0.0)):
        key_bone(armature, "Head", frame, (0.0, ry, 0.0))
    for frame, rx in ((1, 0.0), (15, 1.0), (45, -1.0), (60, 0.0)):
        key_bone(armature, "UpperArm.R", frame, (rx, 0.0, 0.0))
    for frame, rz in ((1, 0.0), (15, 4.0), (30, 0.0), (45, -4.0), (60, 0.0)):
        key_bone(armature, "Ahoge", frame, (0.0, 0.0, rz))
    stash_action(armature, idle, 1)

    punch = bpy.data.actions.new("Punch")
    punch.use_fake_user = True
    armature.animation_data.action = punch
    for frame, rx, rz in (
        (1, 0.0, 0.0),
        (5, 6.0, -4.0),
        (9, -8.0, 10.0),
        (14, -8.0, 10.0),
        (20, 0.0, 0.0),
        (30, 0.0, 0.0),
    ):
        key_bone(armature, "UpperArm.L", frame, (rx, 0.0, rz))
    for frame, rx in ((1, 0.0), (5, 18.0), (9, 0.0), (14, 2.0), (20, 0.0), (30, 0.0)):
        key_bone(armature, "LowerArm.L", frame, (rx, 0.0, 0.0))
    for frame, rx in ((1, 0.0), (5, 2.0), (9, 7.0), (14, 6.0), (20, 0.0), (30, 0.0)):
        key_bone(armature, "Chest", frame, (rx, 0.0, 0.0))
    for frame, rx in ((1, 0.0), (9, 3.0), (14, 2.0), (20, 0.0), (30, 0.0)):
        key_bone(armature, "Head", frame, (rx, 0.0, 0.0))
    for frame, rz in ((1, 0.0), (5, -8.0), (9, 10.0), (14, 6.0), (20, 0.0), (30, 0.0)):
        key_bone(armature, "Ahoge", frame, (0.0, 0.0, rz))
    stash_action(armature, punch, 1)

    armature.animation_data.action = None
    return {"Idle": idle, "Punch": punch}


def export_glb(path):
    """导出 GLB（glTF 2.0，Y up，带骨骼蒙皮与 NLA 动画）。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=False,
        export_apply=False,
        export_yup=True,
        export_animations=True,
        export_animation_mode="NLA_TRACKS",
        export_cameras=False,
        export_lights=False,
    )


# ---------------------------------------------------------------------------
# 预览渲染（仅用于人工检查，不进入 GLB）
# ---------------------------------------------------------------------------


def look_at(obj, target):
    """让对象（相机/灯）朝向目标点。"""
    from mathutils import Vector

    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def render_preview(path, camera_location, resolution=640):
    """配置相机与三点光，渲染一张 PNG。"""
    scene = bpy.context.scene
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.film_transparent = False
    scene.render.filepath = path

    world = bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = srgb_to_linear("#232932")
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.55
    scene.world = world

    camera_data = bpy.data.cameras.new("PreviewCamera")
    camera = bpy.data.objects.new("PreviewCamera", camera_data)
    scene.collection.objects.link(camera)
    camera_data.lens = 62
    camera.location = camera_location
    look_at(camera, (0.0, 0.0, 0.66))
    scene.camera = camera

    for name, location, energy, size in (
        ("KeyLight", (1.7, -2.2, 2.2), 150.0, 2.2),
        ("FillLight", (-2.1, -1.6, 1.1), 45.0, 2.6),
        ("RimLight", (0.2, 2.2, 1.9), 90.0, 1.8),
    ):
        light_data = bpy.data.lights.new(name, type="AREA")
        light_data.energy = energy
        light_data.size = size
        light = bpy.data.objects.new(name, light_data)
        scene.collection.objects.link(light)
        light.location = location
        look_at(light, (0.0, 0.0, 0.65))

    try:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    except TypeError:
        scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 24

    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.render.render(write_still=True)

    # 清理预览对象，保证后续导出只含角色
    for obj in (camera, *[o for o in scene.collection.objects if o.type == "LIGHT"]):
        bpy.data.objects.remove(obj, do_unlink=True)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def render_action_frame(armature, action_name, frame, path, camera_location):
    """临时激活指定动作并渲染某一帧；渲染前静音 NLA，避免多个动画叠加。"""
    tracks = armature.animation_data.nla_tracks
    previous_mute = [track.mute for track in tracks]
    for track in tracks:
        track.mute = True
    previous_action = armature.animation_data.action
    armature.animation_data.action = bpy.data.actions[action_name]
    bpy.context.scene.frame_set(frame)
    render_preview(path, camera_location)
    armature.animation_data.action = previous_action
    for track, mute in zip(tracks, previous_mute):
        track.mute = mute


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_character()
    assign_rig_weights()
    merged = join_parts("Cangwu")
    armature = build_armature()
    bind_armature(merged, armature)
    build_actions(armature)

    mesh = merged.data
    print(
        f"[build] vertices={len(mesh.vertices)} faces={len(mesh.polygons)} "
        f"materials={len(mesh.materials)} bones={len(armature.data.bones)}"
    )
    dimensions = merged.dimensions
    print(f"[build] dimensions=({dimensions.x:.3f}, {dimensions.y:.3f}, {dimensions.z:.3f})")
    print(f"[build] actions={[action.name for action in bpy.data.actions]}")

    os.makedirs(PREVIEW_DIR, exist_ok=True)
    render_action_frame(
        armature, "Idle", 15,
        os.path.join(PREVIEW_DIR, "cangwu-idle.png"), (0.0, -3.05, 0.90),
    )
    render_action_frame(
        armature, "Punch", 9,
        os.path.join(PREVIEW_DIR, "cangwu-punch.png"), (1.95, -2.35, 1.25),
    )

    export_glb(OUT_GLB)
    print(f"[export] {OUT_GLB} ({os.path.getsize(OUT_GLB)} bytes)")


main()
