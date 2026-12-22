#!/usr/bin/env python3
"""Create the files the end-to-end tests feed to the simulated camera (test/fixtures/, not committed).

Needs: pip install scikit-image pillow qrcode   and   ffmpeg on the PATH.
The photos are scikit-image's bundled sample images; nothing is downloaded by this script.
"""
import os
import subprocess

import qrcode
from PIL import Image
from skimage import data

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(out, exist_ok=True)

# A person (for Portrait / Cinematic), a scene with nobody in it, and an ordinary photo.
for name in ("astronaut", "rocket", "coffee"):
    Image.fromarray(getattr(data, name)()).save(os.path.join(out, name + ".png"))

# The QR code the scanner test expects.
qrcode.make("https://example.com/hello?x=1", box_size=10, border=4).convert("RGB").save(os.path.join(out, "qr.png"))

# A two-second clip with sound, standing in for a video handed back by the system camera.
subprocess.run(
    [
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        os.path.join(out, "clip.mp4"),
    ],
    check=True,
)
print("fixtures written to", out)
