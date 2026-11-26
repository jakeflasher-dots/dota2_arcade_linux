"""GPU & Hyprland/Wayland environment configuration for Source 2 Dota 2 and Proton Workshop Tools.

Specifically tuned for hybrid AMD iGPU (display `card1`) + NVIDIA discrete GPU (`card2`, e.g. RTX 5060)
laptops running CachyOS + Hyprland (`xwayland.force_zero_scaling = true`).
"""
from __future__ import annotations

import functools
import os
from pathlib import Path
import shutil
import subprocess

VULKAN_ICD_DIR = Path("/usr/share/vulkan/icd.d")
NVIDIA_ICD = VULKAN_ICD_DIR / "nvidia_icd.json"
RADEON_ICD = VULKAN_ICD_DIR / "radeon_icd.json"

# Host variables that MUST NOT leak into Proton's Python launcher or Windows Qt5 Workshop Tools:
PROTON_ENV_SCRUB = (
    "PYTHONPATH",
    "PYTHONHOME",
    "QT_QPA_PLATFORM",
    "QT_PLUGIN_PATH",
    "QT_STYLE_OVERRIDE",
    "QT_QPA_PLATFORMTHEME",
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
)


@functools.lru_cache(maxsize=1)
def detect_gpus() -> dict[str, bool]:
    """Detect available NVIDIA and AMD Vulkan ICDs / drivers on the host."""
    has_nvidia = NVIDIA_ICD.is_file() and (
        shutil.which("nvidia-smi") is not None or Path("/proc/driver/nvidia/version").exists()
    )
    has_amd = RADEON_ICD.is_file()
    return {"nvidia": has_nvidia, "amd": has_amd, "hybrid": has_nvidia and has_amd}


def is_hyprland() -> bool:
    return bool(os.environ.get("HYPRLAND_INSTANCE_SIGNATURE")) or (
        "hyprland" in os.environ.get("XDG_CURRENT_DESKTOP", "").lower()
    )


def scrub_for_proton(env: dict[str, str]) -> dict[str, str]:
    """Remove host Python & Wayland Qt variables that break Proton or Windows Qt5 (`Qt5Widgets.dll`)."""
    out = {k: v for k, v in env.items() if k not in PROTON_ENV_SCRUB}
    if env.get("APPIMAGE"):
        out.pop("LD_LIBRARY_PATH", None)
    return out


def apply_gpu_env(
    env: dict[str, str],
    gpu: str = "auto",
    *,
    headless: bool = False,
    for_proton: bool = False,
    ui_scale: float | None = None,
) -> dict[str, str]:
    """Return a copy of `env` with Vulkan / GLX / DXVK GPU selection & Hyprland variables set.

    Important on hybrid AMD-display + NVIDIA-dGPU laptops:
    We use `__NV_PRIME_RENDER_OFFLOAD=1` + `__VK_LAYER_NV_optimus=NVIDIA_only` + `DXVK_FILTER_DEVICE_NAME`
    (matching `/usr/bin/prime-run`) rather than setting `VK_DRIVER_FILES=nvidia_icd.json` on GUI apps,
    because XWayland is driven by the AMD iGPU and PRIME presentation needs the Optimus layer path.
    """
    out = scrub_for_proton(env) if for_proton else dict(env)

    gpus = detect_gpus()
    choice = gpu
    if choice == "auto":
        choice = "nvidia" if gpus["nvidia"] else ("amd" if gpus["amd"] else "host")

    if choice == "nvidia" and gpus["nvidia"]:
        if not headless:
            out["__NV_PRIME_RENDER_OFFLOAD"] = "1"
            out["__NV_PRIME_RENDER_OFFLOAD_PROVIDER"] = "NVIDIA-G0"
            out["__VK_LAYER_NV_optimus"] = "NVIDIA_only"
            out["__GLX_VENDOR_LIBRARY_NAME"] = "nvidia"
        out["DXVK_FILTER_DEVICE_NAME"] = "NVIDIA"
        out["VKD3D_FILTER_DEVICE_NAME"] = "NVIDIA"
    elif choice == "amd" and gpus["amd"]:
        out["DRI_PRIME"] = "0"
        out["__GLX_VENDOR_LIBRARY_NAME"] = "mesa"
        out["DXVK_FILTER_DEVICE_NAME"] = "RADV"
        out["VKD3D_FILTER_DEVICE_NAME"] = "RADV"
        if headless and RADEON_ICD.is_file():
            out["VK_DRIVER_FILES"] = str(RADEON_ICD)
        out.pop("__NV_PRIME_RENDER_OFFLOAD", None)
        out.pop("__VK_LAYER_NV_optimus", None)

    if not headless and is_hyprland():
        out.setdefault("SDL_VIDEO_MINIMIZE_ON_FOCUS_LOSS", "0")
        if for_proton:
            if ui_scale and ui_scale > 1.0:
                # Keep Hammer Qt5 multi-viewport child windows on winex11.drv (XWayland) with HiDPI scale:
                out["PROTON_ENABLE_WAYLAND"] = "0"
                out.setdefault("QT_SCALE_FACTOR", f"{ui_scale:g}")
            else:
                out.setdefault("PROTON_ENABLE_WAYLAND", "0")

    return out


def hyprland_summary() -> dict[str, str]:
    """Collect active Hyprland session & GPU metadata for `arcade doctor`."""
    gpus = detect_gpus()
    info = {
        "compositor": "Hyprland" if is_hyprland() else os.environ.get("XDG_CURRENT_DESKTOP", "unknown"),
        "wayland_display": os.environ.get("WAYLAND_DISPLAY", ""),
        "xwayland_display": os.environ.get("DISPLAY", ""),
        "nvidia_available": str(gpus["nvidia"]),
        "amd_available": str(gpus["amd"]),
        "hybrid_gpu": str(gpus["hybrid"]),
    }
    if shutil.which("hyprctl") and is_hyprland():
        try:
            res = subprocess.run(["hyprctl", "version"], capture_output=True, text=True, timeout=3)
            first = res.stdout.splitlines()[0] if res.stdout else ""
            if first:
                info["hyprland_version"] = first.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return info
