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

  clear() {
    this.hasBase = false;
    this.hasLut = false;
    this.hasBeforeLut = false;
    this.gl.uniform1i(this.uniforms.portraitHasPersonMask, 0);
  }

  draw() {
    if (!this.ready) return;
    const { gl } = this;
    gl.uniform1f(this.uniforms.gain, 2 ** (this.exposure - BASE_EXPOSURE));
    gl.uniform1f(this.uniforms.beforeGain, 2 ** -BASE_EXPOSURE);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
