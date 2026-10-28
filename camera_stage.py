"""Experimental, deterministic mannequin renderer. Independent of Camera Angle.

Depth is inverse camera-space depth (near=white, background=black).
Ellipsoid intersections are rendered in strips to bound CPU memory usage.
"""
import asyncio
import base64
import io
import math

import numpy as np
from PIL import Image


DEFAULTS = dict(width=832, height=1024, pose="standing", azimuth=0.0,
                elevation=0.0, subject_rotation=0.0, framing="full body",
                zoom=1.0, subject_x=0.0, subject_y=0.0, roll=0.0, fov=40.0,
                floor="off")
FRAMING = ("full body", "cowboy shot", "upper body", "close-up", "wide shot")


def settings(values):
    result = dict(DEFAULTS)
    for key in result:
        if key in values:
            result[key] = values[key]
    for name, limits in {"width": (64, 2048), "height": (64, 2048),
                         "azimuth": (-180, 180), "elevation": (-85, 85),
                         "subject_rotation": (-180, 180), "zoom": (.25, 4),
                         "subject_x": (-1, 1), "subject_y": (-1, 1),
                         "roll": (-60, 60), "fov": (15, 90)}.items():
        value = float(result[name])
        if not math.isfinite(value):
            raise ValueError(f"Invalid {name}")
        result[name] = max(limits[0], min(limits[1], value))
    for name in ("width", "height"):
        result[name] = int(result[name])
    for name, choices in {"pose": ("standing", "seated", "kneeling"),
                          "framing": FRAMING, "floor": ("on", "off")}.items():
        if result[name] not in choices:
            raise ValueError(f"Invalid {name}")
    return result


def mannequin(pose):
    """Y up, face towards +Z. Anatomical left is +X."""
    hip_y = {"standing": .94, "seated": .54, "kneeling": .61}[pose]
    parts = []

    def ellipsoid(center, radii, basis=None):
        parts.append((np.array(center), np.array(radii), np.eye(3) if basis is None else basis))

    def limb(a, b, radius, end_radius=None):
        a, b = np.array(a), np.array(b)
        delta = b - a
        axis = delta / np.linalg.norm(delta)
        reference = np.array([0., 0., 1.]) if abs(axis[2]) < .9 else np.array([1., 0., 0.])
        right = np.cross(axis, reference)
        right /= np.linalg.norm(right)
        basis = np.column_stack((right, axis, np.cross(right, axis)))
        # Overlapping short volumes keep joints connected. A single stretched
        # ellipsoid narrows to a point at each joint and suggests atrophied limbs.
        end_radius = radius if end_radius is None else end_radius
        length = np.linalg.norm(delta)
        # Tapered capsule: continuous conical side and rounded endpoints.
        # A four-component radius descriptor identifies the conical section.
        ellipsoid((a + b) / 2, [radius, length / 2, end_radius, 0], basis)
        ellipsoid(a, [radius] * 3)
        ellipsoid(b, [end_radius] * 3)

    ellipsoid([0, hip_y, 0], [.17, .18, .12])
    ellipsoid([0, hip_y + .18, 0], [.16, .23, .115])
    ellipsoid([0, hip_y + .36, 0], [.21, .21, .12])
    ellipsoid([0, hip_y + .57, 0], [.06, .09, .06])
    head_y = hip_y + .735
    ellipsoid([0, head_y, 0], [.10, .135, .105])
    # Nose makes front/back orientation visible in both depth and preview.
    ellipsoid([0, head_y - .008, .103], [.015, .024, .025])
    for side in (-1, 1):
        shoulder = [side * .195, hip_y + .43, 0]
        if pose == "standing":
            elbow = [side * .26, hip_y + .16, .015]
            hand = [side * .29, hip_y - .13, .035]
            knee = [side * .12, .52, .02]
            ankle = [side * .13, .105, 0]
        elif pose == "seated":
            elbow = [side * .29, hip_y + .20, .12]
            hand = [side * .22, hip_y + .04, .36]
            knee = [side * .20, .51, .43]
            ankle = [side * .20, .105, .45]
        else:
            elbow = [side * .29, hip_y + .20, .06]
            hand = [side * .22, hip_y - .03, .20]
            knee = [side * .17, .12, .25]
            ankle = [side * .18, .085, -.24]
        limb(shoulder, elbow, .065, .045)
        limb(elbow, hand, .048, .032)
        ellipsoid([hand[0], hand[1] - .035, hand[2]], [.043, .075, .032])
        limb([side * .10, hip_y - .03, 0], knee, .09, .060)
        limb(knee, ankle, .060, .037)
        ellipsoid([ankle[0], .055, ankle[2] + .055], [.057, .05, .115])
    return parts, head_y + .135


