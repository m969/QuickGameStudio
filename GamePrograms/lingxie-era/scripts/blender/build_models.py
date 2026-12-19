"""
生成《灵械纪元》的程序化 GLB 模型（无外部素材依赖，可重复生成）。

用法（在仓库任意目录执行，Blender 5.x 无头模式）：
  "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe" --background --factory-startup \
      --python GamePrograms/lingxie-era/scripts/blender/build_models.py

输出：
  public/models/player.glb
  public/models/monster-wolf.glb
  public/models/monster-golem.glb
  public/models/monster-wraith.glb
  public/models/monster-boss.glb
  public/models/node-spirit.glb
  public/models/node-rich.glb

约定：
  - Blender 为 Z 向上，角色朝 -Y；glTF 导出自动转成 Y 向上、+Z 朝前（与 render/scene.ts 的模型约定一致）。
  - 模型底面落在 Z=0；怪物与玩家的基础尺寸与程序化几何版本对齐，游戏侧仍用 def.scale 统一缩放。
  - 材质名保留到 glTF：PlayerBody / PlayerGlow 供远端玩家染色；RingA / RingB 节点供场景里做脉冲动画。
"""

from pathlib import Path
import math

import bpy

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "public" / "models"
OUT_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------- 基础工具

def srgb_to_linear(channel: float) -> float:
    c = channel / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(color: str) -> tuple[float, float, float]:
    raw = color.lstrip("#")
    return tuple(srgb_to_linear(int(raw[i : i + 2], 16)) for i in (0, 2, 4))  # type: ignore[return-value]


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(
    name: str,
    color: str,
    metallic: float = 0.0,
    roughness: float = 0.5,
    emission: str | None = None,
    emission_strength: float = 0.0,
):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is None:
        raise RuntimeError("找不到 Principled BSDF 节点")
    bsdf.inputs["Base Color"].default_value = (*hex_linear(color), 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None:
        emission_input = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        if emission_input is not None:
            emission_input.default_value = (*hex_linear(emission), 1.0)
        strength_input = bsdf.inputs.get("Emission Strength")
        if strength_input is not None:
            strength_input.default_value = emission_strength
    return mat


def activate(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def finish(obj, material, smooth: bool = False, bevel: float = 0.0):
    activate(obj)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0.0:
        modifier = obj.modifiers.new("Bevel", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        modifier.limit_method = "ANGLE"
        modifier.angle_limit = math.radians(35)
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    if smooth:
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    obj.data.materials.append(material)
    return obj


def add_box(name, size, loc, material, bevel=0.06, rot=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    local_bevel = min(bevel, min(size) * 0.28) if bevel > 0.0 else 0.0
    return finish(obj, material, smooth=False, bevel=local_bevel)


def add_cone(name, r1, r2, depth, loc, material, vertices=8, rot=(0.0, 0.0, 0.0), smooth=False, bevel=0.0):
    bpy.ops.mesh.primitive_cone_add(
        vertices=vertices,
        radius1=r1,
        radius2=r2,
        depth=depth,
        location=loc,
        rotation=rot,
        end_fill_type="NGON",
    )
    obj = bpy.context.active_object
    obj.name = name
    return finish(obj, material, smooth=smooth, bevel=bevel)


def add_cylinder(name, radius, depth, loc, material, vertices=10, rot=(0.0, 0.0, 0.0), smooth=False, bevel=0.0):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices,
        radius=radius,
        depth=depth,
        location=loc,
        rotation=rot,
        end_fill_type="NGON",
    )
    obj = bpy.context.active_object
    obj.name = name
    return finish(obj, material, smooth=smooth, bevel=bevel)


def add_sphere(name, radius, loc, material, segments=16, rings=10, smooth=True):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=radius, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    return finish(obj, material, smooth=smooth)


def add_ico(name, radius, loc, material, subdivisions=1, smooth=False):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions, radius=radius, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    return finish(obj, material, smooth=smooth)


def add_torus(name, major_radius, minor_radius, loc, material, rot=(0.0, 0.0, 0.0), smooth=True):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major_radius,
        minor_radius=minor_radius,
        major_segments=24,
        minor_segments=8,
        location=loc,
        rotation=rot,
    )
    obj = bpy.context.active_object
    obj.name = name
    return finish(obj, material, smooth=smooth)


def export_model(name: str) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    for obj in meshes:
        obj.select_set(True)
    if meshes:
        bpy.context.view_layer.objects.active = meshes[0]
    path = OUT_DIR / f"{name}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    print(f"exported {path} ({len(meshes)} meshes)")


# ---------------------------------------------------------------- 模型定义

def build_player() -> None:
    reset_scene()
    body = make_material("PlayerBody", "#1f7f96", metallic=0.25, roughness=0.45, emission="#0e4a57", emission_strength=0.6)
    glow = make_material("PlayerGlow", "#4dd0e1", metallic=0.05, roughness=0.3, emission="#4dd0e1", emission_strength=1.9)
    gold = make_material("PlayerGold", "#d8b45c", metallic=0.7, roughness=0.35, emission="#d8b45c", emission_strength=0.25)
    skin = make_material("PlayerSkin", "#e8d6bd", roughness=0.72, metallic=0.0)
    hair = make_material("PlayerHair", "#1c2330", roughness=0.6, metallic=0.05)
    dark = make_material("PlayerDark", "#141f2c", roughness=0.5, metallic=0.35)

    # 道袍（下宽上窄的锥台）
    add_cone("Robe", 0.52, 0.33, 1.05, (0, 0, 0.85), body, vertices=10, smooth=True)
    # 袍摆金边与腰带
    add_torus("Hem", 0.48, 0.035, (0, 0, 0.37), gold)
    add_torus("Belt", 0.36, 0.04, (0, 0, 0.98), gold)
    # 肩部披环（斗篷环）
    add_torus("Mantle", 0.44, 0.07, (0, 0, 1.17), gold)
    # 头、发髻、眼睛
    add_sphere("Head", 0.25, (0, 0, 1.58), skin)
    add_sphere("Hair", 0.265, (0, 0.035, 1.65), hair)
    add_sphere("Bun", 0.11, (0, 0.12, 1.96), hair)
    add_cylinder("Hairpin", 0.018, 0.32, (0, 0.12, 1.96), gold, vertices=6, rot=(0, math.pi / 2, 0))
    add_sphere("EyeL", 0.032, (-0.085, -0.235, 1.61), hair, segments=8, rings=6)
    add_sphere("EyeR", 0.032, (0.085, -0.235, 1.61), hair, segments=8, rings=6)
    # 靴子
    add_box("BootL", (0.18, 0.28, 0.18), (-0.18, -0.05, 0.11), dark, bevel=0.05)
    add_box("BootR", (0.18, 0.28, 0.18), (0.18, -0.05, 0.11), dark, bevel=0.05)
    # 脚底灵能环 + 悬浮核心（灵械师标识）
    add_torus("BaseRing", 0.58, 0.045, (0, 0, 0.06), glow)
    add_ico("Core", 0.14, (0.58, 0, 1.88), gold, subdivisions=1)
    add_torus("CoreRing", 0.2, 0.022, (0.58, 0, 1.88), glow, rot=(math.pi / 2, 0, 0))
    export_model("player")


def build_wolf() -> None:
    reset_scene()
    metal = make_material("WolfMetal", "#5a6478", metallic=0.5, roughness=0.42)
    dark = make_material("WolfDark", "#343d4f", metallic=0.35, roughness=0.5)
    gold = make_material("WolfGold", "#b08b45", metallic=0.55, roughness=0.4)
    eye = make_material("WolfEye", "#ef6f7b", roughness=0.25, emission="#ef6f7b", emission_strength=2.2)

    add_box("Body", (0.95, 0.52, 0.48), (0, 0, 0.62), metal, bevel=0.1)
    add_box("Head", (0.44, 0.42, 0.38), (0, -0.42, 0.84), metal, bevel=0.08)
    add_box("Snout", (0.22, 0.22, 0.16), (0, -0.66, 0.78), dark, bevel=0.05)
    for side in (-1, 1):
        x = side * 0.16
        add_cone(f"Ear{'L' if side < 0 else 'R'}", 0.11, 0.0, 0.22, (x, -0.38, 1.07), dark, vertices=4)
        add_sphere(f"Eye{'L' if side < 0 else 'R'}", 0.065, (side * 0.14, -0.635, 0.89), eye, segments=8, rings=6)
        for front in (-1, 1):
            y = front * 0.18
            add_box(
                f"Leg{side}_{front}",
                (0.15, 0.16, 0.42),
                (side * 0.28, y, 0.22),
                dark,
                bevel=0.04,
            )
    # 尾巴（向后上方翘起）
    add_box("Tail", (0.1, 0.38, 0.1), (0, 0.4, 0.82), metal, bevel=0.04, rot=(0.55, 0, 0))
    # 颈椎金环与背部机关片
    add_torus("Collar", 0.3, 0.035, (0, -0.3, 0.84), gold, rot=(math.pi / 2, 0, 0))
    for index, y in enumerate((-0.12, 0.06, 0.24)):
        add_box(f"Spine{index}", (0.18, 0.09, 0.06), (0, y, 0.89), gold, bevel=0.025)
    export_model("monster-wolf")


def build_golem() -> None:
    reset_scene()
    metal = make_material("GolemMetal", "#8c7450", metallic=0.55, roughness=0.42)
    dark = make_material("GolemDark", "#5a4a34", metallic=0.45, roughness=0.5)
    core = make_material("GolemCore", "#ffd166", roughness=0.25, emission="#ffd166", emission_strength=2.0)
    eye = make_material("GolemEye", "#ef6f7b", roughness=0.25, emission="#ef6f7b", emission_strength=1.9)

    add_box("Body", (0.8, 0.66, 0.95), (0, 0, 0.78), metal, bevel=0.1)
    add_box("Head", (0.42, 0.4, 0.36), (0, 0, 1.42), metal, bevel=0.07)
    add_box("Brow", (0.46, 0.14, 0.1), (0, -0.16, 1.58), dark, bevel=0.03)
    add_box("BackCrest", (0.26, 0.2, 0.44), (0, 0.24, 1.75), dark, bevel=0.06)
    for side in (-1, 1):
        add_sphere(f"Eye{'L' if side < 0 else 'R'}", 0.06, (side * 0.12, -0.205, 1.45), eye, segments=8, rings=6)
        add_box(f"Shoulder{side}", (0.28, 0.4, 0.28), (side * 0.55, 0, 1.12), metal, bevel=0.06)
        add_box(f"Arm{side}", (0.22, 0.24, 0.62), (side * 0.58, 0, 0.66), dark, bevel=0.05)
        add_box(f"Hand{side}", (0.26, 0.28, 0.2), (side * 0.58, -0.02, 0.3), dark, bevel=0.05)
        add_box(f"Leg{side}", (0.26, 0.28, 0.44), (side * 0.22, 0, 0.22), dark, bevel=0.06)
        add_box(f"Knee{side}", (0.3, 0.32, 0.12), (side * 0.22, -0.02, 0.47), metal, bevel=0.03)
    add_sphere("Core", 0.15, (0, -0.34, 0.92), core, segments=14, rings=10)
    add_torus("CoreRing", 0.2, 0.028, (0, -0.35, 0.92), metal, rot=(math.pi / 2, 0, 0))
    add_box("Belt", (0.66, 0.1, 0.1), (0, -0.32, 1.17), dark, bevel=0.03)
    export_model("monster-golem")


def build_wraith() -> None:
    reset_scene()
    body = make_material("WraithBody", "#7d63d8", metallic=0.25, roughness=0.35, emission="#4a357f", emission_strength=0.8)
    glow = make_material("WraithGlow", "#7fe7ff", roughness=0.2, emission="#7fe7ff", emission_strength=2.2)
    ring = make_material("WraithRing", "#7fe7ff", metallic=0.1, roughness=0.3, emission="#7fe7ff", emission_strength=1.5)

    # 八面体：上下两个四棱锥底面相接
    add_cone("BodyUpper", 0.55, 0.0, 0.65, (0, 0, 1.425), body, vertices=4)
    add_cone("BodyLower", 0.0, 0.55, 0.65, (0, 0, 0.775), body, vertices=4)
    add_sphere("Core", 0.18, (0, 0, 1.1), glow, segments=14, rings=10)
    add_torus("RingA", 0.72, 0.045, (0, 0, 0.55), ring)
    add_torus("RingB", 0.62, 0.03, (0, 0, 1.1), ring, rot=(0.9, 0.35, 0.0))
    for side in (-1, 1):
        add_cone(
            f"Shard{side}",
            0.1,
            0.0,
            0.42,
            (side * 0.46, 0.0, 1.55),
            body,
            vertices=4,
            rot=(0, side * 0.45, 0),
        )
    export_model("monster-wraith")


def build_boss() -> None:
    reset_scene()
    body = make_material("BossBody", "#3a3f52", metallic=0.6, roughness=0.4)
    dark = make_material("BossDark", "#242a38", metallic=0.5, roughness=0.5)
    gold = make_material("BossGold", "#d8b45c", metallic=0.7, roughness=0.35, emission="#d8b45c", emission_strength=0.35)
    core = make_material("BossCore", "#ffa94d", roughness=0.22, emission="#ffa94d", emission_strength=2.4)
    eye = make_material("BossEye", "#ef6f7b", roughness=0.22, emission="#ef6f7b", emission_strength=2.2)
    rune = make_material("BossRune", "#b794f6", roughness=0.3, emission="#b794f6", emission_strength=1.4)

    add_box("Body", (1.5, 1.35, 1.25), (0, 0, 1.02), body, bevel=0.16)
    add_box("ChestPlate", (1.0, 0.12, 0.78), (0, -0.66, 1.12), dark, bevel=0.08)
    add_box("Head", (0.64, 0.56, 0.5), (0, -0.05, 1.96), body, bevel=0.1)
    add_box("Pelvis", (0.9, 0.8, 0.35), (0, 0, 0.42), dark, bevel=0.08)
    add_box("Belt", (1.2, 0.1, 0.14), (0, -0.62, 0.78), gold, bevel=0.04)
    for side in (-1, 1):
        add_cone(f"Horn{side}", 0.16, 0.0, 0.55, (side * 0.34, -0.02, 2.35), gold, vertices=4, rot=(0, side * -0.18, 0))
        add_sphere(f"Eye{'L' if side < 0 else 'R'}", 0.075, (side * 0.19, -0.34, 2.0), eye, segments=8, rings=6)
        add_box(f"Leg{side}", (0.48, 0.52, 0.68), (side * 0.48, 0, 0.34), dark, bevel=0.08)
        add_box(f"Arm{side}", (0.36, 0.42, 0.92), (side * 0.96, 0, 1.12), body, bevel=0.08)
        add_box(f"Hand{side}", (0.44, 0.46, 0.32), (side * 0.98, -0.04, 0.54), dark, bevel=0.08)
        add_box(f"Pauldron{side}", (0.55, 0.55, 0.3), (side * 0.92, 0, 1.72), body, bevel=0.1)
        add_cone(f"ShoulderSpike{side}", 0.14, 0.0, 0.52, (side * 0.92, 0, 2.08), gold, vertices=4)
        add_cone(
            f"BackShard{side}",
            0.13,
            0.0,
            0.72,
            (side * 0.42, 0.56, 1.86),
            rune,
            vertices=4,
            rot=(-0.34, side * 0.2, 0),
        )
    add_sphere("Core", 0.32, (0, -0.74, 1.12), core, segments=16, rings=12)
    add_torus("CoreRing", 0.42, 0.05, (0, -0.76, 1.12), gold, rot=(math.pi / 2, 0, 0))
    add_torus("RingA", 1.18, 0.055, (0, 0, 1.22), gold)
    add_torus("RingB", 1.52, 0.05, (0, 0, 1.22), gold)
    export_model("monster-boss")


def build_crystal(name: str, material_name: str, color: str, rich: bool) -> None:
    reset_scene()
    material = make_material(
        material_name,
        color,
        metallic=0.12,
        roughness=0.22,
        emission=color,
        emission_strength=1.8 if rich else 1.6,
    )
    main_r = 0.58 if rich else 0.48
    main_depth = 0.66 if rich else 0.56
    # 主晶体：上下两个四棱锥底面相接（中心位于原点，便于游戏里让整簇自转与浮动）
    add_cone("CrystalUpper", main_r, 0.0, main_depth, (0, 0, main_depth / 2), material, vertices=4)
    add_cone("CrystalLower", 0.0, main_r, main_depth, (0, 0, -main_depth / 2), material, vertices=4, rot=(0, 0, math.pi / 4))
    # 侧边碎晶
    shards = [
        (0.38, 0.0, -0.08, 0.2, 0.5),
        (-0.36, 0.12, 0.04, 0.18, 0.44),
        (0.08, -0.36, -0.12, 0.16, 0.4),
    ]
    if rich:
        shards.append((-0.3, -0.26, -0.14, 0.16, 0.42))
    for index, (x, y, z, radius, height) in enumerate(shards):
        add_cone(f"Shard{index}", radius, 0.0, height, (x, y, z), material, vertices=4, rot=(0.18, 0.22, index * 0.7))
    if rich:
        add_torus("Halo", 0.52, 0.03, (0, 0, 0), material, rot=(math.pi / 2, 0.0, 0.0))
    export_model(name)


def main() -> None:
    build_player()
    build_wolf()
    build_golem()
    build_wraith()
    build_boss()
    build_crystal("node-spirit", "CrystalSpirit", "#4dd0e1", rich=False)
    build_crystal("node-rich", "CrystalRich", "#d8b45c", rich=True)
    print("all models exported to", OUT_DIR)


if __name__ == "__main__":
    main()
