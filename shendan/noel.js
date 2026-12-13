(() => {
  'use strict';

  const canvas = document.getElementById('scene');
  const fallbackEl = document.getElementById('fallback');
  const titleOverlayEl = document.getElementById('title-overlay');
  const titleCnEl = document.getElementById('title-cn');
  const controlsEl = document.getElementById('controls');
  const btnReplay = document.getElementById('btn-replay');
  const btnFirework = document.getElementById('btn-firework');
  const btnMusic = document.getElementById('btn-music');
  const btnFullscreen = document.getElementById('btn-fullscreen');

  const urlParams = new URLSearchParams(window.location.search);
  const customSub = urlParams.get('text');
  if (customSub && customSub.trim()) {
    titleCnEl.textContent = customSub.trim().slice(0, 32);
  }

  const gl =
    canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' }) ||
    canvas.getContext('webgl', { antialias: true, alpha: false, powerPreference: 'high-performance' });

  if (!gl) {
    fallbackEl.hidden = false;
    return;
  }

  // ---------- 数学工具与伪随机 ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = mulberry32(20261213);

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad * 0.5);
    const nf = 1.0 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ]);
  }

  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0];
    let zy = eye[1] - target[1];
    let zz = eye[2] - target[2];
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1
    ]);
  }

  function mat4Multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  // ---------- Shader 编译 ----------
  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('Shader compile failed: ' + info);
    }
    return sh;
  }

  function createProgram(vsSrc, fsSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error('Program link failed: ' + info);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  function makeBuffer(data, usage = gl.STATIC_DRAW) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    return buf;
  }

  const quadBuf = makeBuffer(new Float32Array([
    -1, -1,  1, -1, -1,  1,
    -1,  1,  1, -1,  1,  1
  ]));

  const QUAD_VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // 1. 深邃夜空背景（极细星辰 + 极柔和暖雾）
  const BACKDROP_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform vec2 uRes;

    float hash(vec2 p) {
      p = fract(p * vec2(127.1, 311.7));
      p += dot(p, p + 34.5);
      return fract(p.x * p.y);
    }

    void main() {
      vec2 uv = vUv;
      vec3 col = mix(vec3(0.012, 0.016, 0.026), vec3(0.006, 0.008, 0.014), smoothstep(0.0, 0.85, uv.y));
      // 极微弱的景深暗金散景光斑（复刻视频背景中的柔和远景光晕）
      vec2 c1 = uv - vec2(0.16, 0.82);
      vec2 c2 = uv - vec2(0.84, 0.76);
      col += vec3(0.045, 0.036, 0.018) * exp(-dot(c1, c1) * 18.0);
      col += vec3(0.038, 0.032, 0.018) * exp(-dot(c2, c2) * 22.0);

      // 细微远景背景星点
      vec2 grid = floor(gl_FragCoord.xy * 0.32);
      float s = hash(grid);
      if (s > 0.9965) {
        vec2 f = fract(gl_FragCoord.xy * 0.32) - 0.5;
        float tw = 0.45 + 0.55 * sin(uTime * (1.4 + fract(s * 57.3) * 2.5) + s * 62.8);
        float star = smoothstep(0.26, 0.02, length(f)) * tw * smoothstep(0.28, 0.65, uv.y);
        col += vec3(0.88, 0.94, 1.0) * star * 0.48;
      }
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // 2. 实体 3D 霜雪翡翠松枝 Shader（支持自底向上升起 + 锯齿状羽状松针细节）
  const FROND_VS = `
    precision highp float;
    attribute vec3 aPos;
    attribute vec3 aUvH;  // x = u (0..1 along branch), y = v (-1..1 across), z = heightNorm (0..1)
    attribute float aShade;

    uniform mat4 uViewProj;
    uniform float uTime;
    uniform float uTreeRise;  // 0..1 树体升起展开进度
    uniform float uTreeSpin;

    varying vec3 vUvH;
    varying float vShade;
    varying float vVis;

    mat2 rot2(float a) {
      float c = cos(a), s = sin(a);
      return mat2(c, -s, s, c);
    }

    void main() {
      float hNorm = aUvH.z;
      float localP = smoothstep(hNorm * 0.68, hNorm * 0.68 + 0.32, uTreeRise);
      float ease = localP * localP * (3.0 - 2.0 * localP);

      vec3 p = aPos;
      // 未展开时略微下沉收拢，升起时自然舒展
      p.xz *= mix(0.22, 1.0, ease);
      p.y -= (1.0 - ease) * 0.72;
      // 柔和微风摇曳
      p.x += sin(uTime * 1.1 + hNorm * 8.0 + aPos.z * 2.0) * 0.015 * aUvH.x;
      p.xz = rot2(uTreeSpin) * p.xz;

      vUvH = aUvH;
      vShade = aShade;
      vVis = ease;
      gl_Position = uViewProj * vec4(p, 1.0);
    }
  `;

  const FROND_FS = `
    precision highp float;
    varying vec3 vUvH;
    varying float vShade;
    varying float vVis;
    uniform float uFrostBoost; // 拉远全景时霜雪银青光泽更晶莹

    void main() {
      if (vVis <= 0.02) discard;
      float u = vUvH.x;
      float av = abs(vUvH.y);

      // 树干模式 (vShade < -0.5)
      if (vShade < -0.5) {
        vec3 bark = mix(vec3(0.05, 0.07, 0.08), vec3(0.11, 0.14, 0.14), 0.5 + 0.5 * vUvH.y);
        gl_FragColor = vec4(bark * vVis, 1.0);
        return;
      }

      // 程序化羽状松针锯齿轮廓：中轴厚实，两侧呈鱼骨形针叶分叉
      float taper = (1.0 - u * 0.82) * (0.28 + 0.72 * smoothstep(0.0, 0.16, u));
      float needles = 0.42 + 0.58 * abs(sin(u * 29.0 - av * 8.5));
      float outline = taper * needles;
      if (av > outline) discard;

      // 浓郁翡翠青绿 -> 冰海绿松石 -> 枝梢微霜银青（保留层间明暗立体对比）
      vec3 deepTeal = vec3(0.025, 0.15, 0.18);
      vec3 midTeal  = vec3(0.095, 0.44, 0.47);
      vec3 frostTip = vec3(0.45, 0.82, 0.84);

      float edgeFrost = smoothstep(outline * 0.58, outline, av) * 0.36 + pow(u, 2.2) * 0.48;
      vec3 col = mix(deepTeal, midTeal, clamp(vShade * 0.58 + u * 0.42, 0.0, 1.0));
      col = mix(col, frostTip, clamp(edgeFrost * (0.42 + 0.24 * uFrostBoost), 0.0, 0.75));

      // 层间阴影与受光渐变，突出树冠体积感
      col *= (0.48 + 0.48 * vShade + 0.16 * vUvH.z);
      gl_FragColor = vec4(col * vVis, 1.0);
    }
  `;

  // 3. 3层同心彩色粒子星海 + 树身闪粉 + 8芒巨星 + 漫天散景雪花 主粒子 Shader
  // kind:
  //   0 = 地面 3 色同心星海 (内圈香槟金 / 中圈玫瑰粉 / 外圈冰海蓝)
  //   1 = 树体冰霜微晶 & 彩色装饰灯珠
  //   2 = 树身金色螺旋光带闪粉
  //   3 = 璀璨 8 芒星芒大星斑（香槟金 / 玫瑰粉 / 钻石白）
  //   4 = 树顶星环冠冕环绕星尘
  //   5 = 漫天飘雪 & 柔焦大散景
  const PARTICLE_VS = `
    precision highp float;
    attribute vec3 aPos;
    attribute vec3 aColor;
    attribute vec4 aMeta; // x=size, y=kind, z=phase, w=extra

    uniform mat4 uViewProj;
    uniform float uTime;
    uniform float uDpr;
    uniform float uResY;
    uniform float uSeaP;      // 0..1 粒子星海涌现
    uniform float uSeaSurge;  // 0..1 场景2海面耀光浪潮
    uniform float uTreeRise;  // 0..1 树体升起
    uniform float uRibbonP;   // 0..1 金色螺旋流光带展开
    uniform float uCrownP;    // 0..1 树顶星环冠冕点亮
    uniform float uTreeSpin;

    varying float vKind;
    varying float vAlpha;
    varying float vTwinkle;
    varying vec3 vColor;

    mat2 rot2(float a) {
      float c = cos(a), s = sin(a);
      return mat2(c, -s, s, c);
    }

    void main() {
      float size = aMeta.x;
      float kind = aMeta.y;
      float phase = aMeta.z;
      float extra = aMeta.w;
      vKind = kind;

      vec3 pos = aPos;
      vec3 col = aColor;
      float alpha = 0.0;

      // 0) 3色同心粒子海洋（金 -> 粉 -> 蓝）
      if (abs(kind - 0.0) < 0.25) {
        float r = extra;
        float angSpin = uTime * (0.045 + 0.04 / (1.0 + r * 0.35));
        pos.xz = rot2(angSpin) * pos.xz;
        // 柔和的同心波浪起伏
        float wave = sin(r * 2.4 - uTime * 1.15 + phase * 3.14) * 0.075;
        // 环与环交界处隆起明亮光脊（复刻 frame_06-09 清晰的三重波纹分界）
        float crest1 = exp(-pow((r - 3.05) * 2.6, 2.0));
        float crest2 = exp(-pow((r - 5.45) * 2.2, 2.0));
        float crest3 = exp(-pow((r - 7.65) * 1.8, 2.0));
        float crest = max(crest1, max(crest2 * 0.85, crest3 * 0.72));
        pos.y += wave + crest * 0.16;

        // 场景2 (frame_02) 白金浪潮横扫涌动
        float surgeWave = exp(-pow((r - (1.0 + uSeaSurge * 7.0)) * 0.85, 2.0)) * sin(uSeaSurge * 3.14159);
        pos.y += surgeWave * 0.34;
        col = mix(col, vec3(1.0, 0.96, 0.86), clamp(crest * 0.62 + surgeWave * 0.85, 0.0, 1.0));

        float radialAppear = smoothstep(r * 0.065, r * 0.065 + 0.36, uSeaP * 1.25);
        alpha = radialAppear * (0.58 + 0.42 * crest + 0.52 * surgeWave);
        size *= (1.0 + crest * 0.38 + surgeWave * 0.45);
      }
      // 1) 树身霜雪微晶 & 彩灯珠
      else if (abs(kind - 1.0) < 0.25) {
        float hNorm = extra;
        float lp = smoothstep(hNorm * 0.68, hNorm * 0.68 + 0.32, uTreeRise);
        float ease = lp * lp * (3.0 - 2.0 * lp);
        pos.xz *= mix(0.25, 1.0, ease);
        pos.y -= (1.0 - ease) * 0.65;
        pos.xz = rot2(uTreeSpin) * pos.xz;
        alpha = ease * 0.56;
      }
      // 2) 缠绕树身的香槟金螺旋流光粉尘
      else if (abs(kind - 2.0) < 0.25) {
        float h = extra;
        float traced = smoothstep(h * 0.82, h * 0.82 + 0.18, uRibbonP);
        pos.xz = rot2(uTreeSpin - uTime * 0.12) * pos.xz;
        float flow = 0.68 + 0.32 * sin(h * 22.0 - uTime * 3.2 + phase * 6.28);
        alpha = traced * flow * 0.78;
      }
      // 3) 璀璨 8 芒星斑大星光（金/粉/钻石白）
      else if (abs(kind - 3.0) < 0.25) {
        float hNorm = extra;
        float lp = smoothstep(hNorm * 0.70, hNorm * 0.70 + 0.30, uTreeRise);
        pos.xz = rot2(uTreeSpin) * pos.xz;
        pos.y += sin(uTime * 1.3 + phase * 10.0) * 0.03;
        // 星光有节奏地闪烁绽放
        float blink = pow(0.5 + 0.5 * sin(uTime * (1.8 + phase * 2.4) + phase * 37.0), 1.4);
        alpha = lp * (0.48 + 0.78 * blink);
        size *= (0.85 + 0.48 * blink);
      }
      // 4) 树顶星环冠冕环绕粉金星尘
      else if (abs(kind - 4.0) < 0.25) {
        vec3 local = pos - vec3(0.0, 2.74, 0.0);
        local.xz = rot2(uTime * 0.75 + extra) * local.xz;
        local.xy = rot2(0.32 * sin(uTime * 0.45)) * local.xy;
        pos = local + vec3(0.0, 2.74, 0.0);
        alpha = uCrownP * 0.78;
      }
      // 5) 漫天飘雪 & 柔和远景大散景
      else if (abs(kind - 5.0) < 0.25) {
        float fall = 0.10 + phase * 0.16;
        pos.y = mod(pos.y - uTime * fall + 4.8, 9.6) - 4.8;
        pos.x += sin(uTime * (0.32 + phase * 0.35) + phase * 19.0) * 0.26;
        pos.z += cos(uTime * (0.28 + phase * 0.30) + phase * 13.0) * 0.22;
        alpha = (extra > 0.5 ? 0.18 : 0.42) * smoothstep(0.0, 2.0, uTime);
      }

      float tw = 0.68 + 0.32 * sin(uTime * (2.2 + phase * 4.2) + phase * 41.0);
      vTwinkle = tw;
      vColor = col;
      vAlpha = alpha;

      vec4 clip = uViewProj * vec4(pos, 1.0);
      gl_Position = clip;

      float dist = max(1.6, clip.w);
      float pt = size * (uResY * 0.0014) * uDpr * (9.2 / dist);
      float maxPt = abs(kind - 3.0) < 0.25 ? 128.0 * uDpr : (abs(kind - 5.0) < 0.25 ? 24.0 * uDpr : 22.0 * uDpr);
      gl_PointSize = clamp(pt * (0.9 + 0.18 * tw), 1.2, maxPt);
    }
  `;

  const PARTICLE_FS = `
    precision highp float;
    varying float vKind;
    varying float vAlpha;
    varying float vTwinkle;
    varying vec3 vColor;

    void main() {
      if (vAlpha <= 0.003) discard;
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float r = sqrt(r2);

      float shape = 0.0;
      // 3) 标志性锐利 8 芒星芒耀斑（纤细修长十字主芒 + 45°斜向副芒 + 炽热星心）
      if (abs(vKind - 3.0) < 0.25) {
        float core = exp(-r2 * 36.0) * 1.85;
        float halo = exp(-r * 4.5) * 0.40;
        float spH = exp(-abs(p.y) * 44.0) * exp(-abs(p.x) * 1.25);
        float spV = exp(-abs(p.x) * 44.0) * exp(-abs(p.y) * 1.25);
        vec2 dp = vec2(p.x + p.y, p.x - p.y) * 0.70710678;
        float d1 = exp(-abs(dp.y) * 48.0) * exp(-abs(dp.x) * 2.4);
        float d2 = exp(-abs(dp.x) * 48.0) * exp(-abs(dp.y) * 2.4);
        shape = core + halo + (spH + spV) * 1.18 + (d1 + d2) * 0.72;
      }
      // 5) 柔和散景雪花
      else if (abs(vKind - 5.0) < 0.25) {
        shape = smoothstep(1.0, 0.18, r) * 0.72 + exp(-r2 * 7.0) * 0.35;
      }
      // 0) 粒子星海：晶莹圆润闪片感
      else if (abs(vKind - 0.0) < 0.25) {
        shape = smoothstep(1.0, 0.22, r) * 0.85 + exp(-r2 * 10.0) * 0.55;
      }
      // 其他星尘 / 彩灯珠 / 光带闪粉
      else {
        shape = exp(-r2 * 10.5) * 1.15 + exp(-r * 3.2) * 0.42;
      }

      float intensity = shape * vAlpha * vTwinkle;
      vec3 outCol = vColor * intensity;
      // 8 芒星核心偏炽白
      if (abs(vKind - 3.0) < 0.25) {
        outCol += vec3(1.0, 0.98, 0.95) * exp(-r2 * 28.0) * vAlpha * 0.85;
      }
      gl_FragColor = vec4(outCol, intensity);
    }
  `;

  // 4. 发光缎带 / 星环冠冕 / 地面光轨 Mesh Shader
  const RIBBON_VS = `
    precision highp float;
    attribute vec3 aPos;
    attribute vec2 aUv;
    attribute vec3 aCol;

    uniform mat4 uViewProj;
    uniform mat4 uModel;
    uniform float uProgress; // 0..1 沿 uv.x 描摹进度
    uniform float uOpacity;

    varying vec2 vUv;
    varying vec3 vCol;
    varying float vVis;

    void main() {
      vUv = aUv;
      vCol = aCol;
      vVis = smoothstep(aUv.x - 0.03, aUv.x + 0.01, uProgress) * uOpacity;
      gl_Position = uViewProj * (uModel * vec4(aPos, 1.0));
    }
  `;

  const RIBBON_FS = `
    precision highp float;
    varying vec2 vUv;
    varying vec3 vCol;
    varying float vVis;
    uniform float uTime;
    uniform float uClosed; // 1.0 表示闭合光环，0.0 表示开放丝带

    void main() {
      if (vVis <= 0.004) discard;
      float across = abs(vUv.y);
      float core = exp(-across * across * 13.0);
      float aura = exp(-across * 3.0) * 0.48;
      float ends = uClosed > 0.5 ? 1.0 : (smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.94, vUv.x));
      float shimmer = 0.84 + 0.16 * sin(vUv.x * 28.0 - uTime * 3.0);
      vec3 c = mix(vCol, vec3(1.0, 0.98, 0.95), core * 0.78);
      float a = (core * 0.88 + aura * 0.42) * vVis * ends * shimmer;
      gl_FragColor = vec4(c * a, a);
    }
  `;

  // 5. 动态粒子系统 Shader（用于开场双星彗星、绕树蓝金彗星、漫天 3D 烟花、树顶中心光球耀斑）
  const DYN_VS = `
    precision highp float;
    attribute vec4 aPosSize; // xyz = pos, w = size
    attribute vec4 aColAlpha; // rgb = col, a = alpha
    attribute float aStyle;  // 0=soft dot, 1=8-point starburst flare, 2=orb halo

    uniform mat4 uViewProj;
    uniform float uDpr;
    uniform float uResY;

    varying vec3 vCol;
    varying float vAlpha;
    varying float vStyle;

    void main() {
      vCol = aColAlpha.rgb;
      vAlpha = aColAlpha.a;
      vStyle = aStyle;
      vec4 clip = uViewProj * vec4(aPosSize.xyz, 1.0);
      gl_Position = clip;
      float dist = max(1.4, clip.w);
      float pt = aPosSize.w * (uResY * 0.00145) * uDpr * (8.5 / dist);
      float maxPt = aStyle > 0.5 ? 160.0 * uDpr : 28.0 * uDpr;
      gl_PointSize = clamp(pt, 1.2, maxPt);
    }
  `;

  const DYN_FS = `
    precision highp float;
    varying vec3 vCol;
    varying float vAlpha;
    varying float vStyle;

    void main() {
      if (vAlpha <= 0.004) discard;
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float r = sqrt(r2);

      float shape = 0.0;
      // 1 = 巨型锐利 8 芒星芒（开场双彗星 & 树顶冠冕中心太阳耀斑）
      if (abs(vStyle - 1.0) < 0.25) {
        float core = exp(-r2 * 24.0) * 1.9;
        float halo = exp(-r * 3.6) * 0.55;
        float spH = exp(-abs(p.y) * 32.0) * exp(-abs(p.x) * 1.65);
        float spV = exp(-abs(p.x) * 32.0) * exp(-abs(p.y) * 1.65);
        vec2 dp = vec2(p.x + p.y, p.x - p.y) * 0.70710678;
        float d1 = exp(-abs(dp.y) * 34.0) * exp(-abs(dp.x) * 2.9);
        float d2 = exp(-abs(dp.x) * 34.0) * exp(-abs(dp.y) * 2.9);
        shape = core + halo + (spH + spV) * 1.15 + (d1 + d2) * 0.72;
      }
      // 2 = 半透明晶莹星环核心光球（树顶中心水晶球）
      else if (abs(vStyle - 2.0) < 0.25) {
        float sphere = smoothstep(0.62, 0.42, r) * 0.55 + exp(-pow((r - 0.46) * 14.0, 2.0)) * 0.95;
        float inner = exp(-r2 * 5.0) * 0.75;
        float aura = exp(-r * 2.8) * 0.45;
        shape = sphere + inner + aura;
      }
      // 0 = 烟花火星 & 彗星拖尾星尘
      else {
        shape = exp(-r2 * 11.0) * 1.2 + exp(-r * 3.2) * 0.44;
      }

      float v = shape * vAlpha;
      vec3 c = vCol * v + vec3(1.0) * exp(-r2 * 30.0) * vAlpha * (vStyle > 0.5 ? 0.9 : 0.25);
      gl_FragColor = vec4(c, v);
    }
  `;

  // 6. HDR Bloom 后处理 Shaders
  const BRIGHT_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    void main() {
      vec3 c = texture2D(uTex, vUv).rgb;
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float w = smoothstep(0.32, 0.94, lum);
      gl_FragColor = vec4(c * w, 1.0);
    }
  `;

  const BLUR_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    uniform vec2 uStep;
    void main() {
      vec3 sum = texture2D(uTex, vUv).rgb * 0.22702703;
      sum += texture2D(uTex, vUv + uStep * 1.38461538).rgb * 0.31621622;
      sum += texture2D(uTex, vUv - uStep * 1.38461538).rgb * 0.31621622;
      sum += texture2D(uTex, vUv + uStep * 3.23076923).rgb * 0.07027027;
      sum += texture2D(uTex, vUv - uStep * 3.23076923).rgb * 0.07027027;
      gl_FragColor = vec4(sum, 1.0);
    }
  `;

  const COMPOSITE_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uScene;
    uniform sampler2D uBloomTight;
    uniform sampler2D uBloomWide;

    vec3 aces(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    void main() {
      vec3 base = texture2D(uScene, vUv).rgb;
      vec3 tight = texture2D(uBloomTight, vUv).rgb;
      vec3 wide = texture2D(uBloomWide, vUv).rgb;

      vec3 col = base + tight * 0.64 + wide * 0.46;
      vec2 d = vUv - 0.5;
      col *= clamp(1.0 - dot(d, d) * 0.34, 0.70, 1.0);

      col = aces(col * 1.08);
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lum), col, 1.14);
      col = pow(clamp(col, 0.0, 1.0), vec3(0.98));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const backdropProg = createProgram(QUAD_VS, BACKDROP_FS);
  const frondProg = createProgram(FROND_VS, FROND_FS);
  const particleProg = createProgram(PARTICLE_VS, PARTICLE_FS);
  const ribbonProg = createProgram(RIBBON_VS, RIBBON_FS);
  const dynProg = createProgram(DYN_VS, DYN_FS);
  const brightProg = createProgram(QUAD_VS, BRIGHT_FS);
  const blurProg = createProgram(QUAD_VS, BLUR_FS);
  const compositeProg = createProgram(QUAD_VS, COMPOSITE_FS);

  // ---------- 几何构造 1：实体 3D 翡翠霜雪松树枝叶 + 树干 ----------
  function buildPineFronds() {
    const pos = [];
    const uvH = [];
    const shade = [];

    function pushTri(p0, p1, p2, u0, u1, u2, s) {
      pos.push(...p0, ...p1, ...p2);
      uvH.push(...u0, ...u1, ...u2);
      shade.push(s, s, s);
    }

    // 中央深色树干圆锥
    const trunkSegs = 12;
    const yBot = -2.25, yTop = 2.30;
    for (let i = 0; i < trunkSegs; i++) {
      const a0 = (i / trunkSegs) * Math.PI * 2;
      const a1 = ((i + 1) / trunkSegs) * Math.PI * 2;
      const rB = 0.24, rT = 0.03;
      const b0 = [Math.cos(a0) * rB, yBot, Math.sin(a0) * rB];
      const b1 = [Math.cos(a1) * rB, yBot, Math.sin(a1) * rB];
      const t0 = [Math.cos(a0) * rT, yTop, Math.sin(a0) * rT];
      const t1 = [Math.cos(a1) * rT, yTop, Math.sin(a1) * rT];
      pushTri(b0, b1, t1, [0, -1, 0], [0, 1, 0], [1, 1, 1], -1.0);
      pushTri(b0, t1, t0, [0, -1, 0], [1, 1, 1], [1, -1, 1], -1.0);
    }

    // 32 层错落羽状松枝叶片（每片 2 段微垂弯曲，带交叉立体面，360° 饱满茂密）
    const TIERS = 32;
    const GOLDEN = 2.39996323;
    for (let t = 0; t < TIERS; t++) {
      const h = t / (TIERS - 1);
      const y0 = -2.10 + h * 4.42;
      const tierR = 1.98 * Math.pow(1.0 - h, 0.88) * (1.0 + 0.09 * Math.sin(h * 20.0));
      const branches = Math.max(6, Math.round(6 + (1.0 - h) * 14));

      for (let b = 0; b < branches; b++) {
        const ang = t * GOLDEN + (b / branches) * Math.PI * 2 + (rand() - 0.5) * 0.20;
        const len = tierR * (0.78 + rand() * 0.30);
        const halfW = (0.28 + 0.22 * (1.0 - h)) * (0.85 + rand() * 0.3);
        const dx = Math.cos(ang), dz = Math.sin(ang);
        const px = -dz, pz = dx;
        const droop1 = -0.10 * (1.0 - 0.45 * h);
        const droop2 = -0.34 * (1.0 - 0.50 * h) + (rand() - 0.5) * 0.06;
        const roll = (rand() - 0.5) * 0.32; // 轻微侧倾让树枝更自然
        const sh = 0.45 + rand() * 0.55;

        const r0 = 0.06 * (1.0 - h);
        const pRoot = [dx * r0, y0, dz * r0];
        const pMid = [dx * (len * 0.52), y0 + droop1, dz * (len * 0.52)];
        const pTip = [dx * len, y0 + droop2, dz * len];

        const wMid = halfW * 0.92;
        const wTip = halfW * 0.36;

        // 水平主羽叶面
        const l0 = [pRoot[0] - px * halfW * 0.32, pRoot[1] - roll * 0.06, pRoot[2] - pz * halfW * 0.32];
        const r0p = [pRoot[0] + px * halfW * 0.32, pRoot[1] + roll * 0.06, pRoot[2] + pz * halfW * 0.32];
        const l1 = [pMid[0] - px * wMid, pMid[1] - roll * 0.10, pMid[2] - pz * wMid];
        const r1 = [pMid[0] + px * wMid, pMid[1] + roll * 0.10, pMid[2] + pz * wMid];
        const l2 = [pTip[0] - px * wTip, pTip[1] - roll * 0.06, pTip[2] - pz * wTip];
        const r2 = [pTip[0] + px * wTip, pTip[1] + roll * 0.06, pTip[2] + pz * wTip];

        pushTri(l0, r0p, r1, [0.0, -1, h], [0.0, 1, h], [0.52, 1, h], sh);
        pushTri(l0, r1, l1,  [0.0, -1, h], [0.52, 1, h], [0.52, -1, h], sh);
        pushTri(l1, r1, r2,  [0.52, -1, h], [0.52, 1, h], [1.0, 1, h], sh);
        pushTri(l1, r2, l2,  [0.52, -1, h], [1.0, 1, h], [1.0, -1, h], sh);

        // 交叉立面（俯仰视角下保持蓬松立体不扁平）
        const vH = halfW * 0.52;
        const u0 = [pRoot[0], pRoot[1] + vH * 0.35, pRoot[2]];
        const d0 = [pRoot[0], pRoot[1] - vH * 0.35, pRoot[2]];
        const u1 = [pMid[0], pMid[1] + vH * 0.72, pMid[2]];
        const d1 = [pMid[0], pMid[1] - vH * 0.62, pMid[2]];
        const u2 = [pTip[0], pTip[1] + vH * 0.25, pTip[2]];
        const d2 = [pTip[0], pTip[1] - vH * 0.25, pTip[2]];

        pushTri(d0, u0, u1, [0.0, -1, h], [0.0, 1, h], [0.52, 1, h], sh * 0.85);
        pushTri(d0, u1, d1, [0.0, -1, h], [0.52, 1, h], [0.52, -1, h], sh * 0.85);
        pushTri(d1, u1, u2, [0.52, -1, h], [0.52, 1, h], [1.0, 1, h], sh * 0.85);
        pushTri(d1, u2, d2, [0.52, -1, h], [1.0, 1, h], [1.0, -1, h], sh * 0.85);
      }
    }

    return {
      count: pos.length / 3,
      pos: new Float32Array(pos),
      uvH: new Float32Array(uvH),
      shade: new Float32Array(shade)
    };
  }

  // ---------- 几何构造 2：3色同心粒子海 + 树身霜雪彩灯 + 8芒巨星 + 漫天散景 ----------
  function buildStaticParticles() {
    const pos = [];
    const col = [];
    const meta = [];

    function push(x, y, z, r, g, b, size, kind, phase, extra) {
      pos.push(x, y, z);
      col.push(r, g, b);
      meta.push(size, kind, phase, extra);
    }

    // 0) 3色同心粒子海洋（42,000 浓密闪粉粒子：内圈暖金 -> 中圈玫瑰粉 -> 外圈冰海蓝）
    for (let i = 0; i < 42000; i++) {
      // 偏向中内圈密实闪耀，外圈优雅延展
      const u = Math.pow(rand(), 0.76);
      const r = 1.05 + u * 7.65;
      const ang = rand() * Math.PI * 2;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const y = -2.28 + (rand() - 0.5) * 0.14;

      let cr, cg, cb;
      if (r < 3.05) {
        // 内圈：浓郁香槟金 / 耀金花毯
        const k = rand();
        cr = mix(0.78, 1.00, k);
        cg = mix(0.60, 0.88, k);
        cb = mix(0.08, 0.34, k);
      } else if (r < 5.45) {
        // 中圈：饱满玫瑰粉紫 / 樱花洋红星海
        const k = rand();
        cr = mix(0.64, 1.00, k);
        cg = mix(0.16, 0.48, k);
        cb = mix(0.42, 0.76, k);
      } else {
        // 外圈：深邃蓝宝 / 冰晶海蓝星带
        const k = rand();
        cr = mix(0.08, 0.38, k);
        cg = mix(0.42, 0.78, k);
        cb = mix(0.78, 1.00, k);
      }
      // 随机高光闪片粒子
      if (rand() < 0.09) {
        cr = mix(cr, 1.0, 0.65);
        cg = mix(cg, 0.98, 0.65);
        cb = mix(cb, 0.95, 0.65);
      }
      const sz = 5.4 + rand() * 5.2;
      push(x, y, z, cr, cg, cb, sz, 0, rand(), r);
    }

    // 1) 树身冰霜微晶 & 彩灯珠 (11,500 粒子)
    for (let i = 0; i < 11500; i++) {
      const h = Math.pow(rand(), 0.82);
      const y = -2.14 + h * 4.48;
      const maxR = 2.02 * Math.pow(1.0 - h, 0.88);
      const r = maxR * (0.45 + 0.58 * Math.sqrt(rand()));
      const ang = rand() * Math.PI * 2;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;

      let cr, cg, cb, sz;
      const pick = rand();
      if (pick < 0.52) {
        // 银青冰霜雪粒
        cr = 0.58 + rand() * 0.40;
        cg = 0.90 + rand() * 0.10;
        cb = 0.92 + rand() * 0.08;
        sz = 2.2 + rand() * 2.8;
      } else if (pick < 0.78) {
        // 暖香槟金灯珠
        cr = 1.0; cg = 0.84 + rand() * 0.14; cb = 0.36 + rand() * 0.28;
        sz = 2.8 + rand() * 3.4;
      } else if (pick < 0.92) {
        // 玫瑰粉灯珠
        cr = 1.0; cg = 0.56 + rand() * 0.24; cb = 0.78 + rand() * 0.18;
        sz = 2.8 + rand() * 3.4;
      } else {
        // 钻石白亮晶
        cr = 1.0; cg = 0.98; cb = 1.0;
        sz = 3.2 + rand() * 3.6;
      }
      push(x, y, z, cr, cg, cb, sz, 1, rand(), h);
    }

    // 2) 缠绕树身的香槟金螺旋光带闪粉 (2,600 粒子)
    for (let i = 0; i < 2600; i++) {
      const h = rand();
      const r = 2.06 * Math.pow(Math.max(0.02, 1.0 - h), 0.88) + 0.08;
      const ang = h * 21.5 + (i % 2 === 0 ? 0.0 : 0.35);
      const spread = (rand() - 0.5) * 0.16;
      const x = Math.cos(ang) * (r + (rand() - 0.5) * 0.08);
      const y = -2.02 + h * 4.40 + spread;
      const z = Math.sin(ang) * (r + (rand() - 0.5) * 0.08);
      const k = rand();
      push(x, y, z, 1.0, mix(0.80, 0.96, k), mix(0.35, 0.78, k), 2.4 + rand() * 3.4, 2, rand(), h);
    }

    // 3) 璀璨 8 芒大星芒光斑（84 颗，分布于树身外缘与树冠周围，复刻 frame_03-09 标志巨星）
    for (let i = 0; i < 84; i++) {
      const h = Math.pow(rand(), 0.78);
      const maxR = 2.12 * Math.pow(1.0 - h, 0.86);
      const r = maxR * (0.82 + rand() * 0.42) + (rand() < 0.25 ? 0.35 + rand() * 0.65 : 0.0);
      const ang = rand() * Math.PI * 2;
      const x = Math.cos(ang) * r;
      const y = -1.96 + h * 4.55;
      const z = Math.sin(ang) * r;

      let cr, cg, cb;
      const cPick = i % 3;
      if (cPick === 0) { cr = 1.0; cg = 0.88; cb = 0.42; }      // 香槟金星芒
      else if (cPick === 1) { cr = 1.0; cg = 0.62; cb = 0.82; } // 玫瑰粉星芒
      else { cr = 0.88; cg = 0.98; cb = 1.0; }                  // 钻石白青星芒

      const sz = 36.0 + rand() * 44.0;
      push(x, y, z, cr, cg, cb, sz, 3, rand(), h);
    }

    // 4) 树顶星环冠冕环绕的玫瑰粉金星尘环 (420 粒子)
    for (let i = 0; i < 420; i++) {
      const a = rand() * Math.PI * 2;
      const r = 0.66 + (rand() - 0.5) * 0.08;
      // 倾斜的竖向粉金星环（如 frame_05 环绕树顶的粉紫粒子圆环）
      const x = Math.cos(a) * r;
      const y = 2.74 + Math.sin(a) * r * 0.85;
      const z = Math.sin(a) * r * 0.52;
      push(x, y, z, 1.0, 0.62 + rand() * 0.30, 0.82 + rand() * 0.16, 2.6 + rand() * 3.0, 4, rand(), (i % 2) * 1.5);
    }

    // 5) 漫天飘雪 & 远景大散景光斑 (1,500 粒子)
    for (let i = 0; i < 1500; i++) {
      const rad = 2.0 + Math.sqrt(rand()) * 9.5;
      const ang = rand() * Math.PI * 2;
      const x = Math.cos(ang) * rad;
      const y = (rand() * 2 - 1) * 4.8;
      const z = Math.sin(ang) * rad;
      const isBokeh = rand() < 0.08;
      const sz = isBokeh ? 10.0 + rand() * 14.0 : 1.6 + rand() * 2.4;
      const cPick = rand();
      const cr = cPick < 0.3 ? 1.0 : (cPick < 0.6 ? 0.85 : 1.0);
      const cg = cPick < 0.3 ? 0.90 : (cPick < 0.6 ? 0.95 : 0.82);
      const cb = cPick < 0.3 ? 0.62 : (cPick < 0.6 ? 1.0 : 0.92);
      push(x, y, z, cr, cg, cb, sz, 5, rand(), isBokeh ? 1.0 : 0.0);
    }

    return {
      count: pos.length / 3,
      pos: new Float32Array(pos),
      col: new Float32Array(col),
      meta: new Float32Array(meta)
    };
  }

  // ---------- 几何构造 3：丝滑发光缎带 Mesh（树身双金光带 / 树顶三层星环 / 地面金粉光轨） ----------
  function buildSpiralRibbonMesh(turns, width, rOff, colorRgb) {
    const segs = 240;
    const pos = [], uv = [], col = [];
    for (let i = 0; i <= segs; i++) {
      const h = i / segs;
      const r = 2.05 * Math.pow(Math.max(0.02, 1.0 - h), 0.88) + rOff;
      const ang = h * turns * Math.PI * 2;
      const cx = Math.cos(ang) * r;
      const cy = -2.04 + h * 4.46;
      const cz = Math.sin(ang) * r;
      const hw = width * (1.0 - h * 0.45);
      const nx = Math.cos(ang) * 0.015;
      const nz = Math.sin(ang) * 0.015;
      pos.push(cx + nx, cy - hw, cz + nz, cx - nx, cy + hw, cz - nz);
      uv.push(h, -1, h, 1);
      col.push(...colorRgb, ...colorRgb);
    }
    return {
      count: pos.length / 3,
      posBuf: makeBuffer(new Float32Array(pos)),
      uvBuf: makeBuffer(new Float32Array(uv)),
      colBuf: makeBuffer(new Float32Array(col))
    };
  }

  function buildRingMesh(radius, thickness, tiltX, tiltZ, colorRgb) {
    const segs = 128;
    const pos = [], uv = [], col = [];
    const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
    const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);

    function xform(x, y, z) {
      // rotX then rotZ
      const y1 = y * cx - z * sx;
      const z1 = y * sx + z * cx;
      const x2 = x * cz - y1 * sz;
      const y2 = x * sz + y1 * cz;
      return [x2, y2, z1];
    }

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const pIn = xform(ca * (radius - thickness), 0, sa * (radius - thickness));
      const pOut = xform(ca * (radius + thickness), 0, sa * (radius + thickness));
      pos.push(...pIn, ...pOut);
      uv.push(u, -1, u, 1);
      col.push(...colorRgb, ...colorRgb);
    }
    return {
      count: pos.length / 3,
      posBuf: makeBuffer(new Float32Array(pos)),
      uvBuf: makeBuffer(new Float32Array(uv)),
      colBuf: makeBuffer(new Float32Array(col))
    };
  }

  const frondData = buildPineFronds();
  const partData = buildStaticParticles();

  const bufFrondPos = makeBuffer(frondData.pos);
  const bufFrondUvH = makeBuffer(frondData.uvH);
  const bufFrondShade = makeBuffer(frondData.shade);

  const bufPartPos = makeBuffer(partData.pos);
  const bufPartCol = makeBuffer(partData.col);
  const bufPartMeta = makeBuffer(partData.meta);

  // 树身两条饱满流光香槟金丝带
  const treeRibbonMain = buildSpiralRibbonMesh(3.6, 0.145, 0.10, [1.0, 0.88, 0.48]);
  const treeRibbonFine = buildSpiralRibbonMesh(4.2, 0.048, 0.17, [1.0, 0.95, 0.76]);

  // 树顶星环冠冕的三道饱满交错发光星环（香槟金 + 玫瑰粉 + 珍珠白）
  const crownRingGold = buildRingMesh(0.58, 0.095, 0.38, 0.24, [1.0, 0.86, 0.42]);
  const crownRingPink = buildRingMesh(0.50, 0.088, -0.34, -0.18, [1.0, 0.58, 0.84]);
  const crownRingPearl = buildRingMesh(0.38, 0.068, 0.72, -0.46, [1.0, 0.95, 0.98]);

  // 地面环绕金/粉/蓝星海的清晰发光轨道环 + 发光底环带
  const floorTrack1 = buildRingMesh(3.04, 0.095, 0.0, 0.0, [1.0, 0.88, 0.48]);
  const floorTrack2 = buildRingMesh(4.25, 0.045, 0.0, 0.0, [1.0, 0.68, 0.84]);
  const floorTrack3 = buildRingMesh(5.48, 0.075, 0.0, 0.0, [0.48, 0.86, 1.0]);
  const floorGlowGold = buildRingMesh(2.25, 0.88, 0.0, 0.0, [0.42, 0.32, 0.06]);
  const floorGlowPink = buildRingMesh(4.25, 1.22, 0.0, 0.0, [0.36, 0.10, 0.26]);
  const floorGlowBlue = buildRingMesh(6.65, 1.35, 0.0, 0.0, [0.06, 0.22, 0.40]);

  // ---------- 动态粒子池（开场双彗星 + 绕树双彗星 + 3D 夜空烟花 + 树顶水晶球太阳耀斑） ----------
  const MAX_DYN = 4200;
  const dynPosSize = new Float32Array(MAX_DYN * 4);
  const dynColAlpha = new Float32Array(MAX_DYN * 4);
  const dynStyle = new Float32Array(MAX_DYN);
  const bufDynPosSize = makeBuffer(dynPosSize, gl.DYNAMIC_DRAW);
  const bufDynColAlpha = makeBuffer(dynColAlpha, gl.DYNAMIC_DRAW);
  const bufDynStyle = makeBuffer(dynStyle, gl.DYNAMIC_DRAW);

  // 烟花粒子系统（左右夜空优雅绽放 + 点击随处绽放）
  const MAX_FW = 1400;
  const fwPool = Array.from({ length: MAX_FW }, () => ({
    active: false,
    x: 0, y: 0, z: 0,
    vx: 0, vy: 0, vz: 0,
    r: 1, g: 1, b: 1,
    life: 1, maxLife: 1, size: 4
  }));
  let fwCursor = 0;
  let nextAutoFwTime = 11.2;
  let autoFwSide = -1;

  function launchFirework(cx, cy, cz, preAdvance = 0.0) {
    const themes = [
      [[1.0, 0.88, 0.48], [1.0, 0.98, 0.85], [0.55, 0.90, 1.0]],
      [[1.0, 0.60, 0.84], [1.0, 0.92, 0.96], [1.0, 0.86, 0.50]],
      [[0.52, 0.90, 1.0], [0.92, 0.98, 1.0], [1.0, 0.72, 0.88]]
    ];
    const palette = themes[Math.floor(Math.random() * themes.length)];
    const sparks = 220;

    for (let i = 0; i < sparks; i++) {
      const p = fwPool[fwCursor];
      fwCursor = (fwCursor + 1) % MAX_FW;
      // 球面均匀分布 + 层次速度形成饱满硕大的夜空烟花球
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const layer = i % 3 === 0 ? 1.0 : (i % 3 === 1 ? 0.74 : 0.46);
      const speed = (2.4 + Math.random() * 2.2) * layer;
      const col = palette[i % palette.length];

      p.active = true;
      p.x = cx; p.y = cy; p.z = cz;
      p.vx = Math.sin(phi) * Math.cos(theta) * speed;
      p.vy = Math.cos(phi) * speed;
      p.vz = Math.sin(phi) * Math.sin(theta) * speed;
      p.r = col[0]; p.g = col[1]; p.b = col[2];
      p.life = 0;
      p.maxLife = 1.9 + Math.random() * 1.4;
      p.size = 4.6 + Math.random() * 5.2;

      if (preAdvance > 0) {
        const steps = 12;
        const sdt = preAdvance / steps;
        for (let s = 0; s < steps; s++) {
          const drag = Math.pow(0.32, sdt);
          p.vx *= drag;
          p.vy = p.vy * drag - 0.52 * sdt;
          p.vz *= drag;
          p.x += p.vx * sdt;
          p.y += p.vy * sdt;
          p.z += p.vz * sdt;
          p.life += sdt / p.maxLife;
        }
      }
    }
  }

  function updateFireworks(dt) {
    for (let i = 0; i < MAX_FW; i++) {
      const p = fwPool[i];
      if (!p.active) continue;
      p.life += dt / p.maxLife;
      if (p.life >= 1) { p.active = false; continue; }
      const drag = Math.pow(0.28, dt);
      p.vx *= drag;
      p.vy = p.vy * drag - 0.58 * dt;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
  }

  // 每帧装配动态粒子（开场双彗星 + 绕树双彗星 + 冠冕中心水晶球耀斑 + 烟花）
  function buildDynamicFrame(t, crownP, treeSpin) {
    let n = 0;
    function addDyn(x, y, z, size, r, g, b, alpha, style) {
      if (n >= MAX_DYN || alpha <= 0.004) return;
      const i4 = n * 4;
      dynPosSize[i4] = x; dynPosSize[i4 + 1] = y; dynPosSize[i4 + 2] = z; dynPosSize[i4 + 3] = size;
      dynColAlpha[i4] = r; dynColAlpha[i4 + 1] = g; dynColAlpha[i4 + 2] = b; dynColAlpha[i4 + 3] = alpha;
      dynStyle[n] = style;
      n++;
    }

    // 1) 开场 Scene 1 (0.0s - 3.1s)：冰蓝 & 玫瑰粉双 8 芒星彗星交错划过深空 (frame_01)
    if (t < 3.4) {
      const p = clamp(t / 2.85, 0, 1);
      const fade = smoothstep(0.0, 0.25, t) * (1.0 - smoothstep(2.55, 3.3, t));

      // 冰蓝彗星轨迹：左上优雅掠向中央并盘旋下落
      const cyanPos = u => [
        mix(-4.6, 1.4, u) + Math.sin(u * 4.2) * 0.5,
        mix(1.9, -0.5, u) - Math.sin(u * 3.14) * 0.55,
        mix(-1.2, 1.4, u)
      ];
      // 玫瑰粉彗星轨迹：左下优雅弧线飙升至右上
      const pinkPos = u => [
        mix(-2.8, 3.9, u),
        mix(-2.2, 2.35, u) - Math.sin(u * 3.14) * 0.95,
        mix(0.8, -0.6, u)
      ];

      const hc = cyanPos(p);
      const hp = pinkPos(p);
      addDyn(hc[0], hc[1], hc[2], 74.0, 0.62, 0.92, 1.0, fade * 1.15, 1.0);
      addDyn(hp[0], hp[1], hp[2], 78.0, 1.0, 0.64, 0.84, fade * 1.15, 1.0);

      // 彗星后方璀璨星河拖尾粒子
      const trailPts = 220;
      for (let i = 0; i < trailPts; i++) {
        const back = i / trailPts;
        const u = p - back * 0.58;
        if (u < 0) continue;
        const spread = 0.04 + back * 0.46;
        const seed1 = Math.sin(i * 12.9898) * 43758.5453;
        const r1 = seed1 - Math.floor(seed1);
        const seed2 = Math.sin(i * 78.233) * 43758.5453;
        const r2 = seed2 - Math.floor(seed2);
        const a = (1.0 - back) * (1.0 - back) * fade * 0.85;

        const tc = cyanPos(u);
        addDyn(
          tc[0] + (r1 - 0.5) * spread,
          tc[1] + (r2 - 0.5) * spread,
          tc[2] + (r1 - r2) * spread * 0.5,
          2.6 + (1.0 - back) * 4.2,
          mix(0.55, 0.92, 1.0 - back), mix(0.88, 0.98, 1.0 - back), 1.0, a, 0.0
        );

        const tp = pinkPos(u);
        addDyn(
          tp[0] + (r2 - 0.5) * spread,
          tp[1] + (r1 - 0.5) * spread,
          tp[2] + (r2 - r1) * spread * 0.5,
          2.6 + (1.0 - back) * 4.2,
          1.0, mix(0.56, 0.92, 1.0 - back), mix(0.76, 0.96, 1.0 - back), a, 0.0
        );
      }
    }

    // 2) Scene 3 (4.5s - 9.8s)：冰蓝 & 香槟金双彗星环绕升起的圣诞树螺旋攀升 (frame_03 & frame_04)
    if (t > 4.4 && t < 10.2) {
      const p = clamp((t - 4.5) / 4.6, 0, 1);
      const fade = smoothstep(4.5, 5.1, t) * (1.0 - smoothstep(8.9, 9.9, t));

      const orbitPos = (u, phaseOff) => {
        const h = clamp(u, 0, 1);
        const r = 2.25 * Math.pow(Math.max(0.05, 1.0 - h), 0.84) + 0.25;
        const ang = h * 15.5 + phaseOff + treeSpin;
        return [Math.cos(ang) * r, -1.95 + h * 4.65, Math.sin(ang) * r];
      };

      const bHead = orbitPos(p, 0.0);
      const gHead = orbitPos(Math.max(0, p - 0.07), Math.PI);
      addDyn(bHead[0], bHead[1], bHead[2], 38.0, 0.45, 0.86, 1.0, fade * 1.1, 2.0);
      addDyn(bHead[0], bHead[1], bHead[2], 52.0, 0.72, 0.95, 1.0, fade * 0.85, 1.0);
      addDyn(gHead[0], gHead[1], gHead[2], 36.0, 1.0, 0.84, 0.36, fade * 1.1, 2.0);
      addDyn(gHead[0], gHead[1], gHead[2], 50.0, 1.0, 0.92, 0.62, fade * 0.85, 1.0);

      const segs = 130;
      for (let i = 0; i < segs; i++) {
        const back = i / segs;
        const uB = p - back * 0.36;
        const uG = p - 0.07 - back * 0.36;
        const a = Math.pow(1.0 - back, 1.7) * fade * 0.78;
        const jitter = (0.04 + back * 0.16);
        const s1 = Math.sin(i * 41.3) * 0.5;
        const s2 = Math.cos(i * 23.7) * 0.5;

        if (uB > 0) {
          const tb = orbitPos(uB, 0.0);
          addDyn(tb[0] + s1 * jitter, tb[1] + s2 * jitter, tb[2] - s1 * jitter, 3.0 + (1.0 - back) * 5.2, 0.45, 0.86, 1.0, a, 0.0);
        }
        if (uG > 0) {
          const tg = orbitPos(uG, Math.PI);
          addDyn(tg[0] + s2 * jitter, tg[1] + s1 * jitter, tg[2] + s1 * jitter, 3.0 + (1.0 - back) * 5.2, 1.0, 0.84, 0.38, a, 0.0);
        }
      }
    }

    // 3) 树顶星环冠冕中心珍珠光球 & 十字星耀光芒 (frame_05 - frame_09)
    if (crownP > 0.01) {
      const pulse = 0.92 + 0.08 * Math.sin(t * 2.4);
      // 晶莹水晶光球
      addDyn(0.0, 2.74, 0.0, 34.0 * pulse, 1.0, 0.96, 0.98, crownP * 0.98, 2.0);
      // 宏大十字与8芒太阳耀斑
      addDyn(0.0, 2.74, 0.0, 118.0 * pulse, 1.0, 0.93, 0.82, crownP * 0.95, 1.0);
    }

    // 4) 夜空 3D 烟花粒子 (frame_06 - frame_09)
    for (let i = 0; i < MAX_FW; i++) {
      const p = fwPool[i];
      if (!p.active) continue;
      const fade = smoothstep(0.0, 0.08, p.life) * Math.pow(1.0 - p.life, 1.35);
      const tw = 0.55 + 0.45 * Math.sin(t * 16.0 + i * 3.1);
      addDyn(p.x, p.y, p.z, p.size * (1.0 - p.life * 0.35), p.r, p.g, p.b, fade * tw * 0.92, 0.0);
    }

    if (n > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynPosSize);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynPosSize.subarray(0, n * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynColAlpha);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynColAlpha.subarray(0, n * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynStyle);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynStyle.subarray(0, n));
    }
    return n;
  }

  // ---------- 辅助矩阵（模型变换：平移 + 旋转） ----------
  function mat4TranslateRot(tx, ty, tz, rx, ry, rz, scale = 1.0) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);

    const m00 = (cy * cz) * scale;
    const m01 = (cy * sz) * scale;
    const m02 = (-sy) * scale;
    const m10 = (sx * sy * cz - cx * sz) * scale;
    const m11 = (sx * sy * sz + cx * cz) * scale;
    const m12 = (sx * cy) * scale;
    const m20 = (cx * sy * cz + sx * sz) * scale;
    const m21 = (cx * sy * sz - sx * cz) * scale;
    const m22 = (cx * cy) * scale;

    return new Float32Array([
      m00, m01, m02, 0,
      m10, m11, m12, 0,
      m20, m21, m22, 0,
      tx,  ty,  tz,  1
    ]);
  }

  // ---------- FBO 与深度缓冲（支持实体松枝深度遮挡 + HDR Bloom） ----------
  let fboScene = null, fboBloomA = null, fboBloomB = null, fboWideA = null, fboWideB = null;
  let viewW = 1, viewH = 1, dpr = 1;

  function createTarget(w, h, withDepth = false) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    let depthRb = null;
    if (withDepth) {
      depthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, depthRb, w, h };
  }

  function destroyTarget(t) {
    if (!t) return;
    gl.deleteFramebuffer(t.fb);
    gl.deleteTexture(t.tex);
    if (t.depthRb) gl.deleteRenderbuffer(t.depthRb);
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    viewW = Math.max(1, Math.floor(window.innerWidth * dpr));
    viewH = Math.max(1, Math.floor(window.innerHeight * dpr));
    canvas.width = viewW;
    canvas.height = viewH;

    destroyTarget(fboScene);
    destroyTarget(fboBloomA);
    destroyTarget(fboBloomB);
    destroyTarget(fboWideA);
    destroyTarget(fboWideB);

    const hw = Math.max(1, viewW >> 1);
    const hh = Math.max(1, viewH >> 1);
    const qw = Math.max(1, viewW >> 2);
    const qh = Math.max(1, viewH >> 2);

    fboScene = createTarget(viewW, viewH, true);
    fboBloomA = createTarget(hw, hh, false);
    fboBloomB = createTarget(hw, hh, false);
    fboWideA = createTarget(qw, qh, false);
    fboWideB = createTarget(qw, qh, false);
  }
  window.addEventListener('resize', resize);
  resize();

  // ---------- 相机交互与手势 ----------
  let userYawOffset = 0.0, userPitchOffset = 0.0, userZoomOffset = 0.0;
  let targetYawOffset = 0.0, targetPitchOffset = 0.0, targetZoomOffset = 0.0;
  let isDragging = false, dragMoved = false, lastX = 0, lastY = 0, pinchDist = 0;
  let idleTimer = null;

  function wakeControls() {
    controlsEl.classList.remove('is-idle');
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controlsEl.classList.add('is-idle'), 4200);
  }
  wakeControls();

  canvas.addEventListener('pointerdown', e => {
    isDragging = true;
    dragMoved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    wakeControls();
  });

  canvas.addEventListener('pointermove', e => {
    wakeControls();
    if (!isDragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
    lastX = e.clientX;
    lastY = e.clientY;
    targetYawOffset -= dx * 0.0058;
    targetPitchOffset = clamp(targetPitchOffset + dy * 0.0042, -0.35, 0.55);
  });

  canvas.addEventListener('pointerup', e => {
    if (isDragging && !dragMoved) {
      const rect = canvas.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      // 点击夜空直接在该方向绽放一朵 3D 烟花
      launchFirework(ndcX * 4.8, clamp(ndcY * 3.0 + 1.4, 0.6, 3.8), -2.2 + Math.random() * 1.2);
      if (musicOn) playChimeNote(Math.floor(Math.random() * 10));
    }
    isDragging = false;
  });

  canvas.addEventListener('pointercancel', () => { isDragging = false; });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    targetZoomOffset = clamp(targetZoomOffset + e.deltaY * 0.0045, -4.0, 5.0);
    wakeControls();
  }, { passive: false });

  canvas.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      pinchDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    }
  }, { passive: true });

  canvas.addEventListener('touchmove', e => {
    if (e.touches.length === 2) {
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      if (pinchDist > 0) targetZoomOffset = clamp(targetZoomOffset - (d - pinchDist) * 0.016, -4.0, 5.0);
      pinchDist = d;
    }
  }, { passive: true });

  let sceneTime = 0.0;
  if (urlParams.has('t')) {
    const tv = parseFloat(urlParams.get('t'));
    if (Number.isFinite(tv) && tv >= 0) sceneTime = tv;
  } else if (urlParams.get('stage') === 'end' || urlParams.get('stage') === 'finale') {
    sceneTime = 17.5;
  }

  // 如果通过 URL 直接跳到全景阶段，预先放两朵已舒展开的硕大烟花让画面立刻饱满
  if (sceneTime >= 11.2) {
    nextAutoFwTime = sceneTime + 1.6;
    launchFirework(-4.5, 2.2, -1.8, 0.55);
    launchFirework(4.6, 2.0, -2.0, 0.35);
  }

  btnReplay.addEventListener('click', () => {
    sceneTime = 0.0;
    nextAutoFwTime = 11.2;
    targetYawOffset = 0.0;
    targetPitchOffset = 0.0;
    targetZoomOffset = 0.0;
    for (const p of fwPool) p.active = false;
    titleOverlayEl.classList.remove('is-visible');
    wakeControls();
  });

  btnFirework.addEventListener('click', () => {
    const side = Math.random() < 0.5 ? -1 : 1;
    launchFirework(side * (3.4 + Math.random() * 2.0), 1.6 + Math.random() * 1.8, -1.8 - Math.random() * 1.4);
    if (musicOn) playChimeNote(Math.floor(Math.random() * 10));
    wakeControls();
  });

  btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
    wakeControls();
  });
  document.addEventListener('fullscreenchange', () => {
    btnFullscreen.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  });

  // ---------- 纯 Web Audio 八音盒旋律 ----------
  let audioCtx = null, musicOn = false, musicInterval = null, melodyStep = 0;
  const MELODY = [
    392.0, 440.0, 392.0, 329.63, 0,
    392.0, 440.0, 392.0, 329.63, 0,
    587.33, 587.33, 493.88, 0,
    523.25, 523.25, 392.0, 0,
    440.0, 440.0, 523.25, 493.88, 440.0,
    392.0, 440.0, 392.0, 329.63, 0,
    587.33, 587.33, 659.25, 587.33, 493.88,
    523.25, 659.25, 0,
    523.25, 392.0, 329.63, 392.0, 349.23, 293.66, 261.63, 0
  ];
  const CHIME_SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.5, 1567.98, 1760.0];

  function playMusicBoxNote(freq, gainPeak = 0.06, dur = 1.6) {
    if (!audioCtx || !freq) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const over = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    const overG = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    over.type = 'triangle';
    over.frequency.setValueAtTime(freq * 2.0, now);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    overG.gain.setValueAtTime(0.0001, now);
    overG.gain.exponentialRampToValueAtTime(gainPeak * 0.25, now + 0.01);
    overG.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.4);
    osc.connect(env);
    over.connect(overG);
    overG.connect(env);
    env.connect(audioCtx.destination);
    osc.start(now); over.start(now);
    osc.stop(now + dur + 0.05); over.stop(now + dur + 0.05);
  }

  function playChimeNote(idx) {
    if (audioCtx) playMusicBoxNote(CHIME_SCALE[idx % CHIME_SCALE.length], 0.04, 1.1);
  }

  btnMusic.addEventListener('click', () => {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();
    musicOn = !musicOn;
    btnMusic.textContent = musicOn ? '音乐 · 开' : '音乐 · 关';
    btnMusic.classList.toggle('is-on', musicOn);
    if (musicOn) {
      melodyStep = 0;
      playMusicBoxNote(MELODY[0]);
      melodyStep = 1;
      musicInterval = setInterval(() => {
        const freq = MELODY[melodyStep % MELODY.length];
        if (freq > 0) playMusicBoxNote(freq);
        melodyStep++;
      }, 540);
    } else if (musicInterval) {
      clearInterval(musicInterval);
      musicInterval = null;
    }
    wakeControls();
  });

  // ---------- 辅助绘制 ----------
  function drawQuad(prog) {
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(loc);
  }

  function drawRibbon(mesh, viewProj, model, progress, opacity, time, isClosed) {
    if (opacity <= 0.004 || progress <= 0.004) return;
    gl.useProgram(ribbonProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(ribbonProg, 'uViewProj'), false, viewProj);
    gl.uniformMatrix4fv(gl.getUniformLocation(ribbonProg, 'uModel'), false, model);
    gl.uniform1f(gl.getUniformLocation(ribbonProg, 'uProgress'), progress);
    gl.uniform1f(gl.getUniformLocation(ribbonProg, 'uOpacity'), opacity);
    gl.uniform1f(gl.getUniformLocation(ribbonProg, 'uTime'), time);
    gl.uniform1f(gl.getUniformLocation(ribbonProg, 'uClosed'), isClosed ? 1.0 : 0.0);

    const locP = gl.getAttribLocation(ribbonProg, 'aPos');
    const locU = gl.getAttribLocation(ribbonProg, 'aUv');
    const locC = gl.getAttribLocation(ribbonProg, 'aCol');

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf);
    gl.enableVertexAttribArray(locP);
    gl.vertexAttribPointer(locP, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuf);
    gl.enableVertexAttribArray(locU);
    gl.vertexAttribPointer(locU, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.colBuf);
    gl.enableVertexAttribArray(locC);
    gl.vertexAttribPointer(locC, 3, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, mesh.count);
    gl.disableVertexAttribArray(locP);
    gl.disableVertexAttribArray(locU);
    gl.disableVertexAttribArray(locC);
  }

  // ---------- 主渲染循环（18 秒电影级 5 幕运镜 + 永久星海烟花全景） ----------
  let lastNow = performance.now();

  function render(now) {
    const dt = Math.min(0.05, (now - lastNow) * 0.001);
    lastNow = now;
    sceneTime += dt;

    // 5 幕动画进度
    const seaP      = smoothstep(2.4, 4.4, sceneTime);
    const seaSurge  = smoothstep(2.6, 4.9, sceneTime);
    const treeRise  = smoothstep(4.5, 8.8, sceneTime);
    const ribbonP   = smoothstep(5.4, 11.4, sceneTime);
    const crownP    = smoothstep(8.6, 10.6, sceneTime);
    const pullBackP = smoothstep(10.8, 14.6, sceneTime);

    // 底部居中节日标题在全景拉远后优雅浮现 (frame_09)
    titleOverlayEl.classList.toggle('is-visible', sceneTime >= 15.2);

    // 全景阶段左右夜空自动优雅燃放烟花 (frame_06 - frame_09)
    if (sceneTime >= nextAutoFwTime) {
      autoFwSide *= -1;
      const fx = autoFwSide * (3.6 + Math.random() * 1.9);
      const fy = 1.6 + Math.random() * 1.65;
      const fz = -1.6 - Math.random() * 1.5;
      launchFirework(fx, fy, fz);
      nextAutoFwTime = sceneTime + 2.2 + Math.random() * 1.2;
    }
    updateFireworks(dt);

    // 电影级分幕镜头运镜（穿行双彗星 -> 低空俯瞰海浪 -> 贴身仰拍攀升 -> 树顶冠冕特写 -> 全景宏大拉远）
    let baseYaw = 0.0;
    let basePitch = 0.14;
    let baseDist = 9.0;
    let lookY = 0.2;

    if (sceneTime < 2.8) {
      // Scene 1: 双彗星划过
      baseDist = 8.4;
      basePitch = 0.04;
      lookY = 0.15;
    } else if (sceneTime < 4.8) {
      // Scene 2: 粒子海浪涌现 (frame_02)
      const p = smoothstep(2.8, 4.6, sceneTime);
      baseDist = mix(8.4, 7.6, p);
      basePitch = mix(0.08, 0.28, p);
      lookY = mix(0.0, -1.65, p);
    } else if (sceneTime < 8.8) {
      // Scene 3: 树体升起 + 双彗星盘旋，镜头自下而上近景摇拍 (frame_03 -> frame_04)
      const p = smoothstep(4.8, 8.8, sceneTime);
      baseDist = mix(7.2, 5.2, p);
      basePitch = mix(0.24, 0.10, p);
      lookY = mix(-1.45, 1.35, p);
      baseYaw = p * 0.45;
    } else if (sceneTime < 11.0) {
      // Scene 4: 树顶星环冠冕觉醒特写 (frame_05)
      const p = smoothstep(8.8, 10.6, sceneTime);
      baseDist = mix(5.2, 5.6, p);
      basePitch = mix(0.10, 0.06, p);
      lookY = mix(1.35, 1.95, p);
      baseYaw = 0.45 + p * 0.18;
    } else {
      // Scene 5: 宏大全景拉远，展现三色同心粒子海 + 翡翠圣诞树 + 冠冕 + 烟花 (frame_06 - frame_09)
      baseDist = mix(5.6, 10.4, pullBackP);
      basePitch = mix(0.06, 0.30, pullBackP);
      lookY = mix(1.95, -0.05, pullBackP);
      baseYaw = 0.63 + (sceneTime - 11.0) * 0.055;
    }

    userYawOffset += (targetYawOffset - userYawOffset) * Math.min(1, dt * 6.0);
    userPitchOffset += (targetPitchOffset - userPitchOffset) * Math.min(1, dt * 6.0);
    userZoomOffset += (targetZoomOffset - userZoomOffset) * Math.min(1, dt * 6.0);

    const aspect = viewW / viewH;
    const portraitBoost = aspect < 0.85 ? (0.85 / Math.max(0.42, aspect) - 1.0) * 4.2 : 0.0;

    const effYaw = baseYaw + userYawOffset;
    const effPitch = clamp(basePitch + userPitchOffset, -0.25, 0.85);
    const effDist = clamp(baseDist + userZoomOffset + portraitBoost, 4.2, 16.5);

    const eye = [
      Math.sin(effYaw) * Math.cos(effPitch) * effDist,
      lookY + Math.sin(effPitch) * effDist,
      Math.cos(effYaw) * Math.cos(effPitch) * effDist
    ];
    const proj = mat4Perspective((43 * Math.PI) / 180, aspect, 0.1, 80.0);
    const view = mat4LookAt(eye, [0, lookY, 0], [0, 1, 0]);
    const viewProj = mat4Multiply(proj, view);

    const treeSpin = sceneTime * 0.14;
    const dynCount = buildDynamicFrame(sceneTime, crownP, treeSpin);

    // ===== PASS 1: 渲染完整 3D 场景到 fboScene（带深度缓冲） =====
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene.fb);
    gl.viewport(0, 0, fboScene.w, fboScene.h);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    // 1A. 深邃夜空背景
    gl.useProgram(backdropProg);
    gl.uniform1f(gl.getUniformLocation(backdropProg, 'uTime'), sceneTime);
    gl.uniform2f(gl.getUniformLocation(backdropProg, 'uRes'), fboScene.w, fboScene.h);
    drawQuad(backdropProg);

    // 1B. 实体 3D 翡翠霜雪松枝与树干（开启深度测试与写入，呈现真实层次遮挡）
    if (treeRise > 0.005) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.useProgram(frondProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(frondProg, 'uViewProj'), false, viewProj);
      gl.uniform1f(gl.getUniformLocation(frondProg, 'uTime'), sceneTime);
      gl.uniform1f(gl.getUniformLocation(frondProg, 'uTreeRise'), treeRise);
      gl.uniform1f(gl.getUniformLocation(frondProg, 'uTreeSpin'), treeSpin);
      gl.uniform1f(gl.getUniformLocation(frondProg, 'uFrostBoost'), pullBackP);

      const locFP = gl.getAttribLocation(frondProg, 'aPos');
      const locFU = gl.getAttribLocation(frondProg, 'aUvH');
      const locFS = gl.getAttribLocation(frondProg, 'aShade');

      gl.bindBuffer(gl.ARRAY_BUFFER, bufFrondPos);
      gl.enableVertexAttribArray(locFP);
      gl.vertexAttribPointer(locFP, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufFrondUvH);
      gl.enableVertexAttribArray(locFU);
      gl.vertexAttribPointer(locFU, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufFrondShade);
      gl.enableVertexAttribArray(locFS);
      gl.vertexAttribPointer(locFS, 1, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.TRIANGLES, 0, frondData.count);
      gl.disableVertexAttribArray(locFP);
      gl.disableVertexAttribArray(locFU);
      gl.disableVertexAttribArray(locFS);
    }

    // 1C. 加法发光透明层（关闭深度写入，保留深度测试避免树后地面穿透树身）
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // 地面三色基底发光盘 + 金/粉/蓝发光轨道环
    if (seaP > 0.01) {
      const mBase = mat4TranslateRot(0, -2.30, 0, 0, 0, 0);
      drawRibbon(floorGlowGold, viewProj, mBase, 1.0, seaP * 0.55, sceneTime, true);
      drawRibbon(floorGlowPink, viewProj, mBase, 1.0, seaP * 0.52, sceneTime, true);
      drawRibbon(floorGlowBlue, viewProj, mBase, 1.0, seaP * 0.48, sceneTime, true);

      const mFloor1 = mat4TranslateRot(0, -2.14, 0, 0, sceneTime * 0.14, 0);
      const mFloor2 = mat4TranslateRot(0, -2.15, 0, 0, -sceneTime * 0.10, 0);
      const mFloor3 = mat4TranslateRot(0, -2.16, 0, 0, sceneTime * 0.07, 0);
      drawRibbon(floorTrack1, viewProj, mFloor1, 1.0, seaP * 0.85, sceneTime, true);
      drawRibbon(floorTrack2, viewProj, mFloor2, 1.0, seaP * 0.58, sceneTime, true);
      drawRibbon(floorTrack3, viewProj, mFloor3, 1.0, seaP * 0.65, sceneTime, true);
    }

    // 缠绕树身的香槟金螺旋光带
    if (ribbonP > 0.01) {
      const mTree = mat4TranslateRot(0, 0, 0, 0, treeSpin, 0);
      drawRibbon(treeRibbonMain, viewProj, mTree, ribbonP, 0.96, sceneTime, false);
      drawRibbon(treeRibbonFine, viewProj, mTree, ribbonP, 0.82, sceneTime, false);
    }

    // 3色粒子海洋 + 树身闪粉 + 8 芒星芒 + 漫天雪花
    gl.useProgram(particleProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(particleProg, 'uViewProj'), false, viewProj);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTime'), sceneTime);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uDpr'), dpr);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uResY'), fboScene.h);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uSeaP'), seaP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uSeaSurge'), seaSurge);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTreeRise'), treeRise);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uRibbonP'), ribbonP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uCrownP'), crownP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTreeSpin'), treeSpin);

    const locPP = gl.getAttribLocation(particleProg, 'aPos');
    const locPC = gl.getAttribLocation(particleProg, 'aColor');
    const locPM = gl.getAttribLocation(particleProg, 'aMeta');

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPartPos);
    gl.enableVertexAttribArray(locPP);
    gl.vertexAttribPointer(locPP, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPartCol);
    gl.enableVertexAttribArray(locPC);
    gl.vertexAttribPointer(locPC, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPartMeta);
    gl.enableVertexAttribArray(locPM);
    gl.vertexAttribPointer(locPM, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, partData.count);
    gl.disableVertexAttribArray(locPP);
    gl.disableVertexAttribArray(locPC);
    gl.disableVertexAttribArray(locPM);

    // 树顶星环冠冕的三道旋舞星环（关闭深度测试，确保星环通透闪耀）
    gl.disable(gl.DEPTH_TEST);
    if (crownP > 0.01) {
      const mGold = mat4TranslateRot(0, 2.74, 0, Math.sin(sceneTime * 0.7) * 0.25, sceneTime * 0.95, 0.18, crownP);
      const mPink = mat4TranslateRot(0, 2.74, 0, -Math.cos(sceneTime * 0.6) * 0.25, -sceneTime * 1.15, -0.22, crownP);
      const mPearl = mat4TranslateRot(0, 2.74, 0, sceneTime * 0.55, sceneTime * 0.75, 0.35, crownP);
      drawRibbon(crownRingGold, viewProj, mGold, 1.0, crownP * 0.96, sceneTime, true);
      drawRibbon(crownRingPink, viewProj, mPink, 1.0, crownP * 0.92, sceneTime, true);
      drawRibbon(crownRingPearl, viewProj, mPearl, 1.0, crownP * 0.85, sceneTime, true);
    }

    // 动态粒子（开场双彗星 + 绕树双彗星 + 冠冕水晶球太阳耀斑 + 3D 夜空烟花）
    if (dynCount > 0) {
      gl.useProgram(dynProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(dynProg, 'uViewProj'), false, viewProj);
      gl.uniform1f(gl.getUniformLocation(dynProg, 'uDpr'), dpr);
      gl.uniform1f(gl.getUniformLocation(dynProg, 'uResY'), fboScene.h);

      const locDP = gl.getAttribLocation(dynProg, 'aPosSize');
      const locDC = gl.getAttribLocation(dynProg, 'aColAlpha');
      const locDS = gl.getAttribLocation(dynProg, 'aStyle');

      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynPosSize);
      gl.enableVertexAttribArray(locDP);
      gl.vertexAttribPointer(locDP, 4, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynColAlpha);
      gl.enableVertexAttribArray(locDC);
      gl.vertexAttribPointer(locDC, 4, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufDynStyle);
      gl.enableVertexAttribArray(locDS);
      gl.vertexAttribPointer(locDS, 1, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.POINTS, 0, dynCount);
      gl.disableVertexAttribArray(locDP);
      gl.disableVertexAttribArray(locDC);
      gl.disableVertexAttribArray(locDS);
    }

    gl.depthMask(true);

    // ===== PASS 2..4: 多通道 HDR Bloom =====
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomA.fb);
    gl.viewport(0, 0, fboBloomA.w, fboBloomA.h);
    gl.useProgram(brightProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
    gl.uniform1i(gl.getUniformLocation(brightProg, 'uTex'), 0);
    drawQuad(brightProg);

    gl.useProgram(blurProg);
    gl.uniform1i(gl.getUniformLocation(blurProg, 'uTex'), 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomB.fb);
    gl.viewport(0, 0, fboBloomB.w, fboBloomB.h);
    gl.bindTexture(gl.TEXTURE_2D, fboBloomA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 1.35 / fboBloomA.w, 0);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomA.fb);
    gl.viewport(0, 0, fboBloomA.w, fboBloomA.h);
    gl.bindTexture(gl.TEXTURE_2D, fboBloomB.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 0, 1.35 / fboBloomA.h);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideA.fb);
    gl.viewport(0, 0, fboWideA.w, fboWideA.h);
    gl.bindTexture(gl.TEXTURE_2D, fboBloomA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 2.2 / fboWideA.w, 0);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideB.fb);
    gl.viewport(0, 0, fboWideB.w, fboWideB.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 0, 2.2 / fboWideB.h);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideA.fb);
    gl.viewport(0, 0, fboWideA.w, fboWideA.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideB.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 2.8 / fboWideA.w, 0);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideB.fb);
    gl.viewport(0, 0, fboWideB.w, fboWideB.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 0, 2.8 / fboWideB.h);
    drawQuad(blurProg);

    // ===== PASS 5: ACES 电影级色调映射合成至屏幕 =====
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, viewW, viewH);
    gl.useProgram(compositeProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
    gl.uniform1i(gl.getUniformLocation(compositeProg, 'uScene'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fboBloomA.tex);
    gl.uniform1i(gl.getUniformLocation(compositeProg, 'uBloomTight'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, fboWideB.tex);
    gl.uniform1i(gl.getUniformLocation(compositeProg, 'uBloomWide'), 2);

    drawQuad(compositeProg);

    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
})();