def render_scene(**values):
    s = settings(values)
    width, height = s["width"], s["height"]
    parts, top = mannequin(s["pose"])
    # Framing crops actual geometry; zoom operates independently from FOV.
    view_height, target_y = {
        "full body": (top * 1.17, top * .5),
        "cowboy shot": (top * .82, top * .64),
        "upper body": (top * .61, top * .73),
        "close-up": (.55, top - .20),
        "wide shot": (top * 2.2, top * .5),
    }[s["framing"]]
    tangent = math.tan(math.radians(s["fov"]) / 2)
    distance = view_height / (2 * tangent * s["zoom"])
    az, el, roll, turn = map(math.radians, (s["azimuth"], s["elevation"], s["roll"], s["subject_rotation"]))
    outward = np.array([math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)])
    origin = np.array([0., target_y, 0.]) + distance * outward
    forward = -outward
    right = np.cross(forward, [0., 1., 0.]); right /= np.linalg.norm(right)
    up = np.cross(right, forward)
    right, up = right * math.cos(roll) + up * math.sin(roll), up * math.cos(roll) - right * math.sin(roll)
    rotation = np.array([[math.cos(turn), 0, math.sin(turn)], [0, 1, 0], [-math.sin(turn), 0, math.cos(turn)]])
    parts = [(rotation @ c, radii, rotation @ basis) for c, radii, basis in parts]
    depth = np.zeros((height, width), dtype=np.float32)
    mask = np.zeros_like(depth)
    preview = np.full((height, width, 3), [.105, .115, .13], dtype=np.float32)
    near, far = max(.05, distance - top), distance + top * 2
    light = np.array([-.4, .8, .55]); light /= np.linalg.norm(light)
    xs = ((np.arange(width) + .5) / width * 2 - 1 - s["subject_x"]) * (width / height) * tangent
    for start in range(0, height, 48):
        stop = min(height, start + 48)
        ys = (1 - (np.arange(start, stop) + .5) / height * 2 - s["subject_y"]) * tangent
        rays = forward + xs[None, :, None] * right + ys[:, None, None] * up
        hit = np.full((stop - start, width), np.inf)
        normals = np.zeros((*hit.shape, 3))
        subject = np.zeros(hit.shape, dtype=bool)
        for center, radii, basis in parts:
            cone = len(radii) == 4
            if cone:
                local_origin = (origin - center) @ basis
                local_rays = rays @ basis
                slope = (radii[2] - radii[0]) / (2 * radii[1])
                middle = (radii[0] + radii[2]) / 2
                radius_at_origin = middle + slope * local_origin[1]
                aa = local_rays[..., 0]**2 + local_rays[..., 2]**2 - (slope * local_rays[..., 1])**2
                bb = local_rays[..., 0]*local_origin[0] + local_rays[..., 2]*local_origin[2] - radius_at_origin*slope*local_rays[..., 1]
                cc = local_origin[0]**2 + local_origin[2]**2 - radius_at_origin**2
            else:
                local_origin = ((origin - center) @ basis) / radii
                local_rays = (rays @ basis) / radii
                aa = np.sum(local_rays * local_rays, axis=-1)
                bb = np.sum(local_rays * local_origin, axis=-1)
                cc = np.sum(local_origin * local_origin) - 1
            disc = bb * bb - aa * cc
            roots = np.sqrt(np.maximum(disc, 0))
            denominator = np.where(np.abs(aa) > 1e-12, aa, 1e-12)
            first, second = (-bb - roots) / denominator, (-bb + roots) / denominator
            first, second = np.minimum(first, second), np.maximum(first, second)
            if cone:
                first = np.where(np.abs(local_origin[1] + first * local_rays[..., 1]) <= radii[1], first, np.inf)
                second = np.where(np.abs(local_origin[1] + second * local_rays[..., 1]) <= radii[1], second, np.inf)
            t = np.minimum(np.where(first > .025, first, np.inf), np.where(second > .025, second, np.inf))
            valid = (disc >= 0) & (t > .025) & (t < hit)
            if not valid.any():
                continue
            points = local_origin + t[valid, None] * local_rays[valid]
            if cone:
                normal = points.copy()
                normal[:, 1] = -slope * (middle + slope * points[:, 1])
                normal = normal @ basis.T
            else:
                normal = (points / radii) @ basis.T
            normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
            normals[valid] = normal
            hit[valid] = t[valid]
            subject[valid] = True
        if s["floor"] == "on":
            plane = np.divide(-origin[1], rays[..., 1], out=np.full(hit.shape, np.inf), where=np.abs(rays[..., 1]) > 1e-8)
            valid = (plane > .025) & (plane < hit) & (plane < far)
            hit[valid] = plane[valid]; normals[valid] = [0, 1, 0]; subject[valid] = False
        valid = np.isfinite(hit)
        # Rays have forward component 1: intersection t is camera-space Z.
        depth[start:stop][valid] = np.clip((1 / hit[valid] - 1 / far) / (1 / near - 1 / far), 0, 1)
        shade = .32 + .68 * np.maximum(normals @ light, 0)
        color = np.where(subject[..., None], np.array([.56, .72, .83]), np.array([.37, .39, .42]))
        preview[start:stop][valid] = (color * shade[..., None])[valid]
        mask[start:stop] = subject
    # Normalize visible foreground depth for the conditioning image.
    maximum = depth.max()
    if maximum > 0:
        depth /= maximum
    return np.repeat(depth[..., None], 3, axis=-1), preview, mask


