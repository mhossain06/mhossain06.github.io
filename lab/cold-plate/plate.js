// Cold plate Surrogate Workbench. Copyright (c) 2027 Arif Hossain. All rights reserved.
// No part of this tool may be copied, modified or redistributed without written permission.
// The prediction for a full plate as the engine makes it (swb/engine/plate_serve.py, PlatePredictor.predict),
// in plain JavaScript: the derived quantities of a design, the parameter model (Gaussian processes in two
// steps, swb/engine/plate_scalar.py), the held-out error of the group the design belongs to, the four
// warnings, and the inputs of the field network (swb/engine/plate_field.py).
//
// It reads what scripts/dev_web_export.py wrote into models/plate_scalar.js and fits nothing. Each function
// below follows the Python it copies line by line, so that scripts/dev_web_check.mjs can set the two side by
// side; change them together.
(function (root) {
  "use strict";

  // Python's round(): a tie goes to the even neighbour
  function pyRound(x) {
    const f = Math.floor(x), r = x - f;
    if (r !== 0.5) return r > 0.5 ? f + 1 : f;
    return f % 2 === 0 ? f : f + 1;
  }

  // Python's format "g": p significant digits, trailing zeros dropped
  function fmtG(v, p = 6) {
    if (!Number.isFinite(v)) return String(v);
    if (v === 0) return "0";
    const [mantissa, exponent] = v.toExponential(p - 1).split("e"), e = parseInt(exponent, 10);
    const strip = (s) => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);
    if (e < -4 || e >= p) return strip(mantissa) + "e" + (e < 0 ? "-" : "+") + String(Math.abs(e)).padStart(2, "0");
    return strip(v.toFixed(Math.max(0, p - 1 - e)));
  }

  // Fins and channels of the half plate from the symmetry plane outward: [kind, x0, x1] (fullplate.x_intervals)
  function xIntervals(w, t, n) {
    const out = [];
    let x = 0;
    if (n % 2 === 1) {
      out.push(["channel_half", 0, w / 2]);
      x = w / 2;
      for (let i = 0; i < (n - 1) / 2; i++) {
        out.push(["fin", x, x + t]); x += t;
        out.push(["channel", x, x + w]); x += w;
      }
    } else {
      out.push(["fin_half", 0, t / 2]);
      x = t / 2;
      for (let i = 0; i < n / 2; i++) {
        out.push(["channel", x, x + w]); x += w;
        if (i < n / 2 - 1) { out.push(["fin", x, x + t]); x += t; }
      }
    }
    out.push(["fin_half", x, x + t / 2]);
    return out;
  }

  class PlateModel {
    // data: SWB_DATA.plate, as models/plate_scalar.js holds it
    constructor(data) {
      if (data.format !== 1) throw new Error("unknown format of the parameter model");
      this.data = data;
      this.gps = {};
      for (const [name, g] of Object.entries(data.gp)) {
        const n = g.X.length, d = g.mean.length, X = new Float64Array(n * d);
        for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) X[i * d + j] = g.X[i][j] / g.length_scale[j];
        this.gps[name] = { n, d, X, alpha: Float64Array.from(g.alpha), mean: g.mean, scale: g.scale,
                           length: g.length_scale, constant: g.constant, y_mean: g.y_mean, y_std: g.y_std };
      }
      this.Z = data.Z_train.map((row) => Float64Array.from(row));
    }

    // Coolant properties at the inlet temperature: the values CoolProp gave at each step of the temperature
    // slider, and a straight line between two steps.
    coolant(name, T_C) {
      const t = this.data.props, table = t[name], T = t.T_C, last = T.length - 1;
      if (!table) throw new Error(`unknown coolant '${name}'`);
      const u = Math.min(last, Math.max(0, (T_C - T[0]) / (T[last] - T[0]) * last));
      let i = Math.round(u), f = 0;
      if (Math.abs(T_C - T[i]) > 1e-9) { i = Math.min(last - 1, Math.floor(u)); f = (T_C - T[i]) / (T[i + 1] - T[i]); }
      const at = (q) => (f === 0 ? table[q][i] : table[q][i] + f * (table[q][i + 1] - table[q][i]));
      const fluid = { name, T_K: T_C + 273.15, rho: at("rho"), cp: at("cp"), mu: at("mu"), k: at("k") };
      fluid.Pr = fluid.cp * fluid.mu / fluid.k;
      return fluid;
    }

    // Everything that follows from the design values, in SI units (unitcell.derive, fullplate.derive)
    derive(req) {
      const P = this.data.plate;
      const w = req.w_c_mm * 1e-3, t = req.t_f_mm * 1e-3, h = req.h_f_mm * 1e-3, tb = req.t_b_mm * 1e-3;
      const L = P.L_mm * 1e-3, W = P.W_mm * 1e-3;
      const pitch = w + t, n = Math.max(1, pyRound(W / pitch));
      const fluid = this.coolant(req.coolant, req.T_in_C);
      const vdot = req.flow_lpm / 60000.0;
      const u_mean = vdot / (n * w * h), d_h = 2.0 * w * h / (w + h);
      const Re = fluid.rho * u_mean * d_h / fluid.mu;
      const W_eff = n * pitch;
      const asked = req.opening_mm ? req.opening_mm * 1e-3 : 0;
      const w_o = Math.min(asked || W_eff, W_eff), plenum = P.plenum_mm * 1e-3;
      const v_opening = vdot / (w_o * h), dh_opening = 2.0 * w_o * h / (w_o + h);
      const Re_opening = fluid.rho * v_opening * dh_opening / fluid.mu;
      return { w, t, h, tb, L, W, pitch, n_channels: n, W_eff, vdot, u_mean, d_h, Re, fluid,
               laminar: Re <= this.data.laminar_limit, L_p: plenum, length_total: L + 2.0 * plenum, w_o,
               src_w: W_eff, src_l: L, v_opening, dh_opening, Re_opening,
               head_open: 0.5 * fluid.rho * v_opening * v_opening, x_intervals: xIntervals(w, t, n) };
    }

    // The mean of one Gaussian process for the features f, in the scale of its target
    gp(name, f) {
      const g = this.gps[name], d = g.d, z = new Float64Array(d);
      for (let j = 0; j < d; j++) z[j] = (f[j] - g.mean[j]) / g.scale[j] / g.length[j];
      let acc = 0;
      for (let i = 0; i < g.n; i++) {
        let s = 0;
        for (let j = 0; j < d; j++) { const e = z[j] - g.X[i * d + j]; s += e * e; }
        acc += g.constant * Math.exp(-0.5 * s) * g.alpha[i];
      }
      return g.y_std * acc + g.y_mean;
    }

    // Both steps of the parameter model (plate_scalar.predict): the value of every output and the ten inputs
    // of the second step
    values(req, d) {
      const D = this.data, x9 = [req.w_c_mm, req.t_f_mm, req.h_f_mm, req.t_b_mm, req.flow_lpm,
                                Math.log10(d.fluid.mu), d.fluid.k, d.fluid.rho * d.fluid.cp, d.w_o * 1e3];
      const F9 = x9.slice();
      for (const j of D.log_columns) F9[j] = Math.log10(F9[j]);
      const value = {};
      for (const name of D.unit_cell) value[name] = Math.exp(this.gp(name, F9.slice(0, 8)));
      const F = F9.concat([Math.log10(d.head_open / value.uc_dp_Pa)]);
      for (const [name, ref, transform] of D.targets) {
        const mean = this.gp(name, F);
        if (ref) {
          const ratio = Math.exp(mean);
          value[name] = value[ref] * ratio;
          if (D.ratio_names[name]) value[D.ratio_names[name]] = ratio;
        } else value[name] = transform === "log" ? Math.exp(mean) : mean;
      }
      // the fullest channel carries at least an equal share and the emptiest at most one
      value.flow_rel_max = Math.max(value.flow_rel_max, 1.0);
      value.flow_rel_min = Math.min(value.flow_rel_min, 1.0);
      return { value, F };
    }

    // Why a design is outside the sampled space, if it is (PlatePredictor.outside)
    outside(req, d) {
      const D = this.data, reasons = [];
      for (const [key, [lo, hi]] of Object.entries(D.ranges)) {
        let v, fullWidth = false;
        if (key === "opening_mm") {
          v = d.w_o * 1e3;
          fullWidth = v >= d.W_eff * 1e3 - 1e-9;  // as wide as the plate: the sampled plates include that
        } else v = req[key];
        if (v < lo || (v > hi && !fullWidth)) {
          const [name, unit] = D.range_labels[key] || [key, ""];
          reasons.push(`${name} ${fmtG(v)} ${unit} is outside the sampled range ${fmtG(lo)} to ${fmtG(hi)} ${unit}`);
        }
      }
      if (!D.coolants.includes(req.coolant)) reasons.push(`coolant '${req.coolant}' was not in the study`);
      return reasons;
    }

    // The four warnings of a prediction (PlatePredictor._flags)
    flags(req, d, flowMax, F) {
      const D = this.data, limit = D.laminar_limit, reasons = this.outside(req, d);
      if (!d.laminar) {
        reasons.push(`Reynolds number ${d.Re.toFixed(0)} in the channels is above the laminar limit ` +
                     `${limit.toFixed(0)}; the reference CFD does not cover this`);
      }
      const beyond = [];
      if (d.Re_opening > limit) beyond.push(`Reynolds number ${d.Re_opening.toFixed(0)} in the opening`);
      const reFullest = d.Re * flowMax;
      if (reFullest > limit) beyond.push(`Reynolds number ${reFullest.toFixed(0)} in the fullest channel`);
      const marked = beyond.length > 0;
      // distance to the nearest training plate in the scaled inputs of the second step
      let dist = Infinity;
      const z = F.map((v, j) => (v - D.z_mean[j]) / D.z_scale[j]);
      for (const row of this.Z) {
        let s = 0;
        for (let j = 0; j < z.length; j++) { const e = row[j] - z[j]; s += e * e; }
        if (s < dist) dist = s;
      }
      dist = Math.sqrt(dist);
      const thin = [];
      if (dist > D.nn_limit) {
        thin.push(`the nearest training plate is ${dist.toFixed(2)} scaled units away, farther than 95 % of ` +
                  `training plates are from their own nearest neighbour (${D.nn_limit.toFixed(2)})`);
      }
      if (d.Re > D.thin_channel_re && D.n_train_fast != null) {
        thin.push(`Reynolds number ${d.Re.toFixed(0)} in the mean channel, and only ${D.n_train_fast} training ` +
                  `plates have channels above ${D.thin_channel_re.toFixed(0)}`);
      }
      // The tenth input of the model, which its second step computes from its first
      const ratio = Math.pow(10, F[F.length - 1]), [lo, hi] = D.head_range;
      let headReason = "";
      if (!(lo <= ratio && ratio <= hi)) {
        headReason = `the dynamic head of the opening is ${fmtG(ratio, 3)} of the unit-cell pressure drop, ` +
          (ratio < lo ? `below the smallest (${fmtG(lo, 3)})` : `above the largest (${fmtG(hi, 3)})`) +
          " among the plates the model was fitted on. The model takes this number as an input and has not " +
          "been fitted out here" + (reasons.length ? "" : ", although every design value is inside its sampled range");
      }
      // no held-out error applies outside the sampled space, nor outside the fitted plates in the tenth input
      const withdrawn = reasons.length ? "the design is outside the sampled design space"
        : headReason ? "the design is outside the plates the model was fitted on in one of its inputs" : "";
      return [{
        extrapolation: reasons.length > 0, reasons,
        errors_withdrawn: Boolean(withdrawn), errors_withdrawn_reason: withdrawn,
        beyond_laminar: marked,
        beyond_laminar_reason: marked ? beyond.join(" and ") + ` above ${limit.toFixed(0)}: the solutions the ` +
          "model was trained on are laminar there, outside the range of the laminar model." : "",
        sparse: thin.length > 0, sparse_reason: thin.join(";  "),
        head_outside: Boolean(headReason), head_outside_reason: headReason, head_over_dp: ratio,
        head_range: [lo, hi], nn_distance: dist, nn_limit: D.nn_limit,
      }, marked];
    }

    // One design: req holds w_c_mm, t_f_mm, h_f_mm, t_b_mm, opening_mm, flow_lpm, T_in_C, coolant, power_W
    predict(req) {
      const D = this.data, d = this.derive(req), { value, F } = this.values(req, d);
      const [flags, marked] = this.flags(req, d, value.flow_rel_max, F), group = marked ? "marked" : "unmarked";
      const kpis = {};
      for (const name of D.outputs) {
        const m = D.metrics[name][group];
        kpis[name] = { value: value[name], held_out_median_pct: m.median_pct ?? null,
                       held_out_p95_pct: m.p95_pct ?? null, held_out_n: m.n ?? 0 };
      }
      const power = req.power_W ?? D.q_nominal_W, r_th = value.r_th_K_per_W, dp = value.dp_Pa;
      const caloric = 1.0 / (d.fluid.rho * d.fluid.cp * req.flow_lpm / 60000.0);
      return {
        ok: true, template: D.template, group, kpis,
        derived: { n_channels: d.n_channels, Re: d.Re, Re_opening: d.Re_opening, Re_fullest: d.Re * value.flow_rel_max,
                   u_mean: d.u_mean, v_opening: d.v_opening, d_h_mm: d.d_h * 1e3, laminar: d.laminar,
                   pitch_mm: d.pitch * 1e3, W_eff_mm: d.W_eff * 1e3, opening_mm: d.w_o * 1e3,
                   head_over_dp: d.head_open / value.uc_dp_Pa, fluid: d.fluid },
        at_power: { power_W: power, T_max_C: req.T_in_C + r_th * power, coolant_out_C: req.T_in_C + caloric * power,
                    pumping_W: dp * d.vdot, design_flow_lpm: D.design_flow_lpm_per_kw * power / 1000.0 },
        flags, F, d,
      };
    }

    // The four maps drawn from the geometry alone, (4, nx, ny) (plate_field.geometry_maps): where the coolant
    // is at mid-height, a parabola across every channel, the relative heat flux, the part of the plenums in
    // line with the openings
    geometryMaps(d, nx, ny) {
      const n = nx * ny, out = new Float32Array(4 * n);
      const halfW = d.W_eff / 2.0, total = d.length_total, plenum = d.L_p;
      const channel = new Float64Array(nx), parabola = new Float64Array(nx), x = new Float64Array(nx);
      for (let i = 0; i < nx; i++) x[i] = (i + 0.5) / nx * halfW;
      for (const [kind, x0, x1] of d.x_intervals) {
        if (!kind.startsWith("channel")) continue;
        const centre = kind === "channel_half" ? 0.0 : 0.5 * (x0 + x1), half = kind === "channel_half" ? x1 : 0.5 * (x1 - x0);
        for (let i = 0; i < nx; i++) {
          if (x[i] > x0 && x[i] < x1) { const u = (x[i] - centre) / half; channel[i] = 1.0; parabola[i] = 1.0 - u * u; }
        }
      }
      const ySrc = plenum + (d.L - d.src_l) / 2.0, flux = (d.W_eff * d.L) / (d.src_w * d.src_l);
      for (let j = 0; j < ny; j++) {
        const y = (j + 0.5) / ny * total, inFins = y > plenum && y < plenum + d.L;
        const heated = y > ySrc && y < ySrc + d.src_l;
        for (let i = 0; i < nx; i++) {
          const p = i * ny + j;
          out[p] = inFins ? channel[i] : 1.0;
          out[n + p] = inFins ? parabola[i] : 0.0;
          out[2 * n + p] = heated && x[i] < d.src_w / 2.0 ? flux : 0.0;
          out[3 * n + p] = !inFins && x[i] < d.w_o / 2.0 ? 1.0 : 0.0;
        }
      }
      return out;
    }

    // What the field network takes for a prediction: the geometry maps and the ten inputs of the second
    // step, standardised as the network was trained
    fieldInputs(reply) {
      const m = this.data.field.manifest, geom = this.geometryMaps(reply.d, m.nx, m.ny);
      const scal = Float32Array.from(reply.F, (v, j) => (v - m.f_mean[j]) / m.f_std[j]);
      return { geom, scal };
    }

    // The shapes the network returns, (3, nx, ny), as maps of the plate (plate_field.shapes_to_maps and
    // PlatePredictor.predict): temperature rise per watt, speed over the mean channel velocity, pressure
    // in Pa, which has no value where there is no coolant
    fieldMaps(shapes, geom, reply) {
      const m = this.data.field.manifest, n = m.nx * m.ny, out = new Float32Array(3 * n);
      const r_th = reply.kpis.r_th_K_per_W.value, dp = reply.kpis.dp_Pa.value;
      for (let p = 0; p < n; p++) {
        out[p] = shapes[p] * r_th;
        out[n + p] = shapes[n + p];
        out[2 * n + p] = geom[p] > 0 ? shapes[2 * n + p] * dp : NaN;
      }
      return { maps: out, nx: m.nx, ny: m.ny, half_width_mm: reply.d.W_eff * 500.0,
               length_total_mm: reply.d.length_total * 1e3, plenum_mm: reply.d.L_p * 1e3,
               held_out: Object.fromEntries(m.fields.map((key) => [key, this.data.field.metrics[key][reply.group]])) };
    }
  }

  const lib = { PlateModel, pyRound, fmtG, xIntervals };
  root.SWB = root.SWB || {};
  Object.assign(root.SWB, lib);
  if (typeof module !== "undefined" && module.exports) module.exports = lib;
})(typeof self !== "undefined" ? self : globalThis);
