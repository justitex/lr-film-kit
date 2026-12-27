// Live camera-profile preview: draws the RawTherapee neutral base (linear
// ProPhoto with the sRGB curve, rendered one stop dark) through the white
// balance matrix and a profile's 3D LUT. Exposure is applied in linear light before the look, in the same order
// as RawTherapee, so profile tone curves react to exposure like the final render.

import { buildPortraitRegions } from './portrait-regions.js?v=6';
import { portraitRadiusScale } from './portrait-smoothing-math.js';

const VERTEX_SHADER = `#version 300 es
in vec2 position;
out vec2 uv;
void main() {
  uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D base;
uniform sampler3D lut;
uniform sampler3D beforeLut;
uniform sampler2D portraitPersonMask;
uniform float gain;
uniform float beforeGain;
uniform float lutSize;
uniform float beforeLutSize;
uniform mat3 whiteBalance;
// Pixels with dot(splitLine.xy, uv) + splitLine.z < 0 show the unedited look.
uniform vec3 splitLine;
uniform int clipping;
uniform float portraitAmount;
uniform int portraitEllipseCount;
uniform vec4 portraitEllipses[24];
uniform int portraitSegmentCount;
uniform vec4 portraitSegments[24];
uniform float portraitSegmentRadii[24];
uniform int portraitExclusionCount;
uniform vec4 portraitExclusions[8];
uniform vec2 baseTexel;
uniform float portraitRadiusScale;
uniform int portraitHasPersonMask;
uniform int portraitShowMask;
// AI 局部遮罩 (D-108)：最多 3 層，權重已在 JS 羽化／反轉；公式與 local-adjust.js 相同。
uniform sampler2D localMask0;
uniform sampler2D localMask1;
uniform sampler2D localMask2;
uniform int localCount;
uniform vec4 localA[3];
uniform vec4 localB[3];
uniform int localOverlay;
uniform float clarityRadius;
uniform int clarityNeeded;
in vec2 uv;
out vec4 color;
vec3 decodeSrgb(vec3 value) {
  return mix(value / 12.92, pow((value + 0.055) / 1.055, vec3(2.4)), step(0.04045, value));
}
vec3 encodeSrgb(vec3 value) {
  value = clamp(value, 0.0, 1.0);
  return mix(value * 12.92, 1.055 * pow(value, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, value));
}
vec3 lookup(sampler3D table, float size, vec3 linear) {
  vec3 coordinate = encodeSrgb(linear) * ((size - 1.0) / size) + 0.5 / size;
  return texture(table, coordinate).rgb;
}
vec3 editedAt(vec2 coordinate) {
  vec3 scene = decodeSrgb(texture(base, clamp(coordinate, vec2(0.0), vec2(1.0))).rgb);
  return lookup(lut, lutSize, whiteBalance * scene * gain);
}
float portraitRegionWeight(vec2 coordinate) {
  float weight = 0.0;
  for (int index = 0; index < 24; index += 1) {
    if (index >= portraitEllipseCount) break;
    vec4 ellipse = portraitEllipses[index];
    vec2 center = ellipse.xy;
    vec2 radius = max(ellipse.zw, vec2(0.001));
    float distanceSquared = dot((coordinate - center) / radius, (coordinate - center) / radius);
    weight = max(weight, 1.0 - smoothstep(0.78, 1.0, distanceSquared));
  }
  for (int index = 0; index < 24; index += 1) {
    if (index >= portraitSegmentCount) break;
    vec4 segment = portraitSegments[index];
    vec2 delta = segment.zw - segment.xy;
    float projection = clamp(dot(coordinate - segment.xy, delta) / max(dot(delta, delta), 0.0000001), 0.0, 1.0);
    float distanceToSegment = length(coordinate - (segment.xy + projection * delta));
    float radius = max(portraitSegmentRadii[index], 0.001);
    weight = max(weight, 1.0 - smoothstep(radius * 0.72, radius, distanceToSegment));
  }
  return weight;
}
float portraitExclusionWeight(vec2 coordinate) {
  float weight = 0.0;
  for (int index = 0; index < 8; index += 1) {
    if (index >= portraitExclusionCount) break;
    vec4 ellipse = portraitExclusions[index];
    vec2 radius = max(ellipse.zw, vec2(0.001));
    float distanceSquared = dot((coordinate - ellipse.xy) / radius, (coordinate - ellipse.xy) / radius);
    weight = max(weight, 1.0 - smoothstep(0.78, 1.0, distanceSquared));
  }
  return weight;
}
float skinWeight(vec3 rgb) {
  float cb = -0.168736 * rgb.r - 0.331264 * rgb.g + 0.5 * rgb.b + 0.5;
  float cr = 0.5 * rgb.r - 0.418688 * rgb.g - 0.081312 * rgb.b + 0.5;
  float y = dot(rgb, vec3(0.299, 0.587, 0.114));
  float cbBand = smoothstep(0.26, 0.31, cb) * (1.0 - smoothstep(0.54, 0.59, cb));
  float crBand = smoothstep(0.45, 0.50, cr) * (1.0 - smoothstep(0.71, 0.76, cr));
  return cbBand * crBand * smoothstep(0.12, 0.22, y);
}
vec3 portraitSmooth(vec2 coordinate, vec3 center) {
  float radius = mix(3.0, 7.0, portraitAmount) * portraitRadiusScale;
  vec2 stepSize = baseTexel * radius;
  vec2 offsets[8] = vec2[8](
    vec2(-1.0, 0.0), vec2(1.0, 0.0), vec2(0.0, -1.0), vec2(0.0, 1.0),
    vec2(-0.7, -0.7), vec2(0.7, -0.7), vec2(-0.7, 0.7), vec2(0.7, 0.7)
  );
  vec3 total = center * 2.0;
  float totalWeight = 2.0;
  for (int index = 0; index < 8; index += 1) {
    vec3 sampleColor = editedAt(coordinate + offsets[index] * stepSize);
    vec3 difference = sampleColor - center;
    float rangeWeight = exp(-dot(difference, difference) * mix(90.0, 38.0, portraitAmount));
    total += sampleColor * rangeWeight;
    totalWeight += rangeWeight;
  }
  return total / totalWeight;
}
float lumaOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float blurredLuma(vec2 coordinate) {
  vec2 stepSize = baseTexel * clarityRadius;
  float total = 0.0;
  for (int ring = 1; ring <= 2; ring += 1) {
    float scale = float(ring) * 0.5;
    for (int k = 0; k < 8; k += 1) {
      float angle = float(k) * 0.785398 + float(ring) * 0.3927;
      total += lumaOf(editedAt(coordinate + vec2(cos(angle), sin(angle)) * stepSize * scale));
    }
  }
  return total / 16.0;
}
vec3 localAdjust(vec3 c, vec4 a, vec4 b, float blurLuma) {
  vec3 lin = decodeSrgb(c) * exp2(a.x);
  float warm = b.x / 100.0 * 0.22;
  float magenta = b.y / 100.0 * 0.18;
  lin *= vec3(1.0 + warm, 1.0 - magenta, 1.0 - warm);
  vec3 s = encodeSrgb(lin);
  float y0 = lumaOf(s);
  float y = y0;
  float sh = a.w / 100.0;
  float hi = a.z / 100.0;
  float shadowWeight = 1.0 - smoothstep(0.0, 0.55, y);
  float highlightWeight = smoothstep(0.45, 1.0, y);
  y += sh * 0.4 * shadowWeight * (sh > 0.0 ? 1.0 - y : y);
  y += hi * 0.4 * highlightWeight * (hi > 0.0 ? 1.0 - y : y);
  y = 0.5 + (y - 0.5) * (1.0 + a.y / 100.0 * 0.6);
  y += (b.w / 100.0) * 0.8 * (y0 - blurLuma) * 4.0 * y0 * (1.0 - y0);
  y = clamp(y, 0.0, 1.0);
  s = y0 > 0.0001 ? s * (y / y0) : vec3(y);
  float yc = lumaOf(s);
  s = vec3(yc) + (s - vec3(yc)) * (1.0 + b.z / 100.0);
  return clamp(s, 0.0, 1.0);
}
vec3 applyLocalMasks(vec3 rgb, vec2 coordinate) {
  if (localCount == 0) return rgb;
  float blurLuma = clarityNeeded == 1 ? blurredLuma(coordinate) : lumaOf(rgb);
  float overlayWeight = 1.0;
  float w0 = localCount > 0 ? texture(localMask0, coordinate).r : 0.0;
  float w1 = localCount > 1 ? texture(localMask1, coordinate).r : 0.0;
  float w2 = localCount > 2 ? texture(localMask2, coordinate).r : 0.0;
  if (w0 > 0.002) rgb = mix(rgb, localAdjust(rgb, localA[0], localB[0], blurLuma), w0);
  if (w1 > 0.002) rgb = mix(rgb, localAdjust(rgb, localA[1], localB[1], blurLuma), w1);
  if (w2 > 0.002) rgb = mix(rgb, localAdjust(rgb, localA[2], localB[2], blurLuma), w2);
  if (localOverlay == 0) overlayWeight = w0;
  else if (localOverlay == 1) overlayWeight = w1;
  else if (localOverlay == 2) overlayWeight = w2;
  // Preview-only tint on what the selected mask leaves out; never reaches exports.
  if (localOverlay >= 0) rgb = mix(rgb, vec3(0.92, 0.12, 0.12), (1.0 - overlayWeight) * 0.45);
  return rgb;
}
void main() {
  vec3 scene = decodeSrgb(texture(base, uv).rgb);
  bool before = dot(splitLine.xy, uv) + splitLine.z < 0.0;
  vec3 rgb = before
    ? lookup(beforeLut, beforeLutSize, scene * beforeGain)
    : lookup(lut, lutSize, whiteBalance * scene * gain);
  if (!before && portraitAmount > 0.0 && (portraitEllipseCount > 0 || portraitSegmentCount > 0)) {
    float personWeight = portraitHasPersonMask == 1 ? texture(portraitPersonMask, uv).r : 1.0;
    float coverage = portraitRegionWeight(uv) * (1.0 - portraitExclusionWeight(uv)) * personWeight * skinWeight(rgb);
    float mask = coverage * portraitAmount * 0.72;
    if (mask > 0.001) rgb = mix(rgb, portraitSmooth(uv, rgb), mask);
    // Preview-only tint showing where smoothing acts; never reaches exports.
    if (portraitShowMask == 1) rgb = mix(rgb, vec3(1.0, 0.15, 0.55), clamp(coverage, 0.0, 1.0) * 0.6);
  }
  if (!before) rgb = applyLocalMasks(rgb, uv);
  if (clipping == 1) {
    if (max(rgb.r, max(rgb.g, rgb.b)) >= 0.996) rgb = vec3(1.0, 0.15, 0.1);
    else if (max(rgb.r, max(rgb.g, rgb.b)) <= 0.004) rgb = vec3(0.1, 0.35, 1.0);
  }
  color = vec4(rgb, 1.0);
}`;

