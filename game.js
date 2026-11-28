(function () {
        'use strict';
        var errBox = document.getElementById('err');
        window.addEventListener('error', function (e) {
          errBox.style.display = 'block';
          errBox.textContent = 'Erro: ' + (e.message || e.type);
        });
        window.addEventListener('unhandledrejection', function (e) {
          errBox.style.display = 'block';
          errBox.textContent = 'Erro: ' + (e.reason && e.reason.message ? e.reason.message : e.reason);
        });

        var canvas = document.getElementById('scene');
        var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(window.innerWidth, window.innerHeight);
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 0.7;
        renderer.outputColorSpace = THREE.SRGBColorSpace;

        var scene = new THREE.Scene();
        var FOG_COLOR = new THREE.Color(0x9db8c4);
        scene.fog = new THREE.Fog(FOG_COLOR, 120, 780);

        var camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 4000);
        camera.position.set(10, 5, 14);

        /* ---------- Environment reflections (equirect canvas: sky, sun, sea) ---------- */
        var sunDir = new THREE.Vector3();
        var phi = THREE.MathUtils.degToRad(90 - 17);      // elevation ~17°
        var theta = THREE.MathUtils.degToRad(138);
        sunDir.setFromSphericalCoords(1, phi, theta);
        (function makeEnvironment() {
          var c = document.createElement('canvas'); c.width = 1024; c.height = 512;
          var g = c.getContext('2d');
          var grad = g.createLinearGradient(0, 0, 0, 512);
          grad.addColorStop(0, '#3a7ca8');
          grad.addColorStop(0.42, '#9dc3d8');
          grad.addColorStop(0.5, '#d9e6ec');
          grad.addColorStop(0.54, '#2c5a72');
          grad.addColorStop(1, '#0a2e44');
          g.fillStyle = grad; g.fillRect(0, 0, 1024, 512);
          var sunU = ((Math.atan2(sunDir.x, -sunDir.z) / (Math.PI * 2)) + 0.5) * 1024;
          var sunV = (0.5 - Math.asin(THREE.MathUtils.clamp(sunDir.y, -1, 1)) / Math.PI) * 512;
          var glow = g.createRadialGradient(sunU, sunV, 4, sunU, sunV, 190);
          glow.addColorStop(0, 'rgba(255,244,214,1)');
          glow.addColorStop(0.12, 'rgba(255,226,160,0.85)');
          glow.addColorStop(1, 'rgba(255,226,160,0)');
          g.fillStyle = glow; g.fillRect(0, 0, 1024, 512);
          var tex = new THREE.CanvasTexture(c);
          tex.mapping = THREE.EquirectangularReflectionMapping;
          tex.colorSpace = THREE.SRGBColorSpace;
          scene.environment = tex;
        })();

        /* ---------- Sky dome (gradient + sun glow shader) ---------- */
        var skyDome = new THREE.Mesh(
          new THREE.SphereGeometry(2600, 32, 20),
          new THREE.ShaderMaterial({
            side: THREE.BackSide,
            depthWrite: false,
            uniforms: {
              uSunDir: { value: sunDir },
              uZenith: { value: new THREE.Color(0x2f6d9d) },
              uHorizon: { value: new THREE.Color(0xcfe0e8) },
              uWarm: { value: new THREE.Color(0xf6cf9a) }
            },
            vertexShader: [
              'varying vec3 vDir;',
              'void main() {',
              '  vDir = normalize(position);',
              '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
              '  gl_Position = projectionMatrix * mv;',
              '}'
            ].join('\n'),
            fragmentShader: [
              'uniform vec3 uSunDir;',
              'uniform vec3 uZenith;',
              'uniform vec3 uHorizon;',
              'uniform vec3 uWarm;',
              'varying vec3 vDir;',
              'void main() {',
              '  vec3 d = normalize(vDir);',
              '  float h = clamp(d.y, -0.08, 1.0);',
              '  vec3 col = mix(uHorizon, uZenith, pow(max(h, 0.0), 0.55));',
              '  float sunAmt = max(dot(d, uSunDir), 0.0);',
              '  col += uWarm * pow(sunAmt, 18.0) * 0.45;',
              '  col += vec3(1.0, 0.93, 0.78) * pow(sunAmt, 700.0) * 2.4;',
              '  col += uWarm * pow(sunAmt, 3.0) * 0.12 * (1.0 - abs(d.y));',
              '  if (d.y < 0.0) col = mix(col, uHorizon * 0.92, clamp(-d.y * 8.0, 0.0, 1.0));',
              '  gl_FragColor = vec4(col, 1.0);',
              '}'
            ].join('\n')
          })
        );
        scene.add(skyDome);

        var sun = new THREE.DirectionalLight(0xffe3b3, 3.2);
        sun.position.copy(sunDir).multiplyScalar(120);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.camera.left = -26; sun.shadow.camera.right = 26;
        sun.shadow.camera.top = 26; sun.shadow.camera.bottom = -26;
        sun.shadow.camera.near = 40; sun.shadow.camera.far = 220;
        sun.shadow.bias = -0.0004;
        sun.shadow.normalBias = 0.02;
        scene.add(sun);
        scene.add(new THREE.HemisphereLight(0xbfd9e8, 0x1d3d4a, 0.55));

        /* ---------- Waves (shared JS / GLSL model) ---------- */
        // dirX, dirZ, steepness, wavelength
        var WAVES = [
          [ 1.0,  0.35, 0.16, 62 ],
          [ 0.72, -0.68, 0.14, 34 ],
          [-0.45,  0.89, 0.11, 19 ],
          [ 0.28,  1.0,  0.07, 10 ],
          [-0.9,  -0.2,  0.05,  5.5 ]
        ];
        var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        var AMP = reduced ? 0.55 : 1.0;

        function waveHeight(x, z, t) {
          var y = 0;
          for (var i = 0; i < WAVES.length; i++) {
            var w = WAVES[i];
            var len = Math.hypot(w[0], w[1]);
            var dx = w[0] / len, dz = w[1] / len;
            var k = 2 * Math.PI / w[3];
            var c = Math.sqrt(9.8 / k);
            var a = (w[2] / k) * AMP;
            y += a * Math.sin(k * (dx * x + dz * z - c * t));
          }
          return y;
        }

        /* ---------- Ocean ---------- */
        function makeNoiseTexture(size) {
          var c = document.createElement('canvas'); c.width = c.height = size;
          var g = c.getContext('2d');
          var img = g.createImageData(size, size);
          // tileable value noise via layered random + wrap blending
          var grid = 8, vals = [];
          for (var i = 0; i < grid * grid; i++) vals.push(Math.random());
          function sample(u, v) {
            var x = u * grid, y = v * grid;
            var x0 = Math.floor(x) % grid, y0 = Math.floor(y) % grid;
            var x1 = (x0 + 1) % grid, y1 = (y0 + 1) % grid;
            var fx = x - Math.floor(x), fy = y - Math.floor(y);
            fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
            var a = vals[y0 * grid + x0], b = vals[y0 * grid + x1];
            var cc = vals[y1 * grid + x0], d = vals[y1 * grid + x1];
            return a + (b - a) * fx + (cc - a) * fy + (a - b - cc + d) * fx * fy;
          }
          for (var py = 0; py < size; py++) {
            for (var px = 0; px < size; px++) {
              var u = px / size, v = py / size;
              var n = sample(u, v) * 0.55 + sample(u * 2 % 1, v * 2 % 1) * 0.3 + sample(u * 4 % 1, v * 4 % 1) * 0.15;
              var idx = (py * size + px) * 4;
              img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = Math.floor(n * 255);
              img.data[idx + 3] = 255;
            }
          }
          g.putImageData(img, 0, 0);
          var tex = new THREE.CanvasTexture(c);
          tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
          return tex;
        }

        var oceanUniforms = {
          uTime: { value: 0 },
          uSunDir: { value: sunDir.clone() },
          uNoise: { value: makeNoiseTexture(256) },
          uDeep: { value: new THREE.Color(0x0a3a56) },
          uShallow: { value: new THREE.Color(0x1a6d8c) },
          uSky: { value: new THREE.Color(0xa8c8d8) },
          uFogColor: { value: FOG_COLOR },
          uFogNear: { value: 120 },
          uFogFar: { value: 780 },
          uAmp: { value: AMP }
        };

        var waveGLSL = '';
        WAVES.forEach(function (w) {
          var len = Math.hypot(w[0], w[1]);
          waveGLSL += 'gerstner(vec2(' + (w[0] / len).toFixed(4) + ',' + (w[1] / len).toFixed(4) + '), ' +
            w[2].toFixed(3) + ', ' + w[3].toFixed(2) + ', pos, tangent, binormal, crest);\n';
        });

        var oceanMat = new THREE.ShaderMaterial({
          uniforms: oceanUniforms,
          vertexShader: [
            'uniform float uTime;',
            'uniform float uAmp;',
            'varying vec3 vWorld;',
            'varying vec3 vNormal;',
            'varying float vCrest;',
            'void gerstner(vec2 dir, float steep, float len, inout vec3 p, inout vec3 tang, inout vec3 binorm, inout float crest) {',
            '  float k = 6.28318 / len;',
            '  float c = sqrt(9.8 / k);',
            '  float f = k * (dot(dir, p.xz) - c * uTime);',
            '  float a = steep / k * uAmp;',
            '  float sf = sin(f), cf = cos(f);',
            '  p.x += dir.x * a * cf;',
            '  p.z += dir.y * a * cf;',
            '  p.y += a * sf;',
            '  float wa = k * a;',
            '  tang += vec3(-dir.x * dir.x * wa * sf, dir.x * wa * cf, -dir.x * dir.y * wa * sf);',
            '  binorm += vec3(-dir.x * dir.y * wa * sf, dir.y * wa * cf, -dir.y * dir.y * wa * sf);',
            '  crest += a * sf;',
            '}',
            'void main() {',
            '  vec3 pos = (modelMatrix * vec4(position, 1.0)).xyz;',
            '  vec3 tangent = vec3(1.0, 0.0, 0.0);',
            '  vec3 binormal = vec3(0.0, 0.0, 1.0);',
            '  float crest = 0.0;',
            waveGLSL,
            '  vNormal = normalize(cross(binormal, tangent));',
            '  vWorld = pos;',
            '  vCrest = crest;',
            '  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform float uTime;',
            'uniform vec3 uSunDir;',
            'uniform sampler2D uNoise;',
            'uniform vec3 uDeep;',
            'uniform vec3 uShallow;',
            'uniform vec3 uSky;',
            'uniform vec3 uFogColor;',
            'uniform float uFogNear;',
            'uniform float uFogFar;',
            'varying vec3 vWorld;',
            'varying vec3 vNormal;',
            'varying float vCrest;',
            'void main() {',
            '  vec2 hullP = vec2(vWorld.x / 3.55, vWorld.z / 13.9);',
            '  float hullD = dot(hullP, hullP);',
            '  if (hullD < 1.0) discard;',
            '  vec3 V = normalize(cameraPosition - vWorld);',
            '  float n1 = texture2D(uNoise, vWorld.xz * 0.012 + vec2(uTime * 0.014, uTime * 0.009)).r;',
            '  float n2 = texture2D(uNoise, vWorld.xz * 0.045 - vec2(uTime * 0.021, -uTime * 0.013)).r;',
            '  float n3 = texture2D(uNoise, vWorld.xz * 0.16 + vec2(-uTime * 0.05, uTime * 0.037)).r;',
            '  vec3 N = normalize(vNormal + vec3(n1 - 0.5, 0.0, n2 - 0.5) * 0.35 + vec3(n3 - 0.5, 0.0, n1 - 0.5) * 0.18);',
            '  float fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);',
            '  fres = mix(0.04, 1.0, fres);',
            '  float depthTint = clamp(vCrest * 0.9 + 0.42, 0.0, 1.0);',
            '  vec3 col = mix(uDeep, uShallow, depthTint * 0.55);',
            '  col = mix(col, uSky, fres * 0.75);',
            '  vec3 R = reflect(-uSunDir, N);',
            '  float spec = pow(max(dot(R, V), 0.0), 720.0) * 2.6 + pow(max(dot(R, V), 0.0), 90.0) * 0.35;',
            '  col += vec3(1.0, 0.86, 0.62) * spec;',
            '  float foamBand = smoothstep(0.55, 0.95, vCrest + (n2 - 0.5) * 0.55);',
            '  float foamTex = smoothstep(0.45, 0.8, n1 * 0.6 + n3 * 0.4);',
            '  col = mix(col, vec3(0.92, 0.97, 0.98), foamBand * foamTex * 0.5);',
            '  float hullFoam = (1.0 - smoothstep(1.0, 1.4, hullD)) * smoothstep(0.3, 0.7, n2 * 0.6 + n3 * 0.4);',
            '  col = mix(col, vec3(0.93, 0.97, 0.98), hullFoam * 0.6);',
            '  float dist = length(cameraPosition - vWorld);',
            '  float f = smoothstep(uFogNear, uFogFar, dist);',
            '  col = mix(col, uFogColor, f);',
            '  float alpha = clamp(0.8 + fres * 0.2 + foamBand * foamTex * 0.2, 0.0, 1.0);',
            '  gl_FragColor = vec4(col, alpha);',
            '}'
          ].join('\n'),
          transparent: true
        });

        var ocean = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600, 220, 220), oceanMat);
        ocean.rotation.x = -Math.PI / 2;
        ocean.renderOrder = 1;
        scene.add(ocean);

        // Deep water body below the surface — gives the transparency real depth
        var abyss = new THREE.Mesh(
          new THREE.CircleGeometry(1000, 40),
          new THREE.MeshBasicMaterial({ color: 0x052a40 })
        );
        abyss.rotation.x = -Math.PI / 2;
        abyss.position.y = -16;
        scene.add(abyss);

        /* ---------- Hull foam collar ---------- */
        function makeFoamTexture() {
          var c = document.createElement('canvas'); c.width = 512; c.height = 256;
          var g = c.getContext('2d');
          var grad = g.createRadialGradient(256, 128, 40, 256, 128, 250);
          grad.addColorStop(0, 'rgba(255,255,255,0)');
          grad.addColorStop(0.55, 'rgba(255,255,255,0.10)');
          grad.addColorStop(0.78, 'rgba(255,255,255,0.55)');
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          g.fillStyle = grad; g.fillRect(0, 0, 512, 256);
          for (var i = 0; i < 2600; i++) {
            var a = Math.random() * Math.PI * 2;
            var r = 150 + Math.random() * 95;
            var x = 256 + Math.cos(a) * r, y = 128 + Math.sin(a) * r * 0.5;
            g.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.5).toFixed(2) + ')';
            g.beginPath(); g.arc(x, y, Math.random() * 2.6 + 0.4, 0, 7); g.fill();
          }
          var tex = new THREE.CanvasTexture(c);
          return tex;
        }
        var foamCollar = new THREE.Mesh(
          new THREE.PlaneGeometry(38, 13),
          new THREE.MeshBasicMaterial({ map: makeFoamTexture(), transparent: true, opacity: 0.75, depthWrite: false })
        );
        foamCollar.rotation.x = -Math.PI / 2;
        foamCollar.renderOrder = 2;
        scene.add(foamCollar);

        /* ================= YACHT ================= */
        var yacht = new THREE.Group();
        scene.add(yacht);

        var M = {
          gelcoat: new THREE.MeshPhysicalMaterial({ color: 0xf2f5f6, roughness: 0.16, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.08, envMapIntensity: 0.9 }),
          hullDark: new THREE.MeshPhysicalMaterial({ color: 0x14242f, roughness: 0.3, metalness: 0.1, clearcoat: 0.6, envMapIntensity: 0.7 }),
          glass: new THREE.MeshPhysicalMaterial({ color: 0x0b1a26, roughness: 0.06, metalness: 0.9, envMapIntensity: 1.4 }),
          chrome: new THREE.MeshStandardMaterial({ color: 0xdfe6ea, roughness: 0.14, metalness: 1.0, envMapIntensity: 1.2 }),
          darkTrim: new THREE.MeshStandardMaterial({ color: 0x1c262c, roughness: 0.55, metalness: 0.2 }),
          cushion: new THREE.MeshStandardMaterial({ color: 0xd9d4c7, roughness: 0.9, metalness: 0 }),
          cushionBlue: new THREE.MeshStandardMaterial({ color: 0x2e4d63, roughness: 0.85, metalness: 0 }),
          rubber: new THREE.MeshStandardMaterial({ color: 0x11181c, roughness: 0.95, metalness: 0 })
        };

        function teakTexture() {
          var c = document.createElement('canvas'); c.width = 512; c.height = 512;
          var g = c.getContext('2d');
          g.fillStyle = '#8a6844'; g.fillRect(0, 0, 512, 512);
          var rows = 10;
          for (var r = 0; r < rows; r++) {
            var y = r * 512 / rows;
            var shade = 0.9 + Math.random() * 0.2;
            g.fillStyle = 'rgb(' + Math.floor(138 * shade) + ',' + Math.floor(104 * shade) + ',' + Math.floor(68 * shade) + ')';
            g.fillRect(0, y, 512, 512 / rows - 2);
            g.fillStyle = 'rgba(60,40,20,0.55)';
            g.fillRect(0, y + 512 / rows - 2, 512, 2);
            var seam = Math.random() * 512;
            g.fillRect(seam, y, 2, 512 / rows - 2);
            for (var s = 0; s < 26; s++) {
              g.strokeStyle = 'rgba(90,60,30,' + (Math.random() * 0.16).toFixed(2) + ')';
              g.lineWidth = 1;
              var gy = y + Math.random() * (512 / rows - 4);
              g.beginPath(); g.moveTo(0, gy);
              g.bezierCurveTo(150, gy + 2, 340, gy - 2, 512, gy + 1); g.stroke();
            }
          }
          var tex = new THREE.CanvasTexture(c);
          tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
          tex.repeat.set(0.14, 0.55);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 8;
          return tex;
        }
        M.teak = new THREE.MeshStandardMaterial({ map: teakTexture(), roughness: 0.75, metalness: 0 });

        var HULL_LEN = 27, HULL_BEAM = 6.6, DECK_Y = 1.12;

        function halfWidth(t) { // t: 0 = stern, 1 = bow
          var bow = t > 0.55 ? Math.sqrt(Math.max(0.015, 1 - Math.pow((t - 0.55) / 0.45, 2))) : 1;
          var stern = t < 0.1 ? 0.9 + 0.1 * (t / 0.1) : 1;
          return (HULL_BEAM / 2) * Math.min(bow, 1) * stern;
        }
        function hullShape() {
          var s = new THREE.Shape();
          var N = 28, pts = [];
          for (var i = 0; i <= N; i++) { var t = i / N; pts.push([ -HULL_LEN / 2 + t * HULL_LEN, halfWidth(t) ]); }
          s.moveTo(pts[0][0], -pts[0][1]);
          for (var j = 1; j < pts.length; j++) s.lineTo(pts[j][0], -pts[j][1]);
          for (var k = pts.length - 2; k >= 0; k--) s.lineTo(pts[k][0], pts[k][1]);
          s.closePath();
          return s;
        }

        // Hull shell — extruded deck outline with a deep bevel forming the rounded bottom
        var hullGeo = new THREE.ExtrudeGeometry(hullShape(), {
          depth: 0.55, bevelEnabled: true, bevelThickness: 1.05, bevelSize: 0.78, bevelSegments: 5, steps: 1
        });
        hullGeo.rotateX(-Math.PI / 2);
        hullGeo.rotateY(Math.PI / 2);
        hullGeo.scale(1, 0.82, 1);
        var hull = new THREE.Mesh(hullGeo, M.gelcoat);
        hull.position.y = -0.21;
        hull.castShadow = true; hull.receiveShadow = true;
        yacht.add(hull);

        // Dark waterline band — thin slab following the hull outline at the waterline
        var bandGeo = new THREE.ExtrudeGeometry(hullShape(), {
          depth: 0.34, bevelEnabled: false, steps: 1
        });
        bandGeo.rotateX(-Math.PI / 2);
        bandGeo.rotateY(Math.PI / 2);
        bandGeo.scale(1.02, 1, 1.008);
        var band = new THREE.Mesh(bandGeo, M.hullDark);
        band.position.y = -0.12;
        yacht.add(band);

        // Deck
        var deckGeo = new THREE.ShapeGeometry(hullShape(), 24);
        deckGeo.rotateX(-Math.PI / 2);
        deckGeo.rotateY(Math.PI / 2);
        var deck = new THREE.Mesh(deckGeo, M.teak);
        deck.position.y = DECK_Y;
        deck.receiveShadow = true;
        yacht.add(deck);

        // Cap rail — rounded tube following the deck edge
        (function capRail() {
          var pts = [];
          var steps = 44;
          for (var i = 0; i <= steps; i++) {
            var t1 = i / steps, z1 = -HULL_LEN / 2 + t1 * HULL_LEN;
            pts.push(new THREE.Vector3(-(halfWidth((HULL_LEN / 2 - z1) / HULL_LEN) - 0.05), DECK_Y + 0.03, z1));
          }
          for (var j = steps; j >= 0; j--) {
            var t2 = j / steps, z2 = -HULL_LEN / 2 + t2 * HULL_LEN;
            pts.push(new THREE.Vector3(halfWidth((HULL_LEN / 2 - z2) / HULL_LEN) - 0.05, DECK_Y + 0.03, z2));
          }
          var rail = new THREE.Mesh(
            new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 140, 0.05, 8, true), M.gelcoat);
          rail.castShadow = true;
          yacht.add(rail);
        })();

        function roundedBoxGeo(w, h, d, r) {
          r = Math.max(0.01, Math.min(r, h / 2 - 0.01, w / 2 - 0.01, d / 2 - 0.01));
          var s = new THREE.Shape();
          var x = -w / 2, y = -d / 2;
          s.moveTo(x + r, y);
          s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
          s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
          s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
          s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
          var g = new THREE.ExtrudeGeometry(s, {
            depth: Math.max(0.01, h - 2 * r), bevelEnabled: true,
            bevelThickness: r, bevelSize: r * 0.9, bevelSegments: 3, steps: 1, curveSegments: 6
          });
          g.rotateX(-Math.PI / 2);
          g.translate(0, -(h - 2 * r) / 2, 0);
          return g;
        }
        function rbox(w, h, d, mat, x, y, z, parent) {
          var m = new THREE.Mesh(roundedBoxGeo(w, h, d, Math.min(0.09, h * 0.3)), mat);
          m.position.set(x, y, z);
          m.castShadow = true; m.receiveShadow = true;
          (parent || yacht).add(m);
          return m;
        }

        // Main superstructure
        rbox(4.5, 1.35, 10.6, M.gelcoat, 0, DECK_Y + 0.66, 0.6);
        // Window band
        var winBand = rbox(4.62, 0.58, 9.6, M.glass, 0, DECK_Y + 1.06, 0.5);
        winBand.castShadow = false;
        // Roof
        rbox(4.7, 0.16, 10.9, M.gelcoat, 0, DECK_Y + 1.42, 0.6);
        // Side window mullions
        for (var wi = 0; wi < 5; wi++) {
          var mz = -3.6 + wi * 2.0;
          rbox(4.66, 0.6, 0.09, M.gelcoat, 0, DECK_Y + 1.06, mz).castShadow = false;
        }
        // Portholes on hull sides
        [-1, 1].forEach(function (side) {
          for (var pi = 0; pi < 4; pi++) {
            var pz = -4.5 + pi * 2.6;
            var port = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.06, 20), M.glass);
            port.rotation.z = Math.PI / 2;
            port.position.set(side * (halfWidth((HULL_LEN / 2 - pz) / HULL_LEN) - 0.03), 0.05, pz);
            port.rotation.y = side > 0 ? 0.12 : -0.12;
            yacht.add(port);
            var rim = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.028, 8, 20), M.chrome);
            rim.position.copy(port.position);
            rim.rotation.y = Math.PI / 2;
            yacht.add(rim);
          }
        });

        // Flybridge
        rbox(3.7, 0.95, 5.6, M.gelcoat, 0, DECK_Y + 1.98, -0.4);
        var shield = rbox(3.5, 0.62, 0.1, M.glass, 0, DECK_Y + 2.28, -3.05);
        shield.rotation.x = -0.28;
        rbox(3.9, 0.14, 6.0, M.gelcoat, 0, DECK_Y + 2.52, -0.3); // flybridge roof / hardtop base
        // Helm console + wheel on flybridge
        rbox(1.7, 0.55, 0.5, M.darkTrim, 0, DECK_Y + 1.95, -2.5);
        var wheel = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.03, 8, 24), M.darkTrim);
        wheel.position.set(0, DECK_Y + 2.32, -2.42); wheel.rotation.x = -0.5;
        yacht.add(wheel);
        rbox(1.9, 0.42, 0.55, M.cushion, 0, DECK_Y + 1.72, -1.2); // helm bench base
        rbox(1.9, 0.55, 0.14, M.cushion, 0, DECK_Y + 2.05, -0.95); // bench back

        // Radar arch + mast
        var archGeo = new THREE.TorusGeometry(1.85, 0.09, 10, 28, Math.PI);
        var arch = new THREE.Mesh(archGeo, M.gelcoat);
        arch.position.set(0, DECK_Y + 2.55, 1.9);
        arch.castShadow = true;
        yacht.add(arch);
        var radarPivot = new THREE.Group();
        radarPivot.position.set(0, DECK_Y + 4.42, 1.9);
        var radarBar = rbox(1.5, 0.09, 0.24, M.gelcoat, 0, 0, 0, radarPivot);
        radarBar.castShadow = false;
        yacht.add(radarPivot);
        var mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 1.7, 8), M.chrome);
        mast.position.set(0, DECK_Y + 3.3, -3.3);
        yacht.add(mast);
        [-0.9, 0.9].forEach(function (ax) {
          var ant = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, 1.3, 6), M.darkTrim);
          ant.position.set(ax, DECK_Y + 3.15, 2.6);
          yacht.add(ant);
        });
        // Navigation lights
        function navLight(color, x, y, z) {
          var l = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10),
            new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: 2.4 }));
          l.position.set(x, y, z); yacht.add(l);
        }
        navLight(0xff2a1a, -2.15, DECK_Y + 1.5, -1.8);
        navLight(0x1aff5a, 2.15, DECK_Y + 1.5, -1.8);
        navLight(0xfff2cc, 0, DECK_Y + 4.25, -3.3);

        // Aft cockpit: sofa + table
        rbox(3.4, 0.5, 0.9, M.cushion, 0, DECK_Y + 0.26, 8.6);
        rbox(3.4, 0.62, 0.18, M.cushion, 0, DECK_Y + 0.72, 9.05);
        rbox(0.7, 0.45, 0.7, M.cushionBlue, -1.75, DECK_Y + 0.24, 7.2);
        rbox(0.7, 0.45, 0.7, M.cushionBlue, 1.75, DECK_Y + 0.24, 7.2);
        var tableTop = rbox(1.9, 0.07, 1.0, M.teak, 0, DECK_Y + 0.62, 7.3);
        tableTop.castShadow = false;
        var tableLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.6, 10), M.chrome);
        tableLeg.position.set(0, DECK_Y + 0.3, 7.3); yacht.add(tableLeg);

        // Bow sun pad + anchor gear
        rbox(2.5, 0.22, 3.0, M.cushion, 0, DECK_Y + 0.12, -9.6);
        rbox(0.8, 0.28, 0.6, M.darkTrim, 0, DECK_Y + 0.15, -12.1);
        var windlass = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 12), M.chrome);
        windlass.rotation.z = Math.PI / 2;
        windlass.position.set(0, DECK_Y + 0.32, -12.1);
        yacht.add(windlass);

        // Swim platform
        rbox(5.4, 0.18, 1.5, M.teak, 0, 0.42, HULL_LEN / 2 + 0.55);
        // Stern drives hint (below waterline)
        [-1.1, 1.1].forEach(function (dx) {
          var drive = rbox(0.34, 0.7, 0.9, M.hullDark, dx, -0.35, HULL_LEN / 2 - 0.4);
          drive.castShadow = false;
        });

        // Railings: posts + double rail following the deck edge
        (function railings() {
          var railMat = M.chrome;
          var topPts = [], midPts = [];
          var steps = 44;
          function edgePoint(t, side, lift) {
            var z = -HULL_LEN / 2 + t * HULL_LEN;
            var x = side * (halfWidth((HULL_LEN / 2 - z) / HULL_LEN) - 0.14);
            return new THREE.Vector3(x, DECK_Y + lift, z);
          }
          var outline = [];
          for (var i = 0; i <= steps; i++) outline.push(edgePoint(i / steps, -1, 0.92));
          for (var j = steps; j >= 0; j--) outline.push(edgePoint(j / steps, 1, 0.92));
          var topCurve = new THREE.CatmullRomCurve3(outline, true);
          var topRail = new THREE.Mesh(new THREE.TubeGeometry(topCurve, 140, 0.032, 8, true), railMat);
          topRail.castShadow = true;
          yacht.add(topRail);
          var midOutline = outline.map(function (p) { return new THREE.Vector3(p.x, DECK_Y + 0.5, p.z); });
          var midRail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midOutline, true), 140, 0.02, 8, true), railMat);
          yacht.add(midRail);
          var postGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.92, 6);
          var posts = new THREE.InstancedMesh(postGeo, railMat, 46);
          var mtx = new THREE.Matrix4();
          for (var p = 0; p < 46; p++) {
            var pt = topCurve.getPoint(p / 46);
            mtx.makeTranslation(pt.x, DECK_Y + 0.46, pt.z);
            posts.setMatrixAt(p, mtx);
          }
          yacht.add(posts);
        })();

        // Cleats
        [[-2.9, -6], [2.9, -6], [-3.05, 4], [3.05, 4]].forEach(function (cp) {
          rbox(0.3, 0.07, 0.09, M.chrome, cp[0], DECK_Y + 0.05, cp[1]).castShadow = false;
        });

        /* ================= CHARACTER ================= */
        var skinMat = new THREE.MeshStandardMaterial({ color: 0xc98d64, roughness: 0.62, metalness: 0 });
        var shirtMat = new THREE.MeshStandardMaterial({ color: 0x274b63, roughness: 0.85, metalness: 0 });
        var pantsMat = new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.9, metalness: 0 });
        var shoeMat = new THREE.MeshStandardMaterial({ color: 0xe8e8e6, roughness: 0.6, metalness: 0 });
        var hairMat = new THREE.MeshStandardMaterial({ color: 0x2a1d13, roughness: 0.85, metalness: 0 });

        function capsule(r, len, mat) {
          var m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 14), mat);
          m.castShadow = true;
          return m;
        }
        function limb(r, len, mat) {
          var g = new THREE.Group();
          var m = capsule(r, len, mat);
          m.position.y = -len / 2;
          g.add(m);
          return g;
        }

        var player = new THREE.Group();       // root at feet, child of yacht
        var body = new THREE.Group();         // bobbing body above hips
        body.position.y = 0.98;
        player.add(body);
        yacht.add(player);
        player.position.set(0, DECK_Y + 0.005, 6.4);

        // Torso (shirt) — slightly tapered capsule
        var torso = capsule(0.155, 0.34, shirtMat);
        torso.scale.set(1.18, 1, 0.78);
        torso.position.y = 0.28;
        body.add(torso);
        // Shirt collar + hem
        var collar = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.02, 8, 18), shirtMat);
        collar.position.y = 0.52; collar.rotation.x = Math.PI / 2 - 0.25;
        body.add(collar);
        var hem = new THREE.Mesh(new THREE.CylinderGeometry(0.168, 0.175, 0.05, 18), shirtMat);
        hem.scale.set(1.12, 1, 0.78);
        hem.position.y = 0.06;
        body.add(hem);
        // Hips (pants)
        var hips = capsule(0.15, 0.1, pantsMat);
        hips.scale.set(1.1, 1, 0.8);
        hips.position.y = 0.02;
        body.add(hips);
        // Belt
        var belt = new THREE.Mesh(new THREE.CylinderGeometry(0.163, 0.163, 0.045, 18),
          new THREE.MeshStandardMaterial({ color: 0x4a3421, roughness: 0.7, metalness: 0.1 }));
        belt.scale.set(1.1, 1, 0.8);
        belt.position.y = 0.1;
        body.add(belt);
        // Neck + head
        var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.09, 10), skinMat);
        neck.position.y = 0.56; neck.castShadow = true;
        body.add(neck);
        var headG = new THREE.Group();
        headG.position.y = 0.62;
        body.add(headG);
        var head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 24, 18), skinMat);
        head.scale.set(0.88, 1.08, 0.94);
        head.position.y = 0.1;
        head.castShadow = true;
        headG.add(head);
        var hair = new THREE.Mesh(new THREE.SphereGeometry(0.118, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat);
        hair.scale.set(0.9, 1.1, 0.96);
        hair.position.set(0, 0.115, -0.008);
        headG.add(hair);
        // Ears hint
        [-1, 1].forEach(function (s) {
          var ear = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), skinMat);
          ear.position.set(s * 0.102, 0.1, 0);
          headG.add(ear);
        });
        // Face: eyes, brows, nose — head front is +Z
        var eyeMat = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.35, metalness: 0 });
        [-1, 1].forEach(function (s) {
          var eye = new THREE.Mesh(new THREE.SphereGeometry(0.0135, 10, 10), eyeMat);
          eye.position.set(s * 0.042, 0.115, 0.1);
          eye.scale.set(1, 0.82, 0.55);
          headG.add(eye);
          var brow = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.008, 0.01), hairMat);
          brow.position.set(s * 0.043, 0.152, 0.102);
          brow.rotation.z = s * -0.12;
          headG.add(brow);
        });
        var nose = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 8), skinMat);
        nose.position.set(0, 0.085, 0.108);
        nose.scale.set(0.8, 1.15, 0.8);
        headG.add(nose);

        // Arms: shoulder pivot -> upper arm (sleeve then skin), elbow pivot -> forearm + hand
        function makeArm(side) {
          var shoulder = new THREE.Group();
          shoulder.position.set(side * 0.21, 0.47, 0);
          body.add(shoulder);
          var upper = limb(0.05, 0.2, shirtMat);
          shoulder.add(upper);
          var sleeveEnd = new THREE.Group(); sleeveEnd.position.y = -0.13; upper.add(sleeveEnd);
          var elbow = new THREE.Group();
          elbow.position.y = -0.27;
          shoulder.add(elbow);
          var fore = limb(0.042, 0.19, skinMat);
          elbow.add(fore);
          var hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 10), skinMat);
          hand.scale.set(0.8, 1.25, 0.9);
          hand.position.y = -0.3;
          elbow.add(hand);
          hand.castShadow = true;
          return { shoulder: shoulder, elbow: elbow };
        }
        var armL = makeArm(-1), armR = makeArm(1);

        // Legs: hip pivot -> thigh (pants), knee pivot -> shin (skin) + shoe
        function makeLeg(side) {
          var hip = new THREE.Group();
          hip.position.set(side * 0.095, 0, 0);
          player.add(hip);
          var thigh = limb(0.068, 0.3, pantsMat);
          hip.add(thigh);
          var knee = new THREE.Group();
          knee.position.y = -0.44;
          hip.add(knee);
          var shin = limb(0.05, 0.3, skinMat);
          knee.add(shin);
          var shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.055, 0.24), shoeMat);
          shoe.position.set(0, -0.485, 0.045);
          shoe.castShadow = true;
          knee.add(shoe);
          var sole = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.022, 0.25),
            new THREE.MeshStandardMaterial({ color: 0x8c8f8c, roughness: 0.8, metalness: 0 }));
          sole.position.set(0, -0.53, 0.045);
          knee.add(sole);
          return { hip: hip, knee: knee };
        }
        var legL = makeLeg(-1), legR = makeLeg(1);
        legL.hip.position.y = legR.hip.position.y = 0.98;

        /* ---------- Walkable deck constraints ---------- */
        var OBSTACLES = [
          { x: 2.55, zMin: -4.6, zMax: 5.9 },    // superstructure
          { x: 1.15, zMin: 6.65, zMax: 7.95 },   // cockpit table
          { x: 2.3, zMin: 8.0, zMax: 9.35 },     // aft sofa + side chairs
          { x: 1.5, zMin: -11.3, zMax: -7.9 }    // bow sun pad
        ];
        function clampToDeck(p) {
          p.z = Math.max(-12.3, Math.min(10.6, p.z));
          var t = (HULL_LEN / 2 - p.z) / HULL_LEN;
          var maxX = Math.max(0.4, halfWidth(t) - 0.5);
          p.x = Math.max(-maxX, Math.min(maxX, p.x));
          for (var i = 0; i < OBSTACLES.length; i++) {
            var b = OBSTACLES[i];
            if (Math.abs(p.x) < b.x && p.z > b.zMin && p.z < b.zMax) {
              var pushLeft = Math.abs(p.x + b.x), pushRight = Math.abs(p.x - b.x);
              var pushFwd = Math.abs(p.z - b.zMin), pushBack = Math.abs(p.z - b.zMax);
              var m = Math.min(pushLeft, pushRight, pushFwd, pushBack);
              if (m === pushLeft) p.x = -b.x;
              else if (m === pushRight) p.x = b.x;
              else if (m === pushFwd) p.z = b.zMin;
              else p.z = b.zMax;
            }
          }
          if (p.z < -11.4) p.z = -11.4;
        }

        /* ================= CONTROLS ================= */
        var keys = {};
        window.addEventListener('keydown', function (e) {
          keys[e.code] = true;
          if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].indexOf(e.code) >= 0) e.preventDefault();
        });
        window.addEventListener('keyup', function (e) { keys[e.code] = false; });

        var camYaw = -0.45, camPitch = 0.3, camDist = 7.6;
        var dragging = false, lastPX = 0, lastPY = 0;
        var stickVec = { x: 0, y: 0 };
        var stickEl = document.getElementById('stick');
        var knobEl = document.getElementById('stickKnob');
        var lookTouch = null, stickTouch = null, stickOrigin = { x: 0, y: 0 };

        canvas.addEventListener('pointerdown', function (e) {
          if (e.pointerType === 'touch') {
            if (e.clientX < window.innerWidth * 0.45 && e.clientY > window.innerHeight * 0.4 && stickTouch === null) {
              stickTouch = e.pointerId;
              stickOrigin.x = e.clientX; stickOrigin.y = e.clientY;
              stickEl.style.display = 'block';
              stickEl.style.left = e.clientX + 'px';
              stickEl.style.top = e.clientY + 'px';
            } else if (lookTouch === null) {
              lookTouch = e.pointerId; lastPX = e.clientX; lastPY = e.clientY;
            }
          } else {
            dragging = true; lastPX = e.clientX; lastPY = e.clientY;
          }
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', function (e) {
          if (e.pointerId === stickTouch) {
            var dx = e.clientX - stickOrigin.x, dy = e.clientY - stickOrigin.y;
            var len = Math.hypot(dx, dy), max = 44;
            if (len > max) { dx *= max / len; dy *= max / len; }
            stickVec.x = dx / max; stickVec.y = dy / max;
            knobEl.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
          } else if (e.pointerId === lookTouch || (dragging && e.pointerType !== 'touch')) {
            camYaw -= (e.clientX - lastPX) * 0.0052;
            camPitch += (e.clientY - lastPY) * 0.0042;
            camPitch = Math.max(0.06, Math.min(1.25, camPitch));
            lastPX = e.clientX; lastPY = e.clientY;
          }
        });
        function endPointer(e) {
          if (e.pointerId === stickTouch) {
            stickTouch = null; stickVec.x = 0; stickVec.y = 0;
            stickEl.style.display = 'none';
            knobEl.style.transform = 'translate(-50%,-50%)';
          }
          if (e.pointerId === lookTouch) lookTouch = null;
          if (e.pointerType !== 'touch') dragging = false;
        }
        canvas.addEventListener('pointerup', endPointer);
        canvas.addEventListener('pointercancel', endPointer);
        canvas.addEventListener('wheel', function (e) {
          e.preventDefault();
          camDist = Math.max(3.2, Math.min(17, camDist * (1 + e.deltaY * 0.0011)));
        }, { passive: false });
        canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

        /* ================= ANIMATION ================= */
        var lastNow = performance.now(), elapsed = 0;
        var walkPhase = 0, currentSpeed = 0, playerRot = Math.PI;
        var camPos = new THREE.Vector3(-4, 4.5, 15);
        var camTarget = new THREE.Vector3();
        var worldPos = new THREE.Vector3();
        var heave = 0, heaveVel = 0, pitchA = 0, pitchVel = 0, rollA = 0, rollVel = 0;
        var radarAngle = 0;

        function animate() {
          requestAnimationFrame(animate);
          try {
            var nowMs = performance.now();
            var dt = Math.min((nowMs - lastNow) / 1000, 0.05);
            lastNow = nowMs;
            elapsed += dt;
            var t = elapsed;

            oceanUniforms.uTime.value = t;

            /* Yacht buoyancy physics — spring/damper rigid body driven by five
               water probes (center, bow, stern, port, starboard). Buoyancy
               accelerates heave/pitch/roll toward the wave surface and drag
               damps the velocities, so the hull rides the waves with real
               inertia and a slight natural overshoot instead of gliding.
               Sign check: bow is -Z, so a higher bow wave needs rotation.x > 0
               to lift it; a higher starboard (+X) wave needs rotation.z > 0. */
            var sub = 2, sdt = dt / sub;
            for (var si = 0; si < sub; si++) {
              var pC = waveHeight(0, 0, t);
              var pBow = waveHeight(0, -11, t), pStern = waveHeight(0, 11, t);
              var pPort = waveHeight(-3, 0, t), pStar = waveHeight(3, 0, t);
              var tHeave = (pC + pBow + pStern + pPort + pStar) / 5;
              var tPitch = Math.atan2(pBow - pStern, 22) + player.position.z * 0.0008;
              var tRoll = Math.atan2(pStar - pPort, 6) - player.position.x * 0.004;
              heaveVel += ((tHeave - heave) * 7.0 - heaveVel * 3.1) * sdt;
              heave += heaveVel * sdt;
              pitchVel += ((tPitch - pitchA) * 5.0 - pitchVel * 2.6) * sdt;
              pitchA += pitchVel * sdt;
              rollVel += ((tRoll - rollA) * 6.0 - rollVel * 2.8) * sdt;
              rollA += rollVel * sdt;
            }
            pitchA = THREE.MathUtils.clamp(pitchA, -0.32, 0.32);
            rollA = THREE.MathUtils.clamp(rollA, -0.32, 0.32);
            yacht.position.y = heave;
            yacht.rotation.x = pitchA;
            yacht.rotation.z = rollA;
            yacht.rotation.y = Math.sin(t * 0.05) * 0.008;

            /* Foam collar rides the actual water surface at the hull */
            foamCollar.position.y = waveHeight(0, 0, t) + 0.04;
            foamCollar.material.opacity = 0.55 + Math.sin(t * 0.7) * 0.12;
            var fs = 1 + Math.sin(t * 0.45) * 0.012;
            foamCollar.scale.set(fs, fs, 1);

            radarAngle += dt * 1.4;
            radarPivot.rotation.y = radarAngle;

            /* Player movement (camera-relative) */
            var ix = 0, iz = 0;
            if (keys.KeyW || keys.ArrowUp) iz -= 1;
            if (keys.KeyS || keys.ArrowDown) iz += 1;
            if (keys.KeyA || keys.ArrowLeft) ix -= 1;
            if (keys.KeyD || keys.ArrowRight) ix += 1;
            ix += stickVec.x; iz += stickVec.y;
            var iLen = Math.hypot(ix, iz);
            if (iLen > 1) { ix /= iLen; iz /= iLen; iLen = 1; }
            var running = keys.ShiftLeft || keys.ShiftRight;
            var maxSpeed = running ? 4.4 : 2.3;
            var sinY = Math.sin(camYaw), cosY = Math.cos(camYaw);
            // camera forward on the ground plane (from camera toward player)
            var fwdX = -sinY, fwdZ = -cosY;
            var rgtX = cosY, rgtZ = -sinY;
            var mx = fwdX * -iz + rgtX * ix;
            var mz = fwdZ * -iz + rgtZ * ix;
            var moving = iLen > 0.08;
            var targetSpeed = moving ? maxSpeed * Math.min(1, iLen) : 0;
            currentSpeed += (targetSpeed - currentSpeed) * (1 - Math.exp(-dt * 10));

            if (moving) {
              var targetRot = Math.atan2(mx, mz);
              var diff = targetRot - playerRot;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              playerRot += diff * (1 - Math.exp(-dt * 12));
              player.position.x += mx * currentSpeed * dt;
              player.position.z += mz * currentSpeed * dt;
              clampToDeck(player.position);
            }
            player.rotation.y = playerRot;

            /* Procedural walk cycle */
            var sf = THREE.MathUtils.clamp(currentSpeed / 2.3, 0, 1.9);
            walkPhase += dt * (2.2 + currentSpeed * 1.55);
            var sw = Math.sin(walkPhase), sw2 = Math.sin(walkPhase + Math.PI);
            var amp = 0.52 * Math.min(1, sf + 0.15) * (currentSpeed > 0.05 ? 1 : 0);
            legL.hip.rotation.x = sw * amp;
            legR.hip.rotation.x = sw2 * amp;
            legL.knee.rotation.x = Math.max(0, -sw2) * 0.75 * (currentSpeed > 0.05 ? 1 : 0);
            legR.knee.rotation.x = Math.max(0, -sw) * 0.75 * (currentSpeed > 0.05 ? 1 : 0);
            armL.shoulder.rotation.x = sw2 * amp * 0.72;
            armR.shoulder.rotation.x = sw * amp * 0.72;
            armL.shoulder.rotation.z = 0.07 + Math.sin(t * 1.4) * 0.012;
            armR.shoulder.rotation.z = -0.07 - Math.sin(t * 1.4) * 0.012;
            armL.elbow.rotation.x = -0.18 - Math.max(0, sw) * 0.3 * (currentSpeed > 0.05 ? 1 : 0);
            armR.elbow.rotation.x = -0.18 - Math.max(0, sw2) * 0.3 * (currentSpeed > 0.05 ? 1 : 0);
            var bobA = Math.abs(Math.sin(walkPhase)) * 0.045 * Math.min(1, sf + 0.1);
            body.position.y = 0.98 + (currentSpeed > 0.05 ? bobA : Math.sin(t * 1.7) * 0.008) - THREE.MathUtils.clamp(heaveVel * 0.015, -0.01, 0.03);
            body.rotation.x = 0.06 * Math.min(1, sf) * (currentSpeed > 0.05 ? 1 : 0) - pitchA * 0.3 - pitchVel * 0.05;
            body.rotation.z = Math.sin(walkPhase) * 0.03 * (currentSpeed > 0.05 ? 1 : 0) - rollA * 0.35 - rollVel * 0.05;
            headG.rotation.y = Math.sin(t * 0.4) * 0.05 * (currentSpeed > 0.05 ? 0.3 : 1);

            /* Camera follow */
            player.getWorldPosition(worldPos);
            camTarget.set(worldPos.x, worldPos.y + 1.45, worldPos.z);
            var cx = camTarget.x + Math.sin(camYaw) * Math.cos(camPitch) * camDist;
            var cz = camTarget.z + Math.cos(camYaw) * Math.cos(camPitch) * camDist;
            var cy = camTarget.y + Math.sin(camPitch) * camDist;
            var minY = waveHeight(cx, cz, t) + 0.55;
            if (cy < minY) cy = minY;
            var cs = 1 - Math.exp(-dt * 7);
            camPos.x += (cx - camPos.x) * cs;
            camPos.y += (cy - camPos.y) * cs;
            camPos.z += (cz - camPos.z) * cs;
            camera.position.copy(camPos);
            camera.lookAt(camTarget.x, camTarget.y - 0.15, camTarget.z);

            sun.position.copy(sunDir).multiplyScalar(120).add(new THREE.Vector3(0, yacht.position.y, 0));
            sun.target = yacht;

            renderer.render(scene, camera);
          } catch (err) {
            errBox.style.display = 'block';
            errBox.textContent = 'Erro: ' + err.message;
            throw err;
          }
        }
        animate();

        window.addEventListener('resize', function () {
          camera.aspect = window.innerWidth / window.innerHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(window.innerWidth, window.innerHeight);
        });
      })();
