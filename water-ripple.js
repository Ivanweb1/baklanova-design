/**
 * Interactive WebGL Water Ripple & Fluid Refraction Engine
 * 16-bit packed RGBA shallow-water wave simulation — zero float-texture extension issues,
 * smooth 60fps cursor wake, click splashes, chromatic refraction & specular water highlights.
 */
(function () {
  class WaterRippleHero {
    constructor(canvas, imageSrc, options = {}) {
      this.canvas = canvas;
      this.imageSrc = imageSrc;
      this.options = Object.assign(
        {
          simSize: 256,
          damping: 0.974,
          refractionStrength: 0.038,
          chromaticOffset: 0.0065,
          specularStrength: 0.2,
          dropRadius: 0.032,
          dropStrength: 0.22,
          clickStrength: 0.48,
          ambientDrops: true,
        },
        options
      );

      this.gl =
        canvas.getContext('webgl', {
          alpha: false,
          antialias: true,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: true,
        }) ||
        canvas.getContext('experimental-webgl', {
          alpha: false,
          preserveDrawingBuffer: true,
        });

      if (!this.gl) {
        this._fallbackToImage();
        return;
      }

      this.pointer = { x: -1, y: -1, prevX: -1, prevY: -1, active: false };
      this.dropQueue = [];
      this.imgRatio = 16 / 9;
      this.time = 0;
      this.lastAmbient = 0;
      this.ready = false;

      this._initShaders();
      this._initGeometry();
      this._initSimTargets();
      this._loadImage(imageSrc);
      this._bindEvents();
      this._resize();
      this._loop();
    }

    _fallbackToImage() {
      this.canvas.style.backgroundImage = `url("${this.imageSrc}")`;
      this.canvas.style.backgroundSize = 'cover';
      this.canvas.style.backgroundPosition = 'center';
    }

    _compile(type, src) {
      const gl = this.gl;
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('Shader error:', gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    _createProgram(vsSrc, fsSrc) {
      const gl = this.gl;
      const vs = this._compile(gl.VERTEX_SHADER, vsSrc);
      const fs = this._compile(gl.FRAGMENT_SHADER, fsSrc);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.bindAttribLocation(prog, 0, 'a_pos');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(prog));
        return null;
      }
      const uniforms = {};
      const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(prog, i);
        if (info) uniforms[info.name] = gl.getUniformLocation(prog, info.name);
      }
      return { program: prog, uniforms };
    }

    _initShaders() {
      const quadVS = `
        attribute vec2 a_pos;
        varying vec2 v_uv;
        void main() {
          v_uv = a_pos * 0.5 + 0.5;
          gl_Position = vec4(a_pos, 0.0, 1.0);
        }
      `;

      // 16-bit packing helpers for artifact-free shallow water on all GPUs
      const packHelpers = `
        vec2 encode16(float v) {
          float n = clamp(v * 0.5 + 0.5, 0.0, 1.0);
          float scaled = n * 65535.0;
          float hi = floor(scaled / 256.0);
          float lo = scaled - hi * 256.0;
          return vec2(hi / 255.0, lo / 255.0);
        }
        float decode16(vec2 rg) {
          float n = (rg.x * 255.0 * 256.0 + rg.y * 255.0) / 65535.0;
          return n * 2.0 - 1.0;
        }
      `;

      // Pass 1: Drop impulse shader (stamps smooth Gaussian wave disturbance)
      const dropFS = `
        precision highp float;
        varying vec2 v_uv;
        uniform sampler2D u_state;
        uniform vec2 u_center;
        uniform float u_radius;
        uniform float u_strength;
        uniform float u_aspect;
        ${packHelpers}
        void main() {
          vec4 st = texture2D(u_state, v_uv);
          float hCurr = decode16(st.rg);
          float hPrev = decode16(st.ba);

          vec2 diff = v_uv - u_center;
          diff.x *= u_aspect;
          float d = length(diff) / u_radius;
          float drop = max(0.0, 1.0 - d * d);
          drop = drop * drop * (3.0 - 2.0 * drop);

          hCurr = clamp(hCurr + drop * u_strength, -1.0, 1.0);
          gl_FragColor = vec4(encode16(hCurr), encode16(hPrev));
        }
      `;

      // Pass 2: Shallow-water wave propagation
      const updateFS = `
        precision highp float;
        varying vec2 v_uv;
        uniform sampler2D u_state;
        uniform vec2 u_texel;
        uniform float u_damping;
        ${packHelpers}
        void main() {
          vec4 c = texture2D(u_state, v_uv);
          float hCurr = decode16(c.rg);
          float hPrev = decode16(c.ba);

          float hL = decode16(texture2D(u_state, v_uv - vec2(u_texel.x, 0.0)).rg);
          float hR = decode16(texture2D(u_state, v_uv + vec2(u_texel.x, 0.0)).rg);
          float hD = decode16(texture2D(u_state, v_uv - vec2(0.0, u_texel.y)).rg);
          float hU = decode16(texture2D(u_state, v_uv + vec2(0.0, u_texel.y)).rg);

          // Soft 8-neighbor blend for rounder, silkier water ripples
          float hDL = decode16(texture2D(u_state, v_uv + vec2(-u_texel.x, -u_texel.y)).rg);
          float hDR = decode16(texture2D(u_state, v_uv + vec2( u_texel.x, -u_texel.y)).rg);
          float hUL = decode16(texture2D(u_state, v_uv + vec2(-u_texel.x,  u_texel.y)).rg);
          float hUR = decode16(texture2D(u_state, v_uv + vec2( u_texel.x,  u_texel.y)).rg);

          float avg = (hL + hR + hD + hU) * 0.2 + (hDL + hDR + hUL + hUR) * 0.05;
          float hNext = (avg * 2.0 - hPrev) * u_damping;

          // Soft edge absorption so waves don't harshly bounce off viewport edges
          vec2 edge = smoothstep(0.0, 0.045, v_uv) * smoothstep(0.0, 0.045, 1.0 - v_uv);
          hNext *= mix(0.88, 1.0, edge.x * edge.y);
          hNext = clamp(hNext, -1.0, 1.0);

          gl_FragColor = vec4(encode16(hNext), encode16(hCurr));
        }
      `;

      // Pass 3: Render hero photo with liquid refraction, chromatic sheen & film grain
      const renderFS = `
        precision highp float;
        varying vec2 v_uv;
        uniform sampler2D u_state;
        uniform sampler2D u_image;
        uniform vec2 u_texel;
        uniform float u_canvasRatio;
        uniform float u_imgRatio;
        uniform float u_refraction;
        uniform float u_chromatic;
        uniform float u_specular;
        uniform float u_time;
        uniform float u_hasImage;
        ${packHelpers}

        vec2 coverUV(vec2 uv) {
          vec2 res = uv;
          if (u_canvasRatio > u_imgRatio) {
            float scale = u_imgRatio / u_canvasRatio;
            res.y = (uv.y - 0.5) * scale + 0.5;
          } else {
            float scale = u_canvasRatio / u_imgRatio;
            float focalX = mix(0.56, 0.5, smoothstep(0.45, 1.15, u_canvasRatio));
            res.x = (uv.x - 0.5) * scale + focalX;
          }
          // Gently shift composition slightly right on desktop for golden-ratio balance
          float deskShift = smoothstep(0.95, 1.35, u_canvasRatio) * 0.085;
          res.x -= deskShift;
          // Flip Y for standard image orientation
          res.y = 1.0 - res.y;
          return res;
        }

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        void main() {
          float hL = decode16(texture2D(u_state, v_uv - vec2(u_texel.x * 1.5, 0.0)).rg);
          float hR = decode16(texture2D(u_state, v_uv + vec2(u_texel.x * 1.5, 0.0)).rg);
          float hD = decode16(texture2D(u_state, v_uv - vec2(0.0, u_texel.y * 1.5)).rg);
          float hU = decode16(texture2D(u_state, v_uv + vec2(0.0, u_texel.y * 1.5)).rg);

          vec2 grad = vec2(hR - hL, hU - hD);
          vec2 offset = grad * u_refraction;

          vec2 baseUV = coverUV(v_uv);
          float rawX = baseUV.x;
          vec2 uvR = clamp(baseUV + offset * (1.0 + u_chromatic * 14.0), 0.002, 0.998);
          vec2 uvG = clamp(baseUV + offset, 0.002, 0.998);
          vec2 uvB = clamp(baseUV + offset * (1.0 - u_chromatic * 14.0), 0.002, 0.998);

          vec3 col;
          if (u_hasImage > 0.5) {
            col.r = texture2D(u_image, uvR).r;
            col.g = texture2D(u_image, uvG).g;
            col.b = texture2D(u_image, uvB).b;

            // Seamless atmospheric cherry-charcoal extension on the shifted left edge
            float leftBlend = smoothstep(-0.02, 0.13, rawX);
            float cherryGlow = exp(-pow((v_uv.y - 0.44) * 3.1, 2.0));
            vec3 extBg = mix(vec3(0.035, 0.024, 0.03), vec3(0.28, 0.035, 0.075), cherryGlow * 0.85);
            col = mix(extBg, col, leftBlend);
          } else {
            // Elegant cherry-charcoal placeholder gradient while loading
            float g = smoothstep(0.0, 1.0, length(v_uv - vec2(0.28, 0.45)));
            col = mix(vec3(0.45, 0.07, 0.16), vec3(0.05, 0.05, 0.06), g);
          }

          // Specular liquid highlights on ripple crests (soft water shimmer, no harsh bubble)
          vec3 normal = normalize(vec3(-grad.x * 3.4, -grad.y * 3.4, 1.0));
          vec3 lightWhite = normalize(vec3(0.55, 0.65, 0.85));
          vec3 lightCherry = normalize(vec3(-0.7, 0.25, 0.65));

          float spec1 = pow(max(dot(normal, lightWhite), 0.0), 36.0);
          float spec2 = pow(max(dot(normal, lightCherry), 0.0), 18.0);
          float waveEnergy = clamp(length(grad) * 4.2, 0.0, 1.0);

          col += vec3(1.0, 0.96, 0.97) * spec1 * u_specular * waveEnergy * 1.1;
          col += vec3(0.76, 0.12, 0.27) * spec2 * u_specular * waveEnergy * 0.9;

          // Subtle tonal vignette & left readability breath
          float leftWash = smoothstep(0.58, 0.0, v_uv.x) * 0.22;
          float bottomWash = smoothstep(0.36, 0.0, v_uv.y) * 0.34;
          col *= (1.0 - leftWash - bottomWash);

          // Ultra-fine cinema grain
          float grain = (hash(v_uv * 920.0 + fract(u_time * 0.37)) - 0.5) * 0.022;
          col += grain;

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }
      `;

      this.dropProg = this._createProgram(quadVS, dropFS);
      this.updateProg = this._createProgram(quadVS, updateFS);
      this.renderProg = this._createProgram(quadVS, renderFS);
    }

    _initGeometry() {
      const gl = this.gl;
      this.quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
    }

    _createSimTarget(size) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      // Initialize flat water surface: 0.0 encoded as (128, 0, 128, 0)
      const data = new Uint8Array(size * size * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 128;
        data[i + 1] = 0;
        data[i + 2] = 128;
        data[i + 3] = 0;
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex, fbo };
    }

    _initSimTargets() {
      const s = this.options.simSize;
      this.simA = this._createSimTarget(s);
      this.simB = this._createSimTarget(s);
      this.imageTex = this.gl.createTexture();
    }

    _uploadImage(img) {
      const gl = this.gl;
      try {
        gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        this.imgRatio = img.naturalWidth / img.naturalHeight || 16 / 9;
        this.ready = true;
        // Gentle opening water ripple on reveal (in the open burgundy margin left of laptop)
        setTimeout(() => {
          this.addDrop(0.08, 0.46, 0.032, 0.12);
        }, 280);
      } catch (err) {
        // If file:// CORS blocks external file, retry using embedded data URI if available
        if (window.__HERO_IMAGE_DATA__ && img.src !== window.__HERO_IMAGE_DATA__) {
          this._loadImage(window.__HERO_IMAGE_DATA__);
        } else {
          console.warn('WebGL image upload blocked, falling back to CSS background.', err);
          this._fallbackToImage();
        }
      }
    }

    _loadImage(src) {
      const img = new Image();
      if (!src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => this._uploadImage(img);
      img.onerror = () => {
        if (window.__HERO_IMAGE_DATA__ && src !== window.__HERO_IMAGE_DATA__) {
          this._loadImage(window.__HERO_IMAGE_DATA__);
        }
      };
      // Prefer embedded data URI directly on file:// to avoid CORS tainting
      if (window.location.protocol === 'file:' && window.__HERO_IMAGE_DATA__ && !src.startsWith('data:')) {
        img.src = window.__HERO_IMAGE_DATA__;
      } else {
        img.src = src;
      }
    }

    addDrop(x, y, radius, strength) {
      this.dropQueue.push({
        x,
        y,
        radius: radius || this.options.dropRadius,
        strength: strength || this.options.dropStrength,
      });
    }

    _bindEvents() {
      const target = this.canvas.parentElement || window;

      const handleMove = (clientX, clientY) => {
        const rect = this.canvas.getBoundingClientRect();
        if (
          clientX < rect.left ||
          clientX > rect.right ||
          clientY < rect.top ||
          clientY > rect.bottom
        ) {
          this.pointer.active = false;
          return;
        }
        const nx = (clientX - rect.left) / rect.width;
        const ny = 1.0 - (clientY - rect.top) / rect.height;

        if (!this.pointer.active) {
          this.pointer.prevX = nx;
          this.pointer.prevY = ny;
          this.pointer.active = true;
        } else {
          this.pointer.prevX = this.pointer.x;
          this.pointer.prevY = this.pointer.y;
        }
        this.pointer.x = nx;
        this.pointer.y = ny;

        const dx = nx - this.pointer.prevX;
        const dy = ny - this.pointer.prevY;
        const dist = Math.hypot(dx, dy);

        // Interpolate along fast strokes for a continuous water wake
        const steps = Math.min(8, Math.max(1, Math.ceil(dist / 0.014)));
        const velBoost = Math.min(1.75, 0.7 + dist * 16.0);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          this.addDrop(
            this.pointer.prevX + dx * t,
            this.pointer.prevY + dy * t,
            this.options.dropRadius,
            this.options.dropStrength * velBoost / Math.sqrt(steps)
          );
        }
      };

      window.addEventListener(
        'pointermove',
        (e) => handleMove(e.clientX, e.clientY),
        { passive: true }
      );

      target.addEventListener('pointerdown', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / rect.width;
        const ny = 1.0 - (e.clientY - rect.top) / rect.height;
        if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
          this.addDrop(nx, ny, this.options.dropRadius * 1.65, this.options.clickStrength);
        }
      });

      window.addEventListener('resize', () => this._resize(), { passive: true });
    }

    _resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this.canvasRatio = rect.width / Math.max(1, rect.height);
    }

    _swap() {
      const tmp = this.simA;
      this.simA = this.simB;
      this.simB = tmp;
    }

    _drawQuad() {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    _stepSimulation() {
      const gl = this.gl;
      const s = this.options.simSize;
      gl.viewport(0, 0, s, s);

      // Process queued drops (cap per frame for performance)
      const drops = this.dropQueue.splice(0, 12);
      if (drops.length > 0) {
        gl.useProgram(this.dropProg.program);
        const u = this.dropProg.uniforms;
        gl.uniform1f(u.u_aspect, this.canvasRatio || 16 / 9);
        for (let i = 0; i < drops.length; i++) {
          const d = drops[i];
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.simB.fbo);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, this.simA.tex);
          gl.uniform1i(u.u_state, 0);
          gl.uniform2f(u.u_center, d.x, d.y);
          gl.uniform1f(u.u_radius, d.radius);
          gl.uniform1f(u.u_strength, d.strength);
          this._drawQuad();
          this._swap();
        }
      }

      // Propagate shallow-water wave equation
      gl.useProgram(this.updateProg.program);
      const uu = this.updateProg.uniforms;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.simB.fbo);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.simA.tex);
      gl.uniform1i(uu.u_state, 0);
      gl.uniform2f(uu.u_texel, 1 / s, 1 / s);
      gl.uniform1f(uu.u_damping, this.options.damping);
      this._drawQuad();
      this._swap();
    }

    _render() {
      const gl = this.gl;
      const s = this.options.simSize;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      gl.useProgram(this.renderProg.program);
      const u = this.renderProg.uniforms;

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.simA.tex);
      gl.uniform1i(u.u_state, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
      gl.uniform1i(u.u_image, 1);

      gl.uniform2f(u.u_texel, 1 / s, 1 / s);
      gl.uniform1f(u.u_canvasRatio, this.canvasRatio || 16 / 9);
      gl.uniform1f(u.u_imgRatio, this.imgRatio || 16 / 9);
      gl.uniform1f(u.u_refraction, this.options.refractionStrength);
      gl.uniform1f(u.u_chromatic, this.options.chromaticOffset);
      gl.uniform1f(u.u_specular, this.options.specularStrength);
      gl.uniform1f(u.u_time, this.time);
      gl.uniform1f(u.u_hasImage, this.ready ? 1.0 : 0.0);

      this._drawQuad();
    }

    _loop() {
      const tick = (now) => {
        this.time = now * 0.001;

        if (this.options.ambientDrops && this.ready && this.time - this.lastAmbient > 4.2) {
          this.lastAmbient = this.time;
          const rx = 0.25 + Math.random() * 0.55;
          const ry = 0.25 + Math.random() * 0.55;
          this.addDrop(rx, ry, 0.042, 0.16);
        }

        this._stepSimulation();
        this._render();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  window.WaterRippleHero = WaterRippleHero;
})();