// The base is rendered at -1 EV to keep highlight headroom.
const BASE_EXPOSURE = -1;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? 'shader compile failed');
  }
  return shader;
}

export class LookPreview {
  constructor(canvas) {
    this.canvas = canvas;
    // preserveDrawingBuffer lets the histogram read the rendered frame.
    this.gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true,
    });
    if (!this.gl) return;
    const { gl } = this;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link failed');
    this.program = program;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(program, 'base'), 0);
    gl.uniform1i(gl.getUniformLocation(program, 'lut'), 1);
    gl.uniform1i(gl.getUniformLocation(program, 'beforeLut'), 2);
    gl.uniform1i(gl.getUniformLocation(program, 'portraitPersonMask'), 3);
    gl.uniform1i(gl.getUniformLocation(program, 'localMask0'), 4);
    gl.uniform1i(gl.getUniformLocation(program, 'localMask1'), 5);
    gl.uniform1i(gl.getUniformLocation(program, 'localMask2'), 6);
    this.uniforms = {
      gain: gl.getUniformLocation(program, 'gain'),
      lutSize: gl.getUniformLocation(program, 'lutSize'),
      whiteBalance: gl.getUniformLocation(program, 'whiteBalance'),
      beforeGain: gl.getUniformLocation(program, 'beforeGain'),
      beforeLutSize: gl.getUniformLocation(program, 'beforeLutSize'),
      splitLine: gl.getUniformLocation(program, 'splitLine'),
      clipping: gl.getUniformLocation(program, 'clipping'),
      portraitAmount: gl.getUniformLocation(program, 'portraitAmount'),
      portraitEllipseCount: gl.getUniformLocation(program, 'portraitEllipseCount'),
      portraitEllipses: gl.getUniformLocation(program, 'portraitEllipses[0]'),
      portraitSegmentCount: gl.getUniformLocation(program, 'portraitSegmentCount'),
      portraitSegments: gl.getUniformLocation(program, 'portraitSegments[0]'),
      portraitSegmentRadii: gl.getUniformLocation(program, 'portraitSegmentRadii[0]'),
      portraitExclusionCount: gl.getUniformLocation(program, 'portraitExclusionCount'),
      portraitExclusions: gl.getUniformLocation(program, 'portraitExclusions[0]'),
      baseTexel: gl.getUniformLocation(program, 'baseTexel'),
      portraitRadiusScale: gl.getUniformLocation(program, 'portraitRadiusScale'),
      portraitHasPersonMask: gl.getUniformLocation(program, 'portraitHasPersonMask'),
      portraitShowMask: gl.getUniformLocation(program, 'portraitShowMask'),
      localCount: gl.getUniformLocation(program, 'localCount'),
      localA: gl.getUniformLocation(program, 'localA[0]'),
      localB: gl.getUniformLocation(program, 'localB[0]'),
      localOverlay: gl.getUniformLocation(program, 'localOverlay'),
      clarityRadius: gl.getUniformLocation(program, 'clarityRadius'),
      clarityNeeded: gl.getUniformLocation(program, 'clarityNeeded'),
    };
    this.beforeLutTexture = gl.createTexture();
    this.hasBeforeLut = false;
    this.setSplit(null);
    this.setClipping(false);
    this.setPortraitSmoothing(0, []);
    this.setWhiteBalance([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.baseTexture = gl.createTexture();
    this.lutTexture = gl.createTexture();
    this.personMaskTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.personMaskTexture);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    for (const parameter of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, parameter, gl.CLAMP_TO_EDGE);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.uniform1i(this.uniforms.portraitHasPersonMask, 0);
    this.localTextures = [0, 1, 2].map((index) => {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE4 + index);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
      for (const parameter of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, parameter, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return texture;
    });
    this.localLayerTextures = [null, null, null];
    gl.uniform1i(this.uniforms.localCount, 0);
    gl.uniform1i(this.uniforms.localOverlay, -1);
    gl.uniform1i(this.uniforms.clarityNeeded, 0);
    this.hasBase = false;
    this.hasLut = false;
    this.exposure = 0;
  }

  get supported() {
    return Boolean(this.gl);
  }

  get ready() {
    return this.supported && this.hasBase && this.hasLut;
  }

  setBase(bitmap) {
    const { gl } = this;
    this.canvas.width = bitmap.width;
    this.canvas.height = bitmap.height;
    gl.viewport(0, 0, bitmap.width, bitmap.height);
    gl.uniform2f(this.uniforms.baseTexel, 1 / bitmap.width, 1 / bitmap.height);
    gl.uniform1f(this.uniforms.portraitRadiusScale, portraitRadiusScale(bitmap.width, bitmap.height));
    gl.uniform1f(this.uniforms.clarityRadius, Math.max(2, Math.round(Math.min(bitmap.width, bitmap.height) * 0.012)));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.baseTexture);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.hasBase = true;
    this.draw();
  }

  setLut(data, size, { before = false } = {}) {
    const { gl } = this;
    gl.activeTexture(before ? gl.TEXTURE2 : gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, before ? this.beforeLutTexture : this.lutTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const parameter of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) {
      gl.texParameteri(gl.TEXTURE_3D, parameter, gl.CLAMP_TO_EDGE);
    }
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (before) {
      gl.uniform1f(this.uniforms.beforeLutSize, size);
      this.hasBeforeLut = true;
    } else {
      gl.uniform1f(this.uniforms.lutSize, size);
      this.hasLut = true;
    }
    this.draw();
  }

  /** Row-major 3×3 matrix applied to the linear ProPhoto base (white balance). */
  setWhiteBalance(matrix) {
    this.gl.uniformMatrix3fv(this.uniforms.whiteBalance, true, new Float32Array(matrix));
    this.draw();
  }

  /**
   * Shows the unedited look on one side of a line given in texture
   * coordinates (uv, y down) as {a, b, c}: before where a·u + b·v + c < 0.
   * null shows the edit everywhere; 'all' shows the unedited look everywhere.
   */
  setSplit(line) {
    const value = line === 'all' ? [0, 0, -1] : line ? [line.a, line.b, line.c] : [0, 0, 1];
    if (line && !this.hasBeforeLut) return;
    this.gl.uniform3f(this.uniforms.splitLine, ...value);
    this.draw();
  }

  setClipping(active) {
    this.gl.uniform1i(this.uniforms.clipping, active ? 1 : 0);
    this.draw();
  }

  setExposure(exposure) {
    this.exposure = exposure;
    this.draw();
  }

  setPortraitSmoothing(amount, faces = [], bodies = [], areas = ['face']) {
    const regions = buildPortraitRegions(faces, bodies, areas);
    const ellipseValues = new Float32Array(24 * 4);
    regions.ellipses.forEach((ellipse, index) => {
      ellipseValues.set([ellipse.cx, ellipse.cy, ellipse.rx, ellipse.ry], index * 4);
    });
    const segmentValues = new Float32Array(24 * 4);
    const segmentRadii = new Float32Array(24);
    regions.segments.forEach((segment, index) => {
      segmentValues.set([segment.x1, segment.y1, segment.x2, segment.y2], index * 4);
      segmentRadii[index] = segment.radius;
    });
    const exclusionValues = new Float32Array(8 * 4);
    regions.exclusions.forEach((ellipse, index) => {
      exclusionValues.set([ellipse.cx, ellipse.cy, ellipse.rx, ellipse.ry], index * 4);
    });
    this.gl.uniform1f(this.uniforms.portraitAmount, Math.max(0, Math.min(100, Number(amount) || 0)) / 100);
    this.gl.uniform1i(this.uniforms.portraitEllipseCount, regions.ellipses.length);
    this.gl.uniform4fv(this.uniforms.portraitEllipses, ellipseValues);
    this.gl.uniform1i(this.uniforms.portraitSegmentCount, regions.segments.length);
    this.gl.uniform4fv(this.uniforms.portraitSegments, segmentValues);
    this.gl.uniform1fv(this.uniforms.portraitSegmentRadii, segmentRadii);
    this.gl.uniform1i(this.uniforms.portraitExclusionCount, regions.exclusions.length);
    this.gl.uniform4fv(this.uniforms.portraitExclusions, exclusionValues);
    this.draw();
  }

  setPortraitMaskOverlay(show) {
    this.gl.uniform1i(this.uniforms.portraitShowMask, show ? 1 : 0);
    this.draw();
  }

  setPersonMask(bitmap = null) {
    const { gl } = this;
    if (!bitmap) {
      gl.uniform1i(this.uniforms.portraitHasPersonMask, 0);
      this.draw();
      return;
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.personMaskTexture);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.uniform1i(this.uniforms.portraitHasPersonMask, 1);
    this.draw();
  }

  /**
   * AI 局部遮罩 (D-108). layers: [{ key, weights: Uint8Array, width, height, adjust }]
   * (up to 3, weights already feathered/inverted); overlay: index of the layer
   * whose selection is tinted, or -1.
   */
  setLocalMasks(layers = [], overlay = -1) {
    const { gl } = this;
    const used = layers.slice(0, 3);
    const a = new Float32Array(12);
    const b = new Float32Array(12);
    used.forEach((layer, index) => {
      if (this.localLayerTextures[index] !== layer.key) {
        gl.activeTexture(gl.TEXTURE4 + index);
        gl.bindTexture(gl.TEXTURE_2D, this.localTextures[index]);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, layer.width, layer.height, 0, gl.RED, gl.UNSIGNED_BYTE, layer.weights);
        this.localLayerTextures[index] = layer.key;
      }
      const adjust = layer.adjust;
      a.set([adjust.exposure, adjust.contrast, adjust.highlights, adjust.shadows], index * 4);
      b.set([adjust.temperature, adjust.tint, adjust.saturation, adjust.clarity], index * 4);
    });
    gl.uniform1i(this.uniforms.localCount, used.length);
    gl.uniform4fv(this.uniforms.localA, a);
    gl.uniform4fv(this.uniforms.localB, b);
    gl.uniform1i(this.uniforms.localOverlay, overlay < used.length ? overlay : -1);
    gl.uniform1i(this.uniforms.clarityNeeded, used.some((layer) => Number(layer.adjust.clarity) !== 0) ? 1 : 0);
    this.draw();
  }

  clear() {
    this.hasBase = false;
    this.hasLut = false;
    this.hasBeforeLut = false;
    this.gl.uniform1i(this.uniforms.portraitHasPersonMask, 0);
    this.gl.uniform1i(this.uniforms.localCount, 0);
    this.gl.uniform1i(this.uniforms.localOverlay, -1);
  }

  draw() {
    if (!this.ready) return;
    const { gl } = this;
    gl.uniform1f(this.uniforms.gain, 2 ** (this.exposure - BASE_EXPOSURE));
    gl.uniform1f(this.uniforms.beforeGain, 2 ** -BASE_EXPOSURE);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