class CameraStage:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "width": ("INT", {"default": 832, "min": 64, "max": 2048, "step": 16}),
            "height": ("INT", {"default": 1024, "min": 64, "max": 2048, "step": 16}),
            "pose": (["standing", "seated", "kneeling"],),
            "azimuth": ("FLOAT", {"default": 0, "min": -180, "max": 180, "step": 10}),
            "elevation": ("FLOAT", {"default": 0, "min": -85, "max": 85, "step": 10}),
            "subject_rotation": ("FLOAT", {"default": 0, "min": -180, "max": 180, "step": 10}),
            "framing": (list(FRAMING),),
            "zoom": ("FLOAT", {"default": 1, "min": .25, "max": 4, "step": .05}),
            "subject_x": ("FLOAT", {"default": 0, "min": -1, "max": 1, "step": .01}),
            "subject_y": ("FLOAT", {"default": 0, "min": -1, "max": 1, "step": .01}),
            "roll": ("FLOAT", {"default": 0, "min": -60, "max": 60, "step": 10}),
            "fov": ("FLOAT", {"default": 40, "min": 15, "max": 90, "step": 10}),
            "floor": (["off", "on"],),
        }}

    RETURN_TYPES = ("IMAGE", "IMAGE", "MASK", "INT", "INT")
    RETURN_NAMES = ("depth", "preview", "subject_mask", "width", "height")
    FUNCTION = "render"
    CATEGORY = "YP Utils/Experimental"
    DESCRIPTION = "Experimental 3D framing stage. Connect depth to a compatible Depth ControlNet. Preview alone does not control generation."

    def render(self, **values):
        import torch
        s = settings(values)
        return (*tuple(torch.from_numpy(a.copy()).unsqueeze(0) for a in render_scene(**s)),
                s["width"], s["height"])


