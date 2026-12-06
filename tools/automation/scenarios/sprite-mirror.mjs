// A mirrored rotation view has to be mirrored on screen.
//
// Doom stores views 2/8, 3/7 and 4/6 as the *same* picture with the opposite handedness, and
// `spritePlacement` expresses the mirror as a negative `drawWidth` (three's `sprite.scale.x`). The
// upright sprite material used to read its size with `modelWorldMatrix[0].xyz.length()`, which is
// always positive, so the sign was thrown away: every monster walking the other way was drawn with
// its "walking left" frames and the mirror was silently ignored.
//
// The check renders a two-tone sprite offscreen twice — once upright, once with the scale negated —
// and reads the pixels back, so it proves what reaches the frame buffer, not what a material says.
export async function run({ page }) {
  const result = await page.evaluate(`(async () => {
    const THREE = await import('three/webgpu');
    const { UprightSpriteMaterial } = await import('/render.js');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: true });
    await renderer.init();
    // A picture whose left half is red and right half is blue: mirroring swaps the two.
    const canvas = document.createElement('canvas');
    canvas.width = 2; canvas.height = 2;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ff0000'; context.fillRect(0, 0, 1, 2);
    context.fillStyle = '#0000ff'; context.fillRect(1, 0, 1, 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    const material = new UprightSpriteMaterial({ map: texture, sizeAttenuation: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    const scene = new THREE.Scene();
    scene.add(sprite);
    const camera = new THREE.PerspectiveCamera(50, 1, .1, 100);
    camera.position.set(0, 0, 12);
    camera.lookAt(0, 0, 0);
    const size = 32;
    const target = new THREE.RenderTarget(size, size, { type: THREE.UnsignedByteType });
    const halves = async () => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
      let redLeft = 0, blueLeft = 0, redRight = 0, blueRight = 0, drawn = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const at = (y * size + x) * 4;
        if (pixels[at + 3] < 200) continue;
        drawn++;
        if (x < size / 2) { redLeft += pixels[at]; blueLeft += pixels[at + 2]; }
        else { redRight += pixels[at]; blueRight += pixels[at + 2]; }
      }
      return { redLeft, blueLeft, redRight, blueRight, drawn };
    };
    sprite.scale.set(4, 4, 1);
    const upright = await halves();
    sprite.scale.set(-4, 4, 1);
    const mirrored = await halves();
    return { upright, mirrored };
  })()`);
  const { upright, mirrored } = result;
  if (upright.drawn < 64) throw new Error(`the sprite was not drawn (${upright.drawn} solid pixels)`);
  if (!(upright.redLeft > upright.blueLeft * 4 && upright.blueRight > upright.redRight * 4))
    throw new Error(`the picture is not red-then-blue when upright: ${JSON.stringify(upright)}`);
  if (!(mirrored.blueLeft > mirrored.redLeft * 4 && mirrored.redRight > mirrored.blueRight * 4))
    throw new Error(`a negated scale did not mirror the picture: ${JSON.stringify(mirrored)}`);
  return { upright, mirrored };
}
