import { float, texture, textureLevel, vec2 } from 'three/tsl';

// Simulation targets are addressed in bottom-up water coordinates on both backends.
function coordinates(source, point) {
  return source.isRenderTargetTexture ? vec2(point.x, float(1).sub(point.y)) : point;
}

export function sampleWaterField(source, point) {
  return texture(source, coordinates(source, point));
}

export function sampleWaterFieldLevel(source, point, level = 0) {
  return textureLevel(source, coordinates(source, point), level);
}
