// Cold plate Surrogate Workbench. Copyright (c) 2027 Arif Hossain. All rights reserved.
// No part of this tool may be copied, modified or redistributed without written permission.
// The forward pass of a two-dimensional Fourier neural operator as PhysicsNeMo 2.3.0 builds it
// (physicsnemo.models.fno.FNO with FNO2DEncoder and SpectralConv2d), in plain JavaScript.
//
// It reads the tensors of a trained network from the file scripts/dev_web_export.py writes and needs nothing
// else: no PyTorch, no library. It trains nothing. What the network does, in the order of the code below:
//
//   1  two coordinate maps are appended to the input maps
//   2  lifting: a 1x1 convolution, GELU, a 1x1 convolution to the latent channels
//   3  the grid is padded with zeros at its far edges
//   4  Fourier layers: x <- act( conv1x1(x) + F^-1[ R . F[x] ] ), with R acting on the lowest modes only;
//      the last layer has no activation
//   5  the padding is cut off
//   6  decoder at every point: linear, SiLU, linear
//
// A layer keeps `modes` wave numbers along the last dimension and 2 x `modes` along the other, so the
// transforms are written out for those wave numbers alone; no fast Fourier transform is needed.
//
// Arrays are channel first: value (c, i, j) of a map of H by W is at c * H * W + i * W + j.
//
// The whole of it is one function, swbFno, so that its text can also be handed to a worker thread, which a
// page opened from the disk cannot start from a file. SWB.fno holds what it returns, and SWB.fno.source its
// text.
(function (root) {
  "use strict";

  function swbFno() {
    const TWO_PI = 2 * Math.PI;
    const now = () => globalThis.performance.now();

    // erf by the series with positive terms, 2/sqrt(pi) exp(-z^2) sum_n 2^n z^(2n+1) / (1 * 3 * ... * (2n+1))
    function erf(z) {
      const a = Math.abs(z);
      if (a > 6) return z > 0 ? 1 : -1;
      let term = a, sum = a;
      for (let n = 0; n < 400; n++) {
        term *= 2 * a * a / (2 * n + 3);
        sum += term;
        if (term < 1e-17 * sum) break;
      }
      const v = 2 / Math.sqrt(Math.PI) * Math.exp(-a * a) * sum;
      return z < 0 ? -v : v;
    }

    // GELU(x) = x Phi(x). Phi is tabulated once and read with linear interpolation: the error of Phi is below
    // 3e-8, less than the rounding of the 32-bit numbers PyTorch computes with.
    const GELU_X = 8, GELU_PER_UNIT = 1024;
    let geluTable = null;
    function makeGeluTable() {
      if (geluTable) return geluTable;
      const n = 2 * GELU_X * GELU_PER_UNIT + 2;
      geluTable = new Float64Array(n);
      for (let i = 0; i < n; i++) geluTable[i] = 0.5 * (1 + erf((i / GELU_PER_UNIT - GELU_X) / Math.SQRT2));
      return geluTable;
    }
    function gelu(v, tab) {
      if (v <= -GELU_X) return 0;
      if (v >= GELU_X) return v;
      const u = (v + GELU_X) * GELU_PER_UNIT, i = u | 0, f = u - i;
      return v * (tab[i] + f * (tab[i + 1] - tab[i]));
    }

    // torch.linspace(0, 1, n) in 32-bit floats
    function linspace32(n) {
      const v = new Float32Array(n), step = Math.fround(1 / (n - 1)), half = Math.floor(n / 2);
      for (let i = 0; i < n; i++) v[i] = i < half ? Math.fround(i * step) : 1 - Math.fround((n - 1 - i) * step);
      return v;
    }

    // dst (cout, n) = weight (cout, cin) . src (cin, n) + bias, four input channels at a time
    function conv1x1(src, cin, dst, cout, weight, bias, n) {
      for (let o = 0; o < cout; o++) {
        const d0 = o * n, wo = o * cin;
        dst.fill(bias[o], d0, d0 + n);
        let i = 0;
        for (; i + 4 <= cin; i += 4) {
          const w0 = weight[wo + i], w1 = weight[wo + i + 1], w2 = weight[wo + i + 2], w3 = weight[wo + i + 3];
          const s0 = i * n, s1 = s0 + n, s2 = s1 + n, s3 = s2 + n;
          for (let p = 0; p < n; p++) {
            dst[d0 + p] += w0 * src[s0 + p] + w1 * src[s1 + p] + w2 * src[s2 + p] + w3 * src[s3 + p];
          }
        }
        for (; i < cin; i++) {
          const w = weight[wo + i], s = i * n;
          for (let p = 0; p < n; p++) dst[d0 + p] += w * src[s + p];
        }
      }
    }

    class FNO2D {
      // manifest: the parsed models/<name>.json; buffer: the ArrayBuffer of the weights file it names
      constructor(manifest, buffer) {
        const m = manifest;
        if (m.format !== 1 || m.dtype !== "float32" || m.byte_order !== "little") throw new Error("unknown weights format");
        if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) throw new Error("this machine is not little-endian");
        if (buffer.byteLength !== m.bytes) throw new Error(`the weights file has ${buffer.byteLength} bytes, expected ${m.bytes}`);
        if (m.activation !== "gelu" || m.decoder_activation !== "silu" || !m.coord_features) {
          throw new Error("this copy of the network knows GELU, a SiLU decoder and coordinate features only");
        }
        this.t = {};
        for (const t of m.tensors) this.t[t.name] = new Float32Array(buffer, t.offset, t.length);
        this.cin = m.in_channels;
        this.cout = m.out_channels;
        this.C = m.latent_channels;
        this.L = m.num_fno_layers;
        this.M = m.num_fno_modes;
        this.pad = m.padding;
        this.D = m.decoder_layer_size;
        this.Ch = this.t["spec_encoder.lift_network.0.conv.bias"].length;  // half the latent channels
        this.tab = makeGeluTable();
        this.H = this.W = 0;
        this.timing = null;
      }

      _prepare(H, W) {
        if (this.H === H && this.W === W) return;
        const { C, M, pad, cin, Ch, D } = this;
        const Hp = H + pad, Wp = W + pad, J = 2 * M, n = H * W, np = Hp * Wp;
        if (J > Hp || M - 1 >= Wp / 2) throw new Error("the grid is too small for the Fourier modes of this network");
        Object.assign(this, { H, W, Hp, Wp });
        // cos and sin of 2 pi k w / Wp, stored both ways round; of 2 pi kx h / Hp for the 2M rows kept
        this.cw = new Float64Array(M * Wp); this.sw = new Float64Array(M * Wp);
        this.cwT = new Float64Array(Wp * M); this.swT = new Float64Array(Wp * M);
        for (let k = 0; k < M; k++) for (let w = 0; w < Wp; w++) {
          const a = TWO_PI * ((k * w) % Wp) / Wp;
          this.cw[k * Wp + w] = this.cwT[w * M + k] = Math.cos(a);
          this.sw[k * Wp + w] = this.swT[w * M + k] = Math.sin(a);
        }
        this.ch = new Float64Array(J * Hp); this.sh = new Float64Array(J * Hp);
        for (let j = 0; j < J; j++) {
          const kx = j < M ? j : Hp - J + j;  // rows 0 .. M-1 and the last M rows of the transform
          for (let h = 0; h < Hp; h++) {
            const a = TWO_PI * ((kx * h) % Hp) / Hp;
            this.ch[j * Hp + h] = Math.cos(a);
            this.sh[j * Hp + h] = Math.sin(a);
          }
        }
        this.x0 = new Float32Array((cin + 2) * n);
        this.l1 = new Float32Array(Ch * n);
        this.l2 = new Float32Array(C * n);
        this.a = new Float32Array(C * np);
        this.b = new Float32Array(C * np);
        this.Are = new Float64Array(C * Hp * M); this.Aim = new Float64Array(C * Hp * M);
        this.Xre = new Float64Array(C * J * M); this.Xim = new Float64Array(C * J * M);
        this.Yre = new Float64Array(C * J * M); this.Yim = new Float64Array(C * J * M);
        this.zr = new Float64Array(M); this.zi = new Float64Array(M);
        this.cropped = new Float32Array(C * n);
        this.dec = new Float32Array(D * n);
        this.gx = linspace32(H); this.gy = linspace32(W);
      }

      // dst <- act(dst + spectral convolution of src) for layer k; dst holds the 1x1 convolution of src
      _spectralAdd(src, dst, k, activate) {
        const { C, M, Hp, Wp, cw, sw, cwT, swT, ch, sh, Are, Aim, Xre, Xim, Yre, Yim, zr, zi, tab } = this;
        const J = 2 * M, np = Hp * Wp;
        const w1 = this.t[`spec_encoder.spconv_layers.${k}.weights1`];
        const w2 = this.t[`spec_encoder.spconv_layers.${k}.weights2`];

        // forward along the last dimension: the first M wave numbers of every row
        for (let c = 0; c < C; c++) for (let h = 0; h < Hp; h++) {
          const base = c * np + h * Wp, ao = (c * Hp + h) * M;
          for (let q = 0; q < M; q++) {
            const t = q * Wp;
            let re = 0, im = 0;
            for (let w = 0; w < Wp; w++) {
              const v = src[base + w];
              re += v * cw[t + w];
              im -= v * sw[t + w];
            }
            Are[ao + q] = re; Aim[ao + q] = im;
          }
        }
        // forward along the other dimension: the 2M rows kept
        for (let c = 0; c < C; c++) for (let j = 0; j < J; j++) {
          const tj = j * Hp, xo = (c * J + j) * M;
          for (let q = 0; q < M; q++) {
            let re = 0, im = 0;
            for (let h = 0; h < Hp; h++) {
              const ar = Are[(c * Hp + h) * M + q], ai = Aim[(c * Hp + h) * M + q], co = ch[tj + h], si = sh[tj + h];
              re += ar * co + ai * si;
              im += ai * co - ar * si;
            }
            Xre[xo + q] = re; Xim[xo + q] = im;
          }
        }
        // the weights of the layer, complex, mix the channels at each wave number
        Yre.fill(0); Yim.fill(0);
        for (let i = 0; i < C; i++) for (let o = 0; o < C; o++) for (let j = 0; j < J; j++) {
          const wt = j < M ? w1 : w2, row = j < M ? j : j - M;
          const wb = ((i * C + o) * M + row) * M * 2, xi = (i * J + j) * M, yo = (o * J + j) * M;
          for (let q = 0; q < M; q++) {
            const a = Xre[xi + q], b = Xim[xi + q], c = wt[wb + 2 * q], d = wt[wb + 2 * q + 1];
            Yre[yo + q] += a * c - b * d;
            Yim[yo + q] += a * d + b * c;
          }
        }
        // back: along the first dimension row by row, then the real transform along the last one
        const scale = 1 / (Hp * Wp);
        for (let o = 0; o < C; o++) for (let h = 0; h < Hp; h++) {
          for (let q = 0; q < M; q++) {
            let re = 0, im = 0;
            for (let j = 0; j < J; j++) {
              const yr = Yre[(o * J + j) * M + q], yi = Yim[(o * J + j) * M + q], co = ch[j * Hp + h], si = sh[j * Hp + h];
              re += yr * co - yi * si;
              im += yr * si + yi * co;
            }
            zr[q] = re * scale * (q === 0 ? 1 : 2);
            zi[q] = im * scale * 2;
          }
          const base = o * np + h * Wp;
          for (let w = 0; w < Wp; w++) {
            const t = w * M;
            let acc = zr[0];
            for (let q = 1; q < M; q++) acc += zr[q] * cwT[t + q] - zi[q] * swT[t + q];
            const v = dst[base + w] + acc;
            dst[base + w] = activate ? gelu(v, tab) : v;
          }
        }
      }

      // x: Float32Array (in_channels, H, W). Returns a new Float32Array (out_channels, H, W).
      forward(x, H, W) {
        this._prepare(H, W);
        const { cin, cout, C, Ch, D, L, Hp, Wp, t, tab } = this;
        const n = H * W, np = Hp * Wp;
        if (x.length !== cin * n) throw new Error(`the input has ${x.length} values, expected ${cin * n}`);
        const t0 = now();

        // 1 the coordinate maps
        const x0 = this.x0;
        x0.set(x);
        for (let h = 0; h < H; h++) {
          x0.fill(this.gx[h], cin * n + h * W, cin * n + (h + 1) * W);
          x0.set(this.gy, (cin + 1) * n + h * W);
        }
        // 2 lifting
        conv1x1(x0, cin + 2, this.l1, Ch, t["spec_encoder.lift_network.0.conv.weight"], t["spec_encoder.lift_network.0.conv.bias"], n);
        for (let p = 0; p < Ch * n; p++) this.l1[p] = gelu(this.l1[p], tab);
        conv1x1(this.l1, Ch, this.l2, C, t["spec_encoder.lift_network.2.conv.weight"], t["spec_encoder.lift_network.2.conv.bias"], n);
        // 3 padding
        let a = this.a, b = this.b;
        a.fill(0);
        for (let c = 0; c < C; c++) for (let h = 0; h < H; h++) {
          a.set(this.l2.subarray(c * n + h * W, c * n + (h + 1) * W), c * np + h * Wp);
        }
        const t1 = now();
        // 4 Fourier layers
        for (let k = 0; k < L; k++) {
          conv1x1(a, C, b, C, t[`spec_encoder.conv_layers.${k}.weight`], t[`spec_encoder.conv_layers.${k}.bias`], np);
          this._spectralAdd(a, b, k, k < L - 1);
          [a, b] = [b, a];
        }
        const t2 = now();
        // 5 cut the padding off
        const cr = this.cropped;
        for (let c = 0; c < C; c++) for (let h = 0; h < H; h++) {
          cr.set(a.subarray(c * np + h * Wp, c * np + h * Wp + W), c * n + h * W);
        }
        // 6 decoder
        const dec = this.dec, out = new Float32Array(cout * n);
        conv1x1(cr, C, dec, D, t["decoder_net.layers.0.linear.weight"], t["decoder_net.layers.0.linear.bias"], n);
        for (let p = 0; p < D * n; p++) { const v = dec[p]; dec[p] = v / (1 + Math.exp(-v)); }
        conv1x1(dec, D, out, cout, t["decoder_net.final_layer.linear.weight"], t["decoder_net.final_layer.linear.bias"], n);
        const t3 = now();
        this.timing = { lift_ms: t1 - t0, fourier_ms: t2 - t1, decoder_ms: t3 - t2, total_ms: t3 - t0 };
        return out;
      }
    }

    // The three shapes of the plan-view field model of a full plate (swb/engine/plate_field.py, run):
    // geom is (4, nx, ny), the maps drawn from the geometry; scal the ten standardised scalars.
    // Returns (3, nx, ny): temperature rise over R_th, speed over the mean channel velocity, pressure over dp.
    function plateShapes(net, manifest, geom, scal) {
      const nx = manifest.nx, ny = manifest.ny, n = nx * ny, ng = manifest.geometry.length;
      const x = new Float32Array(manifest.in_channels * n);
      x.set(geom);
      for (let s = 0; s < scal.length; s++) x.fill(scal[s], (ng + s) * n, (ng + s + 1) * n);
      const out = net.forward(x, nx, ny);
      // the speed is the output of the network where there is coolant and zero in the fins
      for (let p = 0; p < n; p++) {
        const coolant = geom[p], profile = geom[n + p];
        out[n + p] *= manifest.speed_envelope ? (profile !== 0 ? profile : coolant) : coolant;
      }
      return out;
    }

    return { FNO2D, plateShapes };
  }

  const lib = swbFno();
  lib.source = swbFno.toString();
  root.SWB = root.SWB || {};
  root.SWB.fno = lib;
  if (typeof module !== "undefined" && module.exports) module.exports = lib;
})(typeof self !== "undefined" ? self : globalThis);
