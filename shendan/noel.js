(() => {
  'use strict';

  const canvas = document.getElementById('scene');
  const fallbackEl = document.getElementById('fallback');
  const timerEl = document.getElementById('elapsed-time');
  const hudEl = document.getElementById('code-hud');
  const controlsEl = document.getElementById('controls');
  const hintEl = document.getElementById('hint');
  const stageBtns = Array.from(document.querySelectorAll('.code-line[data-stage]'));
  const btnReplay = document.getElementById('btn-replay');
  const btnPalette = document.getElementById('btn-palette');
  const btnMusic = document.getElementById('btn-music');
  const btnHud = document.getElementById('btn-hud');
  const btnFullscreen = document.getElementById('btn-fullscreen');

  const gl =
    canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' }) ||
    canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });

  if (!gl) {
    fallbackEl.hidden = false;
    return;
  }

  // ---------- 配色方案（默认樱花粉，高对比深夜空 + 丰盈饱和樱粉树体） ----------
  const PALETTES = [
    {
      name: '樱花粉',
      accent: '#ff8ec7',
      deep: [0.84, 0.13, 0.44],
      mid: [1.0, 0.36, 0.68],
      high: [1.0, 0.84, 0.93],
      auroraA: [0.16, 0.028, 0.17],
      auroraB: [0.25, 0.052, 0.22],
      skyTop: [0.010, 0.004, 0.020],
      skyBot: [0.042, 0.011, 0.058]
    },
    {
      name: '冰川蓝',
      accent: '#7cdfff',
      deep: [0.08, 0.30, 0.80],
      mid: [0.30, 0.74, 1.0],
      high: [0.88, 0.97, 1.0],
      auroraA: [0.025, 0.09, 0.19],
      auroraB: [0.05, 0.16, 0.26],
      skyTop: [0.006, 0.010, 0.024],
      skyBot: [0.015, 0.034, 0.068]
    },
    {
      name: '香槟金',
      accent: '#ffd185',
      deep: [0.74, 0.30, 0.07],
      mid: [1.0, 0.66, 0.26],
      high: [1.0, 0.94, 0.80],
      auroraA: [0.14, 0.06, 0.035],
      auroraB: [0.22, 0.095, 0.055],
      skyTop: [0.014, 0.007, 0.012],
      skyBot: [0.042, 0.018, 0.022]
    }
  ];
  let paletteIndex = 0;

  // ---------- 工具函数：矩阵与伪随机 ----------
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
  const rand = mulberry32(20251225);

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
      const b0 = b[c * 4];
      const b1 = b[c * 4 + 1];
      const b2 = b[c * 4 + 2];
      const b3 = b[c * 4 + 3];
      out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  // ---------- Shader 编译辅助 ----------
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

  // ---------- 全屏四边形（用于极光背景 & HDR Bloom 后处理） ----------
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,  1, -1, -1,  1,
    -1,  1,  1, -1,  1,  1
  ]), gl.STATIC_DRAW);

  const QUAD_VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // 1. 极光与深空星幕背景 Shader
  const BACKDROP_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform vec2 uRes;
    uniform float uYaw;
    uniform vec3 uSkyTop;
    uniform vec3 uSkyBot;
    uniform vec3 uAuroraA;
    uniform vec3 uAuroraB;
    uniform vec3 uColMid;

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float amp = 0.5;
      for (int i = 0; i < 4; i++) {
        v += amp * noise(p);
        p = p * 2.04 + vec2(17.1, 31.7);
        amp *= 0.5;
      }
      return v;
    }

    void main() {
      vec2 uv = vUv;
      vec2 centered = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);

      // 深邃夜空渐变
      float horizon = smoothstep(0.0, 0.72, uv.y);
      vec3 col = mix(uSkyBot, uSkyTop, horizon);

      // 柔和的暗紫色山脊/极光波浪（复刻图中的深紫极光层次）
      float xShift = uv.x * 2.6 + uYaw * 0.22;
      float wave1 = 0.42 + 0.09 * sin(xShift * 1.9 + uTime * 0.14)
                         + 0.045 * sin(xShift * 4.1 - uTime * 0.19)
                         + 0.05 * fbm(vec2(xShift * 1.4, uTime * 0.08));
      float band1 = exp(-pow((uv.y - wave1) * 5.2, 2.0));
      float ridgeMask = smoothstep(wave1 + 0.18, wave1 - 0.14, uv.y);

      float wave2 = 0.30 + 0.08 * cos(xShift * 1.45 - uTime * 0.11 + 1.2)
                         + 0.04 * fbm(vec2(xShift * 2.2 + 4.0, uTime * 0.06));
      float band2 = exp(-pow((uv.y - wave2) * 6.5, 2.0));

      float curtain = fbm(vec2(xShift * 3.1, uv.y * 2.4 - uTime * 0.09));
      col += uAuroraA * band1 * (0.40 + 0.55 * curtain) * 0.62;
      col += uAuroraB * band2 * (0.30 + 0.45 * curtain) * 0.44;
      col = mix(col, col * 0.42, ridgeMask * 0.62 * smoothstep(0.0, 0.42, 0.42 - uv.y));

      // 树体后方极其克制的暗粉氛围晕（衬托树身而不抢镜）
      float halo = exp(-dot(centered * vec2(1.25, 0.95), centered * vec2(1.25, 0.95)) * 3.0);
      col += uAuroraB * halo * 0.16;

      // 远景细密微光星尘
      vec2 starGrid = floor(gl_FragCoord.xy * 0.35);
      float s = hash(starGrid);
      if (s > 0.9968) {
        vec2 cellUv = fract(gl_FragCoord.xy * 0.35) - 0.5;
        float d = length(cellUv);
        float twinkle = 0.40 + 0.60 * sin(uTime * (1.8 + fract(s * 91.7) * 3.2) + s * 62.8);
        float star = smoothstep(0.28, 0.02, d) * twinkle * smoothstep(0.14, 0.52, uv.y);
        col += mix(vec3(1.0), uColMid, 0.35) * star * 0.42;
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // 2. 主粒子系统 Shader（GPU 驱动三阶段形变 + 礼盒开盖 + 螺旋光带 + 星芒）
  const PARTICLE_VS = `
    precision highp float;
    attribute vec3 aPosA;
    attribute vec3 aPosB;
    attribute vec3 aPosC;
    attribute vec4 aMeta; // x=size, y=kind, z=phase, w=hueMix

    uniform mat4 uViewProj;
    uniform float uTime;
    uniform float uDpr;
    uniform float uResY;
    uniform float uPortalP;   // 0..1 stage0 活跃度
    uniform float uGiftP;     // 0..1 stage1 礼盒显现
    uniform float uLidAngle;  // 礼盒盖掀开弧度
    uniform float uTreeP;     // 0..1 stage2 圣诞树成型进度
    uniform float uTreeSpin;  // 树体优雅微旋
    uniform vec3 uColDeep;
    uniform vec3 uColMid;
    uniform vec3 uColHigh;

    varying float vKind;
    varying float vAlpha;
    varying float vTwinkle;
    varying vec3 vColor;

    mat2 rot2(float a) {
      float c = cos(a);
      float s = sin(a);
      return mat2(c, -s, s, c);
    }

    void main() {
      float size = aMeta.x;
      float kind = aMeta.y;
      float phase = aMeta.z;
      float hueMix = aMeta.w;
      vKind = kind;

      vec3 pos = aPosC;
      float alpha = 1.0;

      // 礼盒基准位置：Stage1 居中，Stage2 丝滑滑落至树左下角（留出底部深空边距）
      vec3 giftCenterStage1 = vec3(0.0, -0.45, 0.0);
      vec3 giftCenterStage2 = vec3(-1.26, -1.66, 0.86);
      float giftSlide = smoothstep(0.05, 0.68, uTreeP);
      vec3 giftCenter = mix(giftCenterStage1, giftCenterStage2, giftSlide);
      float giftScale = mix(1.32, 0.78, giftSlide);
      float giftYaw = mix(0.34 + uTime * 0.16, 0.46 + uTreeSpin, giftSlide);

      // 1) 树体枝叶 / 螺旋光带 / 星芒装饰 / 树顶之星 / 飘舞花瓣晶屑 (kind 0,1,2,3,10)
      if (kind < 3.5 || kind > 9.5) {
        // 个体错峰起飞：底部先绽放，树顶最后点亮
        float heightNorm = clamp((aPosC.y + 2.05) / 4.75, 0.0, 1.0);
        float stagger = heightNorm * 0.42 + phase * 0.14;
        float form = smoothstep(stagger, stagger + 0.44, uTreeP * 1.48);
        float formEase = form * form * (3.0 - 2.0 * form);

        // 在 Stage1 开盖瞬间，粒子从礼盒中心螺旋喷涌而出
        float burst = smoothstep(0.28, 0.95, uGiftP) * (1.0 - formEase);
        vec3 fromGift = aPosB * mix(0.18, 1.05, burst) + giftCenterStage1;
        fromGift.y += burst * (0.55 + phase * 1.35);

        // 上升螺旋扭转，形成极具代码浪漫感的粒子龙卷聚形
        float swirl = (1.0 - formEase) * (3.6 + phase * 2.8) * smoothstep(0.0, 0.25, uTreeP);
        vec3 target = aPosC;

        // 螺旋光带沿树体缓缓向上流动
        if (abs(kind - 1.0) < 0.25) {
          float flow = fract(phase + uTime * 0.055);
          float h = flow;
          float r = 1.88 * pow(max(0.02, 1.0 - h), 0.86) + 0.08 * sin(h * 14.0 + uTime);
          float arm = step(0.5, hueMix) * 3.14159265;
          float ang = h * 28.0 + arm - uTime * 0.42;
          target = vec3(
            cos(ang) * r + aPosC.x * 0.09,
            -1.92 + h * 4.42 + aPosC.y * 0.06,
            sin(ang) * r + aPosC.z * 0.09
          );
        }

        // 底部飘舞的结晶缎带碎片微微环绕漂浮
        if (kind > 9.5) {
          float ang = uTime * (0.28 + phase * 0.25) + phase * 6.2831;
          target.xz = rot2(ang * 0.35) * target.xz;
          target.y += sin(uTime * 1.4 + phase * 12.0) * 0.09;
        }

        // 树枝轻柔呼吸微风摆动
        float sway = sin(uTime * 1.35 + phase * 9.0 + target.y * 1.6) * 0.018 * (1.0 - heightNorm * 0.4);
        target.x += sway;
        target.z += cos(uTime * 1.15 + phase * 7.0 + target.y * 1.3) * 0.014;
        target.xz = rot2(uTreeSpin) * target.xz;

        // 在 Stage0 时极弱隐藏，Stage1 礼盒开盖后涌现并聚形为树
        vec3 startPos = mix(aPosA, fromGift, smoothstep(0.0, 0.45, uGiftP));
        pos = mix(startPos, target, formEase);
        if (uTreeP > 0.001 && formEase < 0.999) {
          pos.xz = rot2(swirl) * pos.xz;
        }

        float visStage1 = smoothstep(0.35, 0.95, uGiftP) * 0.32;
        alpha = max(visStage1 * step(0.55, phase), formEase);
        // 精细控制不同层的加法透明度：树体丰盈饱和樱粉发光，星芒锐利点缀
        if (abs(kind - 0.0) < 0.25) {
          alpha *= mix(0.28, 0.56, hueMix);
        } else if (abs(kind - 1.0) < 0.25) {
          alpha *= 0.54;
        } else if (abs(kind - 2.0) < 0.25) {
          alpha *= 0.86;
        } else if (kind > 9.5) {
          alpha *= 0.72;
        } else if (abs(kind - 3.0) < 0.25) {
          // 树顶之星在树体接近成型时璀璨点亮
          float starWake = smoothstep(0.62, 0.98, uTreeP);
          pos = mix(target + vec3(0.0, 0.55, 0.0), target, starWake);
          alpha = starWake * 0.54;
        }
      }
      // 2) 主礼盒底座 (kind 4)
      else if (abs(kind - 4.0) < 0.25) {
        vec3 local = aPosC * giftScale;
        local.xz = rot2(giftYaw) * local.xz;
        pos = local + giftCenter;
        float appear = smoothstep(0.02, 0.38, uGiftP);
        pos = mix(aPosA, pos, appear);
        alpha = appear * mix(0.32, 0.60, hueMix) * (0.90 + 0.10 * sin(uTime * 2.2 + phase * 8.0));
      }
      // 3) 主礼盒可掀开顶盖与蝴蝶结 (kind 5)
      else if (abs(kind - 5.0) < 0.25) {
        // 围绕后顶边缘铰链 (0, +0.26, -0.33) 旋转开盖
        vec3 hinge = vec3(0.0, 0.26, -0.33);
        vec3 rel = aPosC - hinge;
        float ca = cos(-uLidAngle);
        float sa = sin(-uLidAngle);
        vec3 rotated = vec3(
          rel.x,
          rel.y * ca - rel.z * sa,
          rel.y * sa + rel.z * ca
        ) + hinge;
        // 开盖时略微上浮，更具魔法漂浮感
        rotated.y += sin(uLidAngle) * 0.06;
        vec3 local = rotated * giftScale;
        local.xz = rot2(giftYaw) * local.xz;
        pos = local + giftCenter;
        float appear = smoothstep(0.04, 0.42, uGiftP);
        pos = mix(aPosA, pos, appear);
        alpha = appear * mix(0.34, 0.64, hueMix);
      }
      // 4) 伴生小礼盒 (kind 6)
      else if (abs(kind - 6.0) < 0.25) {
        vec3 target = aPosC;
        target.xz = rot2(uTreeSpin) * target.xz;
        float appear = smoothstep(0.45, 0.95, uTreeP);
        pos = mix(target + vec3(0.0, -0.45, 0.0), target, appear);
        alpha = appear * 0.28;
      }
      // 5) 漫天飘雪与星尘散景 (kind 7)
      else if (abs(kind - 7.0) < 0.25) {
        pos = aPosC;
        float fallSpeed = 0.14 + phase * 0.22;
        float span = 7.4;
        pos.y = mod(pos.y - uTime * fallSpeed + 3.7, span) - 3.7;
        pos.x += sin(uTime * (0.45 + phase * 0.4) + phase * 19.0) * 0.28;
        pos.z += cos(uTime * (0.38 + phase * 0.35) + phase * 13.0) * 0.24;
        alpha = (0.30 + 0.32 * smoothstep(0.0, 0.8, uTreeP));
      }
      // 6) Stage0 星门圆环 (kind 8)
      else if (abs(kind - 8.0) < 0.25) {
        vec3 p = aPosA;
        float spin = uTime * (0.55 + (hueMix - 0.5) * 0.4);
        p.xy = rot2(spin) * p.xy;
        float expand = smoothstep(0.65, 1.0, 1.0 - uPortalP);
        p.xy *= 1.0 + expand * 1.9;
        p.z += expand * 4.5;
        pos = p;
        alpha = uPortalP * 0.42 * (0.85 + 0.15 * sin(uTime * 3.5 + phase * 15.0));
      }
      // 7) 树底地面柔光倒影粒子 (kind 9)
      else if (abs(kind - 9.0) < 0.25) {
        vec3 p = aPosC;
        p.xz = rot2(uTreeSpin * 0.6) * p.xz;
        pos = p;
        alpha = smoothstep(0.32, 0.95, uTreeP) * 0.16;
      }

      // 颜色调配：深玫粉 -> 饱满樱花粉 -> 枝梢微白高光
      vec3 c1 = mix(uColDeep, uColMid, smoothstep(0.0, 0.72, hueMix));
      vec3 col = mix(c1, uColHigh, smoothstep(0.80, 1.0, hueMix));

      // 星芒和树顶之星偏向炽白微粉
      if (abs(kind - 2.0) < 0.25) {
        col = mix(uColMid, vec3(1.0, 0.95, 0.98), 0.72);
      } else if (abs(kind - 3.0) < 0.25) {
        col = mix(uColHigh, vec3(1.0), 0.75);
      } else if (abs(kind - 7.0) < 0.25) {
        col = mix(uColHigh, vec3(1.0), 0.55);
      }

      // 独立异步闪烁
      float tw = 0.58 + 0.42 * sin(uTime * (2.2 + phase * 4.6) + phase * 43.0);
      if (abs(kind - 2.0) < 0.25) {
        tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (2.8 + phase * 3.5) + phase * 31.0), 2.2);
      }
      vTwinkle = tw;
      vColor = col;
      vAlpha = alpha;

      vec4 clip = uViewProj * vec4(pos, 1.0);
      gl_Position = clip;

      float dist = max(1.6, clip.w);
      float pt = size * (uResY * 0.00125) * uDpr * (7.2 / dist);
      // 闪烁微幅呼吸尺寸，并限制远近景雪花最大尺寸，避免大白斑遮挡
      pt *= (0.86 + 0.24 * tw);
      float maxPt = abs(kind - 7.0) < 0.25 ? 7.5 * uDpr : 34.0 * uDpr;
      gl_PointSize = clamp(pt, 1.1, maxPt);
    }
  `;

  const PARTICLE_FS = `
    precision highp float;
    varying float vKind;
    varying float vAlpha;
    varying float vTwinkle;
    varying vec3 vColor;

    void main() {
      if (vAlpha <= 0.004) discard;
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float r = sqrt(r2);

      float shape = 0.0;

      // 星芒装饰 & 树顶之星：炽热核心 + 细腻十字光学星芒
      if (abs(vKind - 2.0) < 0.25 || abs(vKind - 3.0) < 0.25) {
        float core = exp(-r * r * 14.0);
        float halo = exp(-r * 3.2) * 0.45;
        float spikeX = exp(-abs(p.y) * 16.0) * exp(-abs(p.x) * 2.6);
        float spikeY = exp(-abs(p.x) * 16.0) * exp(-abs(p.y) * 2.6);
        vec2 dp = vec2(p.x + p.y, p.x - p.y) * 0.7071;
        float diag = (exp(-abs(dp.y) * 20.0) * exp(-abs(dp.x) * 4.0) +
                      exp(-abs(dp.x) * 20.0) * exp(-abs(dp.y) * 4.0)) * 0.42;
        shape = core * 1.45 + halo + (spikeX + spikeY) * 0.72 + diag;
      }
      // 飘舞的微晶花瓣/斜向星屑
      else if (vKind > 9.5) {
        vec2 rp = vec2(p.x * 0.75 + p.y * 0.66, -p.x * 0.66 + p.y * 0.75);
        float d = length(vec2(rp.x * 0.65, rp.y * 2.4));
        shape = exp(-d * d * 5.2) * 1.1;
      }
      // 漫天雪花散景：柔焦光斑
      else if (abs(vKind - 7.0) < 0.25) {
        shape = smoothstep(1.0, 0.15, r) * 0.78 + exp(-r * r * 8.0) * 0.45;
      }
      // 树体晶莹针叶 / 光带 / 礼盒粒子：丰盈粉光晕 + 晶莹核心
      else {
        float core = exp(-r * r * 8.5);
        float glow = exp(-r * 2.75) * 0.56;
        shape = core * 1.02 + glow;
      }

      float intensity = shape * vAlpha * vTwinkle;
      vec3 finalCol = vColor * intensity;
      // 仅对星芒、树顶之星和飘雪叠加白心高光，让树体针叶保持饱满樱粉质感
      if (abs(vKind - 2.0) < 0.25 || abs(vKind - 3.0) < 0.25) {
        finalCol += vec3(1.0, 0.94, 0.98) * max(0.0, shape - 0.95) * vAlpha * 0.35;
      }
      gl_FragColor = vec4(finalCol, intensity);
    }
  `;

  // 3. 3D 发光线条 Shader（礼盒发光棱边、丝带蝴蝶结、优雅螺旋光丝）
  const LINE_VS = `
    precision highp float;
    attribute vec3 aPos;
    attribute float aGroup; // 0=giftBase, 1=giftLid, 2=spiralFilament
    attribute float aMix;

    uniform mat4 uViewProj;
    uniform float uTime;
    uniform float uGiftP;
    uniform float uLidAngle;
    uniform float uTreeP;
    uniform float uTreeSpin;
    uniform vec3 uColMid;
    uniform vec3 uColHigh;

    varying vec3 vColor;
    varying float vAlpha;

    mat2 rot2(float a) {
      float c = cos(a);
      float s = sin(a);
      return mat2(c, -s, s, c);
    }

    void main() {
      vec3 giftCenterStage1 = vec3(0.0, -0.45, 0.0);
      vec3 giftCenterStage2 = vec3(-1.26, -1.66, 0.86);
      float giftSlide = smoothstep(0.05, 0.68, uTreeP);
      vec3 giftCenter = mix(giftCenterStage1, giftCenterStage2, giftSlide);
      float giftScale = mix(1.32, 0.78, giftSlide);
      float giftYaw = mix(0.34 + uTime * 0.16, 0.46 + uTreeSpin, giftSlide);

      vec3 pos = aPos;
      float alpha = 0.0;

      if (aGroup < 0.5) {
        vec3 local = aPos * giftScale;
        local.xz = rot2(giftYaw) * local.xz;
        pos = local + giftCenter;
        alpha = smoothstep(0.08, 0.45, uGiftP) * 0.52;
      } else if (aGroup < 1.5) {
        vec3 hinge = vec3(0.0, 0.26, -0.33);
        vec3 rel = aPos - hinge;
        float ca = cos(-uLidAngle);
        float sa = sin(-uLidAngle);
        vec3 rotated = vec3(
          rel.x,
          rel.y * ca - rel.z * sa,
          rel.y * sa + rel.z * ca
        ) + hinge;
        rotated.y += sin(uLidAngle) * 0.06;
        vec3 local = rotated * giftScale;
        local.xz = rot2(giftYaw) * local.xz;
        pos = local + giftCenter;
        alpha = smoothstep(0.08, 0.45, uGiftP) * 0.62;
      } else {
        // 环绕圣诞树的细丝光带
        pos = aPos;
        pos.xz = rot2(uTreeSpin - uTime * 0.18) * pos.xz;
        float appear = smoothstep(0.35 + aMix * 0.35, 0.78 + aMix * 0.22, uTreeP);
        float pulse = 0.55 + 0.45 * sin(uTime * 2.4 - aMix * 16.0);
        alpha = appear * pulse * 0.48;
      }

      vColor = mix(uColMid, uColHigh, 0.45 + 0.45 * aMix);
      vAlpha = alpha;
      gl_Position = uViewProj * vec4(pos, 1.0);
    }
  `;

  const LINE_FS = `
    precision highp float;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      if (vAlpha <= 0.005) discard;
      gl_FragColor = vec4(vColor * vAlpha, vAlpha);
    }
  `;

  // 4. 交互点击释放的星愿粒子 Shader
  const WISH_VS = `
    precision highp float;
    attribute vec4 aPosLife; // xyz = pos, w = life (0..1)
    attribute float aSize;
    uniform mat4 uViewProj;
    uniform float uDpr;
    uniform float uResY;
    uniform vec3 uColMid;
    uniform vec3 uColHigh;
    varying float vAlpha;
    varying vec3 vColor;

    void main() {
      float life = aPosLife.w;
      vAlpha = smoothstep(0.0, 0.12, life) * smoothstep(1.0, 0.28, life);
      vColor = mix(uColHigh, uColMid, life * 0.65);
      vec4 clip = uViewProj * vec4(aPosLife.xyz, 1.0);
      gl_Position = clip;
      float dist = max(1.0, clip.w);
      gl_PointSize = clamp(aSize * (uResY * 0.0016) * uDpr * (6.8 / dist) * (0.4 + 0.8 * vAlpha), 1.0, 56.0 * uDpr);
    }
  `;

  const WISH_FS = `
    precision highp float;
    varying float vAlpha;
    varying vec3 vColor;
    void main() {
      if (vAlpha <= 0.005) discard;
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(p, p);
      if (r2 > 1.0) discard;
      float core = exp(-r2 * 12.0);
      float spike = (exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 3.0) +
                     exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 3.0)) * 0.55;
      float v = (core * 1.3 + spike + exp(-sqrt(r2) * 3.2) * 0.4) * vAlpha;
      gl_FragColor = vec4(vColor * v, v);
    }
  `;

  // 5. HDR Bloom 后处理 Shaders（亮部提取 + 可分离高斯模糊 + ACES 色调映射合成）
  const BRIGHT_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    void main() {
      vec3 c = texture2D(uTex, vUv).rgb;
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float weight = smoothstep(0.38, 0.96, lum);
      gl_FragColor = vec4(c * weight, 1.0);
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

      vec3 col = base + tight * 0.68 + wide * 0.48;

      // 轻柔暗角，将视线聚焦在发光圣诞树上
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * 0.62;
      col *= clamp(vig, 0.52, 1.0);

      col = aces(col * 1.12);
      // 柔和色彩饱和度保留，让粉红光晕更具电影浪漫感
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lum), col, 1.18);
      col = pow(clamp(col, 0.0, 1.0), vec3(0.99));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // 编译所有着色器程序
  const backdropProg = createProgram(QUAD_VS, BACKDROP_FS);
  const particleProg = createProgram(PARTICLE_VS, PARTICLE_FS);
  const lineProg = createProgram(LINE_VS, LINE_FS);
  const wishProg = createProgram(WISH_VS, WISH_FS);
  const brightProg = createProgram(QUAD_VS, BRIGHT_FS);
  const blurProg = createProgram(QUAD_VS, BLUR_FS);
  const compositeProg = createProgram(QUAD_VS, COMPOSITE_FS);

  // ---------- 构建 28,000+ 粒子数据（树体枝叶 + 螺旋光带 + 星芒 + 树顶之星 + 礼盒 + 飘雪） ----------
  function buildParticleData() {
    const posA = [];
    const posB = [];
    const posC = [];
    const meta = [];

    function pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, size, kind, phase, hueMix) {
      posA.push(ax, ay, az);
      posB.push(bx, by, bz);
      posC.push(cx, cy, cz);
      meta.push(size, kind, phase, hueMix);
    }

    function randomPortalPos() {
      const ang = rand() * Math.PI * 2;
      const rad = 1.65 + (rand() - 0.5) * 1.2;
      return [Math.cos(ang) * rad, Math.sin(ang) * rad + 0.15, 2.3 + (rand() - 0.5) * 1.8];
    }

    function randomGiftSurgePos() {
      const ang = rand() * Math.PI * 2;
      const r = Math.pow(rand(), 0.7) * 0.28;
      return [Math.cos(ang) * r, rand() * 0.35, Math.sin(ang) * r];
    }

    // 1. 层次感松枝圣诞树主体 (13,600 particles, kind = 0)
    const TIERS = 30;
    const GOLDEN_ANGLE = 2.39996323;
    for (let t = 0; t < TIERS; t++) {
      const h = t / (TIERS - 1); // 0 = bottom, 1 = top
      const yBase = -1.96 + h * 4.44;
      const maxR = 1.82 * Math.pow(1.0 - h, 0.86) * (1.0 + 0.11 * Math.sin(h * 19.0));
      const branches = Math.max(5, Math.round(5 + (1.0 - h) * 11));
      const ptsPerBranch = Math.max(24, Math.round(24 + (1.0 - h) * 32));

      for (let b = 0; b < branches; b++) {
        const bAngle = t * GOLDEN_ANGLE + (b / branches) * Math.PI * 2 + (rand() - 0.5) * 0.16;
        const bLen = maxR * (0.80 + rand() * 0.28);
        const dirX = Math.cos(bAngle);
        const dirZ = Math.sin(bAngle);
        const perpX = -dirZ;
        const perpZ = dirX;

        for (let i = 0; i < ptsPerBranch; i++) {
          const u = Math.pow(rand(), 0.72); // 偏向枝梢更丰盈
          const droop = -0.32 * u * u * (1.0 - 0.58 * h) + 0.065 * Math.pow(u, 4);
          // V 形分支松针散开
          const sideSpread = (rand() - 0.5) * (0.28 + 0.22 * (1.0 - h)) * (0.35 + 0.85 * u);
          const vSpread = (rand() - 0.5) * 0.14 * (0.4 + 0.6 * u);

          const cx = dirX * (bLen * u) + perpX * sideSpread;
          const cy = yBase + droop + vSpread;
          const cz = dirZ * (bLen * u) + perpZ * sideSpread;

          const [ax, ay, az] = randomPortalPos();
          const [bx, by, bz] = randomGiftSurgePos();

          const isTip = u > 0.76;
          const hueMix = clamp(0.14 + u * 0.66 + (isTip ? rand() * 0.24 : 0) + h * 0.08, 0, 1);
          const size = isTip ? 4.4 + rand() * 4.8 : 3.6 + rand() * 4.2;
          pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, size, 0, rand(), hueMix);
        }
      }
    }

    // 2. 树体内部柔和核心星雾 (2,400 particles, kind = 0)
    for (let i = 0; i < 2400; i++) {
      const h = Math.pow(rand(), 0.85);
      const r = Math.sqrt(rand()) * 1.18 * Math.pow(1.0 - h, 0.9);
      const ang = rand() * Math.PI * 2;
      const cx = Math.cos(ang) * r;
      const cy = -1.94 + h * 4.38;
      const cz = Math.sin(ang) * r;
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, 4.8 + rand() * 5.6, 0, rand(), 0.06 + rand() * 0.38);
    }

    // 3. 双螺旋环绕光带粒子 (2,800 particles, kind = 1)
    for (let i = 0; i < 2800; i++) {
      const arm = i % 2;
      const phase = rand();
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      // aPosC 存储微小抖动偏移，在 VS 中按流动相位于螺旋曲线上实时展开
      const jx = (rand() - 0.5) * 1.0;
      const jy = (rand() - 0.5) * 1.0;
      const jz = (rand() - 0.5) * 1.0;
      const hueMix = arm === 0 ? 0.68 + rand() * 0.30 : 0.05 + rand() * 0.42;
      pushParticle(ax, ay, az, bx, by, bz, jx, jy, jz, 3.0 + rand() * 3.2, 1, phase, hueMix);
    }

    // 4. 树身璀璨十字星芒装饰 (460 particles, kind = 2)
    for (let i = 0; i < 460; i++) {
      const h = Math.pow(rand(), 0.82);
      const ang = rand() * Math.PI * 2;
      const maxR = 1.78 * Math.pow(1.0 - h, 0.86);
      const r = maxR * (0.64 + rand() * 0.42);
      const cx = Math.cos(ang) * r;
      const cy = -1.90 + h * 4.36;
      const cz = Math.sin(ang) * r;
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, 8.5 + rand() * 9.5, 2, rand(), 0.85 + rand() * 0.15);
    }

    // 5. 树顶璀璨之星 / 柔和光球冠冕 (260 particles, kind = 3)
    const starY = 2.58;
    // 核心炽热光球
    for (let i = 0; i < 150; i++) {
      const u = rand();
      const v = rand();
      const theta = u * 2.0 * Math.PI;
      const phi = Math.acos(2.0 * v - 1.0);
      const rad = Math.pow(rand(), 1.8) * 0.15;
      const cx = rad * Math.sin(phi) * Math.cos(theta);
      const cy = starY + rad * Math.cos(phi);
      const cz = rad * Math.sin(phi) * Math.sin(theta);
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, 5.2 + rand() * 7.5, 3, rand(), 0.90 + rand() * 0.10);
    }
    // 纤细星辉微芒
    const rayDirs = [
      [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]
    ];
    for (let i = 0; i < 110; i++) {
      const dir = rayDirs[i % rayDirs.length];
      const t = Math.pow(rand(), 1.5) * 0.26;
      const jitter = 0.018 * (1.0 - t * 2.0);
      const cx = dir[0] * t + (rand() - 0.5) * jitter;
      const cy = starY + dir[1] * t + (rand() - 0.5) * jitter;
      const cz = dir[2] * t + (rand() - 0.5) * jitter;
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, 4.0 + (1.0 - t * 2.5) * 7.0, 3, rand(), 0.88 + rand() * 0.12);
    }

    // 6. 主发光 3D 礼盒底座 (1,750 particles, kind = 4)
    const bw = 0.33, bh = 0.26, bd = 0.33;
    for (let i = 0; i < 1750; i++) {
      let x = 0, y = 0, z = 0, hue = 0.48, sz = 4.6;
      const mode = rand();
      if (mode < 0.38) {
        // 立方体棱边高亮勾勒
        const edge = Math.floor(rand() * 12);
        const s = (rand() * 2 - 1);
        if (edge < 4) {
          x = s * bw; y = (edge & 1 ? 1 : -1) * bh; z = (edge & 2 ? 1 : -1) * bd;
        } else if (edge < 8) {
          y = s * bh; x = (edge & 1 ? 1 : -1) * bw; z = (edge & 2 ? 1 : -1) * bd;
        } else {
          z = s * bd; x = (edge & 1 ? 1 : -1) * bw; y = (edge & 2 ? 1 : -1) * bh;
        }
        hue = 0.80 + rand() * 0.20;
        sz = 5.4 + rand() * 3.4;
      } else if (mode < 0.66) {
        // 四周垂直发光丝带十字绑带
        const face = Math.floor(rand() * 4);
        const ribbonW = (rand() - 0.5) * 0.11;
        y = (rand() * 2 - 1) * bh;
        if (face === 0) { x = ribbonW; z = bd + 0.008; }
        else if (face === 1) { x = ribbonW; z = -bd - 0.008; }
        else if (face === 2) { z = ribbonW; x = bw + 0.008; }
        else { z = ribbonW; x = -bw - 0.008; }
        hue = 0.86 + rand() * 0.14;
        sz = 5.8 + rand() * 3.6;
      } else {
        // 半透明晶莹盒面
        const face = Math.floor(rand() * 5);
        const u = (rand() * 2 - 1);
        const v = (rand() * 2 - 1);
        if (face === 0) { x = u * bw; y = v * bh; z = bd; }
        else if (face === 1) { x = u * bw; y = v * bh; z = -bd; }
        else if (face === 2) { z = u * bd; y = v * bh; x = bw; }
        else if (face === 3) { z = u * bd; y = v * bh; x = -bw; }
        else { x = u * bw; z = v * bd; y = -bh; }
        hue = 0.26 + rand() * 0.42;
        sz = 3.8 + rand() * 3.2;
      }
      const [ax, ay, az] = randomPortalPos();
      pushParticle(ax, ay, az, x, y, z, x, y, z, sz, 4, rand(), hue);
    }

    // 7. 主礼盒可掀开顶盖 & 3D 蝴蝶结 (1,250 particles, kind = 5)
    const lw = 0.365, lh = 0.075, ld = 0.365;
    const lidY0 = bh + lh * 0.45;
    for (let i = 0; i < 1250; i++) {
      let x = 0, y = 0, z = 0, hue = 0.72, sz = 5.0;
      const mode = rand();
      if (mode < 0.48) {
        // 顶盖盒体与发光边
        const u = rand() * 2 - 1;
        const v = rand() * 2 - 1;
        const f = Math.floor(rand() * 5);
        if (f === 0) { x = u * lw; z = v * ld; y = lidY0 + lh; }
        else if (f === 1) { x = u * lw; y = lidY0 + v * lh; z = ld; }
        else if (f === 2) { x = u * lw; y = lidY0 + v * lh; z = -ld; }
        else if (f === 3) { z = u * ld; y = lidY0 + v * lh; x = lw; }
        else { z = u * ld; y = lidY0 + v * lh; x = -lw; }
        hue = 0.52 + rand() * 0.40;
        sz = 4.6 + rand() * 3.2;
      } else if (mode < 0.68) {
        // 顶盖十字丝带
        const axis = rand() < 0.5;
        const w = (rand() - 0.5) * 0.11;
        const s = (rand() * 2 - 1) * lw;
        x = axis ? s : w;
        z = axis ? w : s;
        y = lidY0 + lh + 0.01;
        hue = 0.90 + rand() * 0.10;
        sz = 5.6 + rand() * 3.2;
      } else {
        // 立体双环蝴蝶结
        const t = rand() * Math.PI * 2;
        const wing = Math.floor(rand() * 4);
        const ang = (wing * Math.PI) * 0.5 + 0.35;
        const loopR = 0.17 * Math.sin(t * 0.5);
        const rx = Math.cos(t * 0.5) * 0.21;
        const ry = Math.abs(Math.sin(t)) * 0.17 + 0.02;
        const rz = (rand() - 0.5) * 0.065;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        x = rx * ca - rz * sa + loopR * 0.15 * ca;
        y = lidY0 + lh + ry;
        z = rx * sa + rz * ca + loopR * 0.15 * sa;
        hue = 0.88 + rand() * 0.12;
        sz = 6.2 + rand() * 4.0;
      }
      const [ax, ay, az] = randomPortalPos();
      pushParticle(ax, ay, az, x, y, z, x, y, z, sz, 5, rand(), hue);
    }

    // 8. 树底右侧伴生小水晶礼盒 (420 particles, kind = 6)
    const sgCenter = [1.14, -1.86, -0.58];
    const sgSize = 0.21;
    for (let i = 0; i < 420; i++) {
      const f = Math.floor(rand() * 6);
      const u = (rand() * 2 - 1) * sgSize;
      const v = (rand() * 2 - 1) * sgSize;
      let lx = 0, ly = 0, lz = 0;
      if (f === 0) { lx = u; ly = v; lz = sgSize; }
      else if (f === 1) { lx = u; ly = v; lz = -sgSize; }
      else if (f === 2) { lz = u; ly = v; lx = sgSize; }
      else if (f === 3) { lz = u; ly = v; lx = -sgSize; }
      else if (f === 4) { lx = u; lz = v; ly = sgSize; }
      else { lx = u; lz = v; ly = -sgSize; }
      const ang = -0.45;
      const rx = lx * Math.cos(ang) - lz * Math.sin(ang);
      const rz = lx * Math.sin(ang) + lz * Math.cos(ang);
      pushParticle(0, 0, 0, 0, 0, 0, sgCenter[0] + rx, sgCenter[1] + ly, sgCenter[2] + rz, 4.4 + rand() * 3.4, 6, rand(), 0.55 + rand() * 0.42);
    }

    // 9. 树下与外围飘舞的结晶缎带光屑 (380 particles, kind = 10)
    for (let i = 0; i < 380; i++) {
      const h = Math.pow(rand(), 1.65);
      const ang = rand() * Math.PI * 2;
      const baseR = 1.88 * Math.pow(1.0 - h * 0.72, 0.85) + 0.12 + rand() * 0.45;
      const cx = Math.cos(ang) * baseR;
      const cy = -1.96 + h * 3.5;
      const cz = Math.sin(ang) * baseR;
      const [ax, ay, az] = randomPortalPos();
      const [bx, by, bz] = randomGiftSurgePos();
      pushParticle(ax, ay, az, bx, by, bz, cx, cy, cz, 5.2 + rand() * 6.4, 10, rand(), 0.60 + rand() * 0.40);
    }

    // 10. 漫天飘雪与远近景细密星尘 (1,900 particles, kind = 7)
    for (let i = 0; i < 1900; i++) {
      const rad = 2.0 + Math.sqrt(rand()) * 6.6;
      const ang = rand() * Math.PI * 2;
      const cx = Math.cos(ang) * rad;
      const cy = (rand() * 2 - 1) * 3.7;
      const cz = Math.sin(ang) * rad;
      const sz = rand() < 0.10 ? 4.4 + rand() * 3.2 : 1.8 + rand() * 2.4;
      pushParticle(cx, cy, cz, cx, cy, cz, cx, cy, cz, sz, 7, rand(), 0.55 + rand() * 0.45);
    }

    // 11. Stage0 星门双环 (2,100 particles, kind = 8)
    for (let i = 0; i < 2100; i++) {
      const ang = rand() * Math.PI * 2;
      const ring = i % 2 === 0 ? 1.75 : 2.32;
      const r = ring + (rand() - 0.5) * 0.28;
      const ax = Math.cos(ang) * r;
      const ay = Math.sin(ang) * r + 0.12;
      const az = (rand() - 0.5) * 0.45;
      pushParticle(ax, ay, az, ax, ay, az, ax, ay, az, 3.6 + rand() * 4.4, 8, rand(), 0.35 + rand() * 0.65);
    }

    // 12. 地面星辉光晕池 (800 particles, kind = 9)
    for (let i = 0; i < 800; i++) {
      const r = Math.pow(rand(), 0.68) * 2.55;
      const ang = rand() * Math.PI * 2;
      const cx = Math.cos(ang) * r;
      const cy = -2.06 + (rand() - 0.5) * 0.05;
      const cz = Math.sin(ang) * r;
      pushParticle(cx, cy, cz, cx, cy, cz, cx, cy, cz, 5.0 + rand() * 8.0, 9, rand(), 0.15 + (1.0 - r / 2.6) * 0.65);
    }

    return {
      count: posC.length / 3,
      posA: new Float32Array(posA),
      posB: new Float32Array(posB),
      posC: new Float32Array(posC),
      meta: new Float32Array(meta)
    };
  }

  // ---------- 构建 3D 发光线条数据（礼盒棱边 + 丝带 + 树周丝滑光弧） ----------
  function buildLineData() {
    const pos = [];
    const grp = [];
    const mixArr = [];

    function addSeg(p0, p1, group, m0, m1) {
      pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      grp.push(group, group);
      mixArr.push(m0, m1);
    }

    function addBox(cx, cy, cz, hx, hy, hz, group, m) {
      const c = [
        [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
        [cx + hx, cy - hy, cz + hz], [cx - hx, cy - hy, cz + hz],
        [cx - hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz - hz],
        [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz]
      ];
      const edges = [
        [0,1],[1,2],[2,3],[3,0],
        [4,5],[5,6],[6,7],[7,4],
        [0,4],[1,5],[2,6],[3,7]
      ];
      for (const [i, j] of edges) addSeg(c[i], c[j], group, m, m);
    }

    // 礼盒底座棱边 + 丝带竖线
    const bw = 0.33, bh = 0.26, bd = 0.33;
    addBox(0, 0, 0, bw, bh, bd, 0, 0.55);
    for (const off of [-0.052, 0.052]) {
      addSeg([off, -bh, bd + 0.008], [off, bh, bd + 0.008], 0, 0.9, 0.9);
      addSeg([off, -bh, -bd - 0.008], [off, bh, -bd - 0.008], 0, 0.9, 0.9);
      addSeg([bw + 0.008, -bh, off], [bw + 0.008, bh, off], 0, 0.9, 0.9);
      addSeg([-bw - 0.008, -bh, off], [-bw - 0.008, bh, off], 0, 0.9, 0.9);
    }

    // 礼盒顶盖 + 蝴蝶结丝滑环线
    const lw = 0.365, lh = 0.075, ld = 0.365;
    const lidY0 = bh + lh * 0.45;
    addBox(0, lidY0, 0, lw, lh, ld, 1, 0.72);
    for (let wing = 0; wing < 4; wing++) {
      const ang = wing * Math.PI * 0.5 + 0.35;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const steps = 18;
      let prev = null;
      for (let s = 0; s <= steps; s++) {
        const t = (s / steps) * Math.PI;
        const rx = Math.sin(t) * 0.23;
        const ry = Math.sin(t) * Math.sin(t) * 0.19;
        const rz = Math.sin(t * 2.0) * 0.04;
        const pt = [rx * ca - rz * sa, lidY0 + lh + ry, rx * sa + rz * ca];
        if (prev) addSeg(prev, pt, 1, 0.95, 0.95);
        prev = pt;
      }
    }

    // 环绕圣诞树的 3 条优雅细丝光带 + 外缘晶莹霜枝轮廓线
    for (let strand = 0; strand < 3; strand++) {
      const segs = 160;
      const phase = (strand / 3) * Math.PI * 2;
      let prev = null;
      for (let i = 0; i <= segs; i++) {
        const h = i / segs;
        const r = (1.92 + strand * 0.06) * Math.pow(1.0 - h, 0.86);
        const ang = h * 22.0 + phase;
        const pt = [Math.cos(ang) * r, -1.94 + h * 4.44, Math.sin(ang) * r];
        if (prev) addSeg(prev, pt, 2, (i - 1) / segs, h);
        prev = pt;
      }
    }
    // 晶莹霜枝细羽（营造树身边缘的垂枝结晶感）
    const GOLDEN = 2.39996323;
    for (let t = 0; t < 24; t++) {
      const h = t / 23;
      const yBase = -1.92 + h * 4.34;
      const maxR = 1.84 * Math.pow(1.0 - h, 0.86);
      const brCount = Math.max(4, Math.round(4 + (1.0 - h) * 8));
      for (let b = 0; b < brCount; b++) {
        const ang = t * GOLDEN + (b / brCount) * Math.PI * 2;
        const dx = Math.cos(ang), dz = Math.sin(ang);
        const px = -dz, pz = dx;
        const rStart = maxR * 0.45;
        const rEnd = maxR * (0.94 + rand() * 0.14);
        const p0 = [dx * rStart, yBase - 0.06 * (1 - h), dz * rStart];
        const p1 = [dx * rEnd, yBase - 0.24 * (1 - 0.55 * h), dz * rEnd];
        addSeg(p0, p1, 2, h * 0.6, Math.min(1, h + 0.25));
        // 枝梢两侧小霜羽
        const fLen = (0.14 + 0.14 * (1 - h));
        addSeg(p1, [p1[0] + (-dx * 0.4 + px) * fLen, p1[1] - 0.04, p1[2] + (-dz * 0.4 + pz) * fLen], 2, 0.7, 0.95);
        addSeg(p1, [p1[0] + (-dx * 0.4 - px) * fLen, p1[1] - 0.04, p1[2] + (-dz * 0.4 - pz) * fLen], 2, 0.7, 0.95);
      }
    }

    return {
      count: pos.length / 3,
      pos: new Float32Array(pos),
      grp: new Float32Array(grp),
      mix: new Float32Array(mixArr)
    };
  }

  const pData = buildParticleData();
  const lData = buildLineData();

  function makeBuffer(data, usage = gl.STATIC_DRAW) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    return buf;
  }

  const bufPosA = makeBuffer(pData.posA);
  const bufPosB = makeBuffer(pData.posB);
  const bufPosC = makeBuffer(pData.posC);
  const bufMeta = makeBuffer(pData.meta);

  const bufLinePos = makeBuffer(lData.pos);
  const bufLineGrp = makeBuffer(lData.grp);
  const bufLineMix = makeBuffer(lData.mix);

  // ---------- 交互点击星愿粒子池 ----------
  const MAX_WISH = 480;
  const wishPool = Array.from({ length: MAX_WISH }, () => ({
    active: false,
    x: 0, y: 0, z: 0,
    vx: 0, vy: 0, vz: 0,
    life: 1, maxLife: 1, size: 10
  }));
  let wishCursor = 0;
  const wishPosLifeArr = new Float32Array(MAX_WISH * 4);
  const wishSizeArr = new Float32Array(MAX_WISH);
  const bufWishPosLife = makeBuffer(wishPosLifeArr, gl.DYNAMIC_DRAW);
  const bufWishSize = makeBuffer(wishSizeArr, gl.DYNAMIC_DRAW);

  function spawnWishBurst(ndcX, ndcY) {
    const baseAngle = camYaw + ndcX * 1.1;
    const baseR = 0.65 + Math.abs(ndcX) * 1.4;
    const startX = Math.sin(baseAngle) * baseR;
    const startY = clamp(ndcY * 2.4 + 0.15, -1.9, 2.2);
    const startZ = Math.cos(baseAngle) * baseR;

    for (let i = 0; i < 36; i++) {
      const p = wishPool[wishCursor];
      wishCursor = (wishCursor + 1) % MAX_WISH;
      const a = Math.random() * Math.PI * 2;
      const sp = 0.25 + Math.random() * 0.95;
      p.active = true;
      p.x = startX + (Math.random() - 0.5) * 0.18;
      p.y = startY + (Math.random() - 0.5) * 0.18;
      p.z = startZ + (Math.random() - 0.5) * 0.18;
      p.vx = Math.cos(a) * sp;
      p.vy = 0.45 + Math.random() * 1.25;
      p.vz = Math.sin(a) * sp;
      p.life = 0;
      p.maxLife = 1.4 + Math.random() * 1.4;
      p.size = 7.0 + Math.random() * 11.0;
    }
  }

  function updateWishes(dt) {
    let activeCount = 0;
    for (let i = 0; i < MAX_WISH; i++) {
      const p = wishPool[i];
      if (!p.active) continue;
      p.life += dt / p.maxLife;
      if (p.life >= 1) {
        p.active = false;
        continue;
      }
      // 柔和螺旋吸引向树顶方向飘升
      const swirlAngle = 1.4 * dt;
      const nx = p.x * Math.cos(swirlAngle) - p.z * Math.sin(swirlAngle);
      const nz = p.x * Math.sin(swirlAngle) + p.z * Math.cos(swirlAngle);
      p.x = nx + p.vx * dt;
      p.y += p.vy * dt;
      p.z = nz + p.vz * dt;
      p.vx *= 1 - 1.1 * dt;
      p.vz *= 1 - 1.1 * dt;
      p.vy += 0.15 * dt;

      const idx = activeCount * 4;
      wishPosLifeArr[idx] = p.x;
      wishPosLifeArr[idx + 1] = p.y;
      wishPosLifeArr[idx + 2] = p.z;
      wishPosLifeArr[idx + 3] = p.life;
      wishSizeArr[activeCount] = p.size;
      activeCount++;
    }
    if (activeCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, bufWishPosLife);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, wishPosLifeArr.subarray(0, activeCount * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, bufWishSize);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, wishSizeArr.subarray(0, activeCount));
    }
    return activeCount;
  }

  // ---------- HDR / Multi-Pass Bloom FBO 管线 ----------
  let fboScene = null;
  let fboBloomA = null;
  let fboBloomB = null;
  let fboWideA = null;
  let fboWideB = null;
  let viewW = 1, viewH = 1, dpr = 1;

  function createTarget(w, h) {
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
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }

  function destroyTarget(t) {
    if (!t) return;
    gl.deleteFramebuffer(t.fb);
    gl.deleteTexture(t.tex);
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

    fboScene = createTarget(viewW, viewH);
    fboBloomA = createTarget(hw, hh);
    fboBloomB = createTarget(hw, hh);
    fboWideA = createTarget(qw, qh);
    fboWideB = createTarget(qw, qh);
  }

  window.addEventListener('resize', resize);
  resize();

  // ---------- 相机控制与触摸/鼠标交互 ----------
  let camYaw = 0.0;
  let camPitch = 0.06;
  let camDist = 8.45;
  let targetYaw = 0.0;
  let targetPitch = 0.06;
  let targetDist = 8.45;

  let isDragging = false;
  let dragMoved = false;
  let lastX = 0;
  let lastY = 0;
  let pinchDist = 0;
  let idleTimer = null;

  function wakeControls() {
    controlsEl.classList.remove('is-idle');
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controlsEl.classList.add('is-idle'), 4200);
  }
  wakeControls();

  setTimeout(() => hintEl.classList.add('is-faded'), 7200);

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
    targetYaw -= dx * 0.0062;
    targetPitch = clamp(targetPitch + dy * 0.0046, -0.45, 0.72);
  });

  canvas.addEventListener('pointerup', e => {
    if (isDragging && !dragMoved) {
      const rect = canvas.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      spawnWishBurst(ndcX, ndcY);
      if (musicOn) playChimeNote(5 + Math.floor(Math.random() * 5));
    }
    isDragging = false;
  });

  canvas.addEventListener('pointercancel', () => {
    isDragging = false;
  });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    targetDist = clamp(targetDist + e.deltaY * 0.0042, 4.2, 12.0);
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
      if (pinchDist > 0) {
        targetDist = clamp(targetDist - (d - pinchDist) * 0.015, 4.2, 12.0);
      }
      pinchDist = d;
    }
  }, { passive: true });

  // ---------- 场景推进时间轴（对应 noel.js 三阶段） ----------
  // Stage 0: 0.0s - 3.2s  crossGate(t)
  // Stage 1: 3.2s - 6.6s  openGift(t)
  // Stage 2: 6.6s+        formTree(t)
  const STAGE_TIMES = [0.0, 3.2, 6.6];
  let sceneTime = 0.0;
  let activeStage = 0;

  function setActiveStageUI(stageIdx) {
    if (activeStage === stageIdx) return;
    activeStage = stageIdx;
    stageBtns.forEach((btn, idx) => {
      btn.classList.toggle('is-active', idx === stageIdx);
    });
  }

  function jumpToStage(stageIdx) {
    sceneTime = STAGE_TIMES[stageIdx] + 0.05;
    if (stageIdx === 0) {
      targetYaw = 0.0;
      targetPitch = 0.04;
    } else if (stageIdx === 2) {
      // 点击 03 时直接快进到树体完全绽放状态，立即可见
      sceneTime = 11.5;
    }
    setActiveStageUI(stageIdx);
    wakeControls();
  }

  stageBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      jumpToStage(Number(btn.dataset.stage));
    });
  });

  btnReplay.addEventListener('click', () => {
    sceneTime = 0.0;
    setActiveStageUI(0);
    targetYaw = 0.0;
    targetPitch = 0.06;
    targetDist = 8.45;
    wakeControls();
  });

  btnPalette.addEventListener('click', () => {
    paletteIndex = (paletteIndex + 1) % PALETTES.length;
    const pal = PALETTES[paletteIndex];
    btnPalette.textContent = pal.name;
    document.documentElement.style.setProperty('--accent', pal.accent);
    wakeControls();
  });

  btnHud.addEventListener('click', () => {
    const hidden = hudEl.classList.toggle('is-hidden');
    btnHud.classList.toggle('is-on', !hidden);
    wakeControls();
  });
  btnHud.classList.add('is-on');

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

  // ---------- 纯 Web Audio API 八音盒圣诞旋律（零外链依赖） ----------
  let audioCtx = null;
  let musicOn = false;
  let musicInterval = null;
  let melodyStep = 0;

  // 柔和八音盒音阶（平安夜片段循环，单位 Hz）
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

  function playMusicBoxNote(freq, gainPeak = 0.065, dur = 1.65) {
    if (!audioCtx || !freq) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const overtone = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    const overGain = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(freq * 2.0, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    overGain.gain.setValueAtTime(0.0001, now);
    overGain.gain.exponentialRampToValueAtTime(gainPeak * 0.28, now + 0.01);
    overGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.42);

    osc.connect(env);
    overtone.connect(overGain);
    overGain.connect(env);
    env.connect(audioCtx.destination);

    osc.start(now);
    overtone.start(now);
    osc.stop(now + dur + 0.05);
    overtone.stop(now + dur + 0.05);
  }

  function playChimeNote(idx) {
    if (!audioCtx) return;
    playMusicBoxNote(CHIME_SCALE[idx % CHIME_SCALE.length], 0.045, 1.1);
  }

  function toggleMusic() {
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
  }
  btnMusic.addEventListener('click', () => {
    toggleMusic();
    wakeControls();
  });

  // ---------- 辅助绘制全屏四边形 ----------
  function drawQuad(prog) {
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(loc);
  }

  // ---------- 主渲染循环 ----------
  let lastNow = performance.now();

  function render(now) {
    const dt = Math.min(0.05, (now - lastNow) * 0.001);
    lastNow = now;
    sceneTime += dt;

    // 更新顶部 noel.js 计时器与当前高亮代码行
    timerEl.textContent = sceneTime.toFixed(1) + ' s';
    if (sceneTime < STAGE_TIMES[1]) setActiveStageUI(0);
    else if (sceneTime < STAGE_TIMES[2]) setActiveStageUI(1);
    else setActiveStageUI(2);

    // 三阶段动画曲线
    // 01 crossGate(t): 0..3.2s
    const portalP = 1.0 - smoothstep(2.4, 3.6, sceneTime);
    // 02 openGift(t): 3.2..6.6s
    const giftP = smoothstep(2.9, 4.1, sceneTime);
    const lidOpen = smoothstep(4.2, 5.7, sceneTime);
    const lidClose = smoothstep(7.2, 9.6, sceneTime);
    const lidAngle = lidOpen * 1.12 * (1.0 - lidClose * 0.86) + 0.04 * Math.sin(sceneTime * 1.6) * giftP;
    // 03 formTree(t): 6.6..10.2s 盛放，之后常驻璀璨
    const treeP = smoothstep(6.2, 10.2, sceneTime);

    // 相机漫游 + 用户拖拽阻尼（Stage0 穿门时保持居中正向视角，之后优雅环绕）
    if (!isDragging) {
      if (sceneTime > 2.8) {
        targetYaw += dt * 0.085;
      } else {
        targetYaw += (0.0 - targetYaw) * Math.min(1, dt * 3.0);
      }
    }
    camYaw += (targetYaw - camYaw) * Math.min(1, dt * 6.5);
    camPitch += (targetPitch - camPitch) * Math.min(1, dt * 6.5);
    camDist += (targetDist - camDist) * Math.min(1, dt * 6.5);

    // 根据阶段动态微调镜头焦点与景深（穿门 -> 聚焦礼盒 -> 全景赏树）
    const gateGlide = smoothstep(0.0, 3.2, sceneTime);
    const focusGift = smoothstep(3.0, 4.3, sceneTime) * (1.0 - smoothstep(6.3, 8.6, sceneTime));
    const aspect = viewW / viewH;
    // 竖屏手机自动稍拉远镜头，确保整棵圣诞树与礼盒完整呈现
    const portraitBoost = aspect < 0.85 ? (0.85 / Math.max(0.42, aspect) - 1.0) * 3.6 : 0.0;

    const effDist = mix(10.4, camDist + portraitBoost, gateGlide) - focusGift * 2.55;
    const lookY = mix(0.22, -0.38, focusGift);

    const eye = [
      Math.sin(camYaw) * Math.cos(camPitch) * effDist,
      lookY + Math.sin(camPitch) * effDist,
      Math.cos(camYaw) * Math.cos(camPitch) * effDist
    ];
    const proj = mat4Perspective((43 * Math.PI) / 180, aspect, 0.1, 60.0);
    const view = mat4LookAt(eye, [0, lookY, 0], [0, 1, 0]);
    const viewProj = mat4Multiply(proj, view);

    const pal = PALETTES[paletteIndex];
    const treeSpin = sceneTime * 0.11;
    const activeWishes = updateWishes(dt);

    // ===== PASS 1: 渲染完整场景至 fboScene =====
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene.fb);
    gl.viewport(0, 0, fboScene.w, fboScene.h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    // 1A. 深紫极光夜空背景
    gl.useProgram(backdropProg);
    gl.uniform1f(gl.getUniformLocation(backdropProg, 'uTime'), sceneTime);
    gl.uniform2f(gl.getUniformLocation(backdropProg, 'uRes'), fboScene.w, fboScene.h);
    gl.uniform1f(gl.getUniformLocation(backdropProg, 'uYaw'), camYaw);
    gl.uniform3fv(gl.getUniformLocation(backdropProg, 'uSkyTop'), pal.skyTop);
    gl.uniform3fv(gl.getUniformLocation(backdropProg, 'uSkyBot'), pal.skyBot);
    gl.uniform3fv(gl.getUniformLocation(backdropProg, 'uAuroraA'), pal.auroraA);
    gl.uniform3fv(gl.getUniformLocation(backdropProg, 'uAuroraB'), pal.auroraB);
    gl.uniform3fv(gl.getUniformLocation(backdropProg, 'uColMid'), pal.mid);
    drawQuad(backdropProg);

    // 开启加法发光混合
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // 1B. 3D 发光线条（礼盒轮廓、蝴蝶结、螺旋光丝）
    gl.useProgram(lineProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uViewProj'), false, viewProj);
    gl.uniform1f(gl.getUniformLocation(lineProg, 'uTime'), sceneTime);
    gl.uniform1f(gl.getUniformLocation(lineProg, 'uGiftP'), giftP);
    gl.uniform1f(gl.getUniformLocation(lineProg, 'uLidAngle'), lidAngle);
    gl.uniform1f(gl.getUniformLocation(lineProg, 'uTreeP'), treeP);
    gl.uniform1f(gl.getUniformLocation(lineProg, 'uTreeSpin'), treeSpin);
    gl.uniform3fv(gl.getUniformLocation(lineProg, 'uColMid'), pal.mid);
    gl.uniform3fv(gl.getUniformLocation(lineProg, 'uColHigh'), pal.high);

    const locLPos = gl.getAttribLocation(lineProg, 'aPos');
    const locLGrp = gl.getAttribLocation(lineProg, 'aGroup');
    const locLMix = gl.getAttribLocation(lineProg, 'aMix');
    gl.bindBuffer(gl.ARRAY_BUFFER, bufLinePos);
    gl.enableVertexAttribArray(locLPos);
    gl.vertexAttribPointer(locLPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, bufLineGrp);
    gl.enableVertexAttribArray(locLGrp);
    gl.vertexAttribPointer(locLGrp, 1, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, bufLineMix);
    gl.enableVertexAttribArray(locLMix);
    gl.vertexAttribPointer(locLMix, 1, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, lData.count);
    gl.disableVertexAttribArray(locLPos);
    gl.disableVertexAttribArray(locLGrp);
    gl.disableVertexAttribArray(locLMix);

    // 1C. 28,000+ GPU 主粒子系统
    gl.useProgram(particleProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(particleProg, 'uViewProj'), false, viewProj);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTime'), sceneTime);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uDpr'), dpr);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uResY'), fboScene.h);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uPortalP'), portalP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uGiftP'), giftP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uLidAngle'), lidAngle);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTreeP'), treeP);
    gl.uniform1f(gl.getUniformLocation(particleProg, 'uTreeSpin'), treeSpin);
    gl.uniform3fv(gl.getUniformLocation(particleProg, 'uColDeep'), pal.deep);
    gl.uniform3fv(gl.getUniformLocation(particleProg, 'uColMid'), pal.mid);
    gl.uniform3fv(gl.getUniformLocation(particleProg, 'uColHigh'), pal.high);

    const locA = gl.getAttribLocation(particleProg, 'aPosA');
    const locB = gl.getAttribLocation(particleProg, 'aPosB');
    const locC = gl.getAttribLocation(particleProg, 'aPosC');
    const locM = gl.getAttribLocation(particleProg, 'aMeta');

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPosA);
    gl.enableVertexAttribArray(locA);
    gl.vertexAttribPointer(locA, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPosB);
    gl.enableVertexAttribArray(locB);
    gl.vertexAttribPointer(locB, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, bufPosC);
    gl.enableVertexAttribArray(locC);
    gl.vertexAttribPointer(locC, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, bufMeta);
    gl.enableVertexAttribArray(locM);
    gl.vertexAttribPointer(locM, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, pData.count);

    gl.disableVertexAttribArray(locA);
    gl.disableVertexAttribArray(locB);
    gl.disableVertexAttribArray(locC);
    gl.disableVertexAttribArray(locM);

    // 1D. 点击释放的交互星愿粒子
    if (activeWishes > 0) {
      gl.useProgram(wishProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(wishProg, 'uViewProj'), false, viewProj);
      gl.uniform1f(gl.getUniformLocation(wishProg, 'uDpr'), dpr);
      gl.uniform1f(gl.getUniformLocation(wishProg, 'uResY'), fboScene.h);
      gl.uniform3fv(gl.getUniformLocation(wishProg, 'uColMid'), pal.mid);
      gl.uniform3fv(gl.getUniformLocation(wishProg, 'uColHigh'), pal.high);

      const locWP = gl.getAttribLocation(wishProg, 'aPosLife');
      const locWS = gl.getAttribLocation(wishProg, 'aSize');
      gl.bindBuffer(gl.ARRAY_BUFFER, bufWishPosLife);
      gl.enableVertexAttribArray(locWP);
      gl.vertexAttribPointer(locWP, 4, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufWishSize);
      gl.enableVertexAttribArray(locWS);
      gl.vertexAttribPointer(locWS, 1, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, activeWishes);
      gl.disableVertexAttribArray(locWP);
      gl.disableVertexAttribArray(locWS);
    }

    // ===== PASS 2: 亮部提取（半分辨率） =====
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomA.fb);
    gl.viewport(0, 0, fboBloomA.w, fboBloomA.h);
    gl.useProgram(brightProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
    gl.uniform1i(gl.getUniformLocation(brightProg, 'uTex'), 0);
    drawQuad(brightProg);

    // ===== PASS 3: 紧密光晕高斯模糊 H & V =====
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

    // ===== PASS 4: 宽范围梦幻光晕（1/4 分辨率两次模糊） =====
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideA.fb);
    gl.viewport(0, 0, fboWideA.w, fboWideA.h);
    gl.bindTexture(gl.TEXTURE_2D, fboBloomA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 2.1 / fboWideA.w, 0);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideB.fb);
    gl.viewport(0, 0, fboWideB.w, fboWideB.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 0, 2.1 / fboWideA.h);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideA.fb);
    gl.viewport(0, 0, fboWideA.w, fboWideA.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideB.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 2.6 / fboWideA.w, 0);
    drawQuad(blurProg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fboWideB.fb);
    gl.viewport(0, 0, fboWideB.w, fboWideB.h);
    gl.bindTexture(gl.TEXTURE_2D, fboWideA.tex);
    gl.uniform2f(gl.getUniformLocation(blurProg, 'uStep'), 0, 2.6 / fboWideA.h);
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

  // 支持通过 URL 参数 ?stage=tree 或 ?t=12 直接定位阶段（便于预览与分享）
  const params = new URLSearchParams(window.location.search);
  if (params.has('t')) {
    const tVal = parseFloat(params.get('t'));
    if (Number.isFinite(tVal) && tVal >= 0) sceneTime = tVal;
  } else if (params.get('stage') === 'tree') {
    sceneTime = 12.0;
  }

  requestAnimationFrame(render);
})();