class ApplyCameraStage:
    """Use registered upstream nodes; no global model patching in YP Utils."""
    @classmethod
    def INPUT_TYPES(cls):
        import folder_paths
        return {"required": {
            "model": ("MODEL",), "positive": ("CONDITIONING",),
            "negative": ("CONDITIONING",), "vae": ("VAE",), "depth": ("IMAGE",),
            "controlnet": (folder_paths.get_filename_list("controlnet"),
                           {"default": "anima-vace-depth.safetensors"}),
            "strength": ("FLOAT", {"default": .8, "min": 0, "max": 2, "step": .05}),
            "start_percent": ("FLOAT", {"default": 0, "min": 0, "max": 1, "step": .01}),
            "end_percent": ("FLOAT", {"default": .85, "min": 0, "max": 1, "step": .01}),
        }, "optional": {
            "control_mode": (["soft", "direct"], {"default": "soft",
                "tooltip": "soft: caps strength at 0.5 and ends by 65% to leave later steps free for anatomy and detail. direct: uses your values unchanged."}),
        }}

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    RETURN_NAMES = ("positive", "negative")
    FUNCTION = "apply"
    CATEGORY = "YP Utils/Experimental"
    DESCRIPTION = "Apply Anima VACE Depth with block remapping. Requires Advanced-ControlNet (Anima fork) and Anima-Remap. Connect the same model and VAE used by your sampler."

    def apply(self, model, positive, negative, vae, depth, controlnet, strength, start_percent, end_percent, control_mode="soft"):
        if strength == 0:
            return positive, negative
        if not 0 <= start_percent < end_percent <= 1:
            raise ValueError("Camera Stage: start_percent must be smaller than end_percent")
        if control_mode == "soft":
            strength = min(strength, .5)
            end_percent = min(end_percent, .65)
            if start_percent >= end_percent:
                raise ValueError("Camera Stage soft mode: start_percent must be below 0.65; use direct for late control")
        import nodes
        ids = ("ACN_ControlNetLoaderAdvanced", "AnimaVACEControlNetRemap", "ACN_AdvancedControlNetApply_v2")
        missing = [name for name in ids if name not in nodes.NODE_CLASS_MAPPINGS]
        if missing:
            raise RuntimeError("Camera Stage: restart ComfyUI after installing the Anima Advanced-ControlNet fork and Anima-Remap. Missing: " + ", ".join(missing))
        loader, remapper, apply = (nodes.NODE_CLASS_MAPPINGS[name] for name in ids)
        loaded = loader.execute(cnet=controlnet).args[0]
        mapped = remapper().remap(loaded, model, auto_remap=True)[0]
        result = apply.execute(positive=positive, negative=negative, control_net=mapped,
                               image=depth, strength=strength, start_percent=start_percent,
                               end_percent=end_percent, vae_optional=vae)
        return tuple(result.args[:2])


def register_stage_routes(server):
    from aiohttp import web
    lock = asyncio.Lock()

    @server.routes.post("/yp-utils/camera-stage/preview")
    async def preview(request):
        try:
            values = settings(await request.json())
        except (ValueError, TypeError, OverflowError):
            raise web.HTTPBadRequest(text="Invalid stage settings")
        scale = 320 / max(values["width"], values["height"])
        values["width"] = max(64, round(values["width"] * scale))
        values["height"] = max(64, round(values["height"] * scale))

        def encode():
            depth, shaded, _ = render_scene(**values)
            encoded = []
            for pixels in (shaded, depth):
                buffer = io.BytesIO()
                Image.fromarray(np.uint8(np.clip(pixels, 0, 1) * 255)).save(buffer, format="PNG")
                encoded.append("data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"))
            return dict(preview=encoded[0], depth=encoded[1])

        async with lock:
            result = await asyncio.to_thread(encode)
        return web.json_response(result)
